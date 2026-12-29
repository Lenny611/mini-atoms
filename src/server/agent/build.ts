import { FRAMEWORKS, type FrameworkConfig } from "../lib/framework";
import { previewPolicy, PREVIEW_SANDBOX } from "../../shared/preview";
import { existsSync } from "node:fs";
import { execFile } from "node:child_process";
import {
  cp,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, posix, resolve } from "node:path";
import { promisify } from "node:util";
import { chromium, type Frame } from "playwright";
import ts from "typescript";
import { compileTemplate, parse } from "@vue/compiler-sfc";
import { prepareCandidate, readSources } from "./files";

type Stage = "typecheck" | "build" | "runtime";
type Options = {
  framework?: FrameworkConfig;
  onStage?: (stage: Stage) => Promise<void>;
  verifyInteraction?: (frame: Frame) => Promise<void>;
};
export class VerificationError extends Error {
  constructor(
    readonly stage: Stage,
    message: string,
  ) {
    super(message);
    this.name = "VerificationError";
  }
}

// Parse inert blocks first. Do not resolve script types or load preprocessors
// from the candidate. Check template expressions as well as the setup script.
function vueSources(file: string, source: string) {
  try {
    const { descriptor, errors } = parse(source, {
      filename: file,
      sourceMap: false,
      ignoreEmpty: false,
    });
    const { scriptSetup, template } = descriptor;
    if (
      errors.length ||
      !template ||
      !scriptSetup ||
      descriptor.script ||
      descriptor.styles.length ||
      descriptor.customBlocks.length ||
      Object.keys(template.attrs).length ||
      scriptSetup.lang !== "ts" ||
      Object.keys(scriptSetup.attrs).some(
        (key) => key !== "setup" && key !== "lang",
      )
    ) {
      throw new VerificationError(
        "build",
        file +
          ' 请使用单个 <script setup lang="ts"> 和 <template>，禁止外部块、预处理器、样式块和自定义块。',
      );
    }
    let resource = false;
    const result = compileTemplate({
      source: template.content,
      filename: file,
      id: "check",
      compilerOptions: {
        expressionPlugins: ["typescript"],
        nodeTransforms: [
          (node) => {
            if (!("tag" in node)) return;
            for (const attr of node.props) {
              const binding = attr.name === "bind" && "arg" in attr;
              const name = binding ? attr.arg?.loc.source : attr.name;
              if (
                !name ||
                !/^(?:src|srcset|poster|href|xlink:href|srcdoc)$/i.test(name)
              )
                continue;
              const value = "value" in attr ? attr.value?.content : undefined;
              // Only static same-document links (e.g. SVG icons) are allowed.
              if (!/href$/i.test(name) || !value?.startsWith("#"))
                resource = true;
            }
          },
        ],
      },
      // Inspect the original attributes before Vite turns URLs into imports.
      transformAssetUrls: false,
    });
    if (result.errors.length)
      throw new VerificationError(
        "build",
        file + " 模板语法错误，请检查表达式和标签。",
      );
    if (resource)
      throw new VerificationError(
        "build",
        file + " 模板中不支持引用外部资源。",
      );
    return { script: scriptSetup.content, render: result.code };
  } catch (error) {
    if (error instanceof VerificationError) throw error;
    throw new VerificationError("build", file + " Vue 单文件组件解析失败。");
  }
}

// Only business files are untrusted inputs. Vite also resolves assets and
// Tailwind directives at build time, before any browser sandbox applies.
function checkSource(
  file: string,
  source: string,
  files: Record<string, string>,
  framework: FrameworkConfig,
) {
  const reject = (): never => {
    throw new VerificationError(
      "build",
      file + " 包含不支持的外部资源、编译指令或模块路径。",
    );
  };
  if (/sourceMappingURL\s*=|@jsxImportSource|\/\/\/\s*<reference/i.test(source))
    reject();
  if (file.endsWith(".css")) {
    if (
      /\\|url\s*\(|image-set\s*\(|@(?!media\b|keyframes\b|supports\b|layer\b|container\b|apply\b|property\b|starting-style\b)/i.test(
        source,
      )
    )
      reject();
    return;
  }
  function checkImport(node: ts.Node) {
    if (!node || !ts.isStringLiteral(node)) return reject();
    if (framework.dependencies.some((dependency) => dependency === node.text))
      return;
    if (!/^\.\.?\//.test(node.text)) reject();
    const path = posix.join(posix.dirname(file), node.text);
    if (path === "src/storage") return;
    if (
      !["", ".ts", ".tsx", "/index.ts", "/index.tsx"].some((suffix) =>
        Object.hasOwn(files, path + suffix),
      )
    )
      reject();
  }
  function visit(node: ts.Node) {
    if (ts.isImportDeclaration(node)) checkImport(node.moduleSpecifier);
    if (ts.isExportDeclaration(node) && node.moduleSpecifier)
      checkImport(node.moduleSpecifier);
    if (
      ts.isMetaProperty(node) ||
      ts.isImportEqualsDeclaration(node) ||
      ts.isImportTypeNode(node) ||
      (ts.isIdentifier(node) && node.text === "require")
    )
      reject();
    if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword
    )
      checkImport(node.arguments[0]);
    ts.forEachChild(node, visit);
  }
  if (file.endsWith(".vue")) {
    const { script, render } = vueSources(file, source);
    visit(ts.createSourceFile("setup.ts", script, ts.ScriptTarget.Latest));
    visit(ts.createSourceFile("render.ts", render, ts.ScriptTarget.Latest));
  } else {
    visit(ts.createSourceFile(file, source, ts.ScriptTarget.Latest));
  }
}

async function compile(
  root: string,
  cwd: string,
  stage: "typecheck" | "build",
  framework: FrameworkConfig,
) {
  const checking = stage === "typecheck";
  try {
    await promisify(execFile)(
      join(root, "node_modules/.bin", checking ? framework.typecheck : "vite"),
      // The release's shared node_modules is read-only. Avoid Vite's .vite-temp.
      checking
        ? ["--noEmit", "--pretty", "false"]
        : ["build", "--configLoader", "runner"],
      {
        cwd,
        timeout: 30000,
        killSignal: "SIGKILL",
        env: { PATH: process.env.PATH, NODE_ENV: "production" },
      },
    );
  } catch (error) {
    const { stdout, stderr, code } = error as {
      stdout?: string;
      stderr?: string;
      code?: string;
    };
    if (code === "ENOENT") throw new Error("请先安装模板依赖");
    const diagnostic = (checking ? stdout : stderr)
      ?.split("\n")
      .filter(
        (line) =>
          (/^src\/.+error TS\d+|^ERROR|^Error:|^\[plugin/i.test(line) &&
            !line.includes("/")) ||
          /^src\/.+error TS\d+/.test(line),
      )
      .map((line) => line.replaceAll(root, ".").slice(0, 240))
      .slice(0, 5)
      .join("\n");
    throw new VerificationError(
      stage,
      diagnostic ||
        (checking
          ? "TypeScript 类型检查失败"
          : "Vite 构建失败，请检查模块引用和样式语法。"),
    );
  }
}

const origin = "https://candidate.invalid";
async function verify(dist: string, options: Options) {
  const assets = new Map<string, Buffer>();
  for (const path of await readdir(dist, { recursive: true })) {
    if (path === "index.html" || /^assets\/[\w.-]+\.(js|css)$/.test(path))
      assets.set("/preview/" + path, await readFile(join(dist, path)));
  }
  const browser = await chromium.launch({
    chromiumSandbox: true,
    channel:
      process.env.PLAYWRIGHT_CHANNEL ||
      (existsSync(chromium.executablePath()) ? undefined : "chrome"),
    env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "" },
  });
  try {
    const page = await browser.newPage({ serviceWorkers: "block" });
    page.setDefaultTimeout(5000);
    let failed = false;
    page.on("pageerror", () => {
      failed = true;
    });
    await page.route("**/*", async (route) => {
      const url = new URL(route.request().url());
      const body = url.origin === origin && assets.get(url.pathname);
      if (!body) {
        failed = true;
        await route.abort();
        return;
      }
      await route.fulfill({
        body,
        contentType: url.pathname.endsWith(".js")
          ? "text/javascript"
          : url.pathname.endsWith(".css")
            ? "text/css"
            : "text/html; charset=utf-8",
        headers: {
          "Access-Control-Allow-Origin": "null",
          "Content-Security-Policy": previewPolicy(origin + "/preview/assets/"),
        },
      });
    });
    await page.setContent(
      `<iframe sandbox="${PREVIEW_SANDBOX}" width="1024" height="768"></iframe>`,
    );
    await page.evaluate((src) => {
      const frame = document.querySelector("iframe")!;
      window.addEventListener("message", (e) => {
        if (e.source !== frame.contentWindow) return;
        if (e.data?.type === "mini-atoms:storage:init")
          frame.contentWindow?.postMessage(
            { type: "mini-atoms:storage:snapshot", items: {} },
            "*",
          );
        if (e.data?.type === "mini-atoms:error") frame.dataset.state = "error";
        if (e.data?.type === "mini-atoms:ready" && !frame.dataset.state)
          frame.dataset.state = "ready";
      });
      frame.src = src;
    }, origin + "/preview/index.html");
    await page.locator("iframe[data-state]").waitFor({ timeout: 10000 });
    const frame = page.frame({ url: origin + "/preview/index.html" });
    if (
      frame &&
      (await page.locator("iframe").getAttribute("data-state")) === "ready"
    ) {
      await frame.locator("#root :visible").first().waitFor({ timeout: 3000 });
      await options.verifyInteraction?.(frame);
    }
    if (
      !frame ||
      failed ||
      (await page.locator("iframe").getAttribute("data-state")) !== "ready"
    )
      throw new Error();
  } catch {
    throw new VerificationError(
      "runtime",
      "应用资源加载、组件挂载或交互检查失败，请检查启动异常和事件处理。",
    );
  } finally {
    await browser.close();
  }
}

export async function buildAndVerify(
  candidate: string,
  options: Options = {},
): Promise<void> {
  const framework = options.framework ?? FRAMEWORKS.react;
  const template = resolve(framework.template);
  const root = await mkdtemp(join(tmpdir(), "mini-atoms-check-"));
  const cwd = join(root, "app");
  try {
    const sources = await readSources(candidate, undefined, framework);
    await mkdir(cwd);
    await prepareCandidate(template, cwd, framework);
    for (const [file, source] of Object.entries(sources)) {
      checkSource(file, source, sources, framework);
      await mkdir(dirname(join(cwd, file)), { recursive: true });
      await writeFile(join(cwd, file), source);
    }
    await symlink(
      join(template, "node_modules"),
      join(root, "node_modules"),
      "dir",
    );
    for (const stage of ["typecheck", "build"] as const) {
      await options.onStage?.(stage);
      await compile(root, cwd, stage, framework);
    }
    await options.onStage?.("runtime");
    const dist = join(cwd, "dist");
    await verify(dist, options);
    await cp(dist, join(candidate, "dist"), {
      recursive: true,
      force: false,
      errorOnExist: true,
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

import type { FrameworkConfig } from "../lib/framework";
import { posix } from "node:path";
import ts from "typescript";
type Stage = "typecheck" | "build" | "runtime";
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
function vueSources(
  file: string,
  source: string,
  { parse, compileTemplate }: typeof import("@vue/compiler-sfc"),
) {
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
export function checkSource(
  file: string,
  source: string,
  files: Record<string, string>,
  framework: FrameworkConfig,
  compiler?: typeof import("@vue/compiler-sfc"),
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
    if (!compiler) throw new Error("Vue compiler unavailable");
    const { script, render } = vueSources(file, source, compiler);
    visit(ts.createSourceFile("setup.ts", script, ts.ScriptTarget.Latest));
    visit(ts.createSourceFile("render.ts", render, ts.ScriptTarget.Latest));
  } else {
    visit(ts.createSourceFile(file, source, ts.ScriptTarget.Latest));
  }
}

export function compilerArgs(checking: boolean) {
  return checking
    ? ["--noEmit", "--pretty", "false"]
    : ["build", "--configLoader", "runner"];
}

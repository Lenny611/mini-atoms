import { previewFiles } from "../sandbox/browser-entry";
import { FRAMEWORKS, type FrameworkConfig } from "../lib/framework";
import { BrowserFailure, verifyBrowser } from "../sandbox/browser";
import { existsSync } from "node:fs";
import { execFile } from "node:child_process";
import { cp, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { chromium } from "playwright";
import * as vueCompiler from "@vue/compiler-sfc";
import { compilerArgs, checkSource, VerificationError } from "./source-policy";
import { prepareCandidate, readSources } from "./files";

type Stage = "typecheck" | "build" | "runtime";
type Options = {
  framework?: FrameworkConfig;
  onStage?: (stage: Stage) => Promise<void>;
};
export { VerificationError };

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
      compilerArgs(checking),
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

export function localBrowserOptions() {
  return {
    channel:
      process.env.PLAYWRIGHT_CHANNEL ||
      (existsSync(chromium.executablePath()) ? undefined : "chrome"),
  };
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
      checkSource(file, source, sources, framework, vueCompiler);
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
    try {
      await verifyBrowser(await previewFiles(dist), localBrowserOptions());
    } catch (error) {
      if (error instanceof BrowserFailure && error.reason === "application")
        throw new VerificationError("runtime", error.message);
      throw error;
    }
    await cp(dist, join(candidate, "dist"), {
      recursive: true,
      force: false,
      errorOnExist: true,
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

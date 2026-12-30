import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { withSealedDist } from "./artifacts";
import { isolation, supervise } from "./bubblewrap";
import {
  ApplicationFailure,
  SandboxError,
  type SandboxRequest,
} from "./protocol";
import { browserFiles, checkRuntime } from "./runtime";
import { checkLimits } from "./limits";

export function browserResult(code: number, output: string) {
  if (code === 0 && output === "ready") return;
  if (code === 20 && output === "application")
    throw new ApplicationFailure(
      "runtime",
      "应用资源加载、组件挂载或交互检查失败，请检查启动异常和事件处理。",
    );
  throw new SandboxError(code === 21 ? "timeout" : "browser");
}

export async function verifySandbox(
  request: SandboxRequest,
  contents: ReadonlyMap<string, Buffer>,
  signal: AbortSignal,
) {
  if (request.operation !== "verify") throw new SandboxError();
  const { browser } = await checkRuntime("sandbox", request.framework);
  if (!("bundle" in browser)) throw new SandboxError("browser");
  const args = [
    ...isolation,
    "--ro-bind",
    browser.bundle,
    "/chromium",
    "--ro-bind",
    browser.playwright,
    "/node_modules/playwright",
    "--ro-bind",
    browser.core,
    "/node_modules/playwright-core",
    "--ro-bind",
    browser.font,
    "/fonts/sans.ttf",
    "--ro-bind",
    browser.fontConfig,
    "/fonts/fonts.conf",
    ...browserFiles.flatMap((file) => [
      "--ro-bind",
      join(__dirname, "../..", file),
      "/" + file,
    ]),
    "--setenv",
    "FONTCONFIG_PATH",
    "/fonts",
    "--setenv",
    "FONTCONFIG_FILE",
    "/fonts/fonts.conf",
    "--setenv",
    "HOME",
    "/tmp",
    "--setenv",
    "TMPDIR",
    "/tmp",
  ];
  signal.throwIfAborted();
  const scratch = await mkdtemp("/tmp/browser-");
  try {
    await withSealedDist(contents, async (dist) => {
      const { code, output } = await supervise(
        [
          ...args,
          "--ro-bind",
          dist.directory,
          "/dist",
          "--bind",
          scratch,
          "/tmp",
          "--chdir",
          "/tmp",
          "--remount-ro",
          "/",
          "--",
          "/node",
          "/server/sandbox/browser-entry.js",
        ],
        signal,
      );
      await checkLimits();
      browserResult(code, output);
      await dist.read();
    });
  } finally {
    await rm(scratch, { recursive: true, force: true }).catch(() => {
      throw new SandboxError("cleanup");
    });
    await checkLimits();
  }
}

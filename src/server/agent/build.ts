import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import {
  copyFile,
  mkdir,
  mkdtemp,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { chromium } from "playwright";
import { buildMode } from "../lib/build-mode";
import { FRAMEWORKS, type FrameworkConfig } from "../lib/framework";
import {
  copyPublishedDist,
  readDist,
  withSealedDist,
  type SealedDist,
} from "../sandbox/artifacts";
import { BrowserFailure, verifyBrowser } from "../sandbox/browser";
import { compileSources, CompilerTimeout } from "../sandbox/compile-entry";
import { checkSocket } from "../sandbox/connection";
import {
  createRequest,
  encodeControl,
  SandboxError,
  type SandboxStage,
} from "../sandbox/protocol";
import { checkRuntime } from "../sandbox/runtime";
import { withSandboxBuild } from "../sandbox/worker";
import { readBuildSources } from "./files";
import { VerificationError } from "./source-policy";

type Options = {
  framework?: FrameworkConfig;
  jobId?: string;
  round?: number;
  onStage?: (stage: SandboxStage) => Promise<void>;
};
export type VerifiedBuild = {
  check(sourcePath: string): Promise<void>;
};
export { VerificationError };

export function localBrowserOptions() {
  return {
    channel:
      process.env.PLAYWRIGHT_CHANNEL ||
      (existsSync(chromium.executablePath()) ? undefined : "chrome"),
  };
}

export async function checkBuildReady(config: FrameworkConfig) {
  const mode = buildMode();
  const framework = config === FRAMEWORKS.vue3 ? "vue3" : "react";
  if (FRAMEWORKS[framework] !== config) throw new SandboxError("configuration");
  const runtime = await checkRuntime(
    mode,
    framework,
    mode === "sandbox" ? "/opt/mini-atoms/sandbox" : undefined,
  );
  if (mode === "sandbox") await checkSocket();
  return { mode, framework, ...runtime } as const;
}

async function buildLocal(
  runtime: Awaited<ReturnType<typeof checkBuildReady>>,
  sources: ReadonlyMap<string, Buffer>,
  consume: (dist: SealedDist) => Promise<VerifiedBuild>,
  onStage: Options["onStage"],
) {
  const { template, browser, framework } = runtime;
  const root = await mkdtemp(join(tmpdir(), "mini-atoms-check-"));
  const cwd = join(root, "app");
  try {
    await mkdir(join(cwd, "src"), { recursive: true });
    for (const file of template.files)
      await copyFile(join(template.template, file), join(cwd, file));
    for (const [file, source] of sources) {
      await mkdir(dirname(join(cwd, file)), { recursive: true });
      await writeFile(join(cwd, file), source, { flag: "wx" });
    }
    await symlink(template.modules, join(root, "node_modules"), "dir");
    await compileSources(framework, [...sources.keys()], cwd, (stage) =>
      onStage?.(stage),
    );
    const files = await readDist(join(cwd, "dist"));
    return await withSealedDist(files, async (dist) => {
      await onStage?.("runtime");
      await verifyBrowser(await dist.read(), {
        executablePath: browser.executable,
        channel: "channel" in browser ? browser.channel : undefined,
      });
      await dist.read();
      return consume(dist);
    });
  } catch (error) {
    if (error instanceof BrowserFailure) {
      if (error.reason === "application")
        throw new VerificationError("runtime", error.message);
      throw new SandboxError(error.reason);
    }
    if (error instanceof CompilerTimeout) throw new SandboxError("timeout");
    if (error instanceof VerificationError || error instanceof SandboxError)
      throw error;
    throw new SandboxError("unknown");
  } finally {
    await rm(root, { recursive: true, force: true }).catch(() => {
      throw new SandboxError("cleanup");
    });
  }
}

export async function buildAndVerify(
  candidate: string,
  options: Options = {},
): Promise<VerifiedBuild> {
  const config = options.framework ?? FRAMEWORKS.react;
  const runtime = await checkBuildReady(config);
  const task = {
    framework: runtime.framework,
    jobId: options.jobId ?? randomUUID(),
    round: options.round ?? 0,
  };
  const sources = await readBuildSources(candidate, config);
  async function consume(dist: SealedDist): Promise<VerifiedBuild> {
    await copyPublishedDist(dist.directory, join(candidate, "dist"));
    return {
      // The sealed temporary directory is gone by publish time. Recheck
      // the unpublished copy against the retained bytes and digest list.
      async check(sourcePath) {
        const snapshot = await readBuildSources(sourcePath, config);
        if (!isDeepStrictEqual(snapshot, sources)) throw new SandboxError();
        await dist.read(join(sourcePath, "dist"));
      },
    };
  }
  if (runtime.mode === "sandbox")
    return withSandboxBuild(task, sources, consume, {
      onStage: options.onStage,
    });
  // Apply the same path, identity and control-frame limits even without IPC.
  encodeControl(
    createRequest({
      ...task,
      operation: "compile",
      files: Array.from(sources, ([path, data]) => ({
        path,
        bytes: data.length,
      })),
    }),
  );
  return buildLocal(runtime, sources, consume, options.onStage);
}

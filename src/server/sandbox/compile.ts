import { copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { z } from "zod";
import { readDist } from "./artifacts";
import { isolation, supervise } from "./bubblewrap";
import { checkLimits } from "./limits";
import { SandboxError, type SandboxRequest } from "./protocol";
import { checkRuntime, driverFiles } from "./runtime";

type Stage = "typecheck" | "build";

export class ApplicationFailure extends Error {
  constructor(
    readonly stage: Stage,
    diagnostic: string,
  ) {
    super(diagnostic);
  }
}

const failure = z.strictObject({
  stage: z.enum(["typecheck", "build"]),
  diagnostic: z.string().min(1),
});

// Only the fixed Node entry writes to this pipe. Tool stdout/stderr are
// captured separately in the sandbox and never forwarded to the socket.
export function compilerProgress(progress: (stage: Stage) => void) {
  let prefix = "";
  let stage: Stage | undefined;
  return {
    observe(output: string) {
      if (!stage && output.startsWith("typecheck\n")) {
        stage = "typecheck";
        prefix = "typecheck\n";
        progress(stage);
      }
      if (stage === "typecheck" && output.startsWith("typecheck\nbuild\n")) {
        stage = "build";
        prefix += "build\n";
        progress(stage);
      }
    },
    finish(code: number, output: string) {
      if (code === 21) throw new SandboxError("timeout");
      if (code === 20) {
        const result = failure.parse(JSON.parse(output.slice(prefix.length)));
        if (result.stage !== (stage ?? "build")) throw new SandboxError();
        throw new ApplicationFailure(result.stage, result.diagnostic);
      }
      if (code !== 0 || stage !== "build" || output !== prefix)
        throw new SandboxError("unavailable");
    },
  };
}

export async function compileSandbox(
  request: SandboxRequest,
  contents: ReadonlyMap<string, Buffer>,
  signal: AbortSignal,
  progress: (stage: Stage) => void,
) {
  if (request.operation !== "compile") throw new SandboxError();
  const { template } = await checkRuntime("sandbox", request.framework);
  const root = await mkdtemp("/tmp/compile-");
  const app = join(root, "app");
  const dist = join(root, "dist");
  const scratch = join(root, "tmp");
  try {
    await mkdir(join(app, "src"), { recursive: true });
    await mkdir(join(app, "dist"));
    await mkdir(dist);
    await mkdir(scratch);
    for (const file of template.files)
      await copyFile(join(template.template, file), join(app, file));
    for (const { path } of request.files) {
      signal.throwIfAborted();
      const target = join(app, path);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, contents.get(path)!, { flag: "wx" });
    }
    const args = [
      ...isolation,
      "--ro-bind",
      app,
      "/app",
      "--bind",
      dist,
      "/app/dist",
      "--bind",
      scratch,
      "/tmp",
      "--ro-bind",
      template.modules,
      "/node_modules",
      ...driverFiles.flatMap((file) => [
        "--ro-bind",
        join(__dirname, "..", file),
        "/server/" + file,
      ]),
      "--chdir",
      "/app",
      "--remount-ro",
      "/",
      "--",
      "/node",
      "/server/sandbox/compile-entry.js",
      request.framework,
      ...request.files.map((file) => file.path),
    ];
    const driver = compilerProgress(progress);
    const { code, output } = await supervise(args, signal, driver.observe);
    await checkLimits();
    driver.finish(code, output);
    return await readDist(dist);
  } finally {
    await rm(root, { recursive: true, force: true }).catch(() => {
      throw new SandboxError("cleanup");
    });
    await checkLimits();
  }
}

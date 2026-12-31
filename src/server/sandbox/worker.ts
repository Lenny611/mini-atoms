import { withExecutor } from "./connection";
import { type SealedDist, withSealedDist } from "./artifacts";
import { VerificationError } from "../agent/source-policy";
import {
  createRequest,
  encodeControl,
  readEvent,
  SandboxError,
  type SandboxReader,
  type SandboxRequest,
  type SandboxStage,
} from "./protocol";

export function resolveBuildMode(
  env: Record<string, string | undefined> = process.env,
  platform: NodeJS.Platform = process.platform,
) {
  const mode = env.MINI_ATOMS_BUILD_MODE;
  if (mode === undefined || mode === "sandbox") return "sandbox";
  if (mode === "local" && platform === "darwin") return "local";
  throw new SandboxError("configuration");
}

export async function readSandboxResult(
  read: SandboxReader,
  request: SandboxRequest,
  onStage?: (stage: SandboxStage) => Promise<void>,
) {
  const compile = request.operation === "compile";
  const stages = compile ? ["typecheck", "build"] : ["runtime"];
  let index = 0;
  for (;;) {
    const message = await readEvent(read, request);
    if (message.type === "progress") {
      if (message.stage !== stages[index++]) throw new SandboxError();
      await onStage?.(message.stage);
      continue;
    }

    // A second terminal, trailing bytes or a reset invalidates even a repairable error.
    if (message.type === "success" && index !== stages.length)
      throw new SandboxError();
    const trailing = await read(1).catch(() => {
      throw new SandboxError();
    });
    if (trailing.length) throw new SandboxError();

    switch (message.type) {
      case "success":
        return message.contents;
      case "stopped":
        throw new SandboxError("stopped");
      case "infrastructure":
        throw new SandboxError(message.reason);
      case "application":
        // Static source checks can reject a build before typecheck starts.
        if (
          message.stage !==
          (index ? stages[index - 1] : compile ? "build" : undefined)
        )
          throw new SandboxError();
        throw new VerificationError(message.stage, message.diagnostic);
    }
  }
}

type ExecutionOptions = {
  signal?: AbortSignal;
  onStage?: (stage: SandboxStage) => Promise<void>;
};

export async function runSandbox(
  request: SandboxRequest,
  contents: ReadonlyMap<string, Buffer>,
  options: ExecutionOptions = {},
) {
  const frame = encodeControl(request);
  if (
    request.files.length !== contents.size ||
    request.files.some(
      ({ path, bytes }) => contents.get(path)?.length !== bytes,
    )
  )
    throw new SandboxError();
  const timeout = AbortSignal.timeout(
    request.operation === "compile" ? 75_000 : 45_000,
  );
  const signal = options.signal
    ? AbortSignal.any([options.signal, timeout])
    : timeout;
  return withExecutor("serve", signal, async (socket, read) => {
    socket.write(frame);
    for (const { path } of request.files) socket.write(contents.get(path)!);
    return readSandboxResult(read, request, options.onStage);
  });
}

export async function withSandboxBuild<T>(
  task: Pick<SandboxRequest, "jobId" | "framework" | "round">,
  sources: ReadonlyMap<string, Buffer>,
  consume: (dist: SealedDist) => Promise<T>,
  options: ExecutionOptions = {},
) {
  const deadline = AbortSignal.timeout(120_000);
  const signal = options.signal
    ? AbortSignal.any([options.signal, deadline])
    : deadline;
  const execution = { ...options, signal };
  function checkRound() {
    if (signal.aborted)
      throw new SandboxError(
        signal.reason?.name === "TimeoutError" ? "timeout" : "stopped",
      );
  }
  const request = createRequest({
    ...task,
    operation: "compile",
    files: Array.from(sources, ([path, data]) => ({
      path,
      bytes: data.length,
    })),
  });
  const files = await runSandbox(request, sources, execution);
  const result = await withSealedDist(files, async (dist) => {
    const contents = await dist.read();
    checkRound();
    const verify = createRequest({
      ...task,
      operation: "verify",
      files: Array.from(contents, ([path, data]) => ({
        path,
        bytes: data.length,
      })),
    });
    await runSandbox(verify, contents, execution);
    await dist.read();
    checkRound();
    return consume(dist);
  });
  checkRound();
  return result;
}

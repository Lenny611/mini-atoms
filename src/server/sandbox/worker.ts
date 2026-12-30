import { VerificationError } from "../agent/build";
import {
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

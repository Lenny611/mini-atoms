import { spawn } from "node:child_process";
import { once } from "node:events";
import { SandboxError } from "./protocol";

export const isolation = [
  "--die-with-parent",
  "--new-session",
  "--unshare-user",
  "--unshare-pid",
  "--unshare-ipc",
  "--unshare-net",
  "--unshare-uts",
  "--cap-drop",
  "ALL",
  "--ro-bind",
  "/usr/lib64",
  "/usr/lib64",
  "--symlink",
  "usr/lib64",
  "/lib64",
  "--ro-bind",
  process.execPath,
  "/node",
  "--proc",
  "/proc",
  "--dev",
  "/dev",
  "--bind",
  "/dev/shm",
  "/dev/shm",
  "--remount-ro",
  "/dev",
] as const;

export async function supervise(
  args: string[],
  signal: AbortSignal,
  observe?: (output: string) => void,
) {
  signal.throwIfAborted();
  const child = spawn("/usr/bin/bwrap", args, {
    detached: true,
    cwd: "/",
    env: { PATH: "/usr/bin:/bin", NODE_ENV: "production" },
    stdio: ["ignore", "pipe", "ignore"],
  });
  const kill = () => {
    if (child.pid && child.exitCode === null && child.signalCode === null) {
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
        child.kill("SIGKILL");
      }
    }
  };
  signal.addEventListener("abort", kill, { once: true });
  let output = Buffer.alloc(0) as Buffer;
  let overflow = false;
  child.stdout.on("data", (chunk: Buffer) => {
    if (output.length + chunk.length > 8192) {
      overflow = true;
      kill();
      return;
    }
    output = Buffer.concat([output, chunk]);
    try {
      observe?.(output.toString());
    } catch {
      overflow = true;
      kill();
    }
  });
  try {
    const [code] = await once(child, "close");
    signal.throwIfAborted();
    if (overflow || code === null) throw new SandboxError("unavailable");
    return {
      code: code as number,
      output: new TextDecoder("utf8", { fatal: true }).decode(output),
    };
  } finally {
    signal.removeEventListener("abort", kill);
  }
}

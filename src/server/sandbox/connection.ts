import { constants } from "node:fs";
import { access, lstat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { Socket } from "node:net";
import { SandboxError, type SandboxReader } from "./protocol";

export const SANDBOX_SOCKET = "/run/mini-atoms/sandbox.sock";

// A terminal frame precedes systemd's ExecStopPost. Only the root guard may
// remove the marker after checking pids.current, even on failed builds.
async function waitForCleanup(socketPath: string) {
  const marker = join(dirname(socketPath), "sandbox.active");
  const deadline = AbortSignal.timeout(10_000);
  try {
    for (;;) {
      await lstat(marker);
      await delay(50, undefined, { signal: deadline });
    }
  } catch (error) {
    if (deadline.aborted || (error as NodeJS.ErrnoException).code !== "ENOENT")
      throw new SandboxError("cleanup");
  }
}

export async function checkSocket() {
  try {
    const parent = await lstat(dirname(SANDBOX_SOCKET));
    const socket = await lstat(SANDBOX_SOCKET);
    if (
      !parent.isDirectory() ||
      parent.uid !== 0 ||
      parent.mode & 0o022 ||
      !socket.isSocket() ||
      socket.uid !== 0 ||
      (socket.mode & 0o777) !== 0o660
    )
      throw new SandboxError("unavailable");
    await access(SANDBOX_SOCKET, constants.W_OK);
  } catch {
    throw new SandboxError("unavailable");
  }
  await waitForCleanup(SANDBOX_SOCKET);
}

// The executor sends a mode-specific greeting only after checking its cgroup.
// A test service can never acknowledge a build or receive business data.
export const GREETING = { serve: "F3", probe: "P3" } as const;

export function socketReader(socket: Socket): SandboxReader {
  const stream = socket[Symbol.asyncIterator]();
  let rest = Buffer.alloc(0) as Buffer;
  return async (size) => {
    const bytes = Buffer.allocUnsafe(size);
    let offset = 0;
    while (offset < size) {
      if (!rest.length) {
        const next = await stream.next();
        if (next.done) break;
        rest = next.value;
      }
      const count = rest.copy(bytes, offset);
      rest = rest.subarray(count);
      offset += count;
    }
    return bytes.subarray(0, offset);
  };
}

export async function withExecutor<T>(
  mode: keyof typeof GREETING,
  signal: AbortSignal,
  run: (socket: Socket, read: SandboxReader) => Promise<T>,
  path = SANDBOX_SOCKET,
) {
  for (let attempt = 0; ; attempt++) {
    const socket = new Socket();
    const abort = () => socket.destroy();
    const cancelled = () =>
      new SandboxError(
        signal.reason?.name === "TimeoutError" ? "timeout" : "stopped",
      );
    if (signal.aborted) throw cancelled();
    signal.addEventListener("abort", abort, { once: true });
    try {
      socket.on("error", () => socket.destroy());
      const read = socketReader(socket);
      socket.connect(path);
      // MaxConnections=1 may refuse a new client while ExecStopPost exits.
      // Retry only before receiving a greeting and before writing any bytes.
      const first = await read(1).catch((error) => {
        if (error?.code === "ECONNRESET") return Buffer.alloc(0);
        throw new SandboxError("unavailable");
      });
      if (!first.length && attempt < 4) {
        socket.destroy();
        await delay(50 * 2 ** attempt, undefined, { signal });
        continue;
      }
      if (
        first.toString() !== GREETING[mode][0] ||
        (await read(1).catch(() => Buffer.alloc(0))).toString() !==
          GREETING[mode][1]
      )
        throw new SandboxError("unavailable");
      let result: T;
      try {
        result = await run(socket, read);
      } finally {
        socket.destroy();
        if (mode === "serve") await waitForCleanup(path);
      }
      signal.throwIfAborted();
      return result;
    } catch (error) {
      if (error instanceof SandboxError && error.reason === "cleanup")
        throw error;
      if (signal.aborted) throw cancelled();
      throw error;
    } finally {
      signal.removeEventListener("abort", abort);
      socket.destroy();
    }
  }
}

export async function probeClient() {
  await withExecutor(
    "probe",
    AbortSignal.timeout(45_000),
    async (socket, read) => {
      socket.write("probe");
      if ((await read(2)).toString() !== "ok" || (await read(1)).length)
        throw new SandboxError("unavailable");
    },
  );
}

export async function finish(socket: Socket, bytes: Buffer | string) {
  const done = once(socket, "finish");
  socket.end(bytes);
  await done;
}

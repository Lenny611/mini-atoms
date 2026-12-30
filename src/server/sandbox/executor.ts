import { Socket } from "node:net";
import { finish, GREETING, probeClient, socketReader } from "./connection";
import { checkService } from "./limits";
import { runProbe, type Probe } from "./probe";
import { encodeControl, readRequest, SandboxError } from "./protocol";
import { checkRuntime } from "./runtime";

type Mode = "serve" | Probe;

export async function serve(
  socket: Socket,
  mode: Mode,
  check = checkService,
  probe = runProbe,
) {
  const stop = new AbortController();
  const abort = () => {
    stop.abort();
    socket.destroy();
  };
  const timer = setTimeout(abort, mode === "serve" ? 70_000 : 30_000);
  socket.on("error", abort);
  socket.on("close", abort);
  try {
    await check();
    const read = socketReader(socket);
    socket.write(mode === "serve" ? GREETING.serve : GREETING.probe);
    if (mode === "serve") {
      // The real build handlers arrive in F3.4 and F3.5. Never let the probe
      // produce a business success, even if a deployment mixes service modes.
      const { message } = await readRequest(read);
      const { jobId, round, framework, operation, executionId } = message;
      await finish(
        socket,
        encodeControl({
          type: "infrastructure",
          reason: "unavailable",
          jobId,
          round,
          framework,
          operation,
          executionId,
        }),
      );
      return;
    }
    if ((await read(5)).toString() !== "probe") throw new SandboxError();
    // The worker keeps its write half open. EOF, reset or any further byte
    // means the instance must stop, even while its child is still running.
    void read(1).then(abort, abort);
    await probe(mode, stop.signal);
    stop.signal.throwIfAborted();
    await finish(socket, "ok");
  } finally {
    clearTimeout(timer);
    socket.destroy();
  }
}

async function main() {
  if (process.argv.length !== 3) throw new SandboxError("configuration");
  const mode = process.argv[2];
  if (mode === "--check") {
    for (const framework of ["react", "vue3"] as const)
      await checkRuntime("sandbox", framework);
  } else if (mode === "--probe-client") await probeClient();
  else if (
    ["--serve", "--probe", "--probe-fail", "--probe-hang"].includes(mode)
  ) {
    await serve(
      new Socket({
        fd: 0,
        readable: true,
        writable: true,
        allowHalfOpen: true,
      }),
      mode.slice(2) as Mode,
    );
  } else throw new SandboxError("configuration");
}

if (require.main === module) {
  main().catch((error: unknown) => {
    console.error(error instanceof SandboxError ? error.reason : "unknown");
    process.exitCode = 1;
  });
}

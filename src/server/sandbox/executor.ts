import { Socket } from "node:net";
import { finish, GREETING, probeClient, socketReader } from "./connection";
import { verifySandbox } from "./verify";
import { compileSandbox } from "./compile";
import { checkService } from "./limits";
import { runProbe, type Probe } from "./probe";
import {
  ApplicationFailure,
  encodeControl,
  readRequest,
  SandboxError,
} from "./protocol";
import { checkRuntime } from "./runtime";

type Mode = "serve" | Probe;

export async function serve(
  socket: Socket,
  mode: Mode,
  check = checkService,
  probe = runProbe,
  compile = compileSandbox,
  verify = verifySandbox,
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
      const { message, contents } = await readRequest(read);
      const { jobId, round, framework, operation, executionId } = message;
      const id = { jobId, round, framework, operation, executionId };
      void read(1).then(abort, abort);
      let files: Map<string, Buffer>;
      try {
        if (operation === "compile") {
          files = await compile(message, contents, stop.signal, (stage) => {
            socket.write(encodeControl({ ...id, type: "progress", stage }));
          });
        } else {
          const deadline = AbortSignal.timeout(30_000);
          const signal = AbortSignal.any([stop.signal, deadline]);
          socket.write(
            encodeControl({ ...id, type: "progress", stage: "runtime" }),
          );
          try {
            await verify(message, contents, signal);
            signal.throwIfAborted();
          } catch (error) {
            if (deadline.aborted) throw new SandboxError("timeout");
            throw error;
          }
          files = new Map();
        }
      } catch (error) {
        stop.signal.throwIfAborted();
        const reason = error instanceof SandboxError ? error.reason : "unknown";
        await finish(
          socket,
          encodeControl(
            error instanceof ApplicationFailure
              ? {
                  ...id,
                  type: "application",
                  stage: error.stage,
                  diagnostic: error.message,
                }
              : reason === "stopped"
                ? { ...id, type: "stopped" }
                : { ...id, type: "infrastructure", reason },
          ),
        );
        return;
      }
      stop.signal.throwIfAborted();
      socket.write(
        encodeControl({
          ...id,
          type: "success",
          exited: true,
          complete: true,
          cleaned: true,
          files: Array.from(files, ([path, data]) => ({
            path,
            bytes: data.length,
          })),
        }),
      );
      for (const data of files.values()) socket.write(data);
      await finish(socket, "");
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

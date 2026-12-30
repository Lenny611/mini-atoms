import { spawn } from "node:child_process";
import { once } from "node:events";
import { readlinkSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";
import { checkLimits } from "./limits";
import { SandboxError } from "./protocol";

export type Probe = "probe" | "probe-fail" | "probe-hang";

// The only payload available to the isolated acceptance unit. No request
// contents or caller-controlled script/arguments are passed to the child.
function inside() {
  const fs = process.getBuiltinModule("fs")!;
  const net = process.getBuiltinModule("net")!;
  const [mode, port, root, control] = process.argv.slice(1);
  if (mode === "probe-fail") process.exit(1);
  if (mode === "probe-hang") {
    setInterval(() => {}, 1000);
    return;
  }
  if (!/^socket:\[\d+\]$/.test(control)) process.exit(1);
  const status = fs.readFileSync("/proc/self/status", "utf8");
  if (
    !process.getuid?.() ||
    !/^CapEff:\s+0+$/m.test(status) ||
    !/^NoNewPrivs:\s+1$/m.test(status) ||
    !/^Seccomp:\s+2$/m.test(status) ||
    process.env.F3_FAKE_SECRET ||
    fs.readFileSync("/marker", "utf8") !== "visible" ||
    fs
      .readFileSync("/proc/net/dev", "utf8")
      .split("\n")
      .some((line) => line.includes(":") && !/^\s*lo:/.test(line))
  )
    process.exit(1);
  for (const fd of fs.readdirSync("/proc/self/fd")) {
    try {
      if (fs.readlinkSync("/proc/self/fd/" + fd) === control) process.exit(1);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  for (const path of [
    root + "/hidden",
    root + "/other/project",
    "/run/mini-atoms/sandbox.sock",
  ]) {
    if (fs.existsSync(path)) process.exit(1);
  }
  for (const path of ["/marker", "/forbidden"]) {
    try {
      fs.writeFileSync(path, "changed");
      process.exit(1);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EROFS") throw error;
    }
  }
  for (const dir of ["/work", "/dev/shm"])
    fs.writeFileSync(dir + "/allowed", "ok");
  const endpoint = net.connect(Number(port), "127.0.0.1", () =>
    process.exit(1),
  );
  endpoint.once("error", (error: NodeJS.ErrnoException) => {
    if (
      !["ECONNREFUSED", "ENETUNREACH", "EHOSTUNREACH"].includes(
        error.code ?? "",
      )
    )
      process.exit(1);
    process.stdout.write("isolated");
  });
}

function probeArguments(root: string, mode: Probe, port: number) {
  return [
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
    "--ro-bind",
    join(root, "marker"),
    "/marker",
    "--proc",
    "/proc",
    "--dev",
    "/dev",
    "--bind",
    "/dev/shm",
    "/dev/shm",
    "--remount-ro",
    "/dev",
    "--bind",
    join(root, "work"),
    "/work",
    "--chdir",
    "/work",
    "--remount-ro",
    "/",
    "--",
    "/node",
    "-e",
    "(" + inside.toString() + ")()",
    mode,
    String(port),
    root,
    readlinkSync("/proc/self/fd/0"),
  ];
}

async function supervise(args: string[], signal: AbortSignal) {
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
  let output = "";
  let overflow = false;
  child.stdout.on("data", (chunk: Buffer) => {
    if (output.length + chunk.length > 8) {
      overflow = true;
      kill();
      return;
    }
    output += chunk.toString("ascii");
  });
  try {
    const [code] = await once(child, "close");
    signal.throwIfAborted();
    if (overflow || code !== 0 || output !== "isolated")
      throw new SandboxError("unavailable");
  } finally {
    signal.removeEventListener("abort", kill);
  }
}

export async function runProbe(mode: Probe, signal: AbortSignal) {
  if (process.env.F3_FAKE_SECRET !== "sentinel")
    throw new SandboxError("configuration");
  const root = await mkdtemp("/tmp/probe-");
  const listener = createServer((socket) => socket.destroy());
  try {
    await mkdir(join(root, "work"));
    await writeFile(join(root, "marker"), "visible");
    await writeFile(root + "/hidden", "secret", { flag: "wx" });
    await mkdir(root + "/other");
    await writeFile(root + "/other/project", "private");
    listener.listen(0, "127.0.0.1");
    await once(listener, "listening");
    const address = listener.address();
    if (!address || typeof address === "string") throw new SandboxError();
    await supervise(probeArguments(root, mode, address.port), signal);
    if ((await readFile(join(root, "marker"), "utf8")) !== "visible")
      throw new SandboxError();
  } finally {
    listener.close();
    await rm(root, { recursive: true, force: true });
    await checkLimits();
  }
}

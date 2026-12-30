import { readFile, statfs } from "node:fs/promises";
import { SandboxError } from "./protocol";

const read = async (path: string) => (await readFile(path, "utf8")).trim();

export function instancePath(groups: string) {
  const paths = new Map<string, string>();
  for (const line of groups.split("\n")) {
    const [, names, path] = line.split(":");
    for (const name of names.split(",")) paths.set(name, path);
  }
  const path = paths.get("memory");
  if (
    !path ||
    !/^\/system\.slice\/mini-atoms-sandbox@\d+-\d+-\d+\.service$/.test(path) ||
    ["cpu", "cpuacct", "pids"].some((name) => paths.get(name) !== path)
  )
    throw new SandboxError("resource");
  return path;
}

// Check the effective v1 files on this instance, not systemd's requested values.
export async function checkLimits(load = read) {
  try {
    const path = instancePath(await load("/proc/self/cgroup"));
    const cpu = "/sys/fs/cgroup/cpu,cpuacct" + path;
    const memory = "/sys/fs/cgroup/memory" + path;
    const pids = "/sys/fs/cgroup/pids" + path;
    const period = await load(cpu + "/cpu.cfs_period_us");
    const limit = String(768 * 1024 * 1024);
    if (
      !/^[1-9]\d*$/.test(period) ||
      (await load(cpu + "/cpu.cfs_quota_us")) !== period ||
      (await load(memory + "/memory.limit_in_bytes")) !== limit ||
      (await load(memory + "/memory.memsw.limit_in_bytes")) !== limit ||
      (await load(pids + "/pids.max")) !== "128"
    )
      throw new SandboxError("resource");
    // No other process may survive in this service instance.
    for (const controller of [cpu, memory, pids]) {
      const members = (await load(controller + "/cgroup.procs")).split("\n");
      if (!members.length || members.some((pid) => pid !== String(process.pid)))
        throw new SandboxError("cleanup");
    }
    if (
      (await load(memory + "/memory.failcnt")) !== "0" ||
      (await load(memory + "/memory.memsw.failcnt")) !== "0" ||
      !/^max\s+0$/m.test(await load(pids + "/pids.events"))
    )
      throw new SandboxError("resource");
    return path;
  } catch (error) {
    if (error instanceof SandboxError) throw error;
    throw new SandboxError("resource");
  }
}

export async function checkService() {
  const status = await read("/proc/self/status");
  if (
    !process.getuid?.() ||
    !process.getgid?.() ||
    process.getgroups?.().some((gid) => gid !== process.getgid!()) ||
    !/^CapEff:\s+0+$/m.test(status) ||
    !/^CapBnd:\s+0+$/m.test(status) ||
    !/^NoNewPrivs:\s+1$/m.test(status) ||
    !/^Seccomp:\s+2$/m.test(status)
  )
    throw new SandboxError("configuration");
  for (const path of ["/tmp", "/dev/shm"]) {
    const fs = await statfs(path);
    if (fs.type !== 0x01021994 || fs.blocks * fs.bsize !== 128 * 1024 * 1024)
      throw new SandboxError("resource");
  }
  return checkLimits();
}

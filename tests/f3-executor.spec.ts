import { test, expect } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer, type Socket } from "node:net";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { withExecutor } from "../src/server/sandbox/connection";
import { serve } from "../src/server/sandbox/executor";
import { checkLimits } from "../src/server/sandbox/limits";
import {
  createRequest,
  encodeControl,
  SandboxError,
} from "../src/server/sandbox/protocol";
import { readSandboxResult } from "../src/server/sandbox/worker";

const instance = "/system.slice/mini-atoms-sandbox@0-123-456.service";
const groups = ["memory", "pids", "cpu,cpuacct"]
  .map((name, i) => i + 1 + ":" + name + ":" + instance)
  .join("\n");

test("F3.3 仅在本实例四项限额有效、无残留及超限记录时接受输入", async () => {
  const state: Record<string, string> = {
    "/proc/self/cgroup": groups,
    "cpu.cfs_quota_us": "100000",
    "cpu.cfs_period_us": "100000",
    "memory.limit_in_bytes": "805306368",
    "memory.memsw.limit_in_bytes": "805306368",
    "pids.max": "128",
    "memory.failcnt": "0",
    "memory.memsw.failcnt": "0",
    "pids.events": "max 0",
    "cgroup.procs": String(process.pid),
  };
  const check = (overrides: Record<string, string>) =>
    checkLimits(async (path) => {
      const key = path.startsWith("/proc/") ? path : path.split("/").at(-1)!;
      const value = { ...state, ...overrides }[key];
      if (!value) throw new Error("missing");
      return value;
    });
  expect(await check({})).toBe(instance);
  for (const [key, value] of Object.entries({
    "/proc/self/cgroup": groups.replace(instance, "/"),
    "cpu.cfs_quota_us": "-1",
    "memory.limit_in_bytes": "999999999",
    "memory.memsw.limit_in_bytes": "",
    "pids.max": "max",
    "memory.failcnt": "1",
    "memory.memsw.failcnt": "1",
    "pids.events": "max 1",
    "cgroup.procs": process.pid + "\n234",
  }))
    await expect(check({ [key]: value })).rejects.toBeInstanceOf(SandboxError);
});

async function unix(
  handler: (socket: Socket) => void,
  run: (path: string) => Promise<void>,
) {
  const root = await mkdtemp(join(tmpdir(), "f33-"));
  const path = join(root, "s");
  const server = createServer({ allowHalfOpen: true }, handler);
  try {
    server.listen(path);
    await once(server, "listening");
    await run(path);
  } finally {
    server.close();
    await rm(root, { recursive: true, force: true });
  }
}

test("F3.3 仅空握手允许重连，探针与业务不互认，发出请求后不重试", async () => {
  let calls = 0;
  await unix(
    (socket) => {
      calls++;
      if (calls === 1) socket.destroy();
      else {
        socket.write("P");
        socket.write("3");
        socket.once("data", () => socket.destroy());
        socket.once("end", () => socket.destroy());
      }
    },
    async (path) => {
      const signal = AbortSignal.timeout(3000);
      await expect(
        withExecutor("serve", signal, async () => {}, path),
      ).rejects.toMatchObject({ reason: "unavailable" });
      expect(calls).toBe(2);
      await expect(
        withExecutor(
          "probe",
          signal,
          async (socket, read) => {
            socket.write("probe");
            if (!(await read(1)).length) throw new SandboxError();
          },
          path,
        ),
      ).rejects.toMatchObject({ reason: "protocol" });
      expect(calls).toBe(3);
    },
  );
});

test("F3.3 探针握手后分段传输，完整回收后才回复", async () => {
  let checked = false;
  let cleaned = false;
  await unix(
    (socket) => {
      void serve(
        socket,
        "probe",
        async () => {
          checked = true;
          return instance;
        },
        async () => {
          cleaned = true;
        },
      );
    },
    async (path) => {
      await withExecutor(
        "probe",
        AbortSignal.timeout(2000),
        async (socket, read) => {
          expect(checked).toBeTruthy();
          socket.write("pr");
          socket.write("obe");
          expect((await read(2)).toString()).toBe("ok");
          expect(cleaned).toBeTruthy();
          expect((await read(1)).length).toBe(0);
        },
        path,
      );
    },
  );
});

test("F3.3 客户端断开或发送多余字节时停止探针", async () => {
  for (const extra of [false, true]) {
    const started = Promise.withResolvers<void>();
    const stopped = Promise.withResolvers<void>();
    await unix(
      (socket) => {
        void serve(
          socket,
          "probe",
          async () => instance,
          async (_, signal) => {
            started.resolve();
            await once(signal, "abort");
            stopped.resolve();
          },
        ).catch(() => {});
      },
      async (path) => {
        await withExecutor(
          "probe",
          AbortSignal.timeout(2000),
          async (socket, read) => {
            socket.write("probe");
            await started.promise;
            if (extra) {
              socket.write("x");
              await read(1);
            }
          },
          path,
        );
        await stopped.promise;
      },
    );
  }
});

test("F3.3 未接入浏览器验证时业务连接返回基础设施错误，不执行探针", async () => {
  const request = createRequest({
    jobId: randomUUID(),
    round: 0,
    framework: "react",
    operation: "verify",
    files: [
      { path: "index.html", bytes: 1 },
      { path: "assets/main.js", bytes: 2 },
    ],
  });
  let probed = false;
  await unix(
    (socket) => {
      void serve(
        socket,
        "serve",
        async () => instance,
        async () => {
          probed = true;
        },
      );
    },
    async (path) => {
      await expect(
        withExecutor(
          "serve",
          AbortSignal.timeout(2000),
          async (socket, read) => {
            socket.write(encodeControl(request));
            socket.write("abc");
            return readSandboxResult(read, request);
          },
          path,
        ),
      ).rejects.toMatchObject({ name: "SandboxError", reason: "unavailable" });
      expect(probed).toBe(false);
    },
  );
});

test("F3.4 编译连接传递源码、阶段进度和产物，超时不触发模型修复", async () => {
  const request = createRequest({
    jobId: randomUUID(),
    round: 1,
    framework: "vue3",
    operation: "compile",
    files: [
      { path: "src/App.vue", bytes: 3 },
      { path: "src/styles.css", bytes: 0 },
    ],
  });
  const output = new Map([
    [
      "index.html",
      Buffer.from('<script type="module" src="./assets/main.js"></script>'),
    ],
    ["assets/main.js", Buffer.from('console.log("已加载")')],
  ]);
  for (const timeout of [false, true]) {
    const stages: string[] = [];
    await unix(
      (socket) => {
        void serve(
          socket,
          "serve",
          async () => instance,
          undefined,
          async (message, contents, signal, progress) => {
            expect(message).toEqual(request);
            expect(contents.get("src/App.vue")?.toString()).toBe("中");
            expect(signal.aborted).toBe(false);
            progress("typecheck");
            if (timeout) throw new SandboxError("timeout");
            progress("build");
            return output;
          },
        );
      },
      async (path) => {
        const result = withExecutor(
          "serve",
          AbortSignal.timeout(2000),
          async (socket, read) => {
            socket.write(encodeControl(request));
            socket.write("中");
            return readSandboxResult(read, request, async (stage) => {
              stages.push(stage);
            });
          },
          path,
        );
        if (timeout) {
          await expect(result).rejects.toMatchObject({
            name: "SandboxError",
            reason: "timeout",
          });
          expect(stages).toEqual(["typecheck"]);
        } else {
          expect(await result).toEqual(output);
          expect(stages).toEqual(["typecheck", "build"]);
        }
      },
    );
  }
});

test("F3.3 连接后没有握手也受总超时限制", async () => {
  await unix(
    (socket) => {
      socket.resume();
      socket.on("end", () => socket.destroy());
    },
    async (path) => {
      await expect(
        withExecutor("probe", AbortSignal.timeout(100), async () => {}, path),
      ).rejects.toMatchObject({ reason: "timeout" });
    },
  );
});

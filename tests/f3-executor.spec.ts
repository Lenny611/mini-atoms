import { test, expect } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer, type Socket } from "node:net";
import { promises as fs } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { mock } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { VerificationError } from "../src/server/agent/source-policy";
import * as connection from "../src/server/sandbox/connection";
import { withExecutor } from "../src/server/sandbox/connection";
import { browserResult } from "../src/server/sandbox/verify";
import { serve } from "../src/server/sandbox/executor";
import { checkLimits } from "../src/server/sandbox/limits";
import {
  createRequest,
  encodeControl,
  SandboxError,
} from "../src/server/sandbox/protocol";
import {
  readSandboxResult,
  withSandboxBuild,
} from "../src/server/sandbox/worker";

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

test("F3.5 验证连接只接收产物，区别应用故障、浏览器异常与超时", async () => {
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
  for (const [code, output, reason] of [
    [0, "ready", "success"],
    [20, "application", "application"],
    [1, "ready", "browser"],
    [0, "readyextra", "browser"],
    [20, "", "browser"],
    [21, "", "timeout"],
  ] as const) {
    const stages: string[] = [];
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
          undefined,
          async (message, contents, signal) => {
            expect(message).toEqual(request);
            expect(contents.get("assets/main.js")?.toString()).toBe("bc");
            expect(signal.aborted).toBe(false);
            browserResult(code, output);
          },
        );
      },
      async (path) => {
        const result = withExecutor(
          "serve",
          AbortSignal.timeout(2000),
          async (socket, read) => {
            socket.write(encodeControl(request));
            socket.write("abc");
            return readSandboxResult(read, request, async (stage) => {
              stages.push(stage);
            });
          },
          path,
        );
        if (reason === "success") expect((await result).size).toBe(0);
        else if (reason === "application")
          await expect(result).rejects.toMatchObject({
            name: "VerificationError",
            stage: "runtime",
          });
        else
          await expect(result).rejects.toMatchObject({
            name: "SandboxError",
            reason,
          });
        expect(stages).toEqual(["runtime"]);
        expect(probed).toBe(false);
      },
    );
  }
});

test("F3.5 Worker 断开立即中止验证，不回传成功", async () => {
  const started = Promise.withResolvers<void>();
  const stopped = Promise.withResolvers<void>();
  const request = createRequest({
    jobId: randomUUID(),
    round: 1,
    framework: "vue3",
    operation: "verify",
    files: [
      { path: "index.html", bytes: 1 },
      { path: "assets/a.js", bytes: 1 },
    ],
  });
  await unix(
    (socket) => {
      void serve(
        socket,
        "serve",
        async () => instance,
        undefined,
        undefined,
        async (_, __, signal) => {
          started.resolve();
          await once(signal, "abort");
        },
      ).then(
        () => stopped.reject(new Error("unexpected success")),
        () => stopped.resolve(),
      );
    },
    async (path) => {
      await withExecutor(
        "serve",
        AbortSignal.timeout(2000),
        async (socket) => {
          socket.write(encodeControl(request));
          socket.write("ab");
          await started.promise;
        },
        path,
      );
      await stopped.promise;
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

test("F3.7 回收未确认时拒绝成功及修复，Worker 不移除实例标记", async () => {
  await unix(
    (socket) => {
      socket.end("F3");
      socket.resume();
    },
    async (path) => {
      const marker = join(dirname(path), "sandbox.active");
      const run = (fail = false) =>
        withExecutor(
          "serve",
          AbortSignal.timeout(2000),
          async () => {
            if (fail) throw new VerificationError("build", "应用错误");
            return "ok";
          },
          path,
        );
      await writeFile(marker, "instance");
      const timeout = AbortSignal.timeout;
      const clock = mock.method(AbortSignal, "timeout", (ms: number) =>
        timeout(ms === 10_000 ? 15 : ms),
      );
      try {
        for (const fail of [false, true])
          await expect(run(fail)).rejects.toMatchObject({ reason: "cleanup" });
        expect(await readFile(marker, "utf8")).toBe("instance");
      } finally {
        clock.mock.restore();
      }
      const release = delay(80).then(() => rm(marker));
      expect(await run()).toBe("ok");
      await expect(readFile(marker)).rejects.toMatchObject({ code: "ENOENT" });
      await release;
      await expect(run(true)).rejects.toBeInstanceOf(VerificationError);
      const stat = mock.method(fs, "lstat", async () => {
        throw Object.assign(new Error(), { code: "ENOTDIR" });
      });
      try {
        await expect(run()).rejects.toMatchObject({ reason: "cleanup" });
      } finally {
        stat.mock.restore();
      }
    },
  );
});

test("F3.7 浏览器返回后整轮超时，复核不能交付候选", async () => {
  const task = { jobId: randomUUID(), framework: "react" as const, round: 0 };
  const sources = new Map([
    ["src/App.tsx", Buffer.from("app")],
    ["src/styles.css", Buffer.alloc(0)],
  ]);
  const output = new Map([
    ["index.html", Buffer.from('<script src="./assets/app.js"></script>')],
    ["assets/app.js", Buffer.from("void 0")],
  ]);
  const timeout = AbortSignal.timeout;
  const round = new AbortController();
  const clock = mock.method(AbortSignal, "timeout", (ms: number) =>
    ms === 120_000 ? round.signal : timeout(ms),
  );
  let consumed = false;
  let calls = 0;
  const executor = mock.method(connection, "withExecutor", async () => {
    if (++calls === 1) return output;
    round.abort(new DOMException("timeout", "TimeoutError"));
    return new Map();
  });
  try {
    await expect(
      withSandboxBuild(task, sources, async () => {
        consumed = true;
      }),
    ).rejects.toMatchObject({ reason: "timeout" });
    expect(calls).toBe(2);
    expect(consumed).toBe(false);
  } finally {
    executor.mock.restore();
    clock.mock.restore();
  }
});

import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { VerificationError } from "../src/server/agent/build";
import { FRAMEWORKS, type Framework } from "../src/server/lib/framework";
import {
  createRequest,
  encodeControl,
  readRequest,
  SANDBOX_LIMITS,
  SandboxError,
  type SandboxRequest,
} from "../src/server/sandbox/protocol";
import {
  readSandboxResult,
  resolveBuildMode,
} from "../src/server/sandbox/worker";

function file(path: string, bytes = 1) {
  return { path, bytes };
}

const dist = [file("index.html"), file("assets/main.js")];

function round(framework: Framework = "react") {
  const config = FRAMEWORKS[framework];
  const task = { jobId: randomUUID(), round: 1, framework };
  return {
    compile: createRequest({
      ...task,
      operation: "compile",
      files: [file(config.app, 3), file(config.styles, 0)],
    }),
    verify: createRequest({ ...task, operation: "verify", files: dist }),
  };
}

function reader(...parts: Buffer[]) {
  const data = Buffer.concat(parts);
  let offset = 0;
  return async (size: number) => {
    const start = offset;
    offset += size;
    return data.subarray(start, offset);
  };
}

// Deliberately bypass sender validation for malformed frames.
function frame(input: unknown) {
  const json = Buffer.from(JSON.stringify(input));
  const header = Buffer.alloc(4);
  header.writeUInt32BE(json.length);
  return Buffer.concat([header, json]);
}

function events(request: SandboxRequest) {
  const { executionId, jobId, round, framework, operation } = request;
  const id = { executionId, jobId, round, framework, operation };
  const success = {
    ...id,
    type: "success",
    exited: true,
    complete: true,
    cleaned: true,
    files: operation === "compile" ? dist : [],
  } as const;
  return {
    id,
    success,
    typecheck: encodeControl({ ...id, type: "progress", stage: "typecheck" }),
    build: encodeControl({ ...id, type: "progress", stage: "build" }),
    runtime: encodeControl({ ...id, type: "progress", stage: "runtime" }),
  };
}

test("F3.1 仅 macOS 显式 local 使用本机构建，错误配置不回退", () => {
  for (const platform of ["linux", "darwin", "win32"] as const) {
    expect(resolveBuildMode({}, platform)).toBe("sandbox");
    expect(
      resolveBuildMode({ MINI_ATOMS_BUILD_MODE: "sandbox" }, platform),
    ).toBe("sandbox");
    for (const mode of ["", " ", "auto", "LOCAL", "local "]) {
      expect(() =>
        resolveBuildMode({ MINI_ATOMS_BUILD_MODE: mode }, platform),
      ).toThrow(SandboxError);
    }
  }
  const env = { MINI_ATOMS_BUILD_MODE: "local" };
  expect(resolveBuildMode(env, "darwin")).toBe("local");
  expect(() => resolveBuildMode(env, "linux")).toThrow(SandboxError);
});

for (const framework of ["react", "vue3"] as const) {
  test(`F3.1 ${framework} 两次执行关联同一任务轮次，正文按字节读取`, async () => {
    const { compile, verify } = round(framework);
    expect(compile.executionId).not.toBe(verify.executionId);
    const { contents } = await readRequest(
      reader(encodeControl(compile), Buffer.from("中")),
    );
    expect(contents.get(FRAMEWORKS[framework].app)?.toString()).toBe("中");
    expect(contents.get("src/styles.css")?.length).toBe(0);
    const stages: string[] = [];
    const onStage = async (stage: string) => {
      stages.push(stage);
    };
    const a = events(compile);
    const b = events(verify);
    const data = Buffer.from("ab");
    const output = await readSandboxResult(
      reader(a.typecheck, a.build, encodeControl(a.success), data),
      compile,
      onStage,
    );
    expect(output).toEqual(
      (await readRequest(reader(encodeControl(verify), data))).contents,
    );
    expect(
      (
        await readSandboxResult(
          reader(b.runtime, encodeControl(b.success)),
          verify,
          onStage,
        )
      ).size,
    ).toBe(0);
    expect(stages).toEqual(["typecheck", "build", "runtime"]);
  });
}

test("F3.1 拒绝越权控制字段、模板文件、跨框架路径与重复文件", async () => {
  const { compile, verify } = round();
  for (const extra of [
    { command: "tsc" },
    { env: {} },
    { mounts: [] },
    { root: "/tmp" },
    { operation: "shell" },
    { framework: "other" },
  ]) {
    await expect(
      readRequest(reader(frame({ ...compile, ...extra }), Buffer.from("中"))),
    ).rejects.toThrow(SandboxError);
  }
  for (const path of [
    "/etc/passwd",
    "../src/App.tsx",
    "src/storage.ts",
    "src/App.vue",
    "SPEC.md",
    "src/App.tsx",
    "src/components/A.tsx",
  ]) {
    const files = [...compile.files, file("src/components/a.tsx"), file(path)];
    await expect(
      readRequest(reader(frame({ ...compile, files }), Buffer.alloc(5))),
    ).rejects.toThrow(SandboxError);
  }
  for (const files of [
    [dist[0]],
    [dist[1]],
    [...dist, file("assets/x.js.map")],
    [...dist, file("assets/../x.js")],
  ]) {
    await expect(
      readRequest(reader(frame({ ...verify, files }), Buffer.alloc(3))),
    ).rejects.toThrow(SandboxError);
  }
});

test("F3.5 验证请求不能指定测试场景、脚本或浏览器启动参数", async () => {
  const { verify } = round();
  for (const extra of [
    { scenario: "counter" },
    { verifyInteraction: "submit" },
    { script: "test" },
    { executablePath: "/tmp/browser" },
    { args: ["--remote-debugging-port=9222"] },
    { chromiumSandbox: false },
  ]) {
    const read = reader(frame({ ...verify, ...extra }), Buffer.from("ab"));
    await expect(readRequest(read)).rejects.toThrow(SandboxError);
    expect((await read(2)).toString()).toBe("ab");
  }
});

test("F3.1 清单超限时禁止读取正文，拒绝短帧与截断文件", async () => {
  const { compile } = round();
  const header = Buffer.alloc(4);
  header.writeUInt32BE(SANDBOX_LIMITS.control + 1);
  for (const input of [
    header,
    ...[
      [file("src/components/a.tsx", SANDBOX_LIMITS.file + 1)],
      Array.from({ length: 4 }, (_, i) =>
        file(`src/utils/${i}.ts`, SANDBOX_LIMITS.file),
      ),
      Array.from({ length: SANDBOX_LIMITS.count }, (_, i) =>
        file(`src/utils/${i}.ts`),
      ),
    ].map((extra) =>
      frame({ ...compile, files: [...compile.files, ...extra] }),
    ),
  ]) {
    const read = reader(input);
    let requested = 0;
    await expect(
      readRequest(async (size) => {
        requested += size;
        return read(size);
      }),
    ).rejects.toThrow(SandboxError);
    expect(requested).toBe(input.length);
  }
  for (const data of [
    header.subarray(1),
    frame(compile).subarray(0, -1),
    Buffer.concat([frame(compile), Buffer.from("ab")]),
  ]) {
    await expect(readRequest(reader(data))).rejects.toThrow(SandboxError);
  }
});

test("F3.1 重放、乱序、截断、清理未确认及额外终态均失败", async () => {
  const { compile, verify } = round();
  const { typecheck, build, runtime, success, id } = events(compile);
  const complete = Buffer.concat([frame(success), Buffer.from("ab")]);
  for (const parts of [
    [],
    [typecheck],
    [build, typecheck, complete],
    [typecheck, typecheck, build, complete],
    [runtime, complete],
    [typecheck, complete],
    [typecheck, build, frame(success), Buffer.from("a")],
    [typecheck, build, complete, complete],
    [typecheck, build, complete, Buffer.from("x")],
    ...[
      { exited: false },
      { complete: false },
      { cleaned: false },
      { type: "unknown" },
      { jobId: randomUUID() },
      { round: 2 },
      { framework: "vue3" },
      { executionId: verify.executionId },
      { operation: "verify" },
      { files: [file("index.html"), file("assets/main.ts")] },
    ].map((extra) => [
      typecheck,
      build,
      frame({ ...success, ...extra }),
      Buffer.from("ab"),
    ]),
  ]) {
    await expect(readSandboxResult(reader(...parts), compile)).rejects.toThrow(
      SandboxError,
    );
  }
  await expect(
    readSandboxResult(reader(frame({ ...id, type: "stopped" })), compile),
  ).rejects.toMatchObject({ reason: "stopped" });
});

test("F3.1 只有阶段合法、终态完整的应用诊断可进入修复", async () => {
  const { compile, verify } = round();
  const { id, typecheck } = events(compile);
  const failure = {
    ...id,
    type: "application",
    stage: "typecheck",
    diagnostic: "src/App.tsx TS1234",
  };
  await expect(
    readSandboxResult(reader(typecheck, frame(failure)), compile),
  ).rejects.toBeInstanceOf(VerificationError);
  await expect(
    readSandboxResult(reader(frame({ ...failure, stage: "build" })), compile),
  ).rejects.toBeInstanceOf(VerificationError);
  const browser = events(verify);
  await expect(
    readSandboxResult(
      reader(
        browser.runtime,
        frame({ ...failure, ...browser.id, stage: "runtime" }),
      ),
      verify,
    ),
  ).rejects.toBeInstanceOf(VerificationError);
  for (const reason of [
    "timeout",
    "resource",
    "unknown",
    "browser",
    "dependency",
    "cleanup",
  ]) {
    await expect(
      readSandboxResult(
        reader(typecheck, frame({ ...id, type: "infrastructure", reason })),
        compile,
      ),
    ).rejects.toMatchObject({ name: "SandboxError", reason });
  }
  for (const parts of [
    [frame(failure)],
    [typecheck, frame(failure), frame(failure)],
    [typecheck, frame({ ...failure, stage: "runtime" })],
    [typecheck, frame({ ...failure, diagnostic: "中".repeat(1500) })],
  ]) {
    await expect(readSandboxResult(reader(...parts), compile)).rejects.toThrow(
      SandboxError,
    );
  }
});

test("F3.1 终态后连接异常复位不能当作正常 EOF", async () => {
  const { verify } = round();
  const { runtime, success } = events(verify);
  const read = reader(runtime, encodeControl(success));
  await expect(
    readSandboxResult(async (size) => {
      const data = await read(size);
      if (!data.length) throw new Error("private transport details");
      return data;
    }, verify),
  ).rejects.toMatchObject({
    name: "SandboxError",
    reason: "protocol",
    message: "构建执行环境不可用",
  });
});

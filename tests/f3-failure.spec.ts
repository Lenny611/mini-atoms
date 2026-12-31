import { expect, test } from "@playwright/test";
import { NextResponse } from "next/server";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createServer } from "node:net";
import { dirname, join } from "node:path";
import { mock } from "node:test";
import { fileURLToPath } from "node:url";
import * as mode from "../src/server/lib/build-mode";
import * as runtime from "../src/server/sandbox/runtime";
import * as connection from "../src/server/sandbox/connection";
import { serve } from "../src/server/sandbox/executor";
import {
  SandboxError,
  readRequest,
  encodeControl,
} from "../src/server/sandbox/protocol";
import { resolveGuest } from "../src/server/services/guest.service";
import { acceptPrompt } from "../src/server/services/project.service";
import { runNextJob } from "../src/server/workers/generation";
import { createTestDatabase } from "./helpers/database";

test("F3.6/F3.7 预检失败零请求，断连不修复、不回退，同项目下一任务可正常发布", async () => {
  const { db, url, dispose } = await createTestDatabase();
  const root = dirname(fileURLToPath(url));
  const path = "src/App.tsx";
  const goal = "展示书目";
  const responses = [
    {
      delivery: { scope: goal, simplified: [], deferred: [], limitations: [] },
      spec: { goal, interfaces: "书目", design: "列表" },
      tasks: [
        {
          id: "T1",
          goal,
          acceptance: [goal],
          dependencies: [],
          files: [{ path, action: "modify", description: goal }],
        },
      ],
    },
    {
      files: [
        { path, content: "export default function App(){return <p>书目</p>}" },
      ],
    },
  ];
  const replies = [...responses, ...responses];
  const env = process.env;
  const socketPath = join(root, "executor.sock");
  const received: string[] = [];
  const output = new Map([
    ["index.html", Buffer.from('<script src="./assets/main.js"></script>')],
    ["assets/main.js", Buffer.from('document.body.textContent="书目"')],
  ]);
  const server = createServer(async (socket) => {
    // Drop the first compile after typecheck starts, then serve both stages
    // over the same endpoint with deterministic compiler and browser results.
    if (received.length)
      return serve(
        socket,
        "serve",
        async () => "offline",
        undefined,
        async (request, sources, _signal, progress) => {
          received.push(request.jobId);
          expect(sources.get(path)?.toString()).toContain("书目");
          progress("typecheck");
          progress("build");
          return output;
        },
        async (request, files) => {
          received.push(request.jobId);
          expect(files).toEqual(output);
        },
      );
    socket.write("F3");
    const { message } = await readRequest(connection.socketReader(socket));
    const { jobId, framework, round, executionId, operation } = message;
    received.push(jobId);
    socket.end(
      encodeControl({
        jobId,
        framework,
        round,
        executionId,
        operation,
        type: "progress",
        stage: "typecheck",
      }),
    );
  });
  try {
    process.env = {
      ...env,
      DEEPSEEK_API_KEY: "offline",
      MODEL_MAX_RETRIES: "0",
      MODEL_MAX_REPAIRS: "2",
      PROJECT_TOKEN_LIMIT: "100000",
    };
    const fetch = mock.method(globalThis, "fetch", async () =>
      Response.json({
        choices: [
          {
            finish_reason: "stop",
            message: {
              role: "assistant",
              content: JSON.stringify(replies.shift()),
            },
          },
        ],
        usage: { total_tokens: 10 },
      }),
    );
    const guest = await resolveGuest(db, new NextResponse().cookies, false);
    const run = async (projectId?: string) => {
      const { jobId } = await acceptPrompt(db, guest, goal, projectId);
      expect(await runNextJob(db, root)).toBe(true);
      return db.job.findUniqueOrThrow({ where: { id: jobId } });
    };
    const invalid = mock.method(mode, "buildMode", () => {
      throw new SandboxError("configuration");
    });
    expect(await run()).toMatchObject({
      status: "failed",
      reason: expect.stringContaining("构建模式"),
    });
    expect(fetch.mock.callCount()).toBe(0);
    expect(await db.usageLog.count()).toBe(0);
    invalid.mock.restore();

    // Only replace Linux readiness and the endpoint. Send the real framed request.
    server.listen(socketPath);
    await once(server, "listening");
    mock.method(mode, "buildMode", () => "sandbox");
    mock.method(runtime, "checkRuntime", async () => ({}));
    const socketCheck = mock.method(connection, "checkSocket", async () => {});
    socketCheck.mock.mockImplementationOnce(async () => {
      throw new SandboxError("cleanup");
    });
    expect(await run()).toMatchObject({
      status: "failed",
      reason: expect.stringContaining("构建执行环境不可用"),
    });
    expect(fetch.mock.callCount()).toBe(0);
    expect(await db.usageLog.count()).toBe(0);

    const connect = connection.withExecutor;
    mock.method(connection, "withExecutor", ((kind, signal, run) =>
      connect(kind, signal, run, socketPath)) as typeof connect);
    const stopped = await run();
    expect(received).toEqual([stopped.id]);
    expect(stopped).toMatchObject({ status: "failed", progress: 72 });
    expect(fetch.mock.callCount()).toBe(2);
    expect(await db.usageLog.count()).toBe(2);
    expect(await db.version.count()).toBe(0);

    const next = await run(stopped.projectId);
    expect(received).toEqual([stopped.id, next.id, next.id]);
    expect(next).toMatchObject({ status: "succeeded", progress: 99 });
    expect(fetch.mock.callCount()).toBe(4);
    expect(await db.usageLog.count({ where: { jobId: next.id } })).toBe(2);
    const project = await db.project.findUniqueOrThrow({
      where: { id: stopped.projectId },
      include: { publishedVersion: true },
    });
    expect(project.publishedVersion).toMatchObject({
      jobId: next.id,
      number: 1,
    });
    for (const [file, bytes] of output)
      expect(
        await readFile(join(project.publishedVersion!.distPath, file)),
      ).toEqual(bytes);
  } finally {
    mock.restoreAll();
    process.env = env;
    server.close();
    await dispose();
  }
});

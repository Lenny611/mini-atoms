import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import { NextResponse } from "next/server";
import { runAttempt } from "../src/server/agent/attempt";
import { prepareCandidate } from "../src/server/agent/files";
import { createReadTools } from "../src/server/agent/read-tools";
import { runToolTask } from "../src/server/agent/tool-loop";
import { projectFiles } from "../src/server/lib/project-files";
import { resolveGuest } from "../src/server/services/guest.service";
import { claimNextJob } from "../src/server/services/job.service";
import { acceptPrompt } from "../src/server/services/project.service";
import { createTestDatabase } from "./helpers/database";

function call(id: string, name: string, args: object) {
  return {
    id,
    type: "function",
    function: { name, arguments: JSON.stringify(args) },
  };
}

test("R0 五轮八次读取后仍可调用工具，记录三次空正文和原始错误分支", async () => {
  const { db, url, dispose } = await createTestDatabase();
  const dataRoot = dirname(fileURLToPath(url));
  const env = process.env;
  const fetch = globalThis.fetch;
  try {
    const guest = await resolveGuest(db, new NextResponse().cookies, false);
    const prompt = "private-request";
    const job = await acceptPrompt(db, guest, prompt);
    await claimNextJob(db);
    const root = await projectFiles(dataRoot).candidateDirectory(
      job.projectId,
      job.jobId,
    );
    await prepareCandidate(resolve("templates/react"), root);
    // Synthetic inputs exercise possible branches. The historical paths are unknown.
    const read = (id: string, path: string) => call(id, "read_file", { path });
    const rounds = [
      [
        call("1", "list_files", { path: "src/hooks" }),
        call("2", "list_files", { path: "../private-dir" }),
      ],
      [read("3", "src/utils/books.ts"), read("4", "package-lock.json")],
      [
        read("7", "SPEC.md"),
        call("6", "search_files", { query: "private-query" }),
      ],
      [read("5", "/private-file")],
      [read("8", "SPEC.md")],
    ];
    process.env = {
      ...env,
      DEEPSEEK_API_KEY: "private-key",
      MODEL_MAX_RETRIES: "2",
      PROJECT_TOKEN_LIMIT: "100000",
    };
    const requests: string[] = [];
    globalThis.fetch = async (_url, init) => {
      const i = requests.length;
      requests.push(String(init?.body));
      const calls = rounds[i];
      const message = calls
        ? { tool_calls: calls, content: null }
        : { content: [null, "", " \n "][i - 5] };
      return Response.json({
        choices: [
          {
            finish_reason: calls ? "tool_calls" : "stop",
            message: {
              role: "assistant",
              reasoning_content: "private-reason",
              ...message,
            },
          },
        ],
        usage: { total_tokens: 10 },
      });
    };
    const scope = { ...job, taskId: "T2" };
    await expect(
      runToolTask(db, {
        ...scope,
        dataRoot,
        prompt,
        documents: { "SPEC.md": "private-source" },
      }),
    ).rejects.toMatchObject({ code: "EMPTY_OUTPUT" });
    expect(requests).toHaveLength(8);
    const results = JSON.parse(requests[5]).messages.filter(
      (m: { role: string }) => m.role === "tool",
    );
    for (const message of [...results.slice(0, 4), results[6]])
      expect(JSON.parse(message.content)).toEqual({
        ok: false,
        error: "NOT_FOUND",
      });
    const logs = await db.usageLog.findMany({
      where: scope,
      orderBy: [{ round: "asc" }, { attempt: "asc" }],
    });
    expect(logs).toHaveLength(8);
    logs.forEach((row, i) =>
      expect(row).toMatchObject({
        toolsEnabled: true,
        requestChars: requests[i].length,
        round: Math.min(6, i + 1),
        attempt: Math.max(1, i - 4),
        totalTokens: 10,
        recoveryStrategy: i < 6 ? "initial" : "output_retry",
      }),
    );
    expect(logs.flatMap((row) => row.tools ?? [])).toMatchObject([
      {
        targetType: "directory",
        path: "src/hooks",
        failureReason: "NO_VISIBLE_ENTRIES",
      },
      { failureReason: "INVALID_PATH" },
      {
        targetType: "file",
        path: "src/utils/books.ts",
        failureReason: "FILE_MISSING",
      },
      {
        targetType: "template",
        path: "package-lock.json",
        failureReason: "TEMPLATE_HIDDEN",
      },
      { targetType: "document", newInformation: true, paginated: false },
      { name: "search_files", newInformation: false },
      { failureReason: "INVALID_PATH" },
      { targetType: "document", newInformation: false, paginated: false },
    ]);
    expect(logs.slice(5)).toMatchObject(
      ["null", "empty", "whitespace"].map((contentType, i) => ({
        contentType,
        contentChars: [null, 0, 3][i],
        errorCode: "EMPTY_OUTPUT",
        finishReason: "stop",
      })),
    );
    expect(JSON.stringify(logs)).not.toContain("private-");
  } finally {
    globalThis.fetch = fetch;
    process.env = env;
    await dispose();
  }
});

test("R0 区分正文缺失、有效文本和请求失败", async () => {
  const { db, dispose } = await createTestDatabase();
  const env = process.env;
  const fetch = globalThis.fetch;
  try {
    const guest = await resolveGuest(db, new NextResponse().cookies, false);
    const job = await acceptPrompt(db, guest, "private-request");
    await claimNextJob(db);
    process.env = {
      ...env,
      DEEPSEEK_API_KEY: "private-key",
      PROJECT_TOKEN_LIMIT: "100000",
    };
    const text = '{"goal":"private-text"}';
    const messages = [{}, { content: text }];
    globalThis.fetch = async () =>
      messages.length
        ? Response.json({
            choices: [{ finish_reason: "stop", message: messages.shift() }],
          })
        : new Response(null, { status: 503 });
    const run = (attempt: number) =>
      runAttempt(
        db,
        { ...job, stage: "plan", attempt, recoveryStrategy: "initial" },
        { stage: "plan", system: "private-system", prompt: "private-request" },
        async () => true,
      );
    await run(1);
    await run(2);
    await expect(run(3)).rejects.toMatchObject({ code: "UPSTREAM" });
    const rows = await db.usageLog.findMany({
      where: job,
      orderBy: { attempt: "asc" },
    });
    expect(rows).toMatchObject([
      { contentType: "missing", contentChars: null, toolsEnabled: false },
      { contentType: "text", contentChars: text.length, toolsEnabled: false },
      {
        contentType: null,
        contentChars: null,
        errorCode: "UPSTREAM",
        requestChars: expect.any(Number),
      },
    ]);
    expect(JSON.stringify(rows)).not.toContain("private-");
  } finally {
    globalThis.fetch = fetch;
    process.env = env;
    await dispose();
  }
});

test("R0 敏感路径只记类别，无法判断的路径保持未知", async () => {
  const tools = createReadTools(resolve("templates/react"));
  for (const [path, reason] of [
    ["src/utils/private-key.ts", "FILE_MISSING"],
    ["src/hooks/apiToken.ts", "FILE_MISSING"],
    ["src/utils/sk-abcdef.ts", "FILE_MISSING"],
    ["../../private-file", "INVALID_PATH"],
    ["other/file.ts", "UNKNOWN"],
  ]) {
    const details = {};
    expect(await tools("read_file", { path }, Infinity, details)).toEqual({
      ok: false,
      error: "NOT_FOUND",
    });
    expect(details).toMatchObject({
      failureReason: reason,
      newInformation: false,
    });
    expect(JSON.stringify(details)).not.toContain(path);
  }
});

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { test, expect } from "@playwright/test";
import { NextResponse } from "next/server";
import { createReadTools } from "../src/server/agent/read-tools";
import {
  toolRoundInput,
  executeReadRound,
  runToolTask,
} from "../src/server/agent/tool-loop";
import { buildToolRequest } from "../src/server/lib/deepseek";
import { resolveGuest } from "../src/server/services/guest.service";
import { claimNextJob } from "../src/server/services/job.service";
import { acceptPrompt } from "../src/server/services/project.service";
import { createTestDatabase } from "./helpers/database";

test("G0.2 每次请求包含完整输入，用尽调用次数后关闭工具", () => {
  const request = (used: number, text: string) =>
    buildToolRequest({
      ...toolRoundInput([{ role: "user", content: text }], used),
      maxTokens: 16384,
    });
  const first = request(0, "");
  expect(first).toMatchObject({
    thinking: { type: "disabled" },
    stream: false,
    response_format: { type: "json_object" },
  });
  expect(first.tools?.map((tool) => tool.function.name).sort()).toEqual([
    "list_files",
    "read_file",
    "search_files",
  ]);
  expect(request(14, "").tools).toBeDefined();
  expect(request(15, "")).not.toHaveProperty("tools");
  const room = 200_000 - JSON.stringify(first).length;
  expect(() => request(0, "x".repeat(room))).not.toThrow();
  expect(() => request(0, "x".repeat(room + 1))).toThrow("输入限制");
});

test("G0.2 只读工具消息按 ID 配对，无效参数和未知工具不泄露输入", async () => {
  const dir = await mkdtemp(join(tmpdir(), "g0-loop-"));
  try {
    const tools = createReadTools(dir, { "SPEC.md": "测试规范" });
    const calls = [
      {
        id: "a",
        type: "function" as const,
        function: { name: "list_files", arguments: "{}" },
      },
      {
        id: "b",
        type: "function" as const,
        function: { name: "read_file", arguments: '{"path":"SPEC.md"}' },
      },
      {
        id: "c",
        type: "function" as const,
        function: { name: "read_file", arguments: "{" },
      },
      {
        id: "d",
        type: "function" as const,
        function: { name: "secret", arguments: "{}" },
      },
    ];
    const { messages, trace } = await executeReadRound(tools, calls, null);
    expect(messages[0]).toEqual({
      role: "assistant",
      content: null,
      tool_calls: calls,
    });
    expect(
      messages.slice(1).map((m) => m.role === "tool" && m.tool_call_id),
    ).toEqual(["a", "b", "c", "d"]);
    expect(messages[2].content).toContain("测试规范");
    expect(trace.map((c) => c.ok)).toEqual([true, true, false, false]);
    expect(JSON.stringify(trace)).not.toContain("secret");
    await expect(
      executeReadRound(tools, [calls[0], calls[0]], null),
    ).rejects.toThrow("标识无效");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("G0.2 额度耗尽时在创建候选或发起模型请求前停止", async () => {
  const { db, url, dispose } = await createTestDatabase();
  const original = process.env.PROJECT_TOKEN_LIMIT;
  try {
    const guest = await resolveGuest(db, new NextResponse().cookies, false);
    const prompt = "建立计数器";
    const task = await acceptPrompt(db, guest, prompt);
    await claimNextJob(db);
    process.env.PROJECT_TOKEN_LIMIT = "0";
    await expect(
      runToolTask(db, {
        taskId: "T1",
        ...task,
        prompt,
        dataRoot: dirname(fileURLToPath(url)),
      }),
    ).rejects.toMatchObject({ code: "BUDGET_EXCEEDED" });
    expect(await db.usageLog.count()).toBe(0);
  } finally {
    if (original === undefined) delete process.env.PROJECT_TOKEN_LIMIT;
    else process.env.PROJECT_TOKEN_LIMIT = original;
    await dispose();
  }
});

test("G0.2 同轮多次读取共享剩余请求空间，结果按需分页", async () => {
  const dir = await mkdtemp(join(tmpdir(), "g0-loop-"));
  try {
    const tools = createReadTools(dir, { "SPEC.md": "\\".repeat(24000) });
    const history = [{ role: "user" as const, content: "y".repeat(22000) }];
    const calls = ["first", "second"].map((id) => ({
      id,
      type: "function" as const,
      function: { name: "read_file", arguments: '{"path":"SPEC.md"}' },
    }));
    const { messages, trace } = await executeReadRound(
      tools,
      calls,
      null,
      history,
    );
    expect(trace.every((t) => t.ok)).toBe(true);
    for (const message of messages.slice(1))
      expect(JSON.parse(String(message.content))).toMatchObject({
        truncated: true,
      });
    expect(() => toolRoundInput([...history, ...messages], 1)).not.toThrow();
    await expect(
      executeReadRound(tools, calls, null, [
        { role: "user", content: "x".repeat(200_000) },
      ]),
    ).rejects.toThrow("输入限制");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

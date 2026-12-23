import { validateAttempt } from "../src/server/agent/attempt";
import { FilePlanError } from "../src/server/agent/files";
import { retryDelayMs } from "../src/server/agent/model";
import { parseModelOutput } from "../src/server/agent/protocol";
import { executeReadRound } from "../src/server/agent/tool-loop";
import { createReadTools } from "../src/server/agent/read-tools";
import { mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { expect, test } from "@playwright/test";
import { NextResponse } from "next/server";
import { resolveGuest } from "../src/server/services/guest.service";
import { acceptPrompt } from "../src/server/services/project.service";
import {
  checkProjectBudget,
  recordUsage,
  updateUsage,
} from "../src/server/services/usage.service";
import { createTestDatabase } from "./helpers/database";

test("G1 增量迁移保留已有用量和归属，新增诊断为空", () => {
  const db = new DatabaseSync(":memory:");
  try {
    const migrate = (name: string) =>
      db.exec(
        readFileSync("prisma/migrations/" + name + "/migration.sql", "utf8"),
      );
    migrate("20261222000100_init");
    db.exec(`
      INSERT INTO guests(id,token_hash,expires_at) VALUES ('guest','hash',CURRENT_TIMESTAMP);
      INSERT INTO projects(id,guest_id,name,updated_at) VALUES ('p','guest','记账',CURRENT_TIMESTAMP);
      INSERT INTO jobs(id,project_id,status,stage,updated_at) VALUES ('j','p','running','规划',CURRENT_TIMESTAMP);
      INSERT INTO usage_logs(id,project_id,job_id,stage,model,total_tokens) VALUES ('old','p','j','plan','deepseek-flash',22);
    `);
    migrate("20261222000200_usage_diagnostics");
    expect(db.prepare("SELECT * FROM usage_logs").get()).toMatchObject({
      id: "old",
      project_id: "p",
      job_id: "j",
      total_tokens: 22,
      task_id: null,
      attempt: null,
      round: null,
      finish_reason: null,
      duration_ms: null,
      reasoning_tokens: null,
      error_code: null,
      tools: null,
      tool_count: null,
    });
    migrate("20261222000300_tasks");
    migrate("20261222000400_request_diagnostics");
    migrate("20261223000100_plan_diagnostic");
    expect(db.prepare("SELECT * FROM usage_logs").get()).toMatchObject({
      id: "old",
      total_tokens: 22,
      tools_enabled: null,
      request_chars: null,
      content_type: null,
      content_chars: null,
      recovery_strategy: null,
      plan_diagnostic: null,
    });
    expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
  } finally {
    db.close();
  }
});

test("G1 同次请求补记诊断不重复计量，工具和思考正文不落库", async () => {
  const { db, dispose } = await createTestDatabase();
  try {
    const guest = await resolveGuest(db, new NextResponse().cookies, false);
    const task = await acceptPrompt(db, guest, "记账");
    const meta = {
      ...task,
      stage: "generate",
      model: "deepseek-flash",
      taskId: "T1",
      attempt: 1,
      round: 1,
      durationMs: 17,
      finishReason: "tool_calls",
      prompt: "sensitive payload",
    };
    const usage = {
      prompt_tokens: 5,
      completion_tokens: 10,
      completion_tokens_details: { reasoning_tokens: 8 },
      reasoning_content: "sensitive payload",
    };
    const log = await recordUsage(db, meta, usage);
    const tool = {
      name: "read_file",
      durationMs: 1,
      resultChars: 30,
      truncated: true,
      arguments: "sensitive payload",
      content: "sensitive payload",
    };
    await updateUsage(db, log.id, { tools: [tool] });
    await updateUsage(db, log.id, { errorCode: "INVALID_JSON" });
    const row = await db.usageLog.findUniqueOrThrow({ where: { id: log.id } });
    expect(row).toMatchObject({
      taskId: "T1",
      round: 1,
      attempt: 1,
      finishReason: "tool_calls",
      durationMs: 17,
      totalTokens: 15,
      reasoningTokens: 8,
      toolCount: 1,
      tools: [
        { name: "read_file", durationMs: 1, resultChars: 30, truncated: true },
      ],
      errorCode: "INVALID_JSON",
    });
    expect(JSON.stringify(row)).not.toContain("sensitive payload");
    expect(await db.usageLog.count()).toBe(1);
    const retry = await recordUsage(
      db,
      { ...meta, attempt: 2, finishReason: null, errorCode: "TIMEOUT" },
      null,
    );
    expect(retry).toMatchObject({
      attempt: 2,
      totalTokens: null,
      reasoningTokens: null,
      errorCode: "TIMEOUT",
      finishReason: null,
    });
    expect(await checkProjectBudget(db, task.projectId, 100)).toBe(85);
  } finally {
    await dispose();
  }
});

test("G1 截断直接停止，JSON 与文件错误可重试，各次校验沿用原记录", async () => {
  const { db, dispose } = await createTestDatabase();
  try {
    const guest = await resolveGuest(db, new NextResponse().cookies, false);
    const task = await acceptPrompt(db, guest, "计数器");
    const meta = {
      ...task,
      model: "deepseek-flash",
      stage: "modify",
      taskId: "T1",
    };
    for (const [index, code] of [
      "INVALID_JSON",
      "FILE_MISMATCH",
      "OUTPUT_TRUNCATED",
    ].entries()) {
      const row = await recordUsage(
        db,
        {
          ...meta,
          attempt: index + 1,
          finishReason: index === 2 ? "length" : "stop",
        },
        { total_tokens: 5 },
      );
      const failure = await validateAttempt(db, row, async () => {
        if (index === 1) throw new FilePlanError("sensitive payload");
        return parseModelOutput("code", "{", "stop");
      }).catch((e: unknown) => e);
      expect(failure).toMatchObject({ code });
      expect(retryDelayMs(failure, 0, 2)).toBe(index === 2 ? null : 1000);
      const updated = await db.usageLog.findUniqueOrThrow({
        where: { id: row.id },
      });
      expect(updated).toMatchObject({
        errorCode: code,
        totalTokens: 5,
        attempt: index + 1,
      });
      expect(JSON.stringify(updated)).not.toContain("sensitive payload");
    }
    expect(await db.usageLog.count()).toBe(3);
    expect(await checkProjectBudget(db, task.projectId, 100)).toBe(85);
  } finally {
    await dispose();
  }
});

test("G1 同轮工具仅更新模型记录，只保留安全路径，忽略原文和未知工具名", async () => {
  const { db, url, dispose } = await createTestDatabase();
  try {
    const guest = await resolveGuest(db, new NextResponse().cookies, false);
    const task = await acceptPrompt(db, guest, "计数器");
    const row = await recordUsage(
      db,
      {
        ...task,
        model: "deepseek-flash",
        stage: "generate",
        taskId: "T1",
        round: 1,
        attempt: 1,
        finishReason: "tool_calls",
      },
      { total_tokens: 12 },
    );
    const dir = join(dirname(fileURLToPath(url)), "candidate");
    await mkdir(dir);
    const tools = createReadTools(dir, {
      "SPEC.md": "private text".repeat(1300),
    });
    const result = await validateAttempt(db, row, (diagnostics) =>
      executeReadRound(
        tools,
        [
          {
            type: "function",
            id: "a",
            function: { name: "read_file", arguments: '{"path":"SPEC.md"}' },
          },
          {
            type: "function",
            id: "b",
            function: { name: "private_name", arguments: "{}" },
          },
        ],
        null,
        [],
        0,
        diagnostics,
      ),
    );
    expect(result.trace.map((t) => t.ok)).toEqual([true, false]);
    const logs = await db.usageLog.findMany({ where: task });
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({
      toolCount: 2,
      tools: [
        {
          name: "read_file",
          path: "SPEC.md",
          paginated: true,
          truncated: true,
          resultChars: expect.any(Number),
          durationMs: expect.any(Number),
        },
        { name: "unknown", errorCode: "UNKNOWN_TOOL" },
      ],
    });
    expect(JSON.stringify(logs)).not.toContain("private");
  } finally {
    await dispose();
  }
});

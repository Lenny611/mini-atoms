import { expect, test } from "@playwright/test";
import { NextResponse } from "next/server";
import "../src/server/lib/local-env";
import { callModel } from "../src/server/agent/model";
import {
  parseModelOutput,
  ModelOutputError,
} from "../src/server/agent/protocol";
import { modelLimits } from "../src/server/lib/model-config";
import { resolveGuest } from "../src/server/services/guest.service";
import { acceptPrompt } from "../src/server/services/project.service";
import { claimNextJob } from "../src/server/services/job.service";
import { checkBudget } from "../src/server/services/usage.service";
import { createTestDatabase } from "./helpers/database";

test("B4 真实 DeepSeek 规划、生成和用量对账", async () => {
  if (
    process.env.npm_lifecycle_event !== "test:model" ||
    !process.env.DEEPSEEK_API_KEY?.trim()
  )
    throw new Error(
      "请配置 DEEPSEEK_API_KEY 并用 npm run test:model 显式执行。",
    );
  test.setTimeout(0);
  const { db, dispose } = await createTestDatabase();
  try {
    const guest = await resolveGuest(db, new NextResponse().cookies, true);
    const prompt =
      "做一个简单 React + TypeScript 记账应用，录入支出并显示合计。只修改已有的 src/App.tsx，默认导出 App，不使用第三方库。";
    const task = await acceptPrompt(db, guest, prompt);
    await claimNextJob(db);
    const plan = await callModel(db, { ...task, stage: "plan", prompt });
    const code = await callModel(db, {
      ...task,
      stage: "generate",
      prompt: JSON.stringify({ prompt, plan }),
    });
    expect(code.files.length).toBeGreaterThan(0);
    for (const [kind, output] of [
      ["plan", plan],
      ["code", code],
    ] as const) {
      const text = JSON.stringify(output);
      for (const invalid of [
        "",
        text.slice(0, -1),
        JSON.stringify({ ...output, files: undefined }),
      ]) {
        expect(() => parseModelOutput(kind, invalid, "stop")).toThrow(
          ModelOutputError,
        );
      }
    }
    const calls = await db.usageLog.findMany({ where: task });
    for (const stage of ["plan", "generate"]) {
      expect(
        calls.some((c) => c.stage === stage && c.totalTokens !== null),
      ).toBe(true);
    }
    const used = calls.reduce((sum, c) => sum + (c.totalTokens ?? 0), 0);
    expect(used).toBeGreaterThan(0);
    expect(await checkBudget(db, task, used + 1)).toBe(1);
    await expect(checkBudget(db, task, used)).rejects.toMatchObject({
      code: "BUDGET_EXCEEDED",
    });
    console.info(
      "请求次数",
      calls.length,
      "已知 Token",
      used,
      "项目限额",
      modelLimits().PROJECT_TOKEN_LIMIT,
    );
  } finally {
    await dispose();
  }
});

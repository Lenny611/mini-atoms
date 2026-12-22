import { test, expect } from "@playwright/test";
import { NextResponse } from "next/server";
import { resolveGuest } from "../src/server/services/guest.service";
import { claimNextJob, stopJob } from "../src/server/services/job.service";
import { acceptPrompt } from "../src/server/services/project.service";
import {
  BudgetExceededError,
  checkBudget,
  checkProjectBudget,
  recordUsage,
  usageCounts,
} from "../src/server/services/usage.service";
import { createTestDatabase } from "./helpers/database";

test("B4.4 额度检查仅允许当前项目执行中的任务", async () => {
  const { db, dispose } = await createTestDatabase();
  try {
    const guest = await resolveGuest(db, new NextResponse().cookies, true);
    const first = await acceptPrompt(db, guest, "记账");
    await expect(checkBudget(db, first, 100)).rejects.toThrow("执行中任务");
    await claimNextJob(db);
    const second = await acceptPrompt(db, guest, "待办");
    await claimNextJob(db);
    await expect(checkProjectBudget(db, first.projectId, 0)).rejects.toThrow(
      BudgetExceededError,
    );
    await expect(checkBudget(db, first, 0)).rejects.toThrow(
      BudgetExceededError,
    );
    await expect(checkBudget(db, first, NaN)).rejects.toThrow(RangeError);
    expect(await checkBudget(db, second, 100)).toBe(100);
    const mismatch = { ...first, projectId: second.projectId };
    await expect(checkBudget(db, mismatch, 100)).rejects.toThrow("执行中任务");
    await expect(
      recordUsage(db, {
        ...mismatch,
        stage: "plan",
        model: "deepseek-flash",
      }),
    ).rejects.toMatchObject({ code: "P2003" });
    expect(await db.usageLog.count()).toBe(0);
    await stopJob(db, first.jobId, "额度不足");
    await expect(checkBudget(db, first, 100)).rejects.toThrow("执行中任务");
  } finally {
    await dispose();
  }
});

test("B4.4 用量字段缺失保留空值，完整分项可求和，零值不丢失", () => {
  expect(usageCounts()).toEqual({
    inputTokens: null,
    outputTokens: null,
    totalTokens: null,
  });
  expect(usageCounts({ prompt_tokens: 0 })).toEqual({
    inputTokens: 0,
    outputTokens: null,
    totalTokens: null,
  });
  expect(
    usageCounts({ prompt_tokens: 4, completion_tokens: 8 }).totalTokens,
  ).toBe(12);
  expect(usageCounts({ total_tokens: 0 }).totalTokens).toBe(0);
  expect(() => usageCounts({ total_tokens: -1 })).toThrow();
});

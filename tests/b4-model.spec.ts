import { expect, test } from "@playwright/test";
import { NextResponse } from "next/server";
import { callModel, retryDelayMs } from "../src/server/agent/model";
import { modelLimits } from "../src/server/lib/model-config";
import { ModelOutputError } from "../src/server/agent/protocol";
import {
  DeepSeekConfigError,
  DeepSeekRequestError,
} from "../src/server/lib/deepseek";
import { resolveGuest } from "../src/server/services/guest.service";
import { acceptPrompt } from "../src/server/services/project.service";
import { claimNextJob } from "../src/server/services/job.service";
import { BudgetExceededError } from "../src/server/services/usage.service";
import { createTestDatabase } from "./helpers/database";

test("B4 环境变量可调整限额、超时与重试，拒绝无效配置", () => {
  expect(modelLimits({})).toEqual({
    PROJECT_TOKEN_LIMIT: 100000,
    MODEL_TIMEOUT_MS: 120000,
    MODEL_MAX_REPAIRS: 2,
    MODEL_MAX_RETRIES: 2,
  });
  expect(
    modelLimits({
      PROJECT_TOKEN_LIMIT: "500",
      MODEL_TIMEOUT_MS: "1000",
      MODEL_MAX_RETRIES: "0",
    }),
  ).toEqual({
    PROJECT_TOKEN_LIMIT: 500,
    MODEL_TIMEOUT_MS: 1000,
    MODEL_MAX_REPAIRS: 2,
    MODEL_MAX_RETRIES: 0,
  });
  for (const config of [
    { PROJECT_TOKEN_LIMIT: "-1" },
    { MODEL_TIMEOUT_MS: "0" },
    { MODEL_MAX_RETRIES: "1.5" },
  ]) {
    expect(() => modelLimits(config)).toThrow("配置无效");
  }
});

test("B4 受理与调用前均拦截零额度，缺少密钥不发请求、不写消耗", async () => {
  const { db, dispose } = await createTestDatabase();
  const env = process.env;
  try {
    process.env = { ...env, PROJECT_TOKEN_LIMIT: "0", DEEPSEEK_API_KEY: "" };
    const guest = await resolveGuest(db, new NextResponse().cookies, true);
    await expect(acceptPrompt(db, guest, "记账")).rejects.toThrow(
      BudgetExceededError,
    );
    expect(await db.project.count()).toBe(0);
    process.env.PROJECT_TOKEN_LIMIT = "100000";
    const task = await acceptPrompt(db, guest, "记账");
    await claimNextJob(db);
    const call = () =>
      callModel(db, { ...task, stage: "plan", prompt: "记账" });
    process.env.PROJECT_TOKEN_LIMIT = "0";
    await expect(call()).rejects.toThrow(BudgetExceededError);
    process.env.PROJECT_TOKEN_LIMIT = "100000";
    await expect(call()).rejects.toThrow(DeepSeekConfigError);
    expect(await db.usageLog.count()).toBe(0);
  } finally {
    process.env = env;
    await dispose();
  }
});

test("B4.3 请求和解析共用重试上限，授权和余额问题不重试", () => {
  const transient = new DeepSeekRequestError("TIMEOUT");
  const malformed = new ModelOutputError("模型输出为空");
  expect(retryDelayMs(transient, 0, 2)).toBe(1000);
  expect(retryDelayMs(malformed, 1, 2)).toBe(2000);
  expect(retryDelayMs(transient, 2, 2)).toBeNull();
  expect(retryDelayMs(malformed, 0, 0)).toBeNull();
  expect(retryDelayMs(new DeepSeekRequestError("AUTH"), 0, 2)).toBeNull();
  expect(retryDelayMs(new BudgetExceededError(), 0, 2)).toBeNull();
});

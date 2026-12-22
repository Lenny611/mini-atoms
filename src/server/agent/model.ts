import { setTimeout as delay } from "node:timers/promises";
import type { PrismaClient } from "@prisma/client";
import {
  DEEPSEEK_MODEL,
  DeepSeekConfigError,
  isRetryable,
  requestCompletion,
  type ModelStage,
} from "../lib/deepseek";
import { modelLimits } from "../lib/model-config";
import { checkBudget, recordUsage } from "../services/usage.service";
import {
  MODEL_PROTOCOLS,
  ModelOutputError,
  parseModelOutput,
  type ModelOutput,
} from "./protocol";

type ModelCall = {
  projectId: string;
  jobId: string;
  prompt: string;
};

type PlanCall = ModelCall & {
  stage: "plan";
  validate?: (plan: ModelOutput<"plan">) => void;
};

type CodeCall = ModelCall & {
  stage: Exclude<ModelStage, "plan">;
  validate?: (code: ModelOutput<"code">) => Promise<void>;
};

// Both transport and JSON failures share one retry budget.
export function retryDelayMs(error: unknown, retries: number, limit: number) {
  if (
    retries >= limit ||
    !(isRetryable(error) || error instanceof ModelOutputError)
  )
    return null;
  return 1000 * 2 ** retries;
}

export function callModel(
  db: PrismaClient,
  call: PlanCall,
): Promise<ModelOutput<"plan">>;
export function callModel(
  db: PrismaClient,
  call: CodeCall,
): Promise<ModelOutput<"code">>;
export async function callModel(db: PrismaClient, call: PlanCall | CodeCall) {
  const { projectId, jobId, stage, prompt } = call;
  const kind = stage === "plan" ? "plan" : "code";
  const system = MODEL_PROTOCOLS[kind];
  const limits = modelLimits();
  const task = { projectId, jobId, stage, model: DEEPSEEK_MODEL };
  let feedback = "";
  for (let attempt = 0; ; attempt++) {
    const remaining = await checkBudget(db, task, limits.PROJECT_TOKEN_LIMIT);
    // Persist usage even for malformed or truncated answers. A storage error
    // must not trigger another billable request.
    let received = false;
    try {
      const response = await requestCompletion({
        stage,
        system: system + feedback,
        prompt,
        maxTokens: Math.min(remaining, kind === "plan" ? 4096 : 16384),
        timeoutMs: limits.MODEL_TIMEOUT_MS,
      });
      received = true;
      await recordUsage(db, task, response?.usage);
      const choice = response?.choices?.[0];
      const content = choice?.message?.content ?? null;
      const finish = choice?.finish_reason ?? "";
      if (call.stage === "plan") {
        const plan = parseModelOutput("plan", content, finish);
        call.validate?.(plan);
        return plan;
      }
      const code = parseModelOutput("code", content, finish);
      await call.validate?.(code);
      return code;
    } catch (error) {
      if (error instanceof DeepSeekConfigError) throw error;
      if (!received) await recordUsage(db, task, null);
      const wait = retryDelayMs(error, attempt, limits.MODEL_MAX_RETRIES);
      if (wait === null) throw error;
      if (error instanceof ModelOutputError) {
        feedback =
          kind === "plan"
            ? "\n上次输出校验未通过。请核对 JSON 结构、允许的文件路径和文件是否已存在。"
            : "\n上次输出校验未通过。请严格按计划返回 JSON，逐个文件提供非空完整源码，不要遗漏、重复或增加文件。";
      }
      await delay(wait);
    }
  }
}

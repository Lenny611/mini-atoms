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
  stage: ModelStage;
  prompt: string;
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
  call: ModelCall & { stage: "plan" },
): Promise<ModelOutput<"plan">>;
export function callModel(
  db: PrismaClient,
  call: ModelCall & { stage: Exclude<ModelStage, "plan"> },
): Promise<ModelOutput<"code">>;
export async function callModel(db: PrismaClient, call: ModelCall) {
  const { projectId, jobId, stage, prompt } = call;
  const kind = stage === "plan" ? "plan" : "code";
  const system = MODEL_PROTOCOLS[kind];
  const limits = modelLimits();
  const task = { projectId, jobId, stage, model: DEEPSEEK_MODEL };
  for (let attempt = 0; ; attempt++) {
    const remaining = await checkBudget(db, task, limits.PROJECT_TOKEN_LIMIT);
    // Persist usage even for malformed or truncated answers. A storage error
    // must not trigger another billable request.
    let received = false;
    try {
      const response = await requestCompletion({
        stage,
        system,
        prompt,
        maxTokens: Math.min(remaining, kind === "plan" ? 4096 : 16384),
        timeoutMs: limits.MODEL_TIMEOUT_MS,
      });
      received = true;
      await recordUsage(db, task, response?.usage);
      const choice = response?.choices?.[0];
      return parseModelOutput(
        kind,
        choice?.message?.content ?? null,
        choice?.finish_reason ?? "",
      );
    } catch (error) {
      if (error instanceof DeepSeekConfigError) throw error;
      if (!received) await recordUsage(db, task, null);
      const wait = retryDelayMs(error, attempt, limits.MODEL_MAX_RETRIES);
      if (wait === null) throw error;
      await delay(wait);
    }
  }
}

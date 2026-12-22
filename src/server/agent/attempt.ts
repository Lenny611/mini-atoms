import type { PrismaClient } from "@prisma/client";
import type OpenAI from "openai";
import {
  DEEPSEEK_MODEL,
  DeepSeekConfigError,
  DeepSeekRequestError,
  requestCompletion,
  type ModelStage,
} from "../lib/deepseek";
import { modelLimits } from "../lib/model-config";
import {
  checkBudget,
  recordUsage,
  updateUsage,
  type ToolDiagnostic,
} from "../services/usage.service";
import { ModelOutputError } from "./protocol";

type Attempt = {
  projectId: string;
  jobId: string;
  stage: ModelStage;
  taskId?: string;
  attempt: number;
  round?: number;
};
type Payload<T> = T extends unknown
  ? Omit<T, "timeoutMs" | "maxTokens">
  : never;
type Request = Payload<Parameters<typeof requestCompletion>[0]>;
type Completion = OpenAI.Chat.ChatCompletion;

// Count the serialized envelope, including JSON escaping, before sending it.
export function remainingInput(body: unknown) {
  const remaining = 32000 - JSON.stringify(body).length;
  if (remaining < 0)
    throw new ModelOutputError("模型请求超过输入限制", "INPUT_LIMIT");
  return remaining;
}

function elapsed(start: number) {
  return Math.round(performance.now() - start);
}

// The charge precedes parsing. Validation and tool diagnostics amend that row.
export async function runAttempt<T>(
  db: PrismaClient,
  meta: Attempt,
  request: Request,
  consume: (
    choice: Completion["choices"][number] | undefined,
    tools: ToolDiagnostic[],
  ) => Promise<T>,
) {
  const limits = modelLimits();
  const task = { ...meta, model: DEEPSEEK_MODEL };
  const remaining = await checkBudget(db, task, limits.PROJECT_TOKEN_LIMIT);
  const start = performance.now();
  let response: Completion;
  try {
    response = await requestCompletion({
      ...request,
      timeoutMs: limits.MODEL_TIMEOUT_MS,
      maxTokens: Math.min(remaining, meta.stage === "plan" ? 4096 : 16384),
    });
  } catch (error) {
    if (error instanceof DeepSeekConfigError) throw error;
    await recordUsage(
      db,
      {
        ...task,
        durationMs: elapsed(start),
        errorCode:
          error instanceof DeepSeekRequestError ? error.code : "UNKNOWN",
      },
      null,
    );
    throw error;
  }
  const choice = response.choices?.[0];
  const row = await recordUsage(
    db,
    {
      ...task,
      durationMs: elapsed(start),
      finishReason: choice?.finish_reason,
    },
    response.usage,
  );
  return validateAttempt(db, row, (tools) => consume(choice, tools));
}

export async function validateAttempt<T>(
  db: PrismaClient,
  row: { id: string; finishReason: string | null },
  validate: (tools: ToolDiagnostic[]) => Promise<T>,
) {
  const tools: ToolDiagnostic[] = [];
  let result: T;
  try {
    if (row.finishReason === "length")
      throw new ModelOutputError("模型输出被截断", "OUTPUT_TRUNCATED");
    result = await validate(tools);
  } catch (error) {
    await updateUsage(db, row.id, {
      errorCode:
        error instanceof ModelOutputError ? error.code : "PROCESSING_ERROR",
      tools: tools.length ? tools : undefined,
    });
    throw error;
  }
  if (tools.length) await updateUsage(db, row.id, { tools });
  return result;
}

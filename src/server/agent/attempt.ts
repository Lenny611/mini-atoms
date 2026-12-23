import type { PrismaClient } from "@prisma/client";
import type OpenAI from "openai";
import {
  buildRequest,
  buildToolRequest,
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
  type RecoveryStrategy,
  type ToolDiagnostic,
} from "../services/usage.service";
import { FilePlanError } from "./files";
import { ModelOutputError } from "./protocol";

type Attempt = {
  projectId: string;
  jobId: string;
  stage: ModelStage;
  taskId?: string;
  attempt: number;
  recoveryStrategy: RecoveryStrategy;
  round?: number;
};
type Payload<T> = T extends unknown
  ? Omit<T, "timeoutMs" | "maxTokens">
  : never;
type Request = Payload<Parameters<typeof requestCompletion>[0]>;
type Completion = OpenAI.Chat.ChatCompletion;

export const MAX_INPUT_CHARS = 200_000;

// Count the serialized envelope, including JSON escaping, before sending it.
export function remainingInput(body: unknown) {
  const remaining = MAX_INPUT_CHARS - JSON.stringify(body).length;
  if (remaining < 0)
    throw new ModelOutputError("模型请求超过输入限制", "INPUT_LIMIT");
  return remaining;
}

function elapsed(start: number) {
  return Math.round(performance.now() - start);
}

function contentType(value: unknown) {
  if (value === undefined) return "missing";
  if (value === null) return "null";
  if (typeof value !== "string") return "other";
  if (!value.length) return "empty";
  return value.trim() ? "text" : "whitespace";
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
  const maxTokens = Math.min(remaining, meta.stage === "plan" ? 4096 : 16384);
  const body =
    "messages" in request
      ? buildToolRequest({ ...request, maxTokens })
      : buildRequest({ ...request, maxTokens });
  const diagnostics = {
    ...task,
    requestChars: JSON.stringify(body).length,
    toolsEnabled: "tools" in body && !!body.tools?.length,
  };
  const start = performance.now();
  let response: Completion;
  try {
    response = await requestCompletion({
      ...request,
      timeoutMs: limits.MODEL_TIMEOUT_MS,
      maxTokens,
    });
  } catch (error) {
    if (error instanceof DeepSeekConfigError) throw error;
    await recordUsage(
      db,
      {
        ...diagnostics,
        durationMs: elapsed(start),
        errorCode:
          error instanceof DeepSeekRequestError ? error.code : "UNKNOWN",
      },
      null,
    );
    throw error;
  }
  const choice = response.choices?.[0];
  const content = choice?.message?.content;
  const row = await recordUsage(
    db,
    {
      ...diagnostics,
      contentType: contentType(content),
      contentChars: typeof content === "string" ? content.length : null,
      durationMs: elapsed(start),
      finishReason: choice?.finish_reason,
    },
    response.usage,
  );
  return validateAttempt(db, row, (tools) => consume(choice, tools));
}

export async function validateAttempt<T>(
  db: PrismaClient,
  row: { id: string; stage: string; finishReason: string | null },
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
      planDiagnostic:
        row.stage === "plan" && error instanceof FilePlanError
          ? error.diagnostic
          : undefined,
      tools: tools.length ? tools : undefined,
    });
    throw error;
  }
  if (tools.length) await updateUsage(db, row.id, { tools });
  return result;
}

import { FRAMEWORKS, type FrameworkConfig } from "../lib/framework";
import type { RecoveryStrategy } from "../services/usage.service";
import { setTimeout as delay } from "node:timers/promises";
import type { PrismaClient } from "@prisma/client";
import { buildRequest, isRetryable, type ModelStage } from "../lib/deepseek";
import { modelLimits } from "../lib/model-config";
import { planFeedback } from "./plan-feedback";
import { remainingInput, runAttempt } from "./attempt";
import {
  MODEL_PROTOCOLS,
  taskPlanProtocol,
  ModelOutputError,
  PlanLimitError,
  parseModelOutput,
  type ModelOutput,
} from "./protocol";

type ModelCall = {
  projectId: string;
  jobId: string;
  prompt: string;
  taskId?: string;
  round?: number;
};

type PlanCall = ModelCall & {
  stage: "plan";
  protocol?: "plan";
  validate?: (plan: ModelOutput<"plan">) => void;
};

type TaskPlanCall = ModelCall & {
  stage: "plan";
  protocol: "taskPlan";
  framework?: FrameworkConfig;
  validate: (plan: ModelOutput<"taskPlan">) => void;
};

type CodeCall = ModelCall & {
  stage: Exclude<ModelStage, "plan">;
  validate?: (code: ModelOutput<"code">) => Promise<void>;
};

// Both transport and JSON failures share one retry budget.
export function retryDelayMs(
  error: unknown,
  retries: number,
  limit: number,
  canShortenPlan = false,
) {
  if (
    retries >= limit ||
    (error instanceof ModelOutputError &&
      (error.code === "INPUT_LIMIT" ||
        (error.code === "OUTPUT_TRUNCATED" && !canShortenPlan))) ||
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
export function callModel(
  db: PrismaClient,
  call: TaskPlanCall,
): Promise<ModelOutput<"taskPlan">>;
export async function callModel(
  db: PrismaClient,
  call: PlanCall | TaskPlanCall | CodeCall,
) {
  const { projectId, jobId, stage, prompt } = call;
  const kind = call.stage === "plan" ? (call.protocol ?? "plan") : "code";
  const framework =
    call.stage === "plan" && call.protocol === "taskPlan"
      ? (call.framework ?? FRAMEWORKS.react)
      : FRAMEWORKS.react;
  const system =
    kind === "taskPlan" ? taskPlanProtocol(framework) : MODEL_PROTOCOLS[kind];
  const limits = modelLimits();
  let recoveryStrategy: RecoveryStrategy = "initial";
  let feedback = "";
  let shortenedPlan = false;
  for (let attempt = 0; ; attempt++) {
    try {
      const request = {
        stage,
        system: system + feedback,
        prompt,
      };
      if (kind === "taskPlan" || stage === "repair")
        remainingInput(
          buildRequest({
            ...request,
            maxTokens: stage === "plan" ? 4096 : 16384,
          }),
        );
      return await runAttempt(
        db,
        {
          projectId,
          jobId,
          recoveryStrategy,
          stage,
          taskId: call.taskId,
          round: call.round,
          attempt: attempt + 1,
        },
        request,
        async (choice) => {
          const content = choice?.message?.content ?? null;
          const finish = choice?.finish_reason ?? "";
          if (call.stage === "plan") {
            if (call.protocol === "taskPlan") {
              const plan = parseModelOutput("taskPlan", content, finish);
              call.validate(plan);
              return plan;
            }
            const plan = parseModelOutput("plan", content, finish);
            call.validate?.(plan);
            return plan;
          }
          const code = parseModelOutput("code", content, finish);
          await call.validate?.(code);
          return code;
        },
      );
    } catch (error) {
      const wait = retryDelayMs(
        error,
        attempt,
        limits.MODEL_MAX_RETRIES,
        stage === "plan" && !shortenedPlan,
      );
      if (wait === null) throw error;
      recoveryStrategy =
        error instanceof ModelOutputError ? "output_retry" : "transport_retry";
      if (
        stage === "plan" &&
        error instanceof ModelOutputError &&
        error.code === "OUTPUT_TRUNCATED"
      ) {
        shortenedPlan = true;
        feedback =
          "\n上次规划输出被截断。请精简任务和说明，保留核心交互，返回完整的 JSON 计划。";
      } else if (kind === "taskPlan" && error instanceof PlanLimitError) {
        feedback = `\n上次规划超限。${error.message}。保留核心交互，简化实现后重新提交完整计划。`;
      } else if (kind === "taskPlan" && error instanceof ModelOutputError) {
        feedback = "\n" + planFeedback(error, framework);
      } else if (
        stage === "repair" &&
        error instanceof ModelOutputError &&
        error.code === "REPAIR_FILE_LIMIT"
      ) {
        feedback =
          "\n上次修复超出累计变更文件数上限。优先修复 changedPaths 中的文件，不得超出上限。";
      } else if (error instanceof ModelOutputError) {
        feedback =
          stage === "plan"
            ? "\n上次输出校验未通过。请核对 JSON 结构、允许的文件路径和文件是否已存在。"
            : "\n上次输出校验未通过。请严格按计划返回 JSON，逐个文件提供非空完整源码，不要遗漏、重复或增加文件。";
      }
      await delay(wait);
    }
  }
}

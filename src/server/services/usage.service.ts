import type { Prisma } from "@prisma/client";
import { z } from "zod";
import {
  planDiagnosticSchema,
  safeDiagnosticPath,
  type PlanDiagnostic,
} from "../agent/files";

type Task = { projectId: string; jobId: string };

const count = z.int32().nonnegative().nullish();
const tokenUsage = z.object({
  prompt_tokens: count,
  completion_tokens: count,
  total_tokens: count,
});

export class BudgetExceededError extends Error {
  readonly code = "BUDGET_EXCEEDED";
  constructor() {
    super("该应用的生成额度已用完。");
    this.name = "BudgetExceededError";
  }
}

export async function checkProjectBudget(
  db: Prisma.TransactionClient,
  projectId: string,
  limit: number,
) {
  if (!Number.isSafeInteger(limit) || limit < 0)
    throw new RangeError("生成额度必须为非负整数。");
  const { _sum } = await db.usageLog.aggregate({
    where: { projectId },
    _sum: { totalTokens: true },
  });
  const remaining = limit - (_sum.totalTokens ?? 0);
  if (remaining <= 0) throw new BudgetExceededError();
  return remaining;
}

// The worker serializes model calls within the project's one active job.
export async function checkBudget(
  db: Prisma.TransactionClient,
  { projectId, jobId }: Task,
  limit: number,
) {
  const job = await db.job.findUnique({
    where: { id: jobId, projectId, status: "running" },
    select: { id: true },
  });
  if (!job) throw new Error("项目没有对应的执行中任务。");
  return checkProjectBudget(db, projectId, limit);
}

export function usageCounts(usage?: z.input<typeof tokenUsage> | null) {
  const counts = tokenUsage.parse(usage ?? {});
  const inputTokens = counts.prompt_tokens ?? null;
  const outputTokens = counts.completion_tokens ?? null;
  const totalTokens =
    counts.total_tokens ??
    (inputTokens !== null && outputTokens !== null
      ? count.parse(inputTokens + outputTokens)
      : null);
  return { inputTokens, outputTokens, totalTokens };
}

// Only identifiers and structured counters belong in diagnostics. Never spread
// the model response, error object or tool arguments into a database write.
const category = z
  .string()
  .regex(/^[a-zA-Z0-9_]{1,64}$/)
  .catch("UNKNOWN")
  .nullish();
const strategy = z.enum([
  "initial",
  "transport_retry",
  "output_retry",
  "task_recovery",
]);
export type RecoveryStrategy = z.infer<typeof strategy>;
const diagnostic = z.object({
  taskId: z
    .string()
    .regex(/^[a-zA-Z0-9_-]{1,64}$/)
    .catch("UNKNOWN")
    .optional(),
  attempt: count,
  round: count,
  durationMs: count,
  toolsEnabled: z.boolean().nullish(),
  requestChars: count,
  contentType: z
    .enum(["missing", "null", "empty", "whitespace", "text", "other"])
    .nullish(),
  contentChars: count,
  recoveryStrategy: strategy.nullish(),
  finishReason: category,
  errorCode: category,
});
const toolDiagnostic = z.object({
  name: z
    .string()
    .transform((name) =>
      ["list_files", "search_files", "read_file"].includes(name)
        ? name
        : "unknown",
    ),
  durationMs: z.int32().nonnegative(),
  resultChars: z.int32().nonnegative(),
  truncated: z.boolean(),
  targetType: z
    .enum(["directory", "file", "template", "document", "invalid", "unknown"])
    .optional(),
  path: z.string().transform(safeDiagnosticPath).optional(),
  failureReason: category,
  paginated: z.boolean().optional(),
  newInformation: z.boolean().optional(),
  executed: z.boolean().optional(),
  errorCode: category,
});
export type ToolDiagnostic = z.input<typeof toolDiagnostic>;

export function recordUsage(
  db: Prisma.TransactionClient,
  {
    projectId,
    jobId,
    stage,
    model,
    ...details
  }: Task & { stage: string; model: string } & z.input<typeof diagnostic>,
  usage?:
    | (z.input<typeof tokenUsage> & {
        completion_tokens_details?: { reasoning_tokens?: number | null } | null;
      })
    | null,
) {
  // Reasoning is already included in completion_tokens.
  const reasoningTokens =
    count.safeParse(usage?.completion_tokens_details?.reasoning_tokens).data ??
    null;
  return db.usageLog.create({
    data: {
      projectId,
      jobId,
      stage,
      model,
      ...diagnostic.parse(details),
      ...usageCounts(usage),
      reasoningTokens,
    },
  });
}

// Validation and tool execution finish after charging. Update the same attempt
// without allowing a second charge or a change to its ownership.
export function updateUsage(
  db: Prisma.TransactionClient,
  id: string,
  details: {
    errorCode?: string | null;
    tools?: ToolDiagnostic[];
    planDiagnostic?: PlanDiagnostic;
  },
) {
  const tools = toolDiagnostic.array().optional().parse(details.tools);
  return db.usageLog.update({
    where: { id },
    data: {
      errorCode: category.parse(details.errorCode),
      planDiagnostic: planDiagnosticSchema.safeParse(details.planDiagnostic)
        .data,
      tools,
      toolCount: tools?.filter((tool) => tool.executed !== false).length,
    },
  });
}

// A new session for the same task inherits the calls already charged to it.
export async function taskToolCount(
  db: Prisma.TransactionClient,
  { projectId, jobId, taskId }: Task & { taskId: string },
) {
  const { _sum } = await db.usageLog.aggregate({
    where: { projectId, jobId, taskId },
    _sum: { toolCount: true },
  });
  return _sum.toolCount ?? 0;
}

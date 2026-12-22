import type { Prisma } from "@prisma/client";
import { z } from "zod";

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

export function recordUsage(
  db: Prisma.TransactionClient,
  { projectId, jobId, stage, model }: Task & { stage: string; model: string },
  usage?: z.input<typeof tokenUsage> | null,
) {
  // The composite foreign key enforces ownership even for late responses.
  return db.usageLog.create({
    data: { projectId, jobId, stage, model, ...usageCounts(usage) },
  });
}

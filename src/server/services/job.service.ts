import type { Job, PrismaClient } from "@prisma/client";

export async function claimNextJob(db: PrismaClient): Promise<Job | null> {
  const next = await db.job.findFirst({
    // Keep restores queued until the dedicated execution path is installed.
    where: { status: "queued", restoreFromVersionId: null },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { id: true },
  });
  if (!next) return null;

  // Another worker may have claimed the same row after the read.
  const [claimed] = await db.job.updateManyAndReturn({
    where: { id: next.id, status: "queued", restoreFromVersionId: null },
    data: { status: "running", stage: "准备项目上下文", progress: 5 },
  });
  return claimed ?? null;
}

export async function updateProgress(
  db: PrismaClient,
  jobId: string,
  stage: string,
  progress: number,
) {
  if (
    !stage.trim() ||
    !Number.isInteger(progress) ||
    progress < 0 ||
    progress >= 100
  )
    throw new RangeError("任务阶段不能为空，活动进度应为 0–99 的整数");

  const { count } = await db.job.updateMany({
    where: { id: jobId, status: "running", progress: { lte: progress } },
    data: { stage: stage.trim(), progress },
  });
  return count === 1;
}

// Only pass user-facing text here. Internal diagnostics stay in the worker.
export async function stopJob(db: PrismaClient, jobId: string, reason: string) {
  if (!reason.trim()) throw new Error("请提供可公开的停止原因");
  return db.$transaction(async (tx) => {
    const { count } = await tx.job.updateMany({
      where: { id: jobId, status: "running" },
      data: { status: "failed", reason: reason.trim() },
    });
    if (!count) return false;
    await tx.task.updateMany({
      where: { jobId, status: "running" },
      data: { status: "failed" },
    });
    return true;
  });
}

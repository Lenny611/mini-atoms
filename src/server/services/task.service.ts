import type { PrismaClient, Task } from "@prisma/client";
import { z } from "zod";
import { taskSchema } from "../agent/protocol";

type Scope = Pick<Task, "projectId" | "jobId">;
const taskStatus = z.enum(["pending", "running", "completed", "failed"]);

function toPlanTask(row: Task) {
  const { taskId: id, goal, acceptance, dependencies, files } = row;
  return {
    ...taskSchema.parse({ id, goal, acceptance, dependencies, files }),
    status: taskStatus.parse(row.status),
  };
}

// The caller validates paths and dependencies against the candidate before saving.
export async function saveTasks(
  db: PrismaClient,
  { projectId, jobId }: Scope,
  tasks: readonly z.infer<typeof taskSchema>[],
) {
  if (!tasks.length) throw new Error("任务列表不能为空");
  // A nested write makes the Job check and all inserts one transaction.
  await db.job.update({
    where: { id: jobId, projectId, status: "running", tasks: { none: {} } },
    data: {
      tasks: {
        createMany: {
          data: tasks.map((task, index) => {
            const { id, ...details } = taskSchema.parse(task);
            return { ...details, taskId: id, order: index + 1 };
          }),
        },
      },
    },
  });
}

export async function listTasks(db: PrismaClient, { projectId, jobId }: Scope) {
  const rows = await db.task.findMany({
    where: { projectId, jobId },
    orderBy: { order: "asc" },
  });
  return rows.map(toPlanTask);
}

export async function claimNextTask(
  db: PrismaClient,
  { projectId, jobId }: Scope,
) {
  // A running or failed predecessor blocks all later work.
  const next = await db.task.findFirst({
    where: { projectId, jobId, status: { not: "completed" } },
    orderBy: { order: "asc" },
    select: { id: true, status: true },
  });
  if (next?.status !== "pending") return null;
  const [claimed] = await db.task.updateManyAndReturn({
    where: {
      id: next.id,
      projectId,
      jobId,
      status: "pending",
      job: { status: "running" },
    },
    data: { status: "running", startedAt: new Date() },
  });
  return claimed ? toPlanTask(claimed) : null;
}

export async function finishTask(
  db: PrismaClient,
  { projectId, jobId }: Scope,
  taskId: string,
  status: "completed" | "failed",
) {
  const { count } = await db.task.updateMany({
    where: {
      projectId,
      jobId,
      taskId,
      status: "running",
      job: { status: "running" },
    },
    data: { status, completedAt: status === "completed" ? new Date() : null },
  });
  return count === 1;
}

import { resolve } from "node:path";
import type { PrismaClient } from "@prisma/client";
import { updateProgress } from "../services/job.service";
import { claimNextTask, finishTask } from "../services/task.service";
import { FilePlanError, prepareCandidate, writeChanges } from "./files";
import { planTasks } from "./planning";
import type { ModelOutput } from "./protocol";
import { createTaskCheckpoint, type Candidate } from "./task-checkpoint";
import { runPlannedTask } from "./tool-loop";

type Deliver = (
  scope: Parameters<typeof runPlannedTask>[1],
  write: (code: ModelOutput<"code">) => Promise<void>,
) => Promise<unknown>;

export async function generateCandidate(
  db: PrismaClient,
  input: Candidate & { prompt: string; baseline?: string },
) {
  const { jobId, prompt, candidate, baseline } = input;
  await prepareCandidate(baseline ?? resolve("templates/react"), candidate);
  if (!(await updateProgress(db, jobId, "分析需求与规划任务", 20)))
    return false;
  const delivery = await planTasks(db, input, prompt);
  return (await generateTasks(db, input)) ? delivery : false;
}

export async function generateTasks(
  db: PrismaClient,
  { projectId, jobId, candidate, dataRoot }: Candidate,
  deliver: Deliver = (scope, write) => runPlannedTask(db, scope, write),
) {
  const job = { projectId, jobId };
  const { plan, verify, restore } = await createTaskCheckpoint(db, {
    ...job,
    candidate,
    dataRoot,
  });
  const total = plan.length;
  for (const [index, item] of plan.entries()) {
    const task = await claimNextTask(db, job);
    if (!task) throw new Error("无法按计划领取子任务");
    try {
      if (task.id !== item.id) throw new Error("领取的任务与计划不一致");
      const progress = 40 + Math.floor((30 * index) / total);
      if (
        !(await updateProgress(
          db,
          jobId,
          `正在生成 ${index + 1}/${total}`,
          progress,
        ))
      )
        throw new Error("任务已停止或进度失效");

      let written: ModelOutput<"code"> | undefined;
      try {
        await deliver({ ...job, dataRoot, taskId: task.id }, async (code) => {
          if (written) throw new Error("子任务重复交付");
          await writeChanges(
            candidate,
            { summary: item.goal, files: item.files },
            code,
          );
          written = structuredClone(code);
        });
        if (!written) throw new FilePlanError("子任务未提交代码");
        await verify(index, written);
      } catch (error) {
        await restore(index);
        throw error;
      }
      if (!(await finishTask(db, job, task.id, "completed")))
        throw new Error("子任务状态已失效");
    } catch (error) {
      await finishTask(db, job, task.id, "failed");
      throw error;
    }
  }

  await verify(total);
  return updateProgress(db, jobId, "代码已生成，等待构建验证", 70);
}

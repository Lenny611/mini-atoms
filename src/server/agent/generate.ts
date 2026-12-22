import { resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { PrismaClient } from "@prisma/client";
import { updateProgress } from "../services/job.service";
import { claimNextTask, finishTask, listTasks } from "../services/task.service";
import {
  FilePlanError,
  prepareCandidate,
  readSources,
  writeChanges,
} from "./files";
import { planTasks } from "./planning";
import type { ModelOutput } from "./protocol";
import { runPlannedTask } from "./tool-loop";

type Candidate = {
  projectId: string;
  jobId: string;
  candidate: string;
  dataRoot?: string;
};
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
  const plan = await listTasks(db, job);
  const total = plan.length;
  if (!total || plan.some((task) => task.status !== "pending"))
    throw new FilePlanError("任务计划为空或已执行");

  // Record exactly what should remain in the private candidate, including
  // unchanged baseline files. This snapshot never enters a model request.
  const expected = await readSources(candidate);
  for (const [index, item] of plan.entries()) {
    const task = await claimNextTask(db, job);
    if (!task || task.id !== item.id) throw new Error("无法按计划领取子任务");
    try {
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

      let written = false;
      await deliver({ ...job, dataRoot, taskId: task.id }, async (code) => {
        if (written) throw new Error("子任务重复交付");
        await writeChanges(
          candidate,
          { summary: task.goal, files: task.files },
          code,
        );
        for (const { path, content } of code.files) expected[path] = content;
        written = true;
      });
      if (!written) throw new FilePlanError("子任务未提交代码");
      if (!(await finishTask(db, job, task.id, "completed")))
        throw new Error("子任务状态已失效");
    } catch (error) {
      await finishTask(db, job, task.id, "failed");
      throw error;
    }
  }

  const finished = await listTasks(db, job);
  if (
    !isDeepStrictEqual(
      finished,
      plan.map((task) => ({ ...task, status: "completed" })),
    ) ||
    !isDeepStrictEqual(await readSources(candidate), expected)
  )
    throw new FilePlanError("生成结果与总计划不一致");
  return updateProgress(db, jobId, "代码已生成，等待构建验证", 70);
}

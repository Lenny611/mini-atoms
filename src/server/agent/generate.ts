import type { FrameworkConfig } from "../lib/framework";
import { resolve } from "node:path";
import type { PrismaClient } from "@prisma/client";
import { modelLimits } from "../lib/model-config";
import { checkBudget } from "../services/usage.service";
import { updateProgress } from "../services/job.service";
import { claimNextTask, finishTask } from "../services/task.service";
import { FilePlanError, prepareCandidate, writeChanges } from "./files";
import { planTasks } from "./planning";
import { ModelOutputError, type ModelOutput } from "./protocol";
import { createTaskCheckpoint, type Candidate } from "./task-checkpoint";
import {
  createTaskRunState,
  runPlannedTask,
  type TaskRunState,
} from "./tool-loop";

export class PlanningOutputError extends ModelOutputError {}

export class EmptyTaskOutputError extends ModelOutputError {
  constructor() {
    super("未收到可用代码，本次生成已停止。", "EMPTY_OUTPUT");
  }
}

type Deliver = (
  scope: Parameters<typeof runPlannedTask>[1],
  write: (code: ModelOutput<"code">) => Promise<void>,
  state: TaskRunState,
) => Promise<unknown>;

export async function generateCandidate(
  db: PrismaClient,
  input: Candidate & {
    framework: FrameworkConfig;
    prompt: string;
    baseline?: string;
  },
) {
  const { jobId, prompt, candidate, baseline } = input;
  await prepareCandidate(
    baseline ?? resolve(input.framework.template),
    candidate,
    input.framework,
  );
  if (!(await updateProgress(db, jobId, "分析需求与规划任务", 20)))
    return false;
  const delivery = await planTasks(db, input, prompt).catch(
    (error: unknown) => {
      if (error instanceof ModelOutputError)
        throw new PlanningOutputError("规划未完成", error.code);
      throw error;
    },
  );
  return (await generateTasks(db, input)) ? delivery : false;
}

export async function generateTasks(
  db: PrismaClient,
  { projectId, jobId, candidate, dataRoot }: Candidate,
  deliver: Deliver = (scope, write, state) =>
    runPlannedTask(db, scope, write, state),
) {
  const job = { projectId, jobId };
  const { plan, verify, restore, framework } = await createTaskCheckpoint(db, {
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

      const state = createTaskRunState();
      // Recovery stays inside the claimed task. Never re-enter planning or claim it twice.
      for (;;) {
        let written: ModelOutput<"code"> | undefined;
        try {
          await deliver(
            { ...job, dataRoot, taskId: task.id },
            async (code) => {
              if (written) throw new Error("子任务重复交付");
              await writeChanges(
                candidate,
                { summary: item.goal, files: item.files },
                code,
                framework,
              );
              written = structuredClone(code);
            },
            state,
          );
          if (!written) throw new FilePlanError("子任务未提交代码");
          await verify(index, written);
          break;
        } catch (error) {
          // R2 verifies that this running task is still the first unfinished item.
          await restore(index);
          if (
            !(error instanceof ModelOutputError) ||
            (error.code !== "EMPTY_OUTPUT" && error.code !== "TOOL_STALLED") ||
            state.recovered
          )
            throw error;
          const limits = modelLimits();
          await checkBudget(db, job, limits.PROJECT_TOKEN_LIMIT);
          if (state.retries >= limits.MODEL_MAX_RETRIES) throw error;
          state.recovered = true;
          state.retries++;
        }
      }
      if (!(await finishTask(db, job, task.id, "completed")))
        throw new Error("子任务状态已失效");
    } catch (error) {
      await finishTask(db, job, task.id, "failed");
      if (error instanceof ModelOutputError && error.code === "EMPTY_OUTPUT")
        throw new EmptyTaskOutputError();
      throw error;
    }
  }

  await verify(total);
  return updateProgress(db, jobId, "代码已生成，等待构建验证", 70);
}

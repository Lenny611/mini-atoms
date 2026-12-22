import type { PrismaClient } from "@prisma/client";
import { projectFiles } from "../lib/project-files";
import { readSources, validatePlan } from "./files";
import { codeStage, taskPrompt } from "./prompts";
import { MAX_SPEC_CHARS, taskSchema } from "./protocol";
import { sourceIndex } from "./source-index";

type Scope = {
  projectId: string;
  jobId: string;
  taskId: string;
  dataRoot?: string;
};

export async function taskContext(
  db: PrismaClient,
  { projectId, jobId, taskId, dataRoot }: Scope,
) {
  const { job, ...details } = await db.task.findFirstOrThrow({
    where: {
      projectId,
      jobId,
      taskId,
      status: "running",
      job: { status: "running" },
    },
    select: {
      goal: true,
      acceptance: true,
      files: true,
      dependencies: true,
      job: { select: { createdAt: true, baseVersionId: true } },
    },
  });
  const task = taskSchema.parse({ id: taskId, ...details });
  // The job is accepted immediately after its user message, as in runNextJob.
  const message = await db.message.findFirstOrThrow({
    where: { projectId, role: "user", createdAt: { lte: job.createdAt } },
    orderBy: { createdAt: "desc" },
    select: { content: true },
  });
  const storage = projectFiles(dataRoot);
  const spec = await storage.readSpec(projectId, jobId);
  if (!spec.trim() || spec.length > MAX_SPEC_CHARS)
    throw new Error("应用说明缺失或超过输入上限");
  const candidate = await storage.candidateDirectory(projectId, jobId);
  const selected = new Set([
    ...task.dependencies,
    ...task.files.map((file) => file.path),
  ]);
  const sources = await readSources(candidate, selected);
  const plan = { summary: task.goal, files: task.files };
  validatePlan(plan, sources);
  if (task.dependencies.some((path) => !Object.hasOwn(sources, path)))
    throw new Error("当前任务依赖尚未交付");
  return {
    prompt: taskPrompt(message.content, spec, task, sourceIndex(sources)),
    task,
    stage: codeStage(plan, job.baseVersionId !== null),
  };
}

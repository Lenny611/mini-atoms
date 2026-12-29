import { requireFramework } from "../lib/framework";
import type { PrismaClient } from "@prisma/client";
import { projectFiles } from "../lib/project-files";
import { readSources, validatePlan } from "./files";
import { codeStage, taskPrompt } from "./prompts";
import { readJobSpec } from "./planning";
import { taskSchema } from "./protocol";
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
      job: {
        select: {
          baseVersionId: true,
          project: { select: { framework: true } },
        },
      },
    },
  });
  const framework = requireFramework(job.project.framework);
  const task = taskSchema.parse({ id: taskId, ...details });
  const storage = projectFiles(dataRoot);
  const spec = await readJobSpec({ projectId, jobId, dataRoot });
  const candidate = await storage.candidateDirectory(projectId, jobId);
  const selected = new Set([
    ...task.dependencies,
    ...task.files.map((file) => file.path),
  ]);
  const sources = await readSources(candidate, selected, framework);
  const plan = { summary: task.goal, files: task.files };
  validatePlan(plan, sources, framework);
  if (task.dependencies.some((path) => !Object.hasOwn(sources, path)))
    throw new Error("当前任务依赖尚未交付");
  return {
    prompt: taskPrompt(spec, task, sourceIndex(sources), framework),
    task,
    framework,
    stage: codeStage(plan, job.baseVersionId !== null),
  };
}

import { requireFramework } from "../lib/framework";
import type { PrismaClient } from "@prisma/client";
import { projectFiles } from "../lib/project-files";
import { listTasks, saveTasks } from "../services/task.service";
import { sourceIndex } from "./source-index";
import { readSources, validateTaskPlan } from "./files";
import { callModel } from "./model";
import { taskPlanPrompt } from "./prompts";
import { MAX_SPEC_CHARS, renderSpec, type ModelOutput } from "./protocol";

type Scope = { projectId: string; jobId: string; dataRoot?: string };

export async function readJobSpec({ projectId, jobId, dataRoot }: Scope) {
  const spec = await projectFiles(dataRoot).readSpec(projectId, jobId);
  if (!spec.trim() || spec.length > MAX_SPEC_CHARS)
    throw new Error("应用说明缺失或超过输入上限");
  return spec;
}

export async function planningBase(db: PrismaClient, scope: Scope) {
  const { projectId, jobId, dataRoot } = scope;
  const { baseVersion, project } = await db.job.findUniqueOrThrow({
    where: { id: jobId, projectId, status: "running" },
    select: {
      project: { select: { publishedVersionId: true, framework: true } },
      baseVersion: {
        select: {
          id: true,
          jobId: true,
          job: {
            select: { status: true, _count: { select: { tasks: true } } },
          },
        },
      },
    },
  });
  if (
    (baseVersion?.id ?? null) !== project.publishedVersionId ||
    (baseVersion && baseVersion.job.status !== "succeeded")
  )
    throw new Error("规划基线已经失效");
  // Versions published before G2 have no task rows or SPEC.
  const previousSpec = baseVersion?.job._count.tasks
    ? await readJobSpec({ projectId, jobId: baseVersion.jobId, dataRoot })
    : undefined;
  return {
    isModification: !!baseVersion,
    previousSpec,
    framework: requireFramework(project.framework),
  };
}

export async function persistPlan(
  db: PrismaClient,
  scope: Scope,
  plan: ModelOutput<"taskPlan">,
  sourceIndex: Record<string, string>,
) {
  const { projectId, jobId, dataRoot } = scope;
  const { baseVersionId, project } = await db.job.findUniqueOrThrow({
    where: { id: jobId, projectId, status: "running" },
    select: { baseVersionId: true, project: { select: { framework: true } } },
  });
  validateTaskPlan(
    plan,
    sourceIndex,
    baseVersionId !== null,
    requireFramework(project.framework),
  );
  const rollback = await projectFiles(dataRoot).createSpec(
    projectId,
    jobId,
    renderSpec(plan.spec),
  );
  try {
    await saveTasks(db, { projectId, jobId }, plan.tasks);
  } catch (error) {
    await rollback();
    throw error;
  }
}

export async function planTasks(
  db: PrismaClient,
  scope: Scope,
  prompt: string,
) {
  const { isModification, previousSpec, framework } = await planningBase(
    db,
    scope,
  );
  const candidate = await projectFiles(scope.dataRoot).candidateDirectory(
    scope.projectId,
    scope.jobId,
  );
  const index = sourceIndex(await readSources(candidate, undefined, framework));
  const plan = await callModel(db, {
    projectId: scope.projectId,
    jobId: scope.jobId,
    stage: "plan",
    protocol: "taskPlan",
    framework,
    prompt: taskPlanPrompt(
      prompt,
      index,
      isModification,
      previousSpec,
      framework,
    ),
    validate: (result) =>
      validateTaskPlan(result, index, isModification, framework),
  });
  await persistPlan(db, scope, plan, index);
  return plan.delivery;
}

export async function taskDocuments(
  db: PrismaClient,
  scope: Scope & { taskId: string },
) {
  const { projectId, jobId, taskId, dataRoot } = scope;
  const tasks = await listTasks(db, { projectId, jobId });
  if (!tasks.some((task) => task.id === taskId && task.status === "running"))
    throw new Error("当前子任务不可读取");
  return {
    "SPEC.md": await projectFiles(dataRoot).readSpec(projectId, jobId),
    "plan.json": JSON.stringify({ tasks }, null, 2),
  };
}

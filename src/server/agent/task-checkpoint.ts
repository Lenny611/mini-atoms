import { requireFramework } from "../lib/framework";
import { resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { PrismaClient } from "@prisma/client";
import { projectFiles } from "../lib/project-files";
import { listTasks } from "../services/task.service";
import {
  FilePlanError,
  readSources,
  restoreTaskSources,
  validateTaskSequence,
} from "./files";
import { readJobSpec } from "./planning";
import type { ModelOutput } from "./protocol";

export type Candidate = {
  projectId: string;
  jobId: string;
  candidate: string;
  dataRoot?: string;
};

function mismatch(): never {
  throw new FilePlanError("生成结果与总计划不一致");
}

// Only a live worker has the trusted contents of all previous deliveries.
export async function createTaskCheckpoint(db: PrismaClient, scope: Candidate) {
  const { projectId, jobId, candidate, dataRoot } = scope;
  const storage = projectFiles(dataRoot);
  const plan = await listTasks(db, scope);
  if (!plan.length || plan.some((task) => task.status !== "pending"))
    throw new FilePlanError("任务计划为空或已执行");
  const spec = await readJobSpec(scope);

  async function baseline() {
    const job = await db.job.findUniqueOrThrow({
      where: { id: jobId, projectId, status: "running" },
      select: {
        baseVersionId: true,
        baseVersion: {
          select: { sourcePath: true, job: { select: { status: true } } },
        },
        project: { select: { publishedVersionId: true, framework: true } },
        tasks: { select: { order: true }, orderBy: { order: "asc" } },
      },
    });
    if (
      job.tasks.length !== plan.length ||
      job.tasks.some((row, i) => row.order !== i + 1)
    )
      mismatch();
    if (
      job.baseVersionId !== job.project.publishedVersionId ||
      (job.baseVersion && job.baseVersion.job.status !== "succeeded")
    )
      throw new FilePlanError("生成基线已经失效");
    if (candidate !== (await storage.candidateDirectory(projectId, jobId)))
      mismatch();
    const framework = requireFramework(job.project.framework);
    if (!job.baseVersionId)
      return {
        source: resolve(framework.template),
        framework,
        isModification: false,
      };
    const source = await storage.existingVersionDirectory(
      projectId,
      job.baseVersionId,
    );
    if (source !== job.baseVersion?.sourcePath) mismatch();
    return { source, framework, isModification: true };
  }

  const initial = await baseline();
  const { source, framework, isModification } = initial;
  const readCandidate = () => readSources(candidate, undefined, framework);
  let expected = await readSources(source, undefined, framework);
  validateTaskSequence(plan, expected, isModification, framework);
  if (!isDeepStrictEqual(await readCandidate(), expected)) mismatch();

  let completed = 0;
  async function check(index: number) {
    if (
      index !== completed ||
      !isDeepStrictEqual(await baseline(), initial) ||
      (await readJobSpec(scope)) !== spec
    )
      mismatch();
    const tasks = await listTasks(db, scope);
    if (
      !isDeepStrictEqual(
        tasks,
        plan.map((task, i) => ({
          ...task,
          status: i < index ? "completed" : i === index ? "running" : "pending",
        })),
      )
    )
      mismatch();
  }

  async function verify(index: number, code?: ModelOutput<"code">) {
    await check(index);
    if (!code) {
      if (
        index !== plan.length ||
        !isDeepStrictEqual(await readCandidate(), expected)
      )
        mismatch();
      return;
    }
    const next = { ...expected };
    const remaining = new Set(plan[index].files.map((f) => f.path));
    for (const { path, content } of code.files) {
      if (!remaining.delete(path) || !content.trim()) mismatch();
      next[path] = content;
    }
    if (remaining.size || !isDeepStrictEqual(await readCandidate(), next))
      mismatch();
    expected = next;
    completed++;
  }

  async function restore(index: number) {
    await check(index);
    if (!plan[index]) mismatch();
    await restoreTaskSources(candidate, expected, plan[index].files, framework);
  }

  return { plan, verify, restore, framework };
}

import { checkProjectBudget } from "./usage.service";
import {
  detectFramework,
  isFramework,
  FRAMEWORKS,
  type Framework,
} from "../lib/framework";
import { modelLimits } from "../lib/model-config";
import { createProjectInput } from "../../shared/schemas/projects";
import type { Prisma, PrismaClient } from "@prisma/client";

export function createProject(
  db: Prisma.TransactionClient,
  guestId: string,
  name: string,
  framework: Framework = "react",
) {
  return db.project.create({ data: { guestId, name, framework } });
}

export function readProject(
  db: Prisma.TransactionClient,
  guestId: string,
  projectId: string,
) {
  return db.project.findUnique({
    where: { id: projectId, guestId },
    include: { messages: { orderBy: { createdAt: "asc" } } },
  });
}

export function appendMessage(
  db: Prisma.TransactionClient,
  guestId: string,
  projectId: string,
  role: "user" | "assistant",
  content: string,
) {
  return db.project.update({
    where: { id: projectId, guestId },
    data: { messages: { create: { role, content } } },
  });
}

const activeStatuses = ["queued", "running"];

export function listProjects(db: Prisma.TransactionClient, guestId: string) {
  return db.project.findMany({
    where: { guestId },
    select: { id: true, name: true },
    orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
  });
}

export async function getProjectDetails(
  db: PrismaClient,
  guestId: string,
  projectId: string,
) {
  // Prisma can read nested relations in separate queries. Keep the publication
  // pointer, version list and job statuses in the same SQLite snapshot.
  const project = await db.$transaction((tx) =>
    tx.project.findUnique({
      where: {
        id: projectId,
        guestId,
        guest: { expiresAt: { gt: new Date() } },
      },
      select: {
        id: true,
        name: true,
        publishedVersionId: true,
        versions: {
          where: { job: { status: "succeeded" } },
          orderBy: { number: "desc" },
          select: { id: true, number: true, createdAt: true },
        },
        messages: {
          orderBy: { createdAt: "asc" },
          select: { id: true, role: true, content: true, version: true },
        },
        jobs: {
          // At most one active job, always newer than the last completed job.
          orderBy: { createdAt: "desc" },
          take: 2,
          select: {
            id: true,
            status: true,
            progress: true,
            stage: true,
            reason: true,
            output: { select: { id: true, number: true } },
          },
        },
      },
    }),
  );
  if (!project) return null;

  const { messages, jobs, versions, ...details } = project;
  const descriptions = new Map<number, string>();
  for (const message of messages) {
    if (message.role === "assistant" && message.version !== null)
      descriptions.set(message.version, message.content);
  }
  const active = jobs.find((job) => activeStatuses.includes(job.status));
  const last = jobs.find(
    (job) => job.status === "succeeded" || job.status === "failed",
  );
  const lastJob =
    last?.status === "failed"
      ? {
          id: last.id,
          status: last.status,
          reason: last.reason || "任务已停止。",
        }
      : last?.output
        ? {
            id: last.id,
            status: last.status,
            versionId: last.output.id,
            versionNumber: last.output.number,
          }
        : null;
  return {
    ...details,
    versions: versions.map(({ id, number, createdAt }) => ({
      id,
      number,
      createdAt: createdAt.toISOString(),
      description: descriptions.get(number),
    })),
    messages: messages.map(({ version, ...message }) =>
      version === null ? message : { ...message, version },
    ),
    activeJob: active
      ? { id: active.id, progress: active.progress, stage: active.stage }
      : null,
    lastJob,
  };
}

export class PromptError extends Error {
  constructor(
    readonly code:
      | "PROJECT_NOT_FOUND"
      | "JOB_ACTIVE"
      | "FRAMEWORK_CONFLICT"
      | "UNSUPPORTED_FRAMEWORK"
      | "FRAMEWORK_CHANGE",
    message: string = code,
  ) {
    super(message);
  }
}

function promptFramework(content: string, current?: string): Framework {
  if (current !== undefined && !isFramework(current))
    throw new Error("项目框架配置无效。");
  const requested = detectFramework(content, current);
  if (requested === "conflict")
    throw new PromptError(
      "FRAMEWORK_CONFLICT",
      "每个应用只能使用一种框架，请选择 React 或 Vue 3。",
    );
  if (requested === "unsupported")
    throw new PromptError(
      "UNSUPPORTED_FRAMEWORK",
      "当前支持 React 19 和 Vue 3，请调整框架版本。",
    );
  if (current !== undefined && requested !== current)
    throw new PromptError(
      "FRAMEWORK_CHANGE",
      `当前应用使用 ${FRAMEWORKS[current].name}，暂不支持切换框架。请沿用 ${FRAMEWORKS[current].name} 继续修改。`,
    );
  return requested;
}

export function acceptPrompt(
  db: PrismaClient,
  guestId: string,
  prompt: string,
  projectId?: string,
) {
  const { prompt: content } = createProjectInput.parse({ prompt });
  return db.$transaction(async (tx) => {
    const project =
      projectId === undefined
        ? await createProject(
            tx,
            guestId,
            Array.from(content.split(/\r?\n/, 1)[0]).slice(0, 24).join(""),
            promptFramework(content),
          )
        : await tx.project.findUnique({
            where: { id: projectId, guestId },
            select: { id: true, publishedVersionId: true, framework: true },
          });
    if (!project) throw new PromptError("PROJECT_NOT_FOUND");
    if (
      projectId !== undefined &&
      (await tx.job.findFirst({
        where: { projectId: project.id, status: { in: activeStatuses } },
        select: { id: true },
      }))
    )
      throw new PromptError("JOB_ACTIVE");

    if (projectId !== undefined) promptFramework(content, project.framework);
    await checkProjectBudget(tx, project.id, modelLimits().PROJECT_TOKEN_LIMIT);
    await appendMessage(tx, guestId, project.id, "user", content);
    const job = await tx.job.create({
      data: {
        projectId: project.id,
        baseVersionId: project.publishedVersionId,
        status: "queued",
        stage: "等待执行",
      },
      select: { id: true },
    });
    return { projectId: project.id, jobId: job.id };
  });
}

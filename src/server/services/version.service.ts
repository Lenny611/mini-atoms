import { requireFramework } from "../lib/framework";
import { randomUUID } from "node:crypto";
import { cp, lstat, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import type { PrismaClient } from "@prisma/client";
import type { ModelOutput } from "../agent/protocol";
import { prepareCandidate } from "../agent/files";
import { projectFiles } from "../lib/project-files";

// The worker already verified the build. Guard against missing files and
// links when copying it into a new, still unreferenced version directory.
async function copyBuild(source: string, dest: string) {
  await cp(source, dest, {
    recursive: true,
    force: false,
    errorOnExist: true,
    async filter(path) {
      const stat = await lstat(path);
      if (stat.isDirectory() || (stat.isFile() && stat.nlink === 1))
        return true;
      throw new Error("构建产物中存在无效文件");
    },
  });
  const html = await readFile(join(dest, "index.html"), "utf8");
  const assets = [...html.matchAll(/(?:src|href)="\.\/(assets\/[\w.-]+)"/g)];
  if (!assets.some(([, path]) => path.endsWith(".js")))
    throw new Error("缺少应用入口脚本");
  for (const [, path] of assets) {
    const file = await lstat(join(dest, path));
    if (!file.isFile() || !file.size) throw new Error("构建资源无效");
  }
}

type Delivery = ModelOutput<"taskPlan">["delivery"];

function versionMessage(delivery?: Delivery) {
  if (!delivery) return "应用已通过验证，可以在右侧预览。";
  const { scope, simplified, deferred, limitations } = delivery;
  const lines = ["本版范围　" + scope.trim()];
  if (simplified.length) lines.push("简化方式　" + simplified.join("、"));
  if (deferred.length) lines.push("暂未实现　" + deferred.join("、"));
  if (limitations.length) lines.push("能力限制　" + limitations.join("、"));
  if (deferred.length) lines.push("可继续对话追加。");
  return lines.join("\n");
}

export async function publishVersion(
  db: PrismaClient,
  jobId: string,
  dataRoot?: string,
  delivery?: Delivery,
  expectedRestore?: {
    baseVersionId: string;
    restoreFromVersionId: string;
    framework: string;
  },
) {
  const job = await db.job.findUniqueOrThrow({
    where: {
      id: jobId,
      status: "running",
      ...(expectedRestore && {
        baseVersionId: expectedRestore.baseVersionId,
        restoreFromVersionId: expectedRestore.restoreFromVersionId,
        project: { framework: expectedRestore.framework },
      }),
    },
    select: {
      projectId: true,
      baseVersionId: true,
      restoreFromVersionId: true,
      project: { select: { framework: true } },
    },
  });
  const { projectId, baseVersionId, restoreFromVersionId } = job;
  const framework = requireFramework(job.project.framework);
  const files = projectFiles(dataRoot);
  const candidate = await files.candidateDirectory(projectId, jobId);
  const id = randomUUID();
  const sourcePath = await files.versionDirectory(projectId, id);
  const distPath = join(sourcePath, "dist");
  try {
    await prepareCandidate(candidate, sourcePath, framework);
    await copyBuild(join(candidate, "dist"), distPath);
    return await db.$transaction(async (tx) => {
      const source = restoreFromVersionId
        ? await tx.version.findUniqueOrThrow({
            where: {
              id: restoreFromVersionId,
              projectId,
              job: { status: "succeeded" },
            },
            select: { number: true },
          })
        : null;
      await tx.job.update({
        where: {
          id: jobId,
          projectId,
          baseVersionId,
          restoreFromVersionId,
          status: "running",
          tasks: { every: { status: "completed" } },
        },
        data: { status: "succeeded", progress: 99, stage: "等待预览就绪" },
      });
      const latest = await tx.version.aggregate({
        where: { projectId },
        _max: { number: true },
      });
      const number = (latest._max.number ?? 0) + 1;
      const version = await tx.version.create({
        data: { id, projectId, number, jobId, sourcePath, distPath },
      });
      // A rollback while this task was working invalidates the candidate.
      await tx.project.update({
        where: {
          id: projectId,
          publishedVersionId: baseVersionId,
          framework: job.project.framework,
        },
        data: {
          publishedVersionId: id,
          messages: {
            create: {
              role: "assistant",
              content: source
                ? `从 V${source.number} 恢复，已创建新版本。`
                : versionMessage(delivery),
              version: number,
            },
          },
        },
      });
      return version;
    });
  } catch (error) {
    await rm(sourcePath, { recursive: true, force: true });
    throw error;
  }
}

export async function rollbackVersion(
  db: PrismaClient,
  guestId: string,
  projectId: string,
  versionId: string,
): Promise<boolean> {
  return db.$transaction(async (tx) => {
    const version = await tx.version.findUnique({
      where: {
        id: versionId,
        projectId,
        project: { guestId, publishedVersionId: versionId },
        job: { status: "succeeded" },
      },
      select: {
        number: true,
        jobId: true,
        job: { select: { baseVersionId: true } },
      },
    });
    if (!version) return false;
    const previous = version.job.baseVersionId;
    const { count } = await tx.project.updateMany({
      where: { id: projectId, guestId, publishedVersionId: versionId },
      data: { publishedVersionId: previous },
    });
    if (!count) return false;

    const reason = previous
      ? "新版本预览无法启动，已恢复上一可用版本。"
      : "应用预览无法启动，请重试。";
    await tx.job.update({
      where: { id: version.jobId, projectId, status: "succeeded" },
      data: { status: "failed", reason, stage: "预览启动失败" },
    });
    await tx.message.updateMany({
      where: { projectId, role: "assistant", version: version.number },
      data: { content: reason, version: null },
    });
    return true;
  });
}

import { readdir } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import type { PrismaClient } from "@prisma/client";
import { projectFiles } from "../lib/project-files";
import { claimNextJob, stopJob, updateProgress } from "../services/job.service";

// The return value tells the worker whether a job was claimed, not published.
export async function runNextJob(
  db: PrismaClient,
  dataRoot?: string,
): Promise<boolean> {
  const job = await claimNextJob(db);
  if (!job) return false;

  // A project accepts only one active job. Its latest user message at
  // submission time holds the request, and the published snapshot is immutable.
  const project = await db.project.findUnique({
    where: { id: job.projectId },
    select: {
      publishedVersion: { select: { id: true, sourcePath: true } },
      messages: {
        where: { role: "user", createdAt: { lte: job.createdAt } },
        orderBy: { createdAt: "desc" },
        take: 1,
        select: { content: true },
      },
    },
  });
  if (
    !project?.messages[0]?.content.trim() ||
    (project.publishedVersion?.id ?? null) !== job.baseVersionId ||
    (project.publishedVersion && !project.publishedVersion.sourcePath)
  ) {
    await stopJob(db, job.id, "项目需求或版本信息已失效，请重新提交。");
    return true;
  }

  const files = projectFiles(dataRoot);
  for (let attempt = 0; ; attempt++) {
    try {
      const candidate = await files.candidateDirectory(job.projectId, job.id);
      if ((await readdir(candidate)).length)
        throw new Error("候选目录已被占用");
      break;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (
        attempt === 0 &&
        code &&
        ["EAGAIN", "EBUSY", "EINTR", "ENOENT"].includes(code)
      ) {
        const active = await updateProgress(
          db,
          job.id,
          "正在重试准备应用目录",
          job.progress,
        );
        if (!active) return true;
        await delay(1000);
        continue;
      }
      await stopJob(db, job.id, "无法准备应用目录，请检查本地存储后重试。");
      return true;
    }
  }

  // B3 ends here. Only the generation pipeline can advance this job further.
  await updateProgress(db, job.id, "等待接入生成服务", 10);
  return true;
}

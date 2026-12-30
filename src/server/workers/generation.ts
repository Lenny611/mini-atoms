import { frameworkConfig } from "../lib/framework";
import { join, resolve } from "node:path";
import { verifyAndPublish } from "../agent/verify";
import { SandboxError } from "../sandbox/protocol";
import {
  buildAndVerify,
  checkBuildReady,
  VerificationError,
} from "../agent/build";
import {
  EmptyTaskOutputError,
  generateCandidate,
  PlanningOutputError,
} from "../agent/generate";
import { ModelOutputError } from "../agent/protocol";
import { DeepSeekConfigError, DeepSeekRequestError } from "../lib/deepseek";
import { BudgetExceededError } from "../services/usage.service";
import { readdir, rm } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { prepareCandidate } from "../agent/files";
import { publishVersion } from "../services/version.service";
import type { Job, PrismaClient } from "@prisma/client";
import { projectFiles } from "../lib/project-files";
import { claimNextJob, stopJob, updateProgress } from "../services/job.service";

// The return value tells the worker whether a job was claimed, not published.
export async function runNextJob(
  db: PrismaClient,
  dataRoot?: string,
  mode: "generate" | "prepare-only" = "generate",
): Promise<boolean> {
  const job = await claimNextJob(db);
  if (!job) return false;

  if (job.restoreFromVersionId !== null) {
    await restoreVersion(db, job, dataRoot, mode);
    return true;
  }

  // A project accepts only one active job. Its latest user message at
  // submission time holds the request, and the published snapshot is immutable.
  const project = await db.project.findUnique({
    where: { id: job.projectId },
    select: {
      framework: true,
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

  const framework = frameworkConfig(project.framework);
  if (!framework) {
    await stopJob(db, job.id, "项目框架配置无效。");
    return true;
  }

  const files = projectFiles(dataRoot);
  let candidate: string;
  for (let attempt = 0; ; attempt++) {
    try {
      candidate = await files.candidateDirectory(job.projectId, job.id);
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

  if (mode === "prepare-only") {
    await updateProgress(db, job.id, "等待接入生成服务", 10);
    return true;
  }
  if (!(await updateProgress(db, job.id, "准备应用源码", 10))) return true;
  try {
    let baseline: string | undefined;
    if (project.publishedVersion) {
      baseline = await files.existingVersionDirectory(
        job.projectId,
        project.publishedVersion.id,
      );
      if (resolve(project.publishedVersion.sourcePath) !== resolve(baseline)) {
        await stopJob(db, job.id, "应用版本的源码位置无效。");
        return true;
      }
    }
    const input = {
      framework,
      jobId: job.id,
      projectId: job.projectId,
      prompt: project.messages[0].content,
      candidate,
      dataRoot,
      baseline,
    };
    await checkBuildReady(framework);
    const delivery = await generateCandidate(db, input);
    if (delivery)
      await verifyAndPublish(
        db,
        {
          jobId: job.id,
          projectId: job.projectId,
          candidate,
          delivery,
          baseVersionId: job.baseVersionId,
          framework: project.framework,
        },
        dataRoot,
      );
  } catch (error) {
    await stopJob(db, job.id, stopReason(error));
  } finally {
    // Keep generation checkpoints for diagnostics, never the temporary build.
    await cleanCandidate(join(candidate, "dist"));
  }
  return true;
}

// A restore has no generation prompt, model budget or repair loop.
async function restoreVersion(
  db: PrismaClient,
  job: Job,
  dataRoot: string | undefined,
  mode: "generate" | "prepare-only",
) {
  const { id: jobId, projectId, baseVersionId, restoreFromVersionId } = job;
  const files = projectFiles(dataRoot);
  let candidate: string | undefined;
  try {
    if (
      !baseVersionId ||
      !restoreFromVersionId ||
      baseVersionId === restoreFromVersionId
    )
      throw new Error("恢复版本无效");
    const source = await db.version.findUniqueOrThrow({
      where: {
        id: restoreFromVersionId,
        projectId,
        job: { status: "succeeded" },
        project: {
          publishedVersionId: baseVersionId,
          publishedVersion: { job: { status: "succeeded" } },
        },
      },
      select: {
        sourcePath: true,
        number: true,
        project: { select: { framework: true } },
      },
    });
    const framework = frameworkConfig(source.project.framework);
    const path = await files.existingVersionDirectory(
      projectId,
      restoreFromVersionId,
    );
    if (
      !framework ||
      !source.sourcePath ||
      resolve(source.sourcePath) !== resolve(path)
    )
      throw new Error("恢复来源无效");
    const dir = await files.candidateDirectory(projectId, jobId);
    if ((await readdir(dir)).length) throw new Error("候选目录已被占用");
    candidate = dir;
    if (
      !(await updateProgress(db, jobId, `准备恢复 V${source.number}`, 10)) ||
      mode === "prepare-only"
    )
      return;
    await checkBuildReady(framework);
    await prepareCandidate(path, candidate, framework);
    const stages = {
      typecheck: ["检查代码类型", 35],
      build: ["构建应用", 65],
      runtime: ["验证应用启动", 85],
    } as const;
    const verified = await buildAndVerify(candidate, {
      jobId,
      round: 0,
      framework,
      async onStage(stage) {
        const [label, progress] = stages[stage];
        if (!(await updateProgress(db, jobId, label, progress)))
          throw new Error("恢复已停止");
      },
    });
    if (!(await updateProgress(db, jobId, "发布恢复版本", 98))) return;
    await publishVersion(
      db,
      jobId,
      {
        projectId,
        verified,
        baseVersionId,
        restoreFromVersionId,
        framework: source.project.framework,
      },
      dataRoot,
    );
  } catch (error) {
    await stopJob(
      db,
      jobId,
      error instanceof SandboxError
        ? stopReason(error)
        : error instanceof VerificationError
          ? "历史版本未通过验证，已保留当前版本。"
          : "无法恢复历史版本，请检查版本记录后重试。",
    );
  } finally {
    if (candidate) await cleanCandidate(candidate);
  }
}

// Job state has already been decided. A residue must not terminate the queue.
async function cleanCandidate(path: string) {
  try {
    await rm(path, { recursive: true, force: true, maxRetries: 2 });
  } catch {
    console.error("候选目录清理失败");
  }
}

function stopReason(error: unknown) {
  if (error instanceof SandboxError)
    return error.reason === "configuration"
      ? "构建模式配置无效，请联系管理员。"
      : "构建执行环境不可用，请联系管理员。";
  if (
    error instanceof BudgetExceededError ||
    error instanceof DeepSeekRequestError
  )
    return error.message;
  if (error instanceof DeepSeekConfigError)
    return "平台尚未配置生成服务，请联系管理员。";
  if (error instanceof VerificationError) return "应用未通过验证，请重试。";
  if (error instanceof PlanningOutputError) {
    switch (error.code) {
      case "FILE_MISMATCH":
        return "应用计划未通过文件校验，本次生成已停止。";
      case "PLAN_LIMIT":
        return "本次规划仍超出生成规模上限，生成已停止。";
      case "INPUT_LIMIT":
        return "规划所需的上下文超过输入上限，本次生成已停止。";
      case "OUTPUT_TRUNCATED":
        return "应用计划超过单次输出上限，本次生成已停止。";
      case "EMPTY_OUTPUT":
        return "未收到应用计划，本次生成已停止。";
      case "INVALID_JSON":
      case "INVALID_SCHEMA":
        return "应用计划格式不符合要求，本次生成已停止。";
      default:
        return "应用规划未能完成，本次生成已停止。";
    }
  }
  if (error instanceof EmptyTaskOutputError) return error.message;
  if (error instanceof ModelOutputError && error.code === "EMPTY_OUTPUT")
    return "模型未返回可用内容，无法继续生成。";
  if (error instanceof ModelOutputError && error.code === "TOOL_STALLED")
    return "连续读取未获得新信息，无法继续生成。";
  if (error instanceof ModelOutputError && error.code === "TOOL_ERROR")
    return "无法通过工具取得生成所需的信息。";
  if (error instanceof ModelOutputError && error.code === "REPAIR_FILE_LIMIT")
    return "修复所需的文件数超出本轮变更上限，请缩小需求后重试。";
  if (error instanceof ModelOutputError && error.code === "INPUT_LIMIT")
    return "本次任务所需的上下文超过输入上限，请缩小本次需求后重试。";
  if (error instanceof ModelOutputError && error.code === "OUTPUT_TRUNCATED")
    return "生成内容超过单次输出上限，请缩小本次需求后重试。";
  if (error instanceof ModelOutputError) return "生成结果未通过文件校验。";
  return "无法处理应用源码，请检查本地存储或服务配置。";
}

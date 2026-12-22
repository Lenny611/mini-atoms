import type { PrismaClient } from "@prisma/client";
import { modelLimits } from "../lib/model-config";
import { updateProgress } from "../services/job.service";
import { publishVersion } from "../services/version.service";
import { buildAndVerify, VerificationError } from "./build";
import { readSources, writeChanges } from "./files";
import { callModel } from "./model";
import { repairPrompt } from "./prompts";

type Task = {
  projectId: string;
  jobId: string;
  candidate: string;
  prompt: string;
};
const stages = {
  typecheck: "检查代码类型",
  build: "构建应用",
  runtime: "验证应用启动",
};

export async function verifyAndPublish(
  db: PrismaClient,
  task: Task,
  dataRoot?: string,
) {
  const { projectId, jobId, candidate, prompt } = task;
  const limit = modelLimits().MODEL_MAX_REPAIRS;
  async function progress(stage: string, value: number) {
    if (!(await updateProgress(db, jobId, stage, value)))
      throw new Error("任务已停止");
  }
  for (let round = 0; ; round++) {
    const start = 72 + round * 4;
    try {
      await buildAndVerify(candidate, {
        onStage: (stage) =>
          progress(
            stages[stage],
            start + ["typecheck", "build", "runtime"].indexOf(stage),
          ),
      });
      break;
    } catch (error) {
      if (!(error instanceof VerificationError) || round >= limit) throw error;
      await progress("正在优化应用", start + 3);
      const sources = await readSources(candidate);
      await callModel(db, {
        projectId,
        jobId,
        stage: "repair",
        round: round + 1,
        prompt: repairPrompt(
          prompt,
          sources,
          error.stage + " " + error.message,
        ),
        validate: (code) =>
          writeChanges(
            candidate,
            {
              summary: "修复验证问题",
              files: code.files.map(({ path }) => ({
                path,
                action: Object.hasOwn(sources, path) ? "modify" : "create",
                description: "修复",
              })),
            },
            code,
          ),
      });
    }
  }
  await progress("发布应用", 98);
  return publishVersion(db, jobId, dataRoot);
}

import type { PrismaClient } from "@prisma/client";
import {
  FRAMEWORKS,
  requireFramework,
  type FrameworkConfig,
} from "../lib/framework";
import { modelLimits } from "../lib/model-config";
import { updateProgress } from "../services/job.service";
import { listTasks } from "../services/task.service";
import { checkBudget } from "../services/usage.service";
import { readJobSpec } from "./planning";
import { MAX_PLAN_FILES, ModelOutputError, type ModelOutput } from "./protocol";
import { publishVersion } from "../services/version.service";
import {
  buildAndVerify,
  checkBuildReady,
  VerificationError,
  type VerifiedBuild,
} from "./build";
import { readSources, writeChanges } from "./files";
import { callModel } from "./model";
import { sourceIndex } from "./source-index";
import { repairPrompt } from "./prompts";

type Task = {
  projectId: string;
  jobId: string;
  candidate: string;
  baseVersionId: string | null;
  framework: string;
  delivery?: ModelOutput<"taskPlan">["delivery"];
};
const stages = {
  typecheck: "检查代码类型",
  build: "构建应用",
  runtime: "验证应用启动",
};

// Only files named by the diagnostic can be rewritten. For pathless
// diagnostics start at the application entry and, for builds, its stylesheet.
export function repairContext(
  spec: string,
  sources: Record<string, string>,
  error: VerificationError,
  changedPaths: readonly string[] = [],
  framework: FrameworkConfig = FRAMEWORKS.react,
) {
  const paths = new Set<string>();
  for (const [path] of error.message.matchAll(
    /src\/[\p{L}\p{N}_./-]+\.(?:tsx?|css|vue)(?![\p{L}\p{N}_./-])/gu,
  )) {
    if (Object.hasOwn(sources, path)) paths.add(path);
  }
  if (!paths.size) {
    paths.add(framework.app);
    if (error.stage === "build") paths.add(framework.styles);
  }
  const selected: Record<string, string> = {};
  const others: Record<string, string> = {};
  for (const [file, source] of Object.entries(sources))
    (paths.has(file) ? selected : others)[file] = source;
  return {
    selected,
    prompt: repairPrompt(
      spec,
      selected,
      error.stage + " " + error.message,
      sourceIndex(others),
      changedPaths,
      framework,
    ),
  };
}

export async function verifyAndPublish(
  db: PrismaClient,
  task: Task,
  dataRoot?: string,
) {
  const { projectId, jobId, candidate, baseVersionId } = task;
  const expected = {
    projectId,
    framework: task.framework,
    baseVersionId,
    restoreFromVersionId: null,
  };
  await db.job.findUniqueOrThrow({
    where: {
      id: jobId,
      projectId,
      status: "running",
      baseVersionId,
      restoreFromVersionId: null,
      project: { framework: task.framework, publishedVersionId: baseVersionId },
    },
    select: { id: true },
  });
  const framework = requireFramework(task.framework);
  const { MODEL_MAX_REPAIRS: limit, PROJECT_TOKEN_LIMIT } = modelLimits();
  let spec: string | undefined;
  let changedPaths = new Set<string>();
  async function progress(stage: string, value: number) {
    if (!(await updateProgress(db, jobId, stage, value)))
      throw new Error("任务已停止");
  }
  let verified: VerifiedBuild;
  for (let round = 0; ; round++) {
    const start = 72 + round * 4;
    try {
      verified = await buildAndVerify(candidate, {
        jobId,
        round,
        framework,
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
      if (!spec) {
        // Check budget before loading private documents for the first repair.
        await checkBudget(db, { projectId, jobId }, PROJECT_TOKEN_LIMIT);
        spec = await readJobSpec({ projectId, jobId, dataRoot });
        const tasks = await listTasks(db, { projectId, jobId });
        if (!tasks.length || tasks.some((t) => t.status !== "completed"))
          throw new Error("任务尚未交付");
        changedPaths = new Set(
          tasks.flatMap((t) => t.files.map((f) => f.path)),
        );
      }
      const sources = await readSources(candidate, undefined, framework);
      const repair = repairContext(
        spec,
        sources,
        error,
        [...changedPaths],
        framework,
      );
      await checkBuildReady(framework);
      await callModel(db, {
        projectId,
        jobId,
        stage: "repair",
        round: round + 1,
        prompt: repair.prompt,
        validate: async (code) => {
          const nextPaths = new Set(changedPaths);
          for (const file of code.files) nextPaths.add(file.path);
          if (nextPaths.size > MAX_PLAN_FILES)
            throw new ModelOutputError(
              "修复超出累计变更文件上限",
              "REPAIR_FILE_LIMIT",
            );
          await writeChanges(
            candidate,
            {
              summary: "修复验证问题",
              files: code.files.map(({ path }) => ({
                path,
                action: Object.hasOwn(repair.selected, path)
                  ? "modify"
                  : "create",
                description: "修复",
              })),
            },
            code,
            framework,
          );
          changedPaths = nextPaths;
        },
      });
    }
  }
  await progress("发布应用", 98);
  return publishVersion(
    db,
    jobId,
    { ...expected, verified },
    dataRoot,
    task.delivery,
  );
}

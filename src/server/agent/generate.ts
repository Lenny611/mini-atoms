import { resolve } from "node:path";
import type { PrismaClient } from "@prisma/client";
import { updateProgress } from "../services/job.service";
import { callModel } from "./model";
import {
  FilePlanError,
  prepareCandidate,
  readSources,
  validatePlan,
  writeChanges,
} from "./files";
import { planPrompt, codePrompt, codeStage } from "./prompts";

type Generation = {
  projectId: string;
  jobId: string;
  prompt: string;
  candidate: string;
  baseline?: string;
};

export async function generateCandidate(db: PrismaClient, input: Generation) {
  const { projectId, jobId, prompt, candidate, baseline } = input;
  const modifying = baseline !== undefined;
  await prepareCandidate(baseline ?? resolve("templates/react"), candidate);
  const sources = await readSources(candidate);
  if (!(await updateProgress(db, jobId, "分析需求与规划文件", 20))) return;
  const plan = await callModel(db, {
    projectId,
    jobId,
    stage: "plan",
    prompt: planPrompt(prompt, sources, modifying),
    validate: (result) => {
      validatePlan(result, sources);
      if (
        !modifying &&
        !result.files.some((file) => file.path === "src/App.tsx")
      )
        throw new FilePlanError("首次生成须替换应用入口组件");
    },
  });
  if (!(await updateProgress(db, jobId, "生成应用代码", 40))) return;
  await callModel(db, {
    projectId,
    jobId,
    stage: codeStage(plan, modifying),
    taskId: "T1", // The current generator executes a single batch per job.
    prompt: codePrompt(prompt, sources, plan),
    validate: (result) => writeChanges(candidate, plan, result),
  });
  return updateProgress(db, jobId, "代码已生成，等待构建验证", 70);
}

import { FRAMEWORKS, type FrameworkConfig } from "../lib/framework";
import {
  FilePlanError,
  planDiagnosticSchema,
  targetType,
  type PlanDiagnostic,
} from "./files";
import { MAX_PLAN_FILES, type ModelOutputError } from "./protocol";

function location(task?: number, file?: number) {
  const prefix = task ? `第 ${task} 项任务` : "";
  return file ? `${prefix}${prefix ? "的" : ""}第 ${file} 个文件` : prefix;
}

function fileCorrection(issue: PlanDiagnostic, framework: FrameworkConfig) {
  const task = location(issue.taskIndex);
  const file = location(issue.taskIndex, issue.fileIndex);
  const prior = location(issue.conflictTaskIndex, issue.conflictFileIndex);
  const path =
    issue.path && targetType(issue.path, framework) === "file"
      ? ` ${issue.path} `
      : "";
  switch (issue.rule) {
    case "FILE_ENTRY_LIMIT":
      return `${file}超出文件条目上限。合并重复项，最多保留 ${MAX_PLAN_FILES} 个条目。`;
    case "PATH_OUT_OF_SCOPE":
      return `${file}路径超出可写范围，请改用允许的业务源码路径。当前应用入口是 ${framework.app}，如需修改请用 modify。`;
    case "DUPLICATE_PATH":
      return `${file}${path}与${prior}路径重复，请合并为一次交付。`;
    case "CREATE_EXISTING_FILE":
      return `${file}${path}已存在，请核对路径大小写并用 modify。`;
    case "MODIFY_MISSING_FILE":
      return `${file}${path}不存在，请核对路径大小写，新增文件用 create。`;
    case "MISSING_ENTRY":
      return `首次创建缺少应用入口，请安排一项任务用 modify 修改 ${framework.app}。`;
    case "DUPLICATE_TASK_ID":
      return `${task}与${prior}编号重复，请为每项任务分配唯一 id。`;
    case "DEPENDENCY_UNAVAILABLE": {
      const index = issue.dependencyIndex
        ? `第 ${issue.dependencyIndex} 个`
        : "";
      return `${task}的${index}依赖${path}不可用，请核对路径并将交付该文件的任务排在使用它的任务之前。`;
    }
  }
}

// Never echo a failed response or raw validator message in the system prompt.
export function planFeedback(
  error: ModelOutputError,
  framework: FrameworkConfig = FRAMEWORKS.react,
): string {
  const suffix = "保留核心交互，重新提交完整 JSON 计划。";
  if (error instanceof FilePlanError) {
    const issue = planDiagnosticSchema.safeParse(error.diagnostic);
    if (issue.success) return fileCorrection(issue.data, framework) + suffix;
  }
  switch (error.code) {
    case "EMPTY_OUTPUT":
      return "上次规划正文为空，请输出非空的计划对象。" + suffix;
    case "INVALID_JSON":
      return (
        "上次规划不是有效 JSON。请检查引号、逗号和括号，仅返回一个 JSON 对象，不要添加代码围栏。" +
        suffix
      );
    case "INVALID_SCHEMA":
      return (
        "上次规划结构不符合协议。请按示例核对 delivery、spec、tasks 的必填字段和类型，移除额外字段。" +
        suffix
      );
    default:
      return "上次规划未通过校验，请核对文件路径、操作和任务顺序。" + suffix;
  }
}

import { FRAMEWORKS, type FrameworkConfig } from "../lib/framework";
import { z } from "zod";

export const MAX_SPEC_CHARS = 3000;
export const MAX_PLAN_TASKS = 5;
export const MAX_PLAN_FILES = 8;
const nonBlank = z.string().regex(/\S/);
const fileSchema = z.strictObject({
  path: nonBlank,
  action: z.enum(["create", "modify"]),
  description: nonBlank,
});

const specSchema = z.strictObject({
  goal: nonBlank,
  interfaces: nonBlank,
  design: nonBlank,
});

export function renderSpec(spec: z.infer<typeof specSchema>): string {
  return `# 应用需求\n\n${spec.goal}\n\n## 接口约定\n\n${spec.interfaces}\n\n## 视觉与交互\n\n${spec.design}\n`;
}

export const taskSchema = z.strictObject({
  id: nonBlank.refine((id) => id.trim() === id),
  goal: nonBlank,
  acceptance: z.array(nonBlank).min(1),
  dependencies: z.array(nonBlank),
  files: z.array(fileSchema).min(1).max(3),
});

export const taskPlanSchema = z
  .strictObject({
    delivery: z.strictObject({
      scope: nonBlank,
      simplified: z.array(nonBlank),
      deferred: z.array(nonBlank),
      limitations: z.array(nonBlank),
    }),
    spec: specSchema.refine(
      (spec) => renderSpec(spec).length <= MAX_SPEC_CHARS,
    ),
    tasks: z.array(taskSchema).min(1),
  })
  .superRefine(({ tasks }, ctx) => {
    const files = new Set(
      tasks.flatMap((task) => task.files.map((file) => file.path)),
    );
    const limits = [];
    if (tasks.length > MAX_PLAN_TASKS)
      limits.push(`任务数 ${tasks.length}，最多 ${MAX_PLAN_TASKS}`);
    if (files.size > MAX_PLAN_FILES)
      limits.push(`变更文件数 ${files.size}，最多 ${MAX_PLAN_FILES}`);
    if (limits.length)
      ctx.addIssue({
        code: "custom",
        message: limits.join("。"),
        params: { planLimit: true },
      });
  });

const schemas = {
  taskPlan: taskPlanSchema,
  plan: z.strictObject({
    summary: nonBlank,
    files: z.array(fileSchema).min(1),
  }),
  code: z.strictObject({
    files: z
      .array(
        z.strictObject({
          path: nonBlank,
          content: nonBlank,
        }),
      )
      .min(1),
  }),
};

export type ModelOutputKind = keyof typeof schemas;
export type ModelOutput<K extends ModelOutputKind> = z.infer<
  (typeof schemas)[K]
>;

export function taskPlanProtocol(framework: FrameworkConfig) {
  return `只返回 JSON 对象，提供本轮交付说明、精简应用说明和有序任务，不输出代码、状态或额外字段。格式示例：{"delivery":{"scope":"按顺序切换八大行星","simplified":[],"deferred":[],"limitations":[]},"spec":{"goal":"按顺序浏览八大行星","interfaces":"src/utils/planets.ts 命名导出 planets，类型为 string[]","design":"深色背景，点击下一站切换行星"},"tasks":[{"id":"T1","goal":"定义行星数据","acceptance":["八颗行星按距太阳由近到远排列"],"dependencies":[],"files":[{"path":"src/utils/planets.ts","action":"create","description":"行星名称列表"}]},{"id":"T2","goal":"展示并切换行星","acceptance":["点击下一站后显示下一颗行星"],"dependencies":["src/utils/planets.ts"],"files":[{"path":"${framework.app}","action":"modify","description":"行星漫游界面"}]}]}`;
}

export const MODEL_PROTOCOLS = {
  taskPlan: taskPlanProtocol(FRAMEWORKS.react),
  plan: '只返回 JSON 对象，概括需求并列出相对路径、文件操作和职责。新增用 create，修改已有文件用 modify。格式示例：{"summary":"更新按钮颜色","files":[{"path":"src/styles.css","action":"modify","description":"将按钮改为蓝色"}]}',
  code: '只返回 JSON 对象。按相对路径提供每个变更文件的完整内容，保留原有功能。不要返回补丁、解释或 Markdown 代码块。格式示例：{"files":[{"path":"src/styles.css","content":"button { background: #185abc; }"}]}',
} satisfies Record<ModelOutputKind, string>;

export type ModelOutputErrorCode =
  | "OUTPUT_TRUNCATED"
  | "UNEXPECTED_FINISH"
  | "EMPTY_OUTPUT"
  | "INVALID_JSON"
  | "PLAN_LIMIT"
  | "REPAIR_FILE_LIMIT"
  | "INVALID_SCHEMA"
  | "FILE_MISMATCH"
  | "INPUT_LIMIT"
  | "TOOL_STALLED"
  | "TOOL_ERROR"
  | "INVALID_OUTPUT";

export class ModelOutputError extends Error {
  constructor(
    message: string,
    readonly code: ModelOutputErrorCode = "INVALID_OUTPUT",
  ) {
    super(message);
  }

  readonly name = "ModelOutputError";
}

export class PlanLimitError extends ModelOutputError {
  constructor(message: string) {
    super(message, "PLAN_LIMIT");
  }
}

// Only the numeric limit diagnostic can be sent back to the planner.
export function checkPlanLimits(error: z.ZodError) {
  for (const issue of error.issues) {
    if (issue.code === "custom" && issue.params?.planLimit)
      throw new PlanLimitError(issue.message);
  }
}

export function parseModelOutput<K extends ModelOutputKind>(
  kind: K,
  content: string | null,
  finishReason: string,
): ModelOutput<K>;
export function parseModelOutput(
  kind: ModelOutputKind,
  content: string | null,
  finishReason: string,
): ModelOutput<ModelOutputKind> {
  if (finishReason === "length")
    throw new ModelOutputError("模型输出被截断", "OUTPUT_TRUNCATED");
  if (finishReason !== "stop")
    throw new ModelOutputError("模型输出未正常结束", "UNEXPECTED_FINISH");
  if (!content?.trim())
    throw new ModelOutputError("模型输出为空", "EMPTY_OUTPUT");

  // JSON and validation errors can contain source text. Never propagate them.
  let value: unknown;
  try {
    value = JSON.parse(content);
  } catch {
    throw new ModelOutputError("模型输出不是有效 JSON", "INVALID_JSON");
  }
  const result = schemas[kind].safeParse(value);
  if (!result.success) {
    if (kind === "taskPlan") checkPlanLimits(result.error);
    throw new ModelOutputError("模型输出不符合文件协议", "INVALID_SCHEMA");
  }
  return result.data;
}

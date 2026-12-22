import { z } from "zod";

const nonBlank = z.string().regex(/\S/);
const schemas = {
  plan: z.strictObject({
    summary: nonBlank,
    files: z
      .array(
        z.strictObject({
          path: nonBlank,
          action: z.enum(["create", "modify"]),
          description: nonBlank,
        }),
      )
      .min(1),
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

export const MODEL_PROTOCOLS = {
  plan: '只返回 JSON 对象，概括需求并列出相对路径、文件操作和职责。新增用 create，修改已有文件用 modify。格式示例：{"summary":"更新按钮颜色","files":[{"path":"src/styles.css","action":"modify","description":"将按钮改为蓝色"}]}',
  code: '只返回 JSON 对象。按相对路径提供每个变更文件的完整内容，保留原有功能。不要返回补丁、解释或 Markdown 代码块。格式示例：{"files":[{"path":"src/styles.css","content":"button { background: #185abc; }"}]}',
} satisfies Record<ModelOutputKind, string>;

export type ModelOutputErrorCode =
  | "OUTPUT_TRUNCATED"
  | "UNEXPECTED_FINISH"
  | "EMPTY_OUTPUT"
  | "INVALID_JSON"
  | "INVALID_SCHEMA"
  | "FILE_MISMATCH"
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
  if (!result.success)
    throw new ModelOutputError("模型输出不符合文件协议", "INVALID_SCHEMA");
  return result.data;
}

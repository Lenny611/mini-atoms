import { z } from "zod";

const limits = z.object({
  PROJECT_TOKEN_LIMIT: z.coerce
    .number()
    .int()
    .min(0)
    .max(Number.MAX_SAFE_INTEGER)
    .default(100000),
  MODEL_TIMEOUT_MS: z.coerce
    .number()
    .int()
    .positive()
    .max(2147483647)
    .default(120000),
  MODEL_MAX_REPAIRS: z.coerce.number().int().min(0).max(5).default(2),
  MODEL_MAX_RETRIES: z.coerce.number().int().min(0).max(5).default(2),
});

export function modelLimits(
  env: Record<string, string | undefined> = process.env,
) {
  const result = limits.safeParse(env);
  if (!result.success) throw new Error("模型额度、超时或重试配置无效。");
  return result.data;
}

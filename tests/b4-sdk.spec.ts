import { expect, test } from "@playwright/test";
import {
  buildRequest,
  DeepSeekConfigError,
  DeepSeekRequestError,
  isRetryable,
} from "../src/server/lib/deepseek";

test("G1 使用非流式 JSON 协议，首次规划关闭思考，修复开启思考", () => {
  for (const [stage, type] of [
    ["plan", "disabled"],
    ["generate", "disabled"],
    ["modify", "disabled"],
    ["style", "disabled"],
    ["repair", "enabled"],
  ] as const) {
    const request = buildRequest({
      stage,
      system: "以 JSON 返回变更文件",
      prompt: "生成记账应用",
      maxTokens: 2048,
    });
    expect(request).toEqual({
      model: "deepseek-flash",
      messages: [
        { role: "system", content: "以 JSON 返回变更文件" },
        { role: "user", content: "生成记账应用" },
      ],
      thinking: { type },
      max_tokens: 2048,
      stream: false,
      response_format: { type: "json_object" },
    });
  }
});

test("B4.3 只有临时模型服务异常允许重试", () => {
  for (const code of [
    "TIMEOUT",
    "CONNECTION",
    "RATE_LIMIT",
    "UPSTREAM",
  ] as const)
    expect(isRetryable(new DeepSeekRequestError(code))).toBe(true);
  for (const code of ["AUTH", "BALANCE", "INVALID_REQUEST", "UNKNOWN"] as const)
    expect(isRetryable(new DeepSeekRequestError(code))).toBe(false);
  expect(isRetryable(new DeepSeekConfigError())).toBe(false);
  expect(isRetryable(new Error())).toBe(false);
});

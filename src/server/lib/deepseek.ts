import OpenAI, {
  APIConnectionError,
  APIConnectionTimeoutError,
  APIError,
} from "openai";

export const DEEPSEEK_MODEL = "deepseek-flash";
export type ModelStage = "plan" | "generate" | "style" | "modify" | "repair";
type RequestInput = {
  stage: ModelStage;
  planThinking?: boolean;
  system: string;
  prompt: string;
  maxTokens: number;
};

export function buildRequest({
  stage,
  planThinking = false,
  system,
  prompt,
  maxTokens,
}: RequestInput) {
  return {
    model: DEEPSEEK_MODEL,
    messages: [
      { role: "system", content: system },
      { role: "user", content: prompt },
    ],
    thinking: {
      type:
        (stage === "plan" && planThinking) || stage === "repair"
          ? "enabled"
          : "disabled",
    },
    max_tokens: maxTokens,
    response_format: { type: "json_object" },
    stream: false,
  } satisfies OpenAI.Chat.ChatCompletionCreateParamsNonStreaming & {
    thinking: { type: "enabled" | "disabled" };
  };
}

export class DeepSeekConfigError extends Error {
  readonly code = "MISSING_API_KEY";
  constructor() {
    super("服务端未配置 DEEPSEEK_API_KEY。");
    this.name = "DeepSeekConfigError";
  }
}

const messages = {
  TIMEOUT: "模型请求超时。",
  CONNECTION: "无法连接模型服务。",
  RATE_LIMIT: "模型服务请求过于频繁。",
  UPSTREAM: "模型服务暂时不可用。",
  AUTH: "模型服务身份验证失败。",
  BALANCE: "模型服务账户余额不足。",
  INVALID_REQUEST: "模型服务拒绝了当前请求。",
  UNKNOWN: "模型调用异常。",
};

export class DeepSeekRequestError extends Error {
  constructor(readonly code: keyof typeof messages) {
    super(messages[code]);
    this.name = "DeepSeekRequestError";
  }
}

export function isRetryable(error: unknown) {
  return (
    error instanceof DeepSeekRequestError &&
    ["TIMEOUT", "CONNECTION", "RATE_LIMIT", "UPSTREAM"].includes(error.code)
  );
}

function classify(error: unknown): keyof typeof messages {
  if (error instanceof APIConnectionTimeoutError) return "TIMEOUT";
  if (error instanceof APIConnectionError) return "CONNECTION";
  if (!(error instanceof APIError) || !error.status) return "UNKNOWN";
  if (error.status === 408) return "TIMEOUT";
  if (error.status === 429) return "RATE_LIMIT";
  if (error.status >= 500) return "UPSTREAM";
  if (error.status === 401 || error.status === 403) return "AUTH";
  if (error.status === 402) return "BALANCE";
  return "INVALID_REQUEST";
}

type ToolInput = {
  messages: OpenAI.Chat.ChatCompletionMessageParam[];
  tools?: OpenAI.Chat.ChatCompletionFunctionTool[];
  maxTokens: number;
};

export function buildToolRequest({ messages, tools, maxTokens }: ToolInput) {
  return {
    model: DEEPSEEK_MODEL,
    messages,
    ...(tools?.length ? { tools } : {}),
    thinking: { type: "disabled" },
    max_tokens: maxTokens,
    response_format: { type: "json_object" },
    stream: false,
  } as const;
}

export async function requestCompletion(
  input: (RequestInput | ToolInput) & { timeoutMs: number },
): Promise<OpenAI.Chat.ChatCompletion> {
  const apiKey = process.env.DEEPSEEK_API_KEY?.trim();
  if (!apiKey) throw new DeepSeekConfigError();

  const signal = AbortSignal.timeout(input.timeoutMs);
  try {
    const client = new OpenAI({
      apiKey,
      baseURL: "https://api.deepseek.com",
      organization: null,
      project: null,
      adminAPIKey: null,
      timeout: input.timeoutMs,
      maxRetries: 0,
      logLevel: "off",
      fetchOptions: { redirect: "error" },
    });
    return await client.chat.completions.create(
      "messages" in input ? buildToolRequest(input) : buildRequest(input),
      {
        signal,
      },
    );
  } catch (error) {
    // SDK errors may include upstream bodies or request details.
    throw new DeepSeekRequestError(
      signal.aborted ? "TIMEOUT" : classify(error),
    );
  }
}

import { test, expect } from "@playwright/test";
import {
  MODEL_PROTOCOLS,
  ModelOutputError,
  parseModelOutput,
} from "../src/server/agent/protocol";

function example(kind: keyof typeof MODEL_PROTOCOLS) {
  const prompt = MODEL_PROTOCOLS[kind];
  return prompt.slice(prompt.indexOf("{"));
}

test("B4.2 协议示例满足各自的结构约束，源码保留空白与换行", () => {
  const plan = parseModelOutput("plan", example("plan"), "stop");
  const code = parseModelOutput("code", example("code"), "stop");
  expect(plan.files[0].action).toBe("modify");
  const source = "  " + code.files[0].content + "\n";
  code.files[0].content = source;
  expect(
    parseModelOutput("code", JSON.stringify(code), "stop").files[0].content,
  ).toBe(source);
});

test("B4.2 输出截断、空白、字段不匹配和异常结束时不返回部分文件", () => {
  for (const kind of ["plan", "code"] as const) {
    const valid = example(kind);
    expect(() => parseModelOutput(kind, valid, "length")).toThrow("被截断");
    expect(() => parseModelOutput(kind, valid, "content_filter")).toThrow(
      "未正常结束",
    );
    for (const empty of [null, "", " \n"]) {
      expect(() => parseModelOutput(kind, empty, "stop")).toThrow("为空");
    }
    expect(() => parseModelOutput(kind, valid.slice(0, -1), "stop")).toThrow(
      "有效 JSON",
    );
    const result = parseModelOutput(kind, valid, "stop");
    for (const files of [[], [...result.files, { path: "src/App.tsx" }]]) {
      expect(() =>
        parseModelOutput(kind, JSON.stringify({ ...result, files }), "stop"),
      ).toThrow("不符合文件协议");
    }
  }
  expect(() =>
    parseModelOutput(
      "plan",
      example("plan").replace("modify", "delete"),
      "stop",
    ),
  ).toThrow(ModelOutputError);
});

test("B4.2 解析错误不携带响应原文或未知字段", () => {
  for (const content of ["private-content", '{"private-content":true}']) {
    let failure: unknown;
    try {
      parseModelOutput("code", content, "stop");
    } catch (error) {
      failure = error;
    }
    expect(failure).toBeInstanceOf(ModelOutputError);
    expect(String(failure)).not.toContain("private-content");
    expect(failure).not.toHaveProperty("cause");
  }
});

test("G1 可区分截断、异常结束、空结果、JSON 及协议校验错误", () => {
  for (const kind of ["plan", "code"] as const) {
    for (const [finish, content, code] of [
      ["length", "{", "OUTPUT_TRUNCATED"],
      ["content_filter", null, "UNEXPECTED_FINISH"],
      ["stop", " ", "EMPTY_OUTPUT"],
      ["stop", "{", "INVALID_JSON"],
      ["stop", "{}", "INVALID_SCHEMA"],
    ] as const) {
      expect(() => parseModelOutput(kind, content, finish)).toThrow(
        expect.objectContaining({ code }),
      );
    }
  }
});

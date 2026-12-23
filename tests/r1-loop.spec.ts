import { resolve } from "node:path";
import { test, expect } from "@playwright/test";
import { createReadTools } from "../src/server/agent/read-tools";
import {
  ToolConversation,
  executeReadRound,
} from "../src/server/agent/tool-loop";
import type { ToolDiagnostic } from "../src/server/services/usage.service";

function call(id: string, path = "SPEC.md") {
  return {
    id,
    type: "function" as const,
    function: { name: "read_file", arguments: JSON.stringify({ path }) },
  };
}

test("R1 同轮越界只执行第 15 项，所有拒绝响应配对，最终交付不可再读", async () => {
  const session = new ToolConversation("生成应用", 14);
  const tools = createReadTools(resolve("templates/react"), {
    "SPEC.md": "目标",
  });
  const diagnostics: ToolDiagnostic[] = [];
  const { messages, trace } = await executeReadRound(
    tools,
    [call("a"), call("b"), call("c")],
    null,
    session.request().messages,
    session.used,
    diagnostics,
  );
  expect(trace).toHaveLength(1);
  expect(diagnostics).toMatchObject([
    { executed: true, newInformation: true },
    { executed: false, errorCode: "TOOL_LIMIT" },
    { executed: false, errorCode: "TOOL_LIMIT" },
  ]);
  expect(messages.slice(1)).toMatchObject(
    ["a", "b", "c"].map((tool_call_id) => ({ role: "tool", tool_call_id })),
  );
  expect(messages[1].content).toContain("目标");
  for (const m of messages.slice(2))
    expect(JSON.parse(String(m.content))).toEqual({
      ok: false,
      error: "TOOL_LIMIT",
    });
  session.append(messages, diagnostics);
  expect(session.used).toBe(15);
  for (const request of [session.request(), session.request(true)]) {
    expect(request.tools).toBeUndefined();
    expect(request.messages[0].content).toContain("仅交付代码");
  }
});

test("R1 连续三轮没有进展时停止读取，新信息重置停滞轮数", async () => {
  const session = new ToolConversation("生成应用", 0);
  const tools = createReadTools(resolve("templates/react"), {
    "SPEC.md": "目标",
  });
  for (const [i, path] of [
    "missing",
    "missing",
    "SPEC.md",
    "SPEC.md",
    "missing",
    "missing",
  ].entries()) {
    const diagnostics: ToolDiagnostic[] = [];
    const request = session.request();
    expect(request.tools).toHaveLength(3);
    if (i === 5) expect(request.messages[0].content).toContain("剩余 10 次");
    const { messages } = await executeReadRound(
      tools,
      [call(String(i), path)],
      null,
      request.messages,
      session.used,
      diagnostics,
    );
    session.append(messages, diagnostics);
  }
  expect(session.used).toBe(6);
  expect(session.request().tools).toBeUndefined();
  expect(session.request().messages[0].content).toContain("连续三轮");
});

test("R1 70% 提醒，85% 移除无进展的旧轮次并保留最新配对和任务依据", () => {
  const session = new ToolConversation("任务依据", 0);
  const add = (id: string, n: number, newInformation: boolean) =>
    session.append(
      [
        { role: "assistant", content: null, tool_calls: [call(id)] },
        { role: "tool", tool_call_id: id, content: "x".repeat(n) },
      ],
      [
        {
          name: "read_file",
          durationMs: 1,
          resultChars: n,
          truncated: false,
          newInformation,
          executed: true,
        },
      ],
    );
  add("keep", 130_000, true);
  add("repeat", 20_000, false);
  expect(session.request().messages[0].content).toContain("优先读取必要信息");
  add("recent", 25_000, true);
  const request = session.request();
  expect(request.messages[1].content).toBe("任务依据");
  expect(request.messages.slice(2)).toMatchObject(
    ["keep", "recent"].flatMap((id) => [
      { role: "assistant", tool_calls: [{ id }] },
      { role: "tool", tool_call_id: id },
    ]),
  );
  expect(session.used).toBe(3);
  expect(session.request()).toEqual(request);
  expect(() => new ToolConversation("x".repeat(200_000), 0).request()).toThrow(
    "输入限制",
  );
});

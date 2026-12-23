import { expect, test } from "@playwright/test";
import { NextResponse } from "next/server";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { remainingInput } from "../src/server/agent/attempt";
import { VerificationError } from "../src/server/agent/build";
import { prepareCandidate } from "../src/server/agent/files";
import { callModel, retryDelayMs } from "../src/server/agent/model";
import { planTasks } from "../src/server/agent/planning";
import { ModelOutputError } from "../src/server/agent/protocol";
import { createReadTools } from "../src/server/agent/read-tools";
import {
  executeReadRound,
  toolRoundInput,
} from "../src/server/agent/tool-loop";
import { repairContext } from "../src/server/agent/verify";
import { buildToolRequest } from "../src/server/lib/deepseek";
import { projectFiles } from "../src/server/lib/project-files";
import { resolveGuest } from "../src/server/services/guest.service";
import { claimNextJob } from "../src/server/services/job.service";
import { acceptPrompt } from "../src/server/services/project.service";
import { createTestDatabase } from "./helpers/database";

test("G3 五轮工具调用保持消息配对，按执行次数限制工具，历史仅在当前会话内", async () => {
  const tools = createReadTools(resolve("templates/react"), {
    "SPEC.md": "行星切换",
  });
  const messages: Parameters<typeof toolRoundInput>[0] = [
    { role: "user", content: "切换行星" },
  ];
  for (let i = 0; i < 5; i++) {
    expect(toolRoundInput(messages, i * 2).tools).toHaveLength(3);
    const calls = ["SPEC.md", "src/App.tsx"].map((path, n) => ({
      id: i + "-" + n,
      type: "function" as const,
      function: { name: "read_file", arguments: JSON.stringify({ path }) },
    }));
    const round = await executeReadRound(tools, calls, null, messages, i * 2);
    expect(
      round.messages.slice(1).map((m) => m.role === "tool" && m.tool_call_id),
    ).toEqual(calls.map((c) => c.id));
    messages.push(...round.messages);
    const body = buildToolRequest({
      ...toolRoundInput(messages, (i + 1) * 2),
      maxTokens: 16384,
    });
    expect(remainingInput(body)).toBeGreaterThanOrEqual(0);
  }
  expect(messages).toHaveLength(16);
  expect(toolRoundInput(messages, 10).tools).toHaveLength(3);
  expect(toolRoundInput(messages, 15).tools).toBeUndefined();
  expect(
    toolRoundInput([{ role: "user", content: "新会话" }], 0).messages,
  ).toHaveLength(1);
});

test("G3 修复只包含诊断文件正文，其他文件保留接口摘要", () => {
  const path = "src/components/Planet.tsx";
  const sources = {
    [path]: "export function Planet(){return <div>错误位置</div>}",
    "src/App.tsx":
      "export default function App(){return <main>入口正文</main>}",
    "src/utils/planets.ts":
      'export const planets=["' + "无关数据".repeat(20000) + '"]',
  };
  const repair = repairContext(
    "切换行星",
    sources,
    new VerificationError("typecheck", path + "(1,2): error TS2322"),
  );
  expect(JSON.parse(repair.prompt.split("\n").at(-1)!)).toMatchObject({
    spec: "切换行星",
  });
  expect(repair.selected).toEqual({ [path]: sources[path] });
  expect(repair.prompt).toContain("错误位置");
  expect(repair.prompt).toContain("planets");
  expect(repair.prompt).not.toMatch(/入口正文|无关数据/);
  expect(
    repairContext(
      "切换行星",
      sources,
      new VerificationError("runtime", "启动失败"),
    ).selected,
  ).toEqual({ "src/App.tsx": sources["src/App.tsx"] });
});

test("G3 规划及修复包含 JSON 转义开销，超过预算不请求、不重复计费", async () => {
  const { db, url, dispose } = await createTestDatabase();
  try {
    const guest = await resolveGuest(db, new NextResponse().cookies, false);
    const job = await acceptPrompt(db, guest, "行星漫游");
    const dataRoot = dirname(fileURLToPath(url));
    await claimNextJob(db);
    const candidate = await projectFiles(dataRoot).candidateDirectory(
      job.projectId,
      job.jobId,
    );
    await prepareCandidate(resolve("templates/react"), candidate);
    const large = '"'.repeat(101_000);
    await expect(
      planTasks(db, { ...job, dataRoot }, large),
    ).rejects.toMatchObject({ code: "INPUT_LIMIT" });
    await expect(
      callModel(db, { ...job, stage: "repair", prompt: large }),
    ).rejects.toMatchObject({ code: "INPUT_LIMIT" });
    expect(
      retryDelayMs(new ModelOutputError("过长", "INPUT_LIMIT"), 0, 2),
    ).toBeNull();
    expect(await db.usageLog.count()).toBe(0);
    expect(await db.task.count()).toBe(0);
  } finally {
    await dispose();
  }
});

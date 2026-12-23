import { expect, test } from "@playwright/test";
import { NextResponse } from "next/server";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createReadTools } from "../src/server/agent/read-tools";
import { resolveGuest } from "../src/server/services/guest.service";
import { acceptPrompt } from "../src/server/services/project.service";
import { listTasks } from "../src/server/services/task.service";
import { runNextJob } from "../src/server/workers/generation";
import { projectFiles } from "../src/server/lib/project-files";
import { readSources } from "../src/server/agent/files";
import { createTestDatabase } from "./helpers/database";

const app = "src/App.tsx",
  books = "src/utils/books.ts",
  css = "src/styles.css";
const plan = {
  delivery: {
    scope: "书架列表",
    simplified: [],
    deferred: [],
    limitations: [],
  },
  spec: { goal: "显示书籍", interfaces: "导出 books", design: "列表" },
  tasks: [books, app, css].map((path, i) => ({
    id: "T" + (i + 1),
    goal: "交付" + path,
    acceptance: ["能展示书籍"],
    dependencies: i ? [i === 1 ? books : app] : [],
    files: [{ path, action: i ? "modify" : "create", description: "书架" }],
  })),
};
const code = (path: string, content: string) => ({
  files: [{ path, content }],
});
const first = code(books, 'export const books = ["春天"];');
const second = code(
  app,
  'import {books} from "./utils/books"; export default function App(){return <main>{books[0]}</main>}',
);
const third = code(css, "main { color: green; }");
function reads(count: number, path: string) {
  return Array.from({ length: count }, (_, i) => ({
    id: "read-" + i,
    type: "function",
    function: { name: "read_file", arguments: JSON.stringify({ path }) },
  }));
}

for (const scenario of [
  "恢复发布",
  "再次为空",
  "额度耗尽",
  "停滞恢复",
  "工具耗尽",
  "共享重试",
  "读前交付",
] as const) {
  test("R3 电子书架 T2 · " + scenario, async () => {
    const { db, url, dispose } = await createTestDatabase();
    const dataRoot = dirname(fileURLToPath(url));
    const env = process.env;
    const fetch = globalThis.fetch;
    try {
      const guest = await resolveGuest(db, new NextResponse().cookies, false);
      const job = await acceptPrompt(db, guest, "帮我做个电子书架");
      const stalled = scenario === "停滞恢复";
      const success = stalled || scenario === "恢复发布";
      const initial = stalled
        ? Array.from({ length: 3 }, () => reads(1, "package-lock.json"))
        : scenario === "共享重试"
          ? ["{", " "]
          : [reads(scenario === "工具耗尽" ? 15 : 8, books), " "];
      const resume = success
        ? [reads(stalled ? 1 : 8, app), second, third]
        : scenario === "再次为空"
          ? [" "]
          : scenario === "读前交付"
            ? [second]
            : [];
      const responses = [plan, first, ...initial, ...resume];
      const requests: {
        messages: { content: string; role: string }[];
        tools?: unknown;
      }[] = [];
      const states: unknown[] = [];
      process.env = {
        ...env,
        DEEPSEEK_API_KEY: "offline",
        PROJECT_TOKEN_LIMIT: scenario === "额度耗尽" ? "40" : "100000",
        MODEL_MAX_RETRIES: ["共享重试", "读前交付"].includes(scenario)
          ? "1"
          : "2",
      };
      globalThis.fetch = async (_url, init) => {
        const i = requests.length;
        requests.push(JSON.parse(String(init?.body)));
        if (i === 2 + initial.length) {
          states.push(
            await db.job.findUnique({ where: { id: job.jobId } }),
            (await listTasks(db, job)).map((t) => t.status),
          );
        }
        const result = responses[i];
        const calls = Array.isArray(result);
        return Response.json({
          choices: [
            {
              finish_reason: calls ? "tool_calls" : "stop",
              message: {
                role: "assistant",
                ...(calls
                  ? { tool_calls: result, content: null }
                  : {
                      content:
                        typeof result === "string"
                          ? result
                          : JSON.stringify(result),
                    }),
              },
            },
          ],
          usage: { total_tokens: 10 },
        });
      };
      await runNextJob(db, dataRoot);
      const current = await db.job.findUniqueOrThrow({
        where: { id: job.jobId },
      });
      expect(requests, current.reason ?? scenario).toHaveLength(
        responses.length,
      );
      expect(current).toMatchObject({
        status: success ? "succeeded" : "failed",
        progress: success ? 99 : 50,
      });
      expect(await db.job.count()).toBe(1);
      expect(await db.message.count({ where: { role: "user" } })).toBe(1);
      expect(await db.message.count({ where: { role: "assistant" } })).toBe(
        Number(success),
      );
      expect(await db.version.count()).toBe(Number(success));
      expect((await listTasks(db, job)).map((t) => t.status)).toEqual([
        "completed",
        success ? "completed" : "failed",
        success ? "completed" : "pending",
      ]);
      const logs = await db.usageLog.findMany({ where: job });
      expect(logs).toHaveLength(responses.length);
      expect(logs.filter((l) => l.stage === "plan")).toHaveLength(1);
      expect(logs.filter((l) => l.taskId === "T1")).toHaveLength(1);
      const rows = logs.filter((l) => l.taskId === "T2");
      expect(
        rows.filter((l) => l.recoveryStrategy === "task_recovery"),
      ).toHaveLength(resume.length ? 1 : 0);
      if (resume.length) {
        expect(states).toMatchObject([
          { status: "running", progress: 50 },
          ["completed", "running", "pending"],
        ]);
        const fresh = requests[2 + initial.length];
        expect(fresh.messages.map((m) => m.role)).toEqual(["system", "user"]);
        expect(fresh.messages[1].content).toBe(requests[2].messages[1].content);
        expect(fresh.messages[1].content).toContain(books);
        expect(fresh.messages[0].content).toContain(
          stalled ? "剩余 12 次" : "剩余 7 次",
        );
      }
      if (scenario === "恢复发布") {
        expect(rows.reduce((n, l) => n + (l.toolCount ?? 0), 0)).toBe(15);
        expect(requests.at(-2)?.tools).toBeUndefined();
        expect(JSON.stringify(requests.at(-2))).toContain("TOOL_LIMIT");
      }
      if (stalled)
        expect(rows.some((l) => l.errorCode === "TOOL_STALLED")).toBe(true);
      if (!success) {
        const dir = await projectFiles(dataRoot).candidateDirectory(
          job.projectId,
          job.jobId,
        );
        expect(await readSources(dir)).toEqual({
          ...(await readSources(resolve("templates/react"))),
          [books]: first.files[0].content,
        });
        if (scenario === "额度耗尽") expect(current.reason).toContain("额度");
        if (scenario === "再次为空" || scenario === "共享重试")
          expect(current.reason).toContain("未收到可用代码");
      }
    } finally {
      globalThis.fetch = fetch;
      process.env = env;
      await dispose();
    }
  });
}

test("R3 恢复时只读部分行或跳过分页不能算作完整读取", async () => {
  const pending = new Set([app]);
  const tools = createReadTools(resolve("templates/react"), {}, pending);
  await tools("read_file", { path: app, startLine: 2, endLine: 2 });
  expect(pending.has(app)).toBe(true);
  await tools("read_file", { path: app });
  expect(pending.size).toBe(0);
});

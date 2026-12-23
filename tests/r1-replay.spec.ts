import { expect, test } from "@playwright/test";
import { NextResponse } from "next/server";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { prepareCandidate } from "../src/server/agent/files";
import { runToolTask } from "../src/server/agent/tool-loop";
import { projectFiles } from "../src/server/lib/project-files";
import { resolveGuest } from "../src/server/services/guest.service";
import { claimNextJob } from "../src/server/services/job.service";
import { acceptPrompt } from "../src/server/services/project.service";
import { taskToolCount } from "../src/server/services/usage.service";
import { createTestDatabase } from "./helpers/database";

function tool(name: string, args: object) {
  return {
    type: "function",
    function: { name, arguments: JSON.stringify(args) },
  };
}
const read = (path: string) => tool("read_file", { path });
const list = tool("list_files", {});
const delivery = {
  files: [
    {
      path: "src/App.tsx",
      content: "export default function App(){return <main/>}",
    },
  ],
};

// Reproduce the observed call shape, not the original user's data or model output.
const shelf = [
  [
    read("src/App.tsx"),
    read("src/styles.css"),
    read("src/utils/bookUtils.ts"),
    read("src/utils/types.ts"),
    read("src/storage.ts"),
  ],
  [tool("list_files", { path: "src" }), read("SPEC.md")],
  [list, read("package.json")],
  [read("plan.json")],
  [tool("search_files", { query: "absent-term" }), list],
];
for (const scenario of ["直接交付", "继续读取", "停滞", "无需工具"] as const) {
  test("R1 电子书架会话 · " + scenario, async () => {
    const { db, url, dispose } = await createTestDatabase();
    const fetch = globalThis.fetch;
    const env = process.env;
    try {
      const guest = await resolveGuest(db, new NextResponse().cookies, false);
      const prompt = "帮我做个电子书架";
      const job = await acceptPrompt(db, guest, prompt);
      await claimNextJob(db);
      const dataRoot = dirname(fileURLToPath(url));
      const root = await projectFiles(dataRoot).candidateDirectory(
        job.projectId,
        job.jobId,
      );
      await prepareCandidate(resolve("templates/react"), root);
      await mkdir(join(root, "src/utils"), { recursive: true });
      for (const file of ["bookUtils.ts", "types.ts"])
        await writeFile(join(root, "src/utils", file), "export {};");
      const scope = { ...job, taskId: "T2" };
      const input = {
        ...scope,
        dataRoot,
        prompt,
        documents: { "SPEC.md": "书籍分类", "plan.json": "{}" },
      };
      const rounds =
        scenario === "无需工具"
          ? []
          : scenario === "停滞"
            ? Array.from({ length: 3 }, () => [read("package-lock.json")])
            : scenario === "继续读取"
              ? [...shelf, [list, list], [list, list, list]]
              : shelf;
      const requests: {
        tools?: unknown;
        messages: { role: string; content: string; tool_call_id?: string }[];
      }[] = [];
      process.env = {
        ...env,
        DEEPSEEK_API_KEY: "offline",
        PROJECT_TOKEN_LIMIT: "100000",
        MODEL_MAX_RETRIES: "0",
      };
      globalThis.fetch = async (_url, init) => {
        const i = requests.length;
        requests.push(JSON.parse(String(init?.body)));
        const calls = rounds[i]?.map((call, j) => ({
          ...call,
          id: i + "-" + j,
        }));
        return Response.json({
          choices: [
            {
              finish_reason: calls ? "tool_calls" : "stop",
              message: {
                role: "assistant",
                ...(calls
                  ? { tool_calls: calls, content: null }
                  : { content: JSON.stringify(delivery) }),
              },
            },
          ],
          usage: { total_tokens: 100 },
        });
      };
      expect((await runToolTask(db, input)).code).toEqual(delivery);
      expect(requests).toHaveLength(rounds.length + 1);
      for (const request of requests.slice(0, -1))
        expect(request.tools).toBeDefined();
      const last = requests.at(-1)!;
      const logs = await db.usageLog.findMany({
        where: scope,
        orderBy: { round: "asc" },
      });
      expect(logs.map((row) => row.toolCount)).toEqual([
        ...rounds.map((r, i) => (i === 6 ? 1 : r.length)),
        null,
      ]);
      // Only the model that requested a file should receive its contents.
      const templateContent =
        /mini-atoms:storage:snapshot|mini-atoms:ready|100dvh|\^19\.2\.0/;
      expect(JSON.stringify(requests[0])).not.toMatch(templateContent);
      expect(JSON.stringify(logs)).not.toMatch(templateContent);
      if (scenario === "直接交付" || scenario === "继续读取") {
        const toolResult = (id: string) => {
          const message = requests[5].messages.find(
            (m) => m.tool_call_id === id,
          );
          if (!message) throw new Error("缺少工具结果 " + id);
          return JSON.parse(message.content);
        };
        expect(toolResult("0-4")).toMatchObject({
          ok: true,
          content: expect.stringContaining("export const storage"),
        });
        const manifest = toolResult("2-1");
        expect(manifest).toMatchObject({
          ok: true,
          content: expect.stringContaining("lucide-react"),
        });
        expect(manifest.content).not.toMatch(
          /scripts|devDependencies|prisma|next/,
        );
        for (const [row, path] of [
          [0, "src/storage.ts"],
          [2, "package.json"],
        ] as const)
          expect(logs[row].tools).toContainEqual(
            expect.objectContaining({
              path,
              targetType: "template",
              executed: true,
              newInformation: true,
              errorCode: null,
            }),
          );
        expect(requests[5].tools).toBeDefined();
        expect(requests[5].messages[0].content).toContain("剩余 3 次");
        expect(logs[4].tools).toMatchObject([
          { newInformation: false },
          { newInformation: false },
        ]);
      }
      if (scenario === "停滞" || scenario === "继续读取")
        expect(last.tools).toBeUndefined();
      if (scenario === "继续读取") {
        const tail = last.messages.filter((m) => m.role === "tool").slice(-3);
        expect(tail.map((m) => m.tool_call_id)).toEqual(["6-0", "6-1", "6-2"]);
        for (const message of tail.slice(1))
          expect(JSON.parse(message.content)).toMatchObject({
            error: "TOOL_LIMIT",
          });
        expect(logs[6].tools).toMatchObject([
          {},
          { executed: false },
          { executed: false },
        ]);
        expect(await taskToolCount(db, scope)).toBe(15);
        expect(await taskToolCount(db, { ...scope, taskId: "T1" })).toBe(0);
        // Re-entering T2 must not restore the tool budget.
        await runToolTask(db, input);
        expect(requests.at(-1)?.tools).toBeUndefined();
        expect(await taskToolCount(db, scope)).toBe(15);
      }
    } finally {
      globalThis.fetch = fetch;
      process.env = env;
      await dispose();
    }
  });
}

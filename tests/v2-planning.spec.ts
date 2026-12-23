import { expect, test } from "@playwright/test";
import { NextResponse } from "next/server";
import { validateTaskPlan } from "../src/server/agent/files";
import { callModel } from "../src/server/agent/model";
import { MODEL_PROTOCOLS } from "../src/server/agent/protocol";
import { resolveGuest } from "../src/server/services/guest.service";
import { claimNextJob } from "../src/server/services/job.service";
import { acceptPrompt } from "../src/server/services/project.service";
import { createTestDatabase } from "./helpers/database";

const example = MODEL_PROTOCOLS.taskPlan;
const valid = example.slice(example.indexOf("{"));
const invalid = valid.replace('"action":"modify"', '"action":"create"');
const partial = '{"broken_plan":';
const sources = { "src/App.tsx": "export default function App(){}" };

for (const [name, sequence, retries, budget, failure, mode] of [
  ["首次成功", ["ok"], 2, 100000, null],
  ["文件校验失败后成功", ["file", "ok"], 2, 100000, null],
  ["截断后精简成功", ["length", "ok"], 2, 4150, null],
  [
    "修改规划先校验失败再截断",
    ["file", "length", "ok"],
    2,
    100000,
    null,
    "modify",
  ],
  [
    "网络错误与文件错误共享次数",
    ["network", "file", "file"],
    2,
    100000,
    "FILE_MISMATCH",
  ],
  [
    "两次截断之间出现文件错误",
    ["length", "file", "length"],
    4,
    100000,
    "OUTPUT_TRUNCATED",
  ],
  ["禁止重试", ["length"], 0, 100000, "OUTPUT_TRUNCATED"],
  ["额度耗尽", ["file"], 2, 100, "BUDGET_EXCEEDED"],
  [
    "修复保持思考且截断直接停止",
    ["length"],
    2,
    100000,
    "OUTPUT_TRUNCATED",
    "repair",
  ],
] as const) {
  test("V2 " + name, async () => {
    const { db, dispose } = await createTestDatabase();
    const env = process.env;
    const fetch = globalThis.fetch;
    const repair = mode === "repair";
    const requests: {
      max_tokens: number;
      thinking: { type: string };
      messages: { content: string }[];
    }[] = [];
    try {
      process.env = {
        ...env,
        DEEPSEEK_API_KEY: "offline",
        MODEL_MAX_RETRIES: String(retries),
        PROJECT_TOKEN_LIMIT: String(budget),
      };
      const guest = await resolveGuest(db, new NextResponse().cookies, false);
      const job = await acceptPrompt(db, guest, "展示行星");
      await claimNextJob(db);
      globalThis.fetch = async (_url, init) => {
        const step = sequence[requests.length];
        requests.push(JSON.parse(String(init?.body)));
        if (step === "network")
          return Response.json(
            { error: { message: "temporary" } },
            { status: 503 },
          );
        return Response.json({
          choices: [
            {
              finish_reason: step === "length" ? "length" : "stop",
              message: {
                role: "assistant",
                content:
                  step === "length"
                    ? partial
                    : step === "file"
                      ? invalid
                      : valid,
              },
            },
          ],
          usage: { total_tokens: 100 },
        });
      };
      const base = { ...job, prompt: "展示行星" };
      const result = repair
        ? callModel(db, { ...base, stage: "repair" })
        : callModel(db, {
            ...base,
            stage: "plan",
            protocol: "taskPlan",
            validate: (plan) =>
              validateTaskPlan(plan, sources, mode === "modify"),
          });
      if (failure)
        await expect(result).rejects.toMatchObject({ code: failure });
      else expect(await result).toEqual(JSON.parse(valid));
      expect(requests).toHaveLength(sequence.length);
      const rows = await db.usageLog.findMany({
        where: job,
        orderBy: { attempt: "asc" },
      });
      expect(rows).toHaveLength(sequence.length);
      let used = 0;
      for (const [i, step] of sequence.entries()) {
        const body = requests[i];
        expect(body.thinking.type).toBe(repair ? "enabled" : "disabled");
        expect(body.max_tokens).toBe(
          Math.min(repair ? 16384 : 4096, budget - used),
        );
        expect(JSON.stringify(body)).not.toContain("broken_plan");
        if (i > 0 && sequence[i - 1] === "length")
          expect(body.messages[0].content).toMatch(/精简/);
        expect(rows[i].totalTokens).toBe(step === "network" ? null : 100);
        expect(rows[i].errorCode).toBe(
          {
            network: "UPSTREAM",
            file: "FILE_MISMATCH",
            length: "OUTPUT_TRUNCATED",
            ok: null,
          }[step],
        );
        if (step !== "network") used += 100;
      }
      expect(rows.reduce((sum, row) => sum + (row.totalTokens ?? 0), 0)).toBe(
        used,
      );
    } finally {
      process.env = env;
      globalThis.fetch = fetch;
      await dispose();
    }
  });
}

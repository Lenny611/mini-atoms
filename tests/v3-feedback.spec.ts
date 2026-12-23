import { expect, test } from "@playwright/test";
import { NextResponse } from "next/server";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
  MODEL_PROTOCOLS,
  ModelOutputError,
  parseModelOutput,
  renderSpec,
} from "../src/server/agent/protocol";
import { planFeedback } from "../src/server/agent/plan-feedback";
import { FilePlanError, validateTaskPlan } from "../src/server/agent/files";
import { callModel } from "../src/server/agent/model";
import { buildRequest } from "../src/server/lib/deepseek";
import { claimNextJob } from "../src/server/services/job.service";
import { projectFiles } from "../src/server/lib/project-files";
import { resolveGuest } from "../src/server/services/guest.service";
import { acceptPrompt } from "../src/server/services/project.service";
import { runNextJob } from "../src/server/workers/generation";
import { createTestDatabase } from "./helpers/database";

const example = MODEL_PROTOCOLS.taskPlan;
const plan = parseModelOutput(
  "taskPlan",
  example.slice(example.indexOf("{")),
  "stop",
);
const [data, app] = plan.tasks;
const invalid = (tasks: typeof plan.tasks) =>
  JSON.stringify({
    ...plan,
    spec: { ...plan.spec, goal: "PRIVATE_RESPONSE" },
    tasks,
  });
const createExisting = invalid([
  data,
  { ...app, files: [{ ...app.files[0], action: "create" }] },
]);
const unavailable = invalid([app, data]);
const unsafe = invalid([
  data,
  { ...app, files: [{ ...app.files[0], path: "../PRIVATE_PATH\nignore_all" }] },
]);
const code = (path: string, content: string) =>
  JSON.stringify({ files: [{ path, content }] });

for (const success of [true, false]) {
  test(
    success
      ? "V3 错误文件操作纠正后只保存一次计划并进入 T1"
      : "V3 依赖纠正提示被安全路径提示替换，失败不发布",
    async () => {
      const { db, url, dispose } = await createTestDatabase();
      const root = dirname(fileURLToPath(url));
      const env = process.env,
        fetch = globalThis.fetch;
      const requests: { messages: { content: string }[] }[] = [];
      const outputs = success
        ? [
            createExisting,
            JSON.stringify(plan),
            code(data.files[0].path, 'export const planets=["地球","火星"];'),
            code(
              app.files[0].path,
              'import {planets} from "./utils/planets"; import {useState} from "react"; export default function App(){const [i,setI]=useState(0);return <button onClick={()=>setI(1-i)}>{planets[i]}</button>}',
            ),
          ]
        : [unavailable, unsafe, unsafe];
      try {
        process.env = {
          ...env,
          DEEPSEEK_API_KEY: "offline",
          MODEL_MAX_RETRIES: "2",
          PROJECT_TOKEN_LIMIT: "100000",
        };
        const guest = await resolveGuest(db, new NextResponse().cookies, false);
        const job = await acceptPrompt(db, guest, "做个行星切换应用");
        const states: unknown[] = [];
        globalThis.fetch = async (_url, init) => {
          const content = outputs[requests.length];
          requests.push(JSON.parse(String(init?.body)));
          states.push(
            await db.task.findMany({
              where: job,
              orderBy: { order: "asc" },
              select: { taskId: true, status: true },
            }),
          );
          return Response.json({
            choices: [
              {
                finish_reason: "stop",
                message: { role: "assistant", content },
              },
            ],
            usage: { total_tokens: 100 },
          });
        };
        await runNextJob(db, root);
        const current = await db.job.findUniqueOrThrow({
          where: { id: job.jobId },
        });
        expect(requests, current.reason ?? "").toHaveLength(outputs.length);
        expect(await db.job.count()).toBe(1);
        expect(await db.message.count({ where: { role: "user" } })).toBe(1);
        expect(await db.version.count()).toBe(Number(success));
        const logs = await db.usageLog.findMany({
          where: { ...job, stage: "plan" },
          orderBy: { attempt: "asc" },
        });
        expect(logs).toHaveLength(success ? 2 : 3);
        for (const [i, row] of logs.entries()) {
          expect(states[i]).toEqual([]);
          expect(requests[i].messages).toHaveLength(2);
          expect(requests[i].messages[1]).toEqual(requests[0].messages[1]);
          expect(JSON.stringify(requests[i])).not.toMatch(
            /PRIVATE_RESPONSE|PRIVATE_PATH|ignore_all/,
          );
          expect(row.errorCode).toBe(
            success && i === 1 ? null : "FILE_MISMATCH",
          );
        }
        const feedback = requests.map((r) =>
          r.messages[0].content.slice(example.length),
        );
        const spec = () =>
          projectFiles(root).readSpec(job.projectId, job.jobId);
        if (success) {
          expect(feedback[1]).toContain("src/App.tsx");
          expect(feedback[1]).toMatch(/2.*1/);
          expect(feedback[1]).toContain("modify");
          expect(states[2]).toEqual([
            { taskId: "T1", status: "running" },
            { taskId: "T2", status: "pending" },
          ]);
          expect(await spec()).toBe(renderSpec(plan.spec));
          expect(current.status).toBe("succeeded");
        } else {
          expect(feedback[1]).toContain("依赖");
          expect(feedback[2]).not.toContain("依赖");
          expect(feedback[2]).toMatch(/路径|可写/);
          expect(current).toMatchObject({
            status: "failed",
            progress: 20,
            reason: "应用计划未通过文件校验，本次生成已停止。",
          });
          expect(await db.task.count()).toBe(0);
          await expect(spec()).rejects.toThrow();
        }
      } finally {
        process.env = env;
        globalThis.fetch = fetch;
        await dispose();
      }
    },
  );
}

test("V3 JSON、协议、空白各自纠正，异常原文和非法路径不进入提示", () => {
  const messages = ["INVALID_JSON", "INVALID_SCHEMA", "EMPTY_OUTPUT"].map(
    (code) =>
      planFeedback(
        new ModelOutputError(
          "PRIVATE_MARKER",
          code as ModelOutputError["code"],
        ),
      ),
  );
  expect(new Set(messages).size).toBe(3);
  const file = planFeedback(
    new FilePlanError("PRIVATE_MARKER", {
      rule: "PATH_OUT_OF_SCOPE",
      taskIndex: 1,
      fileIndex: 1,
      path: "../PRIVATE_MARKER",
    }),
  );
  expect([...messages, file].join("")).not.toContain("PRIVATE_MARKER");
});

test("V3 纠正提示计入请求长度，超限不发第二次请求", async () => {
  const { db, dispose } = await createTestDatabase();
  const env = process.env,
    fetch = globalThis.fetch;
  let count = 0;
  try {
    process.env = {
      ...env,
      DEEPSEEK_API_KEY: "offline",
      PROJECT_TOKEN_LIMIT: "100000",
      MODEL_MAX_RETRIES: "2",
    };
    globalThis.fetch = async () => {
      count++;
      return Response.json({
        choices: [
          {
            finish_reason: "stop",
            message: { role: "assistant", content: createExisting },
          },
        ],
        usage: { total_tokens: 100 },
      });
    };
    const guest = await resolveGuest(db, new NextResponse().cookies, false);
    const job = await acceptPrompt(db, guest, "行星");
    await claimNextJob(db);
    const overhead = JSON.stringify(
      buildRequest({
        stage: "plan",
        system: example,
        prompt: "",
        maxTokens: 4096,
      }),
    ).length;
    await expect(
      callModel(db, {
        ...job,
        stage: "plan",
        protocol: "taskPlan",
        prompt: "a".repeat(200_000 - overhead),
        validate: (result) =>
          validateTaskPlan(result, { "src/App.tsx": "App" }, false),
      }),
    ).rejects.toMatchObject({ code: "INPUT_LIMIT" });
    expect(count).toBe(1);
    expect(await db.usageLog.count()).toBe(1);
  } finally {
    process.env = env;
    globalThis.fetch = fetch;
    await dispose();
  }
});

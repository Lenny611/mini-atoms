import { test, expect } from "@playwright/test";
import { NextResponse } from "next/server";
import { writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { prepareCandidate, readSources } from "../src/server/agent/files";
import { generateTasks } from "../src/server/agent/generate";
import { persistPlan } from "../src/server/agent/planning";
import type { ModelOutput } from "../src/server/agent/protocol";
import { runPlannedTask } from "../src/server/agent/tool-loop";
import { verifyAndPublish } from "../src/server/agent/verify";
import { projectFiles } from "../src/server/lib/project-files";
import { resolveGuest } from "../src/server/services/guest.service";
import {
  claimNextJob,
  stopJob,
  updateProgress,
} from "../src/server/services/job.service";
import { acceptPrompt } from "../src/server/services/project.service";
import { listTasks } from "../src/server/services/task.service";
import { createTestDatabase } from "./helpers/database";

const css = "src/styles.css";
const app = "src/App.tsx";
const plan: ModelOutput<"taskPlan"> = {
  delivery: { scope: "计数器", simplified: [], deferred: [], limitations: [] },
  spec: { goal: "计数器", interfaces: "默认导出 App", design: "按钮计数" },
  tasks: [
    {
      id: "style",
      goal: "配色",
      acceptance: ["按钮蓝色"],
      dependencies: [],
      files: [{ path: css, action: "modify", description: "按钮颜色" }],
    },
    {
      id: "view",
      goal: "计数",
      acceptance: ["点击加一"],
      dependencies: [css],
      files: [{ path: app, action: "modify", description: "计数按钮" }],
    },
  ],
};
const style = { files: [{ path: css, content: "button { color: blue; }" }] };
const counter = {
  files: [
    {
      path: app,
      content:
        'import {useState} from "react";export default function App(){const [n,setN]=useState(0);return <button onClick={()=>setN(n+1)}>{n}</button>}',
    },
  ],
};

test("G4 逐项交付后统一验证，仅发布一次，后续修改失败保留旧版和前项", async () => {
  const { db, url, dispose } = await createTestDatabase();
  try {
    const dataRoot = dirname(fileURLToPath(url));
    const guest = await resolveGuest(db, new NextResponse().cookies, false);
    async function start(
      prompt: string,
      previous?: { projectId: string; sourcePath: string },
    ) {
      const job = await acceptPrompt(db, guest, prompt, previous?.projectId);
      await claimNextJob(db);
      const candidate = await projectFiles(dataRoot).candidateDirectory(
        job.projectId,
        job.jobId,
      );
      await prepareCandidate(
        previous?.sourcePath ?? resolve("templates/react"),
        candidate,
      );
      const input = { ...job, candidate, dataRoot, prompt };
      await updateProgress(db, job.jobId, "分析需求", 20);
      await persistPlan(db, input, plan, await readSources(candidate));
      return input;
    }
    const initial = await start("蓝色计数器");
    const seen: string[] = [];
    expect(
      await generateTasks(db, initial, async ({ taskId }, write) => {
        seen.push(taskId);
        const first = taskId === "style";
        expect(
          await db.job.findUnique({ where: { id: initial.jobId } }),
        ).toMatchObject({
          progress: first ? 40 : 55,
          stage: first ? "正在生成 1/2" : "正在生成 2/2",
        });
        expect(await db.version.count()).toBe(0);
        if (!first) {
          const sources = await readSources(initial.candidate);
          expect(sources[css]).toBe(style.files[0].content);
          for (const files of [
            [],
            [...counter.files, ...style.files],
            [...counter.files, ...counter.files],
            [{ path: app, content: " " }],
          ])
            await expect(write({ files })).rejects.toThrow();
          expect(await readSources(initial.candidate)).toEqual(sources);
          expect(
            (await db.job.findUniqueOrThrow({ where: { id: initial.jobId } }))
              .progress,
          ).toBe(55);
        }
        await write(first ? style : counter);
      }),
    ).toBe(true);
    expect(seen).toEqual(["style", "view"]);
    expect(
      (await db.job.findUniqueOrThrow({ where: { id: initial.jobId } }))
        .progress,
    ).toBe(70);
    expect(await db.version.count()).toBe(0);
    const version = await verifyAndPublish(
      db,
      { ...initial, baseVersionId: null, framework: "react" },
      dataRoot,
    );
    expect(await db.version.count()).toBe(1);
    const before = await readSources(version.sourcePath);
    const edit = await start("改成绿色按钮，点击加二", version);
    const green = "button {color:green}";
    await expect(
      generateTasks(db, edit, async ({ taskId }, write) => {
        if (taskId === "style")
          return write({ files: [{ path: css, content: green }] });
        await write({ files: [{ path: css, content: "body{}" }] });
      }),
    ).rejects.toMatchObject({ code: "FILE_MISMATCH" });
    await stopJob(db, edit.jobId, "文件校验未通过");
    expect((await listTasks(db, edit)).map((t) => t.status)).toEqual([
      "completed",
      "failed",
    ]);
    expect(await readSources(edit.candidate)).toEqual({
      ...before,
      [css]: green,
    });
    expect(await readSources(version.sourcePath)).toEqual(before);
    expect(
      await db.project.findUnique({ where: { id: initial.projectId } }),
    ).toMatchObject({ publishedVersionId: version.id });
    expect(await db.version.count()).toBe(1);
    expect(await db.message.count({ where: { role: "assistant" } })).toBe(1);

    const drift = await start("修改按钮配色", version);
    await expect(
      generateTasks(db, drift, async ({ taskId }, write) => {
        await write(taskId === "style" ? style : counter);
        if (taskId === "view")
          await writeFile(join(drift.candidate, css), "button {color:red}");
      }),
    ).rejects.toThrow("生成结果与总计划不一致");
    expect(
      (await db.job.findUniqueOrThrow({ where: { id: drift.jobId } })).progress,
    ).toBeLessThan(70);
    expect(await db.version.count()).toBe(1);
  } finally {
    await dispose();
  }
});

test("G4 无计划不可进入验证，第二项额度耗尽不请求模型或发布", async () => {
  const { db, url, dispose } = await createTestDatabase();
  const original = process.env.PROJECT_TOKEN_LIMIT;
  try {
    const dataRoot = dirname(fileURLToPath(url));
    const guest = await resolveGuest(db, new NextResponse().cookies, false);
    const job = await acceptPrompt(db, guest, "计数器");
    await claimNextJob(db);
    const candidate = await projectFiles(dataRoot).candidateDirectory(
      job.projectId,
      job.jobId,
    );
    await prepareCandidate(resolve("templates/react"), candidate);
    const input = { ...job, candidate, dataRoot };
    await expect(generateTasks(db, input)).rejects.toThrow();
    await persistPlan(db, input, plan, await readSources(candidate));
    await expect(
      generateTasks(db, input, async (scope, write) => {
        if (scope.taskId === "style") return write(style);
        process.env.PROJECT_TOKEN_LIMIT = "0";
        await runPlannedTask(db, scope, write);
      }),
    ).rejects.toMatchObject({ code: "BUDGET_EXCEEDED" });
    expect((await listTasks(db, job)).map((t) => t.status)).toEqual([
      "completed",
      "failed",
    ]);
    expect(await db.usageLog.count()).toBe(0);
    expect(await db.version.count()).toBe(0);
  } finally {
    if (original === undefined) delete process.env.PROJECT_TOKEN_LIMIT;
    else process.env.PROJECT_TOKEN_LIMIT = original;
    await dispose();
  }
});

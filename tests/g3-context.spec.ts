import { expect, test } from "@playwright/test";
import { NextResponse } from "next/server";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { writeFile } from "node:fs/promises";
import { prepareCandidate, writeChanges } from "../src/server/agent/files";
import { persistPlan, taskDocuments } from "../src/server/agent/planning";
import { renderSpec, type ModelOutput } from "../src/server/agent/protocol";
import { createReadTools } from "../src/server/agent/read-tools";
import { runPlannedTask } from "../src/server/agent/tool-loop";
import { taskContext } from "../src/server/agent/task-context";
import { projectFiles } from "../src/server/lib/project-files";
import { resolveGuest } from "../src/server/services/guest.service";
import { claimNextJob, stopJob } from "../src/server/services/job.service";
import { acceptPrompt } from "../src/server/services/project.service";
import { claimNextTask, finishTask } from "../src/server/services/task.service";
import { createTestDatabase } from "./helpers/database";

test("G3 从运行项独立组装上下文，隔离会话并按需读取前序成果", async () => {
  const { db, url, dispose } = await createTestDatabase();
  try {
    const dataRoot = dirname(fileURLToPath(url));
    const guest = await resolveGuest(db, new NextResponse().cookies, false);
    const request = "实现行星切换";
    const job = await acceptPrompt(db, guest, request);
    const scope = { ...job, dataRoot };
    const candidate = await projectFiles(dataRoot).candidateDirectory(
      job.projectId,
      job.jobId,
    );
    await prepareCandidate(resolve("templates/react"), candidate);
    await claimNextJob(db);
    await db.message.createMany({
      data: [
        {
          projectId: job.projectId,
          role: "user",
          content: "旧版需求",
          createdAt: new Date(0),
        },
        {
          projectId: job.projectId,
          role: "assistant",
          content: "上次回复",
          createdAt: new Date(0),
        },
        {
          projectId: job.projectId,
          role: "user",
          content: "下一轮需求",
          createdAt: new Date(Date.now() + 60000),
        },
      ],
    });
    const path = "src/utils/planet.ts";
    const plan: ModelOutput<"taskPlan"> = {
      delivery: {
        scope: "行星切换",
        simplified: [],
        deferred: ["轨道动画"],
        limitations: [],
      },
      spec: {
        goal: "行星展示",
        interfaces: "按序号读取名称",
        design: "按钮切换",
      },
      tasks: [
        {
          id: "T1",
          goal: "编写数据模块",
          acceptance: ["定义读取函数"],
          dependencies: [],
          files: [{ path, action: "create", description: "名称数据" }],
        },
        {
          id: "T2",
          goal: "应用交互",
          acceptance: ["点击切换名称"],
          dependencies: [path],
          files: [
            { path: "src/App.tsx", action: "modify", description: "实现切换" },
          ],
        },
      ],
    };
    await persistPlan(db, scope, plan, { "src/App.tsx": "default App" });
    const t1 = { ...scope, taskId: "T1" },
      t2 = { ...scope, taskId: "T2" };
    await claimNextTask(db, job);
    const first = await taskContext(db, t1);
    expect(first.prompt).not.toContain("轨道动画");
    expect(first.prompt).not.toContain("应用交互");
    await expect(taskContext(db, t2)).rejects.toThrow();
    await expect(
      taskContext(db, { ...t1, projectId: "other" }),
    ).rejects.toThrow();
    await writeChanges(
      candidate,
      { summary: "名称数据", files: plan.tasks[0].files },
      {
        files: [
          {
            path,
            content:
              'export function planetAt(i:number):string{return ["地球","火星"][i]}',
          },
        ],
      },
    );
    await finishTask(db, job, "T1", "completed");
    await claimNextTask(db, job);
    await expect(taskContext(db, t1)).rejects.toThrow();
    const second = await taskContext(db, t2);
    expect(second.stage).toBe("generate");
    expect(second.task).toEqual(plan.tasks[1]);
    expect(JSON.parse(second.prompt.split("\n").at(-1)!)).toEqual({
      prompt: request,
      spec: renderSpec(plan.spec),
      task: plan.tasks[1],
      sourceIndex: {
        [path]: expect.stringContaining("planetAt"),
        "src/App.tsx": expect.any(String),
      },
    });
    for (const text of [
      "地球",
      "火星",
      "编写数据模块",
      "旧版需求",
      "上次回复",
      "下一轮需求",
    ])
      expect(second.prompt).not.toContain(text);
    await writeFile(
      join(candidate, "src/utils/irrelevant.ts"),
      'export const data="' + "无关正文".repeat(100000) + '"',
    );
    expect(await taskContext(db, t2)).toEqual(second);
    const tools = createReadTools(candidate, await taskDocuments(db, t2));
    expect(await tools("read_file", { path })).toMatchObject({
      content: expect.stringContaining("火星"),
    });
    // The live entry point rejects an oversized persisted task before a model call.
    await db.task.updateMany({
      where: { jobId: job.jobId, taskId: "T2" },
      data: { acceptance: ["a".repeat(32000)] },
    });
    await expect(runPlannedTask(db, t2)).rejects.toMatchObject({
      code: "INPUT_LIMIT",
    });
    expect(await db.usageLog.count()).toBe(0);
    await writeFile(
      join(
        dataRoot,
        "projects",
        job.projectId,
        "metadata",
        job.jobId,
        "SPEC.md",
      ),
      "a".repeat(3001),
    );
    await expect(taskContext(db, t2)).rejects.toThrow("应用说明");
    await stopJob(db, job.jobId, "停止");
    await expect(taskContext(db, t2)).rejects.toThrow();
  } finally {
    await dispose();
  }
});

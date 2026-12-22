import { expect, test } from "@playwright/test";
import { NextResponse } from "next/server";
import { createDatabase } from "../src/server/lib/prisma";
import { resolveGuest } from "../src/server/services/guest.service";
import { claimNextJob, stopJob } from "../src/server/services/job.service";
import { acceptPrompt } from "../src/server/services/project.service";
import {
  claimNextTask,
  finishTask,
  listTasks,
  saveTasks,
} from "../src/server/services/task.service";
import { createTestDatabase } from "./helpers/database";

const tasks = [
  {
    id: "data",
    goal: "定义行星数据",
    acceptance: ["包含八颗行星"],
    dependencies: [],
    files: [
      {
        path: "src/utils/planets.ts",
        action: "create" as const,
        description: "行星数据",
      },
    ],
  },
  {
    id: "app",
    goal: "切换行星",
    acceptance: ["下一站切换展示内容"],
    dependencies: ["src/utils/planets.ts"],
    files: [
      {
        path: "src/App.tsx",
        action: "modify" as const,
        description: "行星漫游界面",
      },
    ],
  },
];

test("G2 整批写入并隔离计划，拒绝追加、越权、非活动 Job 和重复编号", async () => {
  const { db, dispose } = await createTestDatabase();
  try {
    const guest = await resolveGuest(db, new NextResponse().cookies, false);
    const scope = await acceptPrompt(db, guest, "太阳系漫游");
    await expect(saveTasks(db, scope, tasks)).rejects.toThrow();
    await claimNextJob(db);
    const other = await acceptPrompt(db, guest, "第二个项目");
    await claimNextJob(db);
    const mixed = { ...scope, projectId: other.projectId };
    await expect(saveTasks(db, mixed, tasks)).rejects.toThrow();
    await expect(saveTasks(db, scope, [])).rejects.toThrow();
    await expect(saveTasks(db, scope, [...tasks, tasks[0]])).rejects.toThrow();
    expect(await listTasks(db, scope)).toEqual([]);
    await saveTasks(db, scope, tasks);
    await saveTasks(db, other, tasks);
    await expect(
      saveTasks(db, scope, [{ ...tasks[0], id: "extra" }]),
    ).rejects.toThrow();
    expect(await listTasks(db, mixed)).toEqual([]);
    expect(await claimNextTask(db, mixed)).toBeNull();
    await claimNextTask(db, scope);
    expect(await finishTask(db, mixed, "data", "completed")).toBe(false);
    expect(await finishTask(db, scope, "data", "failed")).toBe(true);
    expect(await claimNextTask(db, scope)).toBeNull();
    expect((await listTasks(db, scope)).map((t) => t.status)).toEqual([
      "failed",
      "pending",
    ]);
    expect((await listTasks(db, other)).map((t) => t.status)).toEqual([
      "pending",
      "pending",
    ]);
  } finally {
    await dispose();
  }
});

test("G2 两个连接竞争只领取一次，按计划顺序交付并拒绝迟到状态", async () => {
  const { db, url, dispose } = await createTestDatabase();
  const second = createDatabase(url);
  try {
    const guest = await resolveGuest(db, new NextResponse().cookies, false);
    const scope = await acceptPrompt(db, guest, "太阳系漫游");
    await claimNextJob(db);
    await saveTasks(db, scope, tasks);
    const claims = await Promise.all([
      claimNextTask(db, scope),
      claimNextTask(second, scope),
    ]);
    expect(claims.filter(Boolean)).toEqual([
      { ...tasks[0], status: "running" },
    ]);
    expect(await finishTask(db, scope, "app", "completed")).toBe(false);
    expect(await finishTask(db, scope, "data", "completed")).toBe(true);
    expect(await finishTask(second, scope, "data", "failed")).toBe(false);
    expect(
      await db.task.findFirst({ where: { ...scope, taskId: "data" } }),
    ).toMatchObject({
      startedAt: expect.any(Date),
      completedAt: expect.any(Date),
    });
    expect(await claimNextTask(second, scope)).toEqual({
      ...tasks[1],
      status: "running",
    });
    await stopJob(db, scope.jobId, "预算不足");
    expect(await finishTask(second, scope, "app", "completed")).toBe(false);
    expect(await claimNextTask(db, scope)).toBeNull();
    expect(await listTasks(second, scope)).toEqual([
      { ...tasks[0], status: "completed" },
      { ...tasks[1], status: "failed" },
    ]);
  } finally {
    await second.$disconnect();
    await dispose();
  }
});

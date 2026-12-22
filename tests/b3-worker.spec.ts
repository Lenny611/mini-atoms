import { mkdir, readdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test, expect } from "@playwright/test";
import { NextResponse } from "next/server";
import { resolveGuest } from "../src/server/services/guest.service";
import {
  acceptPrompt,
  getProjectDetails,
} from "../src/server/services/project.service";
import { runNextJob } from "../src/server/workers/generation";
import { createTestDatabase } from "./helpers/database";

test("B3.2 受理后断开，后台准备独立空目录并停在真实进度", async () => {
  const { db, url, dispose } = await createTestDatabase();
  try {
    const root = dirname(fileURLToPath(url));
    const guest = await resolveGuest(db, new NextResponse().cookies, true);
    const { projectId, jobId } = await acceptPrompt(db, guest, "记录支出");
    await db.$disconnect();
    expect(await runNextJob(db, root, "prepare-only")).toBe(true);
    expect(
      await readdir(join(root, "projects", projectId, "candidates", jobId)),
    ).toEqual([]);
    expect(await runNextJob(db, root, "prepare-only")).toBe(false);
    expect(await getProjectDetails(db, guest, projectId)).toMatchObject({
      activeJob: { id: jobId, stage: "等待接入生成服务", progress: 10 },
      lastJob: null,
      publishedVersionId: null,
      messages: [{ role: "user", content: "记录支出" }],
    });
  } finally {
    await dispose();
  }
});

test("B3.3 目录受阻仅公开停止原因，后续任务仍可领取", async () => {
  const { db, url, dispose } = await createTestDatabase();
  try {
    const root = dirname(fileURLToPath(url));
    const guest = await resolveGuest(db, new NextResponse().cookies, true);
    const { projectId, jobId } = await acceptPrompt(db, guest, "统计合计");
    const blocked = join(root, "blocked");
    await writeFile(blocked, "", { flag: "wx" });
    expect(await runNextJob(db, blocked, "prepare-only")).toBe(true);
    expect(await getProjectDetails(db, guest, projectId)).toMatchObject({
      activeJob: null,
      lastJob: {
        id: jobId,
        status: "failed",
        reason: "无法准备应用目录，请检查本地存储后重试。",
      },
      publishedVersionId: null,
    });
    await acceptPrompt(db, guest, "重试", projectId);
    expect(await runNextJob(db, root, "prepare-only")).toBe(true);
    expect(
      (await getProjectDetails(db, guest, projectId))?.activeJob?.progress,
    ).toBe(10);
  } finally {
    await dispose();
  }
});

test("B3.3 存储暂不可用时保留进度，恢复后同一任务自动继续", async () => {
  const { db, url, dispose } = await createTestDatabase();
  try {
    const guest = await resolveGuest(db, new NextResponse().cookies, true);
    const { projectId, jobId } = await acceptPrompt(db, guest, "记录支出");
    const parent = join(dirname(fileURLToPath(url)), "storage");
    const task = runNextJob(db, join(parent, "data"), "prepare-only");
    const snapshot = () => getProjectDetails(db, guest, projectId);
    try {
      await expect.poll(snapshot, { intervals: [25, 50, 100] }).toMatchObject({
        activeJob: { id: jobId, stage: "正在重试准备应用目录", progress: 5 },
        lastJob: null,
      });
      await mkdir(parent);
    } finally {
      await task;
    }
    expect(await snapshot()).toMatchObject({
      activeJob: { id: jobId, progress: 10 },
      lastJob: null,
    });
    expect(await db.job.count()).toBe(1);
  } finally {
    await dispose();
  }
});

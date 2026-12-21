import { expect, test } from "@playwright/test";
import { NextResponse } from "next/server";
import { createDatabase } from "../src/server/lib/prisma";
import { resolveGuest } from "../src/server/services/guest.service";
import {
  claimNextJob,
  stopJob,
  updateProgress,
} from "../src/server/services/job.service";
import {
  acceptPrompt,
  createProject,
  getProjectDetails,
} from "../src/server/services/project.service";
import { projectDetails } from "../src/shared/schemas/projects";
import { createTestDatabase } from "./helpers/database";

test("B3.1 两次并发追加后两个独立连接只能领取同一任务一次", async () => {
  const { db, url, dispose } = await createTestDatabase();
  const second = createDatabase(url);
  try {
    const guest = await resolveGuest(db, new NextResponse().cookies, true);
    const project = await createProject(db, guest, "记账");
    const requests = await Promise.allSettled([
      acceptPrompt(db, guest, "收入", project.id),
      acceptPrompt(second, guest, "支出", project.id),
    ]);
    expect(requests.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(requests).toContainEqual(
      expect.objectContaining({
        reason: expect.objectContaining({ code: "JOB_ACTIVE" }),
      }),
    );
    const claims = await Promise.all([claimNextJob(db), claimNextJob(second)]);
    expect(claims.filter(Boolean)).toHaveLength(1);
    expect(await claimNextJob(second)).toBeNull();
    expect(await db.job.count()).toBe(1);
    expect(await db.message.count()).toBe(1);
  } finally {
    await second.$disconnect();
    await dispose();
  }
});

test("B3.3 活动进度不倒退，恢复不暴露失败，停止后不可再写", async () => {
  const { db, dispose } = await createTestDatabase();
  try {
    const guest = await resolveGuest(db, new NextResponse().cookies, true);
    const { projectId, jobId } = await acceptPrompt(db, guest, "记账");
    const snapshot = async () =>
      projectDetails.parse(await getProjectDetails(db, guest, projectId));
    expect(await updateProgress(db, jobId, "准备项目上下文", 5)).toBe(false);
    expect(await stopJob(db, jobId, "项目不可用")).toBe(false);
    expect(await claimNextJob(db)).toMatchObject({
      id: jobId,
      status: "running",
      progress: 5,
    });
    expect(await updateProgress(db, jobId, "正在重试", 5)).toBe(true);
    expect(await updateProgress(db, jobId, "等待执行", 0)).toBe(false);
    for (const n of [-1, 1.5, 100])
      await expect(updateProgress(db, jobId, "重试", n)).rejects.toThrow(
        RangeError,
      );
    expect(await snapshot()).toMatchObject({
      activeJob: { id: jobId, stage: "正在重试", progress: 5 },
      lastJob: null,
    });
    const reason = "无法读取项目上下文。";
    expect(await stopJob(db, jobId, reason)).toBe(true);
    expect(await stopJob(db, jobId, "其他原因")).toBe(false);
    expect(await updateProgress(db, jobId, "读取项目", 10)).toBe(false);
    expect(await snapshot()).toMatchObject({
      activeJob: null,
      lastJob: { status: "failed", id: jobId, reason },
      publishedVersionId: null,
    });
    const retry = await acceptPrompt(db, guest, "记录支出", projectId);
    expect((await snapshot()).activeJob?.id).toBe(retry.jobId);
  } finally {
    await dispose();
  }
});

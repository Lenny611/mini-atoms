import { test, expect } from "@playwright/test";
import { NextResponse } from "next/server";
import { resolveGuest } from "../src/server/services/guest.service";
import {
  acceptPrompt,
  createProject,
  getProjectDetails,
  listProjects,
} from "../src/server/services/project.service";
import { projectDetails } from "../src/shared/schemas/projects";
import { createTestDatabase } from "./helpers/database";

test("B2.1–B2.3 受理后仅游客本人能看到项目、完整首条消息和排队任务", async () => {
  const { db, dispose } = await createTestDatabase();
  try {
    const guest = await resolveGuest(db, new NextResponse().cookies, true);
    const other = await resolveGuest(db, new NextResponse().cookies, true);
    const { projectId, jobId } = await acceptPrompt(
      db,
      guest,
      " 记账\n记录金额 ",
    );
    expect(await listProjects(db, guest)).toEqual([
      { id: projectId, name: "记账" },
    ]);
    expect(await listProjects(db, other)).toEqual([]);
    expect(await getProjectDetails(db, other, projectId)).toBeNull();
    const details = projectDetails.parse(
      await getProjectDetails(db, guest, projectId),
    );
    expect(details).toMatchObject({
      activeJob: { id: jobId, progress: 0, stage: "等待执行" },
      lastJob: null,
      publishedVersionId: null,
      messages: [{ role: "user", content: "记账\n记录金额" }],
    });
  } finally {
    await dispose();
  }
});

test("B2.4 空闲项目并发追加只受理一次，拒绝其他游客写入", async () => {
  const { db, dispose } = await createTestDatabase();
  try {
    const guest = await resolveGuest(db, new NextResponse().cookies, true);
    const other = await resolveGuest(db, new NextResponse().cookies, true);
    const { id } = await createProject(db, guest, "记账");
    await expect(acceptPrompt(db, other, "查看合计", id)).rejects.toMatchObject(
      { code: "PROJECT_NOT_FOUND" },
    );
    const submissions = await Promise.allSettled(
      ["分类", "增加日期"].map((prompt) => acceptPrompt(db, guest, prompt, id)),
    );
    expect(submissions.filter((s) => s.status === "fulfilled")).toHaveLength(1);
    expect(submissions).toContainEqual(
      expect.objectContaining({
        status: "rejected",
        reason: expect.objectContaining({ code: "JOB_ACTIVE" }),
      }),
    );
    const snapshot = await getProjectDetails(db, guest, id);
    expect(snapshot?.messages).toHaveLength(1);
    expect(await db.job.count()).toBe(1);
  } finally {
    await dispose();
  }
});

test("B2.2 任务无法写入时回滚新项目和首条消息", async () => {
  const { db, dispose } = await createTestDatabase();
  try {
    const guest = await resolveGuest(db, new NextResponse().cookies, true);
    await db.$executeRaw`CREATE TRIGGER reject_job BEFORE INSERT ON jobs BEGIN SELECT RAISE(ABORT, 'reject job'); END`;
    await expect(acceptPrompt(db, guest, "待办")).rejects.toThrow();
    expect(await listProjects(db, guest)).toEqual([]);
    expect(await db.message.count()).toBe(0);
    expect(await db.job.count()).toBe(0);
  } finally {
    await dispose();
  }
});

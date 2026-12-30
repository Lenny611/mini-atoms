import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, test } from "@playwright/test";
import { NextResponse } from "next/server";
import { createDatabase } from "../src/server/lib/prisma";
import { resolveGuest } from "../src/server/services/guest.service";
import {
  acceptPrompt,
  acceptRestore,
  createProject,
  getProjectDetails,
} from "../src/server/services/project.service";
import { projectDetails } from "../src/shared/schemas/projects";
import { createTestDatabase } from "./helpers/database";

test("F2.3 旧任务迁移保留发布指针、基线及外键，禁止跨项目恢复", ({}, info) => {
  const db = new DatabaseSync(info.outputPath("old.db"));
  const migration = "20261229000100_restore_source";
  const apply = (name: string) =>
    db.exec(
      readFileSync(join("prisma/migrations", name, "migration.sql"), "utf8"),
    );
  try {
    for (const name of readdirSync("prisma/migrations").sort())
      if (/^\d/.test(name) && name < migration) apply(name);
    db.exec(`
      INSERT INTO guests(id,token_hash,expires_at) VALUES ('g','hash',CURRENT_TIMESTAMP);
      INSERT INTO projects(id,guest_id,name,updated_at) VALUES
        ('p','g','旧项目',CURRENT_TIMESTAMP), ('q','g','另一项目',CURRENT_TIMESTAMP);
      INSERT INTO jobs(id,project_id,status,stage,updated_at) VALUES
        ('j','p','succeeded','已发布',CURRENT_TIMESTAMP), ('k','q','queued','等待执行',CURRENT_TIMESTAMP);
      INSERT INTO versions(id,project_id,number,job_id,source_path,dist_path)
        VALUES ('v','p',1,'j','src','dist');
      UPDATE projects SET published_version_id='v' WHERE id='p';
      INSERT INTO jobs(id,project_id,status,stage,base_version_id,updated_at)
        VALUES ('m','p','queued','等待执行','v',CURRENT_TIMESTAMP);
      INSERT INTO tasks(id,project_id,job_id,task_id,task_order,goal,acceptance,dependencies,files,status)
        VALUES ('t','p','j','T1',1,'清单','[]','[]','[]','completed');
      INSERT INTO usage_logs(id,project_id,job_id,stage,model,total_tokens)
        VALUES ('u','p','j','生成','mock',10);
    `);
    const rows = (table: string) =>
      db.prepare("SELECT * FROM " + table + " ORDER BY id").all();
    const tables = ["projects", "versions", "tasks", "usage_logs"];
    const before = tables.map(rows);
    const jobs = rows("jobs");
    apply(migration);
    expect(tables.map(rows)).toEqual(before);
    expect(rows("jobs")).toEqual(
      jobs.map((job) => ({ ...job, restore_from_version_id: null })),
    );
    expect(() =>
      db.exec("UPDATE jobs SET restore_from_version_id='v' WHERE id='k'"),
    ).toThrow(/FOREIGN KEY/);
    expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
  } finally {
    db.close();
  }
});

test("F2.3 核对游客、成功来源、基线和活动任务，两个连接并发只入队一次", async () => {
  const { db, url, dispose } = await createTestDatabase();
  const rival = createDatabase(url);
  try {
    const guest = await resolveGuest(db, new NextResponse().cookies, true);
    const other = await resolveGuest(db, new NextResponse().cookies, true);
    const { id: projectId } = await createProject(db, guest, "清单", "vue3");
    const another = await createProject(db, guest, "账本");
    async function version(number: number, status = "succeeded") {
      const job = await db.job.create({
        data: { projectId, status, stage: "结束" },
      });
      return db.version.create({
        data: {
          projectId,
          jobId: job.id,
          number,
          sourcePath: "src",
          distPath: "dist",
        },
      });
    }
    const source = await version(1);
    const current = await version(2);
    const failed = await version(3, "failed");
    await db.project.update({
      where: { id: projectId },
      data: { publishedVersionId: current.id },
    });
    const restore = (client = db) =>
      acceptRestore(client, guest, projectId, source.id, current.id);
    for (const [owner, project, id] of [
      [other, projectId, source.id],
      [guest, another.id, source.id],
      [guest, projectId, failed.id],
    ]) {
      await expect(
        acceptRestore(db, owner, project, id, current.id),
      ).rejects.toMatchObject({ code: "PROJECT_NOT_FOUND" });
    }
    await expect(
      acceptRestore(db, guest, projectId, current.id, current.id),
    ).rejects.toMatchObject({ code: "VERSION_CONFLICT" });
    await expect(
      acceptRestore(db, guest, projectId, source.id, source.id),
    ).rejects.toMatchObject({ code: "VERSION_CONFLICT" });

    const results = await Promise.allSettled([restore(), restore(rival)]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(results).toContainEqual(
      expect.objectContaining({
        reason: expect.objectContaining({ code: "JOB_ACTIVE" }),
      }),
    );
    await expect(
      acceptPrompt(db, guest, "追加", projectId),
    ).rejects.toMatchObject({ code: "JOB_ACTIVE" });
    const details = async () =>
      projectDetails.parse(await getProjectDetails(db, guest, projectId));
    const queued = await details();
    expect(queued.activeJob).toMatchObject({
      restoreFromNumber: 1,
      progress: 0,
    });
    expect(queued.messages).toEqual([]);
    expect(queued.publishedVersionId).toBe(current.id);
    expect(await db.job.count()).toBe(4);
    const jobId = queued.activeJob!.id;
    const job = await db.job.update({
      where: { id: jobId },
      data: { status: "running" },
    });
    expect(job).toMatchObject({
      baseVersionId: current.id,
      restoreFromVersionId: source.id,
    });
    await expect(restore()).rejects.toMatchObject({ code: "JOB_ACTIVE" });
    await db.job.update({
      where: { id: jobId },
      data: { status: "succeeded" },
    });
    await db.version.create({
      data: {
        projectId,
        jobId,
        number: 4,
        sourcePath: "src",
        distPath: "dist",
      },
    });
    expect((await details()).versions[0]).toMatchObject({
      number: 4,
      restoredFromNumber: 1,
    });
    const race = await Promise.allSettled([
      restore(),
      acceptPrompt(rival, guest, "筛选", projectId),
    ]);
    expect(race.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(race).toContainEqual(
      expect.objectContaining({
        reason: expect.objectContaining({ code: "JOB_ACTIVE" }),
      }),
    );
    expect(await db.usageLog.count()).toBe(0);
  } finally {
    await rival.$disconnect();
    await dispose();
  }
});

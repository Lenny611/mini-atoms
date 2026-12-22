import { test, expect } from "@playwright/test";
import { NextResponse } from "next/server";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { readSources } from "../src/server/agent/files";
import { resolveGuest } from "../src/server/services/guest.service";
import {
  acceptPrompt,
  getProjectDetails,
} from "../src/server/services/project.service";
import { runNextJob } from "../src/server/workers/generation";
import { createTestDatabase } from "./helpers/database";

test("B5 未配置密钥时，真实 Worker 只准备模板，停止后不泄露源码或配置", async () => {
  const env = process.env;
  process.env = { ...env, DEEPSEEK_API_KEY: "" };
  const { db, url, dispose } = await createTestDatabase();
  try {
    const guest = await resolveGuest(db, new NextResponse().cookies, true);
    const { projectId, jobId } = await acceptPrompt(
      db,
      guest,
      "做一个记账应用，可以记支出、查看合计",
    );
    const root = dirname(fileURLToPath(url));
    await runNextJob(db, root);
    const candidate = join(root, "projects", projectId, "candidates", jobId);
    expect(await readSources(candidate)).toEqual(
      await readSources("templates/react"),
    );
    expect(await db.job.findUnique({ where: { id: jobId } })).toMatchObject({
      status: "failed",
      progress: 20,
    });
    const details = await getProjectDetails(db, guest, projectId);
    expect(details).toMatchObject({
      activeJob: null,
      publishedVersionId: null,
      lastJob: {
        id: jobId,
        status: "failed",
        reason: "平台尚未配置生成服务，请联系管理员。",
      },
    });
    expect(JSON.stringify(details)).not.toMatch(/DEEPSEEK|App\.tsx|candidates/);
    expect(await db.usageLog.count()).toBe(0);
    expect(await db.version.count()).toBe(0);
    expect(await runNextJob(db, root)).toBe(false);
  } finally {
    process.env = env;
    await dispose();
  }
});

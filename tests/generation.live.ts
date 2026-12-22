import { test, expect } from "@playwright/test";
import { NextResponse } from "next/server";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import "../src/server/lib/local-env";
import { readSources } from "../src/server/agent/files";
import { resolveGuest } from "../src/server/services/guest.service";
import { acceptPrompt } from "../src/server/services/project.service";
import { runNextJob } from "../src/server/workers/generation";
import { createTestDatabase } from "./helpers/database";

test("B5–B6 真实生成、发布记账应用并在同一项目增加分类统计", async () => {
  if (
    process.env.npm_lifecycle_event !== "test:generation" ||
    !process.env.DEEPSEEK_API_KEY?.trim()
  )
    throw new Error(
      "请配置 DEEPSEEK_API_KEY 并用 npm run test:generation 显式执行。",
    );
  test.setTimeout(0);
  const { db, url, dispose } = await createTestDatabase();
  const root = dirname(fileURLToPath(url));
  try {
    const guest = await resolveGuest(db, new NextResponse().cookies, true);
    const first = await acceptPrompt(
      db,
      guest,
      "做一个记账应用，可以记支出、查看合计。",
    );
    await runNextJob(db, root);
    const initial = await db.job.findUniqueOrThrow({
      where: { id: first.jobId },
    });
    expect(initial.status, initial.reason ?? undefined).toBe("succeeded");
    const baseline = (
      await db.version.findFirstOrThrow({ where: { jobId: first.jobId } })
    ).sourcePath;
    const original = await readSources(baseline);
    const template = await readSources("templates/react");
    expect(original["src/App.tsx"] !== template["src/App.tsx"]).toBe(true);

    const edit = await acceptPrompt(
      db,
      guest,
      "增加按类别统计功能，保留原有记账操作。",
      first.projectId,
    );
    await runNextJob(db, root);
    const job = await db.job.findUniqueOrThrow({ where: { id: edit.jobId } });
    expect(job.status, job.reason ?? undefined).toBe("succeeded");
    const candidate = (
      await db.version.findFirstOrThrow({
        where: { jobId: edit.jobId, projectId: first.projectId, number: 2 },
      })
    ).sourcePath;
    const updated = await readSources(candidate);
    expect(Object.keys(original).every((path) => path in updated)).toBe(true);
    expect(
      Object.keys(updated).some((path) => updated[path] !== original[path]),
    ).toBe(true);
    const after = await readSources(baseline);
    expect(JSON.stringify(after) === JSON.stringify(original)).toBe(true);
    expect(await db.version.count()).toBe(2);
  } finally {
    await dispose();
  }
});

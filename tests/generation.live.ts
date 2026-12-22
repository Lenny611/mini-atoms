import { test, expect } from "@playwright/test";
import { NextResponse } from "next/server";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import "../src/server/lib/local-env";
import { generateCandidate } from "../src/server/agent/generate";
import { readSources } from "../src/server/agent/files";
import { projectFiles } from "../src/server/lib/project-files";
import { resolveGuest } from "../src/server/services/guest.service";
import { acceptPrompt } from "../src/server/services/project.service";
import { claimNextJob } from "../src/server/services/job.service";
import { runNextJob } from "../src/server/workers/generation";
import { createTestDatabase } from "./helpers/database";

test("B5 真实调用创建记账应用并在源码副本中增加分类统计", async () => {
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
  const files = projectFiles(root);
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
    expect(initial.progress, initial.reason ?? undefined).toBe(70);
    const baseline = await files.candidateDirectory(
      first.projectId,
      first.jobId,
    );
    const original = await readSources(baseline);
    const template = await readSources("templates/react");
    expect(original["src/App.tsx"] !== template["src/App.tsx"]).toBe(true);

    // Until B6 publishes versions, use a second isolated task with a copy of
    // the first candidate. Neither job is marked as a published application.
    const prompt = "增加按类别统计功能，保留原有记账操作。";
    const edit = await acceptPrompt(db, guest, prompt);
    expect((await claimNextJob(db))?.id).toBe(edit.jobId);
    const candidate = await files.candidateDirectory(
      edit.projectId,
      edit.jobId,
    );
    await generateCandidate(db, { ...edit, prompt, baseline, candidate });
    const updated = await readSources(candidate);
    expect(Object.keys(original).every((path) => path in updated)).toBe(true);
    expect(
      Object.keys(updated).some((path) => updated[path] !== original[path]),
    ).toBe(true);
    const after = await readSources(baseline);
    expect(JSON.stringify(after) === JSON.stringify(original)).toBe(true);
    expect(await db.version.count()).toBe(0);
  } finally {
    await dispose();
  }
});

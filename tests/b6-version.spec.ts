import { execFile } from "node:child_process";
import { readFile, readdir, symlink, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { expect, test } from "@playwright/test";
import { NextResponse } from "next/server";
import { prepareCandidate } from "../src/server/agent/files";
import { projectFiles } from "../src/server/lib/project-files";
import { resolveGuest } from "../src/server/services/guest.service";
import { claimNextJob, stopJob } from "../src/server/services/job.service";
import {
  acceptPrompt,
  getProjectDetails,
} from "../src/server/services/project.service";
import { rollbackVersion } from "../src/server/services/version.service";
import { publishFixture } from "./helpers/version";
import { createTestDatabase } from "./helpers/database";

test("B6.4/B6.6 构建完整后发布，回退校验归属与当前指针，不覆盖新版本", async () => {
  const { db, url, dispose } = await createTestDatabase();
  try {
    const root = dirname(fileURLToPath(url));
    const template = resolve("templates/react");
    const files = projectFiles(root);
    await symlink(
      join(template, "node_modules"),
      join(root, "node_modules"),
      "dir",
    );
    const guest = await resolveGuest(db, new NextResponse().cookies, true);
    const other = await resolveGuest(db, new NextResponse().cookies, true);
    const { projectId, jobId } = await acceptPrompt(db, guest, "建立应用");
    const snapshot = () => getProjectDetails(db, guest, projectId);
    const rollback = (id: string) => rollbackVersion(db, guest, projectId, id);
    const publish = (id: string) => publishFixture(db, id, root);
    const build = async (id: string, source: string, css: string) => {
      const cwd = await files.candidateDirectory(projectId, id);
      await prepareCandidate(source, cwd);
      await writeFile(join(cwd, "src/styles.css"), css);
      await promisify(execFile)(
        join(template, "node_modules/.bin/vite"),
        ["build"],
        {
          cwd,
          env: { PATH: process.env.PATH, NODE_ENV: "production" },
        },
      );
    };
    await claimNextJob(db);
    const initialCss = "main { color: blue; }";
    await build(jobId, template, initialCss);
    const first = await publish(jobId);
    expect(first.number).toBe(1);
    await expect(publish(jobId)).rejects.toThrow();
    const bad = await acceptPrompt(db, guest, "修改颜色", projectId);
    await claimNextJob(db);
    const candidate = await files.candidateDirectory(projectId, bad.jobId);
    await prepareCandidate(first.sourcePath, candidate);
    await expect(publish(bad.jobId)).rejects.toThrow();
    await stopJob(db, bad.jobId, "构建失败");
    expect((await snapshot())?.publishedVersionId).toBe(first.id);
    expect(await db.version.count()).toBe(1);
    const edit = await acceptPrompt(db, guest, "改成绿色", projectId);
    await claimNextJob(db);
    await build(edit.jobId, first.sourcePath, "main { color: green; }");
    const second = await publish(edit.jobId);
    expect(second.number).toBe(2);
    expect(
      await readFile(join(first.sourcePath, "src/styles.css"), "utf8"),
    ).toBe(initialCss);
    expect(
      await readFile(join(second.distPath, "index.html"), "utf8"),
    ).toContain("./assets/");
    expect(await snapshot()).toMatchObject({
      publishedVersionId: second.id,
      activeJob: null,
      lastJob: { status: "succeeded", versionId: second.id, versionNumber: 2 },
    });
    expect((await snapshot())?.messages.at(-1)).toMatchObject({ version: 2 });
    expect(await rollbackVersion(db, other, projectId, second.id)).toBe(false);
    expect(await rollback(first.id)).toBe(false);
    expect((await snapshot())?.publishedVersionId).toBe(second.id);

    const stale = await acceptPrompt(db, guest, "修改背景", projectId);
    await claimNextJob(db);
    await build(stale.jobId, second.sourcePath, "main { background: gold; }");
    expect(await rollback(second.id)).toBe(true);
    expect(await rollback(second.id)).toBe(false);
    await expect(publish(stale.jobId)).rejects.toThrow();
    expect(
      await db.job.findUnique({ where: { id: stale.jobId } }),
    ).toMatchObject({ status: "running" });
    await stopJob(db, stale.jobId, "基线已失效");
    expect((await snapshot())?.publishedVersionId).toBe(first.id);
    expect((await readdir(dirname(first.sourcePath))).sort()).toEqual(
      [first.id, second.id].sort(),
    );
    expect(await db.version.count()).toBe(2);
    expect(await rollback(first.id)).toBe(true);
    expect((await snapshot())?.publishedVersionId).toBeNull();
    expect(await db.job.count({ where: { status: "succeeded" } })).toBe(0);
  } finally {
    await dispose();
  }
});

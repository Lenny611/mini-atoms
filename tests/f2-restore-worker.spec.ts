import {
  mkdir,
  readFile,
  readdir,
  rename,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import { NextResponse } from "next/server";
import { prepareCandidate } from "../src/server/agent/files";
import { projectFiles } from "../src/server/lib/project-files";
import { resolveGuest } from "../src/server/services/guest.service";
import { claimNextJob } from "../src/server/services/job.service";
import {
  acceptPrompt,
  acceptRestore,
  getProjectDetails,
} from "../src/server/services/project.service";
import { rollbackVersion } from "../src/server/services/version.service";
import { publishFixture } from "./helpers/version";
import { runNextJob } from "../src/server/workers/generation";
import { createTestDatabase } from "./helpers/database";

async function setup({
  db,
  url,
}: Awaited<ReturnType<typeof createTestDatabase>>) {
  const root = dirname(fileURLToPath(url));
  const files = projectFiles(root);
  const guest = await resolveGuest(db, new NextResponse().cookies, true);
  const { projectId, jobId } = await acceptPrompt(db, guest, "清单");
  const snapshot = () => getProjectDetails(db, guest, projectId);
  const rollback = (id: string) => rollbackVersion(db, guest, projectId, id);
  // Isolate publication checks from browser verification with a minimal dist.
  async function stage(id: string, source = resolve("templates/react")) {
    expect((await claimNextJob(db))?.id).toBe(id);
    const dir = await files.candidateDirectory(projectId, id);
    await prepareCandidate(source, dir);
    await mkdir(join(dir, "dist/assets"), { recursive: true });
    await writeFile(
      join(dir, "dist/index.html"),
      '<script src="./assets/app.js"></script>',
    );
    await writeFile(join(dir, "dist/assets/app.js"), "void 0");
  }
  await stage(jobId);
  const first = await publishFixture(db, jobId, root);
  const edit = await acceptPrompt(db, guest, "修改样式", projectId);
  await stage(edit.jobId);
  const second = await publishFixture(db, edit.jobId, root);
  const restore = () =>
    acceptRestore(db, guest, projectId, first.id, second.id);
  return { root, first, second, restore, snapshot, rollback, stage, projectId };
}

test("F2.4 恢复遇来源缺失、非法文件、类型错误、构建失败或基线变化时停止，清理候选且不调用模型", async () => {
  const database = await createTestDatabase();
  const { db, dispose } = database;
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    throw new Error("恢复不应调用模型");
  };
  try {
    const { root, first, second, restore, snapshot, rollback, projectId } =
      await setup(database);
    const currentApp = join(second.sourcePath, "src/App.tsx");
    const original = await readFile(currentApp, "utf8");
    async function rejectRestore(changeBaseline = false) {
      const { jobId } = await restore();
      if (changeBaseline) expect(await rollback(second.id)).toBe(true);
      expect(await runNextJob(db, root)).toBe(true);
      expect(await snapshot()).toMatchObject({
        publishedVersionId: changeBaseline ? first.id : second.id,
        activeJob: null,
        lastJob: { id: jobId, status: "failed" },
      });
      await expect(
        readdir(join(root, "projects", projectId, "candidates", jobId)),
      ).rejects.toMatchObject({ code: "ENOENT" });
      expect(await db.version.count()).toBe(2);
      expect(await readFile(currentApp, "utf8")).toBe(original);
      expect(await db.usageLog.count()).toBe(0);
      expect(calls).toBe(0);
      return db.job.findUniqueOrThrow({ where: { id: jobId } });
    }

    const moved = join(root, "offline");
    await rename(first.sourcePath, moved);
    await rejectRestore();
    await rename(moved, first.sourcePath);
    const link = join(first.sourcePath, "src/unsafe.ts");
    await symlink(currentApp, link);
    await rejectRestore();
    await unlink(link);
    const app = join(first.sourcePath, "src/App.tsx");
    await writeFile(
      app,
      "export default function App() { const x: number = 'bad'; return <p>{x}</p>; }",
    );
    expect((await rejectRestore()).stage).toBe("检查代码类型");
    await writeFile(app, original);
    const styles = join(first.sourcePath, "src/styles.css");
    await writeFile(styles, "main { @apply unknown-restore-utility; }");
    expect((await rejectRestore()).stage).toBe("构建应用");
    await rejectRestore(true);
  } finally {
    globalThis.fetch = originalFetch;
    await dispose();
  }
});

test("F2.4 发布前来源失效或基线变化时不留新版本，启动失败回到基线并忽略迟到反馈", async () => {
  const database = await createTestDatabase();
  const { db, dispose } = database;
  try {
    const {
      root,
      first,
      second,
      restore,
      snapshot,
      rollback,
      stage,
      projectId,
    } = await setup(database);
    const { jobId } = await restore();
    await stage(jobId, first.sourcePath);
    const publish = () => publishFixture(db, jobId, root);
    const setSourceStatus = (status: string) =>
      db.job.update({ where: { id: first.jobId }, data: { status } });
    const pointTo = (publishedVersionId: string) =>
      db.project.update({
        where: { id: projectId },
        data: { publishedVersionId },
      });
    async function checkFailure(expected: string) {
      await expect(publish()).rejects.toThrow();
      expect((await snapshot())?.publishedVersionId).toBe(expected);
      expect(await db.version.count()).toBe(2);
      expect((await readdir(dirname(first.sourcePath))).sort()).toEqual(
        [first.id, second.id].sort(),
      );
      expect(await db.message.count({ where: { version: 3 } })).toBe(0);
    }
    await setSourceStatus("failed");
    await checkFailure(second.id);
    await setSourceStatus("succeeded");
    await pointTo(first.id);
    await checkFailure(first.id);
    await pointTo(second.id);

    const third = await publish();
    expect((await snapshot())?.versions[0]).toMatchObject({
      number: 3,
      restoredFromNumber: 1,
    });
    expect(await rollback(third.id)).toBe(true);
    expect((await snapshot())?.publishedVersionId).toBe(second.id);
    expect((await snapshot())?.versions.map((v) => v.number)).toEqual([2, 1]);
    const retry = await restore();
    await stage(retry.jobId, first.sourcePath);
    const fourth = await publishFixture(db, retry.jobId, root);
    expect(fourth.number).toBe(4);
    expect(await rollback(third.id)).toBe(false);
    expect((await snapshot())?.publishedVersionId).toBe(fourth.id);
    expect(await db.usageLog.count()).toBe(0);
  } finally {
    await dispose();
  }
});

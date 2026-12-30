import { readdir, readFile, unlink, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import { NextResponse } from "next/server";
import { buildAndVerify } from "../src/server/agent/build";
import { prepareCandidate } from "../src/server/agent/files";
import { projectFiles } from "../src/server/lib/project-files";
import { resolveGuest } from "../src/server/services/guest.service";
import { claimNextJob, stopJob } from "../src/server/services/job.service";
import { acceptPrompt } from "../src/server/services/project.service";
import { publishVersion } from "../src/server/services/version.service";
import { createTestDatabase } from "./helpers/database";
import { publishFixture } from "./helpers/version";

test("F3.6 复制后替换源码或产物、核验后停止任务都不发布，也不残留未发布目录", async () => {
  test.setTimeout(90000);
  const { db, url, dispose } = await createTestDatabase();
  try {
    const root = dirname(fileURLToPath(url));
    const files = projectFiles(root);
    const guest = await resolveGuest(db, new NextResponse().cookies, true);
    const initial = await acceptPrompt(db, guest, "应用");
    const { projectId } = initial;
    await claimNextJob(db);
    const first = await files.candidateDirectory(projectId, initial.jobId);
    await prepareCandidate(resolve("templates/react"), first);
    await files.createCandidateFile(
      projectId,
      initial.jobId,
      "dist/index.html",
      '<script src="./assets/app.js"></script>',
    );
    await files.createCandidateFile(
      projectId,
      initial.jobId,
      "dist/assets/app.js",
      "void 0",
    );
    const previous = await publishFixture(db, initial.jobId, root);
    const { jobId } = await acceptPrompt(db, guest, "添加标题", projectId);
    await claimNextJob(db);
    const candidate = await files.candidateDirectory(projectId, jobId);
    await prepareCandidate(previous.sourcePath, candidate);
    await writeFile(
      join(candidate, "src/App.tsx"),
      "export default function App(){ return <main>应用</main> }",
    );
    const verified = await buildAndVerify(candidate, { jobId });
    const expected = {
      projectId,
      framework: "react",
      baseVersionId: previous.id,
      restoreFromVersionId: null,
    };
    for (const change of ["src/App.tsx", "dist/index.html", "stop"]) {
      let copied: string | undefined;
      const publish = publishVersion(
        db,
        jobId,
        {
          ...expected,
          verified: {
            async check(path) {
              copied = path;
              if (change !== "stop") {
                const target = join(path, change);
                const original = await readFile(target, "utf8");
                await unlink(target);
                await writeFile(target, original + " ");
              }
              await verified.check(path);
              if (change === "stop") await stopJob(db, jobId, "停止");
            },
          },
        },
        root,
      );
      if (change === "stop") await expect(publish).rejects.toThrow();
      else
        await expect(publish).rejects.toMatchObject({ name: "SandboxError" });
      expect(copied).toBeDefined();
      expect(dirname(copied!)).toBe(dirname(previous.sourcePath));
      expect(await readdir(dirname(previous.sourcePath))).toEqual([
        previous.id,
      ]);
      expect(await db.version.count()).toBe(1);
      expect(
        await db.project.findUniqueOrThrow({ where: { id: projectId } }),
      ).toMatchObject({ publishedVersionId: previous.id });
      expect(
        await readFile(join(previous.distPath, "assets/app.js"), "utf8"),
      ).toBe("void 0");
    }
    expect(
      await db.job.findUniqueOrThrow({ where: { id: jobId } }),
    ).toMatchObject({ status: "failed", reason: "停止" });
    expect(await db.usageLog.count()).toBe(0);
  } finally {
    await dispose();
  }
});

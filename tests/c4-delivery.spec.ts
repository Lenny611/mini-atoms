import { expect, test } from "@playwright/test";
import { NextResponse } from "next/server";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { prepareCandidate } from "../src/server/agent/files";
import { projectFiles } from "../src/server/lib/project-files";
import { resolveGuest } from "../src/server/services/guest.service";
import { claimNextJob } from "../src/server/services/job.service";
import { acceptPrompt } from "../src/server/services/project.service";
import { rollbackVersion } from "../src/server/services/version.service";
import { publishFixture } from "./helpers/version";
import { createTestDatabase } from "./helpers/database";

test("C4 交付说明随版本发布，失败不新增消息，回退仅替换对应说明", async () => {
  const { db, url, dispose } = await createTestDatabase();
  try {
    const root = dirname(fileURLToPath(url));
    const files = projectFiles(root);
    const guest = await resolveGuest(db, new NextResponse().cookies, true);
    const prepare = async (prompt: string, id?: string) => {
      const { projectId, jobId } = await acceptPrompt(db, guest, prompt, id);
      await claimNextJob(db);
      await prepareCandidate(
        resolve("templates/react"),
        await files.candidateDirectory(projectId, jobId),
      );
      await files.createCandidateFile(
        projectId,
        jobId,
        "dist/index.html",
        '<script src="./assets/app.js"></script>',
      );
      await files.createCandidateFile(
        projectId,
        jobId,
        "dist/assets/app.js",
        "void 0",
      );
      return { projectId, jobId };
    };
    const { projectId, jobId } = await prepare("记账");
    const messages = () =>
      db.message.findMany({
        where: { projectId, role: "assistant" },
        select: { content: true, version: true },
        orderBy: { createdAt: "asc" },
      });
    const basic = {
      scope: "记录收支",
      simplified: [],
      deferred: [],
      limitations: [],
    };
    expect(await messages()).toEqual([]);
    const first = await publishFixture(db, jobId, root, basic);
    const firstMessage = { content: "本版范围　记录收支", version: 1 };
    expect(await messages()).toEqual([firstMessage]);

    const edit = await prepare("补充月报、预算和同步", projectId);
    const changes = {
      scope: "按月查看合计",
      simplified: ["月报采用合计列表"],
      deferred: ["预算管理", "多账户"],
      limitations: ["跨设备同步需要外部服务"],
    };
    expect(await messages()).toEqual([firstMessage]);
    const second = await publishFixture(db, edit.jobId, root, changes);
    await db.$disconnect();
    expect(await messages()).toEqual([
      firstMessage,
      {
        version: 2,
        content: [
          "本版范围　按月查看合计",
          "简化方式　月报采用合计列表",
          "暂未实现　预算管理、多账户",
          "能力限制　跨设备同步需要外部服务",
          "可继续对话追加。",
        ].join("\n"),
      },
    ]);

    const stale = await prepare("追加预算管理", projectId);
    expect(await rollbackVersion(db, guest, projectId, second.id)).toBe(true);
    await expect(
      publishFixture(db, stale.jobId, root, { ...basic, scope: "预算管理" }),
    ).rejects.toThrow();
    expect(await messages()).toEqual([
      firstMessage,
      { version: null, content: expect.stringContaining("已恢复上一可用版本") },
    ]);
    expect(
      (await db.project.findUniqueOrThrow({ where: { id: projectId } }))
        .publishedVersionId,
    ).toBe(first.id);
    expect(await db.version.count()).toBe(2);
  } finally {
    await dispose();
  }
});

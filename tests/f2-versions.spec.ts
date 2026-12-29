import { expect, test } from "@playwright/test";
import { NextResponse } from "next/server";
import { resolveGuest } from "../src/server/services/guest.service";
import {
  createProject,
  getProjectDetails,
} from "../src/server/services/project.service";
import { rollbackVersion } from "../src/server/services/version.service";
import { projectDetails } from "../src/shared/schemas/projects";
import { createTestDatabase } from "./helpers/database";

test("F2.1 版本按成功任务倒序列出，忽略伪造消息和启动失败版本", async () => {
  const { db, dispose } = await createTestDatabase();
  try {
    const guest = await resolveGuest(db, new NextResponse().cookies, true);
    const other = await resolveGuest(db, new NextResponse().cookies, true);
    const { id: projectId } = await createProject(db, guest, "记账");
    const another = await createProject(db, guest, "待办");
    const snapshot = async () =>
      projectDetails.parse(await getProjectDetails(db, guest, projectId));
    await db.message.createMany({
      data: [
        { projectId, role: "assistant", version: 99, content: "不存在的版本" },
        { projectId, role: "user", version: 1, content: "用户伪造的说明" },
        {
          projectId: another.id,
          role: "assistant",
          version: 1,
          content: "其他项目",
        },
      ],
    });
    expect((await snapshot()).versions).toEqual([]);

    async function publish(number: number, baseVersionId?: string) {
      const job = await db.job.create({
        data: {
          projectId,
          baseVersionId,
          status: "succeeded",
          stage: "等待预览就绪",
        },
      });
      const version = await db.version.create({
        data: {
          projectId,
          jobId: job.id,
          number,
          sourcePath: "/private/source",
          distPath: "/private/dist",
        },
      });
      await db.project.update({
        where: { id: projectId },
        data: { publishedVersionId: version.id },
      });
      return {
        id: version.id,
        number,
        createdAt: version.createdAt.toISOString(),
      };
    }

    const first = await publish(1);
    const second = await publish(2, first.id);
    expect(await rollbackVersion(db, guest, projectId, second.id)).toBe(true);
    expect(await snapshot()).toMatchObject({
      versions: [first],
      publishedVersionId: first.id,
    });

    const third = await publish(3, first.id);
    await db.message.create({
      data: { projectId, role: "assistant", version: 3, content: "增加分类" },
    });
    const details = await snapshot();
    expect(details.publishedVersionId).toBe(third.id);
    expect(details.versions).toEqual([
      { ...third, description: "增加分类" },
      first,
    ]);
    expect((await getProjectDetails(db, guest, another.id))?.versions).toEqual(
      [],
    );
    expect(await getProjectDetails(db, other, projectId)).toBeNull();
    await db.guest.update({
      where: { id: guest },
      data: { expiresAt: new Date(0) },
    });
    expect(await getProjectDetails(db, guest, projectId)).toBeNull();
  } finally {
    await dispose();
  }
});

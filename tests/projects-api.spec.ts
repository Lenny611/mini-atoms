import { expect, test } from "@playwright/test";
import { createDatabase } from "../src/server/lib/prisma";
import { createProject } from "../src/server/services/project.service";
import {
  projectAccepted,
  projectDetails,
  projectList,
} from "../src/shared/schemas/projects";

const path = "/api/projects";

test("B2.1–B2.3 列表、请求校验、首次受理与项目快照", async ({ request }) => {
  const empty = await request.get(path);
  expect(empty.status()).toBe(200);
  expect(await empty.json()).toEqual({ success: true, data: [] });
  expect(empty.headers()["cache-control"]).toContain("no-store");
  const [cookie] = (await request.storageState()).cookies;
  expect(cookie.httpOnly).toBe(true);
  expect(cookie.expires).toBeGreaterThan(Date.now() / 1000 + 29 * 86400);
  for (const data of [{ prompt: "   " }, { prompt: 123 }, "{"]) {
    const invalid = await request.post(path, {
      data,
      headers: { "Content-Type": "application/json" },
    });
    expect(invalid.status()).toBe(400);
    expect(await invalid.json()).toMatchObject({
      success: false,
      error: { code: "INVALID_INPUT" },
    });
  }
  expect((await (await request.get(path)).json()).data).toEqual([]);
  const created = await request.post(path, { data: { prompt: "  记账  " } });
  expect(created.status()).toBe(202);
  const { projectId, jobId } = projectAccepted.parse(
    (await created.json()).data,
  );
  const list = (await (await request.get(path)).json()).data;
  expect(list).toEqual(projectList.parse(list));
  expect(list).toHaveLength(1);
  expect(list[0].id).toBe(projectId);
  const url = path + "/" + projectId;
  const read = await request.get(url);
  expect(read.status()).toBe(200);
  const details = (await read.json()).data;
  expect(details).toEqual(projectDetails.parse(details));
  expect(details).toMatchObject({
    ...list[0],
    activeJob: { id: jobId, progress: 0 },
    messages: [{ role: "user", content: "记账" }],
  });
  expect(details.publishedVersionId).toBeFalsy();
  expect(details.lastJob).toBeFalsy();
  const conflict = await request.post(url + "/jobs", {
    data: { prompt: "增加分类" },
  });
  expect(conflict.status()).toBe(409);
  expect((await conflict.json()).error.code).toBe("JOB_ACTIVE");
  expect((await (await request.get(url)).json()).data).toEqual(details);
});

test("B2.4 其他游客无法访问，空闲项目由本人追加后仅受理一次", async ({
  request,
  playwright,
  baseURL,
}) => {
  const created = await request.post(path, { data: { prompt: "记账" } });
  expect(created.status()).toBe(202);
  const { projectId } = projectAccepted.parse((await created.json()).data);
  const db = createDatabase();
  try {
    const owner = await db.project.findUniqueOrThrow({
      where: { id: projectId },
    });
    const idle = await createProject(db, owner.guestId, "待办");
    const url = path + "/" + idle.id;
    const other = await playwright.request.newContext({ baseURL });
    try {
      expect((await other.get(url)).status()).toBe(404);
      expect(
        (
          await other.post(url + "/jobs", {
            data: { prompt: "越权写入", guestId: owner.guestId },
          })
        ).status(),
      ).toBe(404);
    } finally {
      await other.dispose();
    }
    const results = await Promise.all(
      ["新增日期", "增加筛选"].map((prompt) =>
        request.post(url + "/jobs", { data: { prompt } }),
      ),
    );
    expect(results.map((r) => r.status()).sort()).toEqual([202, 409]);
    const accepted = results.find((r) => r.status() === 202)!;
    const job = projectAccepted.parse((await accepted.json()).data);
    expect(job.projectId).toBe(idle.id);
    const snapshot = projectDetails.parse(
      (await (await request.get(url)).json()).data,
    );
    expect(snapshot.activeJob?.id).toBe(job.jobId);
    expect(snapshot.messages).toHaveLength(1);
    expect(await db.job.count({ where: { projectId: idle.id } })).toBe(1);
  } finally {
    await db.$disconnect();
  }
});

test("B2.4 工作台断网后保留草稿，重连后手动追加并刷新", async ({
  page,
  context,
}) => {
  const created = await page.request.post(path, { data: { prompt: "记账" } });
  expect(created.status()).toBe(202);
  const { projectId } = projectAccepted.parse((await created.json()).data);
  const db = createDatabase();
  try {
    const owner = await db.project.findUniqueOrThrow({
      where: { id: projectId },
    });
    const idle = await createProject(db, owner.guestId, "待办");
    await page.goto("/workspace/" + idle.id);
    const input = page.getByRole("textbox");
    await expect(input).toBeEnabled();
    await input.fill("增加日期");
    await context.setOffline(true);
    await page.waitForFunction(() => !navigator.onLine);
    await input.press("Enter");
    await expect(page.getByText("未能发送修改需求，请重试。")).toBeVisible();
    await expect(input).toHaveValue("增加日期");
    await context.setOffline(false);
    await page.waitForFunction(() => navigator.onLine);
    await expect(input).toBeEnabled();
    await input.press("Enter");
    await expect(page.getByRole("log")).toContainText("增加日期");
    await expect(input).toBeDisabled();
    await page.reload();
    await expect(page.getByRole("log")).toContainText("增加日期");
    expect(await db.message.count({ where: { projectId: idle.id } })).toBe(1);
  } finally {
    await db.$disconnect();
  }
});

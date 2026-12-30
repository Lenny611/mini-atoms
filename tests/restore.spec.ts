import { expect, test } from "@playwright/test";
import { createDatabase } from "../src/server/lib/prisma";
import { projectAccepted } from "../src/shared/schemas/projects";

test("F2.3 过期确认不可恢复，重新确认后只入队一次，关页重开沿用任务", async ({
  page,
  context,
  playwright,
  baseURL,
}) => {
  const db = createDatabase();
  const created = await page.request.post("/api/projects", {
    data: { prompt: "待办清单" },
  });
  const { projectId, jobId } = projectAccepted.parse(
    (await created.json()).data,
  );
  const where = { projectId };
  const path = "/workspace/" + projectId;
  // The Web-only suite holds the queue and simulates previously mounted apps.
  const mount = async () => {
    await context.route("**/preview/" + projectId + "/**/index.html", (route) =>
      route.fulfill({
        contentType: "text/html",
        body: '<script>parent.postMessage({type:"mini-atoms:ready"},"*")</script>',
      }),
    );
  };
  async function seed(number: number, baseVersionId?: string) {
    const job =
      number === 1
        ? await db.job.update({
            where: { id: jobId },
            data: { status: "succeeded" },
          })
        : await db.job.create({
            data: {
              projectId,
              baseVersionId,
              status: "succeeded",
              stage: "已发布",
            },
          });
    const version = await db.version.create({
      data: {
        projectId,
        jobId: job.id,
        number,
        sourcePath: "fixture/source",
        distPath: "fixture/dist",
      },
    });
    await db.project.update({
      where: { id: projectId },
      data: { publishedVersionId: version.id },
    });
    return version.id;
  }
  try {
    const first = await seed(1);
    const second = await seed(2, first);
    const endpoint =
      "/api/projects/" + projectId + "/versions/" + first + "/restore";
    const data = { expectedPublishedVersionId: second };
    const other = await playwright.request.newContext({ baseURL });
    try {
      expect((await other.post(endpoint, { data })).status()).toBe(404);
    } finally {
      await other.dispose();
    }
    expect(
      (
        await page.request.post(endpoint, {
          data: { ...data, sourcePath: "ignored" },
        })
      ).status(),
    ).toBe(400);
    await mount();
    await page.goto(path);
    const input = page.getByRole("textbox");
    await input.fill("保留草稿");
    await page.getByRole("button", { name: "版本记录" }).click();
    await page.getByRole("button", { name: /试用/ }).click();
    const restore = page.getByRole("button", { name: /恢复/ });
    const dialog = page.getByRole("dialog");
    const confirm = dialog.getByRole("button", { name: /确认恢复/ });
    await restore.click();
    await expect(dialog).toContainText("V1");
    await expect(dialog).toContainText("V2");
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await restore.click();
    const third = await seed(3, second);
    const submissions: string[] = [];
    context.on("request", (request) => {
      if (request.url().endsWith(endpoint) && request.method() === "POST")
        submissions.push(request.postDataJSON().expectedPublishedVersionId);
    });
    const conflict = page.waitForResponse((r) => r.url().endsWith(endpoint));
    await confirm.click();
    expect((await conflict).status()).toBe(409);
    await expect(dialog).toBeHidden();
    expect(await db.job.count({ where })).toBe(3);
    await restore.click();
    await expect(dialog).toContainText("V3");
    const accepted = page.waitForResponse((r) => r.url().endsWith(endpoint));
    await confirm.click();
    const response = await accepted;
    expect(response.status()).toBe(202);
    const result = projectAccepted.parse((await response.json()).data);
    await expect(input).toHaveValue("保留草稿");
    await expect(input).toBeDisabled();
    await page.close();
    const reopened = await context.newPage();
    await reopened.goto(path);
    await expect(reopened.getByRole("progressbar")).toHaveAttribute(
      "value",
      "0",
    );
    await reopened.reload();
    await expect(reopened.getByRole("progressbar")).toHaveAttribute(
      "value",
      "0",
    );
    expect(submissions).toEqual([second, third]);
    expect(
      await db.job.findUniqueOrThrow({ where: { id: result.jobId } }),
    ).toMatchObject({
      projectId,
      baseVersionId: third,
      restoreFromVersionId: first,
      status: "queued",
    });
    expect(await db.job.count({ where })).toBe(4);
    expect(await db.usageLog.count({ where })).toBe(0);
    expect(await db.message.count({ where })).toBe(1);
    expect(
      (await db.project.findUniqueOrThrow({ where: { id: projectId } }))
        .publishedVersionId,
    ).toBe(third);
  } finally {
    await db.$disconnect();
  }
});

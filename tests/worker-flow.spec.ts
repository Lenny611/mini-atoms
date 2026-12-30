import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, symlink, unlink, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import { buildMode } from "../src/server/lib/build-mode";
import { createDatabase } from "../src/server/lib/prisma";
import { createProject } from "../src/server/services/project.service";
import {
  projectAccepted,
  projectDetails,
} from "../src/shared/schemas/projects";

async function createIdleProject(url: string, projectId: string) {
  const db = createDatabase(url);
  try {
    const owner = await db.project.findUniqueOrThrow({
      where: { id: projectId },
    });
    return await createProject(db, owner.guestId, "计时器");
  } finally {
    await db.$disconnect();
  }
}

test("B3 关页后后台领取，重开恢复轮询，任务停止后不再轮询", async ({
  page,
  context,
}) => {
  test.setTimeout(60000);
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("缺少隔离测试库");
  const cwd = dirname(fileURLToPath(url));
  const posts: string[] = [];
  context.on("request", (req) => {
    if (req.method() === "POST" && req.url().includes("/api/projects"))
      posts.push(req.url());
  });

  await page.goto("/");
  await expect(page.getByText("暂无应用")).toBeVisible();
  const submission = page.waitForResponse(
    (r) => r.request().method() === "POST" && r.url().endsWith("/api/projects"),
  );
  await page.getByRole("textbox").fill("新增支出并统计合计");
  await page.getByRole("button", { name: "开始创建" }).click();
  const { projectId, jobId } = projectAccepted.parse(
    (await (await submission).json()).data,
  );
  await expect(page.getByRole("progressbar")).toHaveAttribute("value", "0");
  await page.close();

  const worker = spawn(
    process.execPath,
    [resolve("out/worker/server/workers/main.js"), "--prepare-only"],
    {
      cwd,
      env: {
        ...process.env,
        MINI_ATOMS_DATA_ROOT: join(cwd, "data"),
        DEEPSEEK_API_KEY: "",
      },
      stdio: "inherit",
    },
  );
  const exited = once(worker, "exit");
  try {
    const path = "/api/projects/" + projectId;
    const snapshot = async () => {
      const res = await context.request.get(path);
      expect(res.status()).toBe(200);
      return projectDetails.parse((await res.json()).data);
    };
    await expect
      .poll(async () => (await snapshot()).activeJob, { timeout: 10000 })
      .toMatchObject({ id: jobId, progress: 10 });
    const reopened = await context.newPage();
    await reopened.goto("/workspace/" + projectId);
    const progress = reopened.getByRole("progressbar");
    await expect(progress).toHaveAttribute("value", "10");
    await expect(reopened.getByRole("textbox")).toBeDisabled();
    await expect(reopened.locator("iframe")).toHaveCount(0);
    await reopened.reload();
    await expect(progress).toHaveAttribute("value", "10");
    const poll = () =>
      reopened.waitForResponse((r) => r.url().endsWith(path), {
        timeout: 5000,
      });
    const tick = await poll();
    expect((await tick.json()).data.activeJob.id).toBe(jobId);
    await context.setOffline(true);
    await reopened.waitForFunction(() => !navigator.onLine);
    const reconnect = poll();
    await context.setOffline(false);
    expect((await (await reconnect).json()).data.activeJob.id).toBe(jobId);
    await expect(progress).toHaveAttribute("value", "10");
    expect((await snapshot()).messages).toHaveLength(1);
    expect(posts).toHaveLength(1);
    await reopened.screenshot({ path: "test-results/b3-workspace.png" });

    // Block one new project's candidate directory without affecting the first.
    const idle = await createIdleProject(url, projectId);
    const folder = join(cwd, "data", "projects", idle.id);
    await mkdir(folder, { recursive: true });
    await writeFile(join(folder, "candidates"), "blocked", { flag: "wx" });
    const created = await context.request.post(
      "/api/projects/" + idle.id + "/jobs",
      { data: { prompt: "新增倒计时" } },
    );
    const blocked = projectAccepted.parse((await created.json()).data);
    const blockedPath = "/api/projects/" + blocked.projectId;
    await reopened.goto("/workspace/" + blocked.projectId);
    await expect(
      reopened.getByRole("region", { name: "应用对话" }).getByRole("alert"),
    ).toHaveText("无法准备应用目录，请检查本地存储后重试。", { timeout: 8000 });
    const stopped = await context.request.get(blockedPath);
    expect(stopped.status()).toBe(200);
    const result = projectDetails.parse((await stopped.json()).data);
    expect(result.lastJob).toMatchObject({
      id: blocked.jobId,
      status: "failed",
    });
    expect(result.activeJob).toBeNull();
    await expect(reopened.getByRole("textbox")).toBeEnabled();
    await expect(
      reopened.waitForRequest((r) => r.url().endsWith(blockedPath), {
        timeout: 2700,
      }),
    ).rejects.toMatchObject({ name: "TimeoutError" });
    await unlink(join(folder, "candidates"));
    const input = reopened.getByRole("textbox");
    await input.fill("增加计时功能");
    await input.press("Enter");
    await expect(progress).toHaveAttribute("value", "10", { timeout: 8000 });
    await expect(
      reopened.getByText("无法准备应用目录，请检查本地存储后重试。"),
    ).toHaveCount(0);
    expect((await snapshot()).activeJob?.id).toBe(jobId);
  } finally {
    worker.kill("SIGTERM");
    expect(await exited).toEqual([0, null]);
  }
});

test("B5 缺少密钥时工作台仅显示停止原因，不暴露候选文件", async ({ page }) => {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("缺少隔离测试库");
  const cwd = dirname(fileURLToPath(url));
  // The isolated Worker needs runtime metadata, never the developer's .env.local.
  for (const name of ["templates", "node_modules", "package-lock.json"])
    await symlink(resolve(name), join(cwd, name));
  await page.goto("/");
  await expect(page.getByText("暂无应用")).toBeVisible();
  await page.getByRole("textbox").fill("做一个记账应用");
  await page.getByRole("button", { name: "开始创建" }).click();
  await expect(page.getByRole("progressbar")).toHaveAttribute("value", "0");
  const worker = spawn(
    process.execPath,
    [resolve("out/worker/server/workers/main.js")],
    {
      cwd,
      env: {
        ...process.env,
        MINI_ATOMS_BUILD_MODE: buildMode(),
        MINI_ATOMS_DATA_ROOT: join(cwd, "data"),
        DEEPSEEK_API_KEY: "",
      },
      stdio: "inherit",
    },
  );
  const exited = once(worker, "exit");
  try {
    const reason = page.getByText("平台尚未配置生成服务，请联系管理员。");
    await expect(reason).toBeVisible({ timeout: 10000 });
    await page.reload();
    await expect(reason).toBeVisible();
    await expect(page.locator("iframe")).toHaveCount(0);
    await expect(page.getByRole("textbox")).toBeEnabled();
    await expect(page.getByRole("main")).not.toContainText("DEEPSEEK_API_KEY");
  } finally {
    worker.kill("SIGTERM");
    expect(await exited).toEqual([0, null]);
  }
});

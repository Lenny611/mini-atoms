import { test, expect } from "@playwright/test";

test("接口未接通时可重试，重复提交仅发一次请求且保留输入", async ({ page }) => {
  const initial = page.waitForResponse((r) =>
    r.url().endsWith("/api/projects"),
  );
  await page.goto("/");
  const response = await initial;
  test.skip(response.status() !== 404, "仅在项目接口尚未实现时运行");
  await expect(page.getByText("应用列表加载失败")).toBeVisible();
  await page.screenshot({ path: "test-results/home.png" });
  const retry = page.waitForResponse((r) => r.url().endsWith("/api/projects"));
  await page.getByRole("button", { name: "重试" }).click();
  await retry;
  const input = page.getByRole("textbox");
  await input.fill("个人记账");
  let count = 0;
  page.on("request", (req) => {
    if (req.method() === "POST" && req.url().endsWith("/api/projects")) count++;
  });
  await page
    .getByRole("main")
    .getByRole("button")
    .evaluate((button) => {
      (button as HTMLButtonElement).click();
      (button as HTMLButtonElement).click();
    });
  await expect(
    page.getByRole("alert").filter({ hasText: "未能创建应用" }),
  ).toBeVisible();
  await expect(input).toHaveValue("个人记账");
  expect(count).toBe(1);
  const resubmitted = page.waitForResponse(
    (r) => r.request().method() === "POST" && r.url().endsWith("/api/projects"),
  );
  await input.press("Enter");
  await resubmitted;
  await expect(input).toBeEditable();
  await expect(input).toHaveValue("个人记账");
  await expect(page).toHaveURL("/");
  expect(count).toBe(2);
});

test("断网提交明确失败，恢复网络后不自动重发", async ({ page, context }) => {
  const initial = page.waitForResponse((r) =>
    r.url().endsWith("/api/projects"),
  );
  await page.goto("/");
  test.skip((await initial).status() !== 404, "仅在项目接口尚未实现时运行");
  const input = page.getByRole("textbox");
  await input.fill("创建记账应用");
  await context.setOffline(true);
  await page.waitForFunction(() => !navigator.onLine);
  await input.press("Enter");
  await expect(page.getByText("未能创建应用，请稍后重试。")).toBeVisible({
    timeout: 2500,
  });
  await expect(input).toHaveValue("创建记账应用");
  await expect(input).toBeEditable();
  const posts: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && request.url().endsWith("/api/projects"))
      posts.push(request.url());
  });
  const refreshed = page.waitForResponse(
    (r) => r.url().endsWith("/api/projects"),
    { timeout: 5000 },
  );
  await context.setOffline(false);
  await refreshed;
  expect(posts).toHaveLength(0);
});

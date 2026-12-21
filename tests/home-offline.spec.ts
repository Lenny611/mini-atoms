import { test, expect } from "@playwright/test";

test("断网提交保留输入，恢复网络后仅手动重试才创建应用", async ({
  page,
  context,
}) => {
  await page.goto("/");
  await expect(page.getByText("暂无应用")).toBeVisible();
  const input = page.getByRole("textbox");
  const prompt = "创建记账应用";
  await input.fill(prompt);
  await context.setOffline(true);
  await page.waitForFunction(() => !navigator.onLine);
  await input.press("Enter");
  await expect(page.getByText("未能创建应用，请稍后重试。")).toBeVisible({
    timeout: 2500,
  });
  await expect(input).toHaveValue(prompt);
  await expect(input).toBeEditable();
  const posts: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && request.url().endsWith("/api/projects"))
      posts.push(request.url());
  });
  const refreshed = page.waitForResponse(
    (r) => r.request().method() === "GET" && r.url().endsWith("/api/projects"),
  );
  await context.setOffline(false);
  expect((await refreshed).status()).toBe(200);
  await expect(input).toHaveValue(prompt);
  await expect(input).toBeEditable();
  expect(posts).toHaveLength(0);

  await input.press("Enter");
  await expect(page.getByRole("log")).toContainText(prompt);
  expect(posts).toHaveLength(1);
});

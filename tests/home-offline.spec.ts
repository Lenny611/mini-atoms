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
});

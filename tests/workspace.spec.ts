import { expect, test } from "@playwright/test";

test("工作台无可用项目时可以重试、刷新和返回首页", async ({ page }) => {
  const path = "/api/projects/unknown";
  const submits: string[] = [];
  page.on("request", (r) => {
    if (r.method() === "POST" && r.url().includes(path)) submits.push(r.url());
  });
  const projectResponse = () =>
    page.waitForResponse((r) => r.url().endsWith(path), { timeout: 10000 });
  const initial = projectResponse();
  await page.goto("/workspace/unknown");
  const response = await initial;
  expect(response.status()).toBe(404);
  // A fresh browser must use the same guest for the sidebar and workspace.
  const cookie = await response.request().headerValue("cookie");
  expect(cookie?.includes("mini-atoms-guest=")).toBe(true);
  const retry = page.getByRole("button", { name: /重试/ });
  const preview = page.getByRole("region", { name: "应用预览" });
  await expect(retry).toBeVisible();
  await expect(preview).toBeVisible();
  await expect(preview.locator("iframe")).toHaveCount(0);
  await expect(
    preview.getByRole("button", { name: "刷新预览" }),
  ).toBeDisabled();
  await expect(page.getByRole("textbox")).toBeDisabled();
  await page.screenshot({ path: "test-results/workspace.png" });
  const second = projectResponse();
  await retry.click();
  await second;
  await expect(retry).toBeVisible();
  await page.reload();
  await expect(retry).toBeVisible();
  expect(submits).toHaveLength(0);
  await page.getByRole("link", { name: /返回/ }).click();
  await expect(page).toHaveURL("/");
});

import { test, expect } from "@playwright/test";

test("游客首页与需求输入", async ({ page }) => {
  const posts: string[] = [];
  page.on("request", (req) => {
    if (req.method() === "POST" && req.url().endsWith("/api/projects"))
      posts.push(req.url());
  });
  await page.goto("/");
  await expect(page.getByText("游客")).toBeVisible();
  await expect(
    page.getByRole("navigation", { name: "我的应用" }),
  ).toBeVisible();
  const input = page.getByRole("textbox");
  const send = page.getByRole("main").getByRole("button");
  await input.fill("   ");
  await expect(send).toBeDisabled();
  await input.press("Enter");
  await input.fill("个人记账");
  await input.dispatchEvent("keydown", { key: "Enter", isComposing: true });
  await input.press("Shift+Enter");
  await expect(input).toHaveValue("个人记账\n");
  await expect(send).toBeEnabled();
  expect(posts).toHaveLength(0);
});

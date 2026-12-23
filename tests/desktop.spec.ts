import { expect, test } from "@playwright/test";

for (const [width, height] of [
  [1280, 720],
  [1440, 900],
  [1920, 1080],
]) {
  test(`桌面布局与键盘返回 ${width}×${height}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const checkViewport = async () => {
      const size = await page.evaluate(() => [
        document.documentElement.scrollWidth,
        document.documentElement.scrollHeight,
      ]);
      expect(size).toEqual([width, height]);
    };
    await page.goto("/");
    await expect(page.getByText("游客")).toBeVisible();
    await expect(page.getByText("暂无应用")).toBeVisible();
    const form = page
      .getByRole("main")
      .locator("form")
      .filter({ has: page.getByRole("textbox") });
    const box = await form.boundingBox();
    const main = await page.getByRole("main").boundingBox();
    const sidebar = await page.getByRole("complementary").boundingBox();
    if (!box || !sidebar || !main) throw new Error("首页输入框或侧栏不可见");
    expect(
      Math.abs(box.x + box.width / 2 - (width + sidebar.width) / 2),
    ).toBeLessThan(2);
    const title = page.getByRole("heading", { level: 1 });
    await expect(title).toHaveText("把想法变成应用");
    const heading = await title.boundingBox();
    const first = await page
      .getByRole("button", { name: /待办清单/ })
      .boundingBox();
    const last = await page
      .getByRole("button", { name: /学习计划/ })
      .boundingBox();
    if (!heading || !first || !last) throw new Error("首页标题或示例不可见");
    expect(heading.y).toBeGreaterThanOrEqual(main.y);
    expect(heading.y + heading.height).toBeLessThan(box.y);
    expect(first.y).toBeGreaterThan(box.y + box.height);
    expect(first.y).toBe(last.y);
    expect(first.x + first.width).toBeLessThan(last.x);
    expect(last.y + last.height).toBeLessThanOrEqual(height);
    await checkViewport();

    await page.goto("/workspace/unknown");
    const back = page.getByRole("link", { name: "返回首页" });
    await expect(back).toBeVisible();
    const panel = await page
      .getByRole("region", { name: "应用预览" })
      .boundingBox();
    const prompt = await form.boundingBox();
    if (!panel || !prompt) throw new Error("工作台预览区或输入框不可见");
    expect(panel.x).toBeGreaterThan(prompt.x + prompt.width);
    expect(panel.width).toBeGreaterThanOrEqual(600);
    expect(panel.width).toBeGreaterThan((width - sidebar.width) * 0.6);
    expect(height - prompt.y - prompt.height).toBeLessThan(32);
    await checkViewport();
    await back.focus();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL("/");
    expect(errors).toEqual([]);
  });
}

for (const width of [390, 1024]) {
  test(`U1 窄屏导航、帮助和键盘焦点 ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await page.goto("/");
    const menu = page.getByRole("button", { name: "打开导航" });
    const list = page.getByRole("navigation", { name: "我的应用" });
    await expect(list).toBeHidden();
    await menu.click();
    await expect(list.getByText("暂无应用")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(list).toBeHidden();
    await expect(menu).toBeFocused();
    const help = page.getByRole("button", { name: "使用帮助" });
    await help.click();
    const dialog = page.getByRole("dialog", { name: "使用帮助" });
    await expect(dialog).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(help).toBeFocused();
    await expect(page.getByRole("textbox")).toBeVisible();
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBe(width);
  });
}

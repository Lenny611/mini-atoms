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

test("B2.1–B2.3 游客首次创建后可刷新、从首页重开，其他游客无法访问", async ({
  page,
  browser,
}) => {
  await page.goto("/");
  await expect(page.getByText("暂无应用")).toBeVisible();
  await page.screenshot({ path: "test-results/home.png" });
  const prompt = "记录支出并显示合计";
  const posts: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && request.url().includes("/api/projects"))
      posts.push(request.url());
  });
  await page.getByRole("textbox").fill(prompt);
  const accepted = page.waitForResponse(
    (r) => r.request().method() === "POST" && r.url().endsWith("/api/projects"),
  );
  await page.getByRole("button", { name: "发送" }).evaluate((button) => {
    (button as HTMLButtonElement).click();
    (button as HTMLButtonElement).click();
  });
  const response = await accepted;
  expect(response.status()).toBe(202);
  const {
    data: { projectId, jobId },
  } = await response.json();
  const path = "/workspace/" + projectId;
  const checkWorkspace = async () => {
    await expect(page).toHaveURL(path);
    await expect(page.getByRole("log").getByText(prompt)).toHaveCount(1);
    await expect(
      page.getByRole("progressbar", { name: "生成进度" }),
    ).toHaveAttribute("value", "0");
    await expect(page.getByRole("textbox")).toBeDisabled();
    await expect(
      page.getByRole("region", { name: "应用预览" }).locator("iframe"),
    ).toHaveCount(0);
  };
  await checkWorkspace();
  await page.screenshot({ path: "test-results/b2-workspace.png" });
  const restored = page.waitForResponse((r) =>
    r.url().endsWith("/api/projects/" + projectId),
  );
  await page.reload();
  await checkWorkspace();
  const snapshot = await (await restored).json();
  expect(snapshot.data.activeJob.id).toBe(jobId);

  await page.getByRole("link", { name: "返回首页" }).click();
  const projects = page
    .getByRole("navigation", { name: "我的应用" })
    .getByRole("link");
  await expect(projects).toHaveCount(1);
  await expect(projects).toHaveAttribute("href", path);
  await projects.click();
  await checkWorkspace();
  expect(posts).toHaveLength(1);

  const other = await browser.newPage();
  try {
    await other.goto(new URL("/", page.url()).href);
    await expect(other.getByText("暂无应用")).toBeVisible();
    await other.goto(page.url());
    await expect(other.getByText("项目加载失败")).toBeVisible();
    await expect(other.getByText(prompt)).toHaveCount(0);
    await expect(other.getByRole("textbox")).toBeDisabled();
  } finally {
    await other.close();
  }
});

import { expect, test, type Page, type Request } from "@playwright/test";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { writeFile, readFile, unlink } from "node:fs/promises";
import { createDatabase } from "../src/server/lib/prisma";
import { projectFiles } from "../src/server/lib/project-files";
import { claimNextJob } from "../src/server/services/job.service";
import {
  ModelOutputError,
  MODEL_PROTOCOLS,
} from "../src/server/agent/protocol";
import { runNextJob } from "../src/server/workers/generation";
import { generateTasks } from "../src/server/agent/generate";
import { persistPlan } from "../src/server/agent/planning";
import { prepareCandidate, readSources } from "../src/server/agent/files";
import { verifyAndPublish } from "../src/server/agent/verify";

// Exercise the post-generation boundary with real source in the isolated test DB.
const ledger = `import {useState} from "react";
import {storage} from "./storage";
export default function App(){
  const [rows,setRows]=useState<[string,number][]>(()=>JSON.parse(storage.getItem("rows")??"[]"));
  const total=(name?:string)=>rows.reduce((s,[k,n])=>!name||name===k?s+n:s,0);
  return <form onSubmit={e=>{
    e.preventDefault();
    const data=new FormData(e.currentTarget);
    const next:[string,number][]=[...rows,[String(data.get("name")),Number(data.get("amount"))]];
    storage.setItem("rows",JSON.stringify(next)); setRows(next);
  }}>
    <input name="name"/><input name="amount" type="number"/>
    <button>记账</button><output>合计 {total()}</output>
  </form>
}`;

function failPreviewLoads(page: Page) {
  return page.route(
    "**/preview/**/index.html",
    (route) =>
      route.fulfill({
        contentType: "text/html",
        body: '<script>parent.postMessage({type:"mini-atoms:error"},"*")</script>',
      }),
    { times: 2 },
  );
}

async function checkPreviewToolbar(page: Page) {
  const mobile = page.getByRole("button", { name: "手机预览" });
  const desktop = page.getByRole("button", { name: "桌面预览" });
  const refresh = page.getByRole("button", { name: "刷新预览" });
  const frame = page.locator('iframe[title="应用预览"]');
  const app = frame.contentFrame();
  const field = app.locator("[name=name]");
  const posts: string[] = [];
  const record = (req: Request) => {
    if (req.method() === "POST") posts.push(req.url());
  };
  page.on("request", record);
  await field.fill("未提交的备注");
  await mobile.focus();
  await page.keyboard.press("Enter");
  await expect(mobile).toHaveAttribute("aria-pressed", "true");
  for (const width of [1024, 390, 1440]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    await expect(frame).toBeInViewport({ ratio: 1 });
    const previewWidth = await frame.evaluate((el) => el.clientWidth);
    if (width === 390) {
      expect(previewWidth).toBeLessThan(390);
      expect(previewWidth).toBeGreaterThan(350);
    } else expect(previewWidth).toBe(390);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBe(width);
    await expect(field).toHaveValue("未提交的备注");
  }
  await desktop.focus();
  await page.keyboard.press("Space");
  await expect(desktop).toHaveAttribute("aria-pressed", "true");
  await expect
    .poll(() => frame.evaluate((el) => el.clientWidth))
    .toBeGreaterThan(390);
  await expect(field).toHaveValue("未提交的备注");

  const pattern = "**/preview/**/index.html";
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(
    pattern,
    async (route) => {
      await gate;
      await route.continue();
    },
    { times: 1 },
  );
  try {
    await refresh.click();
    await expect(page.locator("iframe")).toHaveCount(2);
    await expect(refresh).toBeDisabled();
    await field.fill("刷新期间旧版可操作");
  } finally {
    release();
  }
  await expect(refresh).toBeEnabled();
  await expect(page.locator("iframe")).toHaveCount(1);
  await expect(field).toHaveValue("");
  await expect(app.locator("output")).toHaveText("合计 20");

  // Both attempts fail. The working frame must survive without a rollback.
  await field.fill("保留原内容");
  await failPreviewLoads(page);
  await refresh.click();
  await expect(
    page.getByRole("region", { name: "应用预览" }).getByRole("alert"),
  ).toBeVisible();
  await expect(refresh).toBeEnabled();
  await expect(field).toHaveValue("保留原内容");
  await expect(page.locator("iframe")).toHaveCount(1);
  page.off("request", record);
  expect(posts).toEqual([]);
}

test("B6/G4/C4/R3 分任务生成与恢复、单端口表单、版本升级、存储隔离和挂载失败恢复", async ({
  page,
  context,
  request,
  baseURL,
}) => {
  test.setTimeout(120000);
  const root = dirname(fileURLToPath(process.env.DATABASE_URL!));
  const db = createDatabase();
  const files = projectFiles(root);
  const prepare = async (
    source: string | undefined,
    base = resolve("templates/react"),
  ) => {
    const job = await claimNextJob(db);
    if (!job) throw new Error("缺少待执行任务");
    const candidate = await files.candidateDirectory(job.projectId, job.id);
    await prepareCandidate(base, candidate);
    if (source) await writeFile(join(candidate, "src/App.tsx"), source);
    return {
      projectId: job.projectId,
      jobId: job.id,
      baseVersionId: job.baseVersionId,
      framework: "react",
      prompt: "记账",
      candidate,
    };
  };
  try {
    await page.goto("/");
    await page.getByRole("textbox").fill("做一个记账应用");
    await page.getByRole("button", { name: "开始创建" }).click();
    await expect(page.getByRole("progressbar")).toHaveAttribute("value", "0");
    await page.close();
    const task = await prepare(ledger);
    const p = await context.newPage();
    const path = "/workspace/" + task.projectId;
    await p.goto(path);
    const bar = p.getByRole("progressbar");
    await expect(bar).toHaveAttribute("value", "5");
    await expect(p.locator("iframe")).toHaveCount(0);
    const original = "记录支出并查看合计";
    const first = await verifyAndPublish(
      db,
      {
        ...task,
        delivery: {
          scope: original,
          simplified: [],
          deferred: [],
          limitations: [],
        },
      },
      root,
    );
    await expect(bar).toHaveAttribute("value", "100", { timeout: 12000 });
    await expect(p.getByRole("article")).toContainText(original);
    const url = "/preview/" + task.projectId + "/" + first.id + "/";
    const html = await context.request.get(url + "index.html");
    expect(html.status()).toBe(200);
    expect(html.headers()["content-security-policy"]).toContain(
      "form-action 'none'",
    );
    const script = (await html.text()).match(
      /src="\.\/(assets\/[^"]+\.js)"/,
    )![1];
    expect((await request.get(url + script)).status()).toBe(404);
    expect((await request.get(url + "index.html")).status()).toBe(404);
    for (const file of [
      "src/App.tsx",
      "assets/%2e%2e%2findex.html",
      "package.json",
    ])
      expect((await context.request.get(url + file)).status()).toBe(404);
    expect(
      (
        await context.request.get(
          url.replace(first.id, task.jobId) + "index.html",
        )
      ).status(),
    ).toBe(404);
    const preview = (page: typeof p) =>
      page.frameLocator('iframe[title="应用预览"]');
    const add = async (
      page: typeof p,
      name: string,
      amount: string,
      sum: number,
    ) => {
      const frame = preview(page);
      await frame.locator("[name=name]").fill(name);
      await frame.locator("[name=amount]").fill(amount);
      await frame.getByRole("button").click();
      await expect(frame.locator("output")).toHaveText("合计 " + sum);
    };
    await add(p, "餐饮", "12", 12);
    await add(p, "交通", "8", 20);
    await p.screenshot({ path: "test-results/u4-workspace.png" });
    await p.setViewportSize({ width: 390, height: 844 });
    await p.screenshot({ path: "test-results/u4-mobile.png" });
    await p.setViewportSize({ width: 1440, height: 900 });
    await checkPreviewToolbar(p);
    await p.evaluate(async () => {
      const unrelated = document.createElement("iframe");
      unrelated.sandbox.add("allow-scripts");
      unrelated.srcdoc =
        '<script>parent.postMessage({type:"mini-atoms:storage:write",key:"rows",value:"[]"},"*")</script>';
      await new Promise<void>((resolve) => {
        unrelated.onload = () => resolve();
        document.body.append(unrelated);
      });
      unrelated.remove();
    });
    await p.reload();
    await expect(preview(p).locator("output")).toHaveText("合计 20");
    const categories = Array.from({ length: 32 }, (_, i) => `分类 ${i + 1}`);
    await p
      .getByRole("textbox")
      .fill(["增加按类别统计", ...categories].join("\n"));
    await p.getByRole("textbox").press("Enter");
    await expect(bar).toHaveAttribute("value", "0");
    const edit = await prepare(undefined, first.sourcePath);
    const scope = { ...edit, dataRoot: root };
    const sources = await readSources(edit.candidate);
    const app = "src/App.tsx";
    const css = "src/styles.css";
    const delivery = {
      scope: "按餐饮和交通分别汇总",
      simplified: ["分类统计采用文字合计"],
      deferred: ["导出账单"],
      limitations: ["当前模板不支持云端同步"],
    };
    await persistPlan(
      db,
      scope,
      {
        delivery,
        spec: {
          goal: "增加按类别统计",
          interfaces: "保留 rows 数据结构",
          design: "突出分类汇总",
        },
        tasks: [
          {
            id: "T1",
            goal: "展示分类汇总",
            acceptance: ["餐饮和交通分别合计"],
            dependencies: [],
            files: [{ path: app, action: "modify", description: "分类金额" }],
          },
          {
            id: "T2",
            goal: "突出分类汇总",
            acceptance: ["分类合计加粗"],
            dependencies: [app],
            files: [{ path: css, action: "modify", description: "汇总样式" }],
          },
        ],
      },
      sources,
    );
    const next = await context.newPage();
    const frame = preview(next);
    const progress = next.getByRole("progressbar");
    const where = { projectId: task.projectId };
    // Supply only the source delivery. Production code handles claim, checks,
    // candidate writes, task transitions, progress and final publication.
    const attempts: string[] = [];
    const generated = await generateTasks(
      db,
      scope,
      async ({ taskId }, write, state) => {
        attempts.push(taskId);
        if (taskId === "T1") {
          await expect(bar).toHaveAttribute("value", "40", { timeout: 10000 });
          await expect(p.getByText("正在生成 1/2")).toBeVisible();
          await p.close();
          await write({
            files: [
              {
                path: app,
                content: sources[app].replace(
                  "</form>",
                  '<p>餐饮 {total("餐饮")} 交通 {total("交通")}</p></form>',
                ),
              },
            ],
          });
          return;
        }
        expect(taskId).toBe("T2");
        if (!state.recovered) throw new ModelOutputError("空", "EMPTY_OUTPUT");
        await next.goto(path);
        await expect(progress).toHaveAttribute("value", "55");
        await expect(next.getByText("正在生成 2/2")).toBeVisible();
        await next.reload();
        await expect(progress).toHaveAttribute("value", "55");
        await expect(next.locator("iframe")).toHaveAttribute(
          "src",
          url + "index.html",
        );
        await expect(next.getByRole("article")).toContainText(original);
        await expect(next.getByRole("log")).not.toContainText(delivery.scope);
        await add(next, "交通", "5", 25);
        await expect(frame.locator("p")).toHaveCount(0);
        await expect(next.getByRole("main").getByRole("alert")).toHaveCount(0);
        expect(await db.version.count({ where })).toBe(1);
        expect(
          await db.message.count({ where: { ...where, role: "assistant" } }),
        ).toBe(1);
        const details = await context.request.get(
          "/api/projects/" + task.projectId,
        );
        expect((await details.json()).data.activeJob).toMatchObject({
          id: edit.jobId,
          progress: 55,
        });
        await write({
          files: [
            {
              path: css,
              content: sources[css] + "\nform p {font-weight: 700;}",
            },
          ],
        });
      },
    );
    expect(attempts).toEqual(["T1", "T2", "T2"]);
    expect(generated).toBe(true);
    await expect(progress).toHaveAttribute("value", "70");
    const log = next.getByRole("log");
    await expect
      .poll(() => log.evaluate((el) => el.scrollTop))
      .toBeGreaterThan(50);
    await log.evaluate((el) => el.scrollTo(0, 0));
    const history = next.getByRole("button", { name: "版本记录" });
    const dialog = next.getByRole("dialog", { name: "版本记录" });
    const rows = dialog.getByRole("listitem");
    const mounted = rows.filter({ hasText: "正在查看" });
    const published = rows.filter({ hasText: "已发布" });
    // Hold only the next preview navigation so we can inspect the mount boundary.
    let resume!: () => void;
    const gate = new Promise<void>((resolve) => {
      resume = resolve;
    });
    await next.route(
      "**/preview/**/index.html",
      async (route) => {
        await gate;
        await route.continue();
      },
      { times: 1 },
    );
    const second = await verifyAndPublish(db, { ...edit, delivery }, root);
    try {
      await expect(next.getByText("正在加载新版本…")).toBeVisible({
        timeout: 10000,
      });
      await expect(next.getByText("100%", { exact: true })).toHaveCount(0);
      await expect(
        next.getByRole("button", { name: "刷新预览" }),
      ).toBeDisabled();
      await expect(next.getByRole("article")).toHaveCount(1);
      await expect(next.getByRole("log")).not.toContainText(delivery.scope);
      await expect(frame.locator("output")).toHaveText("合计 25");
      await history.click();
      await expect(dialog).toContainText(original);
      await expect(rows).toHaveText([/V2/, /V1/]);
      await expect(mounted).toContainText("V1");
      await expect(published).toContainText("V2");
      await next.keyboard.press("Escape");
    } finally {
      resume();
    }
    await expect(progress).toHaveAttribute("value", "100", { timeout: 10000 });
    await expect(next.locator("iframe")).toHaveAttribute(
      "src",
      "/preview/" + task.projectId + "/" + second.id + "/index.html",
    );
    async function checkDelivery(view: typeof next) {
      const articles = view.getByRole("article");
      await expect(articles).toHaveCount(2);
      await expect(articles.first()).toContainText(original);
      const latest = articles.last();
      for (const text of [
        delivery.scope,
        ...delivery.simplified,
        ...delivery.deferred,
        ...delivery.limitations,
        "版本 2",
      ])
        await expect(latest).toContainText(text);
      await expect(latest).not.toContainText("保留 rows 数据结构");
    }
    await checkDelivery(next);
    expect(await log.evaluate((el) => el.scrollTop)).toBe(0);
    await frame.locator("[name=name]").fill("保留未提交内容");
    await history.click();
    await expect(rows).toHaveText([/V2/, /V1/]);
    await expect(mounted).toContainText("V2");
    await expect(published).toContainText("V2");
    await expect(dialog.locator("time")).toHaveCount(2);
    await expect(dialog).toContainText(delivery.scope);
    await expect(dialog).toContainText(original);
    await next.keyboard.press("Escape");
    await expect(frame.locator("[name=name]")).toHaveValue("保留未提交内容");
    await expect(frame.locator("p")).toHaveText("餐饮 12 交通 13");
    await expect(frame.locator("p")).toHaveCSS("font-weight", "700");
    await add(next, "餐饮", "1", 26);
    await expect(frame.locator("p")).toHaveText("餐饮 13 交通 13");
    expect(await db.version.count({ where })).toBe(2);
    expect(await db.message.count({ where: { ...where, role: "user" } })).toBe(
      2,
    );
    expect(
      await db.message.count({ where: { ...where, role: "assistant" } }),
    ).toBe(2);
    expect(await readFile(join(first.sourcePath, "src/App.tsx"), "utf8")).toBe(
      ledger,
    );
    expect(await db.job.count({ where: { projectId: task.projectId } })).toBe(
      2,
    );
    expect(
      next
        .frames()
        .filter((f) => f.parentFrame())
        .every((f) => f.url().startsWith(baseURL + "/preview/")),
    ).toBe(true);
    await next.close();
    const reopened = await context.newPage();
    await reopened.goto(path);
    const sum = reopened
      .frameLocator('iframe[title="应用预览"]')
      .locator("output");
    await expect(sum).toHaveText("合计 26");
    await checkDelivery(reopened);
    await reopened.reload();
    await expect(sum).toHaveText("合计 26");
    await checkDelivery(reopened);
    await reopened.goto("/");
    await reopened.getByRole("textbox").fill("另一个记账本");
    await reopened.getByRole("button", { name: "开始创建" }).click();
    await expect(reopened.getByRole("progressbar")).toHaveAttribute(
      "value",
      "0",
    );
    const other = await prepare(ledger);
    const independent = await verifyAndPublish(db, other, root);
    await expect(sum).toHaveText("合计 0", { timeout: 10000 });
    await expect(reopened.getByRole("log")).not.toContainText("增加按类别统计");
    // Unlike a manual refresh, an unusable new release must be reported.
    const oldInput = preview(reopened).locator("[name=name]");
    await oldInput.fill("未保存的账目");
    await reopened.getByRole("textbox").fill("调整记账页面");
    await reopened.getByRole("textbox").press("Enter");
    await expect(reopened.getByRole("progressbar")).toHaveAttribute(
      "value",
      "0",
    );
    const upgrade = await prepare(ledger, independent.sourcePath);
    await failPreviewLoads(reopened);
    await verifyAndPublish(db, upgrade, root);
    await expect(reopened.getByText(/已恢复上一可用版本/).first()).toBeVisible({
      timeout: 10000,
    });
    await expect(oldInput).toHaveValue("未保存的账目");
    await oldInput.fill("仍可编辑");
    await expect(
      reopened.getByRole("button", { name: "刷新预览" }),
    ).toBeEnabled();
    const projects = reopened.getByRole("navigation", { name: "我的应用" });
    const selected = projects.locator('a[aria-current="page"]');
    const secondPath = "/workspace/" + other.projectId;
    await expect(selected).toHaveAttribute("href", secondPath);
    await reopened.getByRole("textbox").fill("第二个项目的草稿");
    await projects.locator(`a[href="${path}"]`).click();
    await expect(selected).toHaveAttribute("href", path);
    await expect(reopened.getByRole("textbox")).toHaveValue("");
    await expect(sum).toHaveText("合计 26");
    await checkDelivery(reopened);
    await reopened.goBack();
    await expect(selected).toHaveAttribute("href", secondPath);
    await expect(sum).toHaveText("合计 0");
    await reopened.goForward();
    await expect(selected).toHaveAttribute("href", path);
    await expect(sum).toHaveText("合计 26");
    // Simulate damage after publication, never replace a healthy iframe with it.
    const html2 = await readFile(join(second.distPath, "index.html"), "utf8");
    const entry = html2.match(/src="\.\/(assets\/[^"]+\.js)"/)![1];
    await unlink(join(second.distPath, entry));
    await writeFile(
      join(second.distPath, entry),
      'parent.postMessage({type:"mini-atoms:error"},"*")',
    );
    await reopened.goto(path);
    await expect(sum).toHaveText("合计 26", { timeout: 10000 });
    await expect(
      reopened.getByText(/已恢复上一可用版本/).first(),
    ).toBeVisible();
    await reopened.reload();
    await expect(sum).toHaveText("合计 26");
    await expect(reopened.getByRole("progressbar")).toHaveCount(0);
    await expect(reopened.getByRole("log")).not.toContainText(delivery.scope);
    await expect(reopened.getByRole("log")).not.toContainText("版本 2");
    await expect(reopened.getByRole("log")).toContainText(original);
    await expect(reopened.getByRole("log")).toContainText("版本 1");
    await reopened.getByRole("button", { name: "版本记录" }).click();
    const recovered = reopened.getByRole("dialog", { name: "版本记录" });
    await expect(recovered).toContainText(original);
    await expect(recovered.getByRole("listitem")).toHaveText([/V1/]);
    await expect(recovered).toContainText("已发布");
    await expect(recovered).toContainText("正在查看");
    await reopened.keyboard.press("Escape");

    // A silent first launch should time out twice, then clear the pointer.
    const independentHtml = await readFile(
      join(independent.distPath, "index.html"),
      "utf8",
    );
    const silent = independentHtml.match(/src="\.\/(assets\/[^"]+\.js)"/)![1];
    await unlink(join(independent.distPath, silent));
    await writeFile(join(independent.distPath, silent), "void 0");
    await reopened.goto("/workspace/" + other.projectId);
    await expect(
      reopened.getByText("应用预览无法启动，请重试。").first(),
    ).toBeVisible({ timeout: 40000 });
    await expect(reopened.locator("iframe")).toHaveCount(0);
    await reopened.reload();
    await expect(reopened.getByText("应用生成后将在这里显示")).toBeVisible();
    await expect(reopened.getByRole("progressbar")).toHaveCount(0);
  } finally {
    await db.$disconnect();
  }
});

test("V3 规划纠正期间和 R3 恢复耗尽或额度用完后，工作台保留可交互的原版本", async ({
  page,
}) => {
  test.setTimeout(90000);
  const root = dirname(fileURLToPath(process.env.DATABASE_URL!));
  const db = createDatabase();
  const bar = page.getByRole("progressbar");
  const textbox = page.getByRole("textbox");
  const env = process.env;
  const fetch = globalThis.fetch;
  try {
    await page.goto("/");
    await textbox.fill("做一个记账应用");
    await page.getByRole("button", { name: "开始创建" }).click();
    await expect(bar).toHaveAttribute("value", "0");
    const job = await claimNextJob(db);
    if (!job) throw new Error("缺少待执行任务");
    const where = { projectId: job.projectId };
    const candidate = await projectFiles(root).candidateDirectory(
      job.projectId,
      job.id,
    );
    await prepareCandidate(resolve("templates/react"), candidate);
    await writeFile(join(candidate, "src/App.tsx"), ledger);
    const first = await verifyAndPublish(
      db,
      {
        ...where,
        jobId: job.id,
        candidate,
        baseVersionId: job.baseVersionId,
        framework: "react",
      },
      root,
    );
    await expect(bar).toHaveAttribute("value", "100", { timeout: 12000 });

    // Each call costs 100. The last edit runs out immediately after the
    // first empty output, so the worker must not issue a recovery request.
    process.env = {
      ...env,
      DEEPSEEK_API_KEY: "offline",
      PROJECT_TOKEN_LIMIT: "800",
      MODEL_MAX_RETRIES: "2",
    };
    const example = MODEL_PROTOCOLS.taskPlan;
    const plan = example.slice(example.indexOf("{"));
    const frame = page.frameLocator('iframe[title="应用预览"]');
    // Hold the second planning response while reloading the old preview.
    const badPlan = plan.replace('"action":"modify"', '"action":"create"');
    let attempts = 0;
    let resume!: () => void;
    const gate = new Promise<void>((resolve) => {
      resume = resolve;
    });
    globalThis.fetch = async () => {
      if (++attempts === 2) await gate;
      return Response.json({
        choices: [
          {
            finish_reason: "stop",
            message: { role: "assistant", content: badPlan },
          },
        ],
        usage: { total_tokens: 100 },
      });
    };
    await textbox.fill("给记账应用添加分类");
    await textbox.press("Enter");
    await expect(bar).toHaveAttribute("value", "0");
    const processing = runNextJob(db, root);
    try {
      await expect.poll(() => attempts).toBe(2);
      await expect(bar).toHaveAttribute("value", "20");
      await page.reload();
      await expect(bar).toHaveAttribute("value", "20");
      await expect(page.getByRole("main").getByRole("alert")).toHaveCount(0);
      await expect(page.locator("iframe")).toHaveAttribute(
        "src",
        `/preview/${job.projectId}/${first.id}/index.html`,
      );
      await frame.locator("[name=name]").fill("餐饮");
      await frame.locator("[name=amount]").fill("5");
      await frame.getByRole("button").click();
      await expect(frame.locator("output")).toHaveText("合计 5");
    } finally {
      resume();
      await processing;
    }
    expect(attempts).toBe(3);
    await expect(page.getByText(/应用计划未通过文件校验/).first()).toBeVisible({
      timeout: 10000,
    });
    await expect(page.locator("body")).not.toContainText(
      /src\/App|CREATE_EXISTING_FILE/,
    );
    expect(await db.job.count({ where })).toBe(2);
    expect(await db.message.count({ where: { ...where, role: "user" } })).toBe(
      2,
    );
    expect(await db.task.count({ where })).toBe(0);
    expect(await db.version.count({ where })).toBe(1);
    for (const [index, reason] of [/未收到可用代码/, /额度已用完/].entries()) {
      await textbox.fill("增加行星浏览功能");
      await textbox.press("Enter");
      await expect(bar).toHaveAttribute("value", "0");
      let calls = 0;
      globalThis.fetch = async () =>
        Response.json({
          choices: [
            {
              finish_reason: "stop",
              message: {
                role: "assistant",
                content: ++calls === 1 ? plan : " ",
              },
            },
          ],
          usage: { total_tokens: 100 },
        });
      expect(await runNextJob(db, root)).toBe(true);
      expect(calls).toBe(index === 0 ? 3 : 2);
      await expect(page.getByText(reason).first()).toBeVisible({
        timeout: 10000,
      });
      await page.reload();
      await expect(page.locator("iframe")).toHaveAttribute(
        "src",
        `/preview/${job.projectId}/${first.id}/index.html`,
      );
      await frame.locator("[name=name]").fill("交通");
      await frame.locator("[name=amount]").fill("1");
      await frame.getByRole("button").click();
      await expect(frame.locator("output")).toHaveText("合计 " + (index + 6));
      expect(await db.version.count({ where })).toBe(1);
      expect(await db.job.count({ where })).toBe(index + 3);
    }
  } finally {
    process.env = env;
    globalThis.fetch = fetch;
    await db.$disconnect();
  }
});

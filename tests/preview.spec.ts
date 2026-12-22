import { expect, test } from "@playwright/test";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { writeFile, readFile } from "node:fs/promises";
import { createDatabase } from "../src/server/lib/prisma";
import { projectFiles } from "../src/server/lib/project-files";
import { claimNextJob } from "../src/server/services/job.service";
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

test("B6/G4/C4 分任务生成、单端口表单、版本升级、存储隔离和挂载失败恢复", async ({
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
      prompt: "记账",
      candidate,
    };
  };
  try {
    await page.goto("/");
    await page.getByRole("textbox").fill("做一个记账应用");
    await page.getByRole("button", { name: "发送" }).click();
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
    await p.getByRole("textbox").fill("增加按类别统计");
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
    const generated = await generateTasks(
      db,
      scope,
      async ({ taskId }, write) => {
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
    expect(generated).toBe(true);
    await expect(progress).toHaveAttribute("value", "70");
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
      await expect(next.getByRole("article")).toHaveCount(1);
      await expect(next.getByRole("log")).not.toContainText(delivery.scope);
      await expect(frame.locator("output")).toHaveText("合计 25");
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
    await reopened.getByRole("button", { name: "发送" }).click();
    await expect(reopened.getByRole("progressbar")).toHaveAttribute(
      "value",
      "0",
    );
    const other = await prepare(ledger);
    const independent = await verifyAndPublish(db, other, root);
    await expect(sum).toHaveText("合计 0", { timeout: 10000 });
    await expect(reopened.getByRole("log")).not.toContainText("增加按类别统计");
    // Simulate damage after publication, never replace a healthy iframe with it.
    const html2 = await readFile(join(second.distPath, "index.html"), "utf8");
    const entry = html2.match(/src="\.\/(assets\/[^"]+\.js)"/)![1];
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

    // A silent first launch should time out twice, then clear the pointer.
    const independentHtml = await readFile(
      join(independent.distPath, "index.html"),
      "utf8",
    );
    const silent = independentHtml.match(/src="\.\/(assets\/[^"]+\.js)"/)![1];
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

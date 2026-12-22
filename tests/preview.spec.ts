import { expect, test } from "@playwright/test";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { writeFile, readFile } from "node:fs/promises";
import { createDatabase } from "../src/server/lib/prisma";
import { projectFiles } from "../src/server/lib/project-files";
import { claimNextJob } from "../src/server/services/job.service";
import { prepareCandidate } from "../src/server/agent/files";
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

test("B6 单端口表单、版本升级、存储隔离和挂载失败恢复", async ({
  page,
  context,
  request,
  baseURL,
}) => {
  test.setTimeout(120000);
  const root = dirname(fileURLToPath(process.env.DATABASE_URL!));
  const db = createDatabase();
  const files = projectFiles(root);
  const prepare = async (source: string, base = resolve("templates/react")) => {
    const job = await claimNextJob(db);
    if (!job) throw new Error("缺少待执行任务");
    const candidate = await files.candidateDirectory(job.projectId, job.id);
    await prepareCandidate(base, candidate);
    await writeFile(join(candidate, "src/App.tsx"), source);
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
    const first = await verifyAndPublish(db, task, root);
    await expect(bar).toHaveAttribute("value", "100", { timeout: 12000 });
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
    const frame = p.frameLocator('iframe[title="应用预览"]');
    const total = frame.locator("output");
    const add = async (name: string, amount: string, sum: number) => {
      await frame.locator("[name=name]").fill(name);
      await frame.locator("[name=amount]").fill(amount);
      await frame.getByRole("button").click();
      await expect(total).toHaveText("合计 " + sum);
    };
    await add("餐饮", "12", 12);
    await add("交通", "8", 20);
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
    await expect(total).toHaveText("合计 20");
    await p.getByRole("textbox").fill("增加按类别统计");
    await p.getByRole("textbox").press("Enter");
    await expect(bar).toHaveAttribute("value", "0");
    const edit = await prepare(
      ledger.replace(
        "</form>",
        '<p>餐饮 {total("餐饮")} 交通 {total("交通")}</p></form>',
      ),
      first.sourcePath,
    );
    await p.reload();
    await add("交通", "5", 25);
    const second = await verifyAndPublish(db, edit, root);
    await expect(frame.locator("p")).toHaveText("餐饮 12 交通 13", {
      timeout: 10000,
    });
    await add("餐饮", "1", 26);
    await expect(frame.locator("p")).toHaveText("餐饮 13 交通 13");
    expect(await readFile(join(first.sourcePath, "src/App.tsx"), "utf8")).toBe(
      ledger,
    );
    expect(await db.job.count({ where: { projectId: task.projectId } })).toBe(
      2,
    );
    expect(
      p
        .frames()
        .filter((f) => f.parentFrame())
        .every((f) => f.url().startsWith(baseURL + "/preview/")),
    ).toBe(true);
    await p.close();
    const reopened = await context.newPage();
    await reopened.goto(path);
    const sum = reopened
      .frameLocator('iframe[title="应用预览"]')
      .locator("output");
    await expect(sum).toHaveText("合计 26");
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

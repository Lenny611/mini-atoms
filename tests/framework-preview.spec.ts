import { expect, test } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { FRAMEWORKS } from "../src/server/lib/framework";
import { createDatabase } from "../src/server/lib/prisma";
import { runNextJob } from "../src/server/workers/generation";

const shared = `import {storage} from "./storage";
type Item = {name:string; done:boolean};
const initial:Item[] = JSON.parse(storage.getItem("items") ?? "[]");`;

function todo(vue: boolean, filter: boolean, deadline: boolean) {
  const date = deadline ? '<label>截止日期<input type="date"/></label>' : "";
  if (vue)
    return `<script setup lang="ts">
${shared}
import {ref} from "vue";
const items=ref(initial), name=ref(""), only=ref(false);
function save(){storage.setItem("items",JSON.stringify(items.value))}
function add(){items.value.push({name:name.value,done:false});name.value="";save()}
</script>
<template>
<form @submit.prevent="add"><input v-model="name"/><button>添加</button>${date}</form>
${filter ? '<button @click="only=!only">未完成</button>' : ""}
<div v-for="(item,i) in items" :key="i" v-show="!only || !item.done">
<label><input type="checkbox" v-model="item.done" @change="save"/>{{item.name}}</label>
<button @click="items.splice(i,1);save()">删除</button></div>
</template>`;
  return `${shared}
import {useState} from "react";
export default function App(){
 const [items,setItems]=useState(initial), [only,setOnly]=useState(false);
 function save(){storage.setItem("items",JSON.stringify(items));setItems([...items])}
 return <><form onSubmit={e=>{e.preventDefault();items.push({name:String(new FormData(e.currentTarget).get("title")),done:false});e.currentTarget.reset();save()}}>
 <input name="title"/><button>添加</button>${date}</form>
 ${filter ? "<button onClick={()=>setOnly(!only)}>未完成</button>" : ""}
 {items.map((item,i)=><div key={i} hidden={only && item.done}>
 <label><input type="checkbox" checked={item.done} onChange={()=>{item.done=!item.done;save()}}/>{item.name}</label>
 <button onClick={()=>{items.splice(i,1);save()}}>删除</button></div>)}</>
}`;
}

for (const key of ["vue3", "react"] as const) {
  const framework = FRAMEWORKS[key],
    vue = key === "vue3";
  test(`F1.6/F2 ${key} 首页创建、按需提示、保留数据并发布筛选功能`, async ({
    page,
  }) => {
    test.setTimeout(120000);
    const db = createDatabase(),
      root = dirname(fileURLToPath(process.env.DATABASE_URL!));
    const env = process.env,
      fetch = globalThis.fetch;
    const input = page.getByRole("textbox"),
      bar = page.getByRole("progressbar");
    const frame = page.frameLocator('iframe[title="应用预览"]');
    const add = async (name: string) => {
      await frame.getByRole("textbox").fill(name);
      await frame.getByText("添加").click();
    };
    const notice = page.getByText(/请沿用/);
    try {
      process.env = {
        ...env,
        DEEPSEEK_API_KEY: "offline",
        MODEL_MAX_RETRIES: "0",
        MODEL_MAX_REPAIRS: "0",
      };
      await page.goto("/");
      const invalid = vue ? "用 Vue 2 做清单" : "用 React 和 Vue 3 做清单";
      await input.fill(invalid);
      await input.press("Enter");
      await expect(page.getByRole("main").getByRole("alert")).toContainText(
        "Vue 3",
      );
      await expect(input).toHaveValue(invalid);
      await input.fill("用 " + framework.name + " 做可增删、勾选的待办清单");
      await input.press("Enter");
      await expect(bar).toHaveAttribute("value", "0");
      const projectId = new URL(page.url()).pathname.split("/").at(-1)!;
      const where = { projectId };
      const publish = async (number: number, workspace = page) => {
        const goal =
          ["待办清单", "增加未完成筛选", "移除筛选"][number - 1] ??
          "新增截止日期";
        const path = framework.app,
          content =
            todo(vue, number === 2, number >= 4) +
            (number === 1 && !vue
              ? '\nif (initial.length === 2) storage.setItem("trial-init", "temporary");'
              : "");
        const replies = [
          {
            delivery: {
              scope: goal,
              simplified: [],
              deferred: [],
              limitations: [],
            },
            spec: { goal, interfaces: "items", design: "列表" },
            tasks: [
              {
                id: "T1",
                goal,
                acceptance: [goal],
                dependencies: [],
                files: [{ path, action: "modify", description: goal }],
              },
            ],
          },
          { files: [{ path, content }] },
        ];
        globalThis.fetch = async () =>
          Response.json({
            choices: [
              {
                finish_reason: "stop",
                message: {
                  role: "assistant",
                  content: JSON.stringify(replies.shift()),
                },
              },
            ],
            usage: { total_tokens: 10 },
          });
        expect(await runNextJob(db, root)).toBe(true);
        const project = await db.project.findUniqueOrThrow({
          where: { id: projectId },
          include: { publishedVersion: true },
        });
        expect(project).toMatchObject({
          framework: key,
          publishedVersion: { number },
        });
        const source = project.publishedVersion!.sourcePath!;
        expect(await readFile(join(source, path), "utf8")).toBe(content);
        expect(await readFile(join(source, framework.main), "utf8")).toContain(
          vue ? "createApp" : "createRoot",
        );
        expect(
          JSON.parse(await readFile(join(source, "package.json"), "utf8"))
            .dependencies,
        ).toHaveProperty(vue ? "vue" : "react");
        await expect(workspace.getByRole("progressbar")).toHaveAttribute(
          "value",
          "100",
          { timeout: 12000 },
        );
        await expect(notice).toHaveCount(0);
        return project.publishedVersion!.id;
      };
      const first = await publish(1);
      await add("读书");
      await add("散步");
      const done = frame.getByRole("checkbox", { name: "读书" });
      await done.check();
      await frame.getByText("删除").last().click();
      await expect(frame.getByText("散步")).toHaveCount(0);
      await page.reload();
      await expect(done).toBeChecked();
      await expect(frame.getByRole("checkbox")).toHaveCount(1);
      const change = vue ? "改用 React" : "切换到 Vue 3";
      await input.fill(change);
      await input.press("Enter");
      await expect(notice).toContainText(framework.name);
      await expect(input).toHaveValue(change);
      expect(await db.job.count({ where })).toBe(1);
      expect(await db.usageLog.count({ where })).toBe(2);
      await input.fill("增加未完成筛选");
      await input.press("Enter");
      await expect(bar).toHaveAttribute("value", "0");
      await expect(notice).toHaveCount(0);
      await add("跑步");
      await expect(frame.getByText("跑步")).toBeVisible();
      const second = await publish(2);
      await expect(done).toBeChecked();
      await frame.getByText("未完成").click();
      await expect(done).toBeHidden();
      await expect(frame.getByText("跑步")).toBeVisible();
      if (vue) await page.setViewportSize({ width: 390, height: 844 });
      await page.getByRole("button", { name: "版本记录" }).click();
      const history = page.getByRole("dialog", { name: "版本记录" });
      const rows = history.getByRole("listitem");
      await expect(rows).toHaveText([/V2/, /V1/]);
      await expect(rows.first()).toContainText("已发布");
      await expect(rows.first()).toContainText("正在查看");
      expect(
        await history.evaluate((el) => el.scrollWidth <= el.clientWidth),
      ).toBe(true);
      await page.keyboard.press("Escape");

      const storage = () =>
        page.evaluate(() => JSON.stringify({ ...localStorage }));
      await page.evaluate(() =>
        localStorage.setItem(
          "mini-atoms:storage:unrelated",
          '[["items","[]"]]',
        ),
      );
      const before = await storage();
      const open = page.getByRole("button", { name: "版本记录" });
      const trial = async () => {
        await open.click();
        await rows.last().getByRole("button", { name: /试用/ }).click();
      };
      const current = page.locator('iframe[title="应用预览"]');
      const back = page.getByRole("button", { name: "返回当前版" });
      const posts: string[] = [];
      page.on("request", (req) => {
        if (req.method() === "POST") posts.push(req.url());
      });
      await input.fill("保留草稿");
      await trial();
      await expect(current).toHaveAttribute(
        "src",
        new RegExp(first + "/index.html$"),
      );
      await expect(page.getByText(/试用更改不会保存/)).toBeVisible();
      await expect(page.getByRole("button", { name: "发送" })).toBeDisabled();
      await expect(done).toBeChecked();
      await expect(frame.getByText("未完成")).toHaveCount(0);
      await frame.getByText("删除").last().click();
      await add("试用条目");
      await expect(frame.getByText("试用条目")).toBeVisible();
      await open.click();
      await expect(rows.first()).toContainText("已发布");
      await expect(rows.last()).toContainText("正在查看");
      await page.keyboard.press("Escape");
      await page.getByRole("button", { name: "刷新预览" }).click();
      await expect(frame.getByText("跑步")).toBeVisible();
      await expect(frame.getByText("试用条目")).toHaveCount(0);
      await add("不带回当前版");
      const livePattern =
        "**/preview/" + projectId + "/" + second + "/index.html";
      await page.route(livePattern, (route) =>
        route.fulfill({
          contentType: "text/html",
          body: '<script>parent.postMessage({type:"mini-atoms:error"},"*")</script>',
        }),
      );
      await back.click();
      await expect(page.getByText(/返回当前版失败/)).toBeVisible();
      await expect(frame.getByText("不带回当前版")).toBeVisible();
      await page.unroute(livePattern);
      await back.click();
      await expect(frame.getByText("未完成")).toBeVisible();
      await expect(frame.getByText("不带回当前版")).toHaveCount(0);
      await expect(input).toHaveValue("保留草稿");
      await expect(page.getByRole("button", { name: "发送" })).toBeEnabled();
      expect(await storage()).toBe(before);
      await trial();
      await expect(current).toHaveAttribute(
        "src",
        new RegExp(first + "/index.html$"),
      );
      await page.reload();
      await expect(frame.getByText("未完成")).toBeVisible();
      await expect(back).toHaveCount(0);
      // Failed historical navigation must leave the live iframe untouched.
      const pattern = "**/preview/" + projectId + "/" + first + "/index.html";
      await page.route(pattern, (route) =>
        route.fulfill(
          vue
            ? { status: 404, body: "" }
            : {
                contentType: "text/html",
                body: '<script>parent.postMessage({type:"mini-atoms:error"},"*")</script>',
              },
        ),
      );
      await frame.getByRole("textbox").fill("尚未提交");
      await trial();
      await expect(page.getByText(/历史版本加载失败/)).toBeVisible({
        timeout: 40000,
      });
      await expect(frame.getByRole("textbox")).toHaveValue("尚未提交");
      await expect(input).toBeEnabled();
      await page.unroute(pattern);
      expect(posts).toEqual([]);
      expect(
        (await db.project.findUniqueOrThrow({ where: { id: projectId } }))
          .publishedVersionId,
      ).toBe(second);
      expect(await db.job.count({ where })).toBe(2);
      expect(await db.usageLog.count({ where })).toBe(4);
      if (!vue) {
        await trial();
        await expect(current).toHaveAttribute(
          "src",
          new RegExp(first + "/index.html$"),
        );
        await expect(done).toBeChecked();
        const other = await page.context().newPage();
        await other.goto(page.url());
        await other.getByRole("textbox").fill("移除筛选");
        await other.getByRole("textbox").press("Enter");
        await expect(other.getByRole("progressbar")).toHaveAttribute(
          "value",
          "0",
        );
        const third = await publish(3, other);
        await other.close();
        await page.bringToFront();
        await open.click();
        await expect(rows.first()).toContainText("V3");
        await expect(rows.first()).toContainText("已发布");
        await expect(rows.last()).toContainText("正在查看");
        await page.keyboard.press("Escape");
        await back.click();
        await expect(current).toHaveAttribute(
          "src",
          new RegExp(third + "/index.html$"),
        );
        await expect(done).toBeChecked();
        // While V1 is still pending, switch directly to V2.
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
          await trial();
          await expect(page.locator("iframe")).toHaveCount(2);
          await open.click();
          await rows.nth(1).getByRole("button", { name: /试用/ }).click();
          await expect(frame.getByText("未完成")).toBeVisible();
        } finally {
          release();
        }
        await expect(current).toHaveAttribute(
          "src",
          new RegExp(second + "/index.html$"),
        );
        await expect(page.locator("iframe")).toHaveCount(1);
        expect(await storage()).toBe(before);
        expect(posts).toEqual([]);
      }

      // Restore V1 using the real Worker, with no generation or repair response.
      const previous = await db.project.findUniqueOrThrow({
        where: { id: projectId },
        include: { publishedVersion: true },
      });
      const number = previous.publishedVersion!.number + 1;
      const usageBefore = await db.usageLog.count({ where });
      await trial();
      await expect(current).toHaveAttribute(
        "src",
        new RegExp(first + "/index.html$"),
      );
      await add("临时条目");
      await page.getByRole("button", { name: "恢复此版本" }).click();
      await page.getByRole("button", { name: "确认恢复" }).click();
      await expect(
        page.getByRole("progressbar", { name: "恢复进度" }),
      ).toHaveAttribute("value", "0");
      await expect(current).toHaveAttribute(
        "src",
        new RegExp(previous.publishedVersionId! + "/index.html$"),
      );
      await expect(done).toBeChecked();
      await expect(frame.getByText("临时条目")).toHaveCount(0);
      let calls = 0;
      globalThis.fetch = async () => {
        calls++;
        throw new Error("恢复不应调用模型");
      };
      expect(await runNextJob(db, root)).toBe(true);
      expect(calls).toBe(0);
      expect(await db.usageLog.count({ where })).toBe(usageBefore);
      await expect(page.getByText("恢复完成")).toBeVisible({ timeout: 12000 });
      await expect(bar).toHaveAttribute("value", "100");
      const restored = await db.version.findUniqueOrThrow({
        where: { projectId_number: { projectId, number } },
        include: { job: true },
      });
      expect(restored.job).toMatchObject({
        restoreFromVersionId: first,
        baseVersionId: previous.publishedVersionId,
        status: "succeeded",
      });
      const source = await db.version.findUniqueOrThrow({
        where: { id: first },
      });
      expect(
        await readFile(join(restored.sourcePath, framework.app), "utf8"),
      ).toBe(await readFile(join(source.sourcePath, framework.app), "utf8"));
      await expect(frame.getByText("未完成")).toHaveCount(0);
      await expect(done).toBeChecked();
      await open.click();
      await expect(rows.first()).toContainText("从 V1 恢复");
      await page.keyboard.press("Escape");
      await input.fill("新增截止日期");
      await input.press("Enter");
      await expect(bar).toHaveAttribute("value", "0");
      await publish(number + 1);
      await expect(frame.getByText("截止日期")).toBeVisible();
      await expect(frame.getByText("未完成")).toHaveCount(0);
      await expect(done).toBeChecked();
      await open.click();
      await expect(rows).toHaveCount(number + 1);
      expect(
        (
          await db.job.findFirstOrThrow({
            where: { projectId, baseVersionId: restored.id },
          })
        ).status,
      ).toBe("succeeded");
    } finally {
      globalThis.fetch = fetch;
      process.env = env;
      await db.$disconnect();
    }
  });
}

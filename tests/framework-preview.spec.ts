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

function todo(vue: boolean, filter: boolean) {
  if (vue)
    return `<script setup lang="ts">
${shared}
import {ref} from "vue";
const items=ref(initial), name=ref(""), only=ref(false);
function save(){storage.setItem("items",JSON.stringify(items.value))}
function add(){items.value.push({name:name.value,done:false});name.value="";save()}
</script>
<template>
<form @submit.prevent="add"><input v-model="name"/><button>添加</button></form>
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
 <input name="title"/><button>添加</button></form>
 ${filter ? "<button onClick={()=>setOnly(!only)}>未完成</button>" : ""}
 {items.map((item,i)=><div key={i} hidden={only && item.done}>
 <label><input type="checkbox" checked={item.done} onChange={()=>{item.done=!item.done;save()}}/>{item.name}</label>
 <button onClick={()=>{items.splice(i,1);save()}}>删除</button></div>)}</>
}`;
}

for (const key of ["vue3", "react"] as const) {
  const framework = FRAMEWORKS[key],
    vue = key === "vue3";
  test(`F1.6 ${key} 首页创建、按需提示、保留数据并发布筛选功能`, async ({
    page,
  }) => {
    test.setTimeout(90000);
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
      const publish = async (number: number) => {
        const goal = number === 1 ? "待办清单" : "增加未完成筛选";
        const path = framework.app,
          content = todo(vue, number === 2);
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
        await expect(bar).toHaveAttribute("value", "100", { timeout: 12000 });
        await expect(notice).toHaveCount(0);
      };
      await publish(1);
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
      await publish(2);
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
      expect(await db.job.count({ where })).toBe(2);
      expect(await db.usageLog.count({ where })).toBe(4);
    } finally {
      globalThis.fetch = fetch;
      process.env = env;
      await db.$disconnect();
    }
  });
}

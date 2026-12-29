import { expect, test } from "@playwright/test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { buildAndVerify } from "../src/server/agent/build";
import { prepareCandidate } from "../src/server/agent/files";
import { FRAMEWORKS } from "../src/server/lib/framework";

const framework = FRAMEWORKS.vue3;
const options = { framework };
const component = (script: string, template = "<main>书架</main>") =>
  `<script setup lang="ts">\n${script}\n</script>\n<template>${template}</template>`;

async function candidate(root: string) {
  await mkdir(root);
  await prepareCandidate(framework.template, root, framework);
  return (content: string) => writeFile(join(root, framework.app), content);
}

test("F1.5 Vue 在调用编译命令前拒绝非法块、资源与模块路径", async ({}, info) => {
  const root = info.outputPath("candidate");
  const app = await candidate(root);
  const base = component("const title = 'test'");
  const cases = [
    base.replace("<script ", '<script src="./other.ts" '),
    base.replace("<template>", '<template src="./other.html">'),
    base.replace("<template>", '<template lang="pug">'),
    base.replace('lang="ts"', 'lang="tsx"'),
    base + "<style>main { color: blue }</style>",
    base + "<custom>config</custom>",
    component('import { useState } from "react"'),
    component('import data from "../package.json"'),
    component('import value from "./utils/a.ts?raw"'),
    component("const load = () => import('node:fs')"),
    component("const path = import.meta.url"),
    ...[
      '<img src="../../other.png">',
      '<img src="./storage">',
      "<img :src=\"'../cover.png'\">",
      "<a v-bind:href=\"'https://example.invalid/'\">外链</a>",
      '<img srcset="./a.png 1x, ./b.png 2x">',
      '<video poster="/cover.png"></video>',
      '<svg><use xlink:href="../icons.svg#book"/></svg>',
      '<img src="https://example.invalid/cover.png">',
      "<button @click=\"import('../private.ts')\">打开</button>",
      "<main><span></main>",
      "<main>{{ foo + }}</main>",
    ].map((template) => component("const title = 'test'", template)),
  ];
  const stages: string[] = [];
  for (const source of cases) {
    await app(source);
    await expect(
      buildAndVerify(root, {
        framework,
        onStage: async (stage) => {
          stages.push(stage);
        },
      }),
    ).rejects.toMatchObject({
      stage: "build",
      message: expect.stringContaining(framework.app),
    });
    expect(stages).toEqual([]);
  }
});

test("F1.5 Vue 类型与挂载异常可区分，修正后重新构建并操作表单", async ({}, info) => {
  test.setTimeout(90000);
  const root = info.outputPath("candidate");
  const app = await candidate(root);
  await app(component('const amount: number = "12"'));
  await expect(buildAndVerify(root, options)).rejects.toMatchObject({
    stage: "typecheck",
    message: expect.stringMatching(/src\/App\.vue.*TS2322/),
  });
  await app(
    component(
      'import { onMounted } from "vue"; onMounted(() => { throw new Error("启动失败") })',
    ),
  );
  await expect(buildAndVerify(root, options)).rejects.toMatchObject({
    stage: "runtime",
    message: expect.not.stringContaining("React"),
  });
  await app(
    component(
      `
    import { ref } from "vue";
    import { storage } from "./storage";
    const amount = ref(0);
    const total = ref(Number(storage.getItem("total")));
    function save() {
      total.value += amount.value;
      storage.setItem("total", String(total.value));
    }
  `,
      `<form @submit.prevent="save">
      <input type="number" :min="0" v-model.number="amount"/>
      <button>保存</button><output>{{ total }}</output>
    </form>`,
    ),
  );
  const stages: string[] = [];
  await buildAndVerify(root, {
    framework,
    onStage: async (stage) => {
      stages.push(stage);
    },
    verifyInteraction: async (frame) => {
      await expect(frame.locator("output")).toHaveText("0");
      await frame.getByRole("spinbutton").fill("12");
      await frame.getByRole("button").click();
      await expect(frame.locator("output")).toHaveText("12");
    },
  });
  expect(stages).toEqual(["typecheck", "build", "runtime"]);
});

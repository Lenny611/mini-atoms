import { expect, test } from "@playwright/test";
import { mkdir, readFile, readdir, symlink, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import {
  FilePlanError,
  prepareCandidate,
  readSources,
  validatePlan,
  writeChanges,
} from "../src/server/agent/files";
import type { ModelOutput } from "../src/server/agent/protocol";

const template = resolve("templates/react");
const app = "src/App.tsx";
const style = "src/components/nav/button.css";
const plan: ModelOutput<"plan"> = {
  summary: "为应用引入按钮样式",
  files: [
    { path: app, action: "modify", description: "引入样式" },
    { path: style, action: "create", description: "按钮样式" },
  ],
};

test("B5.2/B5.4 从真实模板复制并增量修改，不改动原版、配置或未返回的文件", async ({}, info) => {
  const base = info.outputPath("baseline");
  const next = info.outputPath("candidate");
  await mkdir(base);
  await mkdir(next);
  await prepareCandidate(template, base);
  await expect(prepareCandidate(template, base)).rejects.toThrow("必须为空");
  const initial = await readSources(base);
  expect(Object.keys(initial).sort()).toEqual([app, "src/styles.css"]);
  const content = "import './components/nav/button.css'\n" + initial[app];
  const css = "button { background: #185abc; }";
  await writeChanges(base, plan, {
    files: [
      { path: style, content: css },
      { path: app, content },
    ],
  });
  expect(await readSources(template)).toEqual(initial);
  for (const name of ["dist", "node_modules", ".vite"])
    await mkdir(join(base, name));
  await writeFile(join(base, ".env"), "");
  await prepareCandidate(base, next);
  const copied = await readdir(next);
  for (const name of [".env", "node_modules", "dist", ".vite"])
    expect(copied).not.toContain(name);
  expect(await readSources(next)).toEqual({
    ...initial,
    [app]: content,
    [style]: css,
  });
  const updated = css.replace("#185abc", "blue");
  await writeChanges(
    next,
    {
      summary: "调整按钮颜色",
      files: [{ path: style, action: "modify", description: "调整颜色" }],
    },
    { files: [{ path: style, content: updated }] },
  );
  expect(await readSources(next)).toEqual({
    ...initial,
    [app]: content,
    [style]: updated,
  });
  expect((await readSources(base))[style]).toBe(css);
  for (const file of ["package-lock.json", "src/main.tsx", "src/base.css"]) {
    expect(await readFile(join(next, file), "utf8")).toBe(
      await readFile(join(template, file), "utf8"),
    );
  }
});

test("B5.3 拒绝越界、受保护文件、目录别名、重复及错误操作", async () => {
  const sources = await readSources(template);
  for (const path of [
    "../src/App.tsx",
    "/src/App.tsx",
    "src/main.tsx",
    "src/base.css",
    "package.json",
    "src/components/../../src/main.tsx",
    "src/utils/node_modules/pkg.ts",
    "src/hooks//a.ts",
    "src/hooks/a.js",
    "src/hooks/a\\b.ts",
    "src/hooks/.env.ts",
    app,
  ]) {
    expect(() =>
      validatePlan({ ...plan, files: [{ ...plan.files[1], path }] }, sources),
    ).toThrow(FilePlanError);
  }
  for (const files of [
    [...plan.files, plan.files[0]],
    [
      ...plan.files,
      {
        ...plan.files[1],
        path: style.replace("button", "Button"),
      },
    ],
    [{ ...plan.files[0], path: style }],
    [{ ...plan.files[0], action: "delete" as never }],
  ])
    expect(() => validatePlan({ ...plan, files }, sources)).toThrow(
      FilePlanError,
    );
});

test("B5.3 有遗漏、重复、额外文件或空内容时整批拒绝", async ({}, info) => {
  const dir = info.outputPath("candidate");
  await mkdir(dir);
  await prepareCandidate(template, dir);
  const before = await readSources(dir);
  const first = { path: app, content: before[app] + "\n" };
  const second = { path: style, content: "button { background: blue; }" };
  for (const files of [
    [first],
    [first, first],
    [first, second, { ...second, path: "src/styles.css" }],
    [first, { ...second, content: " " }],
  ]) {
    await expect(writeChanges(dir, plan, { files })).rejects.toThrow(
      FilePlanError,
    );
    expect(await readSources(dir)).toEqual(before);
  }
});

test("B5.3 复制、读取和批量写入均拒绝符号链接", async ({}, info) => {
  const dir = info.outputPath("candidate");
  const dest = info.outputPath("dest");
  await mkdir(dir);
  await mkdir(dest);
  await prepareCandidate(template, dir);
  await symlink(dest, join(dir, "src/components"));
  const before = await readFile(join(dir, app), "utf8");
  await expect(readSources(dir)).rejects.toThrow("符号链接");
  await expect(prepareCandidate(dir, dest)).rejects.toThrow("符号链接");
  await expect(
    writeChanges(dir, plan, {
      files: [
        { path: app, content: before + "\n" },
        { path: style, content: "button { color: red; }" },
      ],
    }),
  ).rejects.toThrow("符号链接");
  expect(await readFile(join(dir, app), "utf8")).toBe(before);
  expect(await readdir(dest)).toEqual([]);
});

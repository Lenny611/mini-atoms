import { readFileSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import { NextResponse } from "next/server";
import { detectFramework, frameworkConfig } from "../src/server/lib/framework";
import { resolveGuest } from "../src/server/services/guest.service";
import { acceptPrompt } from "../src/server/services/project.service";
import { runNextJob } from "../src/server/workers/generation";
import { createTestDatabase } from "./helpers/database";

test("F1.1 只识别明确技术指令，保留冲突和不支持的版本", () => {
  for (const [prompt, expected] of [
    ["用 Vue 3 做待办清单", "vue3"],
    ["增加 Vue 教程", "react"],
    ["把标题改成 Vue 3 教程", "react"],
    ["不要切换到 Vue 3", "react"],
    ["把应用迁移至 Vue 3", "vue3"],
    ["介绍 React 和 Vue 的区别", "react"],
    ["从 React 切换到 Vue 3", "vue3"],
    ["切换成 Vue 3", "vue3"],
    ["请用 vue3", "vue3"],
    ["基于 Vue.js 开发", "vue3"],
    ["不要 Vue，用 React", "react"],
    ["不要使用 Vue 3 做清单", "react"],
    ["不用 React，改用 Vue3 做清单", "vue3"],
    ["技术栈：VUE 3 + TypeScript", "vue3"],
    ["用 React", "react"],
    ["做一个 Vue 教程目录", "react"],
    ["做个清单", "react"],
    ["使用 React 和 Vue 3", "conflict"],
    ["用 Vue 2 开发", "unsupported"],
  ])
    expect(detectFramework(prompt), prompt).toBe(expected);
});

test("F1.1 配置来自固定白名单，入口、依赖和命令按框架隔离", () => {
  expect(frameworkConfig("react")).toMatchObject({
    template: "templates/react",
    app: "src/App.tsx",
    typecheck: "tsc",
    readOnly: expect.arrayContaining(["src/main.tsx"]),
    dependencies: expect.arrayContaining(["react"]),
    writable: { components: ["ts", "tsx", "css"] },
  });
  expect(frameworkConfig("vue3")).toMatchObject({
    template: "templates/vue",
    app: "src/App.vue",
    typecheck: "vue-tsc",
    readOnly: expect.arrayContaining(["src/main.ts"]),
    dependencies: ["vue"],
    writable: { components: ["vue"] },
  });
  for (const value of ["constructor", "__proto__", "vue", "../react", ""]) {
    expect(frameworkConfig(value)).toBeUndefined();
  }
});

test("F1.1 旧项目增量迁移保留版本指针、源码、任务和关联关系", async ({}, testInfo) => {
  const db = new DatabaseSync(testInfo.outputPath("old.db"));
  const migrate = (name: string) =>
    db.exec(
      readFileSync(join("prisma/migrations", name, "migration.sql"), "utf8"),
    );
  try {
    for (const name of [
      "20261222000100_init",
      "20261222000200_usage_diagnostics",
      "20261222000300_tasks",
      "20261222000400_request_diagnostics",
      "20261223000100_plan_diagnostic",
    ])
      migrate(name);
    const source = testInfo.outputPath("versions/v1");
    await mkdir(join(source, "src"), { recursive: true });
    const app = join(source, "src/App.tsx");
    const original = "export default function App() { return <p>原版</p> }";
    await writeFile(app, original);
    db.exec(`
      INSERT INTO guests(id,token_hash,expires_at) VALUES ('g','hash',CURRENT_TIMESTAMP);
      INSERT INTO projects(id,guest_id,name,updated_at) VALUES ('p','g','旧项目',CURRENT_TIMESTAMP);
      INSERT INTO jobs(id,project_id,status,stage,updated_at) VALUES ('j','p','succeeded','已发布',CURRENT_TIMESTAMP);
      INSERT INTO tasks(id,project_id,job_id,task_id,task_order,goal,acceptance,dependencies,files,status)
      VALUES ('t','p','j','T1',1,'清单','[]','[]','[]','completed');
    `);
    db.prepare(
      "INSERT INTO versions(id,project_id,number,job_id,source_path,dist_path) VALUES ('v','p',1,'j',?,?)",
    ).run(source, join(source, "dist"));
    db.exec("UPDATE projects SET published_version_id='v' WHERE id='p'");
    const snapshot = () => ({
      versions: db.prepare("SELECT * FROM versions").all(),
      jobs: db.prepare("SELECT * FROM jobs").all(),
      tasks: db.prepare("SELECT * FROM tasks").all(),
    });
    const before = snapshot();
    migrate("20261223000200_project_framework");
    expect(db.prepare("SELECT * FROM projects").get()).toMatchObject({
      framework: "react",
      guest_id: "g",
      published_version_id: "v",
    });
    expect(snapshot()).toEqual(before);
    expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    expect(await readFile(app, "utf8")).toBe(original);
    expect(() => db.exec("UPDATE projects SET framework='unknown'")).toThrow(
      /CHECK/,
    );
  } finally {
    db.close();
  }
});

test("F1.6 空库默认 React，Worker 交替读取项目配置，未知值在生成前停止", async () => {
  const { db, url, dispose } = await createTestDatabase();
  try {
    const root = dirname(fileURLToPath(url));
    const guest = await resolveGuest(db, new NextResponse().cookies, true);
    for (const [prompt, framework] of [
      ["做个清单", "react"],
      ["用 Vue 3 做清单", "vue3"],
      ["做一个 Vue 教程目录", "react"],
      ["用 React 做清单", "react"],
    ]) {
      const { projectId, jobId } = await acceptPrompt(db, guest, prompt);
      const where = { id: projectId };
      expect((await db.project.findUniqueOrThrow({ where })).framework).toBe(
        framework,
      );
      const corrupt = prompt === "做一个 Vue 教程目录";
      if (corrupt) {
        // Simulate a corrupt legacy value on a separate connection only.
        const invalid = new DatabaseSync(fileURLToPath(url));
        try {
          invalid.exec("PRAGMA ignore_check_constraints=ON");
          invalid
            .prepare("UPDATE projects SET framework=? WHERE id=?")
            .run("../react", projectId);
        } finally {
          invalid.close();
        }
      }
      expect(await runNextJob(db, root, "prepare-only")).toBe(true);
      const job = await db.job.findUniqueOrThrow({ where: { id: jobId } });
      if (corrupt) {
        expect(job).toMatchObject({
          status: "failed",
          progress: 5,
          reason: "项目框架配置无效。",
        });
      } else {
        expect(job).toMatchObject({ status: "running", progress: 10 });
      }
    }
    expect(await db.usageLog.count()).toBe(0);
  } finally {
    await dispose();
  }
});

test("F1.6 冲突或不支持的版本不会创建项目、消息或收费任务", async () => {
  const { db, dispose } = await createTestDatabase();
  try {
    const guest = await resolveGuest(db, new NextResponse().cookies, true);
    for (const [prompt, code] of [
      ["使用 React 和 Vue 3 开发清单", "FRAMEWORK_CONFLICT"],
      ["用 Vue 2 开发清单", "UNSUPPORTED_FRAMEWORK"],
      ["使用 React 18 开发清单", "UNSUPPORTED_FRAMEWORK"],
    ]) {
      await expect(acceptPrompt(db, guest, prompt)).rejects.toMatchObject({
        code,
      });
    }
    expect(await db.project.count()).toBe(0);
    expect(await db.message.count()).toBe(0);
    expect(await db.job.count()).toBe(0);
    expect(await db.usageLog.count()).toBe(0);
  } finally {
    await dispose();
  }
});

test("F1.6 追加需求沿用已发布项目框架，不按对话或源码路径切换", async () => {
  const { db, url, dispose } = await createTestDatabase();
  try {
    const root = dirname(fileURLToPath(url));
    const guest = await resolveGuest(db, new NextResponse().cookies, true);
    const { projectId, jobId: initialJob } = await acceptPrompt(
      db,
      guest,
      "用 Vue 3 做个清单",
    );
    const previous = await db.job.update({
      where: { id: initialJob },
      data: { status: "succeeded", stage: "已发布", progress: 99 },
    });
    const version = await db.version.create({
      data: {
        projectId,
        jobId: previous.id,
        number: 1,
        sourcePath: join(root, "react"),
        distPath: join(root, "dist"),
      },
    });
    await db.project.update({
      where: { id: projectId },
      data: { publishedVersionId: version.id },
    });
    const other = await resolveGuest(db, new NextResponse().cookies, true);
    await expect(
      acceptPrompt(db, other, "换用 React", projectId),
    ).rejects.toMatchObject({ code: "PROJECT_NOT_FOUND" });
    for (const request of [
      "用 React 增加筛选",
      "换用 React",
      "切换成 React",
      "从 Vue 3 切换到 React",
    ]) {
      await expect(
        acceptPrompt(db, guest, request, projectId),
      ).rejects.toMatchObject({
        code: "FRAMEWORK_CHANGE",
        message:
          "当前应用使用 Vue 3，暂不支持切换框架。请沿用 Vue 3 继续修改。",
      });
    }
    expect(await db.message.count()).toBe(1);
    expect(await db.job.count()).toBe(1);
    const { jobId } = await acceptPrompt(
      db,
      guest,
      "增加筛选，介绍 React 和 Vue 的区别",
      projectId,
    );
    expect(await runNextJob(db, root, "prepare-only")).toBe(true);
    expect(
      await db.job.findUniqueOrThrow({ where: { id: jobId } }),
    ).toMatchObject({
      baseVersionId: version.id,
      status: "running",
      progress: 10,
    });
    expect(
      await db.project.findUniqueOrThrow({ where: { id: projectId } }),
    ).toMatchObject({ framework: "vue3", publishedVersionId: version.id });
    expect(await db.usageLog.count()).toBe(0);
  } finally {
    await dispose();
  }
});

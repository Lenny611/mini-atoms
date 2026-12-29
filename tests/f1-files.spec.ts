import { expect, test } from "@playwright/test";
import { NextResponse } from "next/server";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  FilePlanError,
  prepareCandidate,
  readSources,
  writeChanges,
} from "../src/server/agent/files";
import { generateTasks } from "../src/server/agent/generate";
import { persistPlan } from "../src/server/agent/planning";
import {
  ModelOutputError,
  type ModelOutput,
} from "../src/server/agent/protocol";
import { createReadTools } from "../src/server/agent/read-tools";
import { taskContext } from "../src/server/agent/task-context";
import { FRAMEWORKS } from "../src/server/lib/framework";
import { projectFiles } from "../src/server/lib/project-files";
import { resolveGuest } from "../src/server/services/guest.service";
import { claimNextJob } from "../src/server/services/job.service";
import { acceptPrompt } from "../src/server/services/project.service";
import { publishVersion } from "../src/server/services/version.service";
import { createTestDatabase } from "./helpers/database";

for (const name of ["react", "vue3"] as const) {
  test(`F1.3 ${name} 按模板限定候选副本、工具可见范围及整批写入`, async ({}, info) => {
    const config = FRAMEWORKS[name];
    const other = name === "react" ? FRAMEWORKS.vue3 : FRAMEWORKS.react;
    const root = info.outputPath("candidate");
    await mkdir(root);
    await expect(
      prepareCandidate(other.template, root, config),
    ).rejects.toThrow();
    await prepareCandidate(config.template, root, config);
    const before = await readSources(root, undefined, config);
    expect(Object.keys(before).sort()).toEqual([config.app, config.styles]);
    const run = createReadTools(root, {}, undefined, config);
    expect(await run("list_files", { path: "src" })).toMatchObject({
      entries: expect.arrayContaining([
        expect.objectContaining({ path: config.main, readOnly: true }),
        expect.objectContaining({ path: config.app, type: "file" }),
      ]),
    });
    for (const path of config.readOnly) {
      expect(await run("read_file", { path })).toMatchObject({
        ok: true,
        readOnly: true,
      });
    }
    const deps = await run("read_file", { path: "package.json" });
    if (!("content" in deps)) throw new Error("缺少依赖摘要");
    const pkg = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
    expect(JSON.parse(deps.content.replace(/^\d+: /gm, ""))).toEqual({
      dependencies: pkg.dependencies,
    });
    expect(
      await run("search_files", { query: "initializeStorage" }),
    ).toMatchObject({
      matches: expect.arrayContaining([
        expect.objectContaining({ path: config.main, readOnly: true }),
      ]),
    });
    const hidden = [
      other.main,
      other.app,
      "package-lock.json",
      "vite.config.ts",
      "tsconfig.json",
      "../package.json",
      "src/components/../../utils/x.ts",
      ...(name === "vue3"
        ? [
            "src/components/A.tsx",
            "src/components/A.ts",
            "src/utils/B.vue",
            "src/hooks/useX.ts",
            "src/composables/A.css",
          ]
        : ["src/components/A.vue", "src/composables/useX.ts"]),
    ];
    for (const path of hidden)
      expect(await run("read_file", { path })).toEqual({
        ok: false,
        error: "NOT_FOUND",
      });
    for (const path of [...config.readOnly, ...hidden]) {
      const files = [
        { path: config.app, content: "changed" },
        { path, content: "forbidden" },
      ];
      await expect(
        writeChanges(
          root,
          {
            summary: "修改组件",
            files: files.map(({ path }, i) => ({
              path,
              description: "修改",
              action: i ? "create" : "modify",
            })),
          },
          { files },
          config,
        ),
      ).rejects.toThrow(FilePlanError);
    }
    expect(await readSources(root, undefined, config)).toEqual(before);
  });
}

const component = "src/components/Card.vue";
const card = `<script setup lang="ts">
defineProps<{ bookTitle: string }>()
defineEmits<{ removeBook: [id: number] }>()
</script>
<template><button @click="$emit('removeBook', 1)">{{bookTitle}}</button></template>`;
const composable = "src/composables/useBooks.ts";
const config = FRAMEWORKS.vue3;
const plan: ModelOutput<"taskPlan"> = {
  spec: { goal: "书架", interfaces: "书籍卡片", design: "列表" },
  delivery: { scope: "书架", simplified: [], deferred: [], limitations: [] },
  tasks: [
    {
      id: "T1",
      goal: "卡片",
      acceptance: ["可删除"],
      dependencies: [],
      files: [{ path: component, action: "create", description: "卡片" }],
    },
    {
      id: "T2",
      goal: "列表",
      acceptance: ["显示列表"],
      dependencies: [component],
      files: [
        { path: composable, action: "create", description: "数据" },
        { path: config.app, action: "modify", description: "入口" },
      ],
    },
  ],
};

test("F1.3 Vue 首建中断只恢复当前项，修改时复用已发布源码和组件接口", async () => {
  const { db, url, dispose } = await createTestDatabase();
  try {
    const dataRoot = dirname(fileURLToPath(url));
    const storage = projectFiles(dataRoot);
    const guest = await resolveGuest(db, new NextResponse().cookies, true);
    const job = await acceptPrompt(db, guest, "书架");
    const { projectId, jobId } = job;
    await db.project.update({
      where: { id: projectId },
      data: { framework: "vue3" },
    });
    await claimNextJob(db);
    const candidate = await storage.candidateDirectory(projectId, jobId);
    const scope = { ...job, dataRoot, candidate };
    await prepareCandidate(config.template, candidate, config);
    const initial = await readSources(candidate, undefined, config);
    await persistPlan(db, scope, plan, initial);
    const calls: string[] = [];
    await generateTasks(db, scope, async (task, write, state) => {
      calls.push(task.taskId);
      if (task.taskId === "T1")
        return write({ files: [{ path: component, content: card }] });
      const context = await taskContext(db, task);
      expect(context.framework).toBe(config);
      expect(context.prompt).toContain("bookTitle");
      expect(context.prompt).toContain("removeBook");
      if (!state.recovered) {
        await mkdir(join(candidate, "src/composables"));
        await writeFile(join(candidate, composable), "partial");
        await writeFile(join(candidate, config.app), "half");
        throw new ModelOutputError("空正文", "EMPTY_OUTPUT");
      }
      expect(await readSources(candidate, undefined, config)).toEqual({
        ...initial,
        [component]: card,
      });
      await write({
        files: [
          { path: composable, content: "export const books = []" },
          {
            path: config.app,
            content: "<template><main>书架</main></template>",
          },
        ],
      });
    });
    expect(calls).toEqual(["T1", "T2", "T2"]);
    // Exercise snapshot copying independently of the F1.5 build pipeline.
    await storage.createCandidateFile(
      projectId,
      jobId,
      "dist/index.html",
      '<script src="./assets/app.js"></script>',
    );
    await storage.createCandidateFile(
      projectId,
      jobId,
      "dist/assets/app.js",
      "void 0",
    );
    const published = await publishVersion(db, jobId, dataRoot);
    const original = await readSources(published.sourcePath, undefined, config);
    const edit = await acceptPrompt(db, guest, "修改卡片", projectId);
    await claimNextJob(db);
    const next = await storage.candidateDirectory(projectId, edit.jobId);
    await prepareCandidate(published.sourcePath, next, config);
    const update = { ...edit, dataRoot, candidate: next };
    await persistPlan(
      db,
      update,
      {
        ...plan,
        tasks: [
          {
            ...plan.tasks[0],
            files: [{ path: component, action: "modify", description: "卡片" }],
          },
        ],
      },
      original,
    );
    const changed = card
      .replace("button", "div")
      .replace("</button>", "</div>");
    await generateTasks(db, update, async (_, write) =>
      write({ files: [{ path: component, content: changed }] }),
    );
    expect(await readSources(next, undefined, config)).toEqual({
      ...original,
      [component]: changed,
    });
    expect(await readSources(published.sourcePath, undefined, config)).toEqual(
      original,
    );
    expect(await db.usageLog.count()).toBe(0);
  } finally {
    await dispose();
  }
});

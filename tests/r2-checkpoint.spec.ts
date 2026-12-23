import { expect, test } from "@playwright/test";
import { NextResponse } from "next/server";
import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  prepareCandidate,
  readSources,
  restoreTaskSources,
} from "../src/server/agent/files";
import { generateTasks } from "../src/server/agent/generate";
import { persistPlan } from "../src/server/agent/planning";
import type { ModelOutput } from "../src/server/agent/protocol";
import { projectFiles } from "../src/server/lib/project-files";
import { resolveGuest } from "../src/server/services/guest.service";
import { claimNextJob } from "../src/server/services/job.service";
import { acceptPrompt } from "../src/server/services/project.service";
import { listTasks } from "../src/server/services/task.service";
import { publishVersion } from "../src/server/services/version.service";
import { createTestDatabase } from "./helpers/database";

const books = "src/utils/books.ts",
  hook = "src/hooks/useBooks.ts",
  app = "src/App.tsx";
const plan: ModelOutput<"taskPlan"> = {
  spec: { goal: "电子书架", interfaces: "以书名保存", design: "书籍列表" },
  delivery: {
    scope: "电子书架",
    simplified: [],
    deferred: [],
    limitations: [],
  },
  tasks: [
    {
      id: "T1",
      goal: "定义书籍",
      acceptance: ["导出类型"],
      dependencies: [],
      files: [{ path: books, action: "create", description: "书籍类型" }],
    },
    {
      id: "T2",
      goal: "书架列表",
      acceptance: ["可展示书籍"],
      dependencies: [books],
      files: [
        { path: hook, action: "create", description: "书架数据" },
        { path: app, action: "modify", description: "入口" },
      ],
    },
    {
      id: "T3",
      goal: "书名样式",
      acceptance: ["书名加粗"],
      dependencies: [app],
      files: [
        { path: "src/styles.css", action: "modify", description: "样式" },
      ],
    },
  ],
};
const first = {
  files: [{ path: books, content: "export type Book = string;" }],
};
const second = {
  files: [
    { path: hook, content: "export const titles = [];" },
    { path: app, content: "export default function App(){return <main/>}" },
  ],
};
const template = resolve("templates/react");
test("R2 仅回滚当前项的新增和修改，发现其他差异时拒绝所有清理", async ({}, info) => {
  const root = info.outputPath("candidate");
  await mkdir(root);
  await prepareCandidate(template, root);
  await mkdir(join(root, "src/utils"));
  await mkdir(join(root, "src/hooks"));
  await writeFile(join(root, books), first.files[0].content);
  const expected = await readSources(root);
  const restore = () => restoreTaskSources(root, expected, plan.tasks[1].files);
  await writeFile(join(root, hook), "half");
  await writeFile(join(root, app), "partial");
  await unlink(join(root, books));
  await expect(restore()).rejects.toThrow("范围外");
  expect(await readFile(join(root, hook), "utf8")).toBe("half");
  expect(await readFile(join(root, app), "utf8")).toBe("partial");
  await writeFile(join(root, books), expected[books]);
  await restore();
  expect(await readSources(root)).toEqual(expected);
  await unlink(join(root, app));
  await restore();
  expect(await readSources(root)).toEqual(expected);
  await expect(
    restoreTaskSources(root, expected, [
      { path: "src/storage.ts", action: "create", description: "非法" },
    ]),
  ).rejects.toThrow();
});

async function fixture() {
  const { db, url, dispose } = await createTestDatabase();
  const dataRoot = dirname(fileURLToPath(url));
  const guest = await resolveGuest(db, new NextResponse().cookies, false);
  const files = projectFiles(dataRoot);
  async function begin(base?: { projectId: string; sourcePath: string }) {
    const job = await acceptPrompt(db, guest, "电子书架", base?.projectId);
    await claimNextJob(db);
    const candidate = await files.candidateDirectory(job.projectId, job.jobId);
    await prepareCandidate(base?.sourcePath ?? template, candidate);
    const scope = { ...job, dataRoot, candidate };
    await persistPlan(db, scope, plan, await readSources(candidate));
    return scope;
  }
  return { db, dispose, begin, guest, files, dataRoot };
}

test("R2 写入后重新读取，缺失或被改写的交付不能标记完成", async () => {
  const { db, dispose, begin } = await fixture();
  try {
    for (const scenario of [
      "T1缺失",
      "T1改写",
      "T2缺失",
      "计划被删",
      "依赖变化",
      "说明变化",
    ]) {
      const scope = await begin();
      const seen: string[] = [];
      await expect(
        generateTasks(db, scope, async ({ taskId }, write) => {
          seen.push(taskId);
          if (taskId === "T1") {
            await write(first);
            if (scenario === "T1缺失")
              await unlink(join(scope.candidate, books));
            return;
          }
          if (taskId !== "T2") return;
          await write(second);
          const where = { jobId: scope.jobId, taskId: "T3" };
          if (scenario === "T1改写")
            await writeFile(join(scope.candidate, books), "drift");
          if (scenario === "T2缺失") await unlink(join(scope.candidate, hook));
          if (scenario === "计划被删") await db.task.deleteMany({ where });
          if (scenario === "依赖变化")
            await db.task.updateMany({ where, data: { dependencies: [hook] } });
          if (scenario === "说明变化")
            await writeFile(
              join(
                scope.dataRoot,
                "projects",
                scope.projectId,
                "metadata",
                scope.jobId,
                "SPEC.md",
              ),
              "变更",
            );
        }),
      ).rejects.toThrow();
      const tasks = await listTasks(db, scope);
      const index = scenario === "T1缺失" ? 0 : 1;
      expect(seen, scenario).toEqual(["T1", "T2"].slice(0, index + 1));
      expect(tasks[index].status, scenario).toBe("failed");
      if (index) expect(tasks[0].status).toBe("completed");
      expect(await db.version.count()).toBe(0);
    }
  } finally {
    await dispose();
  }
});

test("R2 修改期间基线失效，停止当前任务且不覆盖发布版本", async () => {
  const { db, dispose, begin, guest, files, dataRoot } = await fixture();
  try {
    const old = await acceptPrompt(db, guest, "旧版");
    await claimNextJob(db);
    const dir = await files.candidateDirectory(old.projectId, old.jobId);
    await prepareCandidate(template, dir);
    await writeFile(
      join(dir, app),
      "export default function App(){return <main>旧版</main>}",
    );
    await files.createCandidateFile(
      old.projectId,
      old.jobId,
      "dist/index.html",
      '<script src="./assets/app.js"></script>',
    );
    await files.createCandidateFile(
      old.projectId,
      old.jobId,
      "dist/assets/app.js",
      "void 0",
    );
    const base = await publishVersion(db, old.jobId, dataRoot);
    const before = await readSources(base.sourcePath);
    const scope = await begin(base);
    const seen: string[] = [];
    await expect(
      generateTasks(db, scope, async ({ taskId }, write) => {
        seen.push(taskId);
        if (taskId === "T1") return write(first);
        await write(second);
        await db.project.update({
          where: { id: scope.projectId },
          data: { publishedVersionId: null },
        });
      }),
    ).rejects.toThrow();
    expect(seen).toEqual(["T1", "T2"]);
    expect((await listTasks(db, scope)).map((t) => t.status)).toEqual([
      "completed",
      "failed",
      "pending",
    ]);
    expect(await readSources(base.sourcePath)).toEqual(before);
    expect(await db.version.count()).toBe(1);
    expect(await db.message.count({ where: { role: "assistant" } })).toBe(1);
  } finally {
    await dispose();
  }
});

test("R2 电子书架 T2 半写入中断，保留 T1，清理 T2，T3 不执行", async () => {
  const { db, dispose, begin } = await fixture();
  try {
    const scope = await begin();
    const baseline = await readSources(scope.candidate);
    const seen: string[] = [];
    await expect(
      generateTasks(db, scope, async ({ taskId }, write) => {
        seen.push(taskId);
        if (taskId === "T1") return write(first);
        await mkdir(join(scope.candidate, "src/hooks"));
        await writeFile(join(scope.candidate, hook), "partial");
        await writeFile(join(scope.candidate, app), "incomplete");
        throw new Error("模拟中断");
      }),
    ).rejects.toThrow("模拟中断");
    expect(seen).toEqual(["T1", "T2"]);
    expect(await readSources(scope.candidate)).toEqual({
      ...baseline,
      [books]: first.files[0].content,
    });
    expect((await listTasks(db, scope)).map((t) => t.status)).toEqual([
      "completed",
      "failed",
      "pending",
    ]);
    expect(
      await db.job.findUniqueOrThrow({ where: { id: scope.jobId } }),
    ).toMatchObject({ progress: 50 });
    expect(await db.version.count()).toBe(0);
    expect(await db.usageLog.count()).toBe(0);
  } finally {
    await dispose();
  }
});

test("R2 拒绝错位的候选目录、断序任务和无效依赖，首次交付前停止", async () => {
  const { db, dispose, begin } = await fixture();
  try {
    const scope = await begin();
    const other = await begin();
    let attempts = 0;
    const deliver = async () => {
      attempts++;
    };
    await expect(
      generateTasks(db, { ...scope, candidate: other.candidate }, deliver),
    ).rejects.toThrow();
    const where = { jobId: scope.jobId, taskId: "T3" };
    await db.task.updateMany({ where, data: { order: 4 } });
    await expect(generateTasks(db, scope, deliver)).rejects.toThrow();
    await db.task.updateMany({
      where,
      data: { order: 3, dependencies: ["src/utils/unknown.ts"] },
    });
    await expect(generateTasks(db, scope, deliver)).rejects.toThrow();
    expect(attempts).toBe(0);
    expect((await listTasks(db, scope)).map((t) => t.status)).toEqual([
      "pending",
      "pending",
      "pending",
    ]);
  } finally {
    await dispose();
  }
});

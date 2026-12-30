import { assertBuiltScenario } from "./helpers/browser";
import { expect, test } from "@playwright/test";
import { NextRequest, NextResponse } from "next/server";
import { buildAndVerify } from "../src/server/agent/build";
import { mkdir, readdir, symlink, writeFile, unlink } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { GET } from "../src/app/preview/[projectId]/[versionId]/[...resource]/route";
import { prepareCandidate, writeChanges } from "../src/server/agent/files";
import {
  persistPlan,
  planningBase,
  taskDocuments,
} from "../src/server/agent/planning";
import { parseModelOutput } from "../src/server/agent/protocol";
import { createReadTools } from "../src/server/agent/read-tools";
import { projectFiles } from "../src/server/lib/project-files";
import { resolveGuest } from "../src/server/services/guest.service";
import { claimNextJob, stopJob } from "../src/server/services/job.service";
import { acceptPrompt } from "../src/server/services/project.service";
import { claimNextTask, finishTask } from "../src/server/services/task.service";
import { publishVersion } from "../src/server/services/version.service";
import { createTestDatabase } from "./helpers/database";

const path = "src/utils/planets.ts";
const sourceIndex = { "src/App.tsx": "default App", "src/styles.css": "" };
const plan = parseModelOutput(
  "taskPlan",
  JSON.stringify({
    delivery: {
      scope: "切换行星",
      simplified: [],
      deferred: ["行星对比"],
      limitations: [],
    },
    spec: {
      goal: "切换行星",
      interfaces: "命名导出 planets",
      design: "点击下一站切换行星",
    },
    tasks: [
      {
        id: "T1",
        goal: "准备数据",
        acceptance: ["包含地球"],
        dependencies: [],
        files: [{ path, action: "create", description: "行星数据" }],
      },
      {
        id: "T2",
        goal: "切换展示",
        acceptance: ["点击显示火星"],
        dependencies: [path],
        files: [
          { path: "src/App.tsx", action: "modify", description: "展示行星" },
        ],
      },
    ],
  }),
  "stop",
);

test("G2 独立读取任务、前序文件和私有说明，未交付不能发布", async () => {
  const { db, url, dispose } = await createTestDatabase();
  try {
    const dataRoot = dirname(fileURLToPath(url));
    const guest = await resolveGuest(db, new NextResponse().cookies, false);
    const job = await acceptPrompt(db, guest, "切换行星");
    const scope = { ...job, dataRoot };
    const files = projectFiles(dataRoot);
    const candidate = await files.candidateDirectory(job.projectId, job.jobId);
    await prepareCandidate(resolve("templates/react"), candidate);
    await claimNextJob(db);
    await expect(
      persistPlan(
        db,
        scope,
        { ...plan, tasks: plan.tasks.slice(0, 1) },
        sourceIndex,
      ),
    ).rejects.toThrow();
    await expect(files.readSpec(job.projectId, job.jobId)).rejects.toThrow();
    await persistPlan(db, scope, plan, sourceIndex);
    await expect(persistPlan(db, scope, plan, sourceIndex)).rejects.toThrow();
    const metadata = join(
      dataRoot,
      "projects",
      job.projectId,
      "metadata",
      job.jobId,
    );
    expect(await readdir(metadata)).toEqual(["SPEC.md"]);
    await claimNextTask(db, job);
    const first = await taskDocuments(db, { ...scope, taskId: "T1" });
    expect(JSON.stringify(first)).not.toContain("行星对比");
    expect(JSON.parse(first["plan.json"]).tasks).toMatchObject([
      { id: "T1", status: "running" },
      { id: "T2", status: "pending" },
    ]);
    await writeChanges(
      candidate,
      { summary: "数据", files: plan.tasks[0].files },
      { files: [{ path, content: 'export const planets=["地球","火星"]' }] },
    );
    expect(await finishTask(db, job, "T1", "completed")).toBe(true);
    await db.$disconnect();
    const next = await claimNextTask(db, job);
    expect(next).toMatchObject({ ...plan.tasks[1], status: "running" });
    const second = await taskDocuments(db, { ...scope, taskId: "T2" });
    const tools = createReadTools(candidate, second);
    expect(await tools("read_file", { path })).toMatchObject({
      content: expect.stringContaining("火星"),
    });
    expect(await tools("read_file", { path: "SPEC.md" })).toMatchObject({
      content: expect.stringContaining("下一站"),
    });
    expect(await tools("read_file", { path: "plan.json" })).toMatchObject({
      content: expect.stringContaining('"completed"'),
    });
    await expect(
      taskDocuments(db, { ...scope, taskId: "T1" }),
    ).rejects.toThrow();
    await expect(
      taskDocuments(db, { ...scope, taskId: "T2", projectId: "other" }),
    ).rejects.toThrow();
    await writeChanges(
      candidate,
      { summary: "交互", files: plan.tasks[1].files },
      {
        files: [
          {
            path: "src/App.tsx",
            content:
              'import {planets} from "./utils/planets"; export default function App(){return <button onClick={e=>e.currentTarget.textContent=planets[1]}>{planets[0]}</button>}',
          },
        ],
      },
    );
    const expected = {
      projectId: job.projectId,
      framework: "react",
      baseVersionId: null,
      restoreFromVersionId: null,
      verified: await buildAndVerify(candidate, { jobId: job.jobId }),
    };
    await assertBuiltScenario(candidate, "planet");
    await expect(
      publishVersion(db, job.jobId, expected, dataRoot),
    ).rejects.toThrow();
    expect(await db.version.count()).toBe(0);
    await finishTask(db, job, "T2", "completed");
    const version = await publishVersion(db, job.jobId, expected, dataRoot);
    for (const name of ["SPEC.md", "plan.json"]) {
      expect(await readdir(version.sourcePath)).not.toContain(name);
      const params = {
        projectId: job.projectId,
        versionId: version.id,
        resource: [name],
      };
      const response = await GET(
        new NextRequest(
          "http://localhost/preview/" +
            job.projectId +
            "/" +
            version.id +
            "/" +
            name,
        ),
        { params: Promise.resolve(params) },
      );
      expect(response.status).toBe(404);
    }
    const later = await acceptPrompt(db, guest, "修改颜色", job.projectId);
    await claimNextJob(db);
    expect(await planningBase(db, { ...later, dataRoot })).toEqual({
      framework: expect.objectContaining({ app: "src/App.tsx" }),
      isModification: true,
      previousSpec: first["SPEC.md"],
    });
    await persistPlan(
      db,
      { ...later, dataRoot },
      {
        ...plan,
        tasks: [
          {
            ...plan.tasks[0],
            files: [
              { path: "src/styles.css", action: "modify", description: "颜色" },
            ],
          },
        ],
      },
      sourceIndex,
    );
    await claimNextTask(db, later);
    await stopJob(db, later.jobId, "停止");
    expect(
      await db.task.findFirst({ where: { jobId: later.jobId } }),
    ).toMatchObject({ status: "failed" });
  } finally {
    await dispose();
  }
});

test("G2 私有文档拒绝链接和越界路径", async ({}, testInfo) => {
  const root = testInfo.outputPath("data");
  await mkdir(root, { recursive: true });
  const files = projectFiles(root);
  await files.createSpec("p", "j", "说明");
  await expect(files.readSpec("p", "../j")).rejects.toThrow();
  const file = join(root, "projects/p/metadata/j/SPEC.md");
  const other = join(root, "other");
  await writeFile(other, "私有");

  await unlink(file);
  await symlink(other, file);
  await expect(files.readSpec("p", "j")).rejects.toThrow();
});

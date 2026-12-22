import { NextResponse } from "next/server";
import { fileURLToPath } from "node:url";
import { dirname } from "node:path";
import { verifyAndPublish } from "../src/server/agent/verify";
import { projectFiles } from "../src/server/lib/project-files";
import { resolveGuest } from "../src/server/services/guest.service";
import { claimNextJob, stopJob } from "../src/server/services/job.service";
import { acceptPrompt } from "../src/server/services/project.service";
import { createTestDatabase } from "./helpers/database";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { expect, test } from "@playwright/test";
import { buildAndVerify } from "../src/server/agent/build";
import { prepareCandidate } from "../src/server/agent/files";

test("B6.1–2 类型、构建与启动失败可区分，修正后重新验证表单", async () => {
  test.setTimeout(90000);
  const dir = await mkdtemp(join(tmpdir(), "mini-build-"));
  try {
    await prepareCandidate(resolve("templates/react"), dir);
    const app = (code: string) => writeFile(join(dir, "src/App.tsx"), code);
    await app(
      'const x:number="text"; export default function App(){return <main>{x}</main>}',
    );
    await expect(buildAndVerify(dir)).rejects.toMatchObject({
      stage: "typecheck",
    });
    await app(
      'import "../secret.css";export default function App(){return <main/>}',
    );
    await expect(buildAndVerify(dir)).rejects.toMatchObject({ stage: "build" });
    await app("export default function App(){return <main/>}");
    const css = join(dir, "src/styles.css");
    await writeFile(css, "main { @apply unknown-utility-test; }");
    await expect(buildAndVerify(dir)).rejects.toMatchObject({ stage: "build" });
    await writeFile(css, "");
    await app(
      'throw new Error("启动异常"); export default function App(){return <main/>}',
    );
    await expect(buildAndVerify(dir)).rejects.toMatchObject({
      stage: "runtime",
    });
    await app(`import { useState } from "react";
      import {storage} from "./storage";
      export default function App(){
        const [sum,setSum]=useState(Number(storage.getItem("total")));
        return <form onSubmit={e=>{e.preventDefault();const next=sum+Number(new FormData(e.currentTarget).get("n"));storage.setItem("total",String(next));setSum(next)}}>
          <input name="n"/><button>保存</button><output>{sum}</output></form>
      }`);
    const stages: string[] = [];
    await buildAndVerify(dir, {
      onStage: async (stage) => {
        stages.push(stage);
      },
      verifyInteraction: async (frame) => {
        await expect(frame.locator("output")).toHaveText("0");
        await frame.locator("input").fill("12");
        await frame.getByRole("button").click();
        await expect(frame.locator("output")).toHaveText("12");
      },
    });
    expect(stages).toEqual(["typecheck", "build", "runtime"]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("B6.3 修复上限和预算均能阻止请求，首次失败不发布", async () => {
  const { db, url, dispose } = await createTestDatabase();
  const oldLimit = process.env.MODEL_MAX_REPAIRS;
  const oldBudget = process.env.PROJECT_TOKEN_LIMIT;
  try {
    const root = dirname(fileURLToPath(url));
    const guest = await resolveGuest(db, new NextResponse().cookies, false);
    const prompt = "记账应用";
    for (const limit of ["0", "2"]) {
      process.env.MODEL_MAX_REPAIRS = limit;
      process.env.PROJECT_TOKEN_LIMIT = "100000";
      const task = await acceptPrompt(db, guest, prompt);
      await claimNextJob(db);
      const candidate = await projectFiles(root).candidateDirectory(
        task.projectId,
        task.jobId,
      );
      await prepareCandidate(resolve("templates/react"), candidate);
      await writeFile(
        join(candidate, "src/App.tsx"),
        "export default function App( {",
      );
      process.env.PROJECT_TOKEN_LIMIT = "0";
      await expect(
        verifyAndPublish(db, { ...task, candidate, prompt }, root),
      ).rejects.toMatchObject(
        limit === "0" ? { stage: "typecheck" } : { code: "BUDGET_EXCEEDED" },
      );
      expect(
        (await db.job.findUniqueOrThrow({ where: { id: task.jobId } }))
          .progress,
      ).toBe(limit === "0" ? 72 : 75);
      await stopJob(db, task.jobId, "停止");
    }
    expect(await db.version.count()).toBe(0);
    expect(await db.usageLog.count()).toBe(0);
  } finally {
    if (oldLimit === undefined) delete process.env.MODEL_MAX_REPAIRS;
    else process.env.MODEL_MAX_REPAIRS = oldLimit;
    if (oldBudget === undefined) delete process.env.PROJECT_TOKEN_LIMIT;
    else process.env.PROJECT_TOKEN_LIMIT = oldBudget;
    await dispose();
  }
});

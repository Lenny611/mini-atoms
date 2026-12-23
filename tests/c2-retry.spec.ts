import { expect, test } from "@playwright/test";
import { NextResponse } from "next/server";
import { readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { prepareCandidate } from "../src/server/agent/files";
import { persistPlan, planTasks } from "../src/server/agent/planning";
import {
  MODEL_PROTOCOLS,
  parseModelOutput,
  renderSpec,
} from "../src/server/agent/protocol";
import { projectFiles } from "../src/server/lib/project-files";
import { resolveGuest } from "../src/server/services/guest.service";
import { claimNextJob } from "../src/server/services/job.service";
import { acceptPrompt } from "../src/server/services/project.service";
import { publishVersion } from "../src/server/services/version.service";
import { runNextJob } from "../src/server/workers/generation";
import { createTestDatabase } from "./helpers/database";

const example = MODEL_PROTOCOLS.taskPlan;
const valid = parseModelOutput(
  "taskPlan",
  example.slice(example.indexOf("{")),
  "stop",
);
const oversized = {
  ...valid,
  spec: { ...valid.spec, goal: "INVALID_PLAN_MARKER" },
  tasks: [
    ...valid.tasks,
    ...Array.from({ length: 4 }, (_, i) => ({
      ...valid.tasks[0],
      id: "extra" + i,
      files: [
        { ...valid.tasks[0].files[0], path: "src/utils/extra" + i + ".ts" },
      ],
    })),
  ],
};

// Keep the SDK, accounting and retry loop intact. No request leaves this worker.
for (const scenario of ["纠正计划", "持续超限", "额度用尽"] as const) {
  test("C2 规划重试与持久化隔离 · " + scenario, async () => {
    const { db, url, dispose } = await createTestDatabase();
    const dataRoot = dirname(fileURLToPath(url));
    const files = projectFiles(dataRoot);
    const env = process.env;
    const originalFetch = globalThis.fetch;
    const requests: string[] = [];
    try {
      process.env = {
        ...env,
        DEEPSEEK_API_KEY: "offline",
        MODEL_MAX_RETRIES: "2",
        PROJECT_TOKEN_LIMIT: scenario === "额度用尽" ? "100" : "100000",
      };
      globalThis.fetch = async (_url, init) => {
        requests.push(String(init?.body));
        const plan =
          scenario === "纠正计划" && requests.length === 2 ? valid : oversized;
        return Response.json({
          choices: [
            {
              finish_reason: "stop",
              message: { role: "assistant", content: JSON.stringify(plan) },
            },
          ],
          usage: {
            prompt_tokens: 40,
            completion_tokens: 60,
            total_tokens: 100,
          },
        });
      };
      const guest = await resolveGuest(db, new NextResponse().cookies, false);
      const prompt = "做个可交互的太阳系漫游看看。";
      // Exercise modification of a published project when all retries fail.
      let baseline;
      const oldApp =
        "export default function App(){return <button>地球</button>}";
      if (scenario === "持续超限") {
        const old = await acceptPrompt(db, guest, "地球");
        await claimNextJob(db);
        const root = await files.candidateDirectory(old.projectId, old.jobId);
        await prepareCandidate(resolve("templates/react"), root);
        await writeFile(join(root, "src/App.tsx"), oldApp);
        for (const [path, content] of Object.entries({
          "dist/index.html": '<script src="./assets/app.js"></script>',
          "dist/assets/app.js": "void 0",
        }))
          await files.createCandidateFile(
            old.projectId,
            old.jobId,
            path,
            content,
          );
        baseline = await publishVersion(db, old.jobId, dataRoot);
      }
      const job = await acceptPrompt(db, guest, prompt, baseline?.projectId);
      const { projectId, jobId } = job;
      const scope = { ...job, dataRoot };
      if (scenario === "纠正计划") {
        await claimNextJob(db);
        const candidate = await files.candidateDirectory(projectId, jobId);
        await prepareCandidate(resolve("templates/react"), candidate);
        await expect(
          persistPlan(db, scope, oversized, { "src/App.tsx": "default App" }),
        ).rejects.toThrow();
        await expect(files.readSpec(projectId, jobId)).rejects.toThrow();
        expect(await db.task.count()).toBe(0);
        expect(await planTasks(db, scope, prompt)).toEqual(valid.delivery);
        expect(requests).toHaveLength(2);
        expect(requests[1]).toContain("任务数 6，最多 5");
        expect(requests[1]).not.toContain("INVALID_PLAN_MARKER");
        expect(await files.readSpec(projectId, jobId)).toBe(
          renderSpec(valid.spec),
        );
        expect(await db.task.count()).toBe(valid.tasks.length);
      } else {
        expect(await runNextJob(db, dataRoot)).toBe(true);
        expect(requests).toHaveLength(scenario === "额度用尽" ? 1 : 3);
        expect(
          await db.job.findUniqueOrThrow({ where: { id: jobId } }),
        ).toMatchObject({
          status: "failed",
          progress: 20,
          reason: expect.stringContaining(
            scenario === "额度用尽" ? "额度" : "规划",
          ),
        });
        await expect(files.readSpec(projectId, jobId)).rejects.toThrow();
        expect(await db.task.count()).toBe(0);
        expect(await db.version.count()).toBe(baseline ? 1 : 0);
        if (baseline) {
          expect(
            (await db.project.findUniqueOrThrow({ where: { id: projectId } }))
              .publishedVersionId,
          ).toBe(baseline.id);
          expect(
            await readFile(join(baseline.sourcePath, "src/App.tsx"), "utf8"),
          ).toBe(oldApp);
        }
      }
      expect(requests.map((body) => JSON.parse(body).thinking.type)).toEqual(
        requests.map((_, i) => (i === 0 ? "disabled" : "enabled")),
      );
      const logs = await db.usageLog.findMany({ orderBy: { attempt: "asc" } });
      expect(logs).toHaveLength(requests.length);
      for (const [i, row] of logs.entries()) {
        expect(row).toMatchObject({
          stage: "plan",
          attempt: i + 1,
          totalTokens: 100,
          errorCode: scenario === "纠正计划" && i === 1 ? null : "PLAN_LIMIT",
        });
      }
    } finally {
      globalThis.fetch = originalFetch;
      process.env = env;
      await dispose();
    }
  });
}

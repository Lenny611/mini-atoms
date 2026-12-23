import { expect, test } from "@playwright/test";
import { NextResponse } from "next/server";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
  MODEL_PROTOCOLS,
  parseModelOutput,
} from "../src/server/agent/protocol";
import { projectFiles } from "../src/server/lib/project-files";
import { resolveGuest } from "../src/server/services/guest.service";
import {
  acceptPrompt,
  getProjectDetails,
} from "../src/server/services/project.service";
import { runNextJob } from "../src/server/workers/generation";
import { createTestDatabase } from "./helpers/database";

test("V1 规划校验逐项定位，仅补记一次用量，失败不落计划和版本", async () => {
  const example = MODEL_PROTOCOLS.taskPlan;
  const plan = parseModelOutput(
    "taskPlan",
    example.slice(example.indexOf("{")),
    "stop",
  );
  const [data, app] = plan.tasks;
  const file = { taskIndex: 2, fileIndex: 1 };
  const cases = [
    [
      [
        data,
        { ...app, files: [{ ...app.files[0], path: "../PRIVATE_MARKER" }] },
      ],
      { rule: "PATH_OUT_OF_SCOPE", ...file },
    ],
    [
      [
        data,
        { ...app, files: [{ ...data.files[0], path: "src/utils/Planets.ts" }] },
      ],
      {
        rule: "DUPLICATE_PATH",
        ...file,
        conflictTaskIndex: 1,
        conflictFileIndex: 1,
        path: "src/utils/Planets.ts",
      },
    ],
    [
      [data, { ...app, files: [{ ...app.files[0], action: "create" }] }],
      { rule: "CREATE_EXISTING_FILE", ...file, path: "src/App.tsx" },
    ],
    [
      [
        {
          ...data,
          files: [
            { ...data.files[0], action: "modify", path: "src/utils/secret.ts" },
          ],
        },
        app,
      ],
      { rule: "MODIFY_MISSING_FILE", taskIndex: 1, fileIndex: 1 },
    ],
    [[data], { rule: "MISSING_ENTRY" }],
    [
      [data, { ...app, id: data.id }],
      { rule: "DUPLICATE_TASK_ID", taskIndex: 2, conflictTaskIndex: 1 },
    ],
    [
      [app, data],
      {
        rule: "DEPENDENCY_UNAVAILABLE",
        taskIndex: 1,
        dependencyIndex: 1,
        path: "src/utils/planets.ts",
      },
    ],
  ] as const;
  const { db, url, dispose } = await createTestDatabase();
  const root = dirname(fileURLToPath(url));
  const env = process.env;
  const fetch = globalThis.fetch;
  try {
    process.env = {
      ...env,
      DEEPSEEK_API_KEY: "offline",
      MODEL_MAX_RETRIES: "0",
    };
    const guest = await resolveGuest(db, new NextResponse().cookies, false);
    for (const [tasks, expected] of cases) {
      const job = await acceptPrompt(db, guest, "做个电子书架");
      globalThis.fetch = async () =>
        Response.json({
          choices: [
            {
              finish_reason: "stop",
              message: {
                role: "assistant",
                content: JSON.stringify({
                  ...plan,
                  spec: { ...plan.spec, goal: "PRIVATE_MARKER" },
                  tasks,
                }),
              },
            },
          ],
          usage: { total_tokens: 100 },
        });
      expect(await runNextJob(db, root)).toBe(true);
      const logs = await db.usageLog.findMany({ where: job });
      expect(logs).toHaveLength(1);
      expect(logs[0]).toMatchObject({
        stage: "plan",
        taskId: null,
        attempt: 1,
        totalTokens: 100,
        errorCode: "FILE_MISMATCH",
      });
      expect(logs[0].planDiagnostic).toEqual(expected);
      expect(JSON.stringify(logs)).not.toMatch(
        /PRIVATE_MARKER|secret\.ts|做个电子书架/,
      );
      const details = await getProjectDetails(db, guest, job.projectId);
      expect(details).not.toBeNull();
      expect(JSON.stringify(details)).not.toContain(expected.rule);
      await expect(
        projectFiles(root).readSpec(job.projectId, job.jobId),
      ).rejects.toThrow();
    }
    expect(await db.task.count()).toBe(0);
    expect(await db.version.count()).toBe(0);
  } finally {
    globalThis.fetch = fetch;
    process.env = env;
    await dispose();
  }
});

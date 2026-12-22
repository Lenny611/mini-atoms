import { expect, test } from "@playwright/test";
import { NextResponse } from "next/server";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { readSources } from "../src/server/agent/files";
import { projectFiles } from "../src/server/lib/project-files";
import { resolveGuest } from "../src/server/services/guest.service";
import { acceptPrompt } from "../src/server/services/project.service";
import { runNextJob } from "../src/server/workers/generation";
import { createTestDatabase } from "./helpers/database";

const app = "src/App.tsx";
const requirement = "点击按钮后数字加一";
const spec = {
  goal: requirement,
  interfaces: "默认导出 App",
  design: "数字从 0 开始",
};
const delivery = {
  scope: "计数",
  simplified: [],
  deferred: ["DEFERRED_ONLY"],
  limitations: [],
};
const counter = `import {useState} from "react";
export default function App(){const [n,setN]=useState(0);return <button onClick={()=>setN(n+1)}>{n}</button>}`;
const broken = {
  files: [{ path: app, content: 'const bad: number = "x";\n' + counter }],
};
const fixed = { path: app, content: counter };
function task(id: string, paths: string[]) {
  return {
    id,
    goal: requirement,
    acceptance: ["按一次显示 1"],
    dependencies: [],
    files: paths.map((path) => ({
      path,
      action: path === app ? "modify" : "create",
      description: "计数",
    })),
  };
}
const entry = task("T1", [app]);

test("C3 原文仅用于规划，修复保留 SPEC 且重验通过，累计第九个路径不写入", async () => {
  test.setTimeout(90000);
  const { db, url, dispose } = await createTestDatabase();
  const root = dirname(fileURLToPath(url));
  const env = process.env;
  const originalFetch = globalThis.fetch;
  const requests: string[] = [];
  const responses: unknown[] = [];
  try {
    process.env = {
      ...env,
      DEEPSEEK_API_KEY: "offline",
      MODEL_MAX_RETRIES: "0",
      MODEL_MAX_REPAIRS: "2",
      PROJECT_TOKEN_LIMIT: "100000",
    };
    // Capture real SDK payloads without sending data to the model provider.
    globalThis.fetch = async (_url, init) => {
      requests.push(String(init?.body));
      return Response.json({
        choices: [
          {
            finish_reason: "stop",
            message: {
              role: "assistant",
              content: JSON.stringify(responses.shift()),
            },
          },
        ],
      });
    };
    const guest = await resolveGuest(db, new NextResponse().cookies, false);
    async function create(marker: string) {
      requests.length = 0;
      responses.push({ spec, delivery, tasks: [entry] }, broken, {
        files: [fixed],
      });
      const prompt = "做一个计数器，" + marker;
      const job = await acceptPrompt(db, guest, prompt);
      await runNextJob(db, root);
      expect(requests).toHaveLength(3);
      expect(requests[0]).toContain(marker);
      for (const request of requests.slice(1)) {
        expect(request).toContain(requirement);
        expect(request).toContain(spec.design);
        expect(request).not.toMatch(/RAW_ONLY|DEFERRED_ONLY/);
      }
      expect(requests[2]).toContain("TS2322");
      const version = await db.version.findUniqueOrThrow({
        where: { projectId_jobId: job },
      });
      expect((await readSources(version.sourcePath))[app]).toBe(counter);
      expect(
        await db.message.count({
          where: { projectId: job.projectId, role: "user", content: prompt },
        }),
      ).toBe(1);
      const messages = await db.message.findMany({
        where: { projectId: job.projectId, role: "assistant" },
      });
      expect(messages).toHaveLength(1);
      expect(messages[0].version).toBe(version.number);
      expect(messages[0].content).toContain("DEFERRED_ONLY");
      expect(messages[0].content).not.toContain("RAW_ONLY");
      return { version, lengths: requests.map((request) => request.length) };
    }
    const short = await create("RAW_ONLY");
    const { version, lengths } = await create(
      "RAW_ONLY" + "附加描述".repeat(500),
    );
    expect(lengths[0] - short.lengths[0]).toBe(2000);
    expect(lengths.slice(1)).toEqual(short.lengths.slice(1));

    // Seven planned paths. Repair one revisits App and introduces an eighth
    // path. Repair two tries to change that file and add a ninth atomically.
    const paths = Array.from(
      { length: 6 },
      (_, i) => "src/utils/value" + i + ".ts",
    );
    const extra = [task("T2", paths.slice(0, 3)), task("T3", paths.slice(3))];
    const eighth = {
      path: "src/utils/eighth.ts",
      content: 'export const n:number="x"',
    };
    const ninth = { path: "src/utils/ninth.ts", content: "export const y=1" };
    requests.length = 0;
    responses.push(
      { spec, delivery, tasks: [entry, ...extra] },
      broken,
      ...extra.map((t) => ({
        files: t.files.map(({ path }) => ({
          path,
          content: "export const x=1",
        })),
      })),
      { files: [fixed, eighth] },
      { files: [{ ...eighth, content: "export const n=1" }, ninth] },
    );
    const job = await acceptPrompt(
      db,
      guest,
      "调整计数器 RAW_ONLY",
      version.projectId,
    );
    await runNextJob(db, root);
    expect(requests).toHaveLength(6);
    for (const request of requests.slice(1))
      expect(request).not.toMatch(/RAW_ONLY|DEFERRED_ONLY/);
    expect(requests[5]).toContain(eighth.path);
    expect(
      await db.usageLog.findFirstOrThrow({
        where: { jobId: job.jobId, stage: "repair", round: 2 },
        select: { errorCode: true },
      }),
    ).toEqual({ errorCode: "REPAIR_FILE_LIMIT" });
    const candidate = await projectFiles(root).candidateDirectory(
      job.projectId,
      job.jobId,
    );
    const sources = await readSources(candidate);
    expect(sources[eighth.path]).toBe(eighth.content);
    expect(sources[ninth.path]).toBeUndefined();
    expect(
      await db.job.findUniqueOrThrow({ where: { id: job.jobId } }),
    ).toMatchObject({ status: "failed" });
    expect(
      (await db.project.findUniqueOrThrow({ where: { id: job.projectId } }))
        .publishedVersionId,
    ).toBe(version.id);
    expect((await readSources(version.sourcePath))[app]).toBe(counter);
  } finally {
    globalThis.fetch = originalFetch;
    process.env = env;
    await dispose();
  }
});

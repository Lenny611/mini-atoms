import { test, expect } from "@playwright/test";
import { NextResponse } from "next/server";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { generateCandidate } from "../src/server/agent/generate";
import { readSources } from "../src/server/agent/files";
import { VerificationError } from "../src/server/agent/build";
import { repairContext, verifyAndPublish } from "../src/server/agent/verify";
import { FRAMEWORKS } from "../src/server/lib/framework";
import { projectFiles } from "../src/server/lib/project-files";
import { resolveGuest } from "../src/server/services/guest.service";
import { claimNextJob } from "../src/server/services/job.service";
import { acceptPrompt } from "../src/server/services/project.service";
import { createTestDatabase } from "./helpers/database";

const framework = FRAMEWORKS.vue3;
const card = "src/components/Card.vue";
const app = framework.app;
const entry = `<script setup lang="ts">
import Card from "./components/Card.vue";
</script><template><main><Card/></main></template>`;
const valid = `<script setup lang="ts">
const title: string = "春天"
</script><template><p>{{ title }}</p></template>`;
const broken = valid.replace("title: string", "title: number");
const crash = entry.replace(
  "</script>",
  'throw new Error("启动异常")\n</script>',
);

test("F1.5 Vue 诊断只提供命中源码，缺少路径时按阶段回退", () => {
  const sources = { [app]: entry, [card]: valid, [framework.styles]: "main{}" };
  const select = (error: VerificationError) =>
    repairContext("书架", sources, error, [], framework).selected;
  expect(
    select(new VerificationError("build", card + " 模板语法错误")),
  ).toEqual({
    [card]: valid,
  });
  expect(select(new VerificationError("build", "构建失败"))).toEqual({
    [app]: entry,
    [framework.styles]: "main{}",
  });
  expect(select(new VerificationError("runtime", "挂载失败"))).toEqual({
    [app]: entry,
  });
});

const plan = (paths: string[]) => ({
  delivery: {
    scope: "显示书名",
    simplified: [],
    deferred: [],
    limitations: [],
  },
  spec: { goal: "显示书名", interfaces: "卡片组件", design: "列表" },
  tasks: [
    {
      id: "T1",
      goal: "展示图书",
      acceptance: ["显示书名"],
      dependencies: [],
      files: paths.map((path) => ({
        path,
        action: path === app ? "modify" : "create",
        description: "书架",
      })),
    },
  ],
});
const code = (files: Record<string, string>) => ({
  files: Object.entries(files).map(([path, content]) => ({ path, content })),
});

test("F1.5 Vue 修复定位子组件并发布，挂载异常回到入口，重验失败保留原版", async () => {
  test.setTimeout(120000);
  const { db, url, dispose } = await createTestDatabase();
  const dataRoot = dirname(fileURLToPath(url));
  const env = process.env,
    fetch = globalThis.fetch;
  const outputs = [
    plan([card, app]),
    code({ [card]: broken, [app]: entry }),
    code({ [card]: valid }),
    plan([app]),
    code({ [app]: crash }),
    code({ [app]: broken }),
  ];
  const prompts: string[] = [];
  try {
    process.env = {
      ...env,
      DEEPSEEK_API_KEY: "offline",
      MODEL_MAX_RETRIES: "0",
      MODEL_MAX_REPAIRS: "1",
      PROJECT_TOKEN_LIMIT: "100000",
    };
    globalThis.fetch = async (_url, init) => {
      const request = JSON.parse(String(init?.body));
      prompts.push(request.messages[1].content);
      return Response.json({
        choices: [
          {
            finish_reason: "stop",
            message: {
              role: "assistant",
              content: JSON.stringify(outputs.shift()),
            },
          },
        ],
        usage: { total_tokens: 10 },
      });
    };
    const guest = await resolveGuest(db, new NextResponse().cookies, false);
    async function generate(
      prompt: string,
      previous?: { projectId: string; sourcePath: string },
    ) {
      const job = await acceptPrompt(db, guest, prompt, previous?.projectId);
      const claimed = await claimNextJob(db);
      if (!claimed) throw new Error("缺少待执行任务");
      const candidate = await projectFiles(dataRoot).candidateDirectory(
        job.projectId,
        job.jobId,
      );
      const delivery = await generateCandidate(db, {
        ...job,
        framework,
        candidate,
        dataRoot,
        prompt,
        baseline: previous?.sourcePath,
      });
      if (!delivery) throw new Error("未完成交付");
      return {
        ...job,
        candidate,
        delivery,
        baseVersionId: claimed.baseVersionId,
        framework: "vue3",
      };
    }
    const first = await generate("用 Vue 3 做个书架");
    const original = await verifyAndPublish(db, first, dataRoot);
    const html = join(original.distPath, "index.html");
    const before = await readFile(html, "utf8");
    expect(before).toContain("./assets/");
    expect(
      await readSources(original.sourcePath, undefined, framework),
    ).toMatchObject({ [app]: entry, [card]: valid });
    expect(prompts[2]).toContain("TS2322");
    expect(JSON.parse(prompts[2].split("\n").at(-1)!).sources).toEqual({
      [card]: broken,
    });

    const edit = await generate("修改书架布局", original);
    // The attempt to fix a runtime error introduces a type error. A complete
    // recheck must stop at typecheck and leave the published snapshot intact.
    await expect(verifyAndPublish(db, edit, dataRoot)).rejects.toMatchObject({
      stage: "typecheck",
    });
    expect(prompts).toHaveLength(6);
    const repair = JSON.parse(prompts[5].split("\n").at(-1)!);
    expect(repair.diagnostic).toMatch(/^runtime /);
    expect(repair.sources).toEqual({ [app]: crash });
    for (const prompt of [prompts[2], prompts[5]]) {
      expect(prompt).toContain("Vue 3");
      expect(prompt).not.toMatch(/React|\.tsx/);
    }
    expect(await db.usageLog.count({ where: { stage: "repair" } })).toBe(2);
    expect(await db.version.count()).toBe(1);
    expect(
      (await db.project.findUniqueOrThrow({ where: { id: first.projectId } }))
        .publishedVersionId,
    ).toBe(original.id);
    expect(await readFile(html, "utf8")).toBe(before);
    expect(
      (await readSources(original.sourcePath, undefined, framework))[app],
    ).toBe(entry);
  } finally {
    process.env = env;
    globalThis.fetch = fetch;
    await dispose();
  }
});

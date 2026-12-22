import { randomBytes } from "node:crypto";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import { NextResponse } from "next/server";
import "../src/server/lib/local-env";
import { buildAndVerify } from "../src/server/agent/build";
import {
  prepareCandidate,
  readSources,
  writeChanges,
} from "../src/server/agent/files";
import { runToolTask } from "../src/server/agent/tool-loop";
import { projectFiles } from "../src/server/lib/project-files";
import { resolveGuest } from "../src/server/services/guest.service";
import { acceptPrompt } from "../src/server/services/project.service";
import { claimNextJob } from "../src/server/services/job.service";
import { createTestDatabase } from "./helpers/database";

for (const discover of [true, false]) {
  test(
    discover
      ? "G0 真实读取未知组件并提交交互式调用方"
      : "G0 已知完整要求时直接提交代码",
    async () => {
      if (
        process.env.npm_lifecycle_event !== "test:tools" ||
        !process.env.DEEPSEEK_API_KEY?.trim()
      )
        throw new Error(
          "请配置 DEEPSEEK_API_KEY 并用 npm run test:tools 显式执行。",
        );
      test.setTimeout(0);
      const { db, url, dispose } = await createTestDatabase();
      try {
        const dataRoot = dirname(fileURLToPath(url));
        const files = projectFiles(dataRoot);
        const guest = await resolveGuest(db, new NextResponse().cookies, true);
        const prompt =
          "只修改已有 src/App.tsx，默认导出 React 函数组件 App，使用 TypeScript 严格模式。" +
          (discover
            ? "项目里已有名为 StepButton 的组件。请用只读工具定位并读取它的文件，按真实接口导入并使用该组件。点击后将它传出的增量加到计数上。使用 output 标签显示纯数字，初值 0。禁止自行实现按钮。"
            : "完整覆盖为只返回 <main>准备就绪</main> 的组件。无需任何依赖或项目资料，请直接返回 JSON，不调用工具。");
        const task = await acceptPrompt(db, guest, prompt);
        expect((await claimNextJob(db))?.id).toBe(task.jobId);
        const candidate = await files.candidateDirectory(
          task.projectId,
          task.jobId,
        );
        await prepareCandidate(resolve("templates/react"), candidate);
        // A fresh path and required prop make guessing the interface impractical.
        const suffix = randomBytes(4).toString("hex");
        const moduleName = "Increment" + suffix;
        if (discover) {
          await files.createCandidateFile(
            task.projectId,
            task.jobId,
            "src/components/" + moduleName + ".tsx",
            `export function StepButton(props:{ onStep${suffix}:(delta:number)=>void }) {
            return <button onClick={()=>props.onStep${suffix}(3)}>增加</button>
          }`,
          );
        }
        const before = await readSources(candidate);
        const { code, calls } = await runToolTask(db, {
          taskId: "T1",
          ...task,
          dataRoot,
          prompt,
          documents: {
            "SPEC.md": "使用 React 和 TypeScript。",
            "plan.json": JSON.stringify({ files: ["src/App.tsx"] }),
          },
        });
        const logs = await db.usageLog.findMany({ where: task });
        console.info(
          "请求次数",
          logs.length,
          "已知 Token",
          logs.reduce((n, x) => n + (x.totalTokens ?? 0), 0),
          "调用工具",
          calls,
        );
        expect(
          logs.every(
            (row) =>
              row.taskId === "T1" &&
              row.round !== null &&
              row.attempt !== null &&
              row.durationMs !== null,
          ),
        ).toBe(true);
        expect(logs.reduce((sum, row) => sum + (row.toolCount ?? 0), 0)).toBe(
          calls.length,
        );
        expect(logs.filter((row) => row.finishReason === "stop")).toHaveLength(
          1,
        );
        expect(logs.length).toBeGreaterThanOrEqual(discover ? 2 : 1);
        expect(
          JSON.stringify(await readSources(candidate)) ===
            JSON.stringify(before),
        ).toBe(true);
        if (discover) {
          expect(calls).toContainEqual({ name: "read_file", ok: true });
          expect(
            code.files.some(
              (f) =>
                f.content.includes(moduleName) &&
                f.content.includes("onStep" + suffix),
            ),
          ).toBe(true);
        } else expect(calls).toHaveLength(0);
        await writeChanges(
          candidate,
          {
            summary: prompt,
            files: [
              {
                path: "src/App.tsx",
                action: "modify",
                description: "入口组件",
              },
            ],
          },
          code,
        );
        await buildAndVerify(candidate, {
          verifyInteraction: async (frame) => {
            if (!discover) {
              await expect(frame.locator("main")).toHaveText("准备就绪");
              return;
            }
            const count = frame.locator("output");
            await expect(count).toHaveText("0");
            await frame.getByRole("button", { name: "增加" }).click();
            await expect(count).toHaveText("3");
          },
        });
      } finally {
        await dispose();
      }
    },
  );
}

import { expect, test } from "@playwright/test";
import { NextResponse } from "next/server";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { readSources } from "../src/server/agent/files";
import { generateCandidate } from "../src/server/agent/generate";
import { FRAMEWORKS } from "../src/server/lib/framework";
import { projectFiles } from "../src/server/lib/project-files";
import { resolveGuest } from "../src/server/services/guest.service";
import { claimNextJob, stopJob } from "../src/server/services/job.service";
import { acceptPrompt } from "../src/server/services/project.service";
import { publishVersion } from "../src/server/services/version.service";
import { createTestDatabase } from "./helpers/database";

const task = (
  id: string,
  path: string,
  action: "create" | "modify",
  dependencies: string[] = [],
) => ({
  id,
  goal: "显示书名",
  acceptance: ["可见书名"],
  dependencies,
  files: [{ path, action, description: "书架" }],
});
const plan = (...tasks: ReturnType<typeof task>[]) => ({
  delivery: { scope: "书架", simplified: [], deferred: [], limitations: [] },
  spec: { goal: "展示书籍", interfaces: "书籍卡片", design: "列表" },
  tasks,
});
const code = (path: string, content: string) => ({
  files: [{ path, content }],
});
const read = (path: string) => [
  {
    id: "file",
    type: "function",
    function: { name: "read_file", arguments: JSON.stringify({ path }) },
  },
];

for (const name of ["vue3", "react"] as const) {
  test(`F1.4 ${name} 纠正错误入口、恢复 T2、只改子组件并按请求计费`, async () => {
    const { db, url, dispose } = await createTestDatabase();
    const dataRoot = dirname(fileURLToPath(url));
    const storage = projectFiles(dataRoot);
    const framework = FRAMEWORKS[name];
    const vue = name === "vue3";
    const other = vue ? FRAMEWORKS.react : FRAMEWORKS.vue3;
    const component = vue
      ? "src/components/Card.vue"
      : "src/components/Card.tsx";
    const card = vue
      ? '<script setup lang="ts">const title="春天"</script><template><p>{{title}}</p></template>'
      : "export default function Card(){return <p>春天</p>}";
    const app = vue
      ? '<script setup lang="ts">import Card from "./components/Card.vue"</script><template><Card/></template>'
      : 'import Card from "./components/Card"; export default function App(){return <Card/>}';
    const first = task("T1", component, "create");
    const entry = (path: string) => task("T2", path, "modify", [component]);
    const replies = [
      plan(first, entry(other.app)),
      plan(first, entry(framework.app)),
      code(component, card),
      read(framework.app),
      " ",
      read(framework.app),
      code(other.app, "INVALID_DELIVERY"),
      code(framework.app, app),
      plan(task("T1", component, "modify")),
      read(component),
      code(component, card.replace("春天", "秋天")),
    ];
    const requests: { messages: { role: string; content: string }[] }[] = [];
    const env = process.env,
      fetch = globalThis.fetch;
    try {
      process.env = {
        ...env,
        DEEPSEEK_API_KEY: "offline",
        MODEL_MAX_RETRIES: "2",
        PROJECT_TOKEN_LIMIT: String(replies.length * 10),
      };
      globalThis.fetch = async (_url, init) => {
        const result = replies[requests.length];
        requests.push(JSON.parse(String(init?.body)));
        if (!result) throw new Error("额外模型调用");
        const calls = Array.isArray(result);
        const message = calls
          ? { content: null, tool_calls: result }
          : {
              content:
                typeof result === "string" ? result : JSON.stringify(result),
            };
        return Response.json({
          choices: [
            {
              finish_reason: calls ? "tool_calls" : "stop",
              message: { role: "assistant", ...message },
            },
          ],
          usage: { total_tokens: 10 },
        });
      };
      const guest = await resolveGuest(db, new NextResponse().cookies, false);
      const prompt = "做个书架";
      const job = await acceptPrompt(db, guest, prompt);
      const { projectId, jobId } = job;
      await db.project.update({
        where: { id: projectId },
        data: { framework: name },
      });
      await claimNextJob(db);
      const candidate = await storage.candidateDirectory(projectId, jobId);
      const delivery = await generateCandidate(db, {
        ...job,
        framework,
        prompt,
        dataRoot,
        candidate,
      });
      expect(delivery).toEqual(plan(first).delivery);
      const initial = requests[0].messages[0].content;
      expect(initial).toContain(framework.app);
      const retry = requests[1].messages[0].content;
      expect(retry).toContain(initial);
      expect(retry.slice(initial.length)).toContain(framework.app);
      expect(requests[5].messages.map((m) => m.role)).toEqual([
        "system",
        "user",
      ]);
      expect(requests[5].messages[0].content).toContain("剩余 14 次");
      expect(requests[5].messages[0].content).toContain("read_file");
      expect(requests[6].messages.at(-1)?.role).toBe("tool");
      expect(requests[7].messages[0].content).toContain("未通过校验");
      expect(JSON.stringify(requests[7])).not.toContain("INVALID_DELIVERY");
      expect(await readSources(candidate, undefined, framework)).toMatchObject({
        [framework.app]: app,
        [component]: card,
      });
      // Supply a snapshot fixture only. Real Vue compilation belongs to F1.5.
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
      const previous = await publishVersion(db, jobId, dataRoot);
      const change = "只把卡片书名改成秋天";
      const next = await acceptPrompt(db, guest, change, projectId);
      await claimNextJob(db);
      const updated = await storage.candidateDirectory(projectId, next.jobId);
      await generateCandidate(db, {
        ...next,
        framework,
        prompt: change,
        dataRoot,
        candidate: updated,
        baseline: previous.sourcePath,
      });
      expect(await readSources(updated, undefined, framework)).toMatchObject({
        [framework.app]: app,
        [component]: card.replace("春天", "秋天"),
      });
      expect(requests).toHaveLength(replies.length);
      for (const { messages } of requests) {
        const instructions = messages
          .slice(0, 2)
          .map((m) => m.content)
          .join("\n");
        expect(instructions).toContain(framework.app);
        expect(instructions).not.toMatch(
          vue
            ? /React|\.tsx|recharts|lucide-react|src\/hooks/i
            : /Vue|src\/composables/i,
        );
        if (vue) {
          expect(instructions).toContain('<script setup lang="ts">');
          expect(instructions).toContain("<template>");
          expect(instructions).toContain("src/styles.css");
        }
      }
      const logs = await db.usageLog.findMany({ where: { projectId } });
      expect(logs).toHaveLength(replies.length);
      expect(logs.every((l) => l.totalTokens === 10)).toBe(true);
      expect(logs.filter((l) => l.errorCode === "FILE_MISMATCH")).toHaveLength(
        2,
      );
      expect(logs.reduce((sum, l) => sum + (l.toolCount ?? 0), 0)).toBe(3);
      expect(
        logs.filter((l) => l.recoveryStrategy === "task_recovery"),
      ).toHaveLength(1);
      expect(
        logs.filter((l) => l.jobId === jobId && l.taskId === "T1"),
      ).toHaveLength(1);
      await stopJob(db, next.jobId, "离线验证结束");
      await expect(
        acceptPrompt(db, guest, "再改颜色", projectId),
      ).rejects.toMatchObject({ code: "BUDGET_EXCEEDED" });
    } finally {
      process.env = env;
      globalThis.fetch = fetch;
      await dispose();
    }
  });
}

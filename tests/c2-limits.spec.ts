import { expect, test } from "@playwright/test";
import { validateTaskPlan } from "../src/server/agent/files";
import {
  parseModelOutput,
  PlanLimitError,
  type ModelOutput,
} from "../src/server/agent/protocol";

const sources = { "src/App.tsx": "default App" };

function planWith(fileCounts: number[]): ModelOutput<"taskPlan"> {
  let next = 0;
  return {
    spec: { goal: "计数", interfaces: "App", design: "按钮" },
    delivery: { scope: "计数", simplified: [], deferred: [], limitations: [] },
    tasks: fileCounts.map((count, i) => ({
      id: "T" + (i + 1),
      goal: "私有内容",
      acceptance: ["计数加一"],
      dependencies: [],
      files: Array.from({ length: count }, () => {
        const id = next++;
        return {
          path: id ? `src/utils/part${id}.ts` : "src/App.tsx",
          action: id ? "create" : "modify",
          description: "计数",
        };
      }),
    })),
  };
}

test("C2 五个任务八个变更文件可通过，未变更的旧文件不占额度", () => {
  const plan = planWith([2, 2, 2, 1, 1]);
  const result = parseModelOutput("taskPlan", JSON.stringify(plan), "stop");
  validateTaskPlan(result, { ...sources, "src/styles.css": "" }, false);
  expect(result).toEqual(plan);
});

for (const { counts, message } of [
  { counts: [1, 1, 1, 1, 1, 1], message: "任务数 6，最多 5" },
  { counts: [3, 3, 3], message: "变更文件数 9，最多 8" },
  {
    counts: [2, 2, 2, 1, 1, 1],
    message: "任务数 6，最多 5。变更文件数 9，最多 8",
  },
]) {
  test("C2 规划解析和持久化校验均只反馈超限数值 · " + message, () => {
    const plan = planWith(counts);
    for (const check of [
      () => parseModelOutput("taskPlan", JSON.stringify(plan), "stop"),
      () => validateTaskPlan(plan, sources, false),
    ]) {
      expect(check).toThrow(PlanLimitError);
      expect(check).toThrow(new Error(message));
    }
  });
}

test("C2 九个条目仅八个不同文件时标记首个超限位置", () => {
  const plan = planWith([3, 3, 3]);
  plan.tasks[2].files[2] = plan.tasks[1].files[0];
  const result = parseModelOutput("taskPlan", JSON.stringify(plan), "stop");
  expect(() => validateTaskPlan(result, sources, false)).toThrow(
    expect.objectContaining({
      code: "FILE_MISMATCH",
      diagnostic: { rule: "FILE_ENTRY_LIMIT", taskIndex: 3, fileIndex: 3 },
    }),
  );
});

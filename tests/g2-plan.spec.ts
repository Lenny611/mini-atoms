import { expect, test } from "@playwright/test";
import { FilePlanError, validateTaskPlan } from "../src/server/agent/files";
import { taskPlanPrompt } from "../src/server/agent/prompts";
import {
  MODEL_PROTOCOLS,
  parseModelOutput,
  renderSpec,
} from "../src/server/agent/protocol";

const index = {
  "src/App.tsx": "export default function App()",
  "src/styles.css": "",
};
const example = MODEL_PROTOCOLS.taskPlan;
const plan = parseModelOutput(
  "taskPlan",
  example.slice(example.indexOf("{")),
  "stop",
);
const [data, app] = plan.tasks;

test("G2 行星漫游按交付顺序规划，支持单文件增量修改", () => {
  validateTaskPlan(plan, index, false);
  const previousSpec = renderSpec(plan.spec);
  expect(previousSpec).toContain(plan.spec.interfaces);
  const prompt = taskPlanPrompt("调整配色", index, true, previousSpec);
  expect(JSON.parse(prompt.split("\n").at(-1)!)).toEqual({
    prompt: "调整配色",
    sourceIndex: index,
    previousSpec,
  });
  const style = {
    ...app,
    dependencies: ["src/App.tsx"],
    files: [{ ...app.files[0], path: "src/styles.css" }],
  };
  validateTaskPlan({ ...plan, tasks: [style] }, index, true);
  expect(() =>
    validateTaskPlan({ ...plan, tasks: [style] }, index, false),
  ).toThrow(FilePlanError);
});

test("G2 拒绝空任务、非法字段、四文件任务及过长 SPEC", () => {
  for (const tasks of [
    [],
    ...[
      { id: " " },
      { goal: "" },
      { status: "completed" },
      { acceptance: [] },
      { files: [] },
      { files: Array(4).fill(data.files[0]) },
    ].map((change) => [{ ...data, ...change }]),
  ]) {
    expect(() =>
      parseModelOutput("taskPlan", JSON.stringify({ ...plan, tasks }), "stop"),
    ).toThrow("不符合文件协议");
  }
  const spec = {
    ...plan.spec,
    goal: "a".repeat(
      3000 - renderSpec(plan.spec).length + plan.spec.goal.length,
    ),
  };
  const parse = () =>
    parseModelOutput("taskPlan", JSON.stringify({ ...plan, spec }), "stop");
  expect(renderSpec(parse().spec)).toHaveLength(3000);
  spec.goal += "a";
  expect(parse).toThrow("不符合文件协议");
});

test("G2 拒绝重复编号、前向依赖、自依赖、缺失或越界依赖", () => {
  for (const tasks of [
    [data, { ...app, id: data.id }],
    [app, data],
    [{ ...data, dependencies: ["src/App.tsx"] }, app],
    [{ ...data, dependencies: app.dependencies }, app],
    ...[
      "src/utils/missing.ts",
      "../secret",
      "src/main.tsx",
      "src/utils/Planets.ts",
    ].map((path) => [data, { ...app, dependencies: [path] }]),
  ]) {
    expect(() => validateTaskPlan({ ...plan, tasks }, index, false)).toThrow(
      FilePlanError,
    );
  }
});

test("G2 整份计划检查跨任务重复、路径别名、操作和基线", () => {
  for (const file of [
    data.files[0],
    { ...data.files[0], path: "src/utils/Planets.ts" },
    { ...data.files[0], path: "src/utils/../plans.ts" },
    { ...data.files[0], path: "src/main.tsx" },
    { ...data.files[0], path: "src/styles.css" },
    { ...app.files[0], path: "src/utils/missing.ts" },
  ]) {
    const tasks = [data, { ...app, files: [...app.files, file] }];
    expect(() => validateTaskPlan({ ...plan, tasks }, index, false)).toThrow(
      FilePlanError,
    );
  }
});

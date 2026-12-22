import { expect, test } from "@playwright/test";
import { validateTaskPlan } from "../src/server/agent/files";
import { taskPlanPrompt } from "../src/server/agent/prompts";
import {
  parseModelOutput,
  renderSpec,
  type ModelOutput,
} from "../src/server/agent/protocol";

const index = { "src/App.tsx": "default App", "src/styles.css": "" };
function parse(value: unknown) {
  return parseModelOutput("taskPlan", JSON.stringify(value), "stop");
}

function task(goal: string, acceptance: string[], path = "src/App.tsx") {
  return {
    id: "T1",
    goal,
    acceptance,
    dependencies: [],
    files: [{ path, action: "modify" as const, description: goal }],
  };
}

const counter: ModelOutput<"taskPlan"> = {
  delivery: {
    scope: "加减与重置",
    simplified: [],
    deferred: [],
    limitations: [],
  },
  spec: {
    goal: "加一、减一、重置计数",
    interfaces: "默认导出 App",
    design: "显示当前数值和三个按钮",
  },
  tasks: [task("操作计数器", ["加一显示 1", "减一回到 0", "重置归零"])],
};

test("C1 简单需求可用一个任务交付，无需虚构简化或延后项", () => {
  const plan = parse(counter);
  validateTaskPlan(plan, index, false);
  expect(plan).toEqual(counter);
});

const ledger = {
  goal: "新增收支，查看余额、分类统计和月合计，支持深色模式",
  interfaces: "storage 的 rows 键保存带分类、时间和金额的收支记录",
  design: "新增收入 100、支出 30 后显示余额 70",
};

test("C1 旧版 SPEC 可用于仅改配色，任务只更新样式", () => {
  const previousSpec = renderSpec(ledger);
  const prompt = taskPlanPrompt("仅改为蓝色", index, true, previousSpec);
  expect(JSON.parse(prompt.split("\n").at(-1)!)).toEqual({
    prompt: "仅改为蓝色",
    sourceIndex: index,
    previousSpec,
  });
  const edit = parse({
    ...counter,
    delivery: { ...counter.delivery, scope: "仅调整主色" },
    spec: { ...ledger, design: ledger.design + "，主色改为蓝色" },
    tasks: [task("调整主色", ["主色为蓝色"], "src/styles.css")],
  });
  validateTaskPlan(edit, index, true);
  expect(edit.spec.interfaces).toEqual(ledger.interfaces);
  expect(edit.tasks.flatMap((t) => t.files.map((f) => f.path))).toEqual([
    "src/styles.css",
  ]);
});

test("C1 多功能记账区分本轮范围、简化、延后及模板限制", () => {
  const delivery = {
    scope: "收支记录、分类统计、月报和深色模式",
    simplified: ["月报仅展示月合计"],
    deferred: ["预算管理", "本地导出"],
    limitations: ["多账户跨设备同步需要外部服务"],
  };
  const plan = parse({
    delivery,
    spec: ledger,
    tasks: [
      task(ledger.goal, [
        ledger.design,
        "分类和月合计随记录更新",
        "可切换深色模式",
      ]),
    ],
  });
  validateTaskPlan(plan, index, false);
  expect(plan.delivery).toEqual(delivery);
  const execution = renderSpec(plan.spec) + JSON.stringify(plan.tasks);
  for (const text of ["预算管理", "本地导出", "多账户"])
    expect(execution).not.toContain(text);
});

test("C1 拒绝缺失、空白、类型错误或混入执行字段的交付说明", () => {
  const valid = counter.delivery;
  for (const delivery of [
    undefined,
    { ...valid, scope: " " },
    { ...valid, deferred: ["\t"] },
    { ...valid, simplified: "无" },
    { ...valid, limitations: null },
    { ...valid, tasks: counter.tasks },
  ]) {
    expect(() => parse({ ...counter, delivery })).toThrow("不符合文件协议");
  }
});

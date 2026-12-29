import { test, expect } from "@playwright/test";
import { sourceIndex } from "../src/server/agent/source-index";

const path = "src/components/Row.vue";
const summary = (script: string) =>
  sourceIndex({
    [path]: `<script setup lang="ts">\n${script}\n</script><template><p>PRIVATE</p></template>`,
  })[path];

test("F1.3 Vue 摘要保留组件依赖、关联类型和事件，排除实现、注释及默认值", () => {
  const result = summary(`
    import Child from "./Child.vue"
    import type { Row } from "../utils/types"
    type Unused = { PRIVATE: true }
    type Item = { row: Row }
    interface Base { title?: string }
    interface Props extends Base { item: Item }
    const { title } = withDefaults(defineProps<Props>(), { title: "PRIVATE" })
    const emit = defineEmits<{ /* PRIVATE */ select: [id: number]; (e: "reset"): void }>()
    const state = "PRIVATE"
    function internal() { throw Error("PRIVATE") }
    throw new Error("not executed")
  `);
  expect(result).toContain('import Child from "./Child.vue"');
  expect(result).toContain('from "../utils/types"');
  expect(result).toContain("defineProps<Props>");
  expect(result).toContain("item: Item");
  expect(result).toContain("title?: string");
  expect(result).toContain("row: Row");
  expect(result).toContain("select:");
  expect(result).toContain('"reset"');
  expect(result).not.toMatch(/PRIVATE|Unused|internal|not executed/);
});

test("F1.3 运行时声明只收录静态名称，不推测动态属性", () => {
  const result = summary(`
    defineProps({ title: { default: "PRIVATE" }, [unknown]: String })
    const emit = defineEmits(["add", "delete", ...extra])
  `);
  expect(result).toContain("title");
  expect(result).toContain('"add","delete"');
  expect(result).not.toMatch(/PRIVATE|unknown|extra/);
  expect(result).toContain("读取源码");
});

test("F1.3 不完整和超长的 Vue 声明保留路径和读取提示，其他签名仍可用", () => {
  for (const source of [
    '<script setup lang="ts">defineProps<{broken: }>()</script>',
    '<script setup lang="ts">defineProps<{incomplete: true}>()',
    '<script src="./unknown.ts"></script>',
    "<template><main/></template>",
  ])
    expect(sourceIndex({ [path]: source })[path]).toContain("读取源码");
  const result = summary(
    `defineProps<{ ${"x".repeat(2000)}: string }>(); defineEmits<{ save: [] }>()`,
  );
  expect(result.length).toBeLessThanOrEqual(1500);
  expect(result).toContain("save");
  expect(result).toContain("读取源码");
  expect(result).not.toContain("xxxx");
});

import { test, expect } from "@playwright/test";
import { pollInterval, visibleProgress } from "../src/lib/generation";

test("活跃任务查询临时失败时继续轮询，终止或失去权限后停止", () => {
  expect(pollInterval()).toBe(false);
  expect(pollInterval("active")).toBeGreaterThan(0);
  expect(pollInterval("active", 503)).toBeGreaterThan(0);
  expect(pollInterval("active", 403)).toBe(false);
  expect(pollInterval("active", 404)).toBe(false);
});

test("任务进行中或新版本尚未就绪时不显示完成", () => {
  expect(visibleProgress(0, false)).toBe(0);
  expect(visibleProgress(74, true)).toBe(74);
  expect(visibleProgress(100, false)).toBeLessThan(100);
  expect(visibleProgress(undefined, false)).toBeUndefined();
  expect(visibleProgress(undefined, true)).toBe(100);
});

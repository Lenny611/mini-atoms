import { expect, test } from "@playwright/test";
import { previewStorage } from "../src/components/workspace/previewStorage";

test("F2.2 历史帧初始化和就绪后均不写入，刷新时读取正式版最新数据", () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const key = "mini-atoms:storage:app";
  let stored = '[["count","1"]]';
  const writes: string[] = [];
  const snapshots: unknown[] = [];
  const target = {
    postMessage: (data: unknown) => snapshots.push(data),
  };
  const init = { type: "mini-atoms:storage:init" };
  const write = { type: "mini-atoms:storage:write", key: "count", value: "2" };
  const onError = () => {
    throw new Error("存储读写失败");
  };
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (name: string) => (name === key ? stored : null),
      setItem(name: string, value: string) {
        writes.push(name);
        stored = value;
      },
    },
  });
  try {
    const trial = previewStorage("app", onError, true);
    const live = previewStorage("app", onError, false);
    trial.receive(target, init, true);
    trial.receive(target, write, true);
    expect(trial.commit()).toBe(true);
    trial.receive(target, { ...write, value: null }, false);
    expect(writes).toEqual([]);
    live.receive(target, { ...write, value: "3" }, false);
    const reload = previewStorage("app", onError, true);
    reload.receive(target, init, true);
    trial.receive(target, write, false);
    expect(reload.commit()).toBe(true);
    expect(snapshots).toEqual([
      { type: "mini-atoms:storage:snapshot", items: { count: "1" } },
      { type: "mini-atoms:storage:snapshot", items: { count: "3" } },
    ]);
    expect(writes).toEqual([key]);
    expect(stored).toBe('[["count","3"]]');
  } finally {
    if (original) Object.defineProperty(globalThis, "localStorage", original);
    else Reflect.deleteProperty(globalThis, "localStorage");
  }
});

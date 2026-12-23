import { resolve } from "node:path";
import { expect, test } from "@playwright/test";
import { createReadTools } from "../src/server/agent/read-tools";

function reader(source: string) {
  const run = createReadTools(resolve("templates/react"), {
    "SPEC.md": source,
  });
  return async (
    name: string,
    args: object,
    fresh: boolean,
    limit = Infinity,
  ) => {
    const details = {};
    const result = await run(name, args, limit, details);
    expect(details).toMatchObject({ newInformation: fresh });
    return result;
  };
}

test("R1 按实际覆盖行判断重叠读取，别名和参数变化不算新进展", async () => {
  const run = reader("first\r\nsecond\r\nthird\r\nlast");
  const path = "SPEC.md";
  await run("read_file", { path, endLine: 2 }, true);
  await run(
    "read_file",
    { path: "./SPEC.md", startLine: 2, endLine: 2 },
    false,
  );
  await run("read_file", { path, startLine: 2, endLine: 4 }, true);
  await run("read_file", { path }, false);
  await run("read_file", { path, startLine: 5 }, false);
  await run("read_file", { path: "src/storage.ts" }, true);
  await run("read_file", { path: "src/storage.ts" }, false);
});

test("R1 长行分页仅实际发出的字符计入进展，合并相邻区间", async () => {
  const run = reader("head\n" + "字".repeat(500));
  const args = { path: "SPEC.md", startLine: 2 };
  const first = await run("read_file", args, true, 200);
  if (!first.ok || !first.truncated) throw new Error("缺少续页");
  await run("read_file", args, false, 150);
  const next = { ...args, cursor: first.nextCursor };
  await run("read_file", next, true);
  await run("read_file", next, false);
  await run("read_file", args, false);
  await run("read_file", { path: args.path, cursor: "5" }, false);
  await run("read_file", { path: args.path }, true);
});

test("R1 相同查询命中、空结果与重复列目录不计进展，续页新命中可计入", async () => {
  const run = reader(
    ("marker_start" + "x".repeat(130) + "marker_end\n").repeat(33),
  );
  await run("list_files", {}, true);
  await run("list_files", { path: "./" }, false);
  await run("search_files", { query: "missing" }, false);
  await run("search_files", { query: "marker_start" }, true);
  await run("search_files", { query: "marker_end" }, false);
  await run("search_files", { query: "marker_start", cursor: "30" }, true);
  await run("search_files", { query: "marker_end", cursor: "29" }, false);
});

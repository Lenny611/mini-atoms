import { link, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, expect } from "@playwright/test";
import { createReadTools, readTools } from "../src/server/agent/read-tools";

let root: string;
let candidate: string;
test.beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "mini-g0-"));
  candidate = join(root, "candidate");
  await mkdir(join(candidate, "src/components"), { recursive: true });
});
test.afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

test("G0.1 目录与字面搜索分页仅限可见源码和当前任务文档", async () => {
  const names = Array.from(
    { length: 101 },
    (_, i) => `src/components/Part${i}.tsx`,
  ).sort();
  for (const name of names)
    await writeFile(
      join(candidate, name),
      "// hello\nexport const value = '[x]';",
    );
  await writeFile(join(candidate, ".env"), "[x]");
  await writeFile(join(candidate, "vite.config.ts"), "[x]");
  await mkdir(join(candidate, "dist"));
  await writeFile(join(candidate, "dist/index.js"), "[x]");
  const run = createReadTools(candidate, {
    "SPEC.md": "[x]",
    "plan.json": "{}",
  });
  expect(await run("list_files", {})).toEqual({
    ok: true,
    truncated: false,
    entries: [
      { path: "SPEC.md", type: "file", readOnly: true },
      { path: "plan.json", type: "file", readOnly: true },
      { path: "src", type: "directory" },
    ],
  });
  expect(await run("list_files", { path: "src" })).toMatchObject({
    entries: [{ path: "src/components", type: "directory" }],
  });
  const path = "src/components";
  const first = await run("list_files", { path });
  if (!("entries" in first)) throw new Error("缺少目录");
  expect(first.entries.map((x) => x.path)).toEqual(names.slice(0, 100));
  expect(
    await run("list_files", { path, cursor: first.nextCursor }),
  ).toMatchObject({ truncated: false, entries: [{ path: names[100] }] });
  const matches = await run("search_files", { query: "[x]" });
  if (!("matches" in matches)) throw new Error("缺少匹配项");
  expect(matches.matches).toHaveLength(30);
  expect(matches.matches[0]).toMatchObject({ path: "SPEC.md", line: 1 });
  expect(matches.matches[1]).toMatchObject({ path: names[0], line: 2 });
  expect(
    await run("search_files", { query: "[x]", cursor: matches.nextCursor }),
  ).toMatchObject({ truncated: true, nextCursor: "60" });
  expect(
    await run("search_files", { path, query: "[x]", cursor: "90" }),
  ).toMatchObject({
    truncated: false,
    matches: names.slice(90).map((path) => ({ path })),
  });
  expect(await run("search_files", { query: ".*" })).toEqual({
    ok: true,
    truncated: false,
    matches: [],
  });
});

test("G0.1 行范围、超长单行和文档续读", async () => {
  const long = "🪐".repeat(7000);
  const path = "SPEC.md";
  const run = createReadTools(candidate, {
    [path]: ["start", long, ...Array(300).fill("x")].join("\r\n"),
  });
  expect(
    await run("read_file", { path, startLine: 1, endLine: 1 }),
  ).toMatchObject({ content: "1: start", truncated: false });
  const params = { path, startLine: 2, endLine: 2 };
  const head = await run("read_file", params);
  if (!("content" in head)) throw new Error("缺少内容");
  expect(head.content.length).toBeLessThanOrEqual(12000);
  const tail = await run("read_file", { ...params, cursor: head.nextCursor });
  if (!("content" in tail)) throw new Error("缺少后续内容");
  expect(head.content.slice(3) + tail.content.slice(3)).toBe(long);
  const lines = await createReadTools(candidate, {
    "plan.json": Array(301).fill("x").join("\n"),
  })("read_file", { path: "plan.json" });
  if (!("content" in lines)) throw new Error("缺少行");
  expect(lines.content.trimEnd().split("\n")).toHaveLength(300);
  expect(lines.truncated).toBe(true);
});

test("G0.1 拒绝未知工具、非法参数、越界与链接，不泄露主机路径", async () => {
  const path = "src/App.tsx";
  const run = createReadTools(candidate);
  expect(readTools.map((x) => x.function.name)).toEqual([
    "list_files",
    "read_file",
    "search_files",
  ]);
  for (const name of ["write_file", "constructor", "__proto__"])
    expect(await run(name, {})).toMatchObject({ ok: false });
  for (const args of [
    { path, startLine: 0 },
    { path, startLine: 2, endLine: 1 },
    { path, cursor: "-1" },
    { path, projectId: "other" },
  ])
    expect(await run("read_file", args)).toMatchObject({ ok: false });
  expect(await run("search_files", { query: " " })).toMatchObject({
    ok: false,
  });
  for (const bad of [
    "../other",
    "/etc/passwd",
    "src/../../app",
    ".env",
    "node_modules",
    "vite.config.ts",
    "dist",
    "src\\App.tsx",
  ]) {
    for (const name of ["read_file", "list_files", "search_files"]) {
      const args =
        name === "search_files"
          ? { path: bad, query: "secret" }
          : { path: bad };
      expect(await run(name, args)).toEqual({ ok: false, error: "NOT_FOUND" });
    }
  }
  const other = join(root, "other");
  await writeFile(other, "secret");
  for (const create of [symlink, link]) {
    await create(other, join(candidate, path));
    const bad = createReadTools(candidate);
    for (const [name, args] of [
      ["read_file", { path }],
      ["list_files", {}],
      ["search_files", { query: "secret" }],
    ] as const)
      expect(await bad(name, args)).toEqual({
        ok: false,
        error: "UNAVAILABLE",
      });
    await rm(join(candidate, path));
  }
});

test("G0.1 工具返回按剩余字符预算缩小分页，保留有效 JSON", async () => {
  const path = "SPEC.md";
  const run = createReadTools(candidate, { [path]: '"'.repeat(2000) });
  const result = await run("read_file", { path }, 500);
  expect(JSON.stringify(result).length).toBeLessThanOrEqual(500);
  expect(result).toMatchObject({ ok: true, truncated: true });
  expect(await run("read_file", { path }, 32)).toEqual({
    ok: false,
    error: "RESULT_TOO_LARGE",
  });
});

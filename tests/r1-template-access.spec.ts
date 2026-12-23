import { expect, test } from "@playwright/test";
import { mkdir, readFile, symlink, unlink, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import {
  FilePlanError,
  prepareCandidate,
  readSources,
  readToolSources,
  writeChanges,
} from "../src/server/agent/files";
import { createReadTools } from "../src/server/agent/read-tools";

const template = resolve("templates/react");
const files = [
  "package.json",
  "src/main.tsx",
  "src/base.css",
  "src/storage.ts",
];
async function candidate(dir: string, base = template) {
  await mkdir(dir);
  await prepareCandidate(base, dir);
  return dir;
}

test("R1a 首建与修改只展示固定路径，搜索与读取共用依赖摘要", async ({}, info) => {
  const base = await candidate(info.outputPath("base"));
  const next = await candidate(info.outputPath("next"), base);
  const dependencies = { react: "^19.0.0", "@example/book": "~2.0.1" };
  await writeFile(
    join(next, "package.json"),
    JSON.stringify({
      scripts: { build: "hidden-flag" },
      dependencies,
      devDependencies: { unlisted: "hidden-flag" },
    }),
  );
  await writeFile(join(next, "package-lock.json"), "hidden-flag");
  const run = createReadTools(next);
  const root = await run("list_files", {});
  expect(root).toMatchObject({
    entries: [
      { path: "package.json", readOnly: true, summary: "dependencies" },
      { path: "src", type: "directory" },
    ],
  });
  const src = await run("list_files", { path: "src" });
  const view = await readToolSources(next);
  expect(JSON.parse(view["package.json"])).toEqual({ dependencies });
  for (const path of files) {
    const value = await run("read_file", { path });
    expect(value).toMatchObject({ ok: true, readOnly: true, truncated: false });
    if (!("content" in value)) throw new Error("缺少模板正文");
    if (path === "package.json")
      expect(value).toMatchObject({ summary: "dependencies" });
    else {
      expect(src).toMatchObject({
        entries: expect.arrayContaining([
          expect.objectContaining({ path, readOnly: true }),
        ]),
      });
      expect(view[path]).toBe(await readFile(join(next, path), "utf8"));
    }
    expect(value.content.replace(/^\d+: /gm, "")).toBe(view[path]);
    const query =
      path === "package.json" ? "@example/book" : view[path].split("\n")[0];
    expect(await run("search_files", { query })).toMatchObject({
      matches: expect.arrayContaining([
        expect.objectContaining({ path, readOnly: true }),
      ]),
    });
  }
  expect(await run("search_files", { query: "hidden-flag" })).toMatchObject({
    matches: [],
  });
  for (const path of [
    "package-lock.json",
    "vite.config.ts",
    "index.html",
    "tsconfig.json",
    "../package.json",
    "src/../package.json",
  ])
    expect(await run("read_file", { path })).toEqual({
      ok: false,
      error: "NOT_FOUND",
    });
  const page = await run("read_file", { path: "package.json" }, 155);
  if (!page.ok || !page.truncated) throw new Error("缺少依赖摘要续页");
  expect(JSON.stringify(page).length).toBeLessThanOrEqual(155);
  const tail = await run("read_file", {
    path: "package.json",
    cursor: page.nextCursor,
  });
  expect(tail).toMatchObject({
    ok: true,
    readOnly: true,
    summary: "dependencies",
  });
  expect(JSON.stringify([root, page, tail])).not.toContain("hidden-flag");
});

test("R1a 模板快照按候选和任务隔离，缺失或损坏时不回退", async ({}, info) => {
  const a = await candidate(info.outputPath("a"));
  const b = await candidate(info.outputPath("b"));
  const path = "src/storage.ts";
  await writeFile(join(a, path), "// alpha");
  const first = createReadTools(a);
  await first("list_files", {});
  await writeFile(join(a, path), "// beta");
  expect(await first("read_file", { path })).toMatchObject({
    content: "1: // alpha",
  });
  expect(await createReadTools(a)("read_file", { path })).toMatchObject({
    content: "1: // beta",
  });
  expect(await createReadTools(b)("read_file", { path })).toMatchObject({
    content: expect.stringContaining("export const storage"),
  });
  for (const text of [
    "{",
    '{"dependencies":{"react":42}}',
    '{"dependencies":{"react":"file:private"}}',
    null,
  ]) {
    const file = join(a, "package.json");
    if (text === null) await unlink(file);
    else await writeFile(file, text);
    const run = createReadTools(a);
    const details = {};
    expect(
      await run("read_file", { path: "package.json" }, Infinity, details),
    ).toEqual({ ok: false, error: "NOT_FOUND" });
    expect(details).toMatchObject({ failureReason: "UNKNOWN" });
    expect(await run("read_file", { path })).toMatchObject({
      content: "1: // beta",
    });
  }
  await symlink(join(b, "package.json"), join(a, "package.json"));
  expect(
    await createReadTools(a)("read_file", { path: "package.json" }),
  ).toEqual({ ok: false, error: "UNAVAILABLE" });
});

test("R1a 只读模板不进入业务索引，混合交付整批拒绝", async ({}, info) => {
  const dir = await candidate(info.outputPath("app"));
  const before = await readSources(dir);
  expect(Object.keys(before).sort()).toEqual(["src/App.tsx", "src/styles.css"]);
  for (const path of files) {
    const original = await readFile(join(dir, path), "utf8");
    const changes = [
      { path: "src/App.tsx", content: "changed" },
      { path, content: "forbidden" },
    ];
    for (const planned of [changes.slice(0, 1), changes])
      await expect(
        writeChanges(
          dir,
          {
            summary: "修改界面",
            files: planned.map(({ path }) => ({
              path,
              action: "modify",
              description: "修改",
            })),
          },
          { files: changes },
        ),
      ).rejects.toThrow(FilePlanError);
    expect(await readSources(dir)).toEqual(before);
    expect(await readFile(join(dir, path), "utf8")).toBe(original);
  }
});

import { expect, test } from "@playwright/test";
import {
  cp,
  mkdir,
  readFile,
  truncate,
  unlink,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { buildAndVerify } from "../src/server/agent/build";
import {
  prepareCandidate,
  readBuildSources,
  readSources,
} from "../src/server/agent/files";
import { FRAMEWORKS } from "../src/server/lib/framework";
import { SANDBOX_LIMITS, SandboxError } from "../src/server/sandbox/protocol";

test("F3.6 源码索引与构建快照限制单文件、总量和数量", async ({}, info) => {
  const root = info.outputPath("candidate");
  await mkdir(root);
  await prepareCandidate(FRAMEWORKS.react.template, root);
  const snapshot = () => readBuildSources(root, FRAMEWORKS.react);
  expect([...(await snapshot()).keys()].sort()).toEqual([
    "src/App.tsx",
    "src/styles.css",
  ]);
  const file = join(root, "src/App.tsx");
  await truncate(file, SANDBOX_LIMITS.file + 1);
  await expect(readSources(root)).rejects.toMatchObject({ reason: "resource" });
  await expect(snapshot()).rejects.toMatchObject({ reason: "resource" });
  await truncate(file, 0);
  const dir = join(root, "src/utils");
  await mkdir(dir);
  for (let i = 0; i < SANDBOX_LIMITS.count; i++)
    await writeFile(join(dir, i + ".ts"), "");
  await expect(snapshot()).rejects.toMatchObject({ reason: "resource" });
  await unlink(join(dir, "0.ts"));
  await unlink(join(dir, "1.ts"));
  expect((await snapshot()).size).toBe(SANDBOX_LIMITS.count);
  for (let i = 2; i < 7; i++)
    await truncate(join(dir, i + ".ts"), SANDBOX_LIMITS.file);
  await expect(snapshot()).rejects.toMatchObject({ reason: "resource" });
});

test("F3.6 封存目录清理后复核未发布副本，拒绝同长度源码和产物替换", async ({}, info) => {
  test.setTimeout(60_000);
  const root = info.outputPath("candidate");
  const copy = info.outputPath("version");
  await mkdir(root);
  await prepareCandidate(FRAMEWORKS.react.template, root);
  const app = "src/App.tsx";
  const source = "export default function App(){return <main>one</main>}";
  await writeFile(join(root, app), source);
  const verified = await buildAndVerify(root);
  await cp(root, copy, { recursive: true });
  await verified.check(copy);
  await writeFile(join(copy, app), source.replace("one", "two"));
  await expect(verified.check(copy)).rejects.toBeInstanceOf(SandboxError);
  await writeFile(join(copy, app), source);
  await verified.check(copy);
  const entry = join(copy, "dist/index.html");
  const content = await readFile(entry);
  await unlink(entry);
  content[0] ^= 1;
  await writeFile(entry, content);
  await expect(verified.check(copy)).rejects.toBeInstanceOf(SandboxError);
});

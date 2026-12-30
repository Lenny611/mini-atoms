import { expect, test } from "@playwright/test";
import {
  cp,
  link,
  mkdir,
  rename,
  rm,
  stat,
  symlink,
  truncate,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { readDist, withSealedDist } from "../src/server/sandbox/artifacts";
import { SANDBOX_LIMITS, SandboxError } from "../src/server/sandbox/protocol";

test.afterEach(async ({}, info) => {
  await rm(info.outputDir, { recursive: true, force: true });
});

const html =
  '<script type="module" src="./assets/main.js"></script><link rel="stylesheet" href="./assets/main.css">';
const entry = {
  file: "assets/main.js",
  isEntry: true,
  dynamicImports: ["src/App.tsx"],
  css: ["assets/main.css"],
};
const manifest = {
  "index.html": entry,
  "src/App.tsx": { file: "assets/App.js", imports: ["index.html"] },
};
async function build(root: string) {
  const dist = join(root, "dist");
  await mkdir(join(dist, "assets"), { recursive: true });
  await mkdir(join(dist, ".vite"));
  await writeFile(join(dist, ".vite/manifest.json"), JSON.stringify(manifest));
  await writeFile(join(dist, "index.html"), html);
  await writeFile(join(dist, "assets/main.js"), "import('./App.js')");
  await writeFile(join(dist, "assets/App.js"), "export default 'text'");
  await writeFile(join(dist, "assets/main.css"), "body{}");
  return dist;
}

test("F3.4 清单覆盖动态资源，私有封存只保留预览文件并核对发布副本", async ({}, info) => {
  const files = await readDist(await build(info.outputPath("ok")));
  expect(files.size).toBe(4);
  expect(files.has(".vite/manifest.json")).toBe(false);
  const copy = info.outputPath("unpublished");
  const directory = await withSealedDist(files, async (dist) => {
    expect((await stat(dist.directory)).mode & 0o077).toBe(0);
    expect(await dist.read()).toEqual(files);
    await cp(dist.directory, copy, { recursive: true });
    expect(await dist.read(copy)).toEqual(files);
    const path = join(copy, "assets/App.js");
    await rm(path);
    await writeFile(path, "export default 'next'");
    await expect(dist.read(copy)).rejects.toThrow(SandboxError);
    return dist.directory;
  });
  await expect(stat(directory)).rejects.toMatchObject({ code: "ENOENT" });
});

test("F3.4 拒绝缺入口、声明资源缺失、截断清单和未声明文件", async ({}, info) => {
  for (const [i, path] of [
    "index.html",
    ".vite/manifest.json",
    "assets/main.js",
    "assets/main.css",
    "assets/App.js",
  ].entries()) {
    const dist = await build(info.outputPath(String(i)));
    await rm(join(dist, path));
    await expect(readDist(dist)).rejects.toThrow(SandboxError);
  }
  const dist = await build(info.outputPath("malformed"));
  const entryPath = join(dist, "index.html");
  for (const source of [
    "<html></html>",
    html.replace("main.css", "missing.css"),
    html.replace("./assets/", "../assets/"),
  ]) {
    await writeFile(entryPath, source);
    await expect(readDist(dist)).rejects.toThrow(SandboxError);
  }
  await writeFile(entryPath, html);
  for (const contents of [
    "{",
    JSON.stringify({ "index.html": entry }),
    JSON.stringify({ "index.html": { ...entry, dynamicImports: [] } }),
  ]) {
    await writeFile(join(dist, ".vite/manifest.json"), contents);
    await expect(readDist(dist)).rejects.toThrow(SandboxError);
  }
});

test("F3.4 拒绝软硬链接、非普通文件、越界和超量输出", async ({}, info) => {
  const dist = await build(info.outputPath("bad"));
  const path = join(dist, "assets/App.js");
  const original = info.outputPath("original");
  await rename(path, original);
  await symlink(original, path);
  await expect(readDist(dist)).rejects.toThrow(SandboxError);
  await rm(path);
  await link(original, path);
  await expect(readDist(dist)).rejects.toThrow(SandboxError);
  await rm(path);
  await mkdir(path);
  await expect(readDist(dist)).rejects.toThrow(SandboxError);
  await rm(path, { recursive: true });
  await rename(original, path);
  await truncate(path, SANDBOX_LIMITS.file + 1);
  await expect(readDist(dist)).rejects.toThrow(SandboxError);
  await truncate(path, 1);
  const assets = join(dist, "assets");
  await rename(assets, info.outputPath("outside"));
  await symlink(info.outputPath("outside"), assets);
  await expect(readDist(dist)).rejects.toThrow(SandboxError);
});

test("F3.4 封存拒绝路径冲突，验证后增删替换均拒绝，失败清理", async ({}, info) => {
  const files = await readDist(await build(info.outputPath("changed")));
  for (const name of [
    "assets/MAIN.js",
    "../x.js",
    "assets/a.js.map",
    "assets/x/y.js",
  ]) {
    const invalid = new Map(files).set(name, Buffer.from("x"));
    await expect(withSealedDist(invalid, async () => {})).rejects.toThrow(
      SandboxError,
    );
  }
  let directory = "";
  await expect(
    withSealedDist(files, async (dist) => {
      directory = dist.directory;
      await dist.read();
      const extra = join(directory, "assets/new.js");
      await writeFile(extra, "x");
      await expect(dist.read()).rejects.toThrow(SandboxError);
      await rm(extra);
      const path = join(directory, "assets/App.js");
      await rm(path);
      await expect(dist.read()).rejects.toThrow(SandboxError);
      await writeFile(path, "export default 'next'");
      await dist.read();
    }),
  ).rejects.toThrow(SandboxError);
  await expect(stat(directory)).rejects.toMatchObject({ code: "ENOENT" });
});

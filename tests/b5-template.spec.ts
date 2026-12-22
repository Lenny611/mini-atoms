import { expect, test } from "@playwright/test";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

import { prepareCandidate } from "../src/server/agent/files";

const template = resolve("templates/react");

test("B5 固定模板独立类型检查与构建，资源使用版本相对路径", async () => {
  const root = await mkdtemp(join(tmpdir(), "mini-atoms-template-"));
  const cwd = join(root, "candidate");
  try {
    await mkdir(cwd);
    await prepareCandidate(template, cwd);
    // Share only the template's installed dependencies, outside the snapshot.
    await symlink(
      join(template, "node_modules"),
      join(root, "node_modules"),
      "dir",
    );
    const run = (bin: string, args: string[]) =>
      promisify(execFile)(join(root, "node_modules/.bin", bin), args, {
        cwd,
        env: { PATH: process.env.PATH, NODE_ENV: "production" },
      });
    await run("tsc", ["--noEmit"]);
    await run("vite", ["build"]);
    const html = await readFile(join(cwd, "dist/index.html"), "utf8");
    expect(html).toMatch(/src="\.\/assets\/[^"]+\.js"/);
    expect(html).toMatch(/href="\.\/assets\/[^"]+\.css"/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

import { test, expect } from "@playwright/test";
import {
  mkdtemp,
  readFile,
  readdir,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { projectFiles } from "../src/server/lib/project-files";

test("B1.3 候选文件按项目、任务隔离，不覆盖版本快照", async () => {
  const root = await mkdtemp(join(tmpdir(), "mini-atoms-"));
  try {
    const files = projectFiles(root);
    const baseline = await files.versionDirectory("p", "v1");
    await writeFile(join(baseline, "app.ts"), "v1");
    const first = await files.candidateDirectory("p", "j1");
    const second = await files.candidateDirectory("p", "j2");
    const other = await files.candidateDirectory("q", "j1");
    await files.createCandidateFile("p", "j1", "src/app.ts", "v2");
    expect(await readFile(join(first, "src/app.ts"), "utf8")).toBe("v2");
    expect(await readdir(second)).toEqual([]);
    expect(await readdir(other)).toEqual([]);
    expect(await readFile(join(baseline, "app.ts"), "utf8")).toBe("v1");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("B1.3 拒绝越界路径、目录链接和文件链接", async () => {
  const root = await mkdtemp(join(tmpdir(), "mini-atoms-"));
  try {
    const files = projectFiles(root);
    const first = await files.candidateDirectory("p", "j1");
    const second = await files.candidateDirectory("p", "j2");
    const create = (path: string) =>
      files.createCandidateFile("p", "j1", path, "new");
    await expect(files.candidateDirectory("../q", "j1")).rejects.toThrow();
    await expect(files.versionDirectory("p", "..")).rejects.toThrow();
    for (const path of [
      "../j2/app.ts",
      "src/../../app.ts",
      "..\\j2\\app.ts",
      join(second, "app.ts"),
    ]) {
      await expect(create(path)).rejects.toThrow("路径无效");
    }
    await symlink(second, join(first, "src"));
    await expect(create("src/app.ts")).rejects.toThrow("符号链接");
    await symlink(join(second, "app.ts"), join(first, "app.ts"));
    await expect(create("app.ts")).rejects.toMatchObject({ code: "EEXIST" });
    expect(await readdir(second)).toEqual([]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

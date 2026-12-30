import { expect, test } from "@playwright/test";
import { execFile } from "node:child_process";
import {
  copyFile,
  mkdir,
  mkdtemp,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { FRAMEWORKS } from "../src/server/lib/framework";
import { readDist } from "../src/server/sandbox/artifacts";
import { ApplicationFailure } from "../src/server/sandbox/protocol";
import { compilerProgress } from "../src/server/sandbox/compile";
import { driverFiles, templateRuntime } from "../src/server/sandbox/runtime";

const run = promisify(execFile);
let release: string;
test.beforeAll(async () => {
  test.setTimeout(60_000);
  release = await mkdtemp(join(tmpdir(), "ma-compile-"));
  await run(process.execPath, [
    resolve("node_modules/typescript/bin/tsc"),
    "-p",
    "tsconfig.worker.json",
    "--outDir",
    release,
  ]);
});
test.afterAll(async () => {
  if (release) await rm(release, { recursive: true, force: true });
});

// Only trusted fixtures run natively. The executor always requires bwrap.
for (const framework of ["react", "vue3"] as const) {
  test(
    "F3.4 " + framework + " 受限编译入口先检查源码，区分应用诊断并生成清单",
    async () => {
      test.setTimeout(60_000);
      const config = FRAMEWORKS[framework];
      const template = await templateRuntime(framework);
      const root = join(release, framework);
      const cwd = join(root, "app");
      await mkdir(join(cwd, "src"), { recursive: true });
      await symlink(template.modules, join(root, "node_modules"), "dir");
      for (const path of template.files)
        await copyFile(join(template.template, path), join(cwd, path));
      for (const file of driverFiles) {
        await mkdir(join(root, "server", file.split("/")[0]), {
          recursive: true,
        });
        await copyFile(
          join(release, "server", file),
          join(root, "server", file),
        );
      }
      const stages: string[] = [];
      async function compile(source: string, css = "") {
        stages.length = 0;
        await writeFile(join(cwd, config.app), source);
        await writeFile(join(cwd, config.styles), css);
        const driver = compilerProgress((stage) => stages.push(stage));
        const result = await run(
          process.execPath,
          [
            join(root, "server/sandbox/compile-entry.js"),
            framework,
            config.app,
            config.styles,
          ],
          { cwd, env: { NODE_ENV: "test" } },
        ).then(
          ({ stdout }) => ({ stdout, code: 0 }),
          (error: { stdout: string; code: number }) => error,
        );
        driver.observe(result.stdout);
        driver.finish(result.code, result.stdout);
      }
      const component = (script: string) =>
        framework === "react"
          ? script +
            "; export default function App(){return <form><input/><button>保存</button></form>}"
          : '<script setup lang="ts">' +
            script +
            "</script><template><form><input/><button>保存</button></form></template>";
      const valid = component("const amount = 1");
      await expect(
        compile(component('import data from "../package.json"')),
      ).rejects.toBeInstanceOf(ApplicationFailure);
      expect(stages).toEqual([]);
      if (framework === "vue3") {
        await expect(
          compile(valid.replace("<form>", '<form><img src="./secret" />')),
        ).rejects.toBeInstanceOf(ApplicationFailure);
        expect(stages).toEqual([]);
      }
      await expect(compile(valid, '@import "bad.css";')).rejects.toBeInstanceOf(
        ApplicationFailure,
      );
      expect(stages).toEqual([]);
      await expect(
        compile(component('const amount:number="12"')),
      ).rejects.toMatchObject({
        stage: "typecheck",
        message: expect.stringContaining(config.app),
      });
      expect(stages).toEqual(["typecheck"]);
      await expect(
        compile(valid, "main { @apply unknown-utility-test; }"),
      ).rejects.toMatchObject({
        stage: "build",
        message: expect.stringContaining(config.styles),
      });
      expect(stages).toEqual(["typecheck", "build"]);
      await compile(valid);
      expect(stages).toEqual(["typecheck", "build"]);
      const files = await readDist(join(cwd, "dist"));
      expect(files.has("index.html")).toBeTruthy();
      expect(
        [...files.keys()].some((file) => file.endsWith(".js")),
      ).toBeTruthy();
    },
  );
}

test("F3.4 超时、工具异常和缺少进度均不触发模型修复", () => {
  const driver = compilerProgress(() => {});
  expect(() => driver.finish(0, "")).toThrow();
  driver.observe("typecheck\n");
  expect(() => driver.finish(21, "typecheck\n")).toThrow(
    expect.objectContaining({ reason: "timeout" }),
  );
  expect(() => driver.finish(1, "typecheck\n")).toThrow(
    expect.objectContaining({ reason: "unavailable" }),
  );
});

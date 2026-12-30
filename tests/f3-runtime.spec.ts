import { expect, test } from "@playwright/test";
import { execFile } from "node:child_process";
import {
  copyFile,
  mkdir,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { FRAMEWORKS } from "../src/server/lib/framework";
import {
  browserRuntime,
  checkRuntime,
  templateRuntime,
} from "../src/server/sandbox/runtime";

const run = promisify(execFile);

test.afterEach(async ({}, info) => {
  await rm(info.outputPath("release"), { recursive: true, force: true });
});

async function put(path: string, contents = "fixture") {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, contents, { mode: 0o700 });
}

for (const framework of ["react", "vue3"] as const) {
  test(
    "F3.2 " + framework + " 独立锁文件、运行入口和本机原生包",
    async ({}, info) => {
      const runtime = await templateRuntime(framework);
      const root = info.outputPath("release");
      const relative =
        framework === "react" ? "templates/react" : "templates/vue";
      expect(runtime.template).toBe(resolve(relative));
      const lock = JSON.parse(
        await readFile(join(relative, "package-lock.json"), "utf8"),
      );
      expect(runtime.versions["node_modules/vite"]).toBe(
        lock.packages["node_modules/vite"].version,
      );
      expect(runtime.native).toHaveLength(3);
      for (const { name, version, binary } of runtime.native) {
        expect(binary).toContain(join(relative, "node_modules", name));
        expect(version).toBe(lock.packages["node_modules/" + name].version);
      }
      if (process.platform === "darwin") {
        const local = await checkRuntime("local", framework);
        expect(local.executor).toBeUndefined();
        expect(local.browser.executable).toBeTruthy();
      }
      const dest = join(root, relative);
      await mkdir(join(dest, "src"), { recursive: true });
      for (const path of [...runtime.files, "package-lock.json"])
        await copyFile(join(relative, path), join(dest, path));
      await expect(templateRuntime(framework, root)).rejects.toMatchObject({
        reason: "dependency",
      });
      await symlink(runtime.modules, join(dest, "node_modules"));
      for (const path of [
        FRAMEWORKS[framework].app,
        FRAMEWORKS[framework].styles,
      ]) {
        await expect(templateRuntime(framework, root)).rejects.toMatchObject({
          reason: "dependency",
        });
        await copyFile(join(relative, path), join(dest, path));
      }
      await expect(templateRuntime(framework, root)).resolves.toMatchObject({
        template: dest,
      });
      for (const name of ["vite", runtime.native[0].name]) {
        const changed = structuredClone(lock);
        changed.packages["node_modules/" + name].version = "0.0.0-test";
        await put(join(dest, "package-lock.json"), JSON.stringify(changed));
        await expect(templateRuntime(framework, root)).rejects.toMatchObject({
          reason: "dependency",
        });
      }
    },
  );
}

test("F3.2 沙箱限定无头浏览器修订版、字体和 Playwright 版本", async ({}, info) => {
  const root = info.outputPath("release");
  await mkdir(root, { recursive: true });
  await symlink(resolve("node_modules"), join(root, "node_modules"));
  const lock = JSON.parse(await readFile("package-lock.json", "utf8"));
  const path = join(root, "package-lock.json");
  await put(path, JSON.stringify(lock));
  const { browsers } = JSON.parse(
    await readFile("node_modules/playwright-core/browsers.json", "utf8"),
  );
  const { revision } = browsers.find(
    (b: { name: string }) => b.name === "chromium-headless-shell",
  );
  const base = join(root, "out/sandbox");
  const bundle = join(
    base,
    "browsers",
    "chromium_headless_shell-" + revision,
    process.arch === "x64"
      ? "chrome-headless-shell-linux64"
      : "chrome-headless-shell-linux-arm64",
  );
  const check = () =>
    expect(browserRuntime("sandbox", root)).rejects.toMatchObject({
      reason: "browser",
      message: "构建执行环境不可用",
    });
  await put(join(bundle, "chrome-headless-shell"));
  await put(join(bundle, "icudtl.dat"));
  await check();
  await put(join(base, "fonts/sans.ttf"));
  await put(join(base, "fonts/fonts.conf"));
  await expect(browserRuntime("sandbox", root)).resolves.toMatchObject({
    shell: { revision },
    bundle,
  });
  lock.packages["node_modules/playwright-core"].version = "0.0.0-test";
  await put(path, JSON.stringify(lock));
  await check();
});

test("F3.2 空目录编译独立执行器，不加载业务环境、数据库或模型", async ({}, info) => {
  const root = info.outputPath("release");
  const out = join(root, "out/worker");
  await run(process.execPath, [
    resolve("node_modules/typescript/bin/tsc"),
    "-p",
    "tsconfig.worker.json",
    "--outDir",
    out,
  ]);
  const executor = join(out, "server/sandbox/executor.js");
  const options = { cwd: root, env: { NODE_ENV: "test" as const } };
  const { stdout } = await run(
    process.execPath,
    [
      "-e",
      "require(process.argv[1]);console.log(JSON.stringify(Object.keys(require.cache)))",
      executor,
    ],
    options,
  );
  expect(stdout).not.toMatch(
    /\/(?:lib\/local-env|agent\/(?:build|model)|node_modules\/(?:@prisma|openai))\b/i,
  );
  await expect(
    run(process.execPath, [executor, "--check"], options),
  ).rejects.toMatchObject({
    code: 1,
    stderr: process.platform === "linux" ? "dependency\n" : "configuration\n",
    stdout: "",
  });

  // Standalone test processes read only the mode, once, from the project root.
  const mode = join(out, "server/lib/build-mode.js");
  const inspect = async (value?: string) => {
    const { stdout, stderr } = await run(
      process.execPath,
      [
        "-e",
        `const {reportBuildMode} = require(process.argv[1]);
       process.env.MINI_ATOMS_BUILD_MODE = "changed";
       reportBuildMode();
       if (process.env.DEEPSEEK_API_KEY || process.env.DATABASE_URL) process.exit(1)`,
        mode,
      ],
      { cwd: root, env: { ...options.env, MINI_ATOMS_BUILD_MODE: value } },
    );
    return stdout + stderr;
  };
  if (process.platform === "darwin")
    expect(await inspect()).toContain("MINI_ATOMS_BUILD_MODE=local");
  const expected = process.platform === "darwin" ? "local" : "sandbox";
  await put(
    join(root, ".env.local"),
    "DEEPSEEK_API_KEY=unused\nDATABASE_URL=unused\nMINI_ATOMS_BUILD_MODE=" +
      expected,
  );
  expect(await inspect()).toContain("构建模式 " + expected);
  expect(await inspect("")).toContain("构建模式不可用");
  expect(await inspect("unknown")).toContain("构建模式不可用");
});

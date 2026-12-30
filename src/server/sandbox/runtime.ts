import { constants } from "node:fs";
import { access, readFile, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { FRAMEWORKS, type Framework } from "../lib/framework";
import { SandboxError } from "./protocol";

export const driverFiles = [
  "sandbox/compile-entry.js",
  "agent/source-policy.js",
  "lib/framework.js",
];

export const browserFiles = [
  "server/sandbox/browser-entry.js",
  "server/sandbox/browser.js",
  "shared/preview.js",
];

const lockSchema = z.object({
  packages: z.record(
    z.string(),
    z.object({
      version: z.string(),
      optional: z.boolean().optional(),
      dependencies: z.record(z.string(), z.string()).optional(),
      devDependencies: z.record(z.string(), z.string()).optional(),
    }),
  ),
});
type Lock = z.infer<typeof lockSchema>["packages"];

async function json(path: string) {
  return JSON.parse(await readFile(path, "utf8")) as unknown;
}

async function file(path: string, executable = false) {
  const info = await stat(path);
  if (!info.isFile() || !info.size) throw new SandboxError("dependency");
  await access(path, executable ? constants.X_OK : constants.R_OK);
  return path;
}

async function lockedPackage(root: string, lock: Lock, path: string) {
  const installed = z
    .object({ version: z.string() })
    .parse(await json(join(root, path, "package.json")));
  if (installed.version !== lock[path]?.version)
    throw new SandboxError("dependency");
  return installed.version;
}

// The release is prepared by npm ci in each template. Never resolve a missing
// dependency through the platform's node_modules or execute a package to inspect it.
export async function templateRuntime(
  framework: Framework,
  root = process.cwd(),
) {
  try {
    const config = FRAMEWORKS[framework];
    const template = join(root, config.template);
    const modules = join(template, "node_modules");
    const { packages } = lockSchema.parse(
      await json(join(template, "package-lock.json")),
    );
    const manifest = z
      .object({
        dependencies: z.record(z.string(), z.string()),
        devDependencies: z.record(z.string(), z.string()),
      })
      .parse(await json(join(template, "package.json")));
    for (const key of ["dependencies", "devDependencies"] as const) {
      if (!isDeepStrictEqual(manifest[key], packages[""][key]))
        throw new SandboxError("dependency");
      for (const name of Object.keys(manifest[key])) {
        if (!packages["node_modules/" + name])
          throw new SandboxError("dependency");
      }
    }
    const files = [
      ...config.readOnly,
      "index.html",
      "tsconfig.json",
      "vite.config.ts",
    ];
    // Both starters are required for prepareCandidate but replaced by the
    // request's business files before compilation.
    await Promise.all(
      [...files, config.app, config.styles].map((path) =>
        file(join(template, path)),
      ),
    );
    const versions = Object.fromEntries(
      await Promise.all(
        Object.entries(packages)
          .filter(([path, pkg]) => path && !pkg.optional)
          .map(
            async ([path]) =>
              [path, await lockedPackage(template, packages, path)] as const,
          ),
      ),
    );
    const suffix =
      process.platform +
      "-" +
      process.arch +
      (process.platform === "linux" ? "-gnu" : "");
    const native = await Promise.all(
      ["@rolldown/binding", "@tailwindcss/oxide", "lightningcss"].map(
        async (prefix) => {
          const name = prefix + "-" + suffix;
          const path = "node_modules/" + name;
          const version = await lockedPackage(template, packages, path);
          const { main } = z
            .object({ main: z.string().regex(/^[\w.-]+\.node$/) })
            .parse(await json(join(template, path, "package.json")));
          return {
            name,
            version,
            binary: await file(join(template, path, main)),
          };
        },
      ),
    );
    const compiler =
      config.typecheck === "tsc"
        ? "typescript/bin/tsc"
        : "vue-tsc/bin/vue-tsc.js";
    for (const [name, target] of [
      [config.typecheck, compiler],
      ["vite", "vite/bin/vite.js"],
    ]) {
      const bin = await file(join(modules, ".bin", name), true);
      if ((await realpath(bin)) !== (await realpath(join(modules, target))))
        throw new SandboxError("dependency");
    }
    return { template, files, modules, versions, native } as const;
  } catch {
    throw new SandboxError("dependency");
  }
}

const browsers = z.object({
  browsers: z.array(
    z.object({
      name: z.string(),
      revision: z.string().regex(/^\d+$/),
      browserVersion: z.string().optional(),
    }),
  ),
});

export async function browserRuntime(
  mode: "local" | "sandbox",
  root = process.cwd(),
) {
  try {
    const { packages } = lockSchema.parse(
      await json(join(root, "package-lock.json")),
    );
    const playwright = join(root, "node_modules/playwright");
    const core = join(root, "node_modules/playwright-core");
    const version = await lockedPackage(
      root,
      packages,
      "node_modules/playwright",
    );
    if (
      (await lockedPackage(root, packages, "node_modules/playwright-core")) !==
      version
    )
      throw new SandboxError("browser");
    await file(join(playwright, "index.js"));
    await file(join(core, "index.js"));
    const shell = browsers
      .parse(await json(join(core, "browsers.json")))
      .browsers.find((browser) => browser.name === "chromium-headless-shell");
    if (!shell?.browserVersion) throw new SandboxError("browser");
    const driver = { playwright, core, version };
    const folder = "chromium_headless_shell-" + shell.revision;
    if (mode === "local") {
      const cache = process.env.PLAYWRIGHT_BROWSERS_PATH;
      const base =
        cache === "0"
          ? join(core, ".local-browsers")
          : resolve(cache || join(homedir(), "Library/Caches/ms-playwright"));
      const executable = join(
        base,
        folder,
        "chrome-headless-shell-mac-" + process.arch,
        "chrome-headless-shell",
      );
      const channel = process.env.PLAYWRIGHT_CHANNEL || undefined;
      if (!channel && (await file(executable, true).catch(() => false)))
        return { ...driver, shell, executable } as const;
      if (channel && channel !== "chrome") throw new SandboxError("browser");
      return {
        ...driver,
        channel: "chrome",
        executable: await file(
          "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
          true,
        ),
      } as const;
    }
    // Only the administrator-provisioned headless shell and fonts are mounted.
    // Never follow a Worker's browser cache setting or HOME for the service.
    const runtime = join(root, "out/sandbox");
    const bundle = join(
      runtime,
      "browsers",
      folder,
      process.arch === "x64"
        ? "chrome-headless-shell-linux64"
        : "chrome-headless-shell-linux-arm64",
    );
    const executable = await file(join(bundle, "chrome-headless-shell"), true);
    await file(join(bundle, "icudtl.dat"));
    const font = await file(join(runtime, "fonts", "sans.ttf"));
    const fontConfig = await file(join(runtime, "fonts", "fonts.conf"));
    return { ...driver, shell, bundle, executable, font, fontConfig } as const;
  } catch {
    throw new SandboxError("browser");
  }
}

export async function checkRuntime(
  mode: "local" | "sandbox",
  framework: Framework,
  root = process.cwd(),
) {
  if (
    process.platform !== (mode === "local" ? "darwin" : "linux") ||
    !["arm64", "x64"].includes(process.arch)
  )
    throw new SandboxError("configuration");
  const node = process.execPath;
  // Keep the local minimum aligned with package.json engines.node.
  const [major, minor] = process.versions.node.split(".").map(Number);
  if (major < 22 || (major === 22 && minor < 12))
    throw new SandboxError("dependency");
  let executor;
  if (mode === "sandbox") {
    try {
      if (
        (await readFile(join(root, ".nvmrc"), "utf8")).trim() !==
        process.versions.node
      )
        throw new SandboxError("dependency");
      executor = await file(
        join(root, "out/worker/server/sandbox/executor.js"),
      );
      for (const entry of driverFiles)
        await file(join(root, "out/worker/server", entry));
      for (const entry of browserFiles)
        await file(join(root, "out/worker", entry));
      await file("/usr/bin/bwrap", true);
    } catch {
      throw new SandboxError("dependency");
    }
  }
  const template = await templateRuntime(framework, root);
  const browser = await browserRuntime(mode, root);
  return {
    node,
    version: process.versions.node,
    executor,
    template,
    browser,
  } as const;
}

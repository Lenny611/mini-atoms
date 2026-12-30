// Runs inside bwrap. Only the executor can populate the read-only dist mount.
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { BrowserFailure, verifyBrowser } from "./browser";

export async function previewFiles(dist: string) {
  const files = new Map<string, Buffer>();
  for (const path of await readdir(dist, { recursive: true })) {
    if (path === "index.html" || /^assets\/[\w.-]+\.(js|css)$/.test(path))
      files.set(path, await readFile(join(dist, path)));
  }
  return files;
}

export async function runBrowser(dist: string, executablePath: string) {
  await verifyBrowser(await previewFiles(dist), { executablePath });
}

if (require.main === module) {
  runBrowser("/dist", "/chromium/chrome-headless-shell").then(
    () => process.stdout.write("ready"),
    (error: unknown) => {
      if (error instanceof BrowserFailure && error.reason === "application") {
        process.stdout.write("application");
        process.exitCode = 20;
      } else {
        process.exitCode =
          error instanceof BrowserFailure && error.reason === "timeout"
            ? 21
            : 1;
      }
    },
  );
}

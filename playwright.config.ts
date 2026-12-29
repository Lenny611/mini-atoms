import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineConfig } from "@playwright/test";

const root = join(tmpdir(), "mini-atoms-" + randomUUID());
const port = Number(process.env.PLAYWRIGHT_PORT ?? "3000");
if (!Number.isInteger(port) || port < 1 || port > 65535)
  throw new Error("PLAYWRIGHT_PORT 无效");
const baseURL = "http://127.0.0.1:" + port;

export default defineConfig({
  // Avoid concurrent first-compilation reloads from the Next.js dev server.
  workers: process.env.PLAYWRIGHT_PRODUCTION === "1" ? undefined : 1,
  globalSetup: "./tests/helpers/e2e-database.ts",
  testDir: "./tests",
  testIgnore: [
    /\/[bcfgrv]\d+-[^/]+\.spec\.ts$/,
    "**/worker-flow.spec.ts",
    "**/preview.spec.ts",
    "**/framework-preview.spec.ts",
  ],
  use: {
    baseURL,
    channel: process.env.PLAYWRIGHT_CHANNEL,
    viewport: { width: 1440, height: 900 },
  },
  webServer: {
    env: {
      MINI_ATOMS_DATA_ROOT: root,
      DATABASE_URL: `file:${join(root, "e2e.db")}`,
    },
    command:
      process.env.PLAYWRIGHT_PRODUCTION === "1"
        ? "npm start -- --hostname 127.0.0.1 --port " + port
        : "npm run dev -- --hostname 127.0.0.1 --port " + port,
    url: baseURL,
  },
});

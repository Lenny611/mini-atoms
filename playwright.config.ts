import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineConfig } from "@playwright/test";

const baseURL = "http://127.0.0.1:3000";

export default defineConfig({
  // Avoid concurrent first-compilation reloads from the Next.js dev server.
  workers: process.env.PLAYWRIGHT_PRODUCTION === "1" ? undefined : 1,
  globalSetup: "./tests/helpers/e2e-database.ts",
  testDir: "./tests",
  testIgnore: [/\/b\d+-[^/]+\.spec\.ts$/, "**/worker-flow.spec.ts"],
  use: {
    baseURL,
    channel: process.env.PLAYWRIGHT_CHANNEL,
    viewport: { width: 1440, height: 900 },
  },
  webServer: {
    env: {
      DATABASE_URL: `file:${join(tmpdir(), "mini-atoms-" + randomUUID(), "e2e.db")}`,
    },
    command:
      process.env.PLAYWRIGHT_PRODUCTION === "1"
        ? "npm start -- --hostname 127.0.0.1 --port 3000"
        : "npm run dev -- --hostname 127.0.0.1 --port 3000",
    url: baseURL,
  },
});

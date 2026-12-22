import { defineConfig } from "@playwright/test";

// Only this explicit suite may spend model credits.
export default defineConfig({
  testDir: "./tests",
  testMatch: "**/*.live.ts",
  workers: 1,
  retries: 0,
  outputDir: "test-results/model",
});

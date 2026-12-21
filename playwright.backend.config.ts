import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./tests",
  testMatch: /\/b\d+-[^/]+\.spec\.ts$/,
  outputDir: "test-results/backend",
});

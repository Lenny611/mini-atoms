import { defineConfig } from "@playwright/test";

// Unit and integration tests never opt in to paid requests.
process.env.DEEPSEEK_API_KEY = "";

export default defineConfig({
  testDir: "./tests",
  testMatch: /\/[bcfgrv]\d+-[^/]+\.spec\.ts$/,
  outputDir: "test-results/backend",
});

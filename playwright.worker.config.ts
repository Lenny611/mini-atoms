import { defineConfig } from "@playwright/test";
import base from "./playwright.config";

process.env.DEEPSEEK_API_KEY = "";

// Run with a fresh database so B2 can still test a paused queue.
export default defineConfig({
  ...base,
  workers: 1,
  testMatch: [
    "**/worker-flow.spec.ts",
    "**/framework-preview.spec.ts",
    "**/preview.spec.ts",
  ],
  testIgnore: [],
});

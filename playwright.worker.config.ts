import { defineConfig } from "@playwright/test";
import base from "./playwright.config";

// Run with a fresh database so B2 can still test a paused queue.
export default defineConfig({
  ...base,
  testMatch: "**/worker-flow.spec.ts",
  testIgnore: [],
});

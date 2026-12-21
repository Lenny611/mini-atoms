import { mkdir, rm } from "node:fs/promises";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import type { FullConfig } from "@playwright/test";
import { deployMigrations } from "./database";

// Next starts on the static homepage. Migrate before the first API request.
export default async function setup(config: FullConfig) {
  const url = config.webServer?.env?.DATABASE_URL;
  if (!url) throw new Error("未配置浏览器测试数据库");
  const directory = dirname(fileURLToPath(url));
  await mkdir(directory, { mode: 0o700 });
  const cleanup = () => rm(directory, { recursive: true, force: true });
  try {
    await deployMigrations(url);
    process.env.DATABASE_URL = url;
    return cleanup;
  } catch (error) {
    await cleanup();
    throw error;
  }
}

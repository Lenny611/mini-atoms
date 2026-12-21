import { closeSync, mkdirSync, openSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "prisma/config";

process.env.DATABASE_URL ??= `file:${resolve("data/mini-atoms.db")}`;

// Prisma 6 can fail to deploy SQLite migrations if the file is missing.
// Opening in append mode preserves existing databases on repeat deployments.
if (process.argv.includes("migrate") && process.argv.includes("deploy")) {
  if (!process.env.DATABASE_URL.startsWith("file:/")) {
    throw new Error("DATABASE_URL 需使用 file: 开头的 SQLite 绝对路径");
  }
  const path = fileURLToPath(process.env.DATABASE_URL);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  closeSync(openSync(path, "a", 0o600));
}

export default defineConfig({ schema: "prisma/schema.prisma" });

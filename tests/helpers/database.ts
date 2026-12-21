import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { createDatabase } from "../../src/server/lib/prisma";

export async function deployMigrations(url: string) {
  await promisify(execFile)("npm", ["run", "db:migrate"], {
    env: { ...process.env, DATABASE_URL: url },
  });
}

export async function createTestDatabase() {
  const directory = await mkdtemp(join(tmpdir(), "mini-atoms-"));
  const url = `file:${join(directory, "data", "test.db")}`;
  const db = createDatabase(url);
  async function dispose() {
    await db.$disconnect();
    await rm(directory, { recursive: true, force: true });
  }
  try {
    await deployMigrations(url);
    return { db, url, dispose };
  } catch (error) {
    await dispose();
    throw error;
  }
}

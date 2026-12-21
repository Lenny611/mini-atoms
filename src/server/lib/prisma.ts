import { PrismaClient } from "@prisma/client";
import { resolve } from "node:path";

export function createDatabase(
  url = process.env.DATABASE_URL ?? `file:${resolve("data/mini-atoms.db")}`,
) {
  return new PrismaClient({ datasourceUrl: url });
}

const shared = globalThis as typeof globalThis & { miniAtomsDb?: PrismaClient };

export function getDatabase() {
  return (shared.miniAtomsDb ??= createDatabase());
}

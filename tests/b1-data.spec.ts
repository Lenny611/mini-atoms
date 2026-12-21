import { randomUUID } from "node:crypto";
import { test, expect } from "@playwright/test";
import {
  createProject,
  readProject,
  appendMessage,
} from "../src/server/services/project.service";
import { createTestDatabase, deployMigrations } from "./helpers/database";

test("B1.1 空库迁移、重连与重复部署保留项目归属及消息", async () => {
  const { db, url, dispose } = await createTestDatabase();
  try {
    const guest = await db.guest.create({
      data: {
        tokenHash: randomUUID(),
        expiresAt: new Date(Date.now() + 60000),
      },
    });
    const project = await createProject(db, guest.id, "记账");
    await appendMessage(db, guest.id, project.id, "user", "记录我的支出");
    await db.$disconnect();
    await deployMigrations(url);
    await db.$connect();
    const restored = await readProject(db, guest.id, project.id);
    expect(restored).toMatchObject({
      guestId: guest.id,
      name: "记账",
      messages: [{ role: "user", content: "记录我的支出" }],
    });
  } finally {
    await dispose();
  }
});

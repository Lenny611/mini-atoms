import { expect, test } from "@playwright/test";
import { NextResponse } from "next/server";
import {
  createProject,
  readProject,
  appendMessage,
} from "../src/server/services/project.service";
import { resolveGuest } from "../src/server/services/guest.service";
import { createTestDatabase } from "./helpers/database";

test("B1.2 游客凭据可复用，分会话隔离，过期凭据不能恢复身份", async () => {
  const { db, dispose } = await createTestDatabase();
  try {
    const a = new NextResponse().cookies;
    const b = new NextResponse().cookies;
    const guestA = await resolveGuest(db, a, true);
    const guestB = await resolveGuest(db, b, false);
    expect(guestB).not.toBe(guestA);
    expect(await resolveGuest(db, a, true)).toBe(guestA);
    expect(await resolveGuest(db, b, false)).toBe(guestB);

    const project = await createProject(db, guestA, "记账");
    await appendMessage(db, guestA, project.id, "user", "记录支出");
    expect(await readProject(db, guestB, project.id)).toBeNull();
    await expect(
      appendMessage(db, guestB, project.id, "user", "追加需求"),
    ).rejects.toMatchObject({ code: "P2025" });
    expect((await readProject(db, guestA, project.id))?.messages).toHaveLength(
      1,
    );

    const [cookie] = a.getAll();
    expect(cookie).toMatchObject({
      httpOnly: true,
      secure: true,
      sameSite: "lax",
      path: "/",
    });
    const row = await db.guest.findUniqueOrThrow({ where: { id: guestA } });
    expect(row.tokenHash).not.toBe(cookie.value);
    expect(row.expiresAt).toEqual(cookie.expires);
    expect(row.expiresAt.getTime()).toBeGreaterThan(Date.now() + 29 * 86400000);

    await db.guest.update({
      where: { id: guestA },
      data: { expiresAt: new Date(Date.now() + 60000) },
    });
    expect(await resolveGuest(db, a, true)).toBe(guestA);
    const renewed = await db.guest.findUniqueOrThrow({ where: { id: guestA } });
    expect(renewed.expiresAt.getTime()).toBeGreaterThan(
      Date.now() + 29 * 86400000,
    );

    await db.guest.update({
      where: { id: guestA },
      data: { expiresAt: new Date(0) },
    });
    const guestC = await resolveGuest(db, a, true);
    expect(guestC).not.toBe(guestA);
    expect(await readProject(db, guestC, project.id)).toBeNull();
    expect(a.get(cookie.name)?.value).not.toBe(cookie.value);
    b.set(cookie.name, "invalid");
    expect(await resolveGuest(db, b, false)).not.toBe(guestB);
  } finally {
    await dispose();
  }
});

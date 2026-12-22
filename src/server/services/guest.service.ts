import { createHash, randomBytes } from "node:crypto";
import type { cookies } from "next/headers";
import type { PrismaClient } from "@prisma/client";

type CookieStore = Pick<Awaited<ReturnType<typeof cookies>>, "get" | "set">;

const guestCookie = "mini-atoms-guest";
const dayMs = 24 * 60 * 60 * 1000;
const lifetimeMs = 30 * dayMs;

function tokenHash(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

// Call from a Route Handler with await cookies(). Only the server sees the ID.
export async function resolveGuest(
  db: Pick<PrismaClient, "guest">,
  store: CookieStore,
  secure: boolean,
) {
  const now = new Date();
  const expiresAt = new Date(now.getTime() + lifetimeMs);
  let value = store.get(guestCookie)?.value;
  let guest;
  if (value && /^[a-f0-9]{64}$/.test(value)) {
    // Check expiry and renew atomically so a stale cookie cannot revive a guest.
    [guest] = await db.guest.updateManyAndReturn({
      where: { tokenHash: tokenHash(value), expiresAt: { gt: now } },
      data: { expiresAt },
      select: { id: true },
    });
  }
  if (!guest || !value) {
    value = randomBytes(32).toString("hex");
    guest = await db.guest.create({
      data: { tokenHash: tokenHash(value), expiresAt },
      select: { id: true },
    });
  }

  store.set(guestCookie, value, {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    secure,
    expires: expiresAt,
  });
  return guest.id;
}

export function matchesGuest(store: Pick<CookieStore, "get">, hash: string) {
  const token = store.get(guestCookie)?.value;
  return !!token && tokenHash(token) === hash;
}

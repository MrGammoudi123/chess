import { createHash, randomBytes } from "node:crypto";
import { cookies, headers } from "next/headers";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { guests } from "@/db/schema";

/**
 * Anonymous guest sessions.
 *
 * The browser holds 256 bits of randomness in an HttpOnly cookie. The database
 * stores only its SHA-256 hash, so a database leak does not hand out sessions.
 * Socket ids and connection ids are never used as identities.
 */

export const GUEST_COOKIE = "chess_guest";
const MAX_AGE_SECONDS = 60 * 60 * 24 * 400;

function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

function newToken(): string {
  return randomBytes(32).toString("base64url");
}

/** `Secure` is set whenever the visitor actually arrived over HTTPS. */
async function servedOverHttps(): Promise<boolean> {
  const h = await headers();
  const proto = h.get("x-forwarded-proto");
  if (proto) return proto.split(",")[0]!.trim() === "https";
  return h.get("origin")?.startsWith("https://") ?? false;
}

/** Returns the caller's guest id, or null when no valid session cookie is present. */
export async function readGuestId(): Promise<string | null> {
  const jar = await cookies();
  const token = jar.get(GUEST_COOKIE)?.value;
  if (!token || token.length < 32) return null;
  // A pure read: authentication never writes. Presence is tracked per seat.
  const rows = await db.select({ id: guests.id }).from(guests).where(eq(guests.tokenHash, hashToken(token))).limit(1);
  return rows[0]?.id ?? null;
}

/** Creates a session on first visit, and reuses it afterwards. */
export async function ensureGuest(): Promise<{ guestId: string; created: boolean }> {
  const existing = await readGuestId();
  if (existing) return { guestId: existing, created: false };

  const token = newToken();
  const rows = await db.insert(guests).values({ tokenHash: hashToken(token) }).returning({ id: guests.id });
  const guestId = rows[0]!.id;
  const jar = await cookies();
  jar.set(GUEST_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: await servedOverHttps(),
    path: "/",
    maxAge: MAX_AGE_SECONDS,
  });
  return { guestId, created: true };
}

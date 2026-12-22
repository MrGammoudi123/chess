import { json } from "@/server/http";
import { withGuest } from "@/server/handler";
import { ensureGuest } from "@/server/session";

export const dynamic = "force-dynamic";

/** Creates (or confirms) the anonymous guest session cookie. */
export async function POST(): Promise<Response> {
  try {
    const { created } = await ensureGuest();
    return json({ ok: true, created });
  } catch (error) {
    console.error("[chess] session failed:", error instanceof Error ? error.message : "unknown error");
    return json({ error: { code: "INTERNAL", message: "Could not start a session." } }, 500);
  }
}

/** Reports whether the caller already holds a session, without creating one. */
export async function GET(): Promise<Response> {
  return withGuest(async () => json({ ok: true, created: false }));
}

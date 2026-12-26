import { errorResponse, isCrossSite, json } from "@/server/http";
import { allow } from "@/server/limit";
import { withGuest } from "@/server/handler";
import { ensureGuest } from "@/server/session";

export const dynamic = "force-dynamic";

/** Creates (or confirms) the anonymous guest session cookie. */
export async function POST(request: Request): Promise<Response> {
  try {
    if (isCrossSite(request.headers.get("sec-fetch-site"))) {
      return errorResponse(403, { code: "FORBIDDEN", message: "Cross-site requests are refused." });
    }
    const address = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? "local";
    // Best effort per instance. Existing sessions are unaffected in practice.
    if (!allow(`session:${address}`, 120, 60_000)) {
      return errorResponse(429, { code: "RATE_LIMITED", message: "Too many requests." });
    }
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

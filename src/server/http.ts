import type { ErrorReason } from "@/lib/protocol";

/** JSON responses are never cached: every poll must see the authoritative state. */
export function json(data: unknown, status = 200): Response {
  return Response.json(data, {
    status,
    headers: { "cache-control": "no-store, max-age=0" },
  });
}

export function errorResponse(status: number, reason: ErrorReason): Response {
  return json({ error: reason }, status);
}

export function statusForCode(code: string): number {
  switch (code) {
    case "UNAUTHENTICATED":
      return 401;
    case "ROOM_NOT_FOUND":
      return 404;
    case "ROOM_FULL":
      return 409;
    case "RATE_LIMITED":
      return 429;
    case "BAD_REQUEST":
      return 400;
    case "REQUEST_ID_REUSED":
    case "STALE_STATE":
    case "NOT_YOUR_TURN":
    case "GAME_NOT_ACTIVE":
      return 409;
    case "ILLEGAL_MOVE":
    case "PROMOTION_REQUIRED":
      return 422;
    case "NOT_A_MEMBER":
    case "FORBIDDEN":
      return 403;
    default:
      return 400;
  }
}

/** Strips control characters and caps the length of anything echoed back. */
export function cleanText(value: unknown, max = 120): string {
  return String(value ?? "")
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .slice(0, max);
}

export const MAX_BODY_BYTES = 4096;

/** Reads a JSON body defensively; a malformed or oversized body is treated as an empty object. */
export async function readJson(request: Request): Promise<Record<string, unknown>> {
  try {
    if (Number(request.headers.get("content-length") ?? 0) > MAX_BODY_BYTES) return {};
    const text = await request.text();
    if (text.length > MAX_BODY_BYTES) return {};
    const body: unknown = JSON.parse(text);
    if (typeof body === "object" && body !== null && !Array.isArray(body)) {
      return body as Record<string, unknown>;
    }
  } catch {
    /* fall through */
  }
  return {};
}

/** Browsers label cross-site requests; state-changing routes refuse them. */
export function isCrossSite(site: string | null): boolean {
  return site === "cross-site";
}

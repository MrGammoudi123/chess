import { headers } from "next/headers";
import { errorResponse, isCrossSite, statusForCode } from "./http";
import { RoomError } from "./rooms";
import { ensureGuest, readGuestId } from "./session";

/**
 * Wraps a route handler with guest-session resolution and safe error mapping.
 * Internal errors are logged without room codes, cookies or move payloads.
 */
export async function withGuest(
  handler: (guestId: string) => Promise<Response>,
  options: { create?: boolean } = {},
): Promise<Response> {
  try {
    if (isCrossSite((await headers()).get("sec-fetch-site"))) {
      return errorResponse(403, { code: "FORBIDDEN", message: "Cross-site requests are refused." });
    }
    const guestId = options.create ? (await ensureGuest()).guestId : await readGuestId();
    if (!guestId) {
      return errorResponse(401, { code: "UNAUTHENTICATED", message: "No guest session yet. Reload the page." });
    }
    return await handler(guestId);
  } catch (error) {
    if (error instanceof RoomError) {
      return errorResponse(statusForCode(error.code), { code: error.code, message: error.message });
    }
    console.error("[chess] route failed:", error instanceof Error ? error.message : "unknown error");
    return errorResponse(500, { code: "INTERNAL", message: "Something went wrong on the server." });
  }
}

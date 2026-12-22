import { json, errorResponse } from "@/server/http";
import { withGuest } from "@/server/handler";
import { allow } from "@/server/limit";
import { viewRoom } from "@/server/rooms";

export const dynamic = "force-dynamic";

/**
 * The polling read. Returns the caller's seat, the authoritative board and the
 * presence of both seats. It doubles as the caller's heartbeat.
 */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ code: string }> },
): Promise<Response> {
  const { code } = await params;
  return withGuest(async (guestId) => {
    if (!allow(`view:${guestId}`, 600, 60_000)) {
      return errorResponse(429, { code: "RATE_LIMITED", message: "Polling too fast." });
    }
    const view = await viewRoom(code, guestId);
    return json({ view });
  });
}

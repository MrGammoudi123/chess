import { json, errorResponse } from "@/server/http";
import { withGuest } from "@/server/handler";
import { allow } from "@/server/limit";
import { joinRoom } from "@/server/rooms";

export const dynamic = "force-dynamic";

/**
 * Join through the invitation. A guest who already holds a seat in the room is
 * reconnected to that same seat; a third guest receives the view of a full room
 * without any game state.
 */
export async function POST(
  _request: Request,
  { params }: { params: Promise<{ code: string }> },
): Promise<Response> {
  const { code } = await params;
  return withGuest(
    async (guestId) => {
      if (!allow(`join:${guestId}`, 60, 60_000)) {
        return errorResponse(429, { code: "RATE_LIMITED", message: "Too many attempts. Wait a moment." });
      }
      const view = await joinRoom(code, guestId);
      return json({ view });
    },
    { create: true },
  );
}

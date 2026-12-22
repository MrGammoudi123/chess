import { json, errorResponse } from "@/server/http";
import { withGuest } from "@/server/handler";
import { allow } from "@/server/limit";
import { createRoom } from "@/server/rooms";

export const dynamic = "force-dynamic";

/** Create a private room; the caller becomes White. */
export async function POST(): Promise<Response> {
  return withGuest(
    async (guestId) => {
      if (!allow(`create:${guestId}`, 12, 60_000)) {
        return errorResponse(429, { code: "RATE_LIMITED", message: "Too many rooms. Wait a moment." });
      }
      const view = await createRoom(guestId);
      return json({ view }, 201);
    },
    { create: true },
  );
}

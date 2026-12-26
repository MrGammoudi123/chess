import { errorResponse, json, readJson } from "@/server/http";
import { withGuest } from "@/server/handler";
import { allow } from "@/server/limit";
import { rematchAction } from "@/server/rooms";

export const dynamic = "force-dynamic";

export async function POST(request: Request, { params }: { params: Promise<{ code: string }> }): Promise<Response> {
  const { code } = await params;
  return withGuest(async (guestId) => {
    if (!allow(`rematch:${guestId}`, 20, 60_000)) {
      return errorResponse(429, { code: "RATE_LIMITED", message: "Too many requests." });
    }
    const { action } = await readJson(request);
    if (action !== "offer" && action !== "withdraw") {
      return errorResponse(400, { code: "BAD_REQUEST", message: "action must be offer or withdraw." });
    }
    return json({ view: await rematchAction(code, guestId, action) });
  });
}

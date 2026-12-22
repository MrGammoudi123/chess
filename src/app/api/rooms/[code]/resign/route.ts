import { errorResponse, json, statusForCode } from "@/server/http";
import { withGuest } from "@/server/handler";
import { allow } from "@/server/limit";
import { resignGame } from "@/server/rooms";

export const dynamic = "force-dynamic";

/** Resignation ends the game for the resigning side. */
export async function POST(
  _request: Request,
  { params }: { params: Promise<{ code: string }> },
): Promise<Response> {
  const { code } = await params;
  return withGuest(async (guestId) => {
    if (!allow(`resign:${guestId}`, 20, 60_000)) {
      return errorResponse(429, { code: "RATE_LIMITED", message: "Too many requests." });
    }
    const result = await resignGame(code, guestId);
    return json(result, result.accepted ? 200 : statusForCode(result.reason.code));
  });
}

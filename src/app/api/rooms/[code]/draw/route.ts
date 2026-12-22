import { readJson } from "@/server/http";
import { errorResponse, json, statusForCode } from "@/server/http";
import { withGuest } from "@/server/handler";
import { allow } from "@/server/limit";
import { drawAction } from "@/server/rooms";

export const dynamic = "force-dynamic";

/** Draw offer, acceptance and decline. Only the opponent may accept. */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ code: string }> },
): Promise<Response> {
  const { code } = await params;
  return withGuest(async (guestId) => {
    if (!allow(`draw:${guestId}`, 40, 60_000)) {
      return errorResponse(429, { code: "RATE_LIMITED", message: "Too many requests." });
    }
    const body = await readJson(request);
    const action = body.action;
    if (action !== "offer" && action !== "accept" && action !== "decline") {
      return errorResponse(400, { code: "BAD_REQUEST", message: "action must be offer, accept or decline." });
    }
    const result = await drawAction(code, guestId, action);
    return json(result, result.accepted ? 200 : statusForCode(result.reason.code));
  });
}

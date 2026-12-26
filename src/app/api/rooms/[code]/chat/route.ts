import { errorResponse, json, readJson } from "@/server/http";
import { withGuest } from "@/server/handler";
import { allow } from "@/server/limit";
import { chatBefore, sendChat } from "@/server/rooms";

export const dynamic = "force-dynamic";

type Context = { params: Promise<{ code: string }> };

/** Older correspondence (`?before=seq`). New messages arrive with the room poll. */
export async function GET(request: Request, { params }: Context): Promise<Response> {
  const { code } = await params;
  return withGuest(async (guestId) => {
    const before = Number.parseInt(new URL(request.url).searchParams.get("before") ?? "", 10);
    if (!Number.isFinite(before)) return errorResponse(400, { code: "BAD_REQUEST", message: "before is required." });
    return json({ messages: await chatBefore(code, guestId, before) });
  });
}

export async function POST(request: Request, { params }: Context): Promise<Response> {
  const { code } = await params;
  return withGuest(async (guestId) => {
    if (!allow(`chat:${guestId}`, 30, 60_000)) {
      return errorResponse(429, { code: "RATE_LIMITED", message: "Too many messages." });
    }
    const body = await readJson(request);
    return json({ message: await sendChat(code, guestId, body.clientId, body.body) });
  });
}

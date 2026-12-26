import { errorResponse, json } from "@/server/http";
import { withGuest } from "@/server/handler";
import { allow } from "@/server/limit";
import { syncRoom, viewRoom } from "@/server/rooms";

export const dynamic = "force-dynamic";

/**
 * The single polling read. With `?sig=` it answers 204 when nothing changed;
 * without it, it returns the caller's full view (which never leaks the board to
 * a guest without a seat). Either way presence is refreshed only when due.
 */
export async function GET(request: Request, { params }: { params: Promise<{ code: string }> }): Promise<Response> {
  const { code } = await params;
  return withGuest(async (guestId) => {
    if (!allow(`view:${guestId}`, 600, 60_000)) {
      return errorResponse(429, { code: "RATE_LIMITED", message: "Polling too fast." });
    }
    const query = new URL(request.url).searchParams;
    const sig = query.get("sig");
    if (sig === null) return json({ view: await viewRoom(code, guestId) });
    const chat = Math.max(0, Number.parseInt(query.get("chat") ?? "0", 10) || 0);
    const changed = await syncRoom(code, guestId, { sig: sig.slice(0, 64), chat });
    return changed ? json(changed) : new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
  });
}

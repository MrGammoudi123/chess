import type { MoveRequestInput, PromotionPiece } from "@/lib/protocol";
import { cleanText, errorResponse, json, readJson, statusForCode } from "@/server/http";
import { withGuest } from "@/server/handler";
import { allow } from "@/server/limit";
import { submitMove } from "@/server/rooms";

export const dynamic = "force-dynamic";

/**
 * The only move endpoint. The body carries the request id and the version the
 * client believes it is playing from; the server answers with the authoritative
 * state, accepted or not.
 */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ code: string }> },
): Promise<Response> {
  const { code } = await params;
  return withGuest(async (guestId) => {
    if (!allow(`move:${guestId}`, 120, 10_000)) {
      return errorResponse(429, { code: "RATE_LIMITED", message: "Too many move requests." });
    }
    const body = await readJson(request);
    const rawVersion = body.expectedVersion;
    const input: MoveRequestInput = {
      requestId: cleanText(body.requestId, 80),
      from: cleanText(body.from, 2),
      to: cleanText(body.to, 2),
      promotion:
        typeof body.promotion === "string" && body.promotion.length > 0
          ? (cleanText(body.promotion, 1).toLowerCase() as PromotionPiece)
          : undefined,
      expectedVersion:
        typeof rawVersion === "number" ? rawVersion : Number.parseInt(String(rawVersion ?? ""), 10),
    };
    const result = await submitMove(code, guestId, input);
    if (result.accepted) return json(result);
    return json(result, statusForCode(result.reason.code));
  });
}

import { Chess, type Move } from "chess.js";
import type {
  ErrorReason,
  GameResult,
  GameStatus,
  MoveRecord,
  PieceColour,
  PromotionPiece,
  Side,
} from "@/lib/protocol";
import { COLOUR_OF_SIDE } from "@/lib/protocol";

/**
 * Pure chess rules. No database, no network, no clock: everything here is a
 * function of the stored move history, so it can be unit-tested directly and
 * replayed after a server restart.
 */

/** The shape of an authoritative game that the rules engine needs. */
export interface GameCore {
  status: GameStatus;
  result: GameResult | null;
  resultReason: string | null;
  turn: PieceColour;
  fen: string;
  moves: string[];
  lastMove: MoveRecord | null;
  drawOfferBy: Side | null;
  version: number;
}

export interface RequestedMove {
  requestId: string;
  from: string;
  to: string;
  promotion?: PromotionPiece;
  expectedVersion: number;
}

export type MoveRejectionCode =
  | "BAD_REQUEST"
  | "STALE_STATE"
  | "GAME_NOT_ACTIVE"
  | "NOT_YOUR_TURN"
  | "ILLEGAL_MOVE"
  | "PROMOTION_REQUIRED";

export type MoveOutcome =
  | { ok: true; patch: Partial<GameCore> }
  | { ok: false; reason: ErrorReason };

export const PROMOTION_CHOICES: PromotionPiece[] = ["q", "r", "b", "n"];
const PROMOTION_SET = new Set<string>(PROMOTION_CHOICES);
const SQUARE_RE = /^[a-h][1-8]$/;
const REQUEST_ID_RE = /^[A-Za-z0-9_-]{8,80}$/;

export function startingCore(): GameCore {
  const chess = new Chess();
  return {
    status: "waiting",
    result: null,
    resultReason: null,
    turn: "w",
    fen: chess.fen(),
    moves: [],
    lastMove: null,
    drawOfferBy: null,
    version: 0,
  };
}

/** Rebuilds a chess.js position (and its repetition history) from the SAN list. */
export function replay(moves: readonly string[]): Chess {
  const chess = new Chess();
  for (const san of moves) {
    try {
      chess.move(san);
    } catch {
      throw new Error(`Stored move history is not replayable at "${san}".`);
    }
  }
  return chess;
}

/** Draw and mate adjudication. Repetition and fifty-move draws are automatic here. */
export function outcomeOf(chess: Chess): { result: GameResult; reason: string } | null {
  if (chess.isCheckmate()) {
    return { result: chess.turn() === "w" ? "0-1" : "1-0", reason: "checkmate" };
  }
  if (chess.isStalemate()) return { result: "1/2-1/2", reason: "stalemate" };
  if (chess.isInsufficientMaterial()) return { result: "1/2-1/2", reason: "insufficient material" };
  if (chess.isThreefoldRepetition()) return { result: "1/2-1/2", reason: "threefold repetition" };
  if (chess.isDrawByFiftyMoves()) return { result: "1/2-1/2", reason: "fifty-move rule" };
  if (chess.isDraw()) return { result: "1/2-1/2", reason: "draw" };
  return null;
}

/** A FEN-only snapshot cannot carry repetition history; always rebuild from SANs. */
export function coreFromMoves(
  moves: readonly string[],
  base: Pick<GameCore, "status" | "result" | "resultReason" | "drawOfferBy" | "version">,
): GameCore {
  const chess = replay(moves);
  const history = chess.history({ verbose: true });
  const last = history.at(-1);
  return {
    ...base,
    turn: chess.turn(),
    fen: chess.fen(),
    moves: [...moves],
    lastMove: last
      ? {
          from: last.from,
          to: last.to,
          san: last.san,
          color: last.color,
          captured: last.captured,
          promotion: last.promotion,
          flags: last.flags,
        }
      : null,
  };
}

export function isInCheck(moves: readonly string[]): boolean {
  return replay(moves).isCheck();
}

/**
 * The single place where a move is accepted. Everything the browser believes is
 * re-derived here from the stored history.
 */
export function applyMoveRequest(core: GameCore, side: Side, request: RequestedMove): MoveOutcome {
  if (typeof request !== "object" || request === null) {
    return { ok: false, reason: { code: "BAD_REQUEST", message: "Malformed move request." } };
  }
  const { requestId, from, to, promotion, expectedVersion } = request;
  if (typeof requestId !== "string" || !REQUEST_ID_RE.test(requestId)) {
    return { ok: false, reason: { code: "BAD_REQUEST", message: "A move request needs a unique id." } };
  }
  if (typeof from !== "string" || typeof to !== "string" || !SQUARE_RE.test(from) || !SQUARE_RE.test(to)) {
    return { ok: false, reason: { code: "BAD_REQUEST", message: "Squares must look like e2 and e4." } };
  }
  if (from === to) {
    return { ok: false, reason: { code: "BAD_REQUEST", message: "A piece has to go somewhere else." } };
  }
  if (promotion !== undefined && !PROMOTION_SET.has(promotion)) {
    return { ok: false, reason: { code: "BAD_REQUEST", message: "Promotion must be q, r, b or n." } };
  }
  if (!Number.isInteger(expectedVersion) || expectedVersion < 0) {
    return { ok: false, reason: { code: "BAD_REQUEST", message: "expectedVersion must be a position version." } };
  }
  if (core.status === "finished") {
    return { ok: false, reason: { code: "GAME_NOT_ACTIVE", message: "This game is already over." } };
  }
  if (core.status === "waiting") {
    return { ok: false, reason: { code: "GAME_NOT_ACTIVE", message: "The second player has not arrived yet." } };
  }
  if (expectedVersion !== core.version) {
    return {
      ok: false,
      reason: { code: "STALE_STATE", message: "The position has moved on. Your board has been refreshed." },
    };
  }

  const chess = replay(core.moves);
  const colour = COLOUR_OF_SIDE[side];
  if (chess.turn() !== colour) {
    return { ok: false, reason: { code: "NOT_YOUR_TURN", message: "It is not your turn." } };
  }

  // chess.js only lists moves for the side to move, so this also proves ownership.
  const candidates = chess.moves({ square: from as never, verbose: true });
  const matching = candidates.filter((m) => m.to === to);
  if (matching.length === 0) {
    return { ok: false, reason: { code: "ILLEGAL_MOVE", message: "That move is not legal in this position." } };
  }
  const needsPromotion = matching.some((m) => m.promotion !== undefined);
  if (needsPromotion) {
    if (!promotion) {
      return {
        ok: false,
        reason: { code: "PROMOTION_REQUIRED", message: "Choose a piece for the promotion." },
      };
    }
    if (!matching.some((m) => m.promotion === promotion)) {
      return { ok: false, reason: { code: "ILLEGAL_MOVE", message: "That promotion is not legal here." } };
    }
  } else if (promotion) {
    return { ok: false, reason: { code: "BAD_REQUEST", message: "This move does not promote a pawn." } };
  }

  let move: Move;
  try {
    move = chess.move(promotion ? { from, to, promotion } : { from, to });
  } catch {
    return { ok: false, reason: { code: "ILLEGAL_MOVE", message: "That move is not legal in this position." } };
  }

  const moves = [...core.moves, move.san];
  const outcome = outcomeOf(chess);
  return {
    ok: true,
    patch: {
      moves,
      fen: chess.fen(),
      turn: chess.turn(),
      version: core.version + 1,
      drawOfferBy: null,
      lastMove: {
        from: move.from,
        to: move.to,
        san: move.san,
        color: move.color,
        captured: move.captured,
        promotion: move.promotion,
        flags: move.flags,
      },
      ...(outcome
        ? { status: "finished" as const, result: outcome.result, resultReason: outcome.reason }
        : {}),
    },
  };
}

export function resignPatch(core: GameCore, side: Side): Partial<GameCore> | { error: ErrorReason } {
  if (core.status === "finished") {
    return { error: { code: "GAME_NOT_ACTIVE", message: "This game is already over." } };
  }
  if (core.status === "waiting") {
    return { error: { code: "GAME_NOT_ACTIVE", message: "The game has not started yet." } };
  }
  return {
    status: "finished",
    result: side === "white" ? "0-1" : "1-0",
    resultReason: "resignation",
    drawOfferBy: null,
    version: core.version + 1,
  };
}

/** Automatic draws are adjudicated by the server; there is no claim procedure. */
export function drawOfferPatch(core: GameCore, side: Side): Partial<GameCore> | { error: ErrorReason } {
  if (core.status !== "active") {
    return { error: { code: "GAME_NOT_ACTIVE", message: "A draw can only be offered while the game is in play." } };
  }
  if (core.drawOfferBy === side) {
    return { error: { code: "BAD_REQUEST", message: "You have already offered a draw." } };
  }
  return { drawOfferBy: side, version: core.version + 1 };
}

export function drawAcceptPatch(core: GameCore, side: Side): Partial<GameCore> | { error: ErrorReason } {
  if (core.status !== "active") {
    return { error: { code: "GAME_NOT_ACTIVE", message: "The game is not in play." } };
  }
  if (!core.drawOfferBy || core.drawOfferBy === side) {
    return { error: { code: "BAD_REQUEST", message: "There is no draw offer to accept." } };
  }
  return {
    status: "finished",
    result: "1/2-1/2",
    resultReason: "draw agreed",
    drawOfferBy: null,
    version: core.version + 1,
  };
}

export function drawDeclinePatch(core: GameCore, side: Side): Partial<GameCore> | { error: ErrorReason } {
  if (core.status !== "active") {
    return { error: { code: "GAME_NOT_ACTIVE", message: "The game is not in play." } };
  }
  if (!core.drawOfferBy || core.drawOfferBy === side) {
    return { error: { code: "BAD_REQUEST", message: "There is no draw offer to decline." } };
  }
  return { drawOfferBy: null, version: core.version + 1 };
}

export function isErrorPatch(value: Partial<GameCore> | { error: ErrorReason }): value is { error: ErrorReason } {
  return typeof value === "object" && value !== null && "error" in value;
}

import { Chess, type Color, type PieceSymbol } from "chess.js";
import type { GameSnapshot, PlayerView } from "./protocol";

export const SOUND_NAMES = ["game-begins", "move-normal", "move-capture", "check", "checkmate", "game-ends"] as const;
export type SoundName = (typeof SOUND_NAMES)[number];

/** Ignore out-of-order poll/action responses. Same version may update presence. */
export function isCurrentView(previous: PlayerView | null, next: PlayerView): boolean {
  if (!previous || previous.code !== next.code) return true;
  if (previous.joined && !next.joined) return false;
  const oldVersion = previous.game?.version ?? -1;
  const newVersion = next.game?.version ?? -1;
  return newVersion > oldVersion || (newVersion === oldVersion && next.serverTime >= previous.serverTime);
}

/** One sound per confirmed transition, with terminal/check priority. */
export function confirmedSound(previous: GameSnapshot | null, next: GameSnapshot, freshSeat = false): SoundName | null {
  if (!previous) return freshSeat && next.status === "active" && next.moves.length === 0 ? "game-begins" : null;
  if (next.version <= previous.version) return null;
  if (next.status === "finished" && previous.status !== "finished") {
    return next.resultReason === "checkmate" ? "checkmate" : "game-ends";
  }
  if (next.status !== "active") return null;
  if (next.moves.length > previous.moves.length) {
    return next.inCheck ? "check" : next.lastMove?.captured ? "move-capture" : "move-normal";
  }
  return previous.status === "waiting" ? "game-begins" : null;
}

export type Capturable = Exclude<PieceSymbol, "k">;
const VALUES: Record<PieceSymbol, number> = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };
export const CAPTURE_ORDER: Capturable[] = ["q", "r", "b", "n", "p"];
export const PIECE_LABELS: Record<Capturable, string> = { p: "pawn", n: "knight", b: "bishop", r: "rook", q: "queen" };
export const PIECE_ICONS = { w: { p: "♙", n: "♘", b: "♗", r: "♖", q: "♕" }, b: { p: "♟", n: "♞", b: "♝", r: "♜", q: "♛" } };
const emptyCaptured = (): Record<Capturable, number> => ({ p: 0, n: 0, b: 0, r: 0, q: 0 });

/** Totals reflect pieces currently on the authoritative board (including promotions);
 * captured counts reflect actual captures, including en passant and promoted pieces. */
export function materialFeedback(fen: string, history: string[]) {
  const board = new Chess(fen);
  const totals: Record<Color, number> = { w: 0, b: 0 };
  for (const row of board.board()) for (const piece of row) if (piece) totals[piece.color] += VALUES[piece.type];
  const captured = { w: emptyCaptured(), b: emptyCaptured() };
  const replay = new Chess();
  for (const san of history) {
    const move = replay.move(san);
    if (move.captured && move.captured !== "k") captured[move.color][move.captured]++;
  }
  return { totals, captured, diff: totals.w - totals.b };
}

export function checkedKing(game: GameSnapshot | null): string | null {
  if (!game?.inCheck || (game.status !== "active" && game.resultReason !== "checkmate")) return null;
  for (const row of new Chess(game.fen).board()) {
    for (const piece of row) if (piece?.type === "k" && piece.color === game.turn) return piece.square;
  }
  return null;
}

/**
 * Stable piece identities derived from the confirmed SAN history. A piece keeps
 * the id of its starting square for the whole game, so castling, en passant,
 * promotion and capture trays never depend on guessing from two snapshots.
 */
import { Chess, type Color, type Move, type PieceSymbol } from "chess.js";

export interface TrackedPiece {
  /** Colour plus starting square, e.g. "wg1". */
  id: string;
  type: PieceSymbol;
  color: Color;
  /** Null once captured. */
  square: string | null;
}

export interface Tracked {
  pieces: TrackedPiece[];
  /** In the order they were taken. */
  captured: TrackedPiece[];
  last: Move | null;
  chess: Chess;
}

export function trackPieces(moves: readonly string[]): Tracked {
  const chess = new Chess();
  const pieces: TrackedPiece[] = [];
  const at = new Map<string, TrackedPiece>();
  for (const row of chess.board()) {
    for (const cell of row) {
      if (!cell) continue;
      const piece = { id: `${cell.color}${cell.square}`, type: cell.type, color: cell.color, square: cell.square as string };
      pieces.push(piece);
      at.set(cell.square, piece);
    }
  }
  const captured: TrackedPiece[] = [];
  let last: Move | null = null;
  const relocate = (from: string, to: string) => {
    const piece = at.get(from);
    if (!piece) return null;
    at.delete(from);
    at.set(to, piece);
    piece.square = to;
    return piece;
  };
  for (const san of moves) {
    const move = chess.move(san);
    last = move;
    if (move.captured) {
      // En passant takes the pawn beside the destination, not on it.
      const square = move.flags.includes("e") ? `${move.to[0]}${move.from[1]}` : move.to;
      const victim = at.get(square);
      if (victim) {
        at.delete(square);
        victim.square = null;
        captured.push(victim);
      }
    }
    const mover = relocate(move.from, move.to);
    if (mover && move.promotion) mover.type = move.promotion;
    const rank = move.from[1];
    if (move.flags.includes("k")) relocate(`h${rank}`, `f${rank}`);
    if (move.flags.includes("q")) relocate(`a${rank}`, `d${rank}`);
  }
  return { pieces, captured, last, chess };
}

export type Transition = "none" | "forward" | "back" | "jump";

/** How one confirmed history relates to the next. Only single steps are animated in full. */
export function transitionOf(previous: readonly string[] | null, next: readonly string[]): Transition {
  if (!previous) return "jump";
  const shared = Math.min(previous.length, next.length);
  for (let i = 0; i < shared; i++) if (previous[i] !== next[i]) return "jump";
  if (next.length === previous.length) return "none";
  if (next.length === previous.length + 1) return "forward";
  if (next.length === previous.length - 1) return "back";
  return "jump";
}

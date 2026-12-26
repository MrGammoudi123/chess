/** Untimed local play (two people, or against the computer) on the same rules as the server. */
import { Chess } from "chess.js";
import { outcomeOf } from "@/server/rules";
import type { GameResult, PromotionPiece } from "./protocol";

export interface LocalState {
  moves: string[];
  /** Set when a player resigned; board outcomes are always derived from the moves. */
  resigned: "w" | "b" | null;
}

export interface LocalOutcome {
  result: GameResult;
  reason: string;
}

export const NEW_LOCAL: LocalState = { moves: [], resigned: null };

export function replayMoves(moves: readonly string[]): Chess {
  const chess = new Chess();
  for (const san of moves) chess.move(san);
  return chess;
}

export function outcomeOfState(state: LocalState): LocalOutcome | null {
  if (state.resigned) return { result: state.resigned === "w" ? "0-1" : "1-0", reason: "resignation" };
  return outcomeOf(replayMoves(state.moves));
}

/** Returns the new state, or null when the move is illegal or the game is over. */
export function playMove(state: LocalState, from: string, to: string, promotion?: PromotionPiece): LocalState | null {
  if (outcomeOfState(state)) return null;
  const chess = replayMoves(state.moves);
  try {
    const needs = chess.moves({ verbose: true }).some((m) => m.from === from && m.to === to && m.promotion);
    if (needs !== Boolean(promotion)) return null;
    const move = chess.move({ from, to, promotion });
    return { moves: [...state.moves, move.san], resigned: null };
  } catch {
    return null;
  }
}

export function toPgn(moves: readonly string[], white: string, black: string, result: string): string {
  const chess = replayMoves(moves);
  chess.setHeader("Event", "The Midnight Library");
  chess.setHeader("Date", new Date().toISOString().slice(0, 10).replace(/-/g, "."));
  chess.setHeader("White", white);
  chess.setHeader("Black", black);
  chess.setHeader("Result", result);
  return chess.pgn();
}

export function uciMoves(moves: readonly string[]): string[] {
  return replayMoves(moves)
    .history({ verbose: true })
    .map((m) => `${m.from}${m.to}${m.promotion ?? ""}`);
}

export function parseLocal(raw: string | null): LocalState | null {
  if (!raw) return null;
  try {
    const data = JSON.parse(raw) as Partial<LocalState>;
    if (!Array.isArray(data.moves)) return null;
    replayMoves(data.moves);
    return { moves: data.moves, resigned: data.resigned === "w" || data.resigned === "b" ? data.resigned : null };
  } catch {
    return null;
  }
}

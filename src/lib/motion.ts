/** Movement timing, shared by the scene (animation) and the audio scheduler (contact sound). */
import type { PieceSymbol } from "chess.js";

export type AnimationSpeed = "slow" | "normal" | "fast";
const SPEED: Record<AnimationSpeed, number> = { slow: 1.45, normal: 1, fast: 0.65 };
const SECONDS: Record<PieceSymbol, number> = { p: 0.27, n: 0.49, b: 0.38, r: 0.4, q: 0.44, k: 0.36 };
/** Height of the travel arc in metres. Only the knight (and a castling rook) must clear other pieces. */
export const ARC: Record<PieceSymbol, number> = { p: 0.014, n: 0.2, b: 0.022, r: 0.012, q: 0.032, k: 0.018 };
export const CASTLE_SECONDS = 0.62;
export const PROMOTION_SECONDS = 0.75;
/** Fraction of a movement at which the piece touches down. */
export const LANDING_AT = 0.88;

export function pieceOfSan(san: string): PieceSymbol {
  if (san.startsWith("O-O")) return "k";
  const first = san[0]!;
  return "NBRQK".includes(first) ? (first.toLowerCase() as PieceSymbol) : "p";
}

export function moveSeconds(san: string, speed: AnimationSpeed = "normal", calm = false): number {
  const base = san.startsWith("O-O") ? CASTLE_SECONDS : san.includes("=") ? PROMOTION_SECONDS : SECONDS[pieceOfSan(san)];
  return calm ? Math.min(0.16, base * SPEED[speed]) : base * SPEED[speed];
}

/** Delay from confirmation to the moment of contact, in milliseconds. */
export function contactDelayMs(san: string, speed: AnimationSpeed = "normal", calm = false): number {
  return Math.round(moveSeconds(san, speed, calm) * LANDING_AT * 1000);
}

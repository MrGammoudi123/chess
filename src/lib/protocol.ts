/**
 * Wire types shared by the authoritative server and the browser.
 * Nothing in here is authoritative on its own: the server always decides.
 */

export type Side = "white" | "black";
export type PieceColour = "w" | "b";
export type GameStatus = "waiting" | "active" | "finished";
export type GameResult = "1-0" | "0-1" | "1/2-1/2";
export type PromotionPiece = "q" | "r" | "b" | "n";

export interface MoveRecord {
  from: string;
  to: string;
  san: string;
  color: PieceColour;
  captured?: string;
  promotion?: string;
  flags: string;
}

export interface GameSnapshot {
  status: GameStatus;
  result: GameResult | null;
  resultReason: string | null;
  turn: PieceColour;
  fen: string;
  /** Full SAN history: enough to rebuild repetition and fifty-move state. */
  moves: string[];
  lastMove: MoveRecord | null;
  drawOfferBy: Side | null;
  version: number;
  inCheck: boolean;
}

export interface Presence {
  white: boolean;
  black: boolean;
}

export interface PlayerView {
  code: string;
  joined: boolean;
  side: Side | null;
  full: boolean;
  waiting: boolean;
  presence: Presence;
  /** Null until the caller holds a seat in the room. */
  game: GameSnapshot | null;
  serverTime: string;
  /** Latest chat sequence number (0 when the caller has no seat). */
  chatSeq?: number;
  rematch?: { white: boolean; black: boolean; nextCode: string | null };
}

export interface ChatMessage {
  seq: number;
  side: Side;
  clientId: string;
  body: string;
  at: string;
}

export interface SyncResponse {
  view: PlayerView;
  sig: string;
  chat: ChatMessage[];
}

export const CHAT_MAX = 500;

export type RoomErrorCode =
  | "ROOM_NOT_FOUND"
  | "ROOM_FULL"
  | "BAD_REQUEST"
  | "UNAUTHENTICATED"
  | "RATE_LIMITED";

export interface ErrorReason {
  code: string;
  message: string;
}

export interface MoveRequestInput {
  requestId: string;
  from: string;
  to: string;
  promotion?: PromotionPiece;
  expectedVersion: number;
}

export type MoveResponse =
  | { accepted: true; view: PlayerView }
  | { accepted: false; reason: ErrorReason; view: PlayerView | null };

export interface JoinResponse {
  view: PlayerView;
}

export const SIDE_OF_COLOUR: Record<PieceColour, Side> = { w: "white", b: "black" };
export const COLOUR_OF_SIDE: Record<Side, PieceColour> = { white: "w", black: "b" };

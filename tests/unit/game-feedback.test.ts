import { Chess } from "chess.js";
import { describe, expect, it } from "vitest";
import { checkedKing, confirmedSound, isCurrentView, materialFeedback } from "@/lib/game-feedback";
import type { GameSnapshot, PlayerView } from "@/lib/protocol";

function snapshot(moves: string[] = [], patch: Partial<GameSnapshot> = {}): GameSnapshot {
  const chess = new Chess();
  for (const move of moves) chess.move(move);
  const last = chess.history({ verbose: true }).at(-1);
  return {
    status: "active", result: null, resultReason: null, turn: chess.turn(), fen: chess.fen(),
    moves, lastMove: last ? { from: last.from, to: last.to, san: last.san, color: last.color, captured: last.captured, promotion: last.promotion, flags: last.flags } : null,
    drawOfferBy: null, version: moves.length + 1, inCheck: chess.isCheck(), ...patch,
  };
}
function view(game: GameSnapshot, serverTime = "2026-12-23T01:00:00.000Z"): PlayerView {
  return { code: "room", joined: true, side: "white", full: true, waiting: false, presence: { white: true, black: true }, game, serverTime };
}

describe("confirmed room feedback", () => {
  it("starts once for the waiting host and fresh guest, never on reload", () => {
    const waiting = snapshot([], { status: "waiting", version: 0 });
    const active = snapshot();
    expect(confirmedSound(waiting, active)).toBe("game-begins");
    expect(confirmedSound(null, active, true)).toBe("game-begins");
    expect(confirmedSound(null, active)).toBeNull();
    expect(confirmedSound(active, active)).toBeNull();
    expect(confirmedSound(null, snapshot(["e4"]), true)).toBeNull();
  });
  it("uses only a new confirmed move, ignoring repeated polls and draw offers", () => {
    const before = snapshot();
    const after = snapshot(["e4"]);
    expect(confirmedSound(before, after)).toBe("move-normal");
    expect(confirmedSound(after, after)).toBeNull();
    expect(confirmedSound(after, { ...after, version: 3, drawOfferBy: "white" })).toBeNull();
  });
  it("recognizes a capture and a check", () => {
    const before = snapshot(["e4", "d5"]);
    const captured = snapshot(["e4", "d5", "exd5"]);
    expect(confirmedSound(before, captured)).toBe("move-capture");
    const check = snapshot(["e4", "f6", "Qh5+"]);
    expect(confirmedSound(snapshot(["e4", "f6"]), check)).toBe("check");
    expect(checkedKing(check)).toBe("e8");
    expect(checkedKing(snapshot(["e4", "f6", "Qh5+", "g6"]))).toBeNull();
  });
  it("prioritizes checkmate over check and game end, and keeps the king marked", () => {
    const moves = ["f3", "e5", "g4"];
    const mate = snapshot([...moves, "Qh4#"], { status: "finished", result: "0-1", resultReason: "checkmate" });
    expect(confirmedSound(snapshot(moves), mate)).toBe("checkmate");
    expect(checkedKing(mate)).toBe("e1");
    expect(confirmedSound(mate, mate)).toBeNull();
    expect(confirmedSound(null, mate, true)).toBeNull();
  });
  it("plays the game-ending sound for resignation and agreed draw", () => {
    const active = snapshot(["e4"]);
    for (const resultReason of ["resignation", "agreed draw"]) {
      const ended = { ...active, status: "finished" as const, resultReason, version: active.version + 1 };
      expect(confirmedSound(active, ended)).toBe("game-ends");
      expect(confirmedSound(ended, ended)).toBeNull();
    }
  });
  it("rejects stale responses but allows updated presence at the same version", () => {
    const old = view(snapshot());
    const current = view(snapshot(["e4"]));
    expect(isCurrentView(current, old)).toBe(false);
    expect(isCurrentView(old, current)).toBe(true);
    expect(isCurrentView(current, { ...current, serverTime: "2026-12-23T01:00:01.000Z", presence: { white: true, black: false } })).toBe(true);
    expect(isCurrentView(current, { ...current, joined: false, game: null })).toBe(false);
    expect(isCurrentView(current, { ...current, serverTime: "2026-12-23T00:59:59.000Z" })).toBe(false);
  });
});

describe("authoritative material", () => {
  it("starts equal and reflects captures", () => {
    const start = snapshot();
    expect(materialFeedback(start.fen, start.moves)).toMatchObject({ totals: { w: 39, b: 39 }, diff: 0 });
    const game = snapshot(["e4", "d5", "exd5"]);
    expect(materialFeedback(game.fen, game.moves)).toMatchObject({ totals: { w: 39, b: 38 }, captured: { w: { p: 1 } }, diff: 1 });
  });
  it("counts en passant", () => {
    const game = snapshot(["e4", "a6", "e5", "d5", "exd6"]);
    expect(materialFeedback(game.fen, game.moves)).toMatchObject({ diff: 1, captured: { w: { p: 1 } } });
  });
  it("counts promotions as material, not fake captures", () => {
    const game = snapshot(["a4", "h5", "a5", "h4", "a6", "h3", "axb7", "hxg2", "bxa8=Q"]);
    expect(materialFeedback(game.fen, game.moves)).toMatchObject({ totals: { w: 46, b: 33 }, captured: { w: { p: 1, r: 1 }, b: { p: 1 } }, diff: 13 });
  });
});

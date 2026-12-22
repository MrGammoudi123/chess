import { Chess } from "chess.js";
import { describe, expect, it } from "vitest";
import type { PromotionPiece, Side } from "@/lib/protocol";
import {
  applyMoveRequest,
  drawAcceptPatch,
  drawDeclinePatch,
  drawOfferPatch,
  isErrorPatch,
  outcomeOf,
  replay,
  resignPatch,
  startingCore,
  type GameCore,
  type MoveOutcome,
} from "@/server/rules";

let counter = 0;
const rid = () => `req-${String(++counter).padStart(8, "0")}`;

function activeCore(moves: string[] = []): GameCore {
  const chess = new Chess();
  for (const san of moves) chess.move(san);
  return {
    status: "active",
    result: null,
    resultReason: null,
    turn: chess.turn(),
    fen: chess.fen(),
    moves: [...moves],
    lastMove: null,
    drawOfferBy: null,
    version: moves.length,
  };
}

/** Plays a SAN line through the server rules, alternating sides. */
function playSan(core: GameCore, sans: string[]): { core: GameCore; last: MoveOutcome } {
  const chess = new Chess();
  for (const san of core.moves) chess.move(san);
  let current = core;
  let last: MoveOutcome = { ok: true, patch: {} };
  for (const san of sans) {
    const legal = chess.moves({ verbose: true }).find((m) => m.san === san);
    if (!legal) throw new Error(`Test line is illegal at "${san}" in ${chess.fen()}`);
    const side: Side = chess.turn() === "w" ? "white" : "black";
    last = applyMoveRequest(current, side, {
      requestId: rid(),
      from: legal.from,
      to: legal.to,
      promotion: legal.promotion as PromotionPiece | undefined,
      expectedVersion: current.version,
    });
    if (!last.ok) return { core: current, last };
    current = { ...current, ...last.patch } as GameCore;
    chess.move(san);
  }
  return { core: current, last };
}

function expectRejected(outcome: MoveOutcome, code: string) {
  expect(outcome.ok).toBe(false);
  if (!outcome.ok) expect(outcome.reason.code).toBe(code);
}

describe("authoritative move validation", () => {
  it("accepts a legal opening move and advances the version", () => {
    const core = activeCore();
    const outcome = applyMoveRequest(core, "white", {
      requestId: rid(),
      from: "e2",
      to: "e4",
      expectedVersion: core.version,
    });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.patch.moves).toEqual(["e4"]);
    expect(outcome.patch.turn).toBe("b");
    expect(outcome.patch.version).toBe(core.version + 1);
    expect(outcome.patch.fen).toContain("4P3");
  });

  it("rejects an illegal move", () => {
    const core = activeCore();
    expectRejected(
      applyMoveRequest(core, "white", { requestId: rid(), from: "e2", to: "e5", expectedVersion: core.version }),
      "ILLEGAL_MOVE",
    );
  });

  it("rejects a move by the wrong side", () => {
    const core = activeCore();
    expectRejected(
      applyMoveRequest(core, "black", { requestId: rid(), from: "e7", to: "e5", expectedVersion: core.version }),
      "NOT_YOUR_TURN",
    );
  });

  it("rejects moving the opponent's piece", () => {
    const core = activeCore();
    expectRejected(
      applyMoveRequest(core, "white", { requestId: rid(), from: "e7", to: "e5", expectedVersion: core.version }),
      "ILLEGAL_MOVE",
    );
  });

  it("rejects a stale version and a missing request id", () => {
    const { core } = playSan(activeCore(), ["e4"]);
    expectRejected(
      applyMoveRequest(core, "black", { requestId: rid(), from: "e7", to: "e5", expectedVersion: 0 }),
      "STALE_STATE",
    );
    expectRejected(
      applyMoveRequest(core, "black", { requestId: "short", from: "e7", to: "e5", expectedVersion: core.version }),
      "BAD_REQUEST",
    );
  });

  it("rejects every move once the game is over", () => {
    const { core } = playSan(activeCore(), ["f3", "e5", "g4", "Qh4#"]);
    expect(core.status).toBe("finished");
    expectRejected(
      applyMoveRequest(core, "white", { requestId: rid(), from: "e2", to: "e4", expectedVersion: core.version }),
      "GAME_NOT_ACTIVE",
    );
  });

  it("refuses moves while the second player has not arrived", () => {
    const core = startingCore();
    expectRejected(
      applyMoveRequest(core, "white", { requestId: rid(), from: "e2", to: "e4", expectedVersion: core.version }),
      "GAME_NOT_ACTIVE",
    );
  });
});

describe("castling", () => {
  const line = ["e4", "e5", "Nf3", "Nc6", "Bc4", "Bc5"];

  it("allows kingside castling and moves the rook with the king", () => {
    const { core } = playSan(activeCore(), [...line, "O-O"]);
    expect(core.moves.at(-1)).toBe("O-O");
    // chess.js board() runs from rank 8 to rank 1, so White's back rank is row 7.
    const board = replay(core.moves).board();
    expect(board[7]![6]).toMatchObject({ type: "k", color: "w" });
    expect(board[7]![5]).toMatchObject({ type: "r", color: "w" });
    expect(board[7]![4]).toBeNull();
    expect(board[7]![7]).toBeNull();
  });

  it("refuses queenside castling while the bishop and queen are still in the way", () => {
    const base = playSan(activeCore(), line).core;
    expectRejected(
      applyMoveRequest(base, "white", { requestId: rid(), from: "e1", to: "c1", expectedVersion: base.version }),
      "ILLEGAL_MOVE",
    );
  });

  it("refuses castling after the king has moved, even if it came back", () => {
    const base = playSan(activeCore(), [...line, "Ke2", "Nf6", "Ke1", "d6"]).core;
    expectRejected(
      applyMoveRequest(base, "white", { requestId: rid(), from: "e1", to: "g1", expectedVersion: base.version }),
      "ILLEGAL_MOVE",
    );
  });

  it("refuses castling out of check", () => {
    // 1.e4 e6 2.Nf3 h6 3.d4 a6 4.Bc4 Bb4+: the bishop checks along b4-d2-e1
    // because White's d-pawn has moved, while f1 and g1 are free for castling.
    const base = playSan(activeCore(), ["e4", "e6", "Nf3", "h6", "d4", "a6", "Bc4", "Bb4+"]).core;
    expect(replay(base.moves).isCheck()).toBe(true);
    expectRejected(
      applyMoveRequest(base, "white", { requestId: rid(), from: "e1", to: "g1", expectedVersion: base.version }),
      "ILLEGAL_MOVE",
    );
  });

  it("still allows castling when the king and the transit square are safe", () => {
    // Contrast with the case above: nothing attacks e1, f1 or g1, so the same
    // gesture is accepted.
    const base = playSan(activeCore(), ["e4", "e6", "Nf3", "h6", "d4", "a6", "Bc4", "f5"]).core;
    const outcome = applyMoveRequest(base, "white", {
      requestId: rid(),
      from: "e1",
      to: "g1",
      expectedVersion: base.version,
    });
    expect(outcome.ok).toBe(true);
  });
});

describe("en passant", () => {
  it("captures the passing pawn and removes it from the board", () => {
    const { core, last } = playSan(activeCore(), ["e4", "a6", "e5", "d5", "exd6"]);
    expect(last.ok).toBe(true);
    const board = replay(core.moves).board();
    // White pawn now stands on d6; the black pawn that moved to d5 is gone.
    expect(board[2]![3]).toMatchObject({ type: "p", color: "w" });
    expect(board[3]![3]).toBeNull();
    expect(core.lastMove?.flags).toContain("e");
  });

  it("refuses en passant when the pawn has not just advanced two squares", () => {
    // The black d-pawn advanced two squares on move 2, but several moves later
    // the en-passant window has closed: exd6 would be a capture of nothing.
    const base = playSan(activeCore(), ["e4", "a6", "e5", "d5", "Nf3", "Nf6", "d3", "h6"]).core;
    expectRejected(
      applyMoveRequest(base, "white", { requestId: rid(), from: "e5", to: "d6", expectedVersion: base.version }),
      "ILLEGAL_MOVE",
    );
  });
});

describe("promotion", () => {
  const line = ["e4", "d5", "exd5", "c6", "dxc6", "Nf6", "cxb7", "e6"];

  it.each([
    ["q", "Q"],
    ["r", "R"],
    ["b", "B"],
    ["n", "N"],
  ] as [PromotionPiece, string][])("promotes to %s", (promotion, piece) => {
    const base = playSan(activeCore(), line).core;
    const outcome = applyMoveRequest(base, "white", {
      requestId: rid(),
      from: "b7",
      to: "a8",
      promotion,
      expectedVersion: base.version,
    });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    const chess = replay([...(outcome.patch.moves ?? [])]);
    expect(chess.board()[0]![0]).toMatchObject({ color: "w", type: piece.toLowerCase() });
  });

  it("requires an explicit choice of piece", () => {
    const base = playSan(activeCore(), line).core;
    expectRejected(
      applyMoveRequest(base, "white", { requestId: rid(), from: "b7", to: "a8", expectedVersion: base.version }),
      "PROMOTION_REQUIRED",
    );
  });

  it("rejects an impossible promotion choice", () => {
    const base = playSan(activeCore(), line).core;
    expectRejected(
      applyMoveRequest(base, "white", {
        requestId: rid(),
        from: "b7",
        to: "a8",
        promotion: "k" as PromotionPiece,
        expectedVersion: base.version,
      }),
      "BAD_REQUEST",
    );
  });

  it("rejects a promotion on a move that does not promote", () => {
    const base = activeCore();
    expectRejected(
      applyMoveRequest(base, "white", {
        requestId: rid(),
        from: "e2",
        to: "e4",
        promotion: "q",
        expectedVersion: base.version,
      }),
      "BAD_REQUEST",
    );
  });
});

describe("game results", () => {
  it("detects checkmate and awards the win to the side that moved", () => {
    const outcome = outcomeOf(new Chess("rnb1kbnr/pppp1ppp/8/4p3/6Pq/5P2/PPPPP2P/RNBQKBNR w KQkq - 1 3"));
    expect(outcome).toEqual({ result: "0-1", reason: "checkmate" });
  });

  it("detects stalemate as a draw", () => {
    const outcome = outcomeOf(new Chess("7k/5Q2/6K1/8/8/8/8/8 b - - 0 1"));
    expect(outcome).toEqual({ result: "1/2-1/2", reason: "stalemate" });
  });

  it("detects insufficient material as a draw", () => {
    const outcome = outcomeOf(new Chess("8/8/4k3/8/8/4K3/8/8 w - - 0 1"));
    expect(outcome).toEqual({ result: "1/2-1/2", reason: "insufficient material" });
  });

  it("adjudicates threefold repetition automatically from the stored history", () => {
    const line = ["Nf3", "Nf6", "Ng1", "Ng8", "Nf3", "Nf6", "Ng1", "Ng8"];
    const { core } = playSan(activeCore(), line);
    expect(core.status).toBe("finished");
    expect(core.result).toBe("1/2-1/2");
    expect(core.resultReason).toBe("threefold repetition");
  });

  it("adjudicates the fifty-move rule automatically once the half-move clock reaches 100", () => {
    // A FEN snapshot alone cannot carry this; the half-move clock is rebuilt
    // from the stored SAN history, which is what the server persists.
    expect(outcomeOf(new Chess("8/8/4k3/8/8/4K3/4R3/8 w - - 99 80"))).toBeNull();
    expect(outcomeOf(new Chess("8/8/4k3/8/8/4K3/4R3/8 w - - 100 80"))).toEqual({
      result: "1/2-1/2",
      reason: "fifty-move rule",
    });
  });

  it("has no outcome while the game is still in progress", () => {
    expect(outcomeOf(replay(["e4", "e5"]))).toBeNull();
  });
});

describe("resignation and agreed draws", () => {
  it("awards the game to the opponent of the player who resigned", () => {
    const core = activeCore(["e4"]);
    const patch = resignPatch(core, "white");
    expect(isErrorPatch(patch)).toBe(false);
    if (isErrorPatch(patch)) return;
    expect(patch).toMatchObject({ status: "finished", result: "0-1", resultReason: "resignation" });
  });

  it("only lets the opponent accept a draw offer", () => {
    const core = activeCore(["e4"]);
    const offered = drawOfferPatch(core, "white");
    if (isErrorPatch(offered)) throw new Error("offer should be allowed");
    const afterOffer = { ...core, ...offered } as GameCore;
    expect(afterOffer.drawOfferBy).toBe("white");

    const own = drawAcceptPatch(afterOffer, "white");
    expect(isErrorPatch(own)).toBe(true);

    const accepted = drawAcceptPatch(afterOffer, "black");
    if (isErrorPatch(accepted)) throw new Error("the opponent may accept");
    expect(accepted).toMatchObject({ status: "finished", result: "1/2-1/2", resultReason: "draw agreed" });
  });

  it("lets the opponent decline, and refuses a second offer by the same side", () => {
    const core = activeCore(["e4"]);
    const offered = drawOfferPatch(core, "white");
    if (isErrorPatch(offered)) throw new Error("offer should be allowed");
    const afterOffer = { ...core, ...offered } as GameCore;
    expect(isErrorPatch(drawOfferPatch(afterOffer, "white"))).toBe(true);
    const declined = drawDeclinePatch(afterOffer, "black");
    if (isErrorPatch(declined)) throw new Error("decline should be allowed");
    expect(declined.drawOfferBy).toBeNull();
  });

  it("clears a standing offer when a move is accepted", () => {
    const core = activeCore(["e4"]);
    const offered = drawOfferPatch(core, "white");
    if (isErrorPatch(offered)) throw new Error("offer should be allowed");
    const afterOffer = { ...core, ...offered } as GameCore;
    const outcome = applyMoveRequest(afterOffer, "black", {
      requestId: rid(),
      from: "e7",
      to: "e5",
      expectedVersion: afterOffer.version,
    });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.patch.drawOfferBy).toBeNull();
  });

  it("refuses resignation and draw offers before the game has started", () => {
    const waiting = startingCore();
    expect(isErrorPatch(resignPatch(waiting, "white"))).toBe(true);
    expect(isErrorPatch(drawOfferPatch(waiting, "white"))).toBe(true);
  });
});

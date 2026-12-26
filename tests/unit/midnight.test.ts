import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Engine, type EngineWorker } from "@/lib/engine";
import { chooseMove, LEVELS, parseInfo } from "@/lib/engine-levels";
import { confirmedSound } from "@/lib/game-feedback";
import { NEW_LOCAL, outcomeOfState, parseLocal, playMove, toPgn, uciMoves, type LocalState } from "@/lib/local-game";
import { contactDelayMs, moveSeconds } from "@/lib/motion";
import { trackPieces, transitionOf } from "@/lib/pieces";
import { DEFAULT_SETTINGS, parseSettings } from "@/lib/settings";
import { backoffMs, SyncCoordinator } from "@/lib/sync";

const sans = (text: string) => text.split(" ");

describe("approved audio", () => {
  it("keeps all six files byte-for-byte", () => {
    const expected = {
      "game-begins": "1ccc628b7dccd9afa69e89e6dc2c12e1bd0707b81b0e58ff87607b911f85ae28",
      "move-normal": "b7517ba265cc513ff83be4d65686cea8aed3dedeaf31e41e0ea058ea4b1910f0",
      "move-capture": "8d8c4b422064259bc22419e3c9eaf5148cf4445f797051cf9050c6dbcc716b98",
      check: "66d68b6a5467cf8ba7fe23e7b8c6a592d1b066e348dc7b5840916e6cf53caed5",
      checkmate: "4b408918ff9bcf49409e74b1b89a99a055ca07c907954e4614d6d08e640c89cd",
      "game-ends": "c9a0556184490ab3eb2d8df295f4901cfcf796280035a96465bf29e14ac6ccd8",
    };
    for (const [name, hash] of Object.entries(expected)) {
      expect(createHash("sha256").update(readFileSync(`public/sounds/${name}.mp3`)).digest("hex"), name).toBe(hash);
    }
    expect(createHash("sha256").update(readFileSync("public/assets/memory.webp")).digest("hex")).toBe(
      "f14d0abc0db6519bc57a1f0e6ad26165a9e031f243da7d4007a2a74696739569",
    );
    expect(createHash("sha256").update(readFileSync("public/assets/memory-depth.webp")).digest("hex")).toBe(
      "e78fc1516824bb7e64183d4bd9f2eb4a34ae3d5612d6b1bba0fe9d96695194d9",
    );
  });
});

describe("stable piece identity", () => {
  const find = (moves: string, id: string) => trackPieces(sans(moves)).pieces.find((p) => p.id === id)!;

  it("follows a piece from its starting square", () => {
    expect(find("Nf3 Nc6 Ne5 Nf6 Ng4", "wg1").square).toBe("g4");
  });
  it("moves king and rook together when castling", () => {
    const moves = "e4 e5 Nf3 Nc6 Bc4 Bc5 O-O";
    expect(find(moves, "we1").square).toBe("g1");
    expect(find(moves, "wh1").square).toBe("f1");
    const long = "d4 d5 Qd3 Qd6 Bf4 Bf5 Nc3 Nc6 O-O-O";
    expect(find(long, "wa1").square).toBe("d1");
  });
  it("takes the en passant pawn from its real square", () => {
    const t = trackPieces(sans("e4 a6 e5 d5 exd6"));
    expect(t.captured.map((p) => p.id)).toEqual(["bd7"]);
    expect(t.pieces.find((p) => p.id === "we2")!.square).toBe("d6");
  });
  it("keeps the identity through promotion, and records the promoted type when captured", () => {
    const base = "h4 g5 hxg5 Nh6 gxh6 Bg7 hxg7 e6 gxh8=N";
    expect(find(base, "wh2")).toMatchObject({ type: "n", square: "h8" });
    const t = trackPieces(sans(`${base} Qg5 a3 Qg8 a4 Qxh8`));
    expect(t.captured.at(-1)).toMatchObject({ id: "wh2", type: "n", square: null });
  });
  it("keeps captures in the order they happened and never counts from missing pieces", () => {
    const t = trackPieces(sans("e4 d5 exd5 Qxd5 Nc3 Qxg2 Bxg2"));
    expect(t.captured.map((p) => p.id)).toEqual(["bd7", "we2", "wg2", "bd8"]);
  });
  it("classifies history changes so only single steps animate", () => {
    expect(transitionOf(null, [])).toBe("jump");
    expect(transitionOf(["e4"], ["e4"])).toBe("none");
    expect(transitionOf(["e4"], ["e4", "e5"])).toBe("forward");
    expect(transitionOf(["e4", "e5"], ["e4"])).toBe("back");
    expect(transitionOf(["e4"], ["e4", "e5", "Nf3"])).toBe("jump");
    expect(transitionOf(["e4"], ["d4", "d5"])).toBe("jump");
  });
});

describe("motion timing", () => {
  it("gives each piece its own pace within the designed ranges", () => {
    const ms = (san: string) => moveSeconds(san) * 1000;
    expect(ms("e4")).toBeGreaterThanOrEqual(220);
    expect(ms("e4")).toBeLessThanOrEqual(320);
    expect(ms("Nf3")).toBeGreaterThanOrEqual(400);
    expect(ms("Nf3")).toBeLessThanOrEqual(550);
    expect(ms("O-O")).toBeGreaterThanOrEqual(500);
    expect(ms("e8=Q")).toBeGreaterThanOrEqual(600);
  });
  it("sounds at contact, not before the piece has travelled", () => {
    expect(contactDelayMs("Nf3")).toBeGreaterThan(moveSeconds("Nf3") * 800);
    expect(contactDelayMs("Nf3", "normal", true)).toBeLessThanOrEqual(160);
  });
});

describe("local play on the shared rules", () => {
  const play = (moves: [string, string][]) =>
    moves.reduce<LocalState>((s, [f, t]) => playMove(s, f, t) ?? s, NEW_LOCAL);

  it("refuses illegal moves and requires a promotion choice", () => {
    expect(playMove(NEW_LOCAL, "e2", "e5")).toBeNull();
    const before = { moves: sans("h4 g5 hxg5 Nh6 gxh6 Bg7 hxg7 e6"), resigned: null };
    expect(playMove(before, "g7", "h8")).toBeNull();
    for (const piece of ["q", "r", "b", "n"] as const) expect(playMove(before, "g7", "h8", piece)).not.toBeNull();
  });
  it("adjudicates mate and repetition, then stays immutable", () => {
    const mate = play([["f2", "f3"], ["e7", "e5"], ["g2", "g4"], ["d8", "h4"]]);
    expect(outcomeOfState(mate)).toEqual({ result: "0-1", reason: "checkmate" });
    expect(playMove(mate, "a2", "a3")).toBeNull();
    const shuffle: [string, string][] = [["g1", "f3"], ["g8", "f6"], ["f3", "g1"], ["f6", "g8"]];
    expect(outcomeOfState(play([...shuffle, ...shuffle]))?.reason).toBe("threefold repetition");
  });
  it("restores saved games and rejects damaged ones", () => {
    expect(parseLocal(JSON.stringify({ moves: ["e4", "e5"] }))?.moves).toEqual(["e4", "e5"]);
    expect(parseLocal(JSON.stringify({ moves: ["e4", "e4"] }))).toBeNull();
    expect(parseLocal("{")).toBeNull();
  });
  it("exports PGN and UCI", () => {
    expect(toPgn(["e4", "e5"], "A", "B", "*")).toContain("1. e4 e5");
    expect(uciMoves(["e4", "e5", "Nf3"])).toEqual(["e2e4", "e7e5", "g1f3"]);
  });
  it("uses the approved sound priority", () => {
    const base = { status: "active" as const, result: null, resultReason: null, turn: "w" as const, fen: "", moves: [] as string[], lastMove: null, drawOfferBy: null, version: 0, inCheck: false };
    const captureCheck = { ...base, moves: ["x"], version: 1, inCheck: true, lastMove: { from: "", to: "", san: "Qxf7+", color: "w" as const, flags: "", captured: "p" } };
    expect(confirmedSound(base, captureCheck)).toBe("check");
    expect(confirmedSound(captureCheck, captureCheck)).toBeNull();
    expect(confirmedSound(base, { ...captureCheck, status: "finished", resultReason: "checkmate" })).toBe("checkmate");
  });
});

describe("preferences", () => {
  it("survives damaged or hostile storage", () => {
    expect(parseSettings(null)).toEqual(DEFAULT_SETTINGS);
    expect(parseSettings("not json")).toEqual(DEFAULT_SETTINGS);
    expect(parseSettings('{"master":9,"quality":"huge","lowPower":"yes"}')).toEqual({ ...DEFAULT_SETTINGS, master: 1 });
    expect(parseSettings('{"quality":"low","ambience":0.4}')).toMatchObject({ quality: "low", ambience: 0.4 });
  });
});

describe("synchronisation coordinator", () => {
  afterEach(() => vi.useRealTimers());

  it("never overlaps requests and collapses wake-ups into one follow-up", async () => {
    vi.useFakeTimers();
    let active = 0;
    let peak = 0;
    let runs = 0;
    const loop = new SyncCoordinator({
      interval: () => null,
      run: async () => {
        runs++;
        peak = Math.max(peak, ++active);
        await new Promise((r) => setTimeout(r, 100));
        active--;
      },
    });
    for (let i = 0; i < 5; i++) loop.poke();
    await vi.advanceTimersByTimeAsync(1000);
    expect(peak).toBe(1);
    expect(runs).toBe(2);
    loop.stop();
  });

  it("backs off on failure, recovers, and goes quiet after stop", async () => {
    vi.useFakeTimers();
    const states: string[] = [];
    let fail = true;
    let runs = 0;
    const loop = new SyncCoordinator({
      interval: () => 500,
      random: () => 0.5,
      onLink: (s) => states.push(s),
      run: async () => {
        runs++;
        if (fail) throw new Error("down");
      },
    });
    loop.poke();
    await vi.advanceTimersByTimeAsync(2200);
    expect(runs).toBeLessThanOrEqual(3);
    fail = false;
    await vi.advanceTimersByTimeAsync(5000);
    expect(states).toContain("reconnecting");
    expect(states.at(-1)).toBe("online");
    loop.stop();
    const after = runs;
    await vi.advanceTimersByTimeAsync(5000);
    expect(runs).toBe(after);
  });

  it("aborts a request that hangs", async () => {
    vi.useFakeTimers();
    let aborted = false;
    const loop = new SyncCoordinator({
      interval: () => null,
      timeoutMs: 1000,
      run: (signal) => new Promise((_, reject) => signal.addEventListener("abort", () => { aborted = true; reject(new Error("aborted")); })),
    });
    loop.poke();
    await vi.advanceTimersByTimeAsync(1100);
    expect(aborted).toBe(true);
    loop.stop();
  });

  it("caps exponential backoff", () => {
    expect(backoffMs(1, 0.5)).toBe(700);
    expect(backoffMs(20, 0.5)).toBe(10_000);
  });
});

describe("computer opponent", () => {
  class FakeWorker implements EngineWorker {
    onmessage: ((event: { data: unknown }) => void) | null = null;
    onerror = null;
    sent: string[] = [];
    terminated = false;
    reply = "bestmove e2e4";
    say(line: string) {
      setTimeout(() => this.onmessage?.({ data: line }), 1);
    }
    postMessage(message: string) {
      this.sent.push(message);
      if (message === "uci") this.say("uciok");
      if (message === "isready") this.say("readyok");
      if (message.startsWith("go")) this.say(this.reply);
    }
    terminate() {
      this.terminated = true;
    }
  }

  it("discards replies to superseded searches", async () => {
    const worker = new FakeWorker();
    const engine = new Engine(() => worker);
    const first = engine.search([], LEVELS[5]!);
    const second = engine.search([], LEVELS[5]!);
    expect(await first).toBeNull();
    expect(await second).toBe("e2e4");
    engine.dispose();
    expect(worker.terminated).toBe(true);
  });

  it("never returns an illegal engine move", async () => {
    const worker = new FakeWorker();
    worker.reply = "bestmove e2e5";
    const engine = new Engine(() => worker);
    const move = await engine.search([], LEVELS[5]!);
    expect(move).not.toBe("e2e5");
    expect(uciMoves([])).toEqual([]);
    expect(move).toMatch(/^[a-h][1-8][a-h][1-8]$/);
    engine.dispose();
  });

  it("does not search a finished game", async () => {
    const worker = new FakeWorker();
    const engine = new Engine(() => worker);
    expect(await engine.search(sans("f3 e5 g4 Qh4#"), LEVELS[5]!)).toBeNull();
    expect(worker.sent.some((m) => m.startsWith("go"))).toBe(false);
    engine.dispose();
  });

  it("chooses only legal moves at every level", () => {
    const legal = ["a2a3", "e2e4", "d2d4"];
    for (const level of LEVELS) {
      for (let i = 0; i < 200; i++) {
        expect(legal).toContain(chooseMove(level, "zzzz", [{ move: "h7h8q", score: 900 }, { move: "e2e4", score: 30 }], legal));
      }
    }
    expect(chooseMove(LEVELS[0]!, "e2e4", [], [])).toBeNull();
  });

  it("parses centipawn and mate scores", () => {
    expect(parseInfo("info depth 3 seldepth 3 multipv 2 score cp -45 nodes 9 pv e7e5 g1f3")).toEqual({ multipv: 2, candidate: { move: "e7e5", score: -45 } });
    expect(parseInfo("info depth 3 score mate 2 pv d8h4")?.candidate.score).toBeGreaterThan(90_000);
  });
});

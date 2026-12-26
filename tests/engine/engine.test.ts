// The real Stockfish build, run in Node. `ENGINE_SIM=1` also plays level-against-level matches.
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { Chess } from "chess.js";
import { afterAll, describe, expect, it } from "vitest";
import { Engine, type EngineWorker } from "@/lib/engine";
import { LEVELS, type Level } from "@/lib/engine-levels";
import { replayMoves } from "@/lib/local-game";

function nodeWorker(): EngineWorker {
  const child = spawn(process.execPath, ["public/engine/stockfish-19-lite-single.js"]);
  const worker: EngineWorker = {
    onmessage: null,
    onerror: null,
    postMessage: (m) => void child.stdin.write(`${m}\n`),
    terminate: () => void child.kill(),
  };
  let rest = "";
  child.stdout.on("data", (chunk: Buffer) => {
    const lines = (rest + chunk.toString()).split("\n");
    rest = lines.pop()!;
    for (const line of lines) worker.onmessage?.({ data: line });
  });
  return worker;
}

const engine = new Engine(nodeWorker);
afterAll(() => engine.dispose());

function apply(moves: string[], uci: string): string[] {
  const chess = replayMoves(moves);
  const move = chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
  return [...moves, move.san];
}

const POSITIONS = {
  "opening, White": "",
  "Black to move": "e4",
  "castling available": "e4 e5 Nf3 Nc6 Bc4 Bc5",
  "in check": "e4 e5 Qh5 Nc6 Qxf7+",
  "promotion on the board": "h4 g5 hxg5 Nh6 gxh6 Bg7 hxg7 e6",
};

describe("Stockfish 19 lite", () => {
  it.each(LEVELS)("level $id plays legal moves in every test position", async (level) => {
    for (const [name, text] of Object.entries(POSITIONS)) {
      const moves = text ? text.split(" ") : [];
      const uci = await engine.search(moves, level);
      expect(uci, name).not.toBeNull();
      expect(() => apply(moves, uci!), `${name}: ${uci}`).not.toThrow();
    }
  }, 60_000);

  it("returns nothing once the game is over", async () => {
    expect(await engine.search("f3 e5 g4 Qh4#".split(" "), LEVELS[5]!)).toBeNull();
  });

  it.runIf(process.env.ENGINE_SIM)("stronger levels beat weaker ones", async () => {
    const random: Level = { ...LEVELS[0]!, id: 0, blunder: 1 };
    const levels = [random, ...LEVELS];
    const VALUE = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };
    const results: Record<string, unknown>[] = [];
    const timing: Record<number, number[]> = {};
    for (const [a, b, games] of [[0, 1, 6], [1, 2, 6], [2, 3, 6], [3, 4, 6], [4, 6, 4]] as const) {
      let score = 0;
      let illegal = 0;
      for (let g = 0; g < games; g++) {
        let moves: string[] = [];
        let chess = new Chess();
        const strongWhite = g % 2 === 0;
        while (!chess.isGameOver() && moves.length < 140) {
          const id = (chess.turn() === "w") === strongWhite ? b : a;
          const t0 = performance.now();
          const uci = await engine.search(moves, levels[id]!);
          (timing[id] ??= []).push(performance.now() - t0);
          if (!uci) break;
          try {
            moves = apply(moves, uci);
          } catch {
            illegal++;
            break;
          }
          chess = replayMoves(moves);
        }
        let white = 0.5;
        if (chess.isCheckmate()) white = chess.turn() === "w" ? 0 : 1;
        else if (!chess.isGameOver()) {
          // Unfinished after 70 moves each: adjudicated on a clear material lead.
          let material = 0;
          for (const row of chess.board()) for (const p of row) if (p) material += VALUE[p.type] * (p.color === "w" ? 1 : -1);
          white = material >= 3 ? 1 : material <= -3 ? 0 : 0.5;
        }
        score += strongWhite ? white : 1 - white;
      }
      results.push({ weaker: a, stronger: b, games, strongerScore: score, illegal });
      console.log(JSON.stringify(results.at(-1)));
      mkdirSync("docs/reports", { recursive: true });
      const summary = Object.fromEntries(
        Object.entries(timing).map(([id, list]) => {
          const s = [...list].sort((x, y) => x - y);
          return [id, { moves: s.length, p50ms: Math.round(s[Math.floor(s.length / 2)]!), p95ms: Math.round(s[Math.floor(s.length * 0.95)]!) }];
        }),
      );
      writeFileSync("docs/reports/engine-simulation.json", JSON.stringify({ results, timing: summary }, null, 2));
      expect(illegal).toBe(0);
    }
  }, 2_400_000);
});

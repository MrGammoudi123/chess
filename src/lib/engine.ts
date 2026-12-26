/**
 * Stockfish in a dedicated Web Worker, loaded only by the computer mode.
 * One search at a time; a newer request stops the older one and its reply is discarded.
 */
import { replayMoves, uciMoves } from "./local-game";
import { chooseMove, parseInfo, type Candidate, type Level } from "./engine-levels";

export const ENGINE_URL = "/engine/stockfish-19-lite-single.js";

export interface EngineWorker {
  postMessage(message: string): void;
  terminate(): void;
  onmessage: ((event: { data: unknown }) => void) | null;
  onerror: ((event: unknown) => void) | null;
}

export class Engine {
  private worker: EngineWorker;
  private listener: ((line: string) => void) | null = null;
  private failure: ((error: Error) => void) | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  private generation = 0;
  private searching = false;
  private dead = false;
  private readonly ready: Promise<void>;

  constructor(create: () => EngineWorker = () => new Worker(ENGINE_URL) as unknown as EngineWorker) {
    this.worker = create();
    this.worker.onmessage = (event) => {
      for (const line of String(event.data).split("\n")) this.listener?.(line.trim());
    };
    this.worker.onerror = () => this.fail(new Error("The chess engine could not be started."));
    this.ready = this.ask("uci", (l) => l === "uciok", 30_000)
      .then(() => {
        this.worker.postMessage("setoption name Hash value 16");
        return this.ask("isready", (l) => l === "readyok", 30_000);
      })
      .then(() => undefined);
    this.ready.catch(() => {});
  }

  private fail(error: Error) {
    this.dead = true;
    this.failure?.(error);
  }

  private ask(command: string, done: (line: string) => boolean, ms: number): Promise<string> {
    return new Promise((resolve, reject) => {
      if (this.dead) return reject(new Error("The chess engine stopped."));
      const timer = setTimeout(() => this.fail(new Error("The chess engine did not answer.")), ms);
      const finish = () => {
        clearTimeout(timer);
        this.failure = null;
      };
      this.failure = (error) => {
        finish();
        reject(error);
      };
      const previous = this.listener;
      this.listener = (line) => {
        previous?.(line);
        if (done(line)) {
          this.listener = previous;
          finish();
          resolve(line);
        }
      };
      this.worker.postMessage(command);
    });
  }

  /** Stops any running search; its result will be ignored. */
  cancel(): void {
    this.generation++;
    if (this.searching && !this.dead) this.worker.postMessage("stop");
  }

  /** Resolves with a legal UCI move, or null when the request was superseded or the game is over. */
  search(moves: readonly string[], level: Level): Promise<string | null> {
    this.cancel();
    const generation = this.generation;
    const run = async (): Promise<string | null> => {
      await this.ready;
      if (generation !== this.generation || this.dead) return null;
      const legal = replayMoves(moves)
        .moves({ verbose: true })
        .map((m) => `${m.from}${m.to}${m.promotion ?? ""}`);
      if (!legal.length) return null;
      const found = new Map<number, Candidate>();
      this.listener = (line) => {
        const info = parseInfo(line);
        if (info) found.set(info.multipv, info.candidate);
      };
      this.worker.postMessage(`setoption name Skill Level value ${level.skill}`);
      this.worker.postMessage(`setoption name MultiPV value ${level.multipv}`);
      const played = uciMoves(moves);
      this.worker.postMessage(`position startpos${played.length ? ` moves ${played.join(" ")}` : ""}`);
      this.searching = true;
      let answer: string;
      try {
        answer = await this.ask(`go ${level.go}`, (l) => l.startsWith("bestmove"), 20_000);
      } finally {
        this.searching = false;
        this.listener = null;
      }
      if (generation !== this.generation) return null;
      return chooseMove(level, answer.split(" ")[1] ?? "", [...found.values()], legal);
    };
    const result = this.queue.then(run, run);
    this.queue = result.catch(() => {});
    return result;
  }

  dispose(): void {
    this.generation++;
    this.dead = true;
    this.failure?.(new Error("disposed"));
    this.worker.terminate();
  }
}

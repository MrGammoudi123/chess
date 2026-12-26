"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import GameTable from "./GameTable";
import { useGameSounds } from "./useSound";
import { Engine } from "@/lib/engine";
import { LEVELS } from "@/lib/engine-levels";
import { NEW_LOCAL, outcomeOfState, parseLocal, playMove, replayMoves, type LocalState } from "@/lib/local-game";
import { useSettings } from "@/lib/settings";
import type { GameSnapshot, PromotionPiece } from "@/lib/protocol";

export type LocalMode = "local" | "computer";

interface Setup {
  level: number;
  human: "w" | "b";
}

interface Saved extends Setup {
  state: LocalState;
}

interface Game extends Saved {
  id: number;
  version: number;
}

const keyOf = (mode: LocalMode) => `midnight:${mode}`;

function load(mode: LocalMode): Game | null {
  try {
    const raw = localStorage.getItem(keyOf(mode));
    if (!raw) return null;
    const data = JSON.parse(raw) as Saved;
    const state = parseLocal(JSON.stringify(data.state));
    if (!state) return null;
    const level = LEVELS.some((l) => l.id === data.level) ? data.level : 3;
    return { state, level, human: data.human === "b" ? "b" : "w", id: 1, version: state.moves.length };
  } catch {
    return null;
  }
}

function snapshot(game: Game): GameSnapshot {
  const outcome = outcomeOfState(game.state);
  const last = game.state.moves.at(-1) ?? "";
  return {
    status: outcome ? "finished" : "active",
    result: outcome?.result ?? null,
    resultReason: outcome?.reason ?? null,
    turn: game.state.moves.length % 2 ? "b" : "w",
    fen: "",
    moves: game.state.moves,
    lastMove: last ? { from: "", to: "", san: last, color: "w", flags: "", captured: last.includes("x") ? "p" : undefined } : null,
    drawOfferBy: null,
    version: game.version,
    inCheck: /[+#]$/.test(last),
  };
}

export default function LocalMatch({ mode }: { mode: LocalMode }) {
  const settings = useSettings();
  const vsComputer = mode === "computer";
  const [game, setGame] = useState<Game | null>(() => load(mode) ?? (vsComputer ? null : { state: NEW_LOCAL, level: 3, human: "w", id: 1, version: 0 }));
  const [setup, setSetup] = useState({ level: 3, colour: "w" as "w" | "b" | "r" });
  const [error, setError] = useState<string | null>(null);
  const [hint, setHint] = useState<{ from: string; to: string; at: string } | null>(null);
  const [hinting, setHinting] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const engine = useRef<Engine | null>(null);
  const previous = useRef<{ id: number; snapshot: GameSnapshot } | null>(null);
  const playSounds = useGameSounds();

  const turn = game && game.state.moves.length % 2 ? "b" : "w";
  const outcome = game ? outcomeOfState(game.state) : null;
  const thinking = Boolean(vsComputer && game && !outcome && turn !== game.human && !error);

  useEffect(() => {
    if (!game) return;
    try {
      localStorage.setItem(keyOf(mode), JSON.stringify({ state: game.state, level: game.level, human: game.human }));
    } catch {
      /* the game continues without being saved */
    }
    const next = snapshot(game);
    const before = previous.current?.id === game.id ? previous.current.snapshot : null;
    // A restored game is silent; only a newly started one announces itself.
    playSounds(before, next, !before && next.moves.length === 0);
    previous.current = { id: game.id, snapshot: next };
  }, [game, mode, playSounds]);

  useEffect(() => () => {
    engine.current?.dispose();
    engine.current = null;
  }, []);

  const apply = useCallback((id: number, expected: number, from: string, to: string, promotion?: PromotionPiece) => {
    setGame((current) => {
      if (!current || current.id !== id || current.state.moves.length !== expected) return current;
      const state = playMove(current.state, from, to, promotion);
      return state ? { ...current, state, version: current.version + 1 } : current;
    });
  }, []);

  // The computer's turn. Any change to the game cancels the search.
  const movesKey = game?.state.moves.join(" ") ?? "";
  const id = game?.id ?? 0;
  const level = game?.level ?? 3;
  useEffect(() => {
    if (!thinking) return;
    let live = true;
    const moves = movesKey ? movesKey.split(" ") : [];
    const started = performance.now();
    engine.current ??= new Engine();
    engine.current
      .search(moves, LEVELS[level - 1]!)
      .then(async (move) => {
        await new Promise((r) => setTimeout(r, Math.max(0, 500 - (performance.now() - started))));
        if (live && move) apply(id, moves.length, move.slice(0, 2), move.slice(2, 4), (move[4] as PromotionPiece) || undefined);
      })
      .catch((e: unknown) => {
        if (!live) return;
        engine.current?.dispose();
        engine.current = null;
        setError(e instanceof Error ? e.message : "The engine failed.");
      });
    return () => {
      live = false;
      engine.current?.cancel();
    };
  }, [thinking, movesKey, id, level, apply, attempt]);

  function start(next: Setup) {
    engine.current?.cancel();
    setError(null);
    setGame((current) => ({ ...next, state: NEW_LOCAL, id: (current?.id ?? 0) + 1, version: 0 }));
  }

  function abandon() {
    engine.current?.cancel();
    setGame(null);
    try {
      localStorage.removeItem(keyOf(mode));
    } catch {
      /* nothing to remove */
    }
  }

  function undo() {
    engine.current?.cancel();
    setError(null);
    setGame((current) => {
      if (!current) return current;
      let moves = current.state.moves.slice(0, -1);
      // Against the computer, step back to the player's own turn.
      if (vsComputer && (moves.length % 2 ? "b" : "w") !== current.human) moves = moves.slice(0, -1);
      return { ...current, state: { moves, resigned: null }, version: current.version + 1 };
    });
  }

  async function askHint() {
    if (!game) return;
    setHinting(true);
    try {
      engine.current ??= new Engine();
      const move = await engine.current.search(game.state.moves, LEVELS[4]!);
      if (move) setHint({ from: move.slice(0, 2), to: move.slice(2, 4), at: movesKey });
    } catch {
      setError("No hint is available just now.");
    } finally {
      setHinting(false);
    }
  }

  if (!game) {
    return (
      <main className="grid min-h-dvh place-items-center overflow-auto bg-night px-4 py-8">
        <form
          className="manuscript static w-full max-w-md"
          onSubmit={(e) => {
            e.preventDefault();
            start({ level: setup.level, human: setup.colour === "r" ? (Math.random() < 0.5 ? "w" : "b") : setup.colour });
          }}
          data-testid="computer-setup"
        >
          <header>
            <h1>Play vs Computer</h1>
            <Link href="/">Menu</Link>
          </header>
          <fieldset>
            <legend>Your opponent</legend>
            {LEVELS.map((l) => (
              <label key={l.id} className="row">
                <span>
                  <strong>{l.title}</strong> · {l.name}
                  <br />
                  <small>{l.blurb}</small>
                </span>
                <input type="radio" name="level" checked={setup.level === l.id} onChange={() => setSetup({ ...setup, level: l.id })} data-testid={`level-${l.id}`} />
              </label>
            ))}
          </fieldset>
          <fieldset>
            <legend>Your pieces</legend>
            {(
              [
                ["w", "Ivory (White)"],
                ["b", "Red (Black)"],
                ["r", "Random"],
              ] as const
            ).map(([value, label]) => (
              <label key={value} className="row">
                <span>{label}</span>
                <input type="radio" name="colour" checked={setup.colour === value} onChange={() => setSetup({ ...setup, colour: value })} data-testid={`colour-${value}`} />
              </label>
            ))}
          </fieldset>
          <button type="submit" data-testid="start-game">
            Sit down
          </button>
          <p className="text-sm">
            The opponent is Stockfish 19 (GPLv3), running on your device. <a href="/engine/NOTICE.txt">Licence and source</a>
          </p>
        </form>
      </main>
    );
  }

  const human = game.human;
  const side = vsComputer ? (human === "w" ? "white" : "black") : settings.rotateLocal && !outcome && turn === "b" ? "black" : "white";
  const movable = outcome || (vsComputer && turn !== human) ? null : turn;
  const colourName = (c: "w" | "b") => (c === "w" ? "Ivory" : "Red");
  const resultTitle = !outcome
    ? null
    : outcome.result === "1/2-1/2"
      ? "Draw"
      : vsComputer
        ? (outcome.result === "1-0") === (human === "w")
          ? "You win"
          : "You lost"
        : `${colourName(outcome.result === "1-0" ? "w" : "b")} wins`;
  const info = LEVELS[game.level - 1]!;
  const canUndo = game.state.moves.length > (vsComputer && human === "b" ? 1 : 0);
  const chess = replayMoves(game.state.moves);

  return (
    <GameTable
      gameId={game.id}
      moves={game.state.moves}
      version={game.version}
      side={side}
      movable={movable}
      end={outcome}
      pending={null}
      hint={hint?.at === movesKey ? hint : null}
      onMove={(from, to, promotion) => apply(game.id, game.state.moves.length, from, to, promotion)}
      ready
      presence={vsComputer}
      players={
        vsComputer
          ? { white: human === "w" ? "Player" : `Stockfish (${info.title})`, black: human === "b" ? "Player" : `Stockfish (${info.title})` }
          : { white: "Ivory", black: "Red" }
      }
      heading={
        <>
          <h1 className="font-canon text-[clamp(1.5rem,3vw,2.4rem)] leading-none">{vsComputer ? info.title : "Across the table"}</h1>
          <p className="mt-1 font-pica text-base text-moon/75" data-testid="side-label">
            {vsComputer ? `${info.name} · You play ${colourName(human)}` : "Two players, one device"}
          </p>
        </>
      }
      topRight={
        <Link href="/" className="quiet-link text-base">
          Library menu
        </Link>
      }
      status={resultTitle ?? (thinking ? "Thinking…" : vsComputer ? "Your turn" : `${colourName(turn)} to move`)}
      detail={outcome ? `${outcome.result} · ${outcome.reason}` : game.state.moves.length ? `Last move ${game.state.moves.at(-1)}` : "Standard position, thirty-two pieces."}
      below={
        <>
          {chess.isCheck() && !outcome && (
            <p role="status" className="font-pica text-base text-red-300" data-testid="check">
              ◆ Check
            </p>
          )}
          {error && (
            <p role="alert" className="font-pica text-base text-candle" data-testid="engine-error">
              {error}{" "}
              <button
                type="button"
                className="underline"
                onClick={() => {
                  setError(null);
                  setAttempt((n) => n + 1);
                }}
              >
                Try again
              </button>
            </p>
          )}
        </>
      }
      actions={
        <>
          <button type="button" className="quiet-link text-lg" onClick={undo} disabled={!canUndo} data-testid="undo">
            Undo
          </button>
          {vsComputer && !outcome && (
            <button type="button" className="quiet-link text-lg" onClick={askHint} disabled={thinking || hinting} data-testid="hint">
              {hinting ? "Considering…" : "Hint"}
            </button>
          )}
          {!outcome && game.state.moves.length > 0 && (
            <button
              type="button"
              className="quiet-link text-lg"
              data-testid="resign"
              onClick={() => {
                if (!window.confirm("Resign this game?")) return;
                engine.current?.cancel();
                setGame({ ...game, state: { ...game.state, resigned: vsComputer ? human : turn }, version: game.version + 1 });
              }}
            >
              Resign
            </button>
          )}
          <button type="button" className="quiet-link text-lg" onClick={() => start(game)} data-testid="restart">
            New game
          </button>
          {vsComputer && (
            <button type="button" className="quiet-link text-lg" onClick={abandon} data-testid="change-opponent">
              Change opponent
            </button>
          )}
        </>
      }
      resultTitle={resultTitle}
      resultActions={
        <>
          <button type="button" onClick={() => start(game)}>
            Play again
          </button>
          <Link href="/" className="underline">
            Library menu
          </Link>
        </>
      }
    />
  );
}

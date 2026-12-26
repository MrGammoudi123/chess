"use client";

import dynamic from "next/dynamic";
import { useEffect, useMemo, useState } from "react";
import { replayMoves } from "@/lib/local-game";
import type { Mood } from "@/scene/BoardScene";
import { isCalm, useSettings } from "@/lib/settings";
import { cn } from "@/utils/cn";

const BoardCanvas = dynamic(() => import("./BoardCanvas"), { ssr: false, loading: () => null });

/** Morphy v. the Duke of Brunswick and Count Isouard, Paris 1858: a public-domain game score. */
export const DEMONSTRATION = "Nf3 d6 d4 Bg4 dxe5 Bxf3 Qxf3 dxe5 Bc4 Nf6 Qb3 Qe7 Nc3 c6 Bg5 b5 Nxb5 cxb5 Bxb5+ Nbd7 O-O-O Rd8 Rxd7 Rxd7 Rd1 Qe6 Bxd7+ Nxd7 Qb8+ Nxb8 Rd8#";
const MOVES = ["e4", "e5", ...DEMONSTRATION.split(" ")];

/** The library behind the menu. It never calls an API or loads the engine. */
export default function LivingBackdrop({ mood = null }: { mood?: Mood }) {
  const settings = useSettings();
  const [ply, setPly] = useState(0);
  const [veiled, setVeiled] = useState(false);
  const [ready, setReady] = useState(false);

  const [wanted, setWanted] = useState(false);
  // Let the words paint and accept input before the library is built.
  useEffect(() => {
    const timer = setTimeout(() => setWanted(true), 450);
    return () => clearTimeout(timer);
  }, []);

  useEffect(() => {
    if (!ready) return;
    const calm = isCalm(settings);
    // The first knight move lands about six seconds in; reduced motion moves rarely.
    const delay = ply === 0 ? 2500 : ply === 2 ? 3000 : ply >= MOVES.length ? 7000 : calm ? 8000 : 3600;
    const timer = setTimeout(() => {
      if (document.hidden) return setPly((n) => n);
      if (ply < MOVES.length) return setPly(ply + 1);
      // Reset behind a soft fade so the board never jumps mid-shot.
      setVeiled(true);
      setTimeout(() => {
        setPly(0);
        setTimeout(() => setVeiled(false), 500);
      }, 1400);
    }, delay);
    return () => clearTimeout(timer);
  }, [ply, ready, settings]);

  const state = useMemo(() => {
    const moves = MOVES.slice(0, ply);
    const last = replayMoves(moves).history({ verbose: true }).at(-1);
    return {
      fen: last?.after ?? "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
      board: {
        moves,
        mySide: "white" as const,
        movable: null,
        checkSquare: null,
        lastMove: last ? { from: last.from, to: last.to } : null,
        end: null,
        pending: null,
        hint: null,
        game: 0,
      },
    };
  }, [ply]);

  return (
    <div aria-hidden className="pointer-events-none absolute inset-0">
      {wanted && <BoardCanvas
        attract
        state={state.board}
        fen={state.fen}
        viewMode="library"
        mood={mood}
        testId="menu-backdrop"
        onReady={() => setReady(true)}
        className={cn("absolute inset-0 transition-opacity duration-[1800ms]", ready ? "opacity-100" : "opacity-0")}
      />}
      <div className={cn("absolute inset-0 bg-night transition-opacity duration-1000", veiled ? "opacity-100" : "opacity-0")} />
      {!ready && <p className="absolute right-4 bottom-3 font-pica text-sm text-moon/60">Lighting the candles…</p>}
    </div>
  );
}

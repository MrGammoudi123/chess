"use client";

import { useEffect, useRef } from "react";
import { BoardScene, parseFen, type BoardEvents, type PlayerSide, type ViewMode } from "@/scene/BoardScene";

export interface BoardCanvasProps {
  fen: string;
  mySide: PlayerSide;
  movable: boolean;
  checkSquare: string | null;
  version: number;
  viewMode: ViewMode;
  lastMove: { from: string; to: string } | null;
  legalFor: (square: string) => string[];
  onMoveRequest: (from: string, to: string) => void;
  onReady?: () => void;
  onLost?: () => void;
  onSelect?: (square: string | null) => void;
  className?: string;
}

/**
 * Owns one BoardScene for the lifetime of the room view and pushes props into
 * it. The scene is created once; changing camera mode or receiving a snapshot
 * never rebuilds the library.
 */
export default function BoardCanvas({
  fen,
  mySide,
  movable,
  checkSquare,
  version,
  viewMode,
  lastMove,
  legalFor,
  onMoveRequest,
  onReady,
  onLost,
  onSelect,
  className,
}: BoardCanvasProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const sceneRef = useRef<BoardScene | null>(null);

  // The scene is created asynchronously and outlives individual renders, so it
  // reads what it needs from one "latest props" box that is refreshed after
  // every render rather than during it.
  const latest = useRef({ fen, mySide, movable, checkSquare, viewMode, lastMove, legalFor, onMoveRequest, onReady, onLost, onSelect });
  useEffect(() => {
    latest.current = { fen, mySide, movable, checkSquare, viewMode, lastMove, legalFor, onMoveRequest, onReady, onLost, onSelect };
  });

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    let wanted = true;
    let scene: BoardScene | null = null;

    const events: BoardEvents = {
      onReady: () => latest.current.onReady?.(),
      onLost: () => latest.current.onLost?.(),
      onMoveRequest: (from, to) => latest.current.onMoveRequest(from, to),
      onSelect: (square) => latest.current.onSelect?.(square),
    };

    BoardScene.open(host, events, () => wanted)
      .then((opened) => {
        if (!opened || !wanted) {
          opened?.dispose();
          return;
        }
        scene = opened;
        sceneRef.current = opened;
        const now = latest.current;
        opened.setHintSource((square) => latest.current.legalFor(square));
        opened.setViewMode(now.viewMode);
        opened.setState({ fen: now.fen, mySide: now.mySide, movable: now.movable, checkSquare: now.checkSquare });
        opened.setLastMove(now.lastMove?.from ?? null, now.lastMove?.to ?? null);
        window.__chessProbe = { projectSquare: (square) => opened.projectSquare(square) };
      })
      .catch((error: unknown) => {
        console.error(error);
        if (wanted) latest.current.onLost?.();
      });

    return () => {
      wanted = false;
      window.__chessProbe = undefined;
      sceneRef.current = null;
      scene?.dispose();
    };
  }, []);

  useEffect(() => {
    sceneRef.current?.setState({ fen, mySide, movable, checkSquare });
  }, [fen, mySide, movable, checkSquare]);

  useEffect(() => {
    sceneRef.current?.setViewMode(viewMode);
  }, [viewMode]);

  useEffect(() => {
    sceneRef.current?.setLastMove(lastMove?.from ?? null, lastMove?.to ?? null);
  }, [lastMove?.from, lastMove?.to]);

  return (
    <div
      ref={hostRef}
      role="img"
      aria-label="A moonlit castle library with a chessboard on the table."
      className={className ?? "absolute inset-0"}
      data-testid="board-canvas"
      data-fen={fen}
      data-pieces={parseFen(fen).length}
      data-my-side={mySide}
      data-movable={movable ? "true" : "false"}
      data-version={version}
      data-check-square={checkSquare ?? ""}
    />
  );
}

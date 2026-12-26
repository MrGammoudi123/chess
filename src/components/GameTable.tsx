"use client";

import { Chess, type Move, type Square } from "chess.js";
import dynamic from "next/dynamic";
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import MaterialPanel from "./MaterialPanel";
import AccessibleBoard, { PIECE_NAME } from "./AccessibleBoard";
import SettingsDialog from "./SettingsDialog";
import { useAmbience } from "./useSound";
import { materialFeedback } from "@/lib/game-feedback";
import { replayMoves, toPgn } from "@/lib/local-game";
import { updateSettings, useSettings, type ViewMode } from "@/lib/settings";
import type { PromotionPiece } from "@/lib/protocol";
import type { BoardState } from "@/scene/BoardScene";
import { cn } from "@/utils/cn";

const BoardCanvas = dynamic(() => import("./BoardCanvas"), { ssr: false, loading: () => <div className="absolute inset-0 bg-night" /> });

export interface GameTableProps {
  gameId: number;
  moves: string[];
  version: number;
  side: "white" | "black";
  /** Colour the local player may move now. */
  movable: "w" | "b" | null;
  end: { result: string; reason: string } | null;
  pending: { from: string; to: string } | null;
  hint?: { from: string; to: string } | null;
  onMove(from: string, to: string, promotion?: PromotionPiece): void;
  /** False until there is something to draw (e.g. a room without a seat). */
  ready: boolean;
  presence?: boolean;
  players: { white: string; black: string };
  heading: ReactNode;
  topRight: ReactNode;
  status: string | null;
  detail: string;
  below?: ReactNode;
  actions?: ReactNode;
  resultTitle: string | null;
  resultActions?: ReactNode;
  chat?: (visible: boolean) => ReactNode;
  unread?: number;
  children?: ReactNode;
}

export function describeMove(move: Move): string {
  const who = move.color === "w" ? "Ivory" : "Red";
  let text = move.flags.includes("k")
    ? `${who} castles kingside`
    : move.flags.includes("q")
      ? `${who} castles queenside`
      : `${who} ${PIECE_NAME[move.piece]} ${move.from} to ${move.to}`;
  if (move.captured) text += `, takes ${PIECE_NAME[move.captured]}${move.flags.includes("e") ? " en passant" : ""}`;
  if (move.promotion) text += `, becomes a ${PIECE_NAME[move.promotion]}`;
  if (move.san.endsWith("#")) text += ". Checkmate";
  else if (move.san.endsWith("+")) text += ". Check";
  return text;
}

export default function GameTable(props: GameTableProps) {
  const { moves, side, movable, end, pending, onMove, gameId } = props;
  const settings = useSettings();
  useAmbience();
  const [chosenView, setViewMode] = useState<ViewMode | null>(null);
  const viewMode = chosenView ?? settings.camera;
  const [ply, setPly] = useState<number | null>(null);
  const [promo, setPromo] = useState<{ from: string; to: string; game: number; at: number } | null>(null);
  const [tab, setTab] = useState<"moves" | "chat" | null>(null);
  const [flat, setFlat] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [glLost, setGlLost] = useState(false);
  const [cinematic, setCinematic] = useState(false);
  const [skip, setSkip] = useState(0);
  const [recenter, setRecenter] = useState(0);
  const [dismissed, setDismissed] = useState<number | null>(null);

  useEffect(() => {
    document.documentElement.classList.toggle("hc", settings.highContrast);
  }, [settings.highContrast]);

  const shown = ply === null || ply > moves.length ? moves.length : ply;
  const reviewing = shown < moves.length;
  const key = moves.slice(0, shown).join(" ");
  const position = useMemo(() => {
    const chess = replayMoves(key ? key.split(" ") : []);
    const last = chess.history({ verbose: true }).at(-1) ?? null;
    return { chess, last, fen: chess.fen() };
  }, [key]);
  const { chess, last, fen } = position;
  const material = useMemo(() => materialFeedback(fen, key ? key.split(" ") : []), [fen, key]);
  const shownEnd = reviewing ? null : end;
  const checkSquare = useMemo(() => {
    if (!chess.isCheck() || (shownEnd && shownEnd.reason !== "checkmate")) return null;
    for (const row of chess.board()) for (const p of row) if (p?.type === "k" && p.color === chess.turn()) return p.square as string;
    return null;
  }, [chess, shownEnd]);

  const liveMovable = reviewing ? null : movable;
  const promoting = promo && promo.game === gameId && promo.at === moves.length && liveMovable ? promo : null;
  const shownPending = reviewing ? null : (promoting ?? pending);
  const boardMovable = promoting || pending ? null : liveMovable;

  const legalFor = useCallback(
    (square: string) => [...new Set(chess.moves({ square: square as Square, verbose: true }).map((m) => m.to as string))],
    [chess],
  );
  const requestMove = useCallback(
    (from: string, to: string) => {
      const options = chess.moves({ square: from as Square, verbose: true }).filter((m) => m.to === to);
      if (!options.length) return;
      if (options.some((m) => m.promotion)) setPromo({ from, to, game: gameId, at: moves.length });
      else onMove(from, to);
    },
    [chess, onMove, gameId, moves.length],
  );

  const lastFrom = last?.from ?? null;
  const lastTo = last?.to ?? null;
  const hintFrom = (!reviewing && props.hint?.from) || null;
  const hintTo = (!reviewing && props.hint?.to) || null;
  const pendingFrom = shownPending?.from ?? null;
  const pendingTo = shownPending?.to ?? null;
  const endResult = shownEnd?.result ?? null;
  const endReason = shownEnd?.reason ?? null;
  const state: BoardState = useMemo(
    () => ({
      moves: key ? key.split(" ") : [],
      mySide: side,
      movable: boardMovable,
      checkSquare,
      lastMove: lastFrom && lastTo ? { from: lastFrom, to: lastTo } : null,
      end: endResult && endReason ? { result: endResult, reason: endReason } : null,
      pending: pendingFrom && pendingTo ? { from: pendingFrom, to: pendingTo } : null,
      hint: hintFrom && hintTo ? { from: hintFrom, to: hintTo } : null,
      game: gameId,
    }),
    [key, side, boardMovable, checkSquare, lastFrom, lastTo, endResult, endReason, pendingFrom, pendingTo, hintFrom, hintTo, gameId],
  );

  const go = (next: number) => setPly(next >= moves.length ? null : Math.max(0, next));

  function exportPgn() {
    const pgn = toPgn(moves, props.players.white, props.players.black, end?.result ?? "*");
    const url = URL.createObjectURL(new Blob([pgn], { type: "application/x-chess-pgn" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = "midnight-library.pgn";
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  const pairs = Array.from({ length: Math.ceil(moves.length / 2) }, (_, i) => i * 2);
  const showResult = Boolean(end && !reviewing && !cinematic && dismissed !== gameId && props.resultTitle);
  const announcement = [last ? describeMove(last) : "", shownEnd ? `Game over. ${props.resultTitle ?? ""}, ${shownEnd.reason}.` : ""]
    .filter(Boolean)
    .join(". ");

  return (
    <main className="relative h-dvh w-full overflow-hidden bg-night text-moon select-none">
      {props.ready && (
        <BoardCanvas
          className={cn("absolute inset-0 touch-none", tab && "beside-journal")}
          state={state}
          fen={fen}
          version={props.version}
          viewMode={viewMode}
          legalFor={legalFor}
          onMoveRequest={requestMove}
          onLost={() => setGlLost(true)}
          onCinematic={setCinematic}
          presence={props.presence}
          skip={skip}
          recenter={recenter}
        />
      )}
      <p className="sr-only" role="log" aria-live="polite">
        {announcement}
      </p>

      <div className="room-shade pointer-events-none absolute inset-x-0 top-0 z-10 px-[max(0.75rem,3vw)] pt-[max(0.75rem,env(safe-area-inset-top))] pb-10">
        <div className="flex flex-wrap items-start justify-between gap-2 sm:gap-4">
          <div className="pointer-events-auto min-w-0">
            {props.heading}
            {props.ready && <MaterialPanel material={material} myColour={side === "white" ? "w" : "b"} />}
          </div>
          <div className="pointer-events-auto flex min-w-0 max-w-full flex-col items-start gap-1 sm:items-end">
            {props.topRight}
            <div className="flex flex-wrap items-center gap-x-3 sm:justify-end">
              <button type="button" className="quiet-link text-base" onClick={() => setSettingsOpen(true)} data-testid="open-settings">
                Settings
              </button>
              <button type="button" className="quiet-link text-base" aria-expanded={tab !== null} onClick={() => setTab(tab ? null : props.unread ? "chat" : "moves")} data-testid="journal-toggle">
                Journal
                {!!props.unread && !settings.chatMuted && tab !== "chat" && (
                  <span className="badge" data-testid="unread">
                    {props.unread}
                  </span>
                )}
              </button>
              <button type="button" className="quiet-link text-base" aria-pressed={flat} onClick={() => setFlat(!flat)} data-testid="flat-toggle">
                Keyboard board
              </button>
            </div>
          </div>
        </div>
      </div>

      {(flat || glLost) && props.ready && (
        <div className="flat-layer">
          <div className="m-auto grid justify-items-center gap-2">
            {glLost && (
              <p className="max-w-md text-center font-pica" data-testid="webgl-lost">
                The 3D library could not be drawn, so here is the board in plain form. Nothing has been lost.
              </p>
            )}
            <AccessibleBoard fen={fen} side={side} movable={boardMovable} checkSquare={checkSquare} lastMove={state.lastMove} legalFor={legalFor} onMove={requestMove} />
            <p className="font-pica text-lg" aria-hidden>
              {props.status ?? props.resultTitle}
            </p>
            {!glLost && (
              <button type="button" className="quiet-link text-lg" onClick={() => setFlat(false)}>
                Return to the library
              </button>
            )}
          </div>
        </div>
      )}

      <aside className={cn("journal", !tab && "hidden")} aria-label="Journal">
        <div className="flex items-center justify-between gap-2 border-b border-[#5b4226]/40 px-3">
          <div role="tablist" className="flex gap-4">
            <button type="button" role="tab" aria-selected={tab === "moves"} onClick={() => setTab("moves")} className="tab">
              Moves
            </button>
            {props.chat && (
              <button type="button" role="tab" aria-selected={tab === "chat"} onClick={() => setTab("chat")} className="tab" data-testid="chat-tab">
                Correspondence
              </button>
            )}
          </div>
          <button type="button" className="tab" onClick={() => setTab(null)} aria-label="Close journal">
            ✕
          </button>
        </div>
        <div className={cn("flex min-h-0 flex-1 flex-col", tab !== "moves" && "hidden")}>
          <ol className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 py-2" data-testid="move-list">
            {pairs.length === 0 && <li className="italic opacity-70">The page is still blank.</li>}
            {pairs.map((i) => (
              <li key={i} className="grid grid-cols-[2.5rem_1fr_1fr] items-center">
                <span className="opacity-60">{i / 2 + 1}.</span>
                {[i, i + 1].map((n) =>
                  moves[n] ? (
                    <button key={n} type="button" className={cn("ink-move", shown === n + 1 && "ink-current")} onClick={() => go(n + 1)}>
                      {moves[n]}
                    </button>
                  ) : (
                    <span key={n} />
                  ),
                )}
              </li>
            ))}
          </ol>
          <div className="flex items-center justify-around border-t border-[#5b4226]/40 px-2">
            {(
              [
                ["⏮", "First position", 0],
                ["◀", "Previous move", shown - 1],
                ["▶", "Next move", shown + 1],
                ["⏭", "Latest position", moves.length],
              ] as const
            ).map(([icon, label, target]) => (
              <button key={label} type="button" className="tab" aria-label={label} onClick={() => go(target)}>
                {icon}
                {"\uFE0E"}
              </button>
            ))}
            <button type="button" className="tab" onClick={exportPgn} disabled={!moves.length} data-testid="export-pgn">
              PGN
            </button>
          </div>
        </div>
        {props.chat && <div className={cn("flex min-h-0 flex-1 flex-col", tab !== "chat" && "hidden")}>{props.chat(tab === "chat")}</div>}
      </aside>

      <div className="foot-shade pointer-events-none absolute inset-x-0 bottom-0 z-10 px-[max(0.75rem,3vw)] pt-14 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
        <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-1">
          <div className="pointer-events-auto min-w-0">
            <p className={cn("font-canon text-[clamp(1.6rem,4.4vw,3.2rem)] leading-[0.95]", end && "text-candle")} data-testid="turn-status" aria-live="polite">
              {props.status}
            </p>
            <p className="mt-1 font-pica text-base text-moon/75" data-testid="result-reason">
              {props.detail}
            </p>
            {reviewing && (
              <button type="button" className="quiet-link text-base text-candle" onClick={() => setPly(null)} data-testid="return-live">
                Reviewing move {shown} of {moves.length}. Return to the board
              </button>
            )}
            {props.below}
          </div>
          <div className="pointer-events-auto flex flex-col items-start gap-1 sm:items-end">
            <div className="flex flex-wrap items-center gap-x-4">
              {(
                [
                  ["board", "Board View"],
                  ["library", "Library View"],
                  ["player", "Player View"],
                ] as const
              ).map(([mode, label]) => (
                <button
                  key={mode}
                  type="button"
                  onClick={() => {
                    setViewMode(mode);
                    setRecenter((n) => n + 1);
                    updateSettings({ camera: mode });
                  }}
                  className={cn("quiet-link text-base sm:text-lg", viewMode === mode && "text-candle")}
                  data-testid={`${mode}-view`}
                  aria-pressed={viewMode === mode}
                >
                  {label}
                </button>
              ))}
            </div>
            <div className="flex flex-wrap items-center gap-x-4">{props.actions}</div>
          </div>
        </div>
      </div>

      {cinematic && (
        <button type="button" className="quiet-link absolute top-1/2 right-4 z-30 text-lg" onClick={() => setSkip((n) => n + 1)} data-testid="skip-cinematic">
          Skip
        </button>
      )}

      {showResult && (
        <section className="result-card" role="dialog" aria-labelledby="result-title" data-testid="result-card">
          <h2 id="result-title">{props.resultTitle}</h2>
          <p>
            {end!.result} · {end!.reason}
          </p>
          <div className="flex flex-wrap justify-center gap-x-5">
            {props.resultActions}
            <button type="button" onClick={() => (setDismissed(gameId), setTab("moves"))} data-testid="review-game">
              Review the game
            </button>
            <button type="button" onClick={exportPgn}>
              Export PGN
            </button>
          </div>
        </section>
      )}

      {promoting && (
        <section className="absolute inset-0 z-30 grid place-items-center bg-night/55 px-6" data-testid="promo-dialog" role="dialog" aria-modal="true" aria-label="Choose a promotion">
          <div
            className="result-card static translate-x-0 translate-y-0"
            onKeyDown={(e) => e.key === "Escape" && setPromo(null)}
          >
            <h2>Crown your pawn</h2>
            <div className="flex flex-wrap justify-center gap-3">
              {(["q", "r", "b", "n"] as const).map((piece, i) => (
                <button
                  key={piece}
                  type="button"
                  autoFocus={i === 0}
                  data-testid={`promo-${piece}`}
                  className="promo-choice"
                  onClick={() => {
                    setPromo(null);
                    onMove(promoting.from, promoting.to, piece);
                  }}
                >
                  {PIECE_NAME[piece]}
                </button>
              ))}
            </div>
            <button type="button" onClick={() => setPromo(null)}>
              Not yet
            </button>
          </div>
        </section>
      )}

      {props.children}
      <SettingsDialog open={settingsOpen} onClose={() => setSettingsOpen(false)} />
    </main>
  );
}

/** Kept for callers that need the position after a history. */
export const chessAfter = (moves: string[]): Chess => replayMoves(moves);

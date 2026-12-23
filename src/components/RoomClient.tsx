"use client";

import { Chess, type Square } from "chess.js";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import MaterialPanel from "./MaterialPanel";
import { checkedKing, confirmedSound, isCurrentView, materialFeedback } from "@/lib/game-feedback";
import { RoomAudio, readSoundPreferences, saveSoundPreferences, type SoundPreferences } from "@/lib/room-audio";
import type { PlayerView, PromotionPiece } from "@/lib/protocol";
import type { PlayerSide, ViewMode } from "@/scene/BoardScene";
import { cn } from "@/utils/cn";

const BoardCanvas = dynamic(() => import("./BoardCanvas"), {
  ssr: false,
  loading: () => <div className="absolute inset-0 bg-night" />,
});

const START_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
const POLL_MS = 850;
const MAX_POLL_MS = 3000;

type Phase = "loading" | "ready" | "missing" | "full" | "error";
type Link = "online" | "reconnecting" | "offline";

interface Props {
  code: string;
}

function newRequestId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return crypto.randomUUID().replace(/-/g, "");
  }
  return Math.random().toString(36).slice(2).padEnd(24, "0");
}

export default function RoomClient({ code }: Props) {
  const [view, setView] = useState<PlayerView | null>(null);
  const [phase, setPhase] = useState<Phase>("loading");
  const [link, setLink] = useState<Link>("online");
  const [notice, setNotice] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<ViewMode>("library");
  const [promo, setPromo] = useState<{ from: string; to: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmResign, setConfirmResign] = useState(false);
  const [copied, setCopied] = useState(false);
  const [glLost, setGlLost] = useState(false);
  const [sound, setSound] = useState<SoundPreferences>(readSoundPreferences);
  const audio = useRef<RoomAudio | null>(null);
  const viewRef = useRef<PlayerView | null>(null);

  useEffect(() => {
    const player = new RoomAudio();
    audio.current = player;
    return () => { audio.current = null; player.dispose(); };
  }, [code]);

  function changeSound(next: SoundPreferences) {
    setSound(next);
    saveSoundPreferences(next);
    audio.current?.setPreferences(next);
  }

  // Both polling and action replies share one monotonic authoritative stream.
  const acceptView = useCallback((next: PlayerView) => {
    const previous = viewRef.current;
    if (!isCurrentView(previous, next)) return false;
    const oldGame = previous?.code === next.code ? previous.game : null;
    if (next.joined && next.game) {
      let freshSeat = false;
      try {
        const key = `chess:room:seen:${next.code}`;
        freshSeat = !localStorage.getItem(key);
        localStorage.setItem(key, "1");
      } catch { /* If storage is blocked, suppress initial sounds rather than replay on refresh. */ }
      const event = confirmedSound(oldGame, next.game, freshSeat);
      if (event) audio.current?.play(event);
    }
    viewRef.current = next;
    setView(next);
    return true;
  }, []);

  // The link needs this browser's own origin. The room mounts on the client, so
  // the origin is known on the very first render.
  const inviteUrl = useMemo(() => `${window.location.origin}/room/${code}`, [code]);

  const game = view?.game ?? null;
  const side: PlayerSide = view?.side ?? "white";
  const myColour = side === "white" ? "w" : "b";
  const myTurn = game?.status === "active" && game.turn === myColour;
  const movable = Boolean(view?.joined && myTurn && link !== "offline" && !busy && !promo);
  const opponentSide: PlayerSide = side === "white" ? "black" : "white";

  /* ------------------------------ local hints only --------------------------- */

  const movesKey = game?.moves.join(" ") ?? "";
  const fen = game?.fen ?? START_FEN;
  const material = useMemo(() => materialFeedback(fen, movesKey ? movesKey.split(" ") : []), [fen, movesKey]);
  const checkSquare = checkedKing(game);
  const chess = useMemo(() => {
    const c = new Chess();
    for (const san of movesKey ? movesKey.split(" ") : []) {
      try {
        c.move(san);
      } catch {
        break;
      }
    }
    return c;
  }, [movesKey]);
  const chessRef = useRef(chess);
  useEffect(() => {
    chessRef.current = chess;
  }, [chess]);

  const legalFor = useCallback((square: string) => {
    try {
      const moves = chessRef.current.moves({ square: square as Square, verbose: true });
      return Array.from(new Set(moves.map((m) => m.to as string)));
    } catch {
      return [];
    }
  }, []);

  /* ---------------------------------- polling -------------------------------- */

  const pollNow = useRef<() => void>(() => {});
  const lastVersion = useRef<number | null>(null);

  useEffect(() => {
    let stopped = false;
    let timer: number | undefined;
    let delay = POLL_MS;

    const schedule = () => {
      if (stopped) return;
      if (timer) window.clearTimeout(timer);
      timer = window.setTimeout(poll, document.hidden ? Math.max(delay, 3500) : delay);
    };

    const poll = async () => {
      if (stopped) return;
      try {
        const response = await fetch(`/api/rooms/${code}`, { cache: "no-store" });
        if (response.status === 404) {
          setPhase("missing");
          return;
        }
        if (!response.ok) throw new Error(`poll ${response.status}`);
        const data: { view: PlayerView } = await response.json();
        if (stopped) return;
        if (!acceptView(data.view)) { schedule(); return; }
        setLink("online");
        delay = POLL_MS;
        const version = data.view.game?.version ?? null;
        if (version !== null && version !== lastVersion.current) {
          lastVersion.current = version;
          setNotice(null);
        }
        setPhase(data.view.joined ? "ready" : data.view.full ? "full" : "error");
      } catch {
        setLink(navigator.onLine ? "reconnecting" : "offline");
        delay = Math.min(MAX_POLL_MS, Math.round(delay * 1.5));
      }
      schedule();
    };

    pollNow.current = () => {
      if (stopped) return;
      if (timer) window.clearTimeout(timer);
      void poll();
    };

    void (async () => {
      try {
        await fetch("/api/session", { method: "POST" });
        const response = await fetch(`/api/rooms/${code}/join`, { method: "POST" });
        if (response.status === 404) {
          setPhase("missing");
          return;
        }
        const data: { view?: PlayerView; error?: { message: string } } = await response.json();
        if (!response.ok || !data.view) {
          setPhase("error");
          setNotice(data.error?.message ?? "The room could not be opened.");
          return;
        }
        if (stopped) return;
        if (!acceptView(data.view)) return;
        setPhase(data.view.joined ? "ready" : data.view.full ? "full" : "error");
        if (data.view.joined) schedule();
      } catch {
        setLink(navigator.onLine ? "reconnecting" : "offline");
        delay = MAX_POLL_MS;
        schedule();
      }
    })();

    const wake = () => pollNow.current();
    const onVisibility = () => {
      if (!document.hidden) wake();
    };
    const onOffline = () => setLink("offline");
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("online", wake);
    window.addEventListener("offline", onOffline);

    return () => {
      stopped = true;
      if (timer) window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("online", wake);
      window.removeEventListener("offline", onOffline);
    };
  }, [code, acceptView]);

  /* ---------------------------------- actions -------------------------------- */

  const sendMove = useCallback(
    async (from: string, to: string, promotion?: PromotionPiece) => {
      const current = view?.game;
      if (!current || current.status !== "active" || !view?.joined) return;
      setBusy(true);
      setNotice(null);
      try {
        const response = await fetch(`/api/rooms/${code}/move`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ requestId: newRequestId(), from, to, promotion, expectedVersion: current.version }),
        });
        const data: { accepted?: boolean; reason?: { code: string; message: string }; view?: PlayerView } =
          await response.json();
        if (data.view) {
          acceptView(data.view);
          setLink("online");
        }
        if (!data.accepted) {
          if (data.reason?.code === "PROMOTION_REQUIRED") setPromo({ from, to });
          else setNotice(data.reason?.message ?? "That move was refused.");
        }
      } catch {
        setLink(navigator.onLine ? "reconnecting" : "offline");
        setNotice("The connection dropped. The move was not sent; the board will resynchronise.");
      } finally {
        setBusy(false);
      }
    },
    [code, view, acceptView],
  );

  const requestMove = useCallback(
    (from: string, to: string) => {
      let needsPromotion = false;
      try {
        const options = chessRef.current.moves({ square: from as Square, verbose: true });
        needsPromotion = options.some((m) => m.to === to && (m.promotion as string | undefined) !== undefined);
      } catch {
        needsPromotion = false;
      }
      if (needsPromotion) {
        setPromo({ from, to });
        return;
      }
      void sendMove(from, to);
    },
    [sendMove],
  );

  async function post(path: string, body?: unknown) {
    setBusy(true);
    try {
      const response = await fetch(`/api/rooms/${code}/${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body ?? {}),
      });
      const data: { accepted?: boolean; reason?: { message: string }; view?: PlayerView } = await response.json();
      if (data.view) acceptView(data.view);
      if (data.accepted === false) setNotice(data.reason?.message ?? "That request was refused.");
    } catch {
      setLink(navigator.onLine ? "reconnecting" : "offline");
      setNotice("The connection dropped. Nothing was sent.");
    } finally {
      setBusy(false);
    }
  }

  async function copyInvite() {
    try {
      await navigator.clipboard.writeText(inviteUrl);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setNotice("Copying is blocked here — select the link and copy it by hand.");
    }
  }

  /* ----------------------------------- words --------------------------------- */

  const waiting = game?.status === "waiting" || (view?.joined === true && !view.full && !game);
  const finished = game?.status === "finished" && !!game.result;
  const resultLine = finished && game.result
    ? game.result === "1/2-1/2"
      ? "Draw"
      : (game.result === "1-0") === (side === "white")
        ? "You win"
        : "You lost"
    : null;
  const turnLine = finished ? null : waiting ? "Waiting for opponent" : myTurn ? "Your turn" : "Opponent's turn";
  const opponentPresent = view ? view.presence[opponentSide] : false;
  const lastSan = game?.lastMove?.san ?? null;

  if (phase === "missing" || phase === "full" || phase === "error") {
    return (
      <main className="grid min-h-dvh place-items-center bg-night px-6 py-16 text-moon">
        <section className="max-w-md text-center" data-testid="room-card">
          <h1 className="font-canon text-4xl leading-tight">
            {phase === "missing" ? "No such room" : phase === "full" ? "The table is full" : "The door stuck"}
          </h1>
          <p className="mt-4 font-pica text-lg leading-snug text-moon/80">
            {phase === "missing"
              ? "This invitation does not lead to a room. Check the link, or make a new room."
              : phase === "full"
                ? "Two players already hold the ivory and the red pieces. A third cannot take a seat."
                : (notice ?? "Something went wrong while opening the room.")}
          </p>
          <Link href="/play" className="quiet-link mt-8 inline-block text-lg">
            Back to the lobby
          </Link>
        </section>
      </main>
    );
  }

  return (
    <main className="relative h-dvh w-full overflow-hidden bg-night text-moon select-none">
      {view?.joined && (
        <BoardCanvas
          className="absolute inset-0 touch-none"
          fen={fen}
          checkSquare={checkSquare}
          mySide={side}
          movable={movable}
          version={game?.version ?? 0}
          viewMode={viewMode}
          lastMove={game?.lastMove ? { from: game.lastMove.from, to: game.lastMove.to } : null}
          legalFor={legalFor}
          onMoveRequest={requestMove}
          onLost={() => setGlLost(true)}
        />
      )}

      {/* top strip: invitation and status */}
      <div className="room-shade pointer-events-none absolute inset-x-0 top-0 z-10 px-[max(1rem,3vw)] pt-[max(1rem,2.5vh)] pb-16">
        <div className="pointer-events-auto flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0">
            <h1 className="font-canon text-[clamp(1.6rem,3vw,2.4rem)] leading-none">Play with a Friend</h1>
            <p className="mt-2 font-pica text-base text-moon/75" data-testid="side-label">
              You play {side === "white" ? "Ivory — White" : "Red — Black"}
            </p>
            {view?.joined && <MaterialPanel material={material} myColour={myColour} />}
          </div>
          <div className="flex min-w-0 flex-col items-start gap-2 sm:items-end">
            <div className="flex min-w-0 items-center gap-2">
              <input
                readOnly
                value={inviteUrl}
                aria-label="Invitation link"
                data-testid="invite-link"
                onFocus={(event) => event.currentTarget.select()}
                className="h-10 w-[min(62vw,26rem)] min-w-0 rounded-sm border border-moon/20 bg-night/60 px-2 font-pica text-base text-moon/85 outline-none focus:border-moon/50"
              />
              <button type="button" onClick={copyInvite} className="quiet-link text-base" data-testid="copy-invite">
                {copied ? "Copied" : "Copy Invite Link"}
              </button>
            </div>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <button type="button" className="quiet-link text-base" aria-pressed={sound.muted} data-testid="sound-toggle"
                onClick={() => changeSound({ ...sound, muted: !sound.muted })}>
                {sound.muted ? "Sound off" : "Sound on"}
              </button>
              <label className="flex items-center gap-1 font-pica text-sm text-moon/80">
                Volume
                <input type="range" min="0" max="100" step="5" value={Math.round(sound.volume * 100)}
                  className="w-16 accent-amber-400" aria-label="Sound volume" data-testid="sound-volume"
                  onChange={event => changeSound({ ...sound, volume: Number(event.target.value) / 100 })} />
              </label>
              <Link href="/play" className="quiet-link text-base" data-testid="lobby-link">Another room</Link>
            </div>
          </div>
        </div>
      </div>

      {/* bottom strip: turn, status, controls */}
      <div className="words-shade pointer-events-none absolute inset-x-0 bottom-0 z-10 px-[max(1rem,3vw)] pt-20 pb-[max(1.25rem,4vh)]">
        <div className="pointer-events-auto flex flex-wrap items-end justify-between gap-4">
          <div className="min-w-0">
            <p
              className={cn(
                "font-canon text-[clamp(2rem,4.4vw,3.4rem)] leading-[0.95]",
                finished && "text-candle",
              )}
              data-testid="turn-status"
              aria-live="polite"
            >
              {resultLine ?? turnLine}
            </p>
            <p className="mt-2 font-pica text-base text-moon/75" data-testid="result-reason">
              {finished
                ? `${game.result} · ${game.resultReason ?? "finished"}`
                : lastSan
                  ? `Last move ${lastSan}`
                  : "Standard position, thirty-two pieces."}
            </p>
            <p className="mt-1 flex flex-wrap gap-x-3 font-pica text-base text-moon/60" data-testid="presence">
              <span>
                {opponentPresent ? "Opponent at the table" : waiting ? "Waiting for opponent" : "Opponent reconnecting…"}
              </span>
              <span aria-hidden>·</span>
              <span data-testid="connection-status">
                {link === "online" ? "Connected" : link === "reconnecting" ? "Reconnecting…" : "Offline"}
              </span>
            </p>
            <p aria-live="polite" className="mt-2 min-h-6 font-pica text-base text-candle" data-testid="notice">
              {notice}
            </p>
          </div>

          <div className="flex flex-col items-start gap-3 sm:items-end">
            <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
              <button
                type="button"
                onClick={() => setViewMode("board")}
                className={cn("quiet-link text-lg", viewMode === "board" && "text-candle")}
                data-testid="board-view"
                aria-pressed={viewMode === "board"}
              >
                Board View
              </button>
              <button
                type="button"
                onClick={() => setViewMode("library")}
                className={cn("quiet-link text-lg", viewMode === "library" && "text-candle")}
                data-testid="library-view"
                aria-pressed={viewMode === "library"}
              >
                Library View
              </button>
            </div>

            {game?.status === "active" && (
              <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
                {game.drawOfferBy === side ? (
                  <span className="font-pica text-base italic text-moon/60" data-testid="draw-offered">
                    Draw offered…
                  </span>
                ) : game.drawOfferBy ? (
                  <>
                    <button
                      type="button"
                      onClick={() => post("draw", { action: "accept" })}
                      disabled={busy}
                      className="quiet-link text-lg"
                      data-testid="draw-accept"
                    >
                      Accept Draw
                    </button>
                    <button
                      type="button"
                      onClick={() => post("draw", { action: "decline" })}
                      disabled={busy}
                      className="quiet-link text-lg"
                      data-testid="draw-decline"
                    >
                      Decline Draw
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    onClick={() => post("draw", { action: "offer" })}
                    disabled={busy}
                    className="quiet-link text-lg"
                    data-testid="draw-offer"
                  >
                    Offer Draw
                  </button>
                )}
                {confirmResign ? (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        setConfirmResign(false);
                        void post("resign");
                      }}
                      disabled={busy}
                      className="quiet-link text-lg text-candle"
                      data-testid="resign-confirm"
                    >
                      Yes, resign
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmResign(false)}
                      className="quiet-link text-base"
                    >
                      Keep playing
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmResign(true)}
                    disabled={busy}
                    className="quiet-link text-lg"
                    data-testid="resign"
                  >
                    Resign
                  </button>
                )}
              </div>
            )}

            {checkSquare && (
              <p role="status" className="font-pica text-base text-red-300" data-testid="check">
                {finished ? "Checkmate." : myTurn ? "You are in check." : "Opponent is in check."}
              </p>
            )}
          </div>
        </div>
      </div>

      {/* waiting for the second player */}
      {waiting && view?.joined && (
        <section
          className="absolute inset-0 z-20 grid place-items-center bg-night/45 px-6"
          data-testid="waiting-card"
        >
          <div className="pointer-events-auto w-full max-w-md rounded-sm border border-moon/15 bg-night/85 px-6 py-7 text-center backdrop-blur-sm">
            <h2 className="font-canon text-3xl leading-tight">Waiting for opponent</h2>
            <p className="mt-3 font-pica text-base leading-snug text-moon/80">
              Send the invitation to your friend. The board keeps your seat while you wait, and the room takes only one
              more player.
            </p>
            <button type="button" className="quiet-link mt-3 text-base" onClick={() => changeSound({ ...sound, muted: !sound.muted })}>
              {sound.muted ? "Sound off — enable" : "Sound on — mute"}
            </button>
            <div className="mt-5 flex items-center gap-2">
              <input
                readOnly
                value={inviteUrl}
                aria-label="Invitation link"
                data-testid="waiting-invite-link"
                onFocus={(event) => event.currentTarget.select()}
                className="h-10 w-full min-w-0 rounded-sm border border-moon/20 bg-night/70 px-2 font-pica text-base text-moon/85 outline-none focus:border-moon/50"
              />
              <button type="button" onClick={copyInvite} className="quiet-link shrink-0 text-base">
                {copied ? "Copied" : "Copy"}
              </button>
            </div>
          </div>
        </section>
      )}

      {/* promotion choice */}
      {promo && (
        <section className="absolute inset-0 z-30 grid place-items-center bg-night/55 px-6" data-testid="promo-dialog">
          <div className="pointer-events-auto w-full max-w-sm rounded-sm border border-candle/25 bg-night/90 px-6 py-6 text-center">
            <h2 className="font-canon text-2xl">Choose the new piece</h2>
            <div className="mt-4 flex flex-wrap justify-center gap-x-6 gap-y-2">
              {(["q", "r", "b", "n"] as PromotionPiece[]).map((piece) => (
                <button
                  key={piece}
                  type="button"
                  data-testid={`promo-${piece}`}
                  onClick={() => {
                    const move = promo;
                    setPromo(null);
                    void sendMove(move.from, move.to, piece);
                  }}
                  className="quiet-link text-lg"
                >
                  {piece === "q" ? "Queen" : piece === "r" ? "Rook" : piece === "b" ? "Bishop" : "Knight"}
                </button>
              ))}
            </div>
            <button type="button" onClick={() => setPromo(null)} className="quiet-link mt-5 text-base text-moon/70">
              Cancel
            </button>
          </div>
        </section>
      )}

      {glLost && (
        <section className="absolute inset-0 z-40 grid place-items-center bg-night/85 px-6" data-testid="webgl-lost">
          <div className="max-w-sm text-center">
            <h2 className="font-canon text-3xl">The library went dark</h2>
            <p className="mt-3 font-pica text-base text-moon/80">
              WebGL was lost, so the room cannot be drawn. Reload the page: your seat, the board and the move history are
              kept on the server.
            </p>
          </div>
        </section>
      )}
    </main>
  );
}

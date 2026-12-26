"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import GameTable from "./GameTable";
import ChatPanel, { type OutgoingMessage } from "./ChatPanel";
import { setSoundPreferences, useGameSounds, useSoundPreferences } from "./useSound";
import { checkedKing, isCurrentView } from "@/lib/game-feedback";
import { SyncCoordinator, type LinkState } from "@/lib/sync";
import type { ChatMessage, PlayerView, PromotionPiece, SyncResponse } from "@/lib/protocol";

type Phase = "loading" | "ready" | "missing" | "full" | "error";

/** A state-changing request whose outcome is not yet known. */
interface Pending {
  path: "move" | "draw" | "resign" | "rematch";
  body: Record<string, unknown>;
  attempts: number;
}

function newRequestId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) return crypto.randomUUID().replace(/-/g, "");
  return Array.from({ length: 4 }, () => Math.random().toString(36).slice(2, 10)).join("");
}

const stored = {
  get(key: string): string | null {
    try {
      return sessionStorage.getItem(key);
    } catch {
      return null;
    }
  },
  set(key: string, value: string | null) {
    try {
      if (value === null) sessionStorage.removeItem(key);
      else sessionStorage.setItem(key, value);
    } catch {
      /* private mode: kept in memory only */
    }
  },
};

export default function RoomClient({ code }: { code: string }) {
  const router = useRouter();
  const [view, setView] = useState<PlayerView | null>(null);
  const [phase, setPhase] = useState<Phase>("loading");
  const [link, setLink] = useState<LinkState>("online");
  const [notice, setNotice] = useState<string | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [confirmResign, setConfirmResign] = useState(false);
  const [copied, setCopied] = useState(false);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [outgoing, setOutgoing] = useState<OutgoingMessage[]>([]);
  const [seen, setSeen] = useState(() => {
    try {
      return Number(localStorage.getItem(`chess:room:read:${code}`) ?? 0);
    } catch {
      return 0;
    }
  });
  const sound = useSoundPreferences();
  const playSounds = useGameSounds();

  const viewRef = useRef<PlayerView | null>(null);
  const pendingRef = useRef<Pending | null>(null);
  const cursor = useRef({ sig: "", chat: 0 });
  const coordinator = useRef<SyncCoordinator | null>(null);
  const finishedSince = useRef(Number.MAX_SAFE_INTEGER);
  const joined = useRef(false);
  const stopped = useRef<Phase | null>(null);
  const inviteRef = useRef<HTMLInputElement>(null);

  const keepPending = useCallback(
    (next: Pending | null) => {
      pendingRef.current = next;
      setPending(next);
      stored.set(`midnight:pending:${code}`, next ? JSON.stringify(next) : null);
    },
    [code],
  );

  // Polls and action replies share one monotonic authoritative stream.
  const acceptView = useCallback(
    (next: PlayerView) => {
      const previous = viewRef.current;
      if (!isCurrentView(previous, next)) return;
      const oldGame = previous?.code === next.code ? previous.game : null;
      if (next.joined && next.game) {
        let freshSeat = false;
        try {
          const key = `chess:room:seen:${next.code}`;
          freshSeat = !localStorage.getItem(key);
          localStorage.setItem(key, "1");
        } catch {
          /* If storage is blocked, suppress initial sounds rather than replay on refresh. */
        }
        playSounds(oldGame, next.game, freshSeat);
        if (next.game.version !== oldGame?.version && oldGame) setNotice(null);
      }
      // Follow a rematch this player agreed to, but never redirect a later visit to the old game.
      if (previous && !previous.rematch?.nextCode && next.rematch?.nextCode) router.push(`/room/${next.rematch.nextCode}`);
      if (next.game?.status === "finished") finishedSince.current = Math.min(finishedSince.current, Date.now());
      viewRef.current = next;
      setView(next);
      setPhase(next.joined ? "ready" : next.full ? "full" : "error");
    },
    [playSounds, router],
  );

  useEffect(() => {
    try {
      const saved = stored.get(`midnight:pending:${code}`);
      if (saved) pendingRef.current = JSON.parse(saved) as Pending;
    } catch {
      /* ignore a damaged entry */
    }

    const deliver = async (action: Pending, signal: AbortSignal) => {
      const attempt = { ...action, attempts: action.attempts + 1 };
      pendingRef.current = attempt;
      setPending(attempt);
      const response = await fetch(`/api/rooms/${code}/${action.path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(action.body),
        signal,
      });
      // Server trouble or rate limiting: the outcome is unknown, so keep the same request and try again.
      if (response.status >= 500 || response.status === 429) throw new Error(`action ${response.status}`);
      const data = (await response.json()) as {
        accepted?: boolean;
        view?: PlayerView;
        reason?: { message: string };
        error?: { message: string };
      };
      keepPending(null);
      if (data.view) acceptView(data.view);
      const refused = data.accepted === false || (!response.ok && !data.view);
      const alreadyDone = attempt.attempts > 1 && action.path !== "move";
      if (refused && !alreadyDone) setNotice(data.reason?.message ?? data.error?.message ?? "That was refused.");
      else setNotice(null);
    };

    const loop = new SyncCoordinator({
      isOnline: () => navigator.onLine,
      onLink: setLink,
      interval: () => {
        if (stopped.current) return null;
        const current = viewRef.current;
        const game = current?.game;
        if (document.hidden) return game?.status === "finished" ? 30_000 : 8_000;
        if (!game || game.status === "waiting") return 1_500;
        if (game.status === "finished") return Date.now() - finishedSince.current > 600_000 ? 30_000 : 4_000;
        return game.turn === (current!.side === "white" ? "w" : "b") ? 1_500 : 800;
      },
      run: async (signal) => {
        if (!joined.current) {
          await fetch("/api/session", { method: "POST", signal });
          const response = await fetch(`/api/rooms/${code}/join`, { method: "POST", signal });
          if (response.status === 404) {
            stopped.current = "missing";
            return setPhase("missing");
          }
          const data = (await response.json()) as { view?: PlayerView; error?: { message: string } };
          if (!response.ok || !data.view) {
            if (response.status >= 500 || response.status === 429) throw new Error("join");
            stopped.current = "error";
            setNotice(data.error?.message ?? "The room could not be opened.");
            return setPhase("error");
          }
          joined.current = data.view.joined;
          if (!data.view.joined) stopped.current = "full";
          acceptView(data.view);
          if (joined.current) loop.poke();
          return;
        }
        if (pendingRef.current) await deliver(pendingRef.current, signal);
        const { sig, chat } = cursor.current;
        const response = await fetch(`/api/rooms/${code}?sig=${encodeURIComponent(sig)}&chat=${chat}`, { cache: "no-store", signal });
        if (response.status === 204) return;
        if (response.status === 404) {
          stopped.current = "missing";
          return setPhase("missing");
        }
        if (response.status === 401 || response.status === 403) {
          joined.current = false;
          throw new Error("seat lost");
        }
        if (!response.ok) throw new Error(`sync ${response.status}`);
        const data = (await response.json()) as SyncResponse;
        cursor.current = { sig: data.sig, chat: Math.max(chat, data.chat.at(-1)?.seq ?? 0) };
        if (data.chat.length) {
          setMessages((list) => {
            const bySeq = new Map(list.map((m) => [m.seq, m]));
            for (const m of data.chat) bySeq.set(m.seq, m);
            return [...bySeq.values()].sort((a, b) => a.seq - b.seq);
          });
          const mine = new Set(data.chat.filter((m) => m.side === data.view.side).map((m) => m.clientId));
          if (mine.size) setOutgoing((list) => list.filter((m) => !mine.has(m.clientId)));
        }
        acceptView(data.view);
      },
    });
    coordinator.current = loop;
    loop.poke();

    const wake = () => loop.poke();
    const onVisibility = () => !document.hidden && loop.poke();
    const onOffline = () => setLink("offline");
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("online", wake);
    window.addEventListener("offline", onOffline);
    return () => {
      loop.stop();
      coordinator.current = null;
      joined.current = false;
      stopped.current = null;
      cursor.current = { sig: "", chat: 0 };
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("online", wake);
      window.removeEventListener("offline", onOffline);
    };
  }, [code, acceptView, keepPending]);

  const submit = useCallback(
    (path: Pending["path"], body: Record<string, unknown>) => {
      if (pendingRef.current) return; // one unresolved action at a time
      setNotice(null);
      keepPending({ path, body, attempts: 0 });
      coordinator.current?.poke();
    },
    [keepPending],
  );

  const sendChat = useCallback(
    async (clientId: string, body: string) => {
      setOutgoing((list) => [...list.filter((m) => m.clientId !== clientId), { clientId, body, failed: false }]);
      try {
        const response = await fetch(`/api/rooms/${code}/chat`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ clientId, body }),
          signal: AbortSignal.timeout(8000),
        });
        if (!response.ok) throw new Error("chat");
        coordinator.current?.poke();
      } catch {
        setOutgoing((list) => list.map((m) => (m.clientId === clientId ? { ...m, failed: true } : m)));
      }
    },
    [code],
  );

  async function loadOlder() {
    const first = messages[0]?.seq;
    if (!first) return;
    try {
      const response = await fetch(`/api/rooms/${code}/chat?before=${first}`);
      if (!response.ok) return;
      const data = (await response.json()) as { messages: ChatMessage[] };
      setMessages((list) => [...data.messages.filter((m) => !list.some((x) => x.seq === m.seq)), ...list]);
    } catch {
      /* offline: the button stays */
    }
  }

  const markSeen = useCallback(
    (seq: number) => {
      setSeen((old) => Math.max(old, seq));
      try {
        localStorage.setItem(`chess:room:read:${code}`, String(seq));
      } catch {
        /* unread marks reset on reload */
      }
    },
    [code],
  );

  const inviteUrl = useMemo(() => `${window.location.origin}/room/${code}`, [code]);

  async function copyInvite() {
    try {
      await navigator.clipboard.writeText(inviteUrl);
    } catch {
      inviteRef.current?.select();
      try {
        if (!document.execCommand("copy")) return setNotice("Press and hold the link to copy it.");
      } catch {
        return setNotice("Press and hold the link to copy it.");
      }
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  }

  const game = view?.game ?? null;
  const side = view?.side ?? "white";
  const myColour = side === "white" ? "w" : "b";
  const myTurn = game?.status === "active" && game.turn === myColour;
  const movable = view?.joined && myTurn && link !== "offline" && !pending ? myColour : null;
  const opponent = side === "white" ? "black" : "white";
  const waiting = game?.status === "waiting";
  const finished = game?.status === "finished" && !!game.result;
  const resultLine = finished
    ? game.result === "1/2-1/2"
      ? "Draw"
      : (game.result === "1-0") === (side === "white")
        ? "You win"
        : "You lost"
    : null;
  const turnLine = finished ? null : waiting ? "Waiting for opponent" : myTurn ? "Your turn" : game ? "Opponent's turn" : "Opening the room…";
  const opponentPresent = view ? view.presence[opponent] : false;
  const pendingMove =
    pending?.path === "move" ? { from: String(pending.body.from), to: String(pending.body.to) } : null;
  const unread = messages.filter((m) => m.side !== side && m.seq > seen).length;
  const rematch = view?.rematch;
  const iVoted = rematch ? rematch[side] : false;
  const theyVoted = rematch ? rematch[opponent] : false;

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

  const rematchControls = !finished ? null : rematch?.nextCode ? (
    <Link href={`/room/${rematch.nextCode}`} className="quiet-link text-lg" data-testid="rematch-go">
      Go to the rematch
    </Link>
  ) : iVoted ? (
    <button type="button" className="quiet-link text-lg" onClick={() => submit("rematch", { action: "withdraw" })} data-testid="rematch-waiting">
      Rematch offered. Withdraw
    </button>
  ) : (
    <button type="button" className="quiet-link text-lg" onClick={() => submit("rematch", { action: "offer" })} data-testid="rematch">
      {theyVoted ? "Accept rematch (swap colours)" : "Offer rematch"}
    </button>
  );

  return (
    <GameTable
      gameId={1}
      moves={game?.moves ?? []}
      version={game?.version ?? 0}
      side={side}
      movable={movable}
      end={finished ? { result: game.result!, reason: game.resultReason ?? "finished" } : null}
      pending={pendingMove}
      onMove={(from: string, to: string, promotion?: PromotionPiece) => {
        const current = viewRef.current?.game;
        if (!current || current.status !== "active") return;
        submit("move", { requestId: newRequestId(), from, to, promotion, expectedVersion: current.version });
      }}
      ready={Boolean(view?.joined)}
      presence={opponentPresent && !waiting}
      players={{ white: "Ivory", black: "Red" }}
      heading={
        <>
          <h1 className="font-canon text-[clamp(1.5rem,3vw,2.4rem)] leading-none">Play with a Friend</h1>
          <p className="mt-1 font-pica text-base text-moon/75" data-testid="side-label">
            You play {side === "white" ? "Ivory — White" : "Red — Black"}
          </p>
        </>
      }
      topRight={
        <>
          <div className="flex max-w-full min-w-0 items-center gap-2">
            <input
              ref={inviteRef}
              readOnly
              value={inviteUrl}
              aria-label="Invitation link"
              data-testid="invite-link"
              onFocus={(event) => event.currentTarget.select()}
              className="h-10 w-[min(48vw,22rem)] min-w-0 rounded-sm border border-moon/20 bg-night/60 px-2 font-pica text-base text-moon/85 outline-none select-text focus:border-moon/50"
            />
            <button type="button" onClick={copyInvite} className="quiet-link text-base" data-testid="copy-invite">
              {copied ? "Copied" : "Copy Invite Link"}
            </button>
          </div>
          <div className="flex flex-wrap items-center gap-x-3">
            <button type="button" className="quiet-link text-base" aria-pressed={sound.muted} data-testid="sound-toggle" onClick={() => setSoundPreferences({ ...sound, muted: !sound.muted })}>
              {sound.muted ? "Sound off" : "Sound on"}
            </button>
            <label className="flex items-center gap-1 font-pica text-sm text-moon/80">
              Volume
              <input
                type="range"
                min="0"
                max="100"
                step="5"
                value={Math.round(sound.volume * 100)}
                className="w-16 accent-amber-400"
                aria-label="Sound volume"
                data-testid="sound-volume"
                onChange={(event) => setSoundPreferences({ ...sound, volume: Number(event.target.value) / 100 })}
              />
            </label>
            <Link href="/play" className="quiet-link text-base" data-testid="lobby-link">
              Another room
            </Link>
          </div>
        </>
      }
      status={resultLine ?? turnLine}
      detail={
        finished
          ? `${game.result} · ${game.resultReason ?? "finished"}`
          : game?.lastMove
            ? `Last move ${game.lastMove.san}`
            : "Standard position, thirty-two pieces."
      }
      below={
        <>
          <p className="flex flex-wrap gap-x-3 font-pica text-base text-moon/60" data-testid="presence">
            <span>{opponentPresent ? "Opponent at the table" : waiting ? "Waiting for opponent" : "Opponent reconnecting…"}</span>
            <span aria-hidden>·</span>
            <span data-testid="connection-status">{link === "online" ? "Connected" : link === "reconnecting" ? "Reconnecting…" : "Offline"}</span>
          </p>
          <p aria-live="polite" className="min-h-6 font-pica text-base text-candle" data-testid="notice">
            {pending && (link !== "online" || pending.attempts > 1) ? "Confirming your last action with the server…" : notice}
          </p>
          {checkedKing(game) && (
            <p role="status" className="font-pica text-base text-red-300" data-testid="check">
              ◆ {finished ? "Checkmate." : myTurn ? "You are in check." : "Opponent is in check."}
            </p>
          )}
        </>
      }
      actions={
        game?.status === "active" ? (
          <>
            {game.drawOfferBy === side ? (
              <span className="font-pica text-base text-moon/60 italic" data-testid="draw-offered">
                Draw offered…
              </span>
            ) : game.drawOfferBy ? (
              <>
                <button type="button" onClick={() => submit("draw", { action: "accept" })} disabled={!!pending} className="quiet-link text-lg" data-testid="draw-accept">
                  Accept Draw
                </button>
                <button type="button" onClick={() => submit("draw", { action: "decline" })} disabled={!!pending} className="quiet-link text-lg" data-testid="draw-decline">
                  Decline Draw
                </button>
              </>
            ) : (
              <button type="button" onClick={() => submit("draw", { action: "offer" })} disabled={!!pending} className="quiet-link text-lg" data-testid="draw-offer">
                Offer Draw
              </button>
            )}
            {confirmResign ? (
              <>
                <button
                  type="button"
                  onClick={() => {
                    setConfirmResign(false);
                    submit("resign", {});
                  }}
                  disabled={!!pending}
                  className="quiet-link text-lg text-candle"
                  data-testid="resign-confirm"
                >
                  Yes, resign
                </button>
                <button type="button" onClick={() => setConfirmResign(false)} className="quiet-link text-base">
                  Keep playing
                </button>
              </>
            ) : (
              <button type="button" onClick={() => setConfirmResign(true)} disabled={!!pending} className="quiet-link text-lg" data-testid="resign">
                Resign
              </button>
            )}
          </>
        ) : (
          rematchControls
        )
      }
      resultTitle={resultLine}
      resultActions={
        <>
          {rematchControls}
          <Link href="/" className="underline">
            Library menu
          </Link>
        </>
      }
      unread={unread}
      chat={(visible) => (
        <ChatPanel
          side={side}
          messages={messages}
          outgoing={outgoing}
          visible={visible}
          hasOlder={(messages[0]?.seq ?? 1) > 1}
          onOlder={loadOlder}
          onSend={(body) => void sendChat(newRequestId(), body)}
          onRetry={(clientId) => {
            const message = outgoing.find((m) => m.clientId === clientId);
            if (message) void sendChat(clientId, message.body);
          }}
          onSeen={markSeen}
        />
      )}
    >
      {waiting && view?.joined && (
        <section className="pointer-events-none absolute inset-x-0 top-[38%] z-20 grid justify-items-center px-4">
          <div className="pointer-events-auto max-w-md rounded-sm border border-moon/20 bg-night/80 px-5 py-4 text-center" data-testid="waiting-card">
            <h2 className="font-canon text-3xl leading-tight">A chair waits empty</h2>
            <p className="mt-2 font-pica text-base text-moon/80">Send this invitation to one friend. The game begins when they sit down.</p>
            <input
              readOnly
              value={inviteUrl}
              aria-label="Invitation link"
              data-testid="waiting-invite-link"
              onFocus={(event) => event.currentTarget.select()}
              className="mt-3 h-10 w-full rounded-sm border border-moon/20 bg-night px-2 font-pica text-base text-moon select-text"
            />
          </div>
        </section>
      )}
    </GameTable>
  );
}

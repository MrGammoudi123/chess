"use client";

import { useEffect, useRef, useState } from "react";
import { CHAT_MAX, type ChatMessage, type Side } from "@/lib/protocol";
import { cn } from "@/utils/cn";

export interface OutgoingMessage {
  clientId: string;
  body: string;
  failed: boolean;
}

interface Props {
  side: Side;
  messages: ChatMessage[];
  outgoing: OutgoingMessage[];
  visible: boolean;
  hasOlder: boolean;
  onOlder(): void;
  onSend(body: string): void;
  onRetry(clientId: string): void;
  onSeen(seq: number): void;
}

const QUICK = ["Good luck!", "Nice move.", "Well played!", "Good game!", "One more?"];

/** The correspondence journal. Messages are rendered as plain text only. */
export default function ChatPanel({ side, messages, outgoing, visible, hasOlder, onOlder, onSend, onRetry, onSeen }: Props) {
  const [draft, setDraft] = useState("");
  const list = useRef<HTMLOListElement>(null);
  const newest = messages.at(-1)?.seq ?? 0;

  useEffect(() => {
    if (!visible) return;
    onSeen(newest);
    list.current?.scrollTo({ top: list.current.scrollHeight });
  }, [visible, newest, outgoing.length, onSeen]);

  // Keep the composer above a phone's on-screen keyboard.
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;
    const update = () => {
      const covered = Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop);
      document.documentElement.style.setProperty("--keyboard", `${covered}px`);
    };
    viewport.addEventListener("resize", update);
    viewport.addEventListener("scroll", update);
    return () => {
      viewport.removeEventListener("resize", update);
      viewport.removeEventListener("scroll", update);
      document.documentElement.style.removeProperty("--keyboard");
    };
  }, []);

  function submit(text: string) {
    const body = text.trim();
    if (!body) return;
    onSend(body);
    setDraft("");
  }

  return (
    <>
      <ol ref={list} className="min-h-0 flex-1 space-y-2 overflow-y-auto overscroll-contain px-3 py-2" data-testid="chat-list" aria-live="polite">
        {hasOlder && (
          <li>
            <button type="button" className="ink-move underline" onClick={onOlder}>
              Earlier letters
            </button>
          </li>
        )}
        {messages.length === 0 && outgoing.length === 0 && <li className="italic opacity-70">No letters yet. Say hello across the table.</li>}
        {messages.map((m) => (
          <li key={m.seq} className={cn("letter", m.side === side && "letter-mine")}>
            <span className="letter-meta">
              {m.side === side ? "You" : m.side === "white" ? "Ivory" : "Red"} ·{" "}
              {new Date(m.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
            </span>
            <p dir="auto">{m.body}</p>
          </li>
        ))}
        {outgoing.map((m) => (
          <li key={m.clientId} className="letter letter-mine opacity-75">
            <p dir="auto">{m.body}</p>
            {m.failed ? (
              <button type="button" className="ink-move underline" onClick={() => onRetry(m.clientId)} data-testid="chat-retry">
                Not delivered. Retry
              </button>
            ) : (
              <span className="letter-meta">Sending…</span>
            )}
          </li>
        ))}
      </ol>
      <div className="flex gap-1 overflow-x-auto px-2">
        {QUICK.map((q) => (
          <button key={q} type="button" className="quick" onClick={() => submit(q)}>
            {q}
          </button>
        ))}
      </div>
      <form
        className="flex gap-2 p-2"
        onSubmit={(e) => {
          e.preventDefault();
          submit(draft);
        }}
      >
        <input
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          maxLength={CHAT_MAX}
          dir="auto"
          aria-label="Message"
          placeholder="Write a line…"
          className="min-w-0 flex-1 rounded-sm border border-[#5b4226]/50 bg-[#f3e8cc] px-2 py-2 text-base select-text"
          data-testid="chat-input"
        />
        <button type="submit" className="quick" disabled={!draft.trim()} data-testid="chat-send">
          Send
        </button>
      </form>
    </>
  );
}

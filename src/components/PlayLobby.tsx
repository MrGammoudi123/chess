"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";

const CODE_RE = /^[A-Za-z0-9_-]{16,32}$/;

/** Reads a room code out of a pasted invitation URL or a bare code. */
function codeFrom(input: string): string | null {
  const trimmed = input.trim();
  if (CODE_RE.test(trimmed)) return trimmed;
  const match = trimmed.match(/\/room\/([A-Za-z0-9_-]{16,32})/);
  return match ? match[1]! : null;
}

export default function PlayLobby() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [invite, setInvite] = useState("");

  async function createRoom() {
    setBusy(true);
    setNotice(null);
    try {
      await fetch("/api/session", { method: "POST" });
      const response = await fetch("/api/rooms", { method: "POST" });
      const data: { view?: { code: string }; error?: { message: string } } = await response.json();
      if (!response.ok || !data.view) throw new Error(data.error?.message ?? "The room could not be made.");
      router.push(`/room/${data.view.code}`);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "The room could not be made.");
      setBusy(false);
    }
  }

  function joinRoom(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const code = codeFrom(invite);
    if (!code) {
      setNotice("An invitation link looks like https://…/room/AbCdEfGhIjKlMnOpQrStUv");
      return;
    }
    setNotice(null);
    router.push(`/room/${code}`);
  }

  return (
    <main className="relative min-h-dvh overflow-hidden bg-night px-6 py-16 text-moon sm:px-10">
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0 opacity-70"
        style={{
          background:
            "radial-gradient(70rem 40rem at 78% -8%, rgb(58 86 138 / 0.35) 0%, rgb(4 6 11 / 0) 62%), radial-gradient(48rem 30rem at 10% 110%, rgb(120 70 32 / 0.28) 0%, rgb(4 6 11 / 0) 68%)",
        }}
      />
      <div className="relative mx-auto max-w-2xl">
        <Link href="/" className="quiet-link text-base" data-testid="back-to-puzzle">
          Back to the library
        </Link>

        <h1 className="arrive mt-10 font-canon text-[clamp(2.5rem,7vw,4rem)] leading-[0.95]">Play with a Friend</h1>
        <p className="arrive mt-5 max-w-xl font-pica text-lg leading-snug text-moon/85">
          A private match for two, played at the same table. One of you makes the room and sends the other the invitation.
          The library lamp stays lit on both screens, and the rules are kept by the server.
        </p>

        <section className="mt-10">
          <h2 className="font-pica text-sm tracking-[0.18em] text-moon/55 uppercase">First player</h2>
          <p className="mt-2 font-pica text-base text-moon/75">You take the ivory pieces and White&rsquo;s first move.</p>
          <button
            type="button"
            onClick={createRoom}
            disabled={busy}
            data-testid="create-room"
            className="mt-4 inline-flex h-12 cursor-pointer items-center rounded-sm border border-candle/40 bg-candle/12 px-5 font-pica text-lg text-candle transition-colors hover:border-candle/80 hover:bg-candle/20 disabled:cursor-default disabled:opacity-50"
          >
            {busy ? "Setting the board…" : "Create Room"}
          </button>
        </section>

        <section className="mt-12">
          <h2 className="font-pica text-sm tracking-[0.18em] text-moon/55 uppercase">Second player</h2>
          <p className="mt-2 font-pica text-base text-moon/75">
            Open the invitation link you were sent, or paste it here. You take the red pieces and Black.
          </p>
          <form onSubmit={joinRoom} className="mt-4 flex flex-col gap-3 sm:flex-row">
            <input
              value={invite}
              onChange={(event) => setInvite(event.target.value)}
              placeholder="Paste the invitation link"
              aria-label="Invitation link"
              data-testid="invite-input"
              autoComplete="off"
              spellCheck={false}
              className="h-12 w-full min-w-0 flex-1 rounded-sm border border-moon/20 bg-night/60 px-3 font-pica text-lg text-moon outline-none placeholder:text-moon/35 focus:border-moon/50"
            />
            <button
              type="submit"
              data-testid="join-room"
              className="h-12 cursor-pointer rounded-sm border border-moon/25 px-5 font-pica text-lg transition-colors hover:border-moon/60 hover:text-white"
            >
              Take Black
            </button>
          </form>
        </section>

        <div aria-live="polite" className="mt-6 min-h-7 font-pica text-base text-candle">
          {notice}
        </div>

        <p className="mt-10 max-w-xl font-pica text-base leading-snug text-moon/60">
          Two players at a time. No accounts: each browser keeps a private guest session, so a refresh or a lost
          connection returns you to the same seat. Clearing cookies starts a new session, which cannot claim the old
          seat back.
        </p>
      </div>
    </main>
  );
}

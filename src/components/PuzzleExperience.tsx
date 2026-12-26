"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { LibraryScene, type Nudge, type Phase } from "@/scene/LibraryScene";
import { cn } from "@/utils/cn";

/**
 * The original Qh7 puzzle, unchanged in behaviour.
 *
 * This page never talks to the multiplayer API: the puzzle stays playable with
 * the backend switched off, and no room or session state can reach it.
 */

type Status = "loading" | "open" | "unavailable";

const NUDGES: Record<Nudge, string> = {
  square: "Not that square. She is wanted on the lit one, beside the red king.",
  piece: "That is not mate. This move belongs to the queen, the piece in the ring of light.",
  red: "Red has already moved. It is your turn, with the ivory queen.",
  tap: "Keep hold of her, then drag her to the lit square.",
};

const MEMORY =
  "The last hour of sun. My grandmother had seen it three moves before I did. She said nothing, and waited for me to find the square.";

function wording(status: Status, phase: Phase, nudge: Nudge | null): { title: string; body: string } {
  if (status === "loading") return { title: "Queen to h7", body: "Lighting the candles." };
  switch (phase) {
    case "carrying":
      return { title: "Queen to h7", body: "Carry her up the diagonal, to the lit square beside the red king." };
    case "over":
      return { title: "Queen to h7", body: "There. Let her go." };
    case "mate":
      return { title: "Checkmate", body: "Look up at the frame." };
    case "memory":
      return { title: "Late August", body: MEMORY };
    default:
      return {
        title: "Queen to h7",
        body: nudge ? NUDGES[nudge] : "The game was left one move from the end. Drag the white queen to the moonlit square.",
      };
  }
}

export default function PuzzleExperience() {
  const host = useRef<HTMLDivElement>(null);
  const library = useRef<LibraryScene | null>(null);
  const [status, setStatus] = useState<Status>("loading");
  const [phase, setPhase] = useState<Phase>("ready");
  const [nudge, setNudge] = useState<Nudge | null>(null);

  useEffect(() => {
    let wanted = true;
    LibraryScene.open(
      host.current!,
      {
        onPhase: (next) => {
          setPhase(next);
          if (next !== "ready") setNudge(null);
        },
        onNudge: setNudge,
        onOpen: () => setStatus("open"),
        onLost: () => setStatus("unavailable"),
      },
      () => wanted,
    )
      .then((scene) => {
        library.current = scene;
        if (scene) {
          window.__puzzleProbe = {
            projectSquare: (square, lift) => scene.probeSquare(square, lift) ?? null,
          };
        }
      })
      .catch((error: unknown) => {
        console.error(error);
        if (wanted) setStatus("unavailable");
      });
    return () => {
      wanted = false;
      window.__puzzleProbe = undefined;
      library.current?.dispose();
      library.current = null;
    };
  }, []);

  if (status === "unavailable") {
    return (
      <main className="grid min-h-dvh place-items-center bg-night px-6 py-12 text-moon">
        <figure className="flex max-w-3xl flex-col items-center gap-8 md:flex-row md:items-end">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src="/assets/memory.webp"
            alt="A child places the white queen on a chessboard while her grandmother watches, in a sunlit castle library."
            className="w-64 md:w-80"
          />
          <figcaption className="max-w-sm">
            <h1 className="font-canon text-5xl leading-none">Late August</h1>
            <p className="mt-4 font-pica text-lg leading-snug">{MEMORY}</p>
            <p className="mt-6 font-pica text-base leading-snug text-moon/75">
              The library itself needs WebGL, which this browser has switched off or lost. Reload the page, or open it in
              another browser, to play the move.
            </p>
          </figcaption>
        </figure>
      </main>
    );
  }

  const { title, body } = wording(status, phase, nudge);
  const remembered = phase === "mate" || phase === "memory";

  return (
    <main className="relative h-dvh w-full touch-none overflow-hidden bg-night text-moon select-none">
      <div
        ref={host}
        role="img"
        aria-label="A castle library at night. Moonlight falls through tall leaded windows onto a chess table. An empty gilt picture frame hangs between the bookcases."
        className="absolute inset-0"
      />
      <div aria-hidden className="words-shade pointer-events-none absolute inset-0" />

      <nav className="absolute top-[max(1.25rem,4vh)] right-[max(1.25rem,4vw)] z-10 text-right">
        <Link href="/" className="quiet-link mr-5 text-lg" data-testid="menu-link">
          Library menu
        </Link>
        <Link
          href="/play"
          className="quiet-link text-lg"
          data-testid="play-with-a-friend-link"
        >
          Play with a Friend
        </Link>
      </nav>

      <section className="pointer-events-none absolute inset-x-0 bottom-0 px-[max(1.25rem,4vw)] pb-[max(1.25rem,4.5vh)] sm:right-auto">
        <h1
          key={title}
          className={cn(
            "arrive font-canon text-[clamp(2.75rem,5.6vw,4.75rem)] leading-[0.95] whitespace-nowrap",
            phase === "memory" && "text-candle",
          )}
        >
          {title}
        </h1>
        <div
          aria-live="polite"
          className="mt-3 min-h-[4.2rem] font-pica text-lg leading-[1.3] sm:mt-4 sm:min-h-[6.8rem] sm:w-[22rem] sm:text-[1.3rem]"
        >
          <p key={body} className="arrive text-pretty">
            {body}
          </p>
        </div>
        <div className="mt-1 h-11">
          {status === "open" && (phase === "ready" || remembered) && (
            <button
              type="button"
              onClick={() => (remembered ? library.current?.takeBack() : library.current?.finish())}
              className="arrive pointer-events-auto -ml-2 h-11 cursor-pointer rounded-sm px-2 font-pica text-lg italic underline decoration-moon/40 decoration-1 underline-offset-[5px] transition-colors hover:text-white hover:decoration-white focus-visible:outline-2 focus-visible:outline-moon"
              data-testid="puzzle-toggle"
            >
              {remembered ? "Take the move back" : "Make the move for me"}
            </button>
          )}
        </div>
      </section>

      <p
        className={cn(
          "pointer-events-none absolute right-[max(1.25rem,4vw)] bottom-[calc(max(1.25rem,4.5vh)+0.55rem)] hidden text-right font-pica text-base text-moon/80 transition-opacity duration-700 sm:block",
          status === "open" ? "opacity-100" : "opacity-0",
        )}
      >
        Drag the room to look around.
        <br />
        <span className="pointer-coarse:hidden">Scroll to come closer.</span>
        <span className="hidden pointer-coarse:inline">Pinch to come closer.</span>
      </p>
    </main>
  );
}

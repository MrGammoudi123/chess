"use client";

import dynamic from "next/dynamic";
import type { LocalMode } from "./LocalMatch";

/** Client-only: saved games live in this browser. */
const LocalMatch = dynamic(() => import("./LocalMatch"), {
  ssr: false,
  loading: () => <main className="grid min-h-dvh place-items-center bg-night text-moon">Setting the board…</main>,
});

export default function MatchShell({ mode }: { mode: LocalMode }) {
  return <LocalMatch key={mode} mode={mode} />;
}

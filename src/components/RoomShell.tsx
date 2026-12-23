"use client";

import dynamic from "next/dynamic";

/**
 * The room is client-only: there is nothing to pre-render without a seat, and
 * the invitation link needs the browser's own origin. Keeping the mount on the
 * client also means the WebGL scene never starts during server rendering.
 */
const RoomClient = dynamic(() => import("./RoomClient"), {
  ssr: false,
  loading: () => <main className="grid min-h-dvh place-items-center bg-night text-moon">Opening the room…</main>,
});

export default function RoomShell({ code }: { code: string }) {
  return <RoomClient key={code} code={code} />;
}

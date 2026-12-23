import { CAPTURE_ORDER, PIECE_ICONS, PIECE_LABELS, type materialFeedback } from "@/lib/game-feedback";

export default function MaterialPanel({ material, myColour }: { material: ReturnType<typeof materialFeedback>; myColour: "w" | "b" }) {
  const order = myColour === "w" ? ["b", "w"] as const : ["w", "b"] as const;
  return (
    <section aria-label="Material balance" data-testid="material-panel" className="mt-2 grid gap-1 font-pica text-sm leading-tight text-moon/85">
      {order.map(colour => {
        const diff = colour === "w" ? material.diff : -material.diff;
        const opponent = colour === "w" ? "b" : "w";
        return (
          <div key={colour} data-testid={`material-${colour}`} className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="min-w-[3.25rem]">{colour === "w" ? "White" : "Black"}</span>
            <span aria-label={`${material.totals[colour]} material points`} className="tabular-nums">{material.totals[colour]}</span>
            {diff > 0 && <span className="text-candle tabular-nums" data-testid="material-advantage">+{diff}</span>}
            {CAPTURE_ORDER.map(type => {
              const count = material.captured[colour][type];
              return count ? <span key={type} className="whitespace-nowrap" aria-label={`${count} captured ${PIECE_LABELS[type]}`}><span className="font-serif text-base">{PIECE_ICONS[opponent][type]}</span>{count > 1 && <span>×{count}</span>}</span> : null;
            })}
          </div>
        );
      })}
    </section>
  );
}

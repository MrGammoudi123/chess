"use client";

import { Chess, type Square } from "chess.js";
import { useRef, useState } from "react";
import { cn } from "@/utils/cn";

export const PIECE_NAME: Record<string, string> = { p: "pawn", n: "knight", b: "bishop", r: "rook", q: "queen", k: "king" };
const GLYPH: Record<string, string> = { p: "♟", n: "♞", b: "♝", r: "♜", q: "♛", k: "♚" };

interface Props {
  fen: string;
  side: "white" | "black";
  movable: "w" | "b" | null;
  checkSquare: string | null;
  lastMove: { from: string; to: string } | null;
  legalFor(square: string): string[];
  onMove(from: string, to: string): void;
}

/** A flat board for keyboard and screen-reader play, and for devices without WebGL. */
export default function AccessibleBoard({ fen, side, movable, checkSquare, lastMove, legalFor, onMove }: Props) {
  const [selected, setSelected] = useState<string | null>(null);
  const [cursor, setCursor] = useState(side === "white" ? "e2" : "e7");
  const grid = useRef<HTMLDivElement>(null);
  const chess = new Chess(fen);
  const files = side === "white" ? "abcdefgh" : "hgfedcba";
  const ranks = side === "white" ? [8, 7, 6, 5, 4, 3, 2, 1] : [1, 2, 3, 4, 5, 6, 7, 8];
  const targets = selected && movable ? legalFor(selected) : [];

  function choose(square: string) {
    const piece = chess.get(square as Square);
    if (selected && targets.includes(square)) {
      setSelected(null);
      onMove(selected, square);
    } else if (piece && piece.color === movable) setSelected(square === selected ? null : square);
    else setSelected(null);
  }

  function onKeyDown(event: React.KeyboardEvent) {
    const step: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
    if (event.key === "Escape") return setSelected(null);
    const delta = step[event.key];
    if (!delta) return;
    event.preventDefault();
    const file = Math.max(0, Math.min(7, files.indexOf(cursor[0]!) + delta[0]));
    const rank = Math.max(0, Math.min(7, ranks.indexOf(Number(cursor[1])) + delta[1]));
    const next = `${files[file]}${ranks[rank]}`;
    setCursor(next);
    grid.current?.querySelector<HTMLButtonElement>(`[data-square="${next}"]`)?.focus();
  }

  return (
    <div ref={grid} role="grid" aria-label="Chess board. Use arrow keys to move between squares, Enter to select." onKeyDown={onKeyDown} className="flat-board" data-testid="flat-board">
      {ranks.map((rank, r) => (
        <div role="row" key={rank} className="contents">
          {[...files].map((file, f) => {
            const square = `${file}${rank}`;
            const piece = chess.get(square as Square);
            const label = [
              square,
              piece ? `${piece.color === "w" ? "ivory" : "red"} ${PIECE_NAME[piece.type]}` : "empty",
              square === selected ? "selected" : "",
              targets.includes(square) ? "legal destination" : "",
              square === checkSquare ? "in check" : "",
            ]
              .filter(Boolean)
              .join(", ");
            return (
              <button
                type="button"
                role="gridcell"
                key={square}
                data-square={square}
                aria-label={label}
                aria-selected={square === selected}
                tabIndex={square === cursor ? 0 : -1}
                onFocus={() => setCursor(square)}
                onClick={() => choose(square)}
                className={cn(
                  "flat-square",
                  (r + f) % 2 ? "bg-[#7b5a3c]" : "bg-[#d6c49c]",
                  lastMove && (square === lastMove.from || square === lastMove.to) && "flat-last",
                  square === selected && "flat-selected",
                  targets.includes(square) && "flat-target",
                  square === checkSquare && "flat-check",
                )}
              >
                {piece && (
                  <span aria-hidden className={piece.color === "w" ? "flat-ivory" : "flat-red"}>
                    {GLYPH[piece.type]}
                    {"\uFE0E"}
                  </span>
                )}
                {f === 0 && <i aria-hidden className="flat-rank">{rank}</i>}
                {r === 7 && <i aria-hidden className="flat-file">{file}</i>}
              </button>
            );
          })}
        </div>
      ))}
    </div>
  );
}

/** Difficulty settings and candidate selection. Pure, so it can be simulated in Node. */
export interface Level {
  id: number;
  name: string;
  title: string;
  blurb: string;
  skill: number;
  multipv: number;
  go: string;
  /** Softmax temperature in centipawns: higher means looser choices. */
  temperature: number;
  /** Chance of playing any legal move at all. */
  blunder: number;
}

export const LEVELS: Level[] = [
  { id: 1, name: "Beginner", title: "The Apprentice", blurb: "Loses track of pieces.", skill: 20, multipv: 8, go: "depth 1", temperature: 260, blunder: 0.3 },
  { id: 2, name: "Easy", title: "The Scholar", blurb: "Knows the moves, misses tactics.", skill: 20, multipv: 6, go: "depth 3", temperature: 140, blunder: 0.12 },
  { id: 3, name: "Medium", title: "The Librarian", blurb: "Sensible, with lapses.", skill: 20, multipv: 4, go: "depth 5", temperature: 60, blunder: 0.03 },
  { id: 4, name: "Hard", title: "The Knight", blurb: "Punishes loose play.", skill: 9, multipv: 1, go: "depth 8 movetime 500", temperature: 0, blunder: 0 },
  { id: 5, name: "Expert", title: "The Master", blurb: "Very hard to beat.", skill: 15, multipv: 1, go: "depth 13 movetime 800", temperature: 0, blunder: 0 },
  { id: 6, name: "Maximum", title: "The Grandmaster", blurb: "Full strength within 1.5 s.", skill: 20, multipv: 1, go: "movetime 1500", temperature: 0, blunder: 0 },
];

export interface Candidate {
  move: string;
  /** Centipawns from the mover's side. */
  score: number;
}

export function parseInfo(line: string): { multipv: number; candidate: Candidate } | null {
  const m = /^info .*?score (cp|mate) (-?\d+).*? pv (\S+)/.exec(line);
  if (!m) return null;
  const rank = /\bmultipv (\d+)\b/.exec(line);
  const value = Number(m[2]);
  const score = m[1] === "mate" ? (value > 0 ? 100_000 - value : -100_000 - value) : value;
  return { multipv: Number(rank?.[1] ?? 1), candidate: { move: m[3]!, score } };
}

/** Always returns a member of `legal` (or null when there is none). */
export function chooseMove(
  level: Level,
  best: string,
  candidates: Candidate[],
  legal: readonly string[],
  random: () => number = Math.random,
): string | null {
  if (!legal.length) return null;
  if (random() < level.blunder) return legal[Math.floor(random() * legal.length)]!;
  const usable = candidates.filter((c) => legal.includes(c.move));
  if (level.temperature > 0 && usable.length > 1) {
    const top = Math.max(...usable.map((c) => c.score));
    const weights = usable.map((c) => Math.exp(Math.max(-30, (c.score - top) / level.temperature)));
    let r = random() * weights.reduce((a, b) => a + b, 0);
    for (let i = 0; i < usable.length; i++) {
      r -= weights[i]!;
      if (r <= 0) return usable[i]!.move;
    }
  }
  return legal.includes(best) ? best : (usable[0]?.move ?? legal[0]!);
}

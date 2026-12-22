export {};

declare global {
  interface Window {
    /** QA instrumentation on the multiplayer board (read-only projection). */
    __chessProbe?: { projectSquare(square: string): { x: number; y: number } | null };
    /** QA instrumentation on the puzzle scene (read-only projection). */
    __puzzleProbe?: { projectSquare(square: string, lift?: number): { x: number; y: number } | null };
  }
}

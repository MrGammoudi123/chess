import { expect, type Page } from "@playwright/test";

/** Screen position of a board square, as reported by the scene's QA probe. */
export async function boardPoint(page: Page, square: string): Promise<{ x: number; y: number }> {
  const point = await page.evaluate((sq) => window.__chessProbe?.projectSquare(sq) ?? null, square);
  if (!point) throw new Error(`The board did not report a screen position for ${square}.`);
  return point;
}

/** A real pointer drag on the 3D board, from one square to another. */
export async function dragBoardSquare(page: Page, from: string, to: string): Promise<void> {
  const a = await boardPoint(page, from);
  const b = await boardPoint(page, to);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move((a.x + b.x) / 2, (a.y + b.y) / 2, { steps: 8 });
  await page.mouse.move(b.x, b.y, { steps: 10 });
  await page.waitForTimeout(260);
  await page.mouse.up();
}

export async function waitForBoard(page: Page): Promise<void> {
  await expect(page.locator('[data-testid="board-canvas"] canvas')).toBeVisible({ timeout: 200_000 });
}

export async function waitMyTurn(page: Page): Promise<void> {
  await expect(page.getByTestId("turn-status")).toHaveText("Your turn", { timeout: 40_000 });
  await expect(page.getByTestId("board-canvas")).toHaveAttribute("data-movable", "true", { timeout: 40_000 });
}

export async function fenOf(page: Page): Promise<string> {
  const fen = await page.getByTestId("board-canvas").getAttribute("data-fen");
  if (!fen) throw new Error("The board reported no FEN.");
  return fen;
}

export async function versionOf(page: Page): Promise<number> {
  const version = await page.getByTestId("board-canvas").getAttribute("data-version");
  return Number(version ?? "0");
}

export interface RawMove {
  status: number;
  json: {
    accepted?: boolean;
    reason?: { code: string; message: string };
    view?: { game?: { version: number; moves: string[]; fen: string } | null };
  };
}

/** Posts a move straight from the page, using that page's own guest session. */
export async function rawMove(page: Page, code: string, body: Record<string, unknown>): Promise<RawMove> {
  return page.evaluate(
    async ({ code, body }) => {
      const response = await fetch(`/api/rooms/${code}/move`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      return { status: response.status, json: await response.json() };
    },
    { code, body },
  );
}

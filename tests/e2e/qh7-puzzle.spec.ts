import { expect, test, type Page } from "@playwright/test";

const SHOTS = "docs/screenshots";

async function puzzlePoint(page: Page, square: string, lift = 0.07): Promise<{ x: number; y: number }> {
  const point = await page.evaluate(
    ({ square, lift }) => window.__puzzleProbe?.projectSquare(square, lift) ?? null,
    { square, lift },
  );
  if (!point) throw new Error(`The puzzle reported no screen position for ${square}.`);
  return point;
}

test.describe("Qh7 puzzle (protected feature)", () => {
  test("stays playable without the multiplayer backend", async ({ page }) => {
    test.setTimeout(240_000);
    // Every API request is blocked: the puzzle must not need any of them.
    await page.route("**/api/**", (route) => route.abort());

    await page.goto("/puzzle");
    await expect(page.getByTestId("play-with-a-friend-link")).toBeVisible();

    // The golden button appears only once the library is open.
    await expect(page.getByTestId("puzzle-toggle")).toHaveText("Make the move for me", { timeout: 120_000 });
    await expect(page.locator("h1")).toHaveText("Queen to h7");

    // The scene reports the original fixed position through its probe.
    const queen = await puzzlePoint(page, "d3", 0.06);
    expect(queen.x).toBeGreaterThan(0);
    expect(await puzzlePoint(page, "h7")).toBeTruthy();

    await page.waitForTimeout(2500);
    await page.screenshot({ path: `${SHOTS}/07-puzzle-initial.png` });

    // An invalid piece: clicking a red piece must teach, not move.
    const redPawn = await puzzlePoint(page, "a7", 0.03);
    await page.mouse.click(redPawn.x, redPawn.y);
    await expect(page.getByText("Red has already moved. It is your turn, with the ivory queen.")).toBeVisible({
      timeout: 20_000,
    });

    // An invalid square: the queen returns home and the caption corrects it.
    const from = await puzzlePoint(page, "d3", 0.06);
    const wrong = await puzzlePoint(page, "e5", 0.07);
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move((from.x + wrong.x) / 2, (from.y + wrong.y) / 2, { steps: 8 });
    await page.mouse.move(wrong.x, wrong.y, { steps: 8 });
    await page.waitForTimeout(200);
    await page.mouse.up();
    await expect(
      page.getByText("Not that square. She is wanted on the lit one, beside the red king."),
    ).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId("puzzle-toggle")).toHaveText("Make the move for me");

    // The real move, dragged by hand from d3 to h7.
    const h7 = await puzzlePoint(page, "h7", 0.07);
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move((from.x + h7.x) / 2, (from.y + h7.y) / 2, { steps: 10 });
    await page.mouse.move(h7.x, h7.y, { steps: 10 });
    await page.waitForTimeout(400);
    await page.mouse.up();

    await expect(page.locator("h1")).toHaveText("Checkmate", { timeout: 40_000 });
    // The memory sequence ends on the picture and its caption.
    await expect(page.locator("h1")).toHaveText("Late August", { timeout: 60_000 });
    await expect(page.getByText("The last hour of sun.")).toBeVisible({ timeout: 30_000 });
    await page.waitForTimeout(1200);
    await page.screenshot({ path: `${SHOTS}/08-puzzle-memory.png` });

    // Taking it back restores the original position and caption.
    await expect(page.getByTestId("puzzle-toggle")).toHaveText("Take the move back", { timeout: 20_000 });
    await page.getByTestId("puzzle-toggle").click();
    await expect(page.locator("h1")).toHaveText("Queen to h7", { timeout: 40_000 });
    await expect(page.getByTestId("puzzle-toggle")).toHaveText("Make the move for me", { timeout: 20_000 });

    // And the button plays the move for anyone who cannot drag.
    await page.getByTestId("puzzle-toggle").click();
    await expect(page.locator("h1")).toHaveText("Checkmate", { timeout: 40_000 });
    await expect(page.getByTestId("puzzle-toggle")).toHaveText("Take the move back", { timeout: 40_000 });
    await page.getByTestId("puzzle-toggle").click();
    await expect(page.locator("h1")).toHaveText("Queen to h7", { timeout: 40_000 });
  });
});

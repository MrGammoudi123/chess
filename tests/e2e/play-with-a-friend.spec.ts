import { expect, test } from "@playwright/test";
import { boardPoint, dragBoardSquare, fenOf, rawMove, versionOf, waitForBoard, waitMyTurn } from "./helpers";

const SHOTS = "docs/screenshots";

/**
 * Two genuinely isolated browser contexts (separate cookie jars, separate
 * storage) play a full game through the real UI and the real server.
 */
test("two isolated sessions play a complete match", async ({ browser }) => {
  test.setTimeout(540_000);

  const ctxA = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const ctxB = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const ctxC = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const A = await ctxA.newPage();
  const B = await ctxB.newPage();
  const C = await ctxC.newPage();

  /* ---------------------------- create and invite ---------------------------- */

  await A.goto("/play");
  await A.getByTestId("create-room").click();
  await A.waitForURL(/\/room\/[A-Za-z0-9_-]{16,32}$/);
  const code = new URL(A.url()).pathname.split("/").pop()!;

  await expect(A.getByTestId("waiting-card")).toBeVisible();
  await expect(A.getByTestId("side-label")).toContainText("White");
  await expect(A.getByTestId("invite-link")).toHaveValue(new RegExp(`/room/${code}$`));
  await waitForBoard(A);
  await A.waitForTimeout(3000);
  await A.screenshot({ path: `${SHOTS}/03-invitation-interface.png` });

  /* --------------------------------- B joins --------------------------------- */

  await B.goto(`/room/${code}`);
  await waitForBoard(B);
  await expect(B.getByTestId("side-label")).toContainText("Black");
  await expect(A.getByTestId("waiting-card")).toBeHidden({ timeout: 20_000 });
  await expect(A.getByTestId("board-canvas")).toHaveAttribute("data-pieces", "32");
  await expect(B.getByTestId("board-canvas")).toHaveAttribute("data-pieces", "32");
  await expect(A.getByTestId("board-canvas")).toHaveAttribute("data-my-side", "white");
  await expect(B.getByTestId("board-canvas")).toHaveAttribute("data-my-side", "black");

  // Both default to their own cinematic library view.
  await expect(A.getByTestId("library-view")).toHaveAttribute("aria-pressed", "true");
  await expect(B.getByTestId("library-view")).toHaveAttribute("aria-pressed", "true");
  await A.waitForTimeout(6000);
  await B.waitForTimeout(6000);
  await A.screenshot({ path: `${SHOTS}/01-white-library-view.png` });
  await B.screenshot({ path: `${SHOTS}/02-black-library-view.png` });

  /* ----------------------------- third is refused ---------------------------- */

  await C.goto(`/room/${code}`);
  await expect(C.getByTestId("room-card")).toContainText("The table is full");
  await expect(C.locator('[data-testid="board-canvas"]')).toHaveCount(0);

  /* ---------------------- board view and orientation per side ----------------- */

  await A.getByTestId("board-view").click();
  await B.getByTestId("board-view").click();
  await expect(A.getByTestId("board-view")).toHaveAttribute("aria-pressed", "true");
  await expect(B.getByTestId("board-view")).toHaveAttribute("aria-pressed", "true");
  await A.waitForTimeout(2600);
  await B.waitForTimeout(2600);

  // White sees White's side at the bottom of the screen; Black sees the reverse.
  const aE2 = await boardPoint(A, "e2");
  const aE7 = await boardPoint(A, "e7");
  const bE2 = await boardPoint(B, "e2");
  const bE7 = await boardPoint(B, "e7");
  expect(aE2.y).toBeGreaterThan(aE7.y);
  expect(bE7.y).toBeGreaterThan(bE2.y);

  // The whole board is inside the viewport in Board View for both players.
  for (const [page, label] of [
    [A, "white"],
    [B, "black"],
  ] as const) {
    for (const square of ["a1", "h1", "a8", "h8"]) {
      const point = await boardPoint(page, square);
      expect(point.x, `${label} ${square} x`).toBeGreaterThan(0);
      expect(point.x, `${label} ${square} x`).toBeLessThan(1280);
      expect(point.y, `${label} ${square} y`).toBeGreaterThan(0);
      expect(point.y, `${label} ${square} y`).toBeLessThan(800);
    }
  }
  await A.screenshot({ path: `${SHOTS}/04-white-board-view.png` });
  await B.screenshot({ path: `${SHOTS}/05-black-board-view.png` });

  /* ------------------------ move one, twice (idempotent) ---------------------- */

  await waitMyTurn(A);
  const versionBefore = await versionOf(A);
  const first = await rawMove(A, code, {
    requestId: "e2e-duplicate-01",
    from: "e2",
    to: "e4",
    expectedVersion: versionBefore,
  });
  expect(first.json.accepted, JSON.stringify(first.json)).toBe(true);

  const repeated = await rawMove(A, code, {
    requestId: "e2e-duplicate-01",
    from: "e2",
    to: "e4",
    expectedVersion: versionBefore,
  });
  expect(repeated.json.accepted).toBe(true);
  expect(repeated.json.view?.game?.version).toBe(versionBefore + 1);
  expect(repeated.json.view?.game?.moves).toEqual(["e4"]);

  await expect(A.getByTestId("board-canvas")).toHaveAttribute("data-fen", /4P3/, { timeout: 20_000 });
  await expect(B.getByTestId("board-canvas")).toHaveAttribute("data-fen", /4P3/, { timeout: 20_000 });
  expect(await fenOf(A)).toBe(await fenOf(B));

  /* ------------------- refusals that only the server can make ------------------ */

  // Out of turn: White tries to play Black's pawn.
  const outOfTurn = await rawMove(A, code, {
    requestId: "e2e-out-of-turn-01",
    from: "e7",
    to: "e5",
    expectedVersion: await versionOf(A),
  });
  expect(outOfTurn.status).toBe(409);
  expect(outOfTurn.json.reason?.code).toBe("NOT_YOUR_TURN");

  // Illegal: Black's pawn cannot run three squares.
  const illegal = await rawMove(B, code, {
    requestId: "e2e-illegal-01",
    from: "e7",
    to: "e4",
    expectedVersion: await versionOf(B),
  });
  expect(illegal.status).toBe(422);
  expect(illegal.json.reason?.code).toBe("ILLEGAL_MOVE");

  // Stale: a board that is one version behind is refused, with the truth attached.
  const stale = await rawMove(B, code, {
    requestId: "e2e-stale-01",
    from: "e7",
    to: "e5",
    expectedVersion: 0,
  });
  expect(stale.status).toBe(409);
  expect(stale.json.reason?.code).toBe("STALE_STATE");
  expect(stale.json.view?.game?.moves).toEqual(["e4"]);

  /* ------------------------ refresh restores both seats ----------------------- */

  const fenBeforeReload = await fenOf(A);
  await A.reload();
  await B.reload();
  await waitForBoard(A);
  await waitForBoard(B);
  await expect(A.getByTestId("side-label")).toContainText("White");
  await expect(B.getByTestId("side-label")).toContainText("Black");
  await expect(A.getByTestId("board-canvas")).toHaveAttribute("data-fen", fenBeforeReload, { timeout: 30_000 });
  await expect(B.getByTestId("board-canvas")).toHaveAttribute("data-fen", fenBeforeReload, { timeout: 30_000 });
  await expect(B.getByTestId("turn-status")).toHaveText("Your turn");

  // Back to the overhead view for the remaining pointer moves.
  await A.getByTestId("board-view").click();
  await B.getByTestId("board-view").click();
  await A.waitForTimeout(2600);
  await B.waitForTimeout(2600);

  /* --------------------- connection loss and reconnection --------------------- */

  await ctxB.setOffline(true);
  await expect(B.getByTestId("connection-status")).toHaveText(/Reconnecting|Offline/, { timeout: 30_000 });
  await expect(A.getByTestId("presence")).toContainText(/Opponent reconnecting|Opponent at the table/, {
    timeout: 30_000,
  });
  await expect(A.getByTestId("presence")).toContainText("Opponent reconnecting", { timeout: 30_000 });
  await ctxB.setOffline(false);
  await expect(B.getByTestId("connection-status")).toHaveText("Connected", { timeout: 40_000 });
  await expect(A.getByTestId("presence")).toContainText("Opponent at the table", { timeout: 40_000 });

  /* ------------------- pointer-driven moves to a checkmate -------------------- */

  // Black: 1...e5, dragged with the mouse on the 3D board.
  await waitMyTurn(B);
  await dragBoardSquare(B, "e7", "e5");
  await expect(B.getByTestId("board-canvas")).toHaveAttribute("data-fen", /4p3/, { timeout: 30_000 });

  // White: 2.Bc4
  await waitMyTurn(A);
  await dragBoardSquare(A, "f1", "c4");
  await expect(A.getByTestId("board-canvas")).toHaveAttribute("data-fen", /2B1P3/, { timeout: 30_000 });

  // Black: 2...Nc6
  await waitMyTurn(B);
  await dragBoardSquare(B, "b8", "c6");
  await expect(B.getByTestId("board-canvas")).toHaveAttribute("data-fen", /2n5/, { timeout: 30_000 });

  // White: 3.Qh5
  await waitMyTurn(A);
  await dragBoardSquare(A, "d1", "h5");
  await expect(A.getByTestId("board-canvas")).toHaveAttribute("data-fen", /4p2Q/, { timeout: 30_000 });

  // Black: 3...Nf6
  await waitMyTurn(B);
  await dragBoardSquare(B, "g8", "f6");
  await expect(B.getByTestId("board-canvas")).toHaveAttribute("data-fen", /2n2n2/, { timeout: 30_000 });

  // White: 4.Qxf7#
  await waitMyTurn(A);
  await dragBoardSquare(A, "h5", "f7");

  await expect(A.getByTestId("turn-status")).toHaveText("You win", { timeout: 40_000 });
  await expect(B.getByTestId("turn-status")).toHaveText("You lost", { timeout: 40_000 });
  await expect(A.getByTestId("result-reason")).toContainText("1-0 · checkmate");
  await expect(B.getByTestId("result-reason")).toContainText("1-0 · checkmate");
  await expect(A.getByTestId("board-canvas")).toHaveAttribute("data-pieces", "31");
  await expect(B.getByTestId("board-canvas")).toHaveAttribute("data-fen", /pppp1Qpp/, { timeout: 30_000 });
  expect(await fenOf(A)).toBe(await fenOf(B));
  await A.waitForTimeout(1500);
  await A.screenshot({ path: `${SHOTS}/06-checkmate-result.png` });

  // No moves after the game has ended.
  const afterMate = await rawMove(A, code, {
    requestId: "e2e-after-mate-01",
    from: "a2",
    to: "a4",
    expectedVersion: await versionOf(A),
  });
  expect(afterMate.json.accepted).toBe(false);
  expect(afterMate.json.reason?.code).toBe("GAME_NOT_ACTIVE");

  /* ------------------------ library view comes back --------------------------- */

  await A.getByTestId("library-view").click();
  await expect(A.getByTestId("library-view")).toHaveAttribute("aria-pressed", "true");
  await A.waitForTimeout(2200);
  expect(await fenOf(A)).toBe(await fenOf(B));

  await ctxA.close();
  await ctxB.close();
  await ctxC.close();
});

test("a player can resign, and the room reports the result to both", async ({ browser }) => {
  test.setTimeout(300_000);
  const ctxA = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const ctxB = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const A = await ctxA.newPage();
  const B = await ctxB.newPage();

  await A.goto("/play");
  await A.getByTestId("create-room").click();
  await A.waitForURL(/\/room\/[A-Za-z0-9_-]{16,32}$/);
  const code = new URL(A.url()).pathname.split("/").pop()!;

  await B.goto(`/room/${code}`);
  await waitForBoard(A);
  await waitForBoard(B);
  await waitMyTurn(A);

  await A.getByTestId("resign").click();
  await A.getByTestId("resign-confirm").click();

  await expect(A.getByTestId("turn-status")).toHaveText("You lost", { timeout: 40_000 });
  await expect(B.getByTestId("turn-status")).toHaveText("You win", { timeout: 40_000 });
  await expect(A.getByTestId("result-reason")).toContainText("0-1 · resignation");

  await ctxA.close();
  await ctxB.close();
});

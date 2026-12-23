import { expect, test, type Page, type Route } from "@playwright/test";
import { rawMove, versionOf, waitForBoard } from "./helpers";

async function trackAudio(page: Page) {
  await page.addInitScript(() => {
    const starts: number[] = [];
    Object.defineProperty(window, "__soundStarts", { value: starts });
    const start = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (...args: Parameters<typeof start>) {
      if (this.buffer) starts.push(this.buffer.duration);
      return start.apply(this, args);
    };
  });
}
function soundCount(page: Page) {
  return page.evaluate(() => (window as unknown as { __soundStarts: number[] }).__soundStarts.length);
}
test("two players receive confirmed feedback and refresh without replay", async ({ browser }) => {
  test.setTimeout(300_000);
  const white = await browser.newContext({ viewport: { width: 960, height: 640 }, reducedMotion: "reduce" });
  const black = await browser.newContext({ viewport: { width: 960, height: 640 }, reducedMotion: "reduce" });
  const A = await white.newPage();
  const B = await black.newPage();
  // The original multiplayer E2E exercises the full 3D scenes. For this focused
  // feedback test, keep their asset requests pending so software-rendering load
  // cannot make the audio and polling timing assertions flaky.
  const held: Route[] = [];
  for (const page of [A, B]) await page.route("**/assets/memory.webp", route => { held.push(route); });
  await trackAudio(A);
  await trackAudio(B);
  await A.bringToFront();
  await A.goto("/play");
  await A.getByTestId("create-room").click();
  await expect(A.getByTestId("waiting-card")).toBeVisible();
  const code = new URL(A.url()).pathname.split("/").pop()!;
  // Unlock audio with a real page gesture while waiting.
  await A.getByTestId("waiting-card").getByRole("heading").click();
  await B.bringToFront();
  await B.goto(`/room/${code}`);
  await expect(B.getByTestId("side-label")).toContainText("Black");
  await B.getByTestId("side-label").click();
  await expect.poll(() => soundCount(A)).toBe(1);
  await expect.poll(() => soundCount(B)).toBe(1);
  await expect(A.getByTestId("board-canvas")).toBeVisible();
  await expect(B.getByTestId("board-canvas")).toBeVisible();

  async function move(page: Page, from: string, to: string, count: number) {
    await page.bringToFront();
    const before = await versionOf(page);
    const response = await rawMove(page, code, { requestId: `feedback-${count}-${from}-${to}`, from, to, expectedVersion: before });
    expect(response.json.accepted).toBe(true);
    for (const p of [A, B]) {
      await expect(p.getByTestId("board-canvas")).toHaveAttribute("data-version", String(before + 1));
      await expect.poll(() => soundCount(p)).toBe(count);
    }
  }

  await move(A, "e2", "e4", 2);
  await move(B, "d7", "d5", 3);
  await move(A, "e4", "d5", 4);
  for (const p of [A, B]) {
    await expect(p.getByTestId("material-w")).toContainText("+1");
    await expect(p.getByLabel("1 captured pawn")).toBeVisible();
  }
  await move(B, "d8", "d5", 5);
  await move(A, "b1", "c3", 6);
  await move(B, "d5", "e5", 7);
  for (const p of [A, B]) {
    await expect(p.getByTestId("board-canvas")).toHaveAttribute("data-check-square", "e1");
    await expect(p.getByTestId("check")).toBeVisible();
  }
  await move(A, "f1", "e2", 8);
  for (const p of [A, B]) {
    await expect(p.getByTestId("board-canvas")).toHaveAttribute("data-check-square", "");
    await expect(p.getByTestId("check")).toHaveCount(0);
  }
  await A.waitForTimeout(1800);
  expect(await soundCount(A)).toBe(8);
  expect(await soundCount(B)).toBe(8);

  await A.bringToFront();
  await A.getByTestId("sound-toggle").click();
  await expect(A.getByTestId("sound-toggle")).toHaveText("Sound off");
  await A.reload();
  await expect(A.getByTestId("sound-toggle")).toHaveText("Sound off");
  await expect(A.getByTestId("side-label")).toContainText("White");
  await expect(A.getByTestId("board-canvas")).toBeVisible();
  await A.getByTestId("side-label").click();
  await A.waitForTimeout(1000);
  expect(await soundCount(A)).toBe(0);
  await B.bringToFront();
  await B.getByTestId("resign").click();
  await B.getByTestId("resign-confirm").click();
  await expect(B.getByTestId("turn-status")).toHaveText("You lost");
  await expect(A.getByTestId("turn-status")).toHaveText("You win");
  await expect.poll(() => soundCount(B)).toBe(9);
  expect(await soundCount(A)).toBe(0);
  for (const route of held) await route.abort().catch(() => {});
  await white.close();
  await black.close();
});

test("checked king is marked in the existing library and overhead camera", async ({ browser, playwright }, testInfo) => {
  test.setTimeout(180_000);
  const context = await browser.newContext({ viewport: { width: 960, height: 640 }, reducedMotion: "reduce" });
  const page = await context.newPage();
  const opponent = await playwright.request.newContext({ baseURL: testInfo.project.use.baseURL as string });
  try {
    await page.goto("/play");
    await page.getByTestId("create-room").click();
    await expect(page.getByTestId("waiting-card")).toBeVisible();
    const code = new URL(page.url()).pathname.split("/").pop()!;
    await waitForBoard(page);
    await expect.poll(() => page.evaluate(() => Boolean(window.__chessProbe))).toBe(true);
    await opponent.post("/api/session");
    const join = await opponent.post(`/api/rooms/${code}/join`);
    expect(join.ok()).toBe(true);
    await expect(page.getByTestId("turn-status")).toHaveText("Your turn");
    const first = await rawMove(page, code, { requestId: "feedback-visual-1", from: "e2", to: "e4", expectedVersion: await versionOf(page) });
    expect(first.json.accepted).toBe(true);
    await expect(page.getByTestId("turn-status")).toHaveText("Opponent's turn");
    const reply = await opponent.post(`/api/rooms/${code}/move`, { data: { requestId: "feedback-visual-2", from: "f7", to: "f6", expectedVersion: await versionOf(page) } });
    expect((await reply.json()).accepted).toBe(true);
    await expect(page.getByTestId("turn-status")).toHaveText("Your turn");
    const check = await rawMove(page, code, { requestId: "feedback-visual-3", from: "d1", to: "h5", expectedVersion: await versionOf(page) });
    expect(check.json.accepted).toBe(true);
    await expect(page.getByTestId("board-canvas")).toHaveAttribute("data-check-square", "e8");
    await expect(page.getByTestId("check")).toContainText("Opponent is in check");
    await page.getByTestId("board-view").click();
    await page.waitForTimeout(2200);
    await page.screenshot({ path: testInfo.outputPath("checked-king-board.png") });
    await page.getByTestId("library-view").click();
    await page.waitForTimeout(2200);
    await page.screenshot({ path: testInfo.outputPath("checked-king-library.png") });
  } finally {
    await opponent.dispose();
    await context.close();
  }
});

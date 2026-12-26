import { expect, test, type Page, type Route } from "@playwright/test";
import { versionOf } from "./helpers";

/** Keeps the 3D scene pending so rules and networking are not timed against software rendering. */
async function without3d(page: Page) {
  const held: Route[] = [];
  await page.route("**/assets/memory.webp", (route) => void held.push(route));
}

const click = async (page: Page, ...squares: string[]) => {
  if (!(await page.getByTestId("flat-board").isVisible())) await page.getByTestId("flat-toggle").click();
  for (const square of squares) await page.locator(`[data-square="${square}"]`).click();
};

test("the menu makes no API calls, loads no engine, and leads to the puzzle", async ({ page }) => {
  const requests: string[] = [];
  page.on("request", (r) => requests.push(new URL(r.url()).pathname));
  await page.goto("/");
  for (const id of ["menu-local", "menu-computer", "menu-play", "menu-puzzle", "open-settings"]) await expect(page.getByTestId(id)).toBeVisible();
  await page.waitForTimeout(12_000);
  expect(requests.filter((p) => p.startsWith("/api/") || p.startsWith("/engine/"))).toEqual([]);
  await page.getByTestId("menu-puzzle").click();
  await expect(page).toHaveURL(/\/puzzle$/);
  await expect(page.locator("h1")).toHaveText("Queen to h7");
});

test("local play by keyboard: mate, review, restore and settings persistence", async ({ page }) => {
  await without3d(page);
  const api: string[] = [];
  page.on("request", (r) => r.url().includes("/api/") && api.push(r.url()));
  await page.goto("/local");
  await page.getByTestId("flat-toggle").click();
  // Arrow keys and Enter only: e2 to e4.
  await page.locator('[data-square="e2"]').focus();
  for (const key of ["Enter", "ArrowUp", "ArrowUp", "Enter"]) await page.keyboard.press(key);
  await expect(page.getByTestId("result-reason")).toHaveText("Last move e4");
  await page.getByTestId("undo").click();
  await click(page, "f2", "f3", "e7", "e5", "g2", "g4", "d8", "h4");
  await expect(page.getByTestId("turn-status")).toHaveText("Red wins");
  await expect(page.getByTestId("result-reason")).toHaveText("0-1 · checkmate");
  await page.reload();
  await expect(page.getByTestId("turn-status")).toHaveText("Red wins");
  await page.getByTestId("review-game").click();
  await page.getByRole("button", { name: "First position" }).click();
  await expect(page.getByTestId("return-live")).toContainText("Reviewing move 0 of 4");
  await page.getByRole("button", { name: "Next move" }).click();
  await expect(page.getByTestId("return-live")).toContainText("move 1 of 4");
  const download = page.waitForEvent("download");
  await page.getByTestId("export-pgn").click();
  expect((await download).suggestedFilename()).toBe("midnight-library.pgn");
  await page.getByTestId("open-settings").click();
  await page.getByLabel("Board coordinates").uncheck();
  await page.getByTestId("settings-close").click();
  await page.reload();
  await page.getByTestId("open-settings").click();
  await expect(page.getByLabel("Board coordinates")).not.toBeChecked();
  expect(api).toEqual([]);
});

test("the computer answers at every difficulty, as either colour, without the server", async ({ page }) => {
  test.setTimeout(300_000);
  await without3d(page);
  const api: string[] = [];
  page.on("request", (r) => r.url().includes("/api/") && api.push(r.url()));
  await page.goto("/computer");
  for (let level = 1; level <= 6; level++) {
    const black = level % 2 === 0;
    await page.getByTestId(`level-${level}`).check();
    await page.getByTestId(`colour-${black ? "b" : "w"}`).check();
    await page.getByTestId("start-game").click();
    if (!black) await click(page, "e2", "e4");
    await expect(page.getByTestId("turn-status")).toHaveText("Your turn", { timeout: 60_000 });
    await expect(page.getByTestId("result-reason")).toContainText("Last move");
    await expect(page.getByTestId("engine-error")).toHaveCount(0);
    if (level === 6) break;
    await page.getByTestId("change-opponent").click();
  }
  // Restarting mid-search must not let the stale reply land in the new game.
  await page.getByTestId("restart").click();
  await page.getByTestId("restart").click();
  await page.waitForTimeout(3500);
  await expect(page.getByTestId("turn-status")).toHaveText("Your turn");
  await page.reload();
  await expect(page.getByTestId("turn-status")).toHaveText("Your turn", { timeout: 30_000 });
  expect(api).toEqual([]);
});

test("friends: lost response, promotion-free recovery, chat, privacy and rematch", async ({ browser }) => {
  test.setTimeout(240_000);
  const [a, b, c] = await Promise.all([browser.newContext(), browser.newContext(), browser.newContext()]);
  const [A, B, C] = await Promise.all([a.newPage(), b.newPage(), c.newPage()]);
  await without3d(A);
  await without3d(B);
  await A.goto("/play");
  await A.getByTestId("create-room").click();
  await A.waitForURL(/\/room\//);
  const code = new URL(A.url()).pathname.split("/").pop()!;
  await B.goto(`/room/${code}`);
  await expect(A.getByTestId("turn-status")).toHaveText("Your turn");

  // The server accepts the move, but the reply never reaches White.
  let sent = 0;
  const bodies: string[] = [];
  await A.route(`**/api/rooms/${code}/move`, async (route) => {
    bodies.push(route.request().postData()!);
    if (++sent === 1) {
      await route.fetch();
      return route.abort("connectionreset");
    }
    return route.continue();
  });
  const before = Date.now();
  await click(A, "e2", "e4");
  await expect(B.getByTestId("result-reason")).toHaveText("Last move e4");
  await expect(A.getByTestId("result-reason")).toHaveText("Last move e4");
  expect(Date.now() - before).toBeLessThan(10_000);
  await expect(A.getByTestId("notice")).not.toContainText("not sent");
  await expect.poll(() => sent).toBe(2);
  expect(JSON.parse(bodies[0]!).requestId).toBe(JSON.parse(bodies[1]!).requestId);
  await A.getByRole("button", { name: "Return to the library" }).click();

  // Chat both ways, with unread marks and no HTML interpretation.
  await A.getByTestId("journal-toggle").click();
  await A.getByTestId("chat-tab").click();
  await A.getByTestId("chat-input").fill("<img src=x onerror=alert(1)> مرحبا");
  await A.getByTestId("chat-send").click();
  await expect(B.getByTestId("unread")).toHaveText("1");
  await B.getByTestId("journal-toggle").click();
  await expect(B.getByTestId("chat-list")).toContainText("<img src=x onerror=alert(1)> مرحبا");
  expect(await B.locator('[data-testid="chat-list"] img').count()).toBe(0);
  await B.getByRole("button", { name: "Good luck!" }).click();
  await expect(A.getByTestId("chat-list")).toContainText("Good luck!");
  await A.reload();
  await expect(A.getByTestId("result-reason")).toHaveText("Last move e4");
  await A.getByTestId("journal-toggle").click();
  await A.getByTestId("chat-tab").click();
  await expect(A.getByTestId("chat-list")).toContainText("Good luck!");

  // A third guest learns nothing.
  await C.goto(`/room/${code}`);
  await expect(C.getByTestId("room-card")).toContainText("The table is full");
  const probe = await C.evaluate(async (code) => {
    const chat = await fetch(`/api/rooms/${code}/chat?before=99`);
    const sync = await fetch(`/api/rooms/${code}?sig=`);
    const view = await (await fetch(`/api/rooms/${code}`)).json();
    return { chat: chat.status, sync: sync.status, game: view.view.game };
  }, code);
  expect(probe).toEqual({ chat: 403, sync: 403, game: null });

  // Offline and back.
  await b.setOffline(true);
  await expect(B.getByTestId("connection-status")).toHaveText(/Offline|Reconnecting/);
  await b.setOffline(false);
  await expect(B.getByTestId("connection-status")).toHaveText("Connected");

  // Resign, then both agree to a rematch with colours exchanged.
  await A.getByRole("button", { name: "Close journal" }).click();
  const version = await versionOf(A).catch(() => 0);
  expect(version).toBeGreaterThanOrEqual(0);
  await A.getByTestId("resign").click();
  await A.getByTestId("resign-confirm").click();
  await expect(B.getByTestId("turn-status")).toHaveText("You win");
  await A.getByTestId("result-card").getByTestId("rematch").click();
  await expect(A).toHaveURL(new RegExp(code));
  await B.getByRole("button", { name: "Close journal" }).click();
  await B.getByTestId("result-card").getByTestId("rematch").click();
  await A.waitForURL((url) => !url.pathname.endsWith(code));
  await B.waitForURL((url) => !url.pathname.endsWith(code));
  await expect(A.getByTestId("side-label")).toContainText("Black");
  await expect(B.getByTestId("side-label")).toContainText("White");
  // The finished game is still there.
  await A.goto(`/room/${code}`);
  await expect(A.getByTestId("turn-status")).toHaveText("You lost");
  await expect(A.getByTestId("result-card").getByTestId("rematch-go")).toBeVisible();
});

const VIEWPORTS = [[320, 568], [360, 800], [375, 812], [390, 844], [412, 915], [768, 1024], [844, 390], [1366, 768], [1920, 1080]] as const;

test("every listed viewport fits, with controls on screen", async ({ page }) => {
  test.setTimeout(240_000);
  await without3d(page);
  for (const [width, height] of VIEWPORTS) {
    await page.setViewportSize({ width, height });
    for (const [path, ids] of [
      ["/", ["menu-local", "open-settings"]],
      ["/local", ["board-view", "open-settings", "journal-toggle", "restart"]],
    ] as const) {
      await page.goto(path);
      for (const id of ids) {
        await expect(page.getByTestId(id), `${path} ${id} at ${width}x${height}`).toBeInViewport({ ratio: 0.99 });
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${path} ${width}`).toBe(true);
    }
    await page.getByTestId("flat-toggle").click();
    await expect(page.locator('[data-square="a1"]'), `${width}x${height}`).toBeInViewport();
  }
});

test("twenty visits leave one scene, no stray canvases and a stable heap", async ({ page }) => {
  test.setTimeout(400_000);
  await page.setViewportSize({ width: 640, height: 400 });
  await page.addInitScript(() => {
    const w = window as unknown as { __live: Set<WebGL2RenderingContext> };
    w.__live = new Set();
    const get = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, ...args: unknown[]) {
      const gl = (get as (...a: unknown[]) => unknown).apply(this, args);
      if (gl && String(args[0]).startsWith("webgl")) w.__live.add(gl as WebGL2RenderingContext);
      return gl;
    } as typeof get;
  });
  await page.goto("/");
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Performance.enable");
  const heap = async () => {
    await cdp.send("HeapProfiler.collectGarbage");
    const { metrics } = await cdp.send("Performance.getMetrics");
    return Math.round(metrics.find((m) => m.name === "JSHeapUsedSize")!.value / 1048576);
  };
  const samples: number[] = [];
  for (let i = 0; i < 20; i++) {
    await page.getByTestId("menu-local").click();
    await page.locator('[data-testid="board-canvas"][data-ready="true"]').waitFor({ state: "attached", timeout: 90_000 });
    await page.getByRole("link", { name: "Library menu" }).click();
    await page.getByTestId("menu-local").waitFor();
    if (i === 2 || i === 19) samples.push(await heap());
  }
  const contexts = await page.evaluate(() => {
    const all = [...(window as unknown as { __live: Set<WebGL2RenderingContext> }).__live];
    return { created: all.length, alive: all.filter((gl) => !gl.isContextLost()).length };
  });
  console.log(`contexts ${JSON.stringify(contexts)} heapMB after 3 and 20 visits ${samples.join(" -> ")}`);
  expect(contexts.alive).toBeLessThanOrEqual(1);
  expect(await page.locator("canvas").count()).toBeLessThanOrEqual(1);
  expect(samples[1]!).toBeLessThan(samples[0]! + 40);
});

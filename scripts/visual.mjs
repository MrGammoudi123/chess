// Captures rendered evidence of every feature. Usage: node scripts/visual.mjs <baseUrl> [outDir] [only,names]
import { mkdirSync } from "node:fs";
import { chromium } from "@playwright/test";

const BASE = process.argv[2] ?? "http://127.0.0.1:3000";
const OUT = process.argv[3] ?? "docs/screenshots/after";
const ONLY = process.argv[4]?.split(",");
mkdirSync(OUT, { recursive: true });
const browser = await chromium.launch({ args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] });
const problems = [];

async function shot(name, { path = "/", size = [1280, 800], saved, settings, wait = 3000, act, reduced = false } = {}) {
  if (ONLY && !ONLY.some((o) => name.startsWith(o))) return;
  const context = await browser.newContext({
    viewport: { width: size[0], height: size[1] },
    reducedMotion: reduced ? "reduce" : "no-preference",
    hasTouch: size[0] < 500 || size[1] < 500,
  });
  await context.addInitScript(
    ([saved, settings]) => {
      if (sessionStorage.getItem("seeded")) return;
      sessionStorage.setItem("seeded", "1");
      if (saved) localStorage.setItem(`midnight:${saved.mode}`, JSON.stringify({ state: { moves: saved.moves.split(" ").filter(Boolean), resigned: saved.resigned ?? null }, level: 3, human: saved.human ?? "w" }));
      if (settings) localStorage.setItem("midnight:settings", JSON.stringify(settings));
    },
    [saved, settings],
  );
  const page = await context.newPage();
  page.on("pageerror", (e) => problems.push(`${name}: ${e.message}`));
  page.on("console", (m) => m.type() === "error" && problems.push(`${name}: ${m.text()}`));
  try {
    await page.goto(BASE + path);
    const canvas = page.locator('[data-ready="true"]');
    if (!["/computer-setup"].includes(path)) await canvas.first().waitFor({ state: "attached", timeout: 90000 }).catch(() => {});
    await page.waitForTimeout(wait);
    await act?.(page);
    await page.screenshot({ path: `${OUT}/${name}.png` });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
    if (overflow) problems.push(`${name}: horizontal overflow`);
    console.log("shot", name);
  } catch (e) {
    problems.push(`${name}: ${e.message.split("\n")[0]}`);
  }
  await context.close();
}

const flat = async (page, ...squares) => {
  await page.getByTestId("flat-toggle").click();
  for (const s of squares) await page.locator(`[data-square="${s}"]`).click();
};
const leave = (page) => page.getByRole("button", { name: "Return to the library" }).click();
const move = (...squares) => async (page) => {
  await flat(page, ...squares);
  await leave(page);
  await page.waitForTimeout(3500);
};
const BOARD = { camera: "board", cinematics: true };

await shot("menu-desktop", { wait: 12000 });
await shot("menu-mobile", { size: [390, 844], wait: 12000 });
await shot("menu-small", { size: [320, 568], wait: 1500 });
await shot("lobby", { path: "/play", wait: 9000 });
await shot("local-start", { path: "/local" });
await shot("capture-trays", { path: "/local", saved: { mode: "local", moves: "e4 d5 exd5 Qxd5 Nc3 Qxg2 Bxg2 c6 Bxc6+ Nxc6" } });
await shot("capture-top", { path: "/local", settings: BOARD, saved: { mode: "local", moves: "e4 d5 exd5 Qxd5 Nc3 Qxg2 Bxg2 c6 Bxc6+ Nxc6" } });
await shot("player-view", { path: "/local", settings: { camera: "player" }, saved: { mode: "local", moves: "e4 e5 Nf3 Nc6 Bc4 Nf6" } });
await shot("check", { path: "/local", settings: BOARD, saved: { mode: "local", moves: "e4 e5 Qh5 Nc6 Qxf7+" } });
await shot("castling", { path: "/local", settings: BOARD, saved: { mode: "local", moves: "e4 e5 Nf3 Nc6 Bc4 Bc5" }, act: move("e1", "g1") });
await shot("en-passant", { path: "/local", settings: BOARD, saved: { mode: "local", moves: "e4 a6 e5 d5" }, act: move("e5", "d6") });
const PRE_PROMO = "h4 g5 hxg5 Nf6 gxf6 e6 fxe7 Ke7";
await shot("promotion-dialog", { path: "/local", settings: BOARD, saved: { mode: "local", moves: "h4 g5 hxg5 Nh6 gxh6 Bg7 hxg7 e6" }, act: (p) => flat(p, "g7", "h8").then(() => p.waitForTimeout(800)) });
await shot("checkmate-cinematic", { path: "/local", saved: { mode: "local", moves: "f3 e5 g4" }, act: async (p) => {
  await flat(p, "d8", "h4");
  await leave(p);
  await p.waitForTimeout(2600);
} });
await shot("checkmate-result", { path: "/local", saved: { mode: "local", moves: "f3 e5 g4" }, act: async (p) => {
  await flat(p, "d8", "h4");
  await leave(p);
  await p.getByTestId("result-card").waitFor({ timeout: 30000 });
  await p.waitForTimeout(3000);
} });
await shot("checkmate-loaded-top", { path: "/local", settings: BOARD, saved: { mode: "local", moves: "e4 e5 Bc4 Nc6 Qh5 Nf6 Qxf7#" }, act: async (p) => { await p.getByTestId("review-game").click(); await p.waitForTimeout(2000); } });
await shot("draw", { path: "/local", saved: { mode: "local", moves: "Nf3 Nf6 Ng1 Ng8 Nf3 Nf6 Ng1 Ng8" } });
await shot("resignation", { path: "/local", saved: { mode: "local", moves: "e4 e5", resigned: "w" } });
await shot("computer-setup", { path: "/computer", wait: 1500 });
await shot("computer-game", { path: "/computer", saved: { mode: "computer", moves: "", human: "b" }, act: (p) => p.getByTestId("turn-status").filter({ hasText: "Your turn" }).waitFor({ timeout: 60000 }).then(() => p.waitForTimeout(2500)) });
await shot("settings", { path: "/local", wait: 1500, act: (p) => p.getByTestId("open-settings").click() });
await shot("keyboard-board", { path: "/local", wait: 1500, act: (p) => flat(p, "e2") });
await shot("journal-mobile", { path: "/local", size: [360, 800], saved: { mode: "local", moves: "e4 e5 Nf3 Nc6" }, act: (p) => p.getByTestId("journal-toggle").click() });
await shot("mobile-portrait", { path: "/local", size: [375, 812], saved: { mode: "local", moves: "e4 d5 exd5 Qxd5" } });
await shot("mobile-landscape", { path: "/local", size: [844, 390], saved: { mode: "local", moves: "e4 d5 exd5 Qxd5" } });
await shot("low-quality", { path: "/local", settings: { quality: "low" } });
await shot("high-quality", { path: "/local", settings: { quality: "high" }, wait: 6000 });
await shot("reduced-motion-menu", { reduced: true, wait: 4000 });
await shot("tablet", { path: "/local", size: [768, 1024] });
await browser.close();
console.log(problems.length ? `PROBLEMS\n${[...new Set(problems)].join("\n")}` : "no page errors, console errors or horizontal overflow");

// Frame time of one room (White waiting) over a long window: node scripts/measure-frames.mjs <baseUrl>
import { chromium } from "@playwright/test";
const BASE = process.argv[2];
const browser = await chromium.launch({ args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] });
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
await page.goto(`${BASE}/play`);
await page.evaluate(async () => {
  await fetch("/api/session", { method: "POST" });
  const data = await (await fetch("/api/rooms", { method: "POST" })).json();
  location.href = `/room/${data.view.code}`;
});
await page.locator('[data-testid="board-canvas"] canvas').waitFor({ timeout: 180000 });
await page.waitForTimeout(15000);
const result = await page.evaluate(
  () =>
    new Promise((resolve) => {
      const times = [];
      let last = 0;
      const start = performance.now();
      const tick = (now) => {
        if (last) times.push(now - last);
        last = now;
        if (now - start < 40000) return requestAnimationFrame(tick);
        times.sort((a, b) => a - b);
        const canvas = document.querySelector("canvas");
        resolve({ frames: times.length, p50: Math.round(times[times.length >> 1]), p95: Math.round(times[Math.floor(times.length * 0.95)]), buffer: `${canvas.width}x${canvas.height}` });
      };
      requestAnimationFrame(tick);
    }),
);
console.log(BASE, JSON.stringify(result));
await browser.close();

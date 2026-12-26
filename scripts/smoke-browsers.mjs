// Rules, menu and keyboard-board smoke test in other engines: node scripts/smoke-browsers.mjs <baseUrl>
import { chromium, firefox, webkit } from "@playwright/test";
const BASE = process.argv[2] ?? "http://127.0.0.1:3000";
for (const [name, type] of [["firefox", firefox], ["webkit", webkit]]) {
  try {
    const browser = await type.launch();
    const page = await browser.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.route("**/assets/memory.webp", () => {});
    await page.goto(BASE, { waitUntil: "domcontentloaded" });
    await page.getByTestId("menu-local").click();
    await page.getByTestId("flat-toggle").click({ timeout: 30000 });
    for (const s of ["f2", "f3", "e7", "e5", "g2", "g4", "d8", "h4"]) await page.locator(`[data-square="${s}"]`).click();
    const status = await page.getByTestId("turn-status").textContent();
    console.log(name, status === "Red wins" && !errors.length ? "PASS" : `FAIL ${status} ${errors.join(";")}`);
    await browser.close();
  } catch (e) {
    console.log(name, "BLOCKED:", e.message.split("\n").filter(Boolean).slice(0, 3).join(" | "));
  }
}

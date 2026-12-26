// Reproducible measurements against an isolated server.
// Usage: node scripts/measure.mjs <baseUrl> <label> [shotsDir]
import { execSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { chromium } from "@playwright/test";

const BASE = process.argv[2] ?? "http://127.0.0.1:3000";
const LABEL = process.argv[3] ?? "run";
const SHOTS = process.argv[4] ?? `docs/screenshots/${LABEL}`;
const DB = process.env.DATABASE_URL ?? "postgresql://postgres:postgres@127.0.0.1:5432/app_db";
mkdirSync(SHOTS, { recursive: true });

const sql = (q) => execSync(`psql "${DB}" -At -c "${q}"`).toString().trim();
const dbStats = () => {
  const [w, r, x] = sql(
    "select pg_stat_force_next_flush(); select coalesce(sum(n_tup_ins+n_tup_upd+n_tup_del),0)||','||coalesce(sum(coalesce(seq_scan,0)+coalesce(idx_scan,0)),0)||','||(select xact_commit from pg_stat_database where datname=current_database()) from pg_stat_user_tables",
  )
    .split("\n")
    .pop()
    .split(",")
    .map(Number);
  return { writes: w, scans: r, commits: x };
};

const INIT = () => {
  window.__gl = { calls: 0, tris: 0, contexts: 0 };
  const getContext = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function (type, ...rest) {
    const gl = getContext.call(this, type, ...rest);
    if (gl && String(type).startsWith("webgl") && !gl.__wrapped) {
      gl.__wrapped = true;
      window.__gl.contexts++;
      for (const name of ["drawArrays", "drawElements", "drawArraysInstanced", "drawElementsInstanced"]) {
        const original = gl[name].bind(gl);
        gl[name] = (mode, a, b, c, d) => {
          window.__gl.calls++;
          const count = name.startsWith("drawArrays") ? b : a;
          const instances = name === "drawArraysInstanced" ? c : name === "drawElementsInstanced" ? d : 1;
          if (mode === 4) window.__gl.tris += (count / 3) * instances;
          return original(mode, a, b, c, d);
        };
      }
    }
    return gl;
  };
};

const frameStats = (page, ms = 5000) =>
  page.evaluate(
    (ms) =>
      new Promise((resolve) => {
        const times = [];
        const start = { ...window.__gl };
        let last = performance.now();
        const end = last + ms;
        const tick = (now) => {
          times.push(now - last);
          last = now;
          if (now < end) requestAnimationFrame(tick);
          else {
            times.sort((a, b) => a - b);
            const q = (p) => Math.round(times[Math.floor(p * (times.length - 1))] * 10) / 10;
            const n = times.length;
            resolve({
              fps: Math.round((n / ms) * 10000) / 10,
              p50: q(0.5),
              p95: q(0.95),
              drawCalls: Math.round((window.__gl.calls - start.calls) / n),
              triangles: Math.round((window.__gl.tris - start.tris) / n),
              heapMB: performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1048576) : null,
            });
          }
        };
        requestAnimationFrame(tick);
      }),
    ms,
  );

const browser = await chromium.launch({
  args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"],
});
const result = { label: LABEL, environment: "headless Chromium, SwiftShader software WebGL, 1280x800, localhost" };

async function load(path, ready) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  await page.addInitScript(INIT);
  const bytes = { js: 0, total: 0 };
  const cdp = await context.newCDPSession(page);
  await cdp.send("Network.enable");
  const types = new Map();
  cdp.on("Network.responseReceived", (e) => types.set(e.requestId, e.type));
  cdp.on("Network.loadingFinished", (e) => {
    bytes.total += e.encodedDataLength;
    if (types.get(e.requestId) === "Script") bytes.js += e.encodedDataLength;
  });
  const t0 = Date.now();
  await page.goto(BASE + path);
  const domMs = Date.now() - t0;
  await ready(page);
  const readyMs = Date.now() - t0;
  await page.waitForTimeout(3500);
  return { context, page, data: { domMs, usable3dMs: readyMs, jsKB: Math.round(bytes.js / 1024), totalKB: Math.round(bytes.total / 1024) } };
}

// Puzzle route (the root page before the upgrade, /puzzle after it).
const puzzlePath = (await fetch(`${BASE}/puzzle`)).ok ? "/puzzle" : "/";
const puzzle = await load(puzzlePath, (p) => p.getByTestId("puzzle-toggle").waitFor({ timeout: 180000 }));
result.puzzle = { ...puzzle.data, frames: await frameStats(puzzle.page) };
await puzzle.page.screenshot({ path: `${SHOTS}/puzzle.png` });
await puzzle.context.close();

const lobby = await load("/play", (p) => p.getByTestId("create-room").waitFor());
result.lobby = lobby.data;
await lobby.page.screenshot({ path: `${SHOTS}/lobby.png` });

// Two-player room.
const a = lobby.page;
await a.getByTestId("create-room").click();
await a.waitForURL(/\/room\//);
const code = new URL(a.url()).pathname.split("/").pop();
const ctxB = await browser.newContext({ viewport: { width: 1280, height: 800 } });
const b = await ctxB.newPage();
await b.addInitScript(INIT);
await b.goto(`${BASE}/room/${code}`);
await a.locator('[data-testid="board-canvas"] canvas').waitFor({ timeout: 180000 });
await b.locator('[data-testid="board-canvas"] canvas').waitFor({ timeout: 180000 });
await b.waitForTimeout(6000);
result.room = { frames: await frameStats(b) };
await a.screenshot({ path: `${SHOTS}/room-white.png` });
await b.screenshot({ path: `${SHOTS}/room-black.png` });

// Idle traffic: 40 s with both seats open and nobody moving.
const traffic = { requests: 0, bytes: 0 };
const count = async (res) => {
  if (!res.url().includes("/api/")) return;
  traffic.requests++;
  traffic.bytes += (await res.body().catch(() => Buffer.alloc(0))).length;
};
a.on("response", count);
b.on("response", count);
const before = dbStats();
await a.waitForTimeout(40000);
const after = dbStats();
a.off("response", count);
b.off("response", count);
result.idle40s = {
  apiRequests: traffic.requests,
  apiBytes: traffic.bytes,
  avgResponseBytes: traffic.requests ? Math.round(traffic.bytes / traffic.requests) : 0,
  dbRowWrites: after.writes - before.writes,
  dbIndexAndSeqScans: after.scans - before.scans,
  dbTransactions: after.commits - before.commits,
};

// Remote move latency: A submits, B's board shows the new position.
const moves = [["e2", "e4"], ["e7", "e5"], ["g1", "f3"], ["b8", "c6"], ["f1", "c4"], ["g8", "f6"], ["b1", "c3"], ["f8", "c5"], ["d2", "d3"], ["d7", "d6"]];
const latencies = [];
for (let i = 0; i < moves.length; i++) {
  const [from, to] = moves[i];
  const mover = i % 2 === 0 ? a : b;
  const watcher = i % 2 === 0 ? b : a;
  await watcher.waitForTimeout(700 + ((i * 370) % 900));
  const version = Number(await mover.getByTestId("board-canvas").getAttribute("data-version"));
  await mover.waitForFunction((v) => Number(document.querySelector('[data-testid="board-canvas"]').dataset.version) >= v, version);
  const t0 = Date.now();
  await mover.evaluate(
    async ({ code, from, to, version }) => {
      await fetch(`/api/rooms/${code}/move`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ requestId: crypto.randomUUID().replace(/-/g, ""), from, to, expectedVersion: version }),
      });
    },
    { code, from, to, version },
  );
  await watcher.waitForFunction(
    (v) => Number(document.querySelector('[data-testid="board-canvas"]').dataset.version) > v,
    version,
    { timeout: 30000, polling: 50 },
  );
  latencies.push(Date.now() - t0);
  await mover.waitForFunction(
    (v) => Number(document.querySelector('[data-testid="board-canvas"]').dataset.version) > v,
    version,
    { timeout: 30000 },
  );
}
latencies.sort((x, y) => x - y);
result.remoteMoveMs = { samples: latencies.length, p50: latencies[Math.floor(latencies.length / 2)], p95: latencies.at(-1), all: latencies };
await b.waitForTimeout(3000);
await b.screenshot({ path: `${SHOTS}/room-midgame.png` });

await browser.close();
writeFileSync(`${SHOTS}/metrics.json`, JSON.stringify(result, null, 2));
console.log(JSON.stringify(result, null, 2));

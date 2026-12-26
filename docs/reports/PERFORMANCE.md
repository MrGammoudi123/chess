# Performance: before (commit 11584059) and after

Environment: headless Chromium, **SwiftShader software WebGL (no GPU)**, 4-core sandbox, localhost,
local PostgreSQL. Frame rates here are about 1 fps for both versions and say nothing about real devices.
They are only good for comparing old with new. Raw data: `metrics-before.json`, `metrics-after.json`.

| Measure | Before | After |
| --- | --- | --- |
| Room frame time p50 / p95, one page, 40 s, 896x560 buffer | 767 / 1483 ms | 717 / 1533 ms |
| Room draw calls / triangles per frame | 90 / 396,501 | 95 / 396,783 |
| Puzzle draw calls / triangles | 100 / 474,804 | 100 / 474,804 |
| Puzzle usable (button visible), two runs after | 10.5 s | 8.3 s, 6.2 s (scene code unchanged: this is noise) |
| Puzzle transfer (JS / total) | 346 / 873 KB | 366 / 898 KB |
| Lobby transfer (total) | 505 KB | 908 KB (now draws the library behind it) |
| Lobby controls usable | 138 ms | 111-142 ms |
| JS heap in a room | 26 MB | 28 MB |
| API requests, two idle players, 40 s | 92 (about 8,300/h) | 75 (about 6,750/h) |
| Database row writes in that window | 186 (about 16,700/h) | 8 (about 720/h): **-95.7%** |
| Response body bytes in that window | 35,788 | 0 (all `204`) |
| SQL statements per unchanged poll (from code) | 8 incl. BEGIN/COMMIT, 2 writes | 2 reads, 0 writes |
| Remote move visible, p50 / max of 10 | 491 / 777 ms | 367 / 720 ms, repeat run 427 / 896 ms |

**pg_stat scan counter rose (558 to about 1,600).** This is not extra querying: with ~150 rows the
planner scans these tiny tables sequentially, the "after" database also held test rows, and each
join scan is counted. Statement count, not this counter, is the comparison above.

## Menu, throttled profile
9 Mbit/s, 170 ms RTT, 4x CPU slowdown, 390x844: first contentful paint 0.47 s, menu clickable 0.96 s,
3D library ready **5.8 s (misses the 5 s target under software rendering)**, 920 KB, no engine download.

## Computer opponent (Node, same WASM as the browser; see engine-simulation.json)
Median reply 10-36 ms for levels 1-4, 1.52 s for level 6 (its time budget). The interface adds a
0.5 s minimum so replies do not feel abrupt. Phone CPUs were not measured.

## Memory and lifecycle
20 menu -> local -> menu visits: 20 WebGL contexts created, 0 left alive, heap 9 MB -> 10 MB.

## Not measured
Physical GPU frame rate, phones, battery/thermal behaviour, texture memory, Vercel cold starts,
remote move latency over a real network.

## Trade-off to know about
Presence timeout grew from 5 s to 25 s to cut writes. Polling frequency is still high while a game is
live (0.8 s waiting for the opponent, 1.5 s on your own turn), so serverless invocation counts fall
only modestly. It is 8 s when hidden, and 30 s once a game has been finished for ten minutes.

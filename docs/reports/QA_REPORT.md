# QA report

## Results
| Group | Command | Result |
| --- | --- | --- |
| Baseline unit + database (original code) | `npx vitest run` | 59/59 passed (after creating the schema) |
| Baseline browser (original code) | `npx playwright test` | 5/5 passed |
| Unit, database, engine | `npx vitest run` | 100 passed, 1 skipped (the match run below) |
| Engine level matches | `ENGINE_SIM=1 npx vitest run tests/engine` | passed, 0 illegal moves |
| Browser: original 5 + new 6 | `npx playwright test` | 11/11 passed (15.2 min) |
| Screenshots, console errors, overflow | `node scripts/visual.mjs` | clean, except one capture taken while the server was still starting (retaken) |
| Type generation, TypeScript, production build, lint | | passed |
| Clean extraction of the ZIP: install, typecheck, unit tests, build | `unzip`, `npm ci`, `npm test`, `npm run build` | passed: 100 tests, 1 skipped; SQL migration applied twice on the original schema with no drift afterwards |
| Firefox, WebKit | `node scripts/smoke-browsers.mjs` | **blocked**: system libraries missing, no root |
| Physical phones, real GPU, real screen readers | | **not executed** |
| Animation video | | **not executed**: ~1 fps software rendering makes it meaningless |

One original test file changed: the puzzle test now opens `/puzzle` instead of `/`.

A test that runs immediately after the preview server is restarted can fail on static files that
return 500; three such runs passed when repeated.

## Engine strength (not an Elo calibration)
Stronger level's score: random vs 1: 6/6, 1 vs 2: 6/6, 2 vs 3: 6/6, 3 vs 4: 6/6, 4 vs 6: 4/4.
Small samples, unfinished games adjudicated on material. Level 5 was not in a match. The steps between
levels are large, so a beginner may find level 3 difficult; this needs tuning with human players.

## Defect register
| # | Finding | Severity | Root cause | Fix | Verified by |
| --- | --- | --- | --- | --- | --- |
| 1 | Accepted move reported as "not sent" | High | no reconciliation | pending action, same request id | browser test drops the reply |
| 2 | Reusing another player's request id answered "accepted" | Medium | id not bound to actor/move | `REQUEST_ID_REUSED` | database test |
| 3 | 2 writes per poll | High | auth and view both updated | read-only auth, 10 s heartbeat | database test, measurement |
| 4 | 5 s presence flapped on slow links | Medium | TTL too short | 25 s | original browser test |
| 5 | (new code) difficulty levels saw one candidate | High | parser skipped `multipv` | separate match | unit test |
| 6 | (new code) keyboard board covered turn controls | High | stacking order | placed under the HUD | browser tests |
| 7 | (new code) fallen king tipped off the board | Low | off-board counted as free | prefer on-board squares | code review |
| 8 | (new code) result card hid the board | Low | centred | moved to the foot | screenshot |
| 9 | (new code) three extra lights per pixel | Medium | one light per effect | one shared light | measurement |
| 10 | (new code) check wording changed | Low | rewrite | original sentences restored | original browser test |

## Known limitations
- Session and per-route rate limits are per server instance; only room creation and chat are enforced
  in the database. A determined abuser can create guest rows.
- Cleanup of old rooms is manual (`scripts/cleanup.mjs`); guest rows are not removed.
- A lost WebGL context switches to the flat board; the 3D scene returns after a reload.
- Chat is private to the two seats but is **not end-to-end encrypted**.
- On short landscape phones the 3D board is small in Library View; use Board or Player View.
- No separate "Cinematic" or "Free Orbit" buttons: drag to orbit; the cinematic runs at mate only.
- Not added from the wish list: rain, moving curtains, new glass or wood materials, a 3D manuscript
  object, a promotion sound, further batching of the static room.
- The demonstration and capture trays were checked visually from still frames only.
- Touch dragging and the on-screen keyboard were not tested on hardware.

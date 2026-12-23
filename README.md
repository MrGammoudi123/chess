# Chess — Queen to h7, and Play with a Friend

A moonlit castle library rendered in Three.js, in two modes:

- **`/` — the Qh7 puzzle.** A fixed position, one move from mate. Drag the ivory
  queen from d3 to the lit square at h7; the red king falls, the empty picture
  frame remembers. *Make the move for me* and *Take the move back* work exactly
  as before. This page never calls the multiplayer API.
- **`/play` → `/room/<code>` — Play with a Friend.** A private, complete standard
  chess match for two people in the same library, one on ivory (White), one on
  red (Black). The server is the sole authority on legality, turn order, results
  and history.

This repository was delivered in a sandbox that already contained a Next.js +
PostgreSQL + Drizzle starter, while the mission described the Vite/Three.js
chess repository `MrGammoudi123/chess` at `c813f2dc81bc2614d7a58cd80a19b7723d100c08`.
The original scene sources (`src/scene/*`, both `memory*.webp` assets) were
checked out from that commit and carried into this app, so the library, the
furniture, the materials, the atmosphere, the post-processing and the puzzle
behaviour are the original ones. See [Architecture decisions](#architecture-decisions-and-deviations).

## Delivery audit (2026-12-22)

This branch contains the supplied implementation plus the two original WebP assets restored from commit `c813f2dc81bc2614d7a58cd80a19b7723d100c08` in `public/assets/`, and a freshly generated dependency lockfile. The original Vite implementation remains on main. The Drizzle configuration now reads `DATABASE_URL` instead of a hard-coded local database URL.

Independent local verification: 32/32 rules tests, 18/18 PostgreSQL integration tests, TypeScript check, Next.js build, HTTP 200 for both assets, Qh7 button move and undo with API requests blocked, and creation/join/3D initialization in two independent Chromium contexts. A full pointer-driven match and real two-computer cross-network test were not independently rerun. The prior implementation's screenshot files were not included in the supplied ZIP; the historical screenshot list and test claims below are not independent evidence. No deployment was performed.

Known follow-up: guard against outdated overlapping polling responses and reconcile ambiguous move submissions after connection interruption.

For deployment, set DATABASE_URL to the target PostgreSQL database, run `npm ci`, `npm run db:push` against the intended empty/managed database, `npm run build`, then `npm run start` (or the host's Next.js runtime). Do not commit the real environment file.

## Quick start

```bash
npm ci                           # pinned dependencies from package-lock.json
cp .env.example .env             # then edit DATABASE_URL if your Postgres differs
npm run db:push                  # create guests / rooms / seats / games / move_requests
npm run dev                      # http://localhost:3000
```

Production-style run:

```bash
npm run build
npm run start                    # or: npm run start -- -p 3100
```

`GET /api/health` returns `{"ok":true}` once the database answers.

### Environment

| Variable | Purpose |
| --- | --- |
| `DATABASE_URL` | PostgreSQL connection string (required) |
| `E2E_PORT` / `E2E_BASE_URL` | Optional, Playwright only (defaults to port 3100) |

No secret is required by the application itself: guest sessions are random
cookies and the invitation link is a random capability. `.env` is git-ignored.

## How a match works

1. **Create Room** (`POST /api/session`, then `POST /api/rooms`) — the browser is
   given an HttpOnly guest cookie and takes the White seat. A 128-bit random room
   code comes back; the room is private and the code is never logged.
2. **Invite** — *Copy Invite Link* copies `https://<host>/room/<code>`. The link
   contains no credential: it is a capability that lets one more guest sit down.
3. **Join** (`POST /api/rooms/<code>/join`) — a second, distinct guest takes the
   Black seat and the game becomes active. A third guest is shown *The table is
   full* and receives no game state.
4. **Play** — every acceptable square is requested with `POST /api/rooms/<code>/move`
   (`from`, `to`, optional `promotion`, a unique `requestId`, and the
   `expectedVersion` the player is looking at). The server validates and answers
   with the authoritative position, accepted or refused.
5. **Reconnect** — a refresh or an interrupted connection resumes the same seat
   (it is bound to the guest identity, not to a socket), re-fetches the
   authoritative board and move history, and resynchronises the 3D pieces.
6. **Finish** — checkmate, stalemate, insufficient material, threefold
   repetition, fifty-move rule, resignation or an agreed draw. After the game has
   ended every move is refused.

### Rules coverage

Standard starting position, all legal moves, captures, castling (both sides, with
all restrictions), en passant, promotion to queen/rook/bishop/knight, check,
checkmate, stalemate, insufficient material. **Automatic adjudication** is used
for threefold repetition and the fifty-move rule: this is an untimed casual
mode, so there is no draw-claim procedure — the server ends the game as soon as
the position reaches one of those conditions, decided from the stored SAN
history (a FEN snapshot alone would not carry that history).

## Tests

```bash
npm run test:unit          # rules engine, no database       (32 tests)
npm run test:integration   # rooms/DB/locking/recovery        (18 tests)
npm run test:e2e           # Playwright, real browser + WebGL (requires a server)
npm run check              # typecheck + vitest + build
```

`npm run test:e2e` starts `npm run start` on port 3100 by itself (or uses
`E2E_BASE_URL` if you point it at a running server). The first run needs the
browser and its system libraries:

```bash
npx playwright install chromium && sudo npx playwright install-deps chromium
```

### Actual results from this implementation session

| Suite | Result |
| --- | --- |
| `npm run test:unit` | **PASS** — 32/32 |
| `npm run test:integration` | **PASS** — 18/18 against the local PostgreSQL |
| `npm run test:e2e` (Chromium, SwiftShader WebGL) | **PASS** — 3/3 tests (match 7.4 min, resignation 28 s, Qh7 regression 58 s) |
| `npx next typegen`, `tsc --noEmit`, `npm run build` | **PASS** |

What the tests cover:

- **Unit (`tests/unit/rules.test.ts`)** — legal and illegal moves, wrong-turn and
  wrong-side requests, stale versions, missing request ids, castling (kingside
  and every restriction), en passant (accepted and refused), all four promotion
  choices, promotion required / impossible / offered on a non-promotion,
  checkmate, stalemate, insufficient material, threefold repetition, fifty-move
  rule, resignation, draw offer/decline/accept (including refusing your own
  offer), and no moves once the game has ended.
- **Integration (`tests/integration/rooms.test.ts`)** — room creation and joining,
  seat allocation, third-player rejection (and that no seat is created for
  them), reconnecting without consuming a seat, missing rooms, illegal moves,
  wrong turn, stale state, retried request ids (idempotent), moves without a
  seat (`FORBIDDEN`, no board leaked), concurrent conflicting moves (exactly one
  accepted), moves after checkmate, resignation, the full draw flow, recovery
  after a completely fresh database connection, seat↔guest binding, and presence
  heartbeats.
- **End-to-end (`tests/e2e/play-with-a-friend.spec.ts`)** — two *separate browser
  contexts* (separate cookie jars): create a room, join by invitation, different
  seats, 32 pieces, overlay views on both sides, a third session refused, camera
  orientation assertions for White and Black, whole board on screen in Board View,
  duplicate request ids, an out-of-turn move refused (`NOT_YOUR_TURN`), an illegal
  move refused (`ILLEGAL_MOVE`), a stale move refused (`STALE_STATE`) with the
  truth returned, independent refresh of both sessions, a simulated connection
  loss (`context.setOffline`) and reconnect, **pointer-dragged 3D moves for both
  sides** to `1.e4 e5 2.Bc4 Nc6 3.Qh5 Nf6 4.Qxf7#`, identical final FEN on both
  clients, the result shown on both, refusal of moves after mate, and a return to
  Library View. A second test resigns and checks the result on both screens.
- **Puzzle regression (`tests/e2e/qh7-puzzle.spec.ts`)** — with every `/api/**`
  request blocked: the original position, the *Make the move for me* button, an
  invalid piece (red pawn: correct nudge), an invalid square (drag to e5: the
  queen returns home with the correct nudge), the drag from d3 to h7 with the
  checkmate caption and the *Late August* memory caption, *Take the move back*
  restoring the original caption and position, and the button playing the move
  again.

## Screenshots (captured by the end-to-end test in this session)

| File | What it shows |
| --- | --- |
| `docs/screenshots/01-white-library-view.png` | White's cinematic library view, standard 32-piece setup |
| `docs/screenshots/02-black-library-view.png` | Black's cinematic library view (same table, own side) |
| `docs/screenshots/03-invitation-interface.png` | Waiting for opponent, invitation link, Copy Invite Link |
| `docs/screenshots/04-white-board-view.png` | White's overhead Board View |
| `docs/screenshots/05-black-board-view.png` | Black's overhead Board View (ranks and files reversed) |
| `docs/screenshots/06-checkmate-result.png` | Final position, result and reason on both screens |
| `docs/screenshots/07-puzzle-initial.png` | The preserved Qh7 puzzle |
| `docs/screenshots/08-puzzle-memory.png` | The memory sequence after the queen lands on h7 |

These were produced on 2026-12-22 with Chromium headless + SwiftShader inside the
sandbox (no GPU). Shadows and the moonlight cookie are lower resolution in that
software renderer than on real hardware; the multiplayer scene lowers its own
quality automatically there while the puzzle keeps its original settings.

## Architecture

```
src/
  app/
    page.tsx                 the puzzle (client component; no API calls)
    play/page.tsx            lobby: create room, paste invite
    room/[code]/page.tsx     the game room
    api/session              POST creates / GET confirms the guest cookie
    api/rooms                POST creates a room (owner = White)
    api/rooms/[code]         GET authoritative view + presence heartbeat
    api/rooms/[code]/join    POST take the free seat, or resume your own
    api/rooms/[code]/move    POST the only way a move enters the game
    api/rooms/[code]/draw    POST offer / accept / decline
    api/rooms/[code]/resign  POST resign
    api/health               database liveness
  server/
    rules.ts                 pure chess rules (chess.js), replayable from SAN
    rooms.ts                 rooms, seats, games; advisory lock per room
    session.ts               anonymous guest sessions (hashed cookie secret)
    http.ts / limit.ts / handler.ts   responses, rate limits, error mapping
  scene/
    config.ts, chess.ts, room.ts, furniture.ts, shelves.ts, materials.ts,
    textures.ts, atmosphere.ts, memory.ts, post.ts, util.ts   the original library
    LibraryScene.ts          the puzzle scene (unchanged behaviour)
    BoardScene.ts            the multiplayer scene (new, separate)
  components/
    PuzzleExperience.tsx     puzzle captions, controls, WebGL fallback
    PlayLobby.tsx            create / join
    RoomClient.tsx           room state, polling, move requests, controls
    BoardCanvas.tsx          mounts one BoardScene and pushes authoritative state
src/db/
    schema.ts                guests, rooms, seats, games, move_requests
tests/                       unit, integration, e2e
```

### Authoritative server

`src/server/rules.ts` is a set of pure functions: `applyMoveRequest`, `resignPatch`,
`drawOfferPatch`, `drawAcceptPatch`, `drawDeclinePatch`, `outcomeOf`, and `replay`,
which rebuilds a `chess.js` position **and its repetition history** from the
stored SAN list. `src/server/rooms.ts` is the only writer: every mutation runs in
a PostgreSQL transaction that first takes `pg_advisory_xact_lock(hashtext(code))`,
so concurrent requests for one room are serialised and a position version can
never be applied twice.

Each move request carries a unique `requestId`; `move_requests` has a unique
`(room_id, request_id)` index, so a retried request replays its stored outcome
instead of making a second move. Every accepted and refused request is recorded.
State lives in `games` (`status`, `result`, `result_reason`, `turn`, `fen`,
`moves` (SAN history), `last_move`, `draw_offer_by`, `version`); a restart with
the same database therefore restores rooms, seats, board, turn, history and
result.

### Anonymous sessions

The first API call sets `chess_guest`: 256 bits from `crypto.randomBytes`, stored
as `HttpOnly`, `SameSite=Lax`, and `Secure` when the visitor actually arrived over
HTTPS. Only its SHA-256 hash is stored in `guests`. Seats reference the guest id,
never a socket id or a connection id. Clearing cookies, or opening the link in a
different browser, creates a new guest who cannot claim the old seat — this is
documented as outside the first version's recovery scope.

### The multiplayer 3D scene

`src/scene/BoardScene.ts` builds the same library from the same modules and
constants, then adds its own board: 32 pieces from `createPieceKit()` (a new
additive export in `chess.ts`; the puzzle's fixed set is untouched), using the
original ivory / red materials. The server's FEN is the only input.

Reconciliation is done by diffing the FEN against the live pieces and matching by
(kind, colour, nearest square). That one algorithm covers ordinary moves,
captures, both castling halves, en passant (the captured pawn simply has no
target), promotion (the pawn that arrived swaps its geometry) and full
resynchronisation after a reconnect, without needing the move list. A rejected
move sends the piece back, because the refused response carries the authoritative
view. A landed piece is never considered proof of anything: only the next
authoritative snapshot decides the position.

Gestures: pick the piece under the pointer (or tap it to select), drag it, and
drop it on a legal target. Legal targets are drawn as faint moonlight dots; the
selection is ringed like the puzzle's marked square. Dropping anywhere else, or
pressing Escape, returns the piece. The client's `chess.js` instance is used only
for those hints and for deciding whether a promotion dialog is needed; the server
re-validates everything. `OrbitControls` is disabled for the duration of a drag.

Cameras: `Library View` is the cinematic view, framed toward the player's own
side (`+z` for White, `-z` for Black); `Board View` is a near-overhead view whose
distance is fitted to the viewport aspect so the whole board stays inside the
screen. Switching views only moves the camera. Camera coordinates never touch
board coordinates, the turn, or the game state.

### Architecture decisions and deviations

| Mission plan | Delivered | Why |
| --- | --- | --- |
| Vite + React + TS + Three.js frontend | Next.js (App Router) + the original Three.js/React scene | The provided sandbox repository is a Next.js + PostgreSQL starter. Carrying the original source in preserves the puzzle; the framework choice came with the environment. |
| Socket.IO real-time channel | Same-origin HTTP: `POST` for moves, `GET /api/rooms/<code>` every 850 ms for state and presence | One process, one origin, no extra protocol layer, trivial reconnect semantics, and the authoritative state is always the thing that is polled. The cost is near-real-time (≤ ~1 s) rather than instant moves. |
| SQLite | PostgreSQL via Drizzle ORM (already provisioned in the sandbox) | The database is provided by the environment. Transactional `pg_advisory_xact_lock` gives the per-room serialisation the plan asks for. |
| Standalone single-file puzzle build | Not preserved | The puzzle is one route of the Next app. Its scene and behaviour are unchanged and it works with the backend unavailable, but there is no separate Vite single-file artefact. |

No Redis, no microservices, no WebRTC, no external authentication, no remote
database, no deployment.

## Known limitations

- Moves arrive by polling: the opponent's move is visible within about a second,
  not instantly.
- No clocks, no chat, no spectators, no matchmaking, no AI, no ratings — as
  scoped.
- Recovery depends on the guest cookie. Clearing site data, using a private
  window, or switching browser loses the seat.
- Rooms are never swept: `rooms`/`seats`/`games` rows accumulate (a retention job
  is future work).
- Presence is a 5-second heartbeat carried by polling; a backgrounded tab is
  reported as away after that.
- If a client believes a position that the server has already moved past (for
  example two tabs of the same guest), the server refuses the stale request and
  returns the current state instead.
- Only automatic draw adjudication (repetition, fifty-move, insufficient
  material, stalemate) and agreed draws; no fivefold-repetition or 75-move FIDE
  automatic draws beyond what `chess.js` reports.
- The end-to-end suite takes roughly ten minutes under software WebGL; on real
  hardware it should be considerably faster.
- Verified with Chromium only.
- Castling, en passant and promotion are covered at the rules level by the unit
  and integration suites, and in the scene they travel the same reconciliation
  path (match by kind, colour and nearest square) that the browser suite
  exercises for ordinary moves, captures and a result. They were not separately
  driven through the 3D board by an automated test; that is a gap in browser
  coverage, not in server validation.
- The room view mounts on the client only, so its HTML carries no board until
  the first authoritative view arrives.
- WebGL is required. If the context is lost the room shows a reload prompt and
  the puzzle shows its original *Late August* fallback.

## Cross-network manual acceptance checklist (PENDING)

Nothing in this session was run across two computers or two networks. The
automated tests use two isolated browser contexts **on the same machine against
the same server**; that is not evidence of real cross-network operation. This
milestone is **PENDING MANUAL ACCEPTANCE** and no public endpoint, tunnel or
deployment was created.

When a server is later reachable over the internet (HTTPS, same origin for page
and API), run this on two real machines:

1. Put the app on an authorised, internet-reachable host with a valid certificate
   and `DATABASE_URL` pointing at its database. Confirm `/api/health` from outside.
2. **Computer A** (network 1): open `https://<host>/play`, *Create Room*, copy the
   invitation link. Confirm the browser received the `chess_guest` cookie with
   `Secure` and `HttpOnly` set.
3. **Computer B** (network 2, different provider, different NAT): open the
   invitation link. Confirm it shows *You play Red — Black*, that A's waiting card
   disappears, and that both screens show the standard 32-piece position.
4. **Computer C** (any network): open the same link. Confirm *The table is full*
   and that no board is drawn.
5. Exchange at least `1.e4 e5 2.Bc4 Nc6 3.Qh5 Nf6 4.Qxf7#` with pointer drags on
   both machines. Confirm each move appears on the other machine within about a
   second and that the final position, result and reason agree.
6. Confirm the default views: A sees White's near side, B sees Black's near side.
   Press *Board View* on both and confirm the whole board is visible and legible
   with correct orientation; press *Library View* and confirm the cinematic view
   returns with no change to position or turn.
7. On A: reload the page. Confirm the same seat, board, turn and move list return.
   Repeat on B.
8. Pull B's network cable / disable Wi‑Fi for ~15 s. Confirm B shows
   *Reconnecting…* or *Offline* and A shows *Opponent reconnecting…*. Restore it and
   confirm both recover, the board is unchanged and the next move works.
9. Restart the server process on the host. Confirm both machines resume the same
   room, seat, board, turn and history without a reload (or after one).
10. Try an out-of-turn and an illegal move (a second browser profile of a player
    is the easiest way). Confirm both are refused with a clear message and that
    the board snaps back.
11. Finish the game (mate, resignation or agreed draw). Confirm both machines show
    the same result and that further moves are refused.
12. Confirm the original puzzle at `/` still drags d3→h7, plays *Make the move for
    me*, shows the memory sequence and takes the move back.

## Milestone acceptance matrix

| Milestone | Status | Evidence |
| --- | --- | --- |
| M001 minimum playable multiplayer | **PASS** | e2e *two isolated sessions play a complete match*; integration room/move tests |
| M002 persistence and reliability | **PASS** | PostgreSQL persistence, serialised transactions, idempotent request ids, fresh-connection recovery test, refresh / offline / reconnect in e2e; server-restart recovery covered by the fresh-pool test and by the fact that every state is read from the database on each request |
| M003 3D library experience | **PASS** | `BoardScene.ts`, `docs/screenshots/01–06`, e2e orientation and whole-board assertions, pointer-dragged moves for both sides |
| M004 interface and automated acceptance | **PASS** | unit + integration + e2e + Qh7 regression all passing; this README |
| M005 real cross-network acceptance | **PENDING MANUAL ACCEPTANCE** | checklist above; not performed here, no deployment or tunnel created |

## Future deployment outline (not performed)

1. Provision one host with Node 22 and a managed PostgreSQL; set `DATABASE_URL`.
2. Run `npm ci && npm run db:push && npm run build && npm run start` behind a TLS
   reverse proxy that forwards `X-Forwarded-Proto: https` (the session cookie
   becomes `Secure` automatically).
3. Put page and API on one origin (they already share one), add HTTPS-only HSTS,
   a small request-rate limit at the proxy, and log rotation that avoids URLs
   (invitation codes) — the app itself never logs them.
4. Add a retention job for abandoned rooms.
5. Then perform the manual cross-network checklist above before calling the mode
   released.

### Multiplayer sound and material feedback

The six original, locally hosted room sounds are triggered from accepted server
snapshots (not speculative gestures). Checkmate takes precedence over the
generic game-ending sound, and check over a capture or a quiet move. Duplicate
or older snapshots do not replay sounds; refreshing an existing room does not
replay its history. Browsers may require a tap/click before audio can start.
Sound preferences are stored on the device. A recent blocked sound may play on
the first gesture; older queued sounds are discarded.

The checked king's square is highlighted in both 3D camera modes. Material
totals are calculated from the server's FEN, and captured pieces from its SAN
history, including en passant and promotions. No database or environment
variable changes are required. Qh7 remains independent.

The MP3 assets are versioned; no generation or FFmpeg is needed on Netlify.
To regenerate locally, run `node scripts/generate-sounds.cjs` from the repo
root, then convert each generated WAV to mono 22,050 Hz MP3 at 48 kbps:
`ffmpeg -i input.wav -ac 1 -ar 22050 -b:a 48k output.mp3`.

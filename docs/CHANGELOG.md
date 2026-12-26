# Changelog (from commit 11584059)

## Added
- Cinematic 3D main menu; `/puzzle`, `/local`, `/computer` routes; restyled lobby over the library.
- Stockfish 19 Lite opponent with six levels, colour choice, undo, hint, resign, restore.
- Private room chat: unread marks, quick messages, retry, pagination, RTL-aware plain text.
- Rematch by consent with exchanged colours; the finished game is kept.
- Capture trays, board coordinates, contact shadows, check ring, "The Last Light" mate cinematic,
  draw halos, the final position shown in the gilt frame.
- Player's-seat camera; settings; quality presets and battery saver; synthesised ambience (off by default).
- Keyboard and screen-reader board, move announcements, high contrast, reduced motion, WebGL fallback.
- Post-game review and PGN export.

## Improved and fixed
- A move whose reply is lost is reconciled with the same request id; it is no longer reported as "not sent".
- A request id is bound to its player and move; reuse for anything else is refused. (Previously the other
  player reusing an id was answered "accepted".)
- Authentication no longer writes on every request; presence is written at most every 10 s (TTL 25 s,
  was 5 s); unchanged polls return 204; no history replay on reads; one request in flight, with timeout,
  jittered backoff and offline/visibility awareness.
- Pieces keep identity (no nearest-square guessing), move with per-piece timing, and sound on contact.
- Room creation limited per guest in the database; session creation limited per address; cross-site
  requests refused; body size bounded; small connection pool; Referrer-Policy.
- Board gestures no longer swallow clicks under the HUD strips.

## Database (additive only)
`rooms.chat_seq`, `rematch_white`, `rematch_black`, `next_code`; table `chat_messages`; two indexes.

## Audio
Six approved files unchanged. Confirmed-only playback and priority unchanged. Adds contact timing,
master volume, separate ambience.

## Behaviour changes to note
- The puzzle moved from `/` to `/puzzle`.
- "Opponent reconnecting" now appears after about 25 s of silence instead of 5 s.

## Integration verification
- Restored the six previously approved sound files and original memory images from main (11584059).
- Restored the missing Stockfish 19.0.2 lite single-threaded WASM from its exact npm release; the supplied JavaScript matches the release byte-for-byte.
- Restored standard project test scripts and generated a reproducible npm lockfile.
- Independently verified the production build, lint (one pre-existing script warning), 100 unit/integration/engine tests passed, one extended engine simulation skipped, and migration against a fresh PostgreSQL 16.16 baseline twice.

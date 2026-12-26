# Chess: The Midnight Library

A 3D chess game in a moonlit castle library: local two-player, a Stockfish opponent on your device,
private two-player rooms with chat and rematch, and the original **Queen to h7** puzzle.

| Route | What it is |
| --- | --- |
| `/` | cinematic menu over a living demonstration game (no API calls) |
| `/puzzle` | Queen to h7 and Late August (moved here from `/`) |
| `/local` | two players, one device, saved in the browser |
| `/computer` | six difficulty levels, engine in a Web Worker, no server |
| `/play`, `/room/<code>` | private invitation rooms, server-authoritative |

## Architecture
- `src/server/rules.ts` is the single rules layer for server, local and computer play.
- `src/scene/BoardScene.ts` draws every playable board. It receives a confirmed SAN history and
  never decides legality. `src/lib/pieces.ts` gives each piece a stable identity from that history.
- `src/scene/LibraryScene.ts` (the puzzle) is unchanged.
- `src/lib/sync.ts` is the only polling loop in a room. `?sig=` polls return `204` when nothing changed.
- `src/components/GameTable.tsx` is the shared HUD, journal, review, promotion and result layout.

See `docs/DEPLOYMENT.md`, `docs/CHANGELOG.md`, `docs/reports/`, `docs/THIRD_PARTY.md`.
The previous README is kept in `docs/README-original.md`.

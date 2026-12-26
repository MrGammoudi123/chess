# Deployment guide

Nothing here has been deployed. These steps work from a phone with GitHub and Vercel access.

## Requirements
- Node.js 22 (20.19 or newer works)
- PostgreSQL 14 or newer
- One environment variable: `DATABASE_URL`. Optional: `DATABASE_POOL_MAX` (default 5)

## The one thing that must happen in this order
The new code reads new columns, so **run the database migration before deploying**.

1. In your database provider's web console (Neon, Supabase and others have a "SQL editor"),
   back up first or create a branch/snapshot.
2. Paste the contents of `drizzle/0001_midnight_library.sql` and run it.
   It only adds columns, indexes and one table, uses `IF NOT EXISTS`, and is safe to run twice.
   The old code keeps working after it, so there is no downtime window.
3. Do **not** run `drizzle-kit push --force` against production.

## Vercel
1. In GitHub, create a new branch and upload the ZIP's contents (github.dev works in a phone browser).
2. Vercel builds a preview for that branch. Point its `DATABASE_URL` at a **separate** database
   (a Neon branch, for example), not production.
3. Try two phones or two browser profiles on the preview.
4. Merge when satisfied. Delete `public/downloads/` if it is present.

`public/engine/*` is served as static files; no special headers or cross-origin isolation are needed.

## Local commands
```
npm install
cp .env.example .env            # then set DATABASE_URL
npx drizzle-kit push            # empty or local databases only
npm run build && npm start
npx tsc --noEmit
npx vitest run                  # unit, database and engine tests (uses DATABASE_URL: never production)
ENGINE_SIM=1 npx vitest run tests/engine
npx playwright install chromium && npx playwright test
node scripts/measure.mjs http://127.0.0.1:3000 mylabel
node scripts/visual.mjs  http://127.0.0.1:3000 docs/screenshots/after
node scripts/cleanup.mjs --days 90          # dry run; add --apply to delete
```

## Rollback
Redeploy the previous Vercel deployment (Deployments > ... > Promote). The database changes are
additive, so they can stay; the previous code ignores them.

## Licensing obligations
"Play vs Computer" ships Stockfish (GPLv3) as separate files in `public/engine/`. Keep
`NOTICE.txt` and `Copying.txt` next to them and keep the source links working. If you prefer not to
distribute GPL software at all, delete `public/engine/`, `src/app/computer/` and the menu entry.

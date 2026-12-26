// Removes abandoned rooms (and, by cascade, their seats, games, moves and chat).
// Dry run by default:  node scripts/cleanup.mjs --days 90 [--apply]
import "dotenv/config";
import pg from "pg";

const flag = process.argv.indexOf("--days");
const days = flag > 0 ? Number(process.argv[flag + 1]) : 90;
const apply = process.argv.includes("--apply");
if (!Number.isFinite(days) || days < 7) throw new Error("--days must be a number of at least 7");

const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
await client.connect();
const where = "last_activity_at < now() - make_interval(days => $1)";
const found = await client.query(`select count(*)::int as n from rooms where ${where}`, [days]);
console.log(`${found.rows[0].n} room(s) inactive for more than ${days} days.`);
if (apply) {
  const gone = await client.query(`delete from rooms where ${where}`, [days]);
  console.log(`Deleted ${gone.rowCount}.`);
} else {
  console.log("Dry run. Add --apply to delete them.");
}
await client.end();

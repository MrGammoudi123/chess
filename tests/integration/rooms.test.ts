import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { afterAll, describe, expect, it } from "vitest";
import { db } from "@/db";
import { games, guests, seats } from "@/db/schema";
import type { PromotionPiece } from "@/lib/protocol";
import {
  RoomError,
  createRoom,
  drawAction,
  joinRoom,
  resignGame,
  submitMove,
  viewRoom,
} from "@/server/rooms";
import { replay } from "@/server/rules";

/**
 * These tests run against the real PostgreSQL database and the real room
 * service, so they cover locking, persistence and recovery rather than mocks.
 */

let counter = 0;
const rid = () => `it-${String(++counter).padStart(8, "0")}`;

async function newGuest(): Promise<string> {
  const rows = await db
    .insert(guests)
    .values({ tokenHash: `test-${randomUUID()}-${randomUUID()}` })
    .returning({ id: guests.id });
  return rows[0]!.id;
}

async function openRoom() {
  const white = await newGuest();
  const black = await newGuest();
  const created = await createRoom(white);
  const joined = await joinRoom(created.code, black);
  return { white, black, code: created.code, created, joined };
}

function move(
  code: string,
  guestId: string,
  from: string,
  to: string,
  expectedVersion: number,
  extra: { promotion?: PromotionPiece; requestId?: string } = {},
) {
  return submitMove(code, guestId, {
    requestId: extra.requestId ?? rid(),
    from,
    to,
    promotion: extra.promotion,
    expectedVersion,
  });
}

function pieceCount(fen: string): number {
  return fen
    .split(" ")[0]!
    .split("")
    .filter((ch) => /[pnbrqk]/i.test(ch)).length;
}

describe("rooms and seats", () => {
  it("creates a private room with an unguessable code and seats the owner as White", async () => {
    const white = await newGuest();
    const view = await createRoom(white);
    expect(view.code).toMatch(/^[A-Za-z0-9_-]{16,32}$/);
    expect(view.side).toBe("white");
    expect(view.joined).toBe(true);
    expect(view.waiting).toBe(true);
    expect(view.full).toBe(false);
    expect(view.game?.status).toBe("waiting");
    expect(pieceCount(view.game!.fen)).toBe(32);
  });

  it("gives the second guest Black and starts the game", async () => {
    const { joined, created } = await openRoom();
    expect(created.side).toBe("white");
    expect(joined.side).toBe("black");
    expect(joined.game?.status).toBe("active");
    expect(joined.game?.turn).toBe("w");
    expect(pieceCount(joined.game!.fen)).toBe(32);
  });

  it("refuses a third player without leaking the board or taking a seat", async () => {
    const { code } = await openRoom();
    const third = await newGuest();
    const view = await joinRoom(code, third);
    expect(view.joined).toBe(false);
    expect(view.side).toBeNull();
    expect(view.full).toBe(true);
    expect(view.game).toBeNull();

    const rows = await db.select({ id: seats.id }).from(seats).where(eq(seats.roomId, (await roomId(code))!));
    expect(rows.length).toBe(2);
  });

  it("reconnects an existing player instead of consuming another seat", async () => {
    const { code, white, black, joined } = await openRoom();
    const again = await joinRoom(code, black);
    expect(again.side).toBe("black");
    expect(again.game?.version).toBe(joined.game?.version);
    const back = await joinRoom(code, white);
    expect(back.side).toBe("white");
    const seatRows = await db.select().from(seats).where(eq(seats.roomId, (await roomId(code))!));
    expect(seatRows.length).toBe(2);
  });

  it("reports a missing room", async () => {
    const guestId = await newGuest();
    await expect(joinRoom("nonexistent-room-code", guestId)).rejects.toBeInstanceOf(RoomError);
    await expect(viewRoom("nonexistent-room-code", guestId)).rejects.toMatchObject({ code: "ROOM_NOT_FOUND" });
  });
});

async function roomId(code: string): Promise<string | null> {
  const { rooms } = await import("@/db/schema");
  const rows = await db.select({ id: rooms.id }).from(rooms).where(eq(rooms.code, code)).limit(1);
  return rows[0]?.id ?? null;
}

describe("move submission", () => {
  it("accepts a legal move from the side to move and keeps both players in step", async () => {
    const { code, white, black, joined } = await openRoom();
    const version = joined.game!.version;
    const result = await move(code, white, "e2", "e4", version);
    expect(result.accepted).toBe(true);
    if (!result.accepted) return;
    expect(result.view.game?.moves).toEqual(["e4"]);
    expect(result.view.game?.turn).toBe("b");

    const other = await viewRoom(code, black);
    expect(other.game).toEqual(result.view.game);
  });

  it("rejects an illegal move with the authoritative state attached", async () => {
    const { code, white, joined } = await openRoom();
    const result = await move(code, white, "e2", "e5", joined.game!.version);
    expect(result.accepted).toBe(false);
    if (result.accepted) return;
    expect(result.reason.code).toBe("ILLEGAL_MOVE");
    expect(result.view?.game?.moves).toEqual([]);
  });

  it("rejects a move from the wrong turn", async () => {
    const { code, white, joined } = await openRoom();
    const version = joined.game!.version;
    const accepted = await move(code, white, "e2", "e4", version);
    if (!accepted.accepted) throw new Error("the opening move should be accepted");
    const cheated = await move(code, white, "d2", "d4", accepted.view.game!.version);
    expect(cheated.accepted).toBe(false);
    if (!cheated.accepted) expect(cheated.reason.code).toBe("NOT_YOUR_TURN");
  });

  it("rejects a stale expected version", async () => {
    const { code, white, black, joined } = await openRoom();
    const version = joined.game!.version;
    const first = await move(code, white, "e2", "e4", version);
    if (!first.accepted) throw new Error("the opening move should be accepted");
    const stale = await move(code, white, "d2", "d4", version);
    expect(stale.accepted).toBe(false);
    if (!stale.accepted) expect(stale.reason.code).toBe("STALE_STATE");
    // The authoritative version is still the one after e4.
    expect(stale.view?.game?.version).toBe(version + 1);
    expect((await viewRoom(code, black)).game?.moves).toEqual(["e4"]);
  });

  it("treats a retried request id as idempotent instead of making a second move", async () => {
    const { code, white, joined } = await openRoom();
    const requestId = rid();
    const version = joined.game!.version;
    const first = await move(code, white, "e2", "e4", version, { requestId });
    if (!first.accepted) throw new Error("the opening move should be accepted");
    const replayAttempt = await move(code, white, "e2", "e4", version, { requestId });
    expect(replayAttempt.accepted).toBe(true);
    if (!replayAttempt.accepted) return;
    expect(replayAttempt.view.game?.moves).toEqual(["e4"]);
    expect(replayAttempt.view.game?.version).toBe(version + 1);
  });

  it("refuses moves from a guest who holds no seat", async () => {
    const { code, joined } = await openRoom();
    const third = await newGuest();
    const result = await move(code, third, "e2", "e4", joined.game!.version);
    expect(result.accepted).toBe(false);
    if (result.accepted) return;
    expect(result.reason.code).toBe("FORBIDDEN");
    expect(result.view?.game).toBeNull();
  });

  it("serialises conflicting concurrent moves so only one is applied", async () => {
    const { code, white, joined } = await openRoom();
    const version = joined.game!.version;
    const [a, b] = await Promise.all([
      move(code, white, "e2", "e4", version),
      move(code, white, "d2", "d4", version),
    ]);
    const accepted = [a, b].filter((r) => r.accepted);
    expect(accepted.length).toBe(1);
    const stored = await viewRoom(code, white);
    expect(stored.game?.moves.length).toBe(1);
    expect(stored.game?.version).toBe(version + 1);
  });

  it("never accepts a move after checkmate", async () => {
    const { code, white, black, joined } = await openRoom();
    let version = joined.game!.version;
    for (const [guestId, from, to] of [
      [white, "f2", "f3"],
      [black, "e7", "e5"],
      [white, "g2", "g4"],
      [black, "d8", "h4"],
    ] as [string, string, string][]) {
      const result = await move(code, guestId, from, to, version);
      if (!result.accepted) throw new Error(`expected ${from}${to} to be accepted: ${result.reason.message}`);
      version = result.view.game!.version;
    }
    const finished = await viewRoom(code, white);
    expect(finished.game?.status).toBe("finished");
    expect(finished.game?.result).toBe("0-1");
    expect(finished.game?.resultReason).toBe("checkmate");

    const after = await move(code, white, "e2", "e4", version);
    expect(after.accepted).toBe(false);
    if (!after.accepted) expect(after.reason.code).toBe("GAME_NOT_ACTIVE");
  });
});

describe("resignation and draws", () => {
  it("records a resignation and ends the game", async () => {
    const { code, white, black, joined } = await openRoom();
    const result = await resignGame(code, white);
    expect(result.accepted).toBe(true);
    if (!result.accepted) return;
    expect(result.view.game?.status).toBe("finished");
    expect(result.view.game?.result).toBe("0-1");
    expect(result.view.game?.resultReason).toBe("resignation");
    const other = await viewRoom(code, black);
    expect(other.game?.result).toBe("0-1");
    const late = await move(code, black, "e7", "e5", joined.game!.version + 1);
    expect(late.accepted).toBe(false);
  });

  it("runs the draw offer, decline and accept flow", async () => {
    const { code, white, black, joined } = await openRoom();
    const version = joined.game!.version;

    const offered = await drawAction(code, white, "offer");
    if (!offered.accepted) throw new Error("White should be able to offer a draw");
    expect(offered.view.game?.drawOfferBy).toBe("white");

    // White cannot accept their own offer.
    const own = await drawAction(code, white, "accept");
    expect(own.accepted).toBe(false);

    const declined = await drawAction(code, black, "decline");
    if (!declined.accepted) throw new Error("Black should be able to decline");
    expect(declined.view.game?.drawOfferBy).toBeNull();

    const second = await drawAction(code, black, "offer");
    if (!second.accepted) throw new Error("Black should be able to offer");
    const accepted = await drawAction(code, white, "accept");
    if (!accepted.accepted) throw new Error("White should be able to accept");
    expect(accepted.view.game).toMatchObject({ status: "finished", result: "1/2-1/2", resultReason: "draw agreed" });
    expect(accepted.view.game?.version).toBeGreaterThan(version);
  });
});

describe("persistence and recovery", () => {
  it("rebuilds the exact position from the stored move history after a fresh connection", async () => {
    const { code, white, black, joined } = await openRoom();
    let version = joined.game!.version;
    for (const [guestId, from, to] of [
      [white, "e2", "e4"],
      [black, "e7", "e5"],
      [white, "g1", "f3"],
      [black, "b8", "c6"],
      [white, "f1", "c4"],
      [black, "g8", "f6"],
    ] as [string, string, string][]) {
      const result = await move(code, guestId, from, to, version);
      if (!result.accepted) throw new Error(`expected ${from}${to} to be accepted: ${result.reason.message}`);
      version = result.view.game!.version;
    }

    // A brand-new pool stands in for a restarted server process.
    const pool = new Pool({ connectionString: process.env.DATABASE_URL });
    const fresh = drizzle(pool);
    const id = await roomId(code);
    const [row] = await fresh.select().from(games).where(eq(games.roomId, id!));
    const seatRows = await fresh.select().from(seats).where(eq(seats.roomId, id!));
    await pool.end();

    expect(row).toBeDefined();
    expect(row!.moves).toEqual(["e4", "e5", "Nf3", "Nc6", "Bc4", "Nf6"]);
    expect(seatRows.map((s) => s.side).sort()).toEqual(["black", "white"]);

    // The FEN snapshot and the SAN history agree.
    const rebuilt = replay(row!.moves);
    expect(rebuilt.fen()).toBe(row!.fen);
    expect(rebuilt.turn()).toBe("w");

    // And the living service still answers with the same state.
    const view = await viewRoom(code, black);
    expect(view.side).toBe("black");
    expect(view.game?.fen).toBe(row!.fen);
    expect(view.game?.moves).toEqual(row!.moves);
    expect(view.game?.version).toBe(version);
  });

  it("keeps a player's seat bound to the guest identity across reconnects", async () => {
    const { code, black, white } = await openRoom();
    const id = (await roomId(code))!;
    const before = await db
      .select()
      .from(seats)
      .where(and(eq(seats.roomId, id), eq(seats.guestId, black)));
    expect(before[0]?.side).toBe("black");

    // A different guest must never inherit the seat.
    const stranger = await newGuest();
    const denied = await joinRoom(code, stranger);
    expect(denied.joined).toBe(false);

    const resumed = await joinRoom(code, black);
    expect(resumed.side).toBe("black");
    expect((await joinRoom(code, white)).side).toBe("white");
  });

  it("counts a seat as present only while its heartbeat is fresh", async () => {
    const { code, white, black } = await openRoom();
    const both = await viewRoom(code, black);
    expect(both.presence).toEqual({ white: true, black: true });

    const id = (await roomId(code))!;
    const old = new Date(Date.now() - 60_000);
    await db.update(seats).set({ lastSeenAt: old }).where(and(eq(seats.roomId, id), eq(seats.guestId, white)));

    const after = await viewRoom(code, black);
    expect(after.presence.white).toBe(false);
    expect(after.presence.black).toBe(true);

    // White's next poll is a heartbeat: the seat comes back.
    const back = await viewRoom(code, white);
    expect(back.presence.white).toBe(true);
  });
});

afterAll(async () => {
  // Leaves the rooms created by this file; they are private test rooms.
  const { pool } = await import("@/db");
  await pool.end().catch(() => undefined);
});

import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { db, pool } from "@/db";
import { games, guests, rooms, seats } from "@/db/schema";
import {
  chatBefore,
  createRoom,
  drawAction,
  joinRoom,
  rematchAction,
  resignGame as resign,
  ROOMS_PER_HOUR,
  sendChat,
  submitMove,
  syncRoom,
  viewRoom,
} from "@/server/rooms";

async function guest(): Promise<string> {
  const [row] = await db.insert(guests).values({ tokenHash: `test-${randomUUID()}` }).returning({ id: guests.id });
  return row!.id;
}

async function table() {
  const white = await guest();
  const black = await guest();
  const code = (await createRoom(white)).code;
  const view = await joinRoom(code, black);
  return { code, white, black, version: view.game!.version };
}

const move = (code: string, who: string, from: string, to: string, expectedVersion: number, requestId = randomUUID().replace(/-/g, "")) =>
  submitMove(code, who, { requestId, from, to, expectedVersion });

/** Every SQL statement sent outside explicit transactions. */
function spy() {
  const statements: string[] = [];
  const original = pool.query.bind(pool);
  vi.spyOn(pool, "query").mockImplementation(((config: unknown, ...rest: unknown[]) => {
    statements.push(typeof config === "string" ? config : (config as { text: string }).text);
    return (original as (...a: unknown[]) => unknown)(config, ...rest);
  }) as never);
  return statements;
}
afterEach(() => vi.restoreAllMocks());

const writes = (list: string[]) => list.filter((q) => /^\s*(insert|update|delete)/i.test(q)).length;

describe("lightweight synchronisation", () => {
  it("answers an unchanged poll with one read and no writes", async () => {
    const { code, white } = await table();
    const first = await syncRoom(code, white, { sig: "", chat: 0 });
    expect(first?.view.game?.moves).toEqual([]);
    const statements = spy();
    for (let i = 0; i < 5; i++) expect(await syncRoom(code, white, { sig: first!.sig, chat: 0 })).toBeNull();
    expect(statements.length).toBe(5);
    expect(writes(statements)).toBe(0);
  });

  it("writes the heartbeat only when it is due", async () => {
    const { code, white } = await table();
    const [room] = await db.select().from(rooms).where(eq(rooms.code, code));
    await db.update(seats).set({ lastSeenAt: new Date(Date.now() - 12_000) }).where(and(eq(seats.roomId, room!.id), eq(seats.guestId, white)));
    const statements = spy();
    await syncRoom(code, white, { sig: "", chat: 0 });
    await syncRoom(code, white, { sig: "", chat: 0 });
    expect(writes(statements)).toBe(1);
  });

  it("returns a change after a move, and keeps strangers out", async () => {
    const { code, white, black, version } = await table();
    const before = await syncRoom(code, black, { sig: "", chat: 0 });
    await move(code, white, "e2", "e4", version);
    const after = await syncRoom(code, black, { sig: before!.sig, chat: 0 });
    expect(after?.view.game?.moves).toEqual(["e4"]);
    await expect(syncRoom(code, await guest(), { sig: "", chat: 0 })).rejects.toMatchObject({ code: "NOT_A_MEMBER" });
  });
});

describe("request identity", () => {
  it("never applies a retried move twice and refuses a reused id", async () => {
    const { code, white, black, version } = await table();
    const id = "stable-request-0001";
    expect((await move(code, white, "e2", "e4", version, id)).accepted).toBe(true);
    const retry = await move(code, white, "e2", "e4", version, id);
    expect(retry.accepted).toBe(true);
    expect(retry.view?.game?.moves).toEqual(["e4"]);
    const otherMove = await move(code, white, "d2", "d4", version, id);
    expect(otherMove).toMatchObject({ accepted: false, reason: { code: "REQUEST_ID_REUSED" } });
    const otherPlayer = await move(code, black, "e2", "e4", version, id);
    expect(otherPlayer).toMatchObject({ accepted: false, reason: { code: "REQUEST_ID_REUSED" } });
  });

  it("leaves one winner when a resignation races a draw acceptance", async () => {
    const { code, white, black } = await table();
    await drawAction(code, white, "offer");
    const results = await Promise.all([resign(code, white), drawAction(code, black, "accept")]);
    expect(results.filter((r) => r.accepted)).toHaveLength(1);
    expect((await viewRoom(code, white)).game?.status).toBe("finished");
  });
});

describe("private correspondence", () => {
  it("is ordered, idempotent, attributed by seat and delivered through the poll", async () => {
    const { code, white, black, version } = await table();
    const a = await sendChat(code, white, "message-0001", "  Good luck! مرحبا ♟ ");
    const again = await sendChat(code, white, "message-0001", "Good luck! مرحبا ♟");
    const b = await sendChat(code, black, "message-0001", "Bonne chance <script>alert(1)</script>");
    expect(again.seq).toBe(a.seq);
    expect(a).toMatchObject({ seq: 1, side: "white", body: "Good luck! مرحبا ♟" });
    expect(b).toMatchObject({ seq: 2, side: "black" });
    const synced = await syncRoom(code, white, { sig: "", chat: 1 });
    expect(synced?.chat.map((m) => m.seq)).toEqual([2]);
    // Chat does not disturb the position version.
    expect(synced?.view.game?.version).toBe(version);
    expect((await chatBefore(code, black, 2)).map((m) => m.seq)).toEqual([1]);
  });

  it("assigns distinct sequence numbers to concurrent messages", async () => {
    const { code, white, black } = await table();
    const sent = await Promise.all(
      Array.from({ length: 4 }, (_, i) => sendChat(code, i % 2 ? white : black, `concurrent-${i}`, `line ${i}`)),
    );
    expect(sent.map((m) => m.seq).sort()).toEqual([1, 2, 3, 4]);
  });

  it("rejects outsiders, empty and oversized text, and floods", async () => {
    const { code, white } = await table();
    const stranger = await guest();
    await expect(sendChat(code, stranger, "message-0001", "hi")).rejects.toMatchObject({ code: "NOT_A_MEMBER" });
    await expect(chatBefore(code, stranger, 10)).rejects.toMatchObject({ code: "NOT_A_MEMBER" });
    await expect(sendChat(code, white, "message-0002", "   ")).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(sendChat(code, white, "message-0003", "x".repeat(501))).rejects.toMatchObject({ code: "BAD_REQUEST" });
    for (let i = 0; i < 6; i++) await sendChat(code, white, `flood-000${i}`, "x");
    await expect(sendChat(code, white, "flood-0009", "x")).rejects.toMatchObject({ code: "RATE_LIMITED" });
  });
});

describe("rematch", () => {
  it("needs both players, swaps colours and preserves the finished game", async () => {
    const { code, white, black } = await table();
    await expect(rematchAction(code, white, "offer")).rejects.toMatchObject({ code: "GAME_NOT_ACTIVE" });
    await resign(code, white);
    expect((await rematchAction(code, white, "offer")).rematch).toEqual({ white: true, black: false, nextCode: null });
    const [first, second] = await Promise.all([rematchAction(code, black, "offer"), rematchAction(code, black, "offer")]);
    const next = first.rematch!.nextCode!;
    expect(second.rematch!.nextCode).toBe(next);
    expect((await viewRoom(next, white)).side).toBe("black");
    expect((await viewRoom(next, black)).side).toBe("white");
    expect((await viewRoom(next, black)).game).toMatchObject({ status: "active", moves: [] });
    const [old] = await db.select().from(rooms).where(eq(rooms.code, code));
    const [game] = await db.select().from(games).where(eq(games.roomId, old!.id));
    expect(game).toMatchObject({ status: "finished", resultReason: "resignation" });
  });
});

describe("durable room limit", () => {
  it("stops one guest creating unbounded rooms", async () => {
    const id = await guest();
    for (let i = 0; i < ROOMS_PER_HOUR; i++) await createRoom(id);
    await expect(createRoom(id)).rejects.toMatchObject({ code: "RATE_LIMITED" });
  }, 30_000);
});

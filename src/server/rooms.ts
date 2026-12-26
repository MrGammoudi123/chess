import { randomBytes } from "node:crypto";
import { and, asc, eq, gt, lt, sql } from "drizzle-orm";
import { db } from "@/db";
import { chatMessages, games, moveRequests, rooms, seats } from "@/db/schema";
import type {
  ChatMessage,
  GameSnapshot,
  MoveRequestInput,
  MoveResponse,
  PlayerView,
  Presence,
  Side,
  SyncResponse,
} from "@/lib/protocol";
import { CHAT_MAX } from "@/lib/protocol";
import {
  applyMoveRequest,
  drawAcceptPatch,
  drawDeclinePatch,
  drawOfferPatch,
  isErrorPatch,
  resignPatch,
  startingCore,
  type GameCore,
} from "./rules";

/**
 * Room and game service. Every mutation runs inside a transaction that first
 * takes a per-room advisory lock, so two concurrent requests for the same room
 * are serialised and the stored state can never advance twice on one version.
 */

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0] | typeof db;
type RoomRow = typeof rooms.$inferSelect;
type GameRow = typeof games.$inferSelect;
type SeatRow = typeof seats.$inferSelect;

export const MAX_SEATS = 2;
/** A seat counts as "connected" while its heartbeat is fresher than this. */
export const PRESENCE_TTL_MS = 25_000;
/** A seat's heartbeat is rewritten only once it is older than this. */
export const HEARTBEAT_MS = 10_000;
export const ROOMS_PER_HOUR = 30;
const REQUEST_ID_RE = /^[A-Za-z0-9_-]{8,80}$/;

export type RoomErrorCode =
  | "ROOM_NOT_FOUND"
  | "NOT_A_MEMBER"
  | "FORBIDDEN"
  | "BAD_REQUEST"
  | "RATE_LIMITED"
  | "GAME_NOT_ACTIVE";

export class RoomError extends Error {
  constructor(
    readonly code: RoomErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "RoomError";
  }
}

/** 128 bits of entropy: the code is the private capability in the invite link. */
function newRoomCode(): string {
  return randomBytes(16).toString("base64url");
}

function toCore(row: GameRow): GameCore {
  return {
    status: row.status,
    result: row.result,
    resultReason: row.resultReason,
    turn: row.turn,
    fen: row.fen,
    moves: row.moves,
    lastMove: row.lastMove,
    drawOfferBy: row.drawOfferBy,
    version: row.version,
  };
}

/**
 * `inCheck` comes from the stored history (chess.js marks checks in SAN), so a
 * FEN alone is never trusted and no replay is needed on reads.
 */
function snapshotOf(row: GameRow): GameSnapshot {
  const inCheck = /[+#]$/.test(row.moves.at(-1) ?? "");
  return {
    status: row.status,
    result: row.result,
    resultReason: row.resultReason,
    turn: row.turn,
    fen: row.fen,
    moves: row.moves,
    lastMove: row.lastMove,
    drawOfferBy: row.drawOfferBy,
    version: row.version,
    inCheck,
  };
}

async function lockRoom(tx: Tx, code: string): Promise<void> {
  // Two-argument-less advisory lock keyed by the room code. A hash collision can
  // only over-serialise two unrelated rooms, never corrupt one.
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${code})::bigint)`);
}

async function readRoom(tx: Tx, code: string): Promise<RoomRow | null> {
  const rows = await tx.select().from(rooms).where(eq(rooms.code, code)).limit(1);
  return rows[0] ?? null;
}

async function buildView(tx: Tx, room: RoomRow, guestId: string): Promise<PlayerView> {
  const seatRows: SeatRow[] = await tx.select().from(seats).where(eq(seats.roomId, room.id));
  const gameRow = (await tx.select().from(games).where(eq(games.roomId, room.id)).limit(1))[0];
  const mine = seatRows.find((s) => s.guestId === guestId) ?? null;
  const now = Date.now();
  const online = (side: Side) =>
    seatRows.some((s) => s.side === side && now - s.lastSeenAt.getTime() < PRESENCE_TTL_MS);
  const presence: Presence = { white: online("white"), black: online("black") };
  return {
    code: room.code,
    joined: mine !== null,
    side: mine?.side ?? null,
    full: seatRows.length >= MAX_SEATS,
    waiting: gameRow ? gameRow.status === "waiting" : true,
    presence,
    game: mine && gameRow ? snapshotOf(gameRow) : null,
    serverTime: new Date().toISOString(),
    chatSeq: mine ? room.chatSeq : 0,
    ...(mine ? { rematch: { white: room.rematchWhite, black: room.rematchBlack, nextCode: room.nextCode } } : {}),
  };
}

async function requireSeat(tx: Tx, roomId: string, guestId: string): Promise<SeatRow> {
  const rows = await tx
    .select()
    .from(seats)
    .where(and(eq(seats.roomId, roomId), eq(seats.guestId, guestId)))
    .limit(1);
  const seat = rows[0];
  if (!seat) throw new RoomError("NOT_A_MEMBER", "You do not hold a seat in this room.");
  return seat;
}

/** Creates a private room and its White seat (the room owner). */
export async function createRoom(guestId: string): Promise<PlayerView> {
  const now = new Date();
  const code = newRoomCode();
  const recent = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(seats)
    .where(and(eq(seats.guestId, guestId), gt(seats.joinedAt, new Date(now.getTime() - 3_600_000))));
  // Durable across server instances, unlike the in-process limiter.
  if ((recent[0]?.n ?? 0) >= ROOMS_PER_HOUR) {
    throw new RoomError("RATE_LIMITED", "Too many new rooms. Try again later.");
  }
  return db.transaction(async (tx) => {
    const room = (await tx.insert(rooms).values({ code }).returning())[0]!;
    const core = startingCore();
    await tx.insert(games).values({
      roomId: room.id,
      status: "waiting",
      turn: core.turn,
      fen: core.fen,
      moves: [],
      version: 0,
    });
    await tx.insert(seats).values({ roomId: room.id, guestId, side: "white", lastSeenAt: now });
    return buildView(tx, room, guestId);
  });
}

/**
 * Takes the free seat, or resumes the caller's existing seat. A guest who
 * already holds a seat never consumes a second one, and a third guest is never
 * given one: they simply receive `full: true` and no game state.
 */
export async function joinRoom(code: string, guestId: string): Promise<PlayerView> {
  return db.transaction(async (tx) => {
    await lockRoom(tx, code);
    const room = await readRoom(tx, code);
    if (!room) throw new RoomError("ROOM_NOT_FOUND", "That room does not exist.");
    const seatRows = await tx.select().from(seats).where(eq(seats.roomId, room.id));
    const mine = seatRows.find((s) => s.guestId === guestId);
    const now = new Date();

    if (mine) {
      await tx.update(seats).set({ lastSeenAt: now }).where(eq(seats.id, mine.id));
      return buildView(tx, room, guestId);
    }
    if (seatRows.length >= MAX_SEATS) return buildView(tx, room, guestId);

    const taken = new Set(seatRows.map((s) => s.side));
    const side: Side = taken.has("white") ? "black" : "white";
    await tx.insert(seats).values({ roomId: room.id, guestId, side, lastSeenAt: now });
    const gameRow = (await tx.select().from(games).where(eq(games.roomId, room.id)).limit(1))[0]!;
    if (gameRow.status === "waiting") {
      await tx
        .update(games)
        .set({ status: "active", startedAt: now, version: gameRow.version + 1, updatedAt: now })
        .where(eq(games.roomId, room.id));
    }
    await tx.update(rooms).set({ lastActivityAt: now }).where(eq(rooms.id, room.id));
    return buildView(tx, room, guestId);
  });
}

/** A full read of the room, refreshing the caller's heartbeat only when it is due. */
export async function viewRoom(code: string, guestId: string): Promise<PlayerView> {
  const room = await readRoom(db, code);
  if (!room) throw new RoomError("ROOM_NOT_FOUND", "That room does not exist.");
  await heartbeat(room.id, guestId);
  return buildView(db, room, guestId);
}

/** One conditional write; no row changes while the heartbeat is still fresh. */
async function heartbeat(roomId: string, guestId: string): Promise<void> {
  const now = new Date();
  await db
    .update(seats)
    .set({ lastSeenAt: now })
    .where(
      and(eq(seats.roomId, roomId), eq(seats.guestId, guestId), lt(seats.lastSeenAt, new Date(now.getTime() - HEARTBEAT_MS))),
    );
}

export function signatureOf(version: number, chatSeq: number, rematch: string, presence: Presence): string {
  return `${version}.${chatSeq}.${rematch}.${presence.white ? 1 : 0}${presence.black ? 1 : 0}`;
}

/**
 * The poll. A single joined read answers "has anything changed?"; only when it
 * has are the game, seats and new chat lines loaded. Returns null when the
 * caller's signature is still current.
 */
export async function syncRoom(
  code: string,
  guestId: string,
  since: { sig: string; chat: number },
): Promise<SyncResponse | null> {
  const rows = await db
    .select({
      roomId: rooms.id,
      chatSeq: rooms.chatSeq,
      rematchWhite: rooms.rematchWhite,
      rematchBlack: rooms.rematchBlack,
      nextCode: rooms.nextCode,
      version: games.version,
      side: seats.side,
      guestId: seats.guestId,
      lastSeenAt: seats.lastSeenAt,
    })
    .from(rooms)
    .innerJoin(games, eq(games.roomId, rooms.id))
    .innerJoin(seats, eq(seats.roomId, rooms.id))
    .where(eq(rooms.code, code));
  if (!rows.length) throw new RoomError("ROOM_NOT_FOUND", "That room does not exist.");
  const mine = rows.find((r) => r.guestId === guestId);
  if (!mine) throw new RoomError("NOT_A_MEMBER", "You do not hold a seat in this room.");

  const now = Date.now();
  if (now - mine.lastSeenAt.getTime() > HEARTBEAT_MS) {
    await heartbeat(mine.roomId, guestId);
    mine.lastSeenAt = new Date(now);
  }
  const online = (side: Side) => rows.some((r) => r.side === side && now - r.lastSeenAt.getTime() < PRESENCE_TTL_MS);
  const presence = { white: online("white"), black: online("black") };
  const rematch = `${Number(mine.rematchWhite)}${Number(mine.rematchBlack)}${mine.nextCode ? 1 : 0}`;
  if (since.sig === signatureOf(mine.version, mine.chatSeq, rematch, presence)) return null;

  const room = (await readRoom(db, code))!;
  const view = await buildView(db, room, guestId);
  const chat =
    since.chat < room.chatSeq ? await chatAfter(room.id, Math.max(since.chat, room.chatSeq - CHAT_PAGE)) : [];
  const sig = signatureOf(
    view.game!.version,
    room.chatSeq,
    `${Number(room.rematchWhite)}${Number(room.rematchBlack)}${room.nextCode ? 1 : 0}`,
    view.presence,
  );
  return { view, sig, chat };
}

/* ----------------------------------- chat ---------------------------------- */

export const CHAT_PAGE = 50;
const CHAT_PER_10S = 6;
const CLIENT_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;

const toMessage = (row: typeof chatMessages.$inferSelect): ChatMessage => ({
  seq: row.seq,
  side: row.side,
  clientId: row.clientId,
  body: row.body,
  at: row.createdAt.toISOString(),
});

async function chatAfter(roomId: string, after: number): Promise<ChatMessage[]> {
  const rows = await db
    .select()
    .from(chatMessages)
    .where(and(eq(chatMessages.roomId, roomId), gt(chatMessages.seq, after)))
    .orderBy(asc(chatMessages.seq))
    .limit(CHAT_PAGE);
  return rows.map(toMessage);
}

async function memberOf(code: string, guestId: string) {
  const room = await readRoom(db, code);
  if (!room) throw new RoomError("ROOM_NOT_FOUND", "That room does not exist.");
  return { room, seat: await requireSeat(db, room.id, guestId) };
}

/** Older messages, newest page first, for scrolling back. */
export async function chatBefore(code: string, guestId: string, before: number): Promise<ChatMessage[]> {
  const { room } = await memberOf(code, guestId);
  return chatAfter(room.id, Math.max(0, before - CHAT_PAGE - 1)).then((list) => list.filter((m) => m.seq < before));
}

/** Plain text only. The sender is always the authenticated seat. Retries with the same clientId are harmless. */
export async function sendChat(code: string, guestId: string, clientId: unknown, body: unknown): Promise<ChatMessage> {
  const { room, seat } = await memberOf(code, guestId);
  if (typeof clientId !== "string" || !CLIENT_ID_RE.test(clientId)) {
    throw new RoomError("BAD_REQUEST", "A message needs a unique id.");
  }
  // Strip control and bidirectional-override characters; keep newlines and all scripts.
  const text = typeof body === "string" ? body.replace(/[\u0000-\u0009\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, "").trim() : "";
  if (!text || [...text].length > CHAT_MAX) {
    throw new RoomError("BAD_REQUEST", `A message must hold 1 to ${CHAT_MAX} characters.`);
  }
  return db.transaction(async (tx) => {
    // The room row lock orders sequence numbers without touching the move lock.
    await tx.select({ id: rooms.id }).from(rooms).where(eq(rooms.id, room.id)).for("update");
    const prior = await tx
      .select()
      .from(chatMessages)
      .where(and(eq(chatMessages.roomId, room.id), eq(chatMessages.side, seat.side), eq(chatMessages.clientId, clientId)))
      .limit(1);
    if (prior[0]) {
      if (prior[0].body !== text) throw new RoomError("BAD_REQUEST", "That message id was already used.");
      return toMessage(prior[0]);
    }
    const recent = await tx
      .select({ n: sql<number>`count(*)::int` })
      .from(chatMessages)
      .where(
        and(eq(chatMessages.roomId, room.id), eq(chatMessages.side, seat.side), gt(chatMessages.createdAt, new Date(Date.now() - 10_000))),
      );
    if ((recent[0]?.n ?? 0) >= CHAT_PER_10S) throw new RoomError("RATE_LIMITED", "Slow down a little.");
    const [next] = await tx
      .update(rooms)
      .set({ chatSeq: sql`${rooms.chatSeq} + 1`, lastActivityAt: new Date() })
      .where(eq(rooms.id, room.id))
      .returning({ seq: rooms.chatSeq });
    const [row] = await tx
      .insert(chatMessages)
      .values({ roomId: room.id, seq: next!.seq, side: seat.side, clientId, body: text })
      .returning();
    return toMessage(row!);
  });
}

/* --------------------------------- rematch --------------------------------- */

/**
 * Both seats must agree. The finished game is left untouched; the rematch is a
 * new private room with the same two guests and exchanged colours.
 */
export async function rematchAction(code: string, guestId: string, action: "offer" | "withdraw"): Promise<PlayerView> {
  return db.transaction(async (tx) => {
    await lockRoom(tx, code);
    const room = await readRoom(tx, code);
    if (!room) throw new RoomError("ROOM_NOT_FOUND", "That room does not exist.");
    const seat = await requireSeat(tx, room.id, guestId);
    const game = (await tx.select().from(games).where(eq(games.roomId, room.id)).limit(1))[0]!;
    if (game.status !== "finished") throw new RoomError("GAME_NOT_ACTIVE", "The game is still being played.");
    if (room.nextCode) return buildView(tx, room, guestId);

    const vote = action === "offer";
    const white = seat.side === "white" ? vote : room.rematchWhite;
    const black = seat.side === "black" ? vote : room.rematchBlack;
    let nextCode: string | null = null;
    const now = new Date();
    if (white && black) {
      nextCode = newRoomCode();
      const next = (await tx.insert(rooms).values({ code: nextCode }).returning())[0]!;
      const core = startingCore();
      await tx.insert(games).values({
        roomId: next.id,
        status: "active",
        turn: core.turn,
        fen: core.fen,
        moves: [],
        version: 1,
        startedAt: now,
      });
      const old = await tx.select().from(seats).where(eq(seats.roomId, room.id));
      await tx.insert(seats).values(
        old.map((s) => ({
          roomId: next.id,
          guestId: s.guestId,
          side: (s.side === "white" ? "black" : "white") as Side,
          lastSeenAt: s.lastSeenAt,
        })),
      );
    }
    const [updated] = await tx
      .update(rooms)
      .set({ rematchWhite: white, rematchBlack: black, nextCode, lastActivityAt: now })
      .where(eq(rooms.id, room.id))
      .returning();
    return buildView(tx, updated!, guestId);
  });
}

interface LoggedMove {
  requestId: string;
  side: Side;
  fromSquare: string;
  toSquare: string;
  promotion: string | null;
}

function loggable(request: Partial<MoveRequestInput>, side: Side): LoggedMove | null {
  if (typeof request.requestId !== "string" || !REQUEST_ID_RE.test(request.requestId)) return null;
  return {
    requestId: request.requestId,
    side,
    fromSquare: typeof request.from === "string" ? request.from.slice(0, 8) : "",
    toSquare: typeof request.to === "string" ? request.to.slice(0, 8) : "",
    promotion: typeof request.promotion === "string" ? request.promotion.slice(0, 1) : null,
  };
}

/**
 * The only way a move enters the game. Duplicate request ids replay the stored
 * outcome, stale versions are refused with the current state attached, and the
 * move itself is validated by chess.js inside the room lock.
 */
export async function submitMove(
  code: string,
  guestId: string,
  request: MoveRequestInput,
): Promise<MoveResponse> {
  return db.transaction(async (tx) => {
    await lockRoom(tx, code);
    const room = await readRoom(tx, code);
    if (!room) {
      return {
        accepted: false,
        reason: { code: "ROOM_NOT_FOUND", message: "That room does not exist." },
        view: null,
      } satisfies MoveResponse;
    }
    const seatRows = await tx.select().from(seats).where(eq(seats.roomId, room.id));
    const mine = seatRows.find((s) => s.guestId === guestId);
    if (!mine) {
      return {
        accepted: false,
        reason: { code: "FORBIDDEN", message: "You are not a player in this room." },
        view: await buildView(tx, room, guestId),
      } satisfies MoveResponse;
    }
    const gameRow = (await tx.select().from(games).where(eq(games.roomId, room.id)).limit(1))[0]!;
    const log = loggable(request, mine.side);

    if (log) {
      const prior = await tx
        .select()
        .from(moveRequests)
        .where(and(eq(moveRequests.roomId, room.id), eq(moveRequests.requestId, log.requestId)))
        .limit(1);
      if (prior[0]) {
        const view = await buildView(tx, room, guestId);
        const p = prior[0];
        if (p.guestId !== guestId || p.fromSquare !== log.fromSquare || p.toSquare !== log.toSquare || p.promotion !== log.promotion) {
          return {
            accepted: false,
            reason: { code: "REQUEST_ID_REUSED", message: "That request id belongs to a different move." },
            view,
          } satisfies MoveResponse;
        }
        return prior[0].accepted
          ? ({ accepted: true, view } satisfies MoveResponse)
          : ({
              accepted: false,
              reason: {
                code: prior[0].error ?? "ILLEGAL_MOVE",
                message: "That move request was already refused.",
              },
              view,
            } satisfies MoveResponse);
      }
    }

    const core = toCore(gameRow);
    const outcome = applyMoveRequest(core, mine.side, request);
    const now = new Date();

    if (!outcome.ok) {
      if (log) {
        await tx.insert(moveRequests).values({
          roomId: room.id,
          guestId,
          requestId: log.requestId,
          side: log.side,
          fromSquare: log.fromSquare,
          toSquare: log.toSquare,
          promotion: log.promotion,
          accepted: false,
          error: outcome.reason.code,
          version: core.version,
        });
      }
      return {
        accepted: false,
        reason: outcome.reason,
        view: await buildView(tx, room, guestId),
      } satisfies MoveResponse;
    }

    const patch = outcome.patch;
    await tx
      .update(games)
      .set({
        ...patch,
        updatedAt: now,
        ...(patch.status === "finished" ? { finishedAt: now } : {}),
      })
      .where(eq(games.roomId, room.id));
    if (log) {
      await tx.insert(moveRequests).values({
        roomId: room.id,
        guestId,
        requestId: log.requestId,
        side: log.side,
        fromSquare: log.fromSquare,
        toSquare: log.toSquare,
        promotion: log.promotion,
        accepted: true,
        version: patch.version ?? core.version,
      });
    }
    await tx.update(seats).set({ lastSeenAt: now }).where(eq(seats.id, mine.id));
    await tx.update(rooms).set({ lastActivityAt: now }).where(eq(rooms.id, room.id));
    return { accepted: true, view: await buildView(tx, room, guestId) } satisfies MoveResponse;
  });
}

export async function resignGame(code: string, guestId: string): Promise<MoveResponse> {
  return db.transaction(async (tx) => {
    await lockRoom(tx, code);
    const room = await readRoom(tx, code);
    if (!room) {
      return {
        accepted: false,
        reason: { code: "ROOM_NOT_FOUND", message: "That room does not exist." },
        view: null,
      } satisfies MoveResponse;
    }
    const seat = await requireSeat(tx, room.id, guestId);
    const gameRow = (await tx.select().from(games).where(eq(games.roomId, room.id)).limit(1))[0]!;
    const patch = resignPatch(toCore(gameRow), seat.side);
    if (isErrorPatch(patch)) {
      return { accepted: false, reason: patch.error, view: await buildView(tx, room, guestId) };
    }
    const now = new Date();
    await tx
      .update(games)
      .set({ ...patch, updatedAt: now, finishedAt: now })
      .where(eq(games.roomId, room.id));
    await tx.update(rooms).set({ lastActivityAt: now }).where(eq(rooms.id, room.id));
    return { accepted: true, view: await buildView(tx, room, guestId) };
  });
}

export async function drawAction(
  code: string,
  guestId: string,
  action: "offer" | "accept" | "decline",
): Promise<MoveResponse> {
  return db.transaction(async (tx) => {
    await lockRoom(tx, code);
    const room = await readRoom(tx, code);
    if (!room) {
      return {
        accepted: false,
        reason: { code: "ROOM_NOT_FOUND", message: "That room does not exist." },
        view: null,
      } satisfies MoveResponse;
    }
    const seat = await requireSeat(tx, room.id, guestId);
    const gameRow = (await tx.select().from(games).where(eq(games.roomId, room.id)).limit(1))[0]!;
    const core = toCore(gameRow);
    const patch =
      action === "offer"
        ? drawOfferPatch(core, seat.side)
        : action === "accept"
          ? drawAcceptPatch(core, seat.side)
          : drawDeclinePatch(core, seat.side);
    if (isErrorPatch(patch)) {
      return { accepted: false, reason: patch.error, view: await buildView(tx, room, guestId) };
    }
    const now = new Date();
    await tx
      .update(games)
      .set({ ...patch, updatedAt: now, ...(patch.status === "finished" ? { finishedAt: now } : {}) })
      .where(eq(games.roomId, room.id));
    await tx.update(rooms).set({ lastActivityAt: now }).where(eq(rooms.id, room.id));
    return { accepted: true, view: await buildView(tx, room, guestId) };
  });
}

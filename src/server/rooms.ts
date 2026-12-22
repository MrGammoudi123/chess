import { randomBytes } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { games, moveRequests, rooms, seats } from "@/db/schema";
import type {
  GameSnapshot,
  MoveRequestInput,
  MoveResponse,
  PlayerView,
  Presence,
  Side,
} from "@/lib/protocol";
import {
  applyMoveRequest,
  drawAcceptPatch,
  drawDeclinePatch,
  drawOfferPatch,
  isErrorPatch,
  replay,
  resignPatch,
  startingCore,
  type GameCore,
} from "./rules";

/**
 * Room and game service. Every mutation runs inside a transaction that first
 * takes a per-room advisory lock, so two concurrent requests for the same room
 * are serialised and the stored state can never advance twice on one version.
 */

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type RoomRow = typeof rooms.$inferSelect;
type GameRow = typeof games.$inferSelect;
type SeatRow = typeof seats.$inferSelect;

export const MAX_SEATS = 2;
/** A seat counts as "connected" while its heartbeat is fresher than this. */
export const PRESENCE_TTL_MS = 5_000;
const REQUEST_ID_RE = /^[A-Za-z0-9_-]{8,80}$/;

export type RoomErrorCode =
  | "ROOM_NOT_FOUND"
  | "NOT_A_MEMBER"
  | "FORBIDDEN"
  | "BAD_REQUEST"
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

/** `inCheck` is derived from the stored history so a FEN alone is never trusted. */
function snapshotOf(row: GameRow): GameSnapshot {
  let inCheck = false;
  try {
    inCheck = replay(row.moves).isCheck();
  } catch {
    inCheck = false;
  }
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

/** Read-only poll endpoint body; also acts as the caller's presence heartbeat. */
export async function viewRoom(code: string, guestId: string): Promise<PlayerView> {
  return db.transaction(async (tx) => {
    const room = await readRoom(tx, code);
    if (!room) throw new RoomError("ROOM_NOT_FOUND", "That room does not exist.");
    const now = new Date();
    const rows = await tx
      .select()
      .from(seats)
      .where(and(eq(seats.roomId, room.id), eq(seats.guestId, guestId)))
      .limit(1);
    if (rows[0]) await tx.update(seats).set({ lastSeenAt: now }).where(eq(seats.id, rows[0].id));
    return buildView(tx, room, guestId);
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

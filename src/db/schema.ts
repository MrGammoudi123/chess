import { sql } from "drizzle-orm";
import {
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  primaryKey,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

/**
 * Anonymous guest identities. The browser holds a random secret in an HttpOnly
 * cookie; only a SHA-256 hash of that secret is ever stored here.
 */
export const guests = pgTable("guests", {
  id: uuid("id").primaryKey().defaultRandom(),
  tokenHash: text("token_hash").notNull().unique(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull().defaultNow(),
});

/** A private game room. `code` is the shareable capability: 128 bits of entropy. */
export const rooms = pgTable("rooms", {
  id: uuid("id").primaryKey().defaultRandom(),
  code: text("code").notNull().unique(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  lastActivityAt: timestamp("last_activity_at", { withTimezone: true }).notNull().defaultNow(),
  /** Highest chat sequence number in this room; also the chat change cursor. */
  chatSeq: integer("chat_seq").notNull().default(0),
  rematchWhite: boolean("rematch_white").notNull().default(false),
  rematchBlack: boolean("rematch_black").notNull().default(false),
  /** Room holding the rematch, once both players have agreed. */
  nextCode: text("next_code"),
}, (t) => [index("rooms_last_activity_idx").on(t.lastActivityAt)]);

/** Two seats per room, bound to a guest identity (not to a socket or a tab). */
export const seats = pgTable(
  "seats",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    roomId: uuid("room_id")
      .notNull()
      .references(() => rooms.id, { onDelete: "cascade" }),
    guestId: uuid("guest_id")
      .notNull()
      .references(() => guests.id, { onDelete: "cascade" }),
    side: text("side").$type<"white" | "black">().notNull(),
    joinedAt: timestamp("joined_at", { withTimezone: true }).notNull().defaultNow(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("seats_room_side_idx").on(t.roomId, t.side),
    uniqueIndex("seats_room_guest_idx").on(t.roomId, t.guestId),
    index("seats_guest_joined_idx").on(t.guestId, t.joinedAt),
  ],
);

/**
 * Authoritative game row: one per room. `moves` is the full SAN history and is
 * the source of truth for position, repetition and fifty-move state; `fen` is a
 * cached snapshot of that same history.
 */
export const games = pgTable("games", {
  roomId: uuid("room_id")
    .primaryKey()
    .references(() => rooms.id, { onDelete: "cascade" }),
  status: text("status").$type<"waiting" | "active" | "finished">().notNull().default("waiting"),
  result: text("result").$type<"1-0" | "0-1" | "1/2-1/2" | null>(),
  resultReason: text("result_reason"),
  turn: text("turn").$type<"w" | "b">().notNull().default("w"),
  fen: text("fen").notNull(),
  moves: jsonb("moves").$type<string[]>().notNull().default(sql`'[]'::jsonb`),
  lastMove: jsonb("last_move").$type<{
    from: string;
    to: string;
    san: string;
    color: "w" | "b";
    captured?: string;
    promotion?: string;
    flags: string;
  } | null>(),
  drawOfferBy: text("draw_offer_by").$type<"white" | "black" | null>(),
  version: integer("version").notNull().default(0),
  startedAt: timestamp("started_at", { withTimezone: true }),
  finishedAt: timestamp("finished_at", { withTimezone: true }),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * Every move request that reached the server, accepted or not. The unique
 * (room_id, request_id) index makes a retried request idempotent instead of a
 * second move.
 */
export const moveRequests = pgTable(
  "move_requests",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    roomId: uuid("room_id")
      .notNull()
      .references(() => rooms.id, { onDelete: "cascade" }),
    guestId: uuid("guest_id").notNull(),
    requestId: text("request_id").notNull(),
    side: text("side").$type<"white" | "black">().notNull(),
    fromSquare: text("from_square").notNull(),
    toSquare: text("to_square").notNull(),
    promotion: text("promotion"),
    accepted: boolean("accepted").notNull(),
    error: text("error"),
    version: integer("version").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("move_requests_room_request_idx").on(t.roomId, t.requestId),
    index("move_requests_room_created_idx").on(t.roomId, t.createdAt),
  ],
);

/** Private correspondence between the two seats of one room. */
export const chatMessages = pgTable(
  "chat_messages",
  {
    roomId: uuid("room_id")
      .notNull()
      .references(() => rooms.id, { onDelete: "cascade" }),
    seq: integer("seq").notNull(),
    side: text("side").$type<"white" | "black">().notNull(),
    clientId: text("client_id").notNull(),
    body: text("body").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.roomId, t.seq] }),
    uniqueIndex("chat_messages_client_idx").on(t.roomId, t.side, t.clientId),
  ],
);

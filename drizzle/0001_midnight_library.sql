-- Additive and idempotent. Safe to run on the existing database; nothing is dropped or rewritten.
ALTER TABLE rooms ADD COLUMN IF NOT EXISTS chat_seq integer NOT NULL DEFAULT 0;
ALTER TABLE rooms ADD COLUMN IF NOT EXISTS rematch_white boolean NOT NULL DEFAULT false;
ALTER TABLE rooms ADD COLUMN IF NOT EXISTS rematch_black boolean NOT NULL DEFAULT false;
ALTER TABLE rooms ADD COLUMN IF NOT EXISTS next_code text;
CREATE INDEX IF NOT EXISTS rooms_last_activity_idx ON rooms (last_activity_at);
CREATE INDEX IF NOT EXISTS seats_guest_joined_idx ON seats (guest_id, joined_at);
CREATE TABLE IF NOT EXISTS chat_messages (
  room_id uuid NOT NULL,
  seq integer NOT NULL,
  side text NOT NULL,
  client_id text NOT NULL,
  body text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chat_messages_room_id_seq_pk PRIMARY KEY (room_id, seq),
  CONSTRAINT chat_messages_room_id_rooms_id_fk FOREIGN KEY (room_id) REFERENCES rooms (id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS chat_messages_client_idx ON chat_messages (room_id, side, client_id);

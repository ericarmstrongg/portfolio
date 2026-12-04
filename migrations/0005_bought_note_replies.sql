-- Additive only: every existing row keeps what it has.

-- "What I got": an optional note on a tick, so nobody else buys the same thing. Read by everybody except the
-- person it's for (and, for a couple's book, either partner) — and never with the giver's name, which would
-- say who has whom. Existing ticks read as '' (no note).
ALTER TABLE bought ADD COLUMN note TEXT NOT NULL DEFAULT '';

-- Replies under a hint. Read by exactly the people who can read the hint: everybody but its subject.
CREATE TABLE hint_replies (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  hint_id    INTEGER NOT NULL,
  author_id  TEXT NOT NULL,
  text       TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX hint_replies_hint ON hint_replies (hint_id);

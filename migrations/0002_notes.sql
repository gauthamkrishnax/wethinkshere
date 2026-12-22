CREATE TABLE notes (
  id TEXT PRIMARY KEY,
  text TEXT NOT NULL CHECK (length(text) BETWEEN 1 AND 280 AND length(trim(text)) > 0),
  created_at INTEGER NOT NULL
);
CREATE INDEX notes_wall ON notes(created_at DESC, id DESC);

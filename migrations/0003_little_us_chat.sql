CREATE TABLE little_us_profile (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  text TEXT NOT NULL CHECK (length(trim(text)) > 0),
  updated_at INTEGER NOT NULL
);

CREATE TABLE little_us_chats (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL,
  summary TEXT NOT NULL,
  messages TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX little_us_chats_history ON little_us_chats(created_at DESC, id DESC);

CREATE TABLE little_us_generation (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  lock_token TEXT,
  locked_until INTEGER
);
INSERT INTO little_us_generation (id) VALUES (1);

-- One row per device that turned on notifications. Rows are tied to the
-- session that created them so logout, expiry, and password rotation stop delivery.
CREATE TABLE push_subscriptions (
  endpoint TEXT PRIMARY KEY,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  session_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX push_subscriptions_session ON push_subscriptions(session_hash);

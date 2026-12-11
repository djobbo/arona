CREATE TABLE IF NOT EXISTS arona_message_sessions (
  id TEXT PRIMARY KEY,
  version INTEGER NOT NULL,
  status TEXT NOT NULL,
  component TEXT NOT NULL,
  build TEXT NOT NULL,
  props TEXT NOT NULL,
  state TEXT,
  message_id TEXT,
  channel_id TEXT,
  guild_id TEXT,
  ephemeral INTEGER NOT NULL,
  created_at DOUBLE PRECISION NOT NULL,
  updated_at DOUBLE PRECISION NOT NULL,
  expires_at DOUBLE PRECISION,
  last_interaction_id TEXT
);

CREATE INDEX IF NOT EXISTS arona_message_sessions_message
  ON arona_message_sessions (message_id);

CREATE INDEX IF NOT EXISTS arona_message_sessions_active
  ON arona_message_sessions (status, expires_at);

ALTER TABLE arona_message_sessions ADD COLUMN IF NOT EXISTS lease_owner TEXT;
ALTER TABLE arona_message_sessions ADD COLUMN IF NOT EXISTS lease_until DOUBLE PRECISION;

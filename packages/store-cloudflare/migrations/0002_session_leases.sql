ALTER TABLE arona_message_sessions ADD COLUMN lease_owner TEXT;
ALTER TABLE arona_message_sessions ADD COLUMN lease_until INTEGER;

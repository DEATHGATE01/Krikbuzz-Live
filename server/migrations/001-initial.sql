CREATE TABLE IF NOT EXISTS users (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  email text NOT NULL UNIQUE,
  name text,
  password_hash text NOT NULL,
  role text NOT NULL DEFAULT 'fan' CHECK (role IN ('fan', 'admin'))
);
-- Keep old display names for existing rows without requiring them for signup.
ALTER TABLE users ALTER COLUMN name DROP NOT NULL;
ALTER TABLE users ADD COLUMN IF NOT EXISTS password_nfc boolean NOT NULL DEFAULT FALSE;
ALTER TABLE users ADD COLUMN IF NOT EXISTS username text CHECK (username ~ '^[a-z0-9][a-z0-9_]{2,29}$');
UPDATE users SET username = 'fan_' || id::text WHERE username IS NULL;
ALTER TABLE users ALTER COLUMN username SET DEFAULT ('fan_' || left(replace(gen_random_uuid()::text, '-', ''), 24));
ALTER TABLE users ALTER COLUMN username SET NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS users_username_key ON users (username);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash text PRIMARY KEY,
  user_id integer NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_expiry_idx ON sessions (expires_at);

CREATE TABLE IF NOT EXISTS matches (id text PRIMARY KEY, home text NOT NULL, away text NOT NULL);
CREATE TABLE IF NOT EXISTS balls (
  match_id text REFERENCES matches (id),
  seq integer CHECK (seq > 0),
  innings integer NOT NULL CHECK (innings > 0),
  runs integer NOT NULL CHECK (runs >= 0),
  legal boolean NOT NULL,
  wicket boolean NOT NULL,
  label text NOT NULL,
  commentary text NOT NULL,
  PRIMARY KEY (match_id, seq)
);
ALTER TABLE balls ADD COLUMN IF NOT EXISTS batter text;
ALTER TABLE balls ADD COLUMN IF NOT EXISTS batter_runs integer;
ALTER TABLE balls ADD COLUMN IF NOT EXISTS extras integer CHECK (
  (batter IS NULL AND batter_runs IS NULL AND extras IS NULL) OR
  (batter IS NOT NULL AND batter_runs IS NOT NULL AND extras IS NOT NULL AND batter_runs >= 0 AND extras >= 0 AND batter_runs + extras = runs)
);
CREATE INDEX IF NOT EXISTS balls_match_innings_seq_idx ON balls (match_id, innings, seq);
ALTER TABLE balls ADD COLUMN IF NOT EXISTS ai_commentary text;
ALTER TABLE balls ADD COLUMN IF NOT EXISTS commentary_next_at timestamptz;
ALTER TABLE balls ADD COLUMN IF NOT EXISTS commentary_attempts integer NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS balls_commentary_pending_idx ON balls (match_id, commentary_next_at, seq) WHERE commentary_next_at IS NOT NULL;
INSERT INTO matches VALUES ('demo', 'Mumbai', 'Bengaluru') ON CONFLICT DO NOTHING;

CREATE TABLE IF NOT EXISTS predictions (
  match_id text REFERENCES matches (id),
  innings integer CHECK (innings > 0),
  over_number integer CHECK (over_number BETWEEN 1 AND 20),
  user_id integer REFERENCES users (id) ON DELETE CASCADE,
  bucket text NOT NULL CHECK (bucket IN ('0-5', '6-10', '11+')),
  points integer CHECK (points IN (0, 3, 10)),
  PRIMARY KEY (match_id, innings, over_number, user_id)
);

CREATE TABLE IF NOT EXISTS chat_messages (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  match_id text NOT NULL REFERENCES matches(id),
  user_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  text text NOT NULL CHECK (char_length(text) BETWEEN 1 AND 500),
  created_at timestamptz NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS chat_messages_match_id_idx ON chat_messages (match_id, id);
CREATE TABLE IF NOT EXISTS chat_attempts (
  match_id text REFERENCES matches(id),
  user_id integer REFERENCES users(id) ON DELETE CASCADE,
  attempts timestamptz[] NOT NULL,
  PRIMARY KEY (match_id, user_id)
);

CREATE TABLE IF NOT EXISTS watch_rooms (
  id uuid DEFAULT gen_random_uuid() PRIMARY KEY,
  match_id text NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  owner_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 40)
);
CREATE TABLE IF NOT EXISTS watch_room_members (
  room_id uuid REFERENCES watch_rooms(id) ON DELETE CASCADE,
  user_id integer REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (room_id, user_id)
);
CREATE INDEX IF NOT EXISTS watch_room_members_user_idx ON watch_room_members (user_id, room_id);
CREATE TABLE IF NOT EXISTS watch_room_invites (
  digest text PRIMARY KEY,
  room_id uuid NOT NULL REFERENCES watch_rooms(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS watch_room_invites_room_idx ON watch_room_invites (room_id);
CREATE TABLE IF NOT EXISTS watch_room_messages (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  room_id uuid NOT NULL REFERENCES watch_rooms(id) ON DELETE CASCADE,
  user_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  text text NOT NULL CHECK (char_length(text) BETWEEN 1 AND 500),
  created_at timestamptz NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS watch_room_messages_room_idx ON watch_room_messages (room_id, id);

CREATE TABLE IF NOT EXISTS match_reactions (
  match_id text NOT NULL,
  seq integer NOT NULL,
  user_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  reaction text NOT NULL CHECK (reaction IN ('cheer', 'fire', 'clap', 'tense')),
  PRIMARY KEY (match_id, seq, user_id),
  FOREIGN KEY (match_id, seq) REFERENCES balls(match_id, seq) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS match_breaks (
  match_id text NOT NULL,
  seq integer NOT NULL,
  kind text NOT NULL CHECK (kind IN ('strategic', 'drinks', 'rain')),
  ends_at timestamptz NOT NULL,
  PRIMARY KEY (match_id, seq),
  FOREIGN KEY (match_id, seq) REFERENCES balls(match_id, seq) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS match_break_votes (
  match_id text NOT NULL,
  seq integer NOT NULL,
  user_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  option integer NOT NULL CHECK (option BETWEEN 0 AND 2),
  PRIMARY KEY (match_id, seq, user_id),
  FOREIGN KEY (match_id, seq) REFERENCES match_breaks(match_id, seq) ON DELETE CASCADE
);

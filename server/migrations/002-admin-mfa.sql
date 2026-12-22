CREATE TABLE admin_factors (
  user_id integer PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
  secret bytea NOT NULL,
  last_step integer,
  attempts integer NOT NULL DEFAULT 0,
  attempt_window timestamptz NOT NULL DEFAULT NOW()
);

ALTER TABLE sessions ADD COLUMN admin_verified boolean NOT NULL DEFAULT FALSE;
DELETE FROM sessions USING users WHERE users.id = sessions.user_id AND users.role = 'admin';

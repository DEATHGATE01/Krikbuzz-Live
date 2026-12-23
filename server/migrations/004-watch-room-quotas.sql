CREATE TABLE watch_room_quotas (
  user_id integer REFERENCES users(id) ON DELETE CASCADE,
  action text CHECK (action IN ('room', 'invite')),
  count integer NOT NULL CHECK (count > 0),
  resets_at timestamptz NOT NULL,
  PRIMARY KEY (user_id, action)
);

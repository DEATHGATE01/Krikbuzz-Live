CREATE TABLE signup_challenges (
  email text PRIMARY KEY,
  username text NOT NULL,
  password_hash text NOT NULL,
  token_hash text NOT NULL UNIQUE,
  code_digest bytea NOT NULL CHECK (octet_length(code_digest) = 32),
  sent_at timestamptz NOT NULL DEFAULT NOW(),
  expires_at timestamptz NOT NULL DEFAULT NOW() + INTERVAL '10 minutes',
  attempts integer NOT NULL DEFAULT 0
);

CREATE INDEX signup_challenges_expiry_idx ON signup_challenges (expires_at);

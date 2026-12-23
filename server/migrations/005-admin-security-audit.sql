CREATE TABLE admin_security_audit (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  recorded_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  action text NOT NULL CHECK (action IN ('admin_granted', 'admin_mfa_rotated')),
  target_id integer NOT NULL,
  operator_role name NOT NULL DEFAULT CURRENT_USER
);

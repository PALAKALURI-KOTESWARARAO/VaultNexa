-- Strict case-insensitive email uniqueness and brute-force lockout protection

CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email_lower
  ON users (LOWER(email));

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS failed_login_attempts INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS locked_until TIMESTAMPTZ;

ALTER TABLE audit_logs DROP CONSTRAINT IF EXISTS audit_logs_action_check;
ALTER TABLE audit_logs ADD CONSTRAINT audit_logs_action_check CHECK (
  action IN (
    'REGISTER',
    'LOGIN',
    'LOGIN_FAILED',
    'ACCOUNT_LOCKED',
    'LOGOUT',
    'PASSWORD_RESET_REQUEST',
    'PASSWORD_RESET',
    'UPLOAD',
    'SHARE',
    'REVOKE',
    'VIEW',
    'DOWNLOAD',
    'DELETE'
  )
);

-- Password reset tokens & audit actions for password recovery

CREATE TABLE IF NOT EXISTS password_reset_tokens (
  id UUID PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_password_reset_user
  ON password_reset_tokens(user_id);

-- Extend audit_logs action constraint to record password reset events
ALTER TABLE audit_logs DROP CONSTRAINT IF EXISTS audit_logs_action_check;
ALTER TABLE audit_logs ADD CONSTRAINT audit_logs_action_check CHECK (
  action IN (
    'REGISTER',
    'LOGIN',
    'LOGIN_FAILED',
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

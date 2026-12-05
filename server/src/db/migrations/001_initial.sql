-- VaultNexa Initial Schema & Security Constraints

CREATE TABLE IF NOT EXISTS schema_migrations (
  id TEXT PRIMARY KEY,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS users (
  id UUID PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'admin')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS sessions (
  id UUID PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ip_address TEXT,
  user_agent TEXT
);

CREATE INDEX IF NOT EXISTS idx_sessions_user_id ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_expires_at ON sessions(expires_at);

CREATE TABLE IF NOT EXISTS documents (
  id UUID PRIMARY KEY,
  owner_id UUID NOT NULL REFERENCES users(id),
  title TEXT NOT NULL,
  original_filename TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL CHECK (size_bytes > 0),
  sha256_hash TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  deleted_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_documents_owner_active
  ON documents(owner_id)
  WHERE deleted_at IS NULL;

CREATE TABLE IF NOT EXISTS document_blobs (
  document_id UUID PRIMARY KEY REFERENCES documents(id) ON DELETE CASCADE,
  content BYTEA NOT NULL
);

CREATE TABLE IF NOT EXISTS document_shares (
  id UUID PRIMARY KEY,
  document_id UUID NOT NULL REFERENCES documents(id),
  shared_with_user_id UUID NOT NULL REFERENCES users(id),
  granted_by_user_id UUID NOT NULL REFERENCES users(id),
  permission TEXT NOT NULL CHECK (permission IN ('view', 'download')),
  share_token TEXT NOT NULL UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  revoked_at TIMESTAMPTZ,
  revoked_by_user_id UUID REFERENCES users(id)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_active_document_share
  ON document_shares(document_id, shared_with_user_id)
  WHERE revoked_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_shares_recipient_active
  ON document_shares(shared_with_user_id)
  WHERE revoked_at IS NULL;

CREATE TABLE IF NOT EXISTS audit_logs (
  seq BIGSERIAL PRIMARY KEY,
  id UUID NOT NULL UNIQUE,
  actor_id UUID REFERENCES users(id),
  actor_email TEXT NOT NULL,
  action TEXT NOT NULL CHECK (
    action IN (
      'REGISTER',
      'LOGIN',
      'LOGIN_FAILED',
      'LOGOUT',
      'UPLOAD',
      'SHARE',
      'REVOKE',
      'VIEW',
      'DOWNLOAD',
      'DELETE'
    )
  ),
  document_id UUID,
  document_title TEXT,
  target_user_id UUID REFERENCES users(id),
  target_email TEXT,
  details JSONB NOT NULL DEFAULT '{}'::jsonb,
  prev_hash TEXT NOT NULL,
  entry_hash TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_audit_logs_document_seq ON audit_logs(document_id, seq DESC);
CREATE INDEX IF NOT EXISTS idx_audit_logs_actor_seq ON audit_logs(actor_id, seq DESC);

-- Enforce append-only semantics directly at the PostgreSQL layer (G5)
CREATE OR REPLACE FUNCTION prevent_audit_log_mutation()
RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION 'audit_logs is append-only: % operations are forbidden', TG_OP;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_audit_logs_immutable ON audit_logs;
CREATE TRIGGER trg_audit_logs_immutable
  BEFORE UPDATE OR DELETE ON audit_logs
  FOR EACH ROW
  EXECUTE FUNCTION prevent_audit_log_mutation();

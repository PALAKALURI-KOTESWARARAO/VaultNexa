-- Document collaboration messages scoped to authorized viewers & owners

CREATE TABLE IF NOT EXISTS document_messages (
  seq BIGSERIAL PRIMARY KEY,
  id UUID NOT NULL UNIQUE,
  document_id UUID NOT NULL REFERENCES documents(id),
  sender_id UUID NOT NULL REFERENCES users(id),
  body TEXT NOT NULL CHECK (char_length(trim(body)) > 0 AND char_length(body) <= 2000),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_document_messages_doc_seq
  ON document_messages(document_id, seq DESC);

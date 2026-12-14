BEGIN;
CREATE TABLE IF NOT EXISTS document_drafts (
 owner_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 doc_id uuid NOT NULL,
 base_version integer NOT NULL,
 seq integer NOT NULL DEFAULT 1,
 kind text NOT NULL,
 content jsonb NOT NULL,
 visibility text NOT NULL,
 updated_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(owner_id,doc_id)
);
CREATE TABLE IF NOT EXISTS document_uploads (
 id uuid PRIMARY KEY, owner_id uuid NOT NULL REFERENCES users(id),
 doc_id uuid NOT NULL, kind text NOT NULL, metadata jsonb NOT NULL,
 touched_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS document_uploads_owner ON document_uploads(owner_id,doc_id);
CREATE INDEX IF NOT EXISTS document_uploads_expiry ON document_uploads(touched_at);
COMMIT;

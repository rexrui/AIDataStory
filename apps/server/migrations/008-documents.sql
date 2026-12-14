BEGIN;
-- Never reuse a token, even after deleting the row. Start beyond legacy int4 tokens.
CREATE SEQUENCE IF NOT EXISTS document_drafts_seq_seq AS bigint START WITH 2147483648;
CREATE TABLE IF NOT EXISTS document_drafts (
 owner_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 doc_id uuid NOT NULL,
 base_version integer NOT NULL,
 seq bigint NOT NULL DEFAULT nextval('document_drafts_seq_seq'),
 kind text NOT NULL,
 content jsonb NOT NULL,
 visibility text NOT NULL,
 updated_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(owner_id,doc_id)
);
DO $$
BEGIN
 IF EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid='document_drafts'::regclass AND attname='seq' AND atttypid='integer'::regtype) THEN
  ALTER TABLE document_drafts ALTER COLUMN seq TYPE bigint,
   ALTER COLUMN seq SET DEFAULT nextval('document_drafts_seq_seq');
 END IF;
END $$;
ALTER SEQUENCE document_drafts_seq_seq OWNED BY document_drafts.seq;
CREATE TABLE IF NOT EXISTS document_uploads (
 id uuid PRIMARY KEY, owner_id uuid NOT NULL REFERENCES users(id),
 doc_id uuid NOT NULL, kind text NOT NULL, metadata jsonb NOT NULL,
 touched_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS document_uploads_owner ON document_uploads(owner_id,doc_id);
CREATE INDEX IF NOT EXISTS document_uploads_expiry ON document_uploads(touched_at);
COMMIT;

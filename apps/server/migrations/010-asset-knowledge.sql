BEGIN;
-- Run only after backup. Lock every legacy table before checking any of them.
DO $$
DECLARE legacy text; occupied boolean;
BEGIN
 FOREACH legacy IN ARRAY ARRAY['knowledge_nodes','knowledge_pins','knowledge_edges'] LOOP
  IF to_regclass(legacy) IS NOT NULL THEN
   EXECUTE format('LOCK TABLE %I IN ACCESS EXCLUSIVE MODE',legacy);
  END IF;
 END LOOP;
 FOREACH legacy IN ARRAY ARRAY['knowledge_nodes','knowledge_pins','knowledge_edges'] LOOP
  IF to_regclass(legacy) IS NOT NULL THEN
   EXECUTE format('SELECT EXISTS(SELECT FROM %I)',legacy) INTO occupied;
   IF occupied THEN RAISE EXCEPTION 'Non-empty legacy knowledge table: %',legacy; END IF;
  END IF;
 END LOOP;
END $$;
DROP TABLE IF EXISTS knowledge_pins,knowledge_edges,knowledge_nodes;
CREATE TABLE IF NOT EXISTS knowledge_files(
 asset_id uuid REFERENCES assets(id) ON DELETE CASCADE, file_id uuid,
 body text NOT NULL, truncated boolean NOT NULL, PRIMARY KEY(asset_id,file_id)
);
CREATE TABLE IF NOT EXISTS asset_documents(
 id uuid PRIMARY KEY, asset_id uuid NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
 parent uuid, title text NOT NULL, body text NOT NULL DEFAULT '', html text NOT NULL DEFAULT '',
 shared boolean NOT NULL DEFAULT false, refs text[] NOT NULL DEFAULT '{}',
 version integer NOT NULL DEFAULT 1, updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(asset_id,id), FOREIGN KEY(asset_id,parent) REFERENCES asset_documents(asset_id,id),
 CHECK(id<>parent)
);
CREATE INDEX IF NOT EXISTS asset_document_parent ON asset_documents(asset_id,parent);
CREATE TABLE IF NOT EXISTS asset_links(
 owner_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 src text NOT NULL, dst text NOT NULL,
 kind text NOT NULL CHECK(kind IN ('ref','depends','calls','contains','derived','alternative','collaborates')),
 shared boolean NOT NULL DEFAULT false,
 PRIMARY KEY(src,dst,kind), CHECK(src<>dst)
);
CREATE INDEX IF NOT EXISTS asset_link_back ON asset_links(dst);
COMMIT;

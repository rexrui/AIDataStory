BEGIN;
CREATE TABLE IF NOT EXISTS knowledge_nodes(
 id uuid PRIMARY KEY, owner_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 parent uuid, kind text NOT NULL CHECK(kind IN ('book','folder','note')),
 title text NOT NULL, body text NOT NULL DEFAULT '', html text NOT NULL DEFAULT '',
 version integer NOT NULL DEFAULT 1, updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(owner_id,id), FOREIGN KEY(owner_id,parent) REFERENCES knowledge_nodes(owner_id,id),
 CHECK ((kind='book')=(parent IS NULL)), CHECK (id<>parent)
);
CREATE INDEX IF NOT EXISTS knowledge_by_parent ON knowledge_nodes(owner_id,parent);
CREATE TABLE IF NOT EXISTS knowledge_pins(
 owner_id uuid NOT NULL, parent uuid NOT NULL, asset_id uuid NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
 PRIMARY KEY(owner_id,parent,asset_id), FOREIGN KEY(owner_id,parent) REFERENCES knowledge_nodes(owner_id,id)
);
CREATE TABLE IF NOT EXISTS knowledge_edges(
 owner_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE, src text NOT NULL, dst text NOT NULL,
 kind text NOT NULL CHECK(kind IN ('depends','ref','calls','inline')),
 shared boolean NOT NULL DEFAULT false,
 PRIMARY KEY(owner_id,src,dst,kind), CHECK (src<>dst),
 CHECK(NOT shared OR (src LIKE 'a:%' AND dst LIKE 'a:%'))
);
CREATE INDEX IF NOT EXISTS knowledge_back ON knowledge_edges(dst);
CREATE INDEX IF NOT EXISTS knowledge_forward ON knowledge_edges(src);
CREATE TABLE IF NOT EXISTS knowledge_files(
 asset_id uuid REFERENCES assets(id) ON DELETE CASCADE, file_id uuid,
 body text NOT NULL, truncated boolean NOT NULL, PRIMARY KEY(asset_id,file_id)
);
COMMIT;

BEGIN;
CREATE TABLE IF NOT EXISTS topics (
 id text PRIMARY KEY, name text NOT NULL, slot integer NOT NULL UNIQUE CHECK(slot BETWEEN 0 AND 19)
);
CREATE UNIQUE INDEX IF NOT EXISTS topics_name_ci ON topics(lower(name));
INSERT INTO topics(id,name,slot) VALUES ('knowledge','知识管理',0),('content','内容创作',1),('office','办公效率',2),('marketing','智能营销',3),('finance','智能财务',4)
ON CONFLICT DO NOTHING;
ALTER TABLE assets ADD COLUMN IF NOT EXISTS published_topic_id text REFERENCES topics(id) ON DELETE RESTRICT;
UPDATE assets a SET published_topic_id=t.id FROM asset_revisions r,topics t
WHERE a.published_revision_id=r.id AND r.content->>'topic'=t.id AND a.hidden_at IS NULL AND a.deleted_at IS NULL AND a.published_topic_id IS NULL;
CREATE INDEX IF NOT EXISTS assets_published_topic ON assets(published_topic_id) WHERE published_topic_id IS NOT NULL;
COMMIT;

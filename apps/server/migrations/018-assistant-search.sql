BEGIN;
-- Only derive search keys from titles. A matching revision still needs an
-- authorized, current asset and a literal substring match.
CREATE OR REPLACE FUNCTION ads_title_pairs(value text) RETURNS text[]
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$
 SELECT ARRAY(SELECT DISTINCT substr(lower(value),i,2)
              FROM generate_series(1,char_length(lower(value))-1) AS i);
$$;
CREATE INDEX IF NOT EXISTS assistant_title_pairs ON asset_revisions
 USING gin (ads_title_pairs(content->>'title'));

-- Keep the pending set small instead of scanning every revision on each save.
CREATE TABLE IF NOT EXISTS duplicate_pending(
 revision uuid PRIMARY KEY REFERENCES asset_revisions(id) ON DELETE CASCADE
);
CREATE OR REPLACE FUNCTION ads_pending_revision() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 INSERT INTO duplicate_pending(revision) VALUES (NEW.id) ON CONFLICT DO NOTHING;
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS ads_pending_insert ON asset_revisions;
CREATE TRIGGER ads_pending_insert AFTER INSERT ON asset_revisions
 FOR EACH ROW EXECUTE FUNCTION ads_pending_revision();
INSERT INTO duplicate_pending(revision)
SELECT r.id FROM asset_revisions r JOIN assets a ON a.id=r.asset_id
 LEFT JOIN duplicate_index d ON r.id=d.revision
 WHERE d.revision IS NULL AND r.id IN(a.working_revision_id,a.published_revision_id)
ON CONFLICT DO NOTHING;
INSERT INTO ads_schema_migrations(filename) VALUES ('018-assistant-search.sql') ON CONFLICT DO NOTHING;
COMMIT;

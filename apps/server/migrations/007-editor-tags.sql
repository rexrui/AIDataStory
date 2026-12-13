BEGIN;
CREATE TABLE IF NOT EXISTS editor_tags (key text PRIMARY KEY, name text NOT NULL, active boolean NOT NULL DEFAULT true);
INSERT INTO editor_tags(key,name)
SELECT lower(n),min(n) FROM (SELECT regexp_replace(trim(x),'[[:space:]]+',' ','g') n FROM assets a JOIN asset_revisions r ON r.id IN(a.working_revision_id,a.published_revision_id), lateral regexp_split_to_table(r.content->>'tags','[,，、]') x) s WHERE n<>'' GROUP BY lower(n) ON CONFLICT DO NOTHING;
CREATE OR REPLACE FUNCTION ads_register_saved_tags() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 INSERT INTO editor_tags(key,name) SELECT lower(n),min(n) FROM (SELECT regexp_replace(trim(x),'[[:space:]]+',' ','g') n FROM regexp_split_to_table(NEW.content->>'tags','[,，、]') x) s WHERE n<>'' GROUP BY lower(n) ON CONFLICT DO NOTHING;
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS ads_saved_tags ON asset_revisions;
CREATE TRIGGER ads_saved_tags AFTER INSERT ON asset_revisions FOR EACH ROW EXECUTE FUNCTION ads_register_saved_tags();
COMMIT;

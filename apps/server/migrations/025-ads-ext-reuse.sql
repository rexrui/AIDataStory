BEGIN;
CREATE TABLE "ads_ext_reuse" ("id" uuid PRIMARY KEY, "asset_id" uuid, "revision_id" uuid, "seq" integer, "kind" text, "payload" text, "created_at" timestamptz);
CREATE INDEX "ads_ext_reuse_idx0" ON "ads_ext_reuse" ("asset_id", "revision_id", "seq");
INSERT INTO ads_schema_migrations(filename) VALUES ('025-ads-ext-reuse.sql');
COMMIT;

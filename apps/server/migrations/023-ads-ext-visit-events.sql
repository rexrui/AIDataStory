BEGIN;
CREATE TABLE "ads_ext_visit_events" ("id" uuid PRIMARY KEY, "kind" text, "subject" text, "page" text, "created_at" timestamptz);
CREATE INDEX "ads_ext_visit_events_idx0" ON "ads_ext_visit_events" ("created_at");
CREATE INDEX "ads_ext_visit_events_idx1" ON "ads_ext_visit_events" ("kind", "subject", "created_at");
CREATE INDEX "ads_ext_visit_events_idx2" ON "ads_ext_visit_events" ("page", "created_at");
INSERT INTO ads_schema_migrations(filename) VALUES ('023-ads-ext-visit-events.sql');
COMMIT;

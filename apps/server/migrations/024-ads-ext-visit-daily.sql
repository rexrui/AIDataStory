BEGIN;
CREATE TABLE "ads_ext_visit_daily" ("id" uuid PRIMARY KEY, "visit_day" date, "scope" integer, "guests" integer, "users" integer, "views" integer, "partial" boolean);
CREATE INDEX "ads_ext_visit_daily_idx0" ON "ads_ext_visit_daily" ("visit_day", "scope");
INSERT INTO ads_schema_migrations(filename) VALUES ('024-ads-ext-visit-daily.sql');
COMMIT;

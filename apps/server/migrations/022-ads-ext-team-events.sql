BEGIN;
CREATE TABLE "ads_ext_team_events" ("id" uuid PRIMARY KEY, "seq" bigint, "kind" text, "actor_id" uuid, "team_id" uuid, "member_id" uuid, "asset_id" uuid, "revision_id" uuid, "membership_id" uuid, "team_name" text, "created_at" timestamptz);
CREATE INDEX "ads_ext_team_events_idx0" ON "ads_ext_team_events" ("seq");
CREATE INDEX "ads_ext_team_events_idx1" ON "ads_ext_team_events" ("member_id", "seq");
CREATE INDEX "ads_ext_team_events_idx2" ON "ads_ext_team_events" ("team_id", "seq");
CREATE INDEX "ads_ext_team_events_idx3" ON "ads_ext_team_events" ("asset_id", "seq");
INSERT INTO ads_schema_migrations(filename) VALUES ('022-ads-ext-team-events.sql');
COMMIT;

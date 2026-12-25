BEGIN;
CREATE TABLE user_admin_events (
 id uuid PRIMARY KEY,
 actor_id uuid NOT NULL REFERENCES users(id),
 target_id uuid NOT NULL REFERENCES users(id),
 action text NOT NULL CHECK (action IN ('promote','demote','disable','restore')),
 reason text NOT NULL CHECK (length(reason) BETWEEN 1 AND 80),
 previous_role text NOT NULL CHECK (previous_role IN ('admin','member')),
 resulting_role text NOT NULL CHECK (resulting_role IN ('admin','member')),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 CHECK (actor_id <> target_id)
);
CREATE INDEX user_admin_history ON user_admin_events(target_id,created_at DESC,id DESC);
CREATE TABLE user_admin_suspensions (
 user_id uuid PRIMARY KEY REFERENCES users(id),
 event_id uuid NOT NULL UNIQUE REFERENCES user_admin_events(id),
 disabled_at timestamptz NOT NULL
);
REVOKE ALL ON user_admin_events,user_admin_suspensions FROM PUBLIC;
INSERT INTO ads_schema_migrations(filename) VALUES ('021-user-admin.sql') ON CONFLICT DO NOTHING;
COMMIT;

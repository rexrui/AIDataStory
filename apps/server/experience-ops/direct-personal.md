# Personal direct apps on the platform pool

Choose this installation only on an unprovisioned database. The separate-login installation in direct.sql has its own control tables and cannot coexist. Neither mode is enabled automatically.

## Prepare and authorize

Drain all writes, take a verified backup and compare the complete role and object inventory. Run direct-personal.sql once as the installing DBA with stop-on-error. Do not create login roles, edit HBA, grant database rights or change defaults. The existing platform login aidatastory needs its ordinary platform permissions, no memberships, no database CREATE or TEMP, no CREATE on public or sociosync, and no access to ice_apps. Keep its existing pool of five connections within the platform limit. The original private application objects stay unchanged.

The existing NOLOGIN ice_apps_owner must already have database CREATE, ice_apps USAGE, no public USAGE and exactly two global defaults granting ads_gate_dump schema USAGE and table SELECT. The DBA owns the five new public control tables, the invoker functions and the new ice_apps.direct_pending view. This view exposes only eligible uncommitted asset IDs and the file flag to the NOLOGIN owner. Only aidatastory may call public.direct_provision(uuid) as a service login. The function runs as ice_apps_owner with a fixed search path. It creates an unused ice_ namespace derived from the generated UUID and fixed records, receipts and migrations tables, plus files and refs when approved. No client names reach DDL. Application code serializes provisioning, registration, migration and publication in one transaction. The asset trigger permits the direct operation's revision switch while blocking replacement by legacy editors.

The DBA must verify the unique current account against a trusted identity. Under advisory transaction lock 932711, with $1 bound to that UUID, require exactly one returned row and commit only after the full authorization review.

~~~sql
INSERT INTO public.direct_grants(owner_id)
SELECT id FROM public.users WHERE id=$1 AND disabled_at IS NULL
RETURNING owner_id,files;
~~~

This authorizes **every** normal, unexpired and unrevoked platform login token for that owner with both manage_assets and can_publish. Review outstanding logins before activation. No extra direct token or renewal is issued. whoami checks live permissions. Revocation disables the account's direct access, including previously opened SDK bindings. Individual platform token revocation removes that token's CLI access. Browser access still requires a valid owner session and matching asset. The platform login is trusted to enforce these checks. Shared database credentials do not provide process isolation.

## Activate and verify

Use ICE_DIRECT_MAIN_POOL=1 and the matching ICE_DIRECT_OWNER_ID. Leave ICE_DIRECT_ENABLED and both direct database URLs unset. Set ICE_DIRECT_ROOT to a canonical service-owned private directory and ICE_DIRECT_ORIGIN to the same approved site origin. Retain the [original guard and root-owned backup marker](direct.md#optional-single-owner-access) after a successful baseline restore. No additional writer, timer or lease is needed. Missing write protection suspends new writes. Do not activate until the checked build and ACLs are in place.

File access defaults off. Before setting files=true under the lock, verify the approved existing platform bucket, private object policy, immutable conditional writes, range reads, retention, backup and deletion. The platform attachment client supplies a restricted store for direct/personal/{owner SHA-256}/{asset}/{preview or live}/{actor SHA-256}/{file}/{variant}. The owner must equal the actor. No alternate bucket, independent direct credentials, local fallback or bucket enumeration is available in this mode. Keep unreferenced objects quarantined until reconciled. Ordinary attachments retain their key rules. Personal uniqueIndexes use serialized equality checks inside the existing direct transaction lock. Upgrade the recovery inventory reader alongside the service before accepting private or routed receipts. Declared equality filters use the fixed records table and its primary key prefix.

After building, run the networkless PG 16.15 Docker fixture with Node 24 and a local Playwright Chromium installation from apps/server. Use DIRECT_TEST_MAIN_POOL=1 DIRECT_TEST_NO_FILES=1 node scripts/direct-smoke.mjs for the single collection and database restore, omit DIRECT_TEST_NO_FILES for synthetic file lifecycle tests, or set DIRECT_TEST_PAIR=1 instead for a settled file restore. The smoke fixture emulates the guard and object store. It cannot certify host mounts, live policies or remote durability.

## Recovery and withdrawal

Use the [paired backup procedure](direct-recovery.md) with the five public direct tables and every application's three or five tables readable by ads_gate_dump. Restore role defaults, functions, view and trigger with their owners and grants. Do not grant the pending view to the reader. Use an independently verified inventory for external objects. A known-key audit alone cannot detect extras.

To stop, drain requests, remove the marker and capture a verified pair. Under the same lock revoke direct_grants, mark apps stopped and revoked, increment generation, clear active and preview, set backup_until to negative infinity and revoke direct revisions. Withdraw affected public pointers through the approved platform procedure. Disable the main pool switch before downgrading. Revoke only newly introduced execution and write rights and application grants by inventory. Retain the trigger and the platform's SELECT on direct_apps, direct_operations and direct_revisions for its invoker checks. Keep all data, original defaults and backup access until a separate reviewed retirement. Recheck ordinary asset editing, CLI and site health.

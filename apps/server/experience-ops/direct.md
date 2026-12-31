# Direct app isolation and recovery

For the mutually exclusive single-account installation on the platform pool, follow [direct-personal.md](direct-personal.md). The separate-role instructions below do not apply to that installation.

This feature is off by default. Use only a dedicated synthetic PostgreSQL 16 database and private volume for validation. No production rollout or cloud bucket is implied. See the CLI README for the SDK and declaration.

Run `npm --prefix apps/server run build` from the repository root. Package all eleven `dist/assets/direct-*.js` modules compiled from `src/assets/direct-*` for the runtime and reconciliation scripts.


## Optional single-owner access

Set `ICE_DIRECT_OWNER_ID` on every direct service instance to the approved account's canonical lowercase UUID. An absent variable preserves shared live access with per-user data. Empty, malformed or mismatched settings deny direct authorization. Keep the service disabled when rolling back to code without this restriction. Removing the variable restores shared access. The generic shell and public asset metadata remain public. The application entry, resources, SDK data and files require an authenticated owner session on every request, including calls through existing bindings. This restriction applies to direct apps only.

Owner mode additionally requires the existing `ICE_APP_WRITE_LEASE=/run/aidatastory-html-guard/lease` and its trusted Linux issuer. The original boot and uptime checks apply before writes and again before committing a guarded transaction. After a successful isolated baseline restore, install a single local marker at `/etc/aidatastory-direct/backup-ready`. The directory must be root:root 0755, the file root:root 0444, regular, single link, no symlinks. Its exact contents are `direct-backup-v1`, one space, the approved lowercase account UUID and one LF. Remove it to suspend writes. Keep the original ACL checks. New owner apps use the fixed database value `9999-12-31T00:00:00Z`; existing deadlines and fenced rows are rejected and never upgraded automatically. No volume deadline file or periodic backup renewal is needed in this mode. Repeat backups manually after changes, restore to an empty local target and verify before switching. Keep the last working copy for rollback. A missing or stale guard returns BACKUP_STALE for online preflight and new writes. Authenticated reads and operation status remain available. Already issued storage requests cannot be recalled. Reconcile interrupted operations before retrying. The disposable smoke test simulates the Linux lease filesystem.

A DBA must check the account and the exact machine token ID together. Under the existing provisioning lock, verify no other active direct grant for the account and bind just the approved token. For example, with bound UUIDs ($1 account, $2 token), require exactly one returned row or roll back. Review existing grants separately. Do not grant the service roles any new rights.

~~~sql
INSERT INTO public.direct_grants(token_id, files)
SELECT t.id, false FROM public.machine_tokens t JOIN public.users u ON u.id=t.user_id
WHERE t.user_id=$1 AND t.id=$2 AND t.manage_assets AND t.revoked_at IS NULL
  AND t.expires_at>now() AND u.disabled_at IS NULL
  AND NOT EXISTS (SELECT FROM public.direct_grants g JOIN public.machine_tokens m ON m.id=g.token_id
                  WHERE m.user_id=$1 AND NOT g.revoked)
RETURNING token_id;
~~~

File publication requires separate approval of storage and the files flag for this grant. The environment setting does not grant access or enforce a token count. Test with `node apps/server/scripts/direct-smoke.mjs` after the build, using the disposable local Docker and Chromium setup below.

## Backup reader and write gate

Use the existing peer-only **ads_gate_dump** identity from the [schema gate](../../../ops/aidatastory/deploy/SCHEMA.md). Never supply its credentials to the application. There is no role selector. No installation, backfill, lease renewal or enablement runs on startup. The synthetic smoke fixture creates local roles and simulates the pre-existing platform read inventory in an empty disposable cluster only. Never run seed on a shared cluster. Set DIRECT_TEST_NO_FILES=1 for a core-only seed and verification with files disabled on the synthetic token.

Before enabling, a DBA must separately review and execute the following contract with all writers, DDL and uploads stopped and drained. Take a per-object ACL, grantor, owner and role snapshot. Check effective privileges including PUBLIC, columns, functions, RLS, sequences and role membership in both directions. Require a dedicated login with CONNECT, no administrative privileges, no memberships, no database CREATE or TEMP, no ownership, write or grant options and only approved backup reads. NOINHERIT is used in the fixture. The existing schema gate does not establish that flag. Check membership regardless of the flag. PUBLIC TEMP also blocks writes. Resolve incompatible grants under separate review, never change other roles automatically. Reject executor default ACLs and unreviewed objects.

1. After direct.sql, in a separate transaction acquire pg_advisory_xact_lock(932711). As the respective owners ensure ads_gate_dump has USAGE on public and SELECT on exactly public.direct_grants, public.direct_apps, public.direct_traffic, public.direct_operations and public.direct_revisions in addition to its approved baseline. Verify the grants before commit.
2. Match every existing direct_apps.asset_id to exactly one schema computed as ice_ followed by its 32 lowercase hexadecimal UUID digits. Reconcile all revisions and declarations, owners, column shapes and the complete object inventory. Stop on missing, orphaned, pending, unexpected or conflicting objects. Under the same lock as ice_executor grant ads_gate_dump USAGE on each approved application schema and SELECT on records, receipts and migrations, plus files and refs only for a matching file declaration. Verify effective permissions as the reader. Never grant across all schemas or future tables. No changes to platform or runtime access.
3. For new apps ice_executor grants only that set inside the creating transaction. A failure rolls back the schema and publication. Later migrations never repair permissions. Extend the inventory and recovery tests before adding table types. Write lease checks cover the role, five control tables and the target application's required tables for business writes. They reject missing reads, write privileges and grant options there with BACKUP_STALE. Reads and operation status remain available subject to existing access controls. These checks cannot certify the full database, archive or storage state.

In shared mode only, before granting or renewing both leases, independently verify the full inventory, capacity, monitoring, current revocations and a paired restore. Hold the write fence through capture and validation. Preserve protected objects and all referenced revisions. Authenticate each generation and restore to empty isolated targets with owners and ACLs intact. Verify SDK data, file references, hashes and authorization. Rotate only after success, retaining two independently restorable generations and their recovery keys. On drift, missing monitoring, capture or restore failure, preserve both good generations, stop publication and collection, expire both leases under the lock and keep verified reads available. Never extend a lease from a timer alone. Reconcile revocations since the restore point and require separate approval before reopening.

To withdraw, fence and drain first, take a final verified pair, stop apps, increment generations, clear pointers and revoke direct grants and revisions under the lock. Disable the hook before removing only the new SELECT and USAGE grants by snapshot and grantor. Preserve prior platform access, data and recovery material. Recheck the old site and CLI. A code downgrade alone cannot undo committed grants.

## Installation

Run the existing platform migrations first. The same database hosts public assets, direct control tables and one ice_<UUID without hyphens> schema per app. The platform service account must be separate from both direct roles. Have the DBA create ice_executor and ice_runtime as separate LOGIN NOINHERIT accounts without role memberships or administrative privileges. Do not grant public schema CREATE. Run direct.sql once as the installing DBA. Keep role credentials outside the tree. Use a separate database and roles for each independent trial. The CLI user must have manage_assets, can_publish for public actions, and an explicit direct_grants row for that machine token. Enable the files column only for file publishers. Never grant automatic inheritance to existing tokens.

Configure the platform as usual with DATABASE_URL. For the optional sandbox use ICE_DIRECT_ENABLED=1, ICE_DIRECT_DATABASE_URL for ice_runtime and ICE_DIRECT_EXECUTOR_URL for ice_executor in that database. ICE_DIRECT_ROOT must be a canonical absolute private directory owned by the process, mode 0700. ICE_DIRECT_ORIGIN must be an allowed site origin, either the canonical HTTPS site or an HTTP 127.0.0.1 origin with explicit port for isolation. Do not combine with the legacy nginx host. The pre-existing single-domain sandbox can coexist. The installer uses a separate restricted connection in the same process. Never expose that connection to a package. The HTTP runtime has shared DML on application tables. Identity isolation depends on server-side binding and predicates, not PostgreSQL RLS.

Shared mode only. Store a UTC ISO timestamp in backup-until at the volume root only after checking a recoverable baseline. Both this lease and direct_apps.backup_until must be current and no more than 24 hours ahead. The test fixture uses synthetic leases. All operational changes to grants, revisions, leases, retention holds and stops must use the same transaction lock as the service.

~~~sql
BEGIN;
SELECT pg_advisory_xact_lock(932711);
-- Stop the selected app before an incident investigation.
UPDATE direct_apps SET stopped=true,generation=generation+1 WHERE asset_id=:'asset';
COMMIT;
~~~

The lock serializes the trial globally, including file processing and publication. For backup hold it in an open transaction while another connection copies a consistent database snapshot including roles and ACLs, packages and objects to separate storage. Require zero pending operations and no uploading or prepared files. Include .manifest in each package. Staging and backup-until are excluded. Verify every original and derived object against files.objects, both directions of refs and records, generations and ownership. Restore to a new isolated instance. Fence all apps, invalidate historical sessions and grants, replace credentials, reconcile current revocations and verify through the SDK with fresh synthetic sessions before any decision to reopen. Never auto-promote a restored environment. In shared mode keep two independently verified generations. Use protected_until for backup holds.

## Private file storage

With no file declaration, no object access or namespace is needed. `ICE_DIRECT_STORE=local` uses a private directory for isolated tests. For `ICE_DIRECT_STORE=tos`, configure ICE_DIRECT_BUCKET, ICE_DIRECT_REGION, ICE_DIRECT_ENDPOINT, ICE_DIRECT_KEY and ICE_DIRECT_SECRET separately. Both modes require `ICE_DIRECT_BUCKET_MODE=private-unversioned`, immutable creation and a dedicated identity limited to the reserved `direct/` prefix. The default `ICE_DIRECT_ISOLATION=dedicated` rejects the configured site bucket. Different keys belonging to the same principal do not qualify as independent identities.

### Optional shared bucket

Use `ICE_DIRECT_ISOLATION=shared-prefix` only after an external reviewer verifies all of the following.

- The bucket is private and unversioned. No site principal, public route, lifecycle rule, attachment cleaner or unrelated writer may read, rewrite or remove direct objects. Confirm the prefix is reserved and contains no unrelated data before activation.
- Limit the direct identity to private conditional PutObject, GetObject including ranges, and DeleteObject under `direct/*`. Deny access outside it. No site credentials, bucket listing, bucket administration or broad deletion grants are needed. Check both directions of isolation independently. Never inject site credentials into the maintenance job.
- Supply `ICE_DIRECT_POLICY_APPROVAL` through operator-controlled configuration after approval. Its value is the lowercase SHA-256 hex digest of the UTF-8 bytes of `JSON.stringify(["shared-prefix-v1", bucket, region, endpoint, accessKeyId, "direct/", "private-unversioned"])` using the exact direct configuration values. Never print these values or store the approval in a repository. This binds the review to configuration and does not verify live IAM. Withdraw approval on policy drift and review again before changing identities or destinations. If site configuration is present the bucket must match and neither credential may match the site pair.

Only the server derives `direct/<application UUID>/<preview or live>/<SHA-256 of actor UUID>/<file UUID>/<original, display or thumb>`. Client keys are rejected. The server checks the complete key against the trusted binding and file row before each operation, including reconciliation. After a restore, audit in isolation before collection. Repair any scope mismatch from verified backups and repeat the audit. Do not copy or delete unrelated keys. To disable sharing, withdraw approval and stop direct file operations. Reverting to a dedicated bucket requires a verified migration of existing objects before reopening. The offline SDK tests exercise serialization and simulated responses without qualifying any cloud account.

Files move from uploading to prepared, then pending and active. Preparation persists exact keys and checksums before object writes. Resume with the same operation ID and bytes. Unknown objects stay isolated for review. Under the same environment run `node scripts/direct-reconcile.mjs audit` from apps/server to verify references' backing bytes. Missing or damaged active bytes fence writes by expiring the database lease. In shared mode the local inventory additionally counts unknown files. Owner-mode audit and collection restrict both the asset owner and the file actor, skip recursive listing and report unknownObjectsChecked=false. The collect action also expires stale uploads and retires unreferenced, unprotected deleted files after the retention period. Run it on a maintenance schedule, inspect its JSON result and retry failures. It never clears a prefix. The pilot ceilings are 512 MiB and 500 files per app, 64 MiB and 50 files in preview, 384 MiB and 400 files per actor, 8 unfinished uploads per app and 1 GiB shared across apps. Physical PG ceilings are 8 MiB per app and 32 MiB shared. Reserve disk headroom and set independent traffic, WAL and backup budgets before any deployment.

## Synthetic checks

Use Node 24, Playwright with Chromium and the local postgres:16.15-alpine image. Run `npm --prefix apps/server run build` followed by `node apps/server/scripts/direct-smoke.mjs`. The default disposable container uses no published ports, network or host mounts. DIRECT_LARGE=1 adds boundary tests. The script stops the container and removes its temporary directory on completion.

For a separate restoration exercise use a disposable, trusted loopback test proxy with DIRECT_TEST_URL pointing to a fresh database named synthetic and DIRECT_TEST_ROOT pointing to its private volume. DIRECT_TEST_MODE=seed migrates and populates the trial. verify requires both live apps, the preview, all three active references and matching original digests. stopped expects a stale lease and successful reads. pg-only is explicitly limited to a PG-only trial. exit requires all direct grants and revisions revoked, every app stopped and revoked with cleared pointers. It restarts the platform with direct hosting disabled and verifies health and static CLI endpoints. These modes leave caller-owned resources for the operator to clean up. They must never be pointed at real user data.

## Trial traffic limits

direct_traffic stores one current counter per app and per signed-in actor within that app. Production and preview share limits. Fixed database clock windows allow 1,200 successful sandbox requests per app per minute, 360 per actor per minute, 2 GiB per app per hour and 768 MiB per actor per hour. Successful opens, package ranges, record operations and file operations count. Charge the serialized JSON response including Base64 or the exact binary payload before committing. The window starts at the database minute or hour boundary. The first crossing of 80% logs an app-level or actor-level warning without actor IDs. Over-limit calls roll back and return HTTP 429 QUOTA_EXCEEDED. File cancellation, logical removal and operator collection remain available. Error responses, HTTP overhead, management calls, unauthenticated attempts, backups and provider-side requests are outside these trial counters. They do not estimate the provider bill.

Verification uses a synthetic migration account only after checking that the complete ledger is present. The direct roles remain restricted. The test deliberately uses fresh disposable sessions on each verification run.

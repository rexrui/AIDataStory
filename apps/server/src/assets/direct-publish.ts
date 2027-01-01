import {
  legacyMark,
  available,
  builtinTarget,
  isHome,
  byId,
  switchRoute,
  transition,
} from './direct-address.js';
import { probe, storage, type OpenStore } from './direct-objects.js';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { rm } from 'node:fs/promises';
import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { contentFrom, uuid } from './model.js';
import {
  canonical,
  check,
  connections,
  directOwnerAllowed,
  mainPool,
  ownerWriteLease,
  Denied,
  lease,
  schema,
  sha,
  site,
  type Tx,
} from './direct-core.js';
import { append, capacity, freeze, metadata, stage, packages } from './direct-packages.js';
import { migrate } from './direct-schema.js';

async function authorize(c: Tx, token: string) {
  const grant = (await c.query('SELECT * FROM direct_auth($1)', [token])).rows[0];
  check(grant && directOwnerAllowed(grant.owner_id, grant.owner_id), 'SCOPE_REQUIRED', 403);
  return grant;
}
async function target(c: Tx, id: string, owner: string, version?: number) {
  check(uuid.test(id));
  const a = (
    await c.query(
      `SELECT d.*,EXISTS(SELECT FROM direct_revisions r WHERE r.asset_id=d.asset_id
 AND r.spec->'manifest' ? 'files') AS has_files,a.version,a.published_revision_id,a.working_status,
 (SELECT content FROM asset_revisions WHERE id=a.working_revision_id AND asset_id=a.id) AS content,
 EXISTS (SELECT FROM direct_revisions WHERE asset_id=d.asset_id AND spec->>'privateLive'='true') AS private_app FROM direct_apps d JOIN assets a ON a.id=d.asset_id
 WHERE d.asset_id=$1 AND d.owner_id=$2 AND a.owner_id=$2 AND a.deleted_at IS NULL AND a.hidden_at IS NULL`,
      [id, owner],
    )
  ).rows[0];
  check(a, 'NOT_FOUND', 404);
  check(!a.revoked, 'SCOPE_REQUIRED', 403);
  check(!a.stopped, 'SERVICE_NOT_READY', 503);
  check(version === undefined || version === a.version, 'VERSION_CONFLICT', 409);
  await lease(c, a.backup_until, schema(id), a.has_files);
  return a;
}
async function preflight(
  c: Tx,
  g: any,
  spec: any,
  id: string,
  first: boolean,
  preview: boolean,
  dry = false,
) {
  metadata(spec);
  if (spec.manifest.files) {
    check(g.files, 'SCOPE_REQUIRED', 403);
    await storage(process.env, g.store);
  }
  const m = spec.manifest;
  check((await c.query('SELECT 1 FROM topics WHERE id=$1', [m.topic])).rowCount, 'INVALID_MANIFEST');
  if (first && !dry && !spec.bind_builtin) {
    const duplicates = (
      await c.query(
        `SELECT a.id FROM assets a JOIN asset_revisions r ON a.working_revision_id=r.id
 WHERE a.owner_id=$1 AND a.deleted_at IS NULL AND lower(r.content->>'title')=lower($2) ORDER BY a.id`,
        [g.owner_id, m.title],
      )
    ).rows;
    const confirmation = sha(canonical([g.owner_id, duplicates, spec.manifest_sha256, spec.bundle_sha256]));
    check(
      !duplicates.length || spec.confirm_duplicate === confirmation,
      'DUPLICATE_CONFIRMATION_REQUIRED',
      409,
      { confirmation },
    );
  }
  return migrate(c, id, m, preview, first, true);
}
async function publish(c: Tx, token: string, g: any, op: any) {
  const { asset_id: id, id: key, spec: req } = op,
    first = req.action === 'create',
    privateLive = req.privateLive === true,
    preview = req.mode === 'preview' && !privateLive,
    fresh = first && !req.bind_builtin;
  const a = fresh
    ? null
    : req.bind_builtin
      ? await builtinTarget(c, id, g, req.version)
      : await target(c, id, g.owner_id, req.version);
  const route =
    a?.route ?? (req.path ? await available(c, g.author, req.path) : '/APP/' + g.author + '/app-' + id + '/');
  if (privateLive) check(!a?.published_revision_id, 'PRIVATE_REQUIRED', 409);
  if (a?.private_app) check(preview || privateLive, 'PRIVATE_REQUIRED', 409);
  let source: string | undefined;
  if (a && isHome(route)) {
    const state = (await transition(c, id))?.to;
    if (a.active && privateLive && !state) check(false, 'FREEZE_REQUIRED', 409);
    check(state !== 'freeze-direct', 'ROUTE_FROZEN', 409);
    if (state === 'freeze-builtin') {
      check(privateLive && req.action === 'deploy', 'ROUTE_FROZEN', 409);
      const same = await c.query(
        `SELECT FROM direct_revisions WHERE id=$1 AND asset_id=$2 AND spec->'manifest'=$3::jsonb`,
        [a.active, id, req.manifest],
      );
      check(same.rowCount, 'MIGRATION_BLOCKED', 409);
      source = await legacyMark(c, g.owner_id);
    }
  }
  const rev = req.revision_id ?? randomUUID(),
    rollback = req.action === 'rollback';
  let spec = req;
  if (req.revision_id) {
    const prior = (
      await c.query(
        'SELECT * FROM direct_revisions WHERE asset_id=$1 AND id=$2 AND NOT revoked AND policy=1',
        [id, rev],
      )
    ).rows[0];
    check(prior && (rollback ? prior.published : a.preview === rev), 'REVIEW_REQUIRED');
    spec = prior.spec;
  } else await preflight(c, g, spec, id, first, preview);
  const m = spec.manifest;
  const initialDeadline = first ? await lease(c) : undefined;
  check(
    !(
      await c.query(
        "SELECT FROM direct_revisions WHERE asset_id=$1 AND revoked AND spec->>'bundle_sha256'=$2 AND spec->>'manifest_sha256'=$3",
        [id, spec.bundle_sha256, spec.manifest_sha256],
      )
    ).rowCount,
    'REVIEW_REQUIRED',
  );
  if (m.files) {
    check(g.files, 'SCOPE_REQUIRED', 403);
    if (!mainPool()) await probe(id, g.owner_id, preview);
  }
  await freeze(id, key, spec, !!req.revision_id);
  const current = await authorize(c, token);
  check(current.owner_id === g.owner_id && (preview || current.can_publish), 'SCOPE_REQUIRED', 403);
  if (first) {
    if (fresh)
      await c.query(
        "INSERT INTO assets(id,owner_id,type,working_revision_id,working_status) VALUES($1,$2,'ai_app',$3,$4)",
        [id, g.owner_id, rev, privateLive ? 'private' : 'draft'],
      );
    await c.query('INSERT INTO direct_apps(asset_id,owner_id,route,backup_until) VALUES($1,$2,$3,$4)', [
      id,
      g.owner_id,
      route,
      initialDeadline,
    ]);
  }
  if (!req.revision_id) {
    const content = isHome(route) ? { ...a.content } : contentFrom('ai_app', m);
    content.experience = {
      path: route,
      sha256: spec.bundle_sha256,
      bytes: spec.bytes,
      files: spec.files.length,
      data: 'postgres',
    };
    await c.query('INSERT INTO asset_revisions(id,asset_id,content) VALUES($1,$2,$3)', [rev, id, content]);
    await c.query('INSERT INTO direct_revisions(id,asset_id,spec,approved_by,policy) VALUES($1,$2,$3,$4,1)', [
      rev,
      id,
      spec,
      g.token_id,
    ]);
  }
  // Registration, provisioning, migration and publication are one transaction.
  const unpublished = preview || privateLive;
  // The installed provisioning view checks the working revision before creating the namespace.
  if (mainPool()) await c.query("SELECT set_config('ice_direct.operation',$1,true)", [key]);
  const updated = (
    await c.query(
      `UPDATE assets SET working_revision_id=$2,version=version+$3,updated_at=clock_timestamp()
 ${privateLive ? ",working_status='private'" : ''}
 ${unpublished ? '' : ',published_revision_id=$2,published_topic_id=$4'} WHERE id=$1 AND version=${fresh ? 1 : a.version} AND deleted_at IS NULL AND hidden_at IS NULL AND owner_id=$${unpublished ? 4 : 5} RETURNING version`,
      [id, rev, fresh ? 0 : 1, ...(unpublished ? [] : [m.topic]), g.owner_id],
    )
  ).rows[0];
  check(updated, 'VERSION_CONFLICT', 409);
  await migrate(c, id, m, preview, first, false, rollback);
  await lease(c, a?.backup_until ?? initialDeadline, schema(id), !!m.files);
  if (mainPool()) {
    if (m.files) await probe(id, g.owner_id, preview, g.store);
    const final = await authorize(c, token);
    check(
      final.token_id === g.token_id &&
        final.owner_id === g.owner_id &&
        (preview || final.can_publish) &&
        (!m.files || final.files),
      'SCOPE_REQUIRED',
      403,
    );
  }
  if (!unpublished) {
    await c.query('UPDATE direct_revisions SET published=true WHERE id=$1', [rev]);
    await c.query("INSERT INTO asset_events(id,asset_id,revision_id,kind) VALUES($1,$2,$3,'publish')", [
      randomUUID(),
      id,
      rev,
    ]);
  }
  check(
    (
      await c.query(
        `UPDATE direct_apps SET ${preview ? 'preview' : 'active'}=$2,generation=generation+1 WHERE asset_id=$1 AND NOT stopped AND NOT revoked AND backup_until>clock_timestamp()`,
        [id, rev],
      )
    ).rowCount,
    'SERVICE_NOT_READY',
    503,
  );
  return {
    ...(source ? { source } : {}),
    state: privateLive ? 'private' : preview ? 'preview' : 'published',
    operation_id: key,
    asset_id: id,
    revision_id: rev,
    version: updated.version,
    schema_version: m.data.schemaVersion,
    data: 'ready',
    files: m.files ? 'ready' : 'disabled',
    url: site() + (isHome(route) ? byId(route, id) : route),
  };
}
async function handle(c: Tx, token: string, r: any, protocol2: boolean, store?: OpenStore) {
  const g = { ...(await authorize(c, token)), store },
    owner = g.owner_id;
  check(r && typeof r === 'object');
  if (mainPool()) {
    const bundle = ['manifest', 'manifest_sha256', 'bundle_sha256', 'files', 'bytes'];
    const operation = ['operation_id', 'fingerprint'];
    const fields = new Map([
      ['check', [...bundle, 'asset_id']],
      [
        'begin',
        [
          ...bundle,
          ...operation,
          'action',
          'mode',
          'asset_id',
          'version',
          'revision_id',
          'confirm_duplicate',
          'path',
          'bind_builtin',
          'to',
          'confirm',
        ],
      ],
      ['part', [...operation, 'offset', 'data', 'sha256']],
      ['commit', operation],
      ['status', ['operation_id']],
    ]).get(r.op);
    check(fields && Object.keys(r).every((k) => k === 'op' || fields.includes(k)));
    if (r.action === 'create') check(!Object.hasOwn(r, 'asset_id') && !Object.hasOwn(r, 'version'));
  }
  check(!Object.hasOwn(r, 'privateLive'));
  if (r.op === 'begin') {
    ownerWriteLease(c);
    const expired = await c.query(
      `UPDATE direct_operations SET result=jsonb_build_object('state','rejected','code','UPLOAD_EXPIRED','status',422,'operation_id',id)
 WHERE result IS NULL AND created_at<now()-interval '24 hours'
 AND ($1::uuid IS NULL OR (owner_id=$1 AND NOT EXISTS (
   SELECT FROM assets a LEFT JOIN direct_apps d ON d.asset_id=a.id
   WHERE a.id=direct_operations.asset_id AND (a.owner_id<>$1 OR (d.owner_id IS DISTINCT FROM $1 AND NOT (d.owner_id IS NULL AND direct_operations.spec ? 'bind_builtin'))))))
 RETURNING id,asset_id,spec`,
      [process.env.ICE_DIRECT_OWNER_ID ?? null],
    );
    for (const x of expired.rows) {
      await rm(stage(x.id), { force: true });
      await rm(stage(x.id) + '-package', { recursive: true, force: true });
      const sum = x.spec.bundle_sha256;
      if (
        /^[a-f0-9]{64}$/.test(sum) &&
        !(
          await c.query("SELECT FROM direct_revisions WHERE asset_id=$1 AND spec->>'bundle_sha256'=$2", [
            x.asset_id,
            sum,
          ])
        ).rowCount
      )
        await rm(join(packages(), x.asset_id, sum), { recursive: true, force: true });
    }
  }
  const { op: action, operation_id: key, fingerprint, ...spec } = r;
  if (action === 'check') {
    if (spec.asset_id) await target(c, spec.asset_id, owner);
    else await lease(c);
    const changes = await preflight(c, g, spec, spec.asset_id ?? randomUUID(), !spec.asset_id, false, true);
    return { state: 'checked', policy_version: 1, changes, available_bytes: await capacity(c) };
  }
  check(typeof key === 'string' && uuid.test(key));
  let op = (await c.query('SELECT * FROM direct_operations WHERE id=$1 AND owner_id=$2', [key, owner]))
    .rows[0];
  if (op && process.env.ICE_DIRECT_OWNER_ID !== undefined) {
    // A new upload has no asset until its first successful commit.
    const existing = (
      await c.query(
        `SELECT a.owner_id, d.owner_id AS direct_owner FROM assets a
       LEFT JOIN direct_apps d ON d.asset_id=a.id WHERE a.id=$1`,
        [op.asset_id],
      )
    ).rows[0];
    check(
      existing
        ? existing.owner_id === owner &&
            (existing.direct_owner === owner || (op.spec.bind_builtin && !existing.direct_owner))
        : op.spec.action === 'create' && (!op.result || op.result.state === 'rejected'),
      'NOT_FOUND',
      404,
    );
  }
  const ack = () => ({ state: 'uploading', operation_id: key, offset: op.received });
  if (action === 'status') {
    check(op, 'NOT_FOUND', 404);
    return op.result ?? ack();
  }
  if (action === 'begin') check(sha(canonical(spec)) === fingerprint, 'OPERATION_CONFLICT', 409);
  if (op) {
    check(fingerprint === op.fingerprint, 'OPERATION_CONFLICT', 409);
    if (op.result) return op.result;
  } else {
    check(action === 'begin', 'NOT_FOUND', 404);
    if (spec.action === 'route' || spec.path !== undefined || spec.mode === 'private')
      check(protocol2, 'UNSUPPORTED_CAPABILITY');
    if (spec.action === 'route') {
      check(
        mainPool() &&
          g.can_publish &&
          uuid.test(spec.asset_id) &&
          Number.isSafeInteger(spec.version) &&
          Object.keys(spec).every((k) =>
            ['action', 'asset_id', 'version', 'to', 'confirm', 'mode'].includes(k),
          ) &&
          spec.mode === 'private',
      );
      const a = await target(c, spec.asset_id, owner, spec.version);
      return switchRoute(c, a, r);
    }
    check(spec.to === undefined && spec.confirm === undefined);
    const first = spec.action === 'create',
      reuse = ['publish', 'rollback'].includes(spec.action),
      preview = spec.mode === 'preview';
    check(
      ['create', 'deploy', 'publish', 'rollback'].includes(spec.action) &&
        ['preview', 'publish', 'private'].includes(spec.mode) &&
        (!reuse || spec.mode === 'publish') &&
        (first
          ? !spec.asset_id && !spec.version
          : uuid.test(spec.asset_id) && Number.isSafeInteger(spec.version)) &&
        (reuse
          ? uuid.test(spec.revision_id) && !spec.manifest
          : spec.revision_id === undefined && spec.manifest),
    );
    check(preview || g.can_publish, 'SCOPE_REQUIRED', 403);
    const id = first ? randomUUID() : spec.asset_id;
    if (spec.path !== undefined) {
      check(first);
      await available(c, g.author, spec.path);
    }
    if (spec.bind_builtin !== undefined) {
      check(spec.bind_builtin === true && spec.action === 'deploy' && spec.mode === 'private');
      await builtinTarget(c, id, g, spec.version);
    }
    if (first || spec.bind_builtin) await lease(c);
    else {
      const a = await target(c, id, owner, spec.version);
      check(protocol2 || (!a.private_app && a.route === byId(a.route, id)), 'UNSUPPORTED_CAPABILITY');
      if (spec.mode === 'private') check(!a.published_revision_id, 'PRIVATE_REQUIRED', 409);
      if (a.private_app) check(spec.mode !== 'publish', 'PRIVATE_REQUIRED', 409);
    }
    // The DB guard uses mode to decide whether to update the public pointer.
    // Keep the wire fingerprint. Only the server can set the independent live flag.
    if (spec.mode === 'private') {
      check(mainPool(), 'UNSUPPORTED_CAPABILITY');
      spec.mode = 'preview';
      spec.privateLive = true;
      if (spec.bind_builtin) spec.action = 'create';
    }
    if (reuse)
      check(spec.bytes === undefined && spec.files === undefined && spec.bundle_sha256 === undefined);
    if (!reuse) {
      await preflight(c, g, spec, id, first || !!spec.bind_builtin, preview);
      check(spec.bytes <= (await capacity(c)), 'QUOTA_EXCEEDED');
    }
    op = (
      await c.query(
        'INSERT INTO direct_operations(id,owner_id,asset_id,fingerprint,spec) VALUES($1,$2,$3,$4,$5) RETURNING *',
        [key, owner, id, fingerprint, spec],
      )
    ).rows[0];
  }
  check((op.spec.mode === 'preview' && !op.spec.privateLive) || g.can_publish, 'SCOPE_REQUIRED', 403);
  if (action === 'begin' && !op.spec.revision_id) return ack();
  if (action === 'part') {
    if (op.spec.action === 'create') await lease(c);
    else await target(c, op.asset_id, owner);
    check(!op.spec.revision_id);
    op.received = await append(stage(key), r, op.spec.bytes, op.received);
    await c.query('UPDATE direct_operations SET received=$2 WHERE id=$1', [key, op.received]);
    return ack();
  }
  check(action === 'begin' || action === 'commit');
  check(op.spec.revision_id || op.received === op.spec.bytes);
  await c.query('SAVEPOINT install');
  let result;
  try {
    result = await publish(c, token, g, op);
  } catch (e) {
    if (!(e instanceof Denied) || e.status >= 500) throw e;
    await c.query('ROLLBACK TO install');
    // The global lock excludes all switches. Never remove a prior revision's package.
    const sum = op.spec.bundle_sha256;
    if (
      /^[a-f0-9]{64}$/.test(sum) &&
      !(
        await c.query("SELECT FROM direct_revisions WHERE asset_id=$1 AND spec->>'bundle_sha256'=$2", [
          op.asset_id,
          sum,
        ])
      ).rowCount
    ) {
      await rm(join(packages(), op.asset_id, sum), { recursive: true, force: true });
    }
    result = { state: 'rejected', status: e.status, code: e.code, operation_id: key, ...e.extra };
  }
  await c.query('UPDATE direct_operations SET result=$2 WHERE id=$1', [key, result]);
  return result;
}
export function publisher(
  app: FastifyInstance,
  db: import('../db.js').Db,
  auth: (req: FastifyRequest, reply: FastifyReply) => Promise<unknown>,
  store?: OpenStore,
) {
  const pool = connections(true, db);
  app.addHook('onClose', async () => pool.close());
  async function route(req: FastifyRequest, reply: FastifyReply) {
    if (!(await auth(req, reply))) return;
    const r: any = req.method === 'GET' ? { op: 'status', operation_id: (req.params as any).id } : req.body;
    try {
      const result = await pool.run((c) =>
        handle(
          c,
          sha(req.headers.authorization!.slice(7)),
          r,
          req.headers['x-ads-app-protocol'] === '2',
          store,
        ),
      );
      if (
        (r.op !== 'status' || process.env.ICE_DIRECT_OWNER_ID === undefined) &&
        ['published', 'private', 'preview', 'rejected'].includes(result.state)
      )
        await rm(stage(result.operation_id), { force: true }).catch(() => {});
      if (result.state === 'rejected')
        throw new Denied(result.code, result.status, { confirmation: result.confirmation });
      return result;
    } catch (e) {
      const { status, code, extra } = e instanceof Denied ? e : new Denied('SERVICE_NOT_READY', 503);
      return reply.code(status).send({
        error: {
          state: status >= 500 ? 'pending' : 'rejected',
          phase: r?.op,
          code,
          operation_id: r?.operation_id,
          retryable: status >= 500,
          next_action: status >= 500 ? 'retry' : 'review',
        },
        ...extra,
      });
    }
  }
  app.post('/api/v1/manage/apps', { bodyLimit: 5 * 1024 * 1024 }, route);
  app.get('/api/v1/manage/apps/operations/:id', route);
  return async (token: string) => {
    try {
      return await pool.run(async (c) => {
        const grant = (await c.query('SELECT owner_id FROM direct_auth($1)', [token])).rows[0];
        return !!grant && directOwnerAllowed(grant.owner_id, grant.owner_id);
      });
    } catch (e) {
      // Keep the ordinary identity endpoint available when the optional platform extension is offline.
      if (!mainPool()) throw e;
      return false;
    }
  };
}

import { check, enabled, mainPool, type Tx } from './direct-core.js';
import type { Db } from '../db.js';

// Only registered application homes may opt into a handover. A title is not proof of ownership.
export const socialHome = '/APP/RexHua/SocioSync/';
const homes = [socialHome];
export function validName(name: unknown) {
  return (
    typeof name === 'string' &&
    /^[A-Za-z][A-Za-z0-9_-]{0,31}$/.test(name) &&
    !/^(?:admin|administrator|api|app|assets|auth|cli|discover|help|iceblueai|aidatastory|login|logout|me|recover|register|root|settings|skills|static|support|system|workspace|www|sandbox|preview|index|public|private|new|edit|delete|files|host|frame)$/i.test(
      name,
    ) &&
    !homes.some((path) => path.split('/')[3].toLowerCase() === name.toLowerCase())
  );
}
export function namedPath(path: string) {
  return /^\/APP\/[a-zA-Z0-9_-]{1,36}\/[^/]+\/$/.test(path) && validName(path.split('/')[3]);
}
export const byId = (route: string, id: string) =>
  route.slice(0, route.lastIndexOf('/', route.length - 2) + 1) + 'app-' + id + '/';
export async function available(c: Tx, author: string, name: unknown) {
  check(validName(name), 'INVALID_PATH');
  const route = '/APP/' + author + '/' + name + '/';
  // All writers hold the global direct transaction lock, including the final commit check.
  check(
    !(await c.query('SELECT FROM direct_apps WHERE lower(route)=lower($1)', [route])).rowCount,
    'PATH_CONFLICT',
    409,
  );
  return route;
}
export async function builtinTarget(c: Tx, id: string, g: any, version: number) {
  check(mainPool() && g.owner_id === process.env.ICE_DIRECT_OWNER_ID, 'SCOPE_REQUIRED', 403);
  const a = (
    await c.query(
      `SELECT a.version,r.content FROM assets a JOIN asset_revisions r ON r.asset_id=a.id AND r.id=a.working_revision_id
    WHERE a.id=$1 AND a.owner_id=$2 AND a.type='ai_app' AND a.working_status='private'
    AND a.published_revision_id IS NULL AND a.deleted_at IS NULL AND a.hidden_at IS NULL
    AND NOT EXISTS(SELECT FROM direct_apps WHERE asset_id=a.id) FOR UPDATE OF a`,
      [id, g.owner_id],
    )
  ).rows[0];
  const home = homes.find(
    (h) => h.split('/')[2] === g.author && a?.content.url === 'https://iceblueai.com' + h,
  );
  check(home && !a.content.experience, 'NOT_FOUND', 404);
  check(a.version === version, 'VERSION_CONFLICT', 409);
  check(
    !(await c.query('SELECT FROM direct_apps WHERE lower(route)=lower($1)', [home])).rowCount,
    'PATH_CONFLICT',
    409,
  );
  const duplicates = await c.query(
    `SELECT FROM assets a JOIN asset_revisions r ON a.working_revision_id=r.id AND r.asset_id=a.id
    WHERE a.id<>$1 AND a.owner_id=$2 AND a.type='ai_app' AND a.deleted_at IS NULL
    AND lower(r.content->>'url')=lower($3)`,
    [id, g.owner_id, a.content.url],
  );
  check(!duplicates.rowCount, 'AMBIGUOUS_BUILTIN', 409);
  return { ...a, route: home };
}

type Query = Pick<Db, 'query'>;
type Switch = { state: 'routed'; to: string; version: number; dirty?: boolean; operation_id: string };
export async function transition(db: Query, id: string) {
  return (
    await db.query<{ result: Switch }>(
      `SELECT result FROM direct_operations
    WHERE asset_id=$1 AND result->>'state'='routed' ORDER BY (result->>'version')::int DESC LIMIT 1`,
      [id],
    )
  ).rows[0]?.result;
}
export function servesDirect(to?: string) {
  return to === 'direct' || to === 'freeze-direct';
}
export function isHome(route: string) {
  return homes.includes(route);
}
export async function homeState(db: Query, owner: string, home: string) {
  if (!mainPool() || !isHome(home)) return;
  const a = (
    await db.query<{ asset_id: string }>('SELECT asset_id FROM direct_apps WHERE route=$1 AND owner_id=$2', [
      home,
      owner,
    ])
  ).rows[0];
  return a && (await transition(db, a.asset_id))?.to;
}
export async function workspacePath(db: Query, id: string, revision: string) {
  if (!enabled() || !mainPool()) return;
  const d = (
    await db.query<{ route: string; draft: boolean }>(
      `SELECT route,preview=$2 AND active IS DISTINCT FROM $2 AS draft FROM direct_apps
    WHERE asset_id=$1 AND (active=$2 OR preview=$2) AND NOT revoked AND NOT stopped`,
      [id, revision],
    )
  ).rows[0];
  if (!d) return;
  const alias = isHome(d.route) && (d.draft || !servesDirect((await transition(db, id))?.to));
  return (alias ? byId(d.route, id) : d.route) + (d.draft ? '?preview=1' : '');
}
// Only INSERT is granted on these ledgers. Capture both counts under the old writer lock.
export async function legacyMark(c: Tx, owner: string) {
  await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', ['sociosync:' + owner]);
  const source = await c.query(
    `SELECT (SELECT count(*) FROM sociosync.history WHERE owner_id=$1) AS history,
    (SELECT count(*) FROM sociosync.images WHERE owner_id=$1) AS images`,
    [owner],
  );
  return source.rows[0].history + '/' + source.rows[0].images;
}
export async function switchRoute(c: Tx, a: any, r: any) {
  check(
    mainPool() && isHome(a.route) && a.active && !a.published_revision_id && a.working_status === 'private',
    'NOT_FOUND',
    404,
  );
  check(r.confirm === true && typeof r.to === 'string');
  // Drain legacy writes with their actual lock. Direct reads and writes already hold 932711.
  const watermark = await legacyMark(c, a.owner_id);
  const prev = await transition(c, a.asset_id);
  const from = prev?.to ?? 'builtin';
  const edges: Record<string, string[]> = {
    builtin: ['freeze-builtin'],
    'freeze-builtin': ['builtin', 'direct'],
    direct: ['freeze-direct'],
    'freeze-direct': ['builtin', 'direct'],
  };
  check(edges[from]?.includes(r.to), 'INVALID_TRANSITION', 409);
  if (r.to === 'direct' && from === 'freeze-builtin') {
    // Never replace the baseline on a repeated upgrade or after a clean reversal.
    const prior = (
      await c.query(
        `SELECT result->>'source' AS source FROM direct_operations WHERE asset_id=$1
      AND result->>'state'='private' AND result ? 'source' ORDER BY (result->>'version')::int ASC LIMIT 1`,
        [a.asset_id],
      )
    ).rows[0];
    check(prior, 'UPGRADE_REQUIRED', 409);
    check(prior.source === watermark, 'RECONCILIATION_REQUIRED', 409);
    const active = await c.query(
      `SELECT FROM direct_revisions a JOIN direct_revisions first ON a.asset_id=first.asset_id
     WHERE a.id=$1 AND first.spec->>'bind_builtin'='true' AND a.spec->>'bundle_sha256'<>first.spec->>'bundle_sha256'`,
      [a.active],
    );
    check(active.rowCount, 'UPGRADE_REQUIRED', 409);
  }
  check(!(r.to === 'builtin' && prev?.dirty), 'RECONCILIATION_REQUIRED', 409);
  const asset = await c.query(
    `UPDATE assets SET version=version+1,updated_at=clock_timestamp()
    WHERE id=$1 AND owner_id=$2 AND version=$3 AND published_revision_id IS NULL AND working_status='private'
    AND hidden_at IS NULL AND deleted_at IS NULL AND EXISTS(SELECT FROM direct_revisions WHERE id=$4 AND asset_id=$1
    AND NOT revoked AND policy=1 AND spec->>'privateLive'='true') RETURNING version`,
    [a.asset_id, a.owner_id, r.version, a.active],
  );
  check(asset.rowCount, 'VERSION_CONFLICT', 409);
  await c.query('UPDATE direct_apps SET generation=generation+1 WHERE asset_id=$1', [a.asset_id]);
  const result = {
    state: 'routed',
    operation_id: r.operation_id,
    asset_id: a.asset_id,
    version: asset.rows[0].version,
    to: r.to,
    dirty: !!prev?.dirty,
  };
  await c.query(
    'INSERT INTO direct_operations(id,owner_id,asset_id,fingerprint,spec,result) VALUES($1,$2,$3,$4,$5,$6)',
    [r.operation_id, a.owner_id, a.asset_id, r.fingerprint, r, result],
  );
  return result;
}
export async function directWrite(c: Tx, id: string) {
  const current = await transition(c, id);
  check(current?.to !== 'freeze-direct' && current?.to !== 'builtin', 'ROUTE_FROZEN', 409);
  // The marker and first post-cutover business write commit or roll back together.
  if (current?.to === 'direct' && !current.dirty)
    await c.query(`UPDATE direct_operations SET result=jsonb_set(result,'{dirty}','true') WHERE id=$1`, [
      current.operation_id,
    ]);
}

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { digest, sessionToken } from '../identity/security.js';
import type { Db } from '../db.js';
import type { Tx } from './direct-core.js';
import { bilingualTitle } from './model.js';
import { builtinPaths, retiredHome } from './experience-package.js';

const kinds: Record<string, string> = { ai_app: 'APP', skill: 'SKILL', agent: 'AGENT' };
const paths = Object.values(kinds).map((k) => '/' + k + '/:author/:slug/');
const legacy = /^\/APP\/[a-zA-Z0-9_-]+\/[a-zA-Z0-9_-]+-[a-f0-9-]{36}\/$/;
const segment = (s: string) =>
  encodeURIComponent(s).replace(/[!'()*]/g, (x) => '%' + x.charCodeAt(0).toString(16).toUpperCase());
export class AddressError extends Error {
  constructor(readonly code: 'PATH_CONFLICT' | 'INVALID_PATH') {
    super(
      code === 'PATH_CONFLICT'
        ? '该账号的 APP、SKILL 或 AGENT 已使用此英文名，或地址已保留。请更换英文名。'
        : '请使用已设置用户名的账号和有效的完整资产名。',
    );
  }
}
export function address(type: string, author: string | undefined, title: string) {
  if (
    !Object.hasOwn(kinds, type) ||
    !author ||
    !/^[A-Za-z][A-Za-z0-9_-]{2,31}$/.test(author) ||
    !title ||
    title.length > 120 ||
    title === '.' ||
    title === '..' ||
    /[\p{Cs}\x00-\x1f\x7f]/u.test(title)
  )
    return;
  return '/' + kinds[type] + '/' + segment(author) + '/' + segment(title) + '/';
}
// Only use the English component of a complete, validated bilingual title.
function routeName(title: string) {
  return (title && bilingualTitle(title).split(' | ')[1]) || title;
}
export function englishKey(title: string) {
  const name = routeName(title).trim();
  if (!bilingualTitle(title) && (!/[a-z]/i.test(name) || /[|｜\p{Script=Han}]/u.test(name))) return '';
  return name.replace(/[A-Z]/g, c => c.toLowerCase());
}
export function previewPath(path: string) {
  return path.endsWith('?preview=1') ? path : path + '?preview=1';
}
function builtinApp(path: string) {
  return path.startsWith('/APP/') && path.endsWith('/') && builtinPaths.has(path);
}
function reserved(path: string, preview = false) {
  if (path === retiredHome) return true;
  return (
    builtinPaths.has(path) || builtinPaths.has(path.replace(/^\/SKILL\//, '/skills/')) || legacy.test(path)
  );
}
export function entry(a: {
  id?: string;
  type: string;
  user_code?: string;
  content: { title: string; experience?: unknown };
  visibility?: string;
  modified?: boolean;
}) {
  if (
    ['deleted', 'hidden', 'team'].includes(a.visibility ?? '') ||
    (a.visibility === 'draft' && !a.content.experience)
  )
    return;
  const path = address(a.type, a.user_code, routeName(a.content.title));
  const hostedPreview =
    !!a.content.experience && (a.modified || ['draft', 'private'].includes(a.visibility ?? ''));
  const suffix = a.modified || hostedPreview ? '?preview=1' : '';
  if (path && !reserved(path, hostedPreview)) return path + suffix;
  // Existing catalog entries for built-ins must keep their full-title details link.
  if (path && builtinApp(path)) {
    const original = address(a.type, a.user_code, a.content.title);
    if (original && !reserved(original)) return original + suffix;
  }
}
export function receipt(origins: ReadonlySet<string>, path?: string) {
  const canonical = 'https://iceblueai.com';
  const origin = origins.has(canonical) ? canonical : origins.values().next().value;
  return path ? { open_url: origin + path } : {};
}
function parsed(path: string) {
  const m = /^\/(APP|SKILL|AGENT)\/([A-Za-z0-9_-]+)\/([^/]+)\/$/.exec(path);
  if (!m) return;
  try {
    const type = Object.keys(kinds).find((t) => kinds[t] === m[1])!;
    const title = decodeURIComponent(m[3]);
    if (address(type, m[2], title) === path) return { author: m[2], type, title };
  } catch {}
}
// Stored operation receipts retain the old full-title path for older CLIs.
export function englishReceipt(url: string) {
  const u = new URL(url);
  const p = parsed(u.pathname);
  if (!p || legacy.test(u.pathname)) return url;
  const path = address(p.type, p.author, routeName(p.title));
  return path && !reserved(path, u.search === '?preview=1') ? u.origin + path + u.search : url;
}
export function returnable(value: string) {
  const path = value.replace(/\?preview=1$/, '');
  return !reserved(path) && !!parsed(path) || legacy.test(path);
}
async function userCode(db: Pick<Db, 'query'>, owner: string) {
  return (await db.query<{ user_code: string }>('SELECT user_code FROM users WHERE id=$1', [owner])).rows[0]
    ?.user_code;
}
// All writers use the same transaction lock, including direct deployments whose
// database role cannot lock rows in users. Read pointers AFTER acquiring it.
export async function guardName(conn: Db | Tx, owner: string, id: string, type: string, title: string) {
  if (!Object.hasOwn(kinds, type)) return;
  const key = englishKey(title);
  if (!key) return;
  const db = conn as Pick<Db, 'query'>;
  await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', ['asset-name:' + owner]);
  const found = await db.query<{ title: string }>(
    `SELECT r.content->>'title' AS title FROM assets a JOIN asset_revisions r
       ON r.asset_id=a.id AND r.id IN (a.published_revision_id,a.working_revision_id)
     WHERE a.owner_id=$1 AND a.id<>$2 AND a.deleted_at IS NULL
       AND a.type IN ('ai_app','skill','agent')`,
    [owner,id],
  );
  if (found.rows.some(r => englishKey(r.title || '') === key)) throw new AddressError('PATH_CONFLICT');
}

export async function reserveName(
  conn: Db | Tx, owner: string, id: string, type: string, title: string, code?: string,
  hostedPreview = false,
) {
  if (!Object.hasOwn(kinds, type)) return;
  await guardName(conn, owner, id, type, title);
  const db = conn as Pick<Db, 'query'>;
  const author = code ?? (await userCode(db, owner));
  if (!author) return;
  const name = routeName(title);
  const path = address(type, author, name);
  if (!path) throw new AddressError('INVALID_PATH');
  if (reserved(path)) {
    // Retired short URLs never resolve. A distinct full-title alias is safe.
    const alias = address(type, author, title);
    if (path === retiredHome && alias && !reserved(alias)) return alias;
    throw new AddressError('PATH_CONFLICT');
  }
  if (!englishKey(title)) {
    await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', ['asset-url:' + owner + ':' + type]);
    const conflict = await db.query(
      `SELECT FROM assets a JOIN asset_revisions r ON r.asset_id=a.id
       AND r.id IN (a.published_revision_id,a.working_revision_id)
       WHERE a.owner_id=$1 AND a.type=$2 AND a.id<>$3 AND a.deleted_at IS NULL
       AND (r.id=a.published_revision_id OR a.working_status='private' OR r.content->'experience'->>'path' IS NOT NULL)
       AND r.content->>'title'=$4 LIMIT 1`, [owner,type,id,title]);
    if (conflict.rows.length) throw new AddressError('PATH_CONFLICT');
  }
  return path;
}
type Target = { id: string; path?: string; revision?: string };
export async function resolveAddress(
  db: Db,
  path: string,
  preview: boolean,
  session: string,
): Promise<Target | undefined> {
  if (legacy.test(path)) return { id: path.slice(-37, -1), path };
  const p = parsed(path);
  if (!p || reserved(path, preview)) return;
  // Unpublished drafts never compete with a public URL. Filter before counting
  // matches so an unauthorized revision cannot affect the caller's result.
  const rows = await db.query<Target & { title: string }>(
    "SELECT a.id,r.id AS revision,r.content->>'title' AS title,r.content->'experience'->>'path' AS path FROM assets a JOIN users u ON u.id=a.owner_id " +
      'JOIN asset_revisions r ON r.asset_id=a.id AND r.id=CASE WHEN $5::boolean THEN a.working_revision_id ' +
      'WHEN a.published_revision_id IS NOT NULL THEN a.published_revision_id ' +
      "WHEN a.working_status='private' AND r.content->'experience'->>'path' IS NULL THEN a.working_revision_id END " +
      " WHERE u.user_code=$1 AND a.type=$2 AND strpos(r.content->>'title',$3)>0 AND u.disabled_at IS NULL " +
      'AND a.deleted_at IS NULL AND a.hidden_at IS NULL AND ' +
      '((NOT $5::boolean AND r.id=a.published_revision_id) OR EXISTS ' +
      '(SELECT FROM sessions s WHERE s.user_id=u.id AND s.token_hash=$4 AND s.expires_at>now()))',
    [p.author, p.type, p.title, session, preview],
  );
  const matches = rows.rows.filter(
    (r) => (r.title === p.title || routeName(r.title) === p.title) && (!builtinApp(path) || r.path),
  );
  if (matches.length !== 1) return;
  const { id, revision, path: original } = matches[0];
  return { id, revision, path: original };
}
export type Detail = (
  req: FastifyRequest,
  reply: FastifyReply,
  id: string,
  revision?: string,
) => Promise<unknown>;
export function registerAddresses(
  app: FastifyInstance,
  db: Db,
  detail: Detail,
  open?: (req: FastifyRequest, reply: FastifyReply, target: Target) => Promise<unknown>,
) {
  const handle = async (req: FastifyRequest, reply: FastifyReply) => {
    reply.header('cache-control', 'private, no-store');
    const path = req.url.split('?')[0];
    const { preview: flag } = req.query as { preview?: string | string[] };
    if (path === retiredHome) return reply.code(404).send();
    const preview = flag === '1';
    if (preview && !legacy.test(path) && !sessionToken(req.headers.cookie) && parsed(path))
      return reply.redirect('/login?sandbox=' + encodeURIComponent(flag === '1' ? path + '?preview=1' : path));
    const target = await resolveAddress(db, path, preview, digest(sessionToken(req.headers.cookie)));
    if (!target) return reply.code(404).send();
    if (target.path) return open ? open(req, reply, target) : reply.code(404).send();
    return detail(req, reply, target.id, target.revision);
  };
  for (const path of paths) app.get(path, handle);
}

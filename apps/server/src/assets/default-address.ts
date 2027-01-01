import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { digest, sessionToken } from '../identity/security.js';
import type { Db } from '../db.js';
import type { Tx } from './direct-core.js';
import { bilingualTitle } from './model.js';
import { builtinPaths } from './experience-package.js';

const kinds: Record<string, string> = { ai_app: 'APP', skill: 'SKILL', agent: 'AGENT' };
const paths = Object.values(kinds).map((k) => '/' + k + '/:author/:slug/');
const legacy = /^\/APP\/[a-zA-Z0-9_-]+\/[a-zA-Z0-9_-]+-[a-f0-9-]{36}\/$/;
const segment = (s: string) =>
  encodeURIComponent(s).replace(/[!'()*]/g, (x) => '%' + x.charCodeAt(0).toString(16).toUpperCase());
export class AddressError extends Error {
  constructor(readonly code: 'PATH_CONFLICT' | 'INVALID_PATH') {
    super(
      code === 'PATH_CONFLICT'
        ? '该用户的同类资产或内置入口已占用此地址。'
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
export const privateHome = '/APP/RexHua/SocioSync/';
function pinned(id?: string) {
  return !!id && digest(id.toLowerCase()) === 'b78db15a76b755b923130be409d21966a9f5f2a903c269f797b849057a918921';
}
// A different hosted draft keeps its full-title alias, never the private home.
export function previewPath(path: string, id?: string, title?: string) {
  if (path !== privateHome) return path.endsWith('?preview=1') ? path : path + '?preview=1';
  if (pinned(id)) return path;
  const alias = title && address('ai_app', 'RexHua', title);
  return alias && !reserved(alias) ? alias + '?preview=1' : undefined;
}
function builtinApp(path: string) {
  return path.startsWith('/APP/') && path.endsWith('/') && builtinPaths.has(path);
}
function reserved(path: string, preview = false) {
  if (preview && builtinApp(path)) return false;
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
  if (path === privateHome && hostedPreview) return previewPath(path, a.id, a.content.title);
  const suffix = a.modified || hostedPreview ? '?preview=1' : '';
  if (path && !reserved(path, hostedPreview)) return path + suffix;
  // Existing catalog entries for built-ins must keep their full-title details link.
  if (path && builtinApp(path) && !a.content.experience) {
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
export function englishReceipt(url: string, id?: string, cleanHome = false) {
  const u = new URL(url);
  const p = parsed(u.pathname);
  if (!p || legacy.test(u.pathname)) return url;
  const path = address(p.type, p.author, routeName(p.title));
  if (path === privateHome && u.search === '?preview=1') {
    if (!pinned(id)) return url;
    return u.origin + path + (cleanHome ? '' : u.search);
  }
  return path && !reserved(path, u.search === '?preview=1') ? u.origin + path + u.search : url;
}
export function returnable(value: string) {
  const path = value.replace(/\?preview=1$/, '');
  return !!parsed(path) || legacy.test(path);
}
async function userCode(db: Pick<Db, 'query'>, owner: string) {
  return (await db.query<{ user_code: string }>('SELECT user_code FROM users WHERE id=$1', [owner])).rows[0]
    ?.user_code;
}
// Both writers serialize against the same owner and kind before checking revision pointers.
export async function reserveName(
  conn: Db | Tx,
  owner: string,
  id: string,
  type: string,
  title: string,
  code?: string,
  hostedPreview = false,
) {
  if (!Object.hasOwn(kinds, type)) return;
  const db = conn as Pick<Db, 'query'>;
  const author = code ?? (await userCode(db, owner));
  if (!author) return;
  const name = routeName(title);
  const path = address(type, author, name);
  if (!path) throw new AddressError('INVALID_PATH');
  if (reserved(path, hostedPreview)) throw new AddressError('PATH_CONFLICT');
  await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', ['asset-url:' + owner + ':' + type]);
  const found = await db.query<{ title: string; hosted: boolean }>(
    "SELECT r.content->>'title' AS title,r.content->'experience'->>'path' IS NOT NULL AS hosted FROM assets a JOIN asset_revisions r ON r.asset_id=a.id AND r.id IN(a.published_revision_id,a.working_revision_id) " +
      'WHERE a.owner_id=$1 AND a.type=$2 AND a.id<>$3 AND a.deleted_at IS NULL AND ' +
      "(r.id=a.published_revision_id OR a.working_status='private' OR r.content->'experience'->>'path' IS NOT NULL) AND " +
      "strpos(r.content->>'title',$4)>0",
    [owner, type, id, name],
  );
  if (
    found.rows.some(
      (r) => r.title === title || (routeName(r.title) === name && (!builtinApp(path) || r.hosted)),
    )
  )
    throw new AddressError('PATH_CONFLICT');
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
  if (path === privateHome) preview = true;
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
  if (path === privateHome && !pinned(id)) return;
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
    if (path === privateHome && Array.isArray(flag)) return reply.code(400).send();
    const preview = path === privateHome || flag === '1';
    if (preview && !legacy.test(path) && !sessionToken(req.headers.cookie) && parsed(path))
      return reply.redirect('/login?sandbox=' + encodeURIComponent(flag === '1' ? path + '?preview=1' : path));
    const target = await resolveAddress(db, path, preview, digest(sessionToken(req.headers.cookie)));
    if (!target) return reply.code(404).send();
    if (target.path) return open ? open(req, reply, target) : reply.code(404).send();
    return detail(req, reply, target.id, target.revision);
  };
  for (const path of paths) app.get(path, handle);
}

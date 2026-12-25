import type { Db } from '../db.js';
import { uuid as uuidPattern } from '../assets/model.js';

// IB-01/04 tag visibility rules. Names are never merged across owners: a tag is
// a stable id owned by one user, and "public" is a live state derived only from
// currently visible published revisions.

export type TagStatus = 'active' | 'disabled' | 'isolated';
export type Candidate = { id: string; name: string; scope: 'mine' | 'public' };
export type TagSelection = { name?: string; id?: string };
export type PlannedTag = { tagId: string; ownerId: string; original: string; position: number };

export class TagPolicyError extends Error {
  code: 'TAG_INVALID' | 'TAG_DISABLED' | 'TAG_AMBIGUOUS';
  candidates?: Candidate[];
  constructor(code: TagPolicyError['code'], message: string, candidates?: Candidate[]) {
    super(message);
    this.code = code;
    if (candidates) this.candidates = candidates;
  }
}

export const canonicalTag = (value: string) => value.trim().replace(/\s+/gu, ' ').toLowerCase();
export const displayTag = (value: unknown) => String(value ?? '').trim().replace(/\s+/gu, ' ');
const validLabel = (value: string) => !!value && value.length <= 40 && !/[,，、\p{Cc}]/u.test(value);

// Visible public reference: the binding sits on the revision that is currently
// the published revision of a live (not deleted/hidden, author not disabled) asset.
export const sharedPredicate = (alias: string) => `EXISTS (
  SELECT 1 FROM asset_revision_tags art
  JOIN assets a ON a.id = art.asset_id
  JOIN users u ON u.id = a.owner_id
  WHERE art.tag_id = ${alias}.id
    AND a.published_revision_id = art.revision_id
    AND a.deleted_at IS NULL AND a.hidden_at IS NULL AND u.disabled_at IS NULL
)`;

type TagRow = {
  id: string; owner_id: string | null; origin: 'owner' | 'legacy';
  canonical: string; display_name: string; status: TagStatus;
};

export async function isShared(db: Db, tagId: string): Promise<boolean> {
  return Boolean((await db.query<{ ok: boolean }>(`SELECT ${sharedPredicate('t')} AS ok FROM tags t WHERE t.id=$1`, [tagId])).rows[0]?.ok);
}

// Accepts the machine JSON form: ["名称", {"id":"uuid"}] and the legacy string form.
export function parseTagSelections(raw: unknown): TagSelection[] {
  if (raw === undefined || raw === null) return [];
  if (typeof raw === 'string') {
    return raw.split(/[,，、]/u).map(displayTag).filter(Boolean).map(name => ({ name }));
  }
  if (!Array.isArray(raw)) throw new TagPolicyError('TAG_INVALID', '标签必须是名称数组或标签 ID 对象数组。');
  const selections: TagSelection[] = [];
  for (const item of raw) {
    if (typeof item === 'string') {
      const name = displayTag(item);
      if (!validLabel(name)) throw new TagPolicyError('TAG_INVALID', '每个标签最多 40 个字符，且不能包含逗号、顿号或控制字符。');
      selections.push({ name });
    } else if (item && typeof item === 'object') {
      const id = (item as Record<string, unknown>).id ?? (item as Record<string, unknown>).tag_id;
      if (typeof id !== 'string' || !uuidPattern.test(id)) throw new TagPolicyError('TAG_INVALID', '标签 ID 格式不正确。');
      selections.push({ id });
    } else {
      throw new TagPolicyError('TAG_INVALID', '标签项必须是名称或 {"id":"标签ID"}。');
    }
  }
  return selections;
}

export function selectionsFromText(text: string): TagSelection[] {
  return text.split(/[,，、]/u).map(displayTag).filter(Boolean).map(name => ({ name }));
}

async function tagById(db: Db, id: string): Promise<TagRow | undefined> {
  // FOR UPDATE serializes concurrent admin disable with new bindings on PostgreSQL.
  return (await db.query<TagRow>('SELECT id,owner_id,origin,canonical,display_name,status FROM tags WHERE id=$1 FOR UPDATE', [id])).rows[0];
}

// Resolve author selections to stable tag ids inside the write transaction.
// New owner words are inserted here so revision, words and bindings commit (or
// roll back) together. An invalid/stale id never falls back to name creation.
export async function planTags(
  db: Db,
  owner: string,
  selections: TagSelection[],
  priorRevisionId: string | null = null,
): Promise<{ labels: string[]; bindings: PlannedTag[] }> {
  const prior = priorRevisionId
    ? (await db.query<{ tag_id: string; owner_id: string; original: string; position: number }>('SELECT tag_id, owner_id, original, position FROM asset_revision_tags WHERE revision_id=$1 ORDER BY position', [priorRevisionId])).rows
    : [];
  const labels: string[] = [];
  const bindings: PlannedTag[] = [];
  const seenNames = new Set<string>();
  const seenIds = new Set<string>();
  let position = 0;
  // Note: an empty selection list means the caller explicitly cleared tags; callers
  // that do not modify tags pass the previous content's names so ids carry by match.

  const carry = (tag: TagRow, original: string): void => {
    if (seenIds.has(tag.id)) return;
    seenIds.add(tag.id);
    labels.push(original);
    bindings.push({ tagId: tag.id, ownerId: tag.owner_id ?? owner, original, position });
    position += 1;
  };

  for (const selection of selections) {
    if (selection.id) {
      if (!uuidPattern.test(selection.id)) throw new TagPolicyError('TAG_INVALID', '标签 ID 格式不正确；不会按名称自动新建或改绑。');
      const tag = await tagById(db, selection.id);
      if (!tag || tag.status === 'isolated') {
        throw new TagPolicyError('TAG_INVALID', '所选标签已失效，请刷新候选后重试；不会按名称自动新建或改绑。');
      }
      const carried = prior.some(p => p.tag_id === tag.id);
      if (!carried) {
        if (tag.status === 'disabled') throw new TagPolicyError('TAG_DISABLED', '该公共标签已停用，不能新增关联；已有引用保留，可移除后重试。');
        if (tag.owner_id !== owner && !(await isShared(db, tag.id))) {
          throw new TagPolicyError('TAG_INVALID', '该标签当前没有可见公开引用，不能用于新增关联。');
        }
      }
      carry(tag, carried ? (prior.find(p => p.tag_id === tag.id)?.original ?? tag.display_name) : tag.display_name);
      continue;
    }

    const name = displayTag(selection.name ?? '');
    if (!validLabel(name)) throw new TagPolicyError('TAG_INVALID', '每个标签最多 40 个字符，且不能包含逗号、顿号或控制字符。');
    const key = canonicalTag(name);
    if (seenNames.has(key)) continue;
    seenNames.add(key);

    // Unchanged positions keep the previously bound id (and original spelling),
    // even when the word has since been disabled by an administrator.
    const previous = prior.find(p => canonicalTag(p.original) === key);
    if (previous) {
      const tag = await tagById(db, previous.tag_id);
      if (tag) { carry(tag, previous.original); continue; }
    }

    const own = (await db.query<TagRow>('SELECT id,owner_id,origin,canonical,display_name,status FROM tags WHERE owner_id=$1 AND canonical=$2 FOR UPDATE', [owner, key])).rows[0];
    if (own?.status === 'disabled') {
      throw new TagPolicyError('TAG_DISABLED', '你的同名标签已随公共治理停用，不能新增关联；请刷新候选或改用其他标签。');
    }
    const publicMatches = (await db.query<TagRow>(
      `SELECT t.id,t.owner_id,t.origin,t.canonical,t.display_name,t.status FROM tags t
       WHERE t.owner_id IS NOT NULL AND t.owner_id<>$1 AND t.canonical=$2 AND t.status='active' AND ${sharedPredicate('t')}
       FOR UPDATE OF t`,
      [owner, key],
    )).rows;
    const matches: TagRow[] = [...(own && own.status === 'active' ? [own] : []), ...publicMatches];
    if (matches.length > 1) {
      throw new TagPolicyError('TAG_AMBIGUOUS', '存在多个同名标签，请按 ID 明确选择「我的」或「公共」标签后重试。',
        matches.map(t => ({ id: t.id, name: t.display_name, scope: t.owner_id === owner ? 'mine' : 'public' })));
    }
    if (matches.length === 1) { carry(matches[0], name); continue; }

    const legacyDisabled = (await db.query<{ ok: number }>(
      `SELECT 1 AS ok FROM tags WHERE owner_id IS NULL AND canonical=$1 AND status='disabled'`, [key])).rows[0];
    if (legacyDisabled) throw new TagPolicyError('TAG_DISABLED', '该名称对应已停用的历史公共标签，不能新增关联。');

    const created = (await db.query<TagRow>(
      `INSERT INTO tags (id,owner_id,origin,canonical,display_name,status)
       VALUES (gen_random_uuid(),$1,'owner',$2,$3,'active')
       ON CONFLICT (owner_id,canonical) DO UPDATE SET canonical=EXCLUDED.canonical
       RETURNING id,owner_id,origin,canonical,display_name,status`,
      [owner, key, name],
    )).rows[0];
    carry(created, name);
  }
  return { labels, bindings };
}

// Candidate library for the signed-in editor / manage token. The owner always
// sees all of their own active words (including explicit unbound words and
// draft/private-only words); other owners see only currently shared active words.
export async function listCandidates(db: Db, owner: string): Promise<Candidate[]> {
  const rows = (await db.query<{ id: string; name: string; mine: boolean }>(
    `SELECT t.id, t.display_name AS name, (t.owner_id=$1) AS mine
     FROM tags t
     WHERE t.status='active' AND (
       t.owner_id=$1
       OR (t.owner_id IS NOT NULL AND ${sharedPredicate('t')})
     )
     ORDER BY (t.owner_id=$1) DESC, lower(t.display_name), t.id`,
    [owner],
  )).rows;
  return rows.map(r => ({ id: r.id, name: r.name, scope: r.mine ? 'mine' as const : 'public' as const }));
}

export type AdminTagRow = {
  id: string; display_name: string; canonical: string; status: TagStatus;
  origin: 'owner' | 'legacy'; owner_id: string | null; owner_name: string | null;
  shared: boolean; bound_refs: number;
};

export async function listAdminRows(db: Db): Promise<AdminTagRow[]> {
  return (await db.query<AdminTagRow>(
    `SELECT t.id,t.display_name,t.canonical,t.status,t.origin,t.owner_id,u.nickname AS owner_name,
            ${sharedPredicate('t')} AS shared,
            (SELECT count(*)::int FROM asset_revision_tags art
             JOIN assets a ON a.id=art.asset_id JOIN users u ON u.id=a.owner_id
             WHERE art.tag_id=t.id AND a.published_revision_id=art.revision_id
               AND a.deleted_at IS NULL AND a.hidden_at IS NULL AND u.disabled_at IS NULL) AS bound_refs
     FROM tags t LEFT JOIN users u ON u.id=t.owner_id
     WHERE t.status<>'isolated' AND (
       ${sharedPredicate('t')} OR (t.origin='legacy' AND t.status='disabled')
     )
     ORDER BY shared DESC, t.status, lower(t.display_name), t.id`,
  )).rows;
}

// Admin governance changes the public display/state of a public word only.
// Revision content and private draft original text are never rewritten.
export async function adminRename(db: Db, id: string, name: string): Promise<boolean> {
  const clean = displayTag(name);
  if (!validLabel(clean)) return false;
  return Boolean((await db.query(
    `UPDATE tags SET display_name=$2, updated_at=now()
     WHERE id=$1 AND status<>'isolated' AND (${sharedPredicate('tags')} OR (origin='legacy' AND status='disabled'))
     RETURNING id`,
    [id, clean],
  )).rows[0]);
}

export async function adminSetStatus(db: Db, id: string, status: 'active' | 'disabled'): Promise<boolean> {
  return Boolean((await db.query(
    `UPDATE tags SET status=$2, updated_at=now()
     WHERE id=$1 AND status<>'isolated' AND (${sharedPredicate('tags')} OR (origin='legacy' AND status='disabled'))
     RETURNING id`,
    [id, status],
  )).rows[0]);
}

// Map published revision positions to the current public display names.
// Falls back to the stored original text when bindings are absent.
export async function publicLabels(db: Db, revisionId: string, raw: string[]): Promise<string[]> {
  if (!raw.length || !revisionId) return raw;
  const rows = (await db.query<{ position: number; display_name: string }>(
    `SELECT art.position, t.display_name FROM asset_revision_tags art
     JOIN tags t ON t.id=art.tag_id WHERE art.revision_id=$1 ORDER BY art.position`,
    [revisionId],
  )).rows;
  if (!rows.length) return raw;
  const byPosition = new Map(rows.map(r => [r.position, r.display_name]));
  return raw.map((label, i) => byPosition.get(i) ?? label);
}

// Batch form of publicLabels for list endpoints: returns revision -> display names by position.
export async function publicLabelsBatch(db: Db, revisionIds: string[]): Promise<Map<string, string[]>> {
  const result = new Map<string, string[]>();
  const ids = [...new Set(revisionIds.filter(Boolean))];
  if (!ids.length) return result;
  const rows = (await db.query<{ revision_id: string; position: number; display_name: string }>(
    `SELECT art.revision_id, art.position, t.display_name FROM asset_revision_tags art
     JOIN tags t ON t.id=art.tag_id WHERE art.revision_id = ANY($1::uuid[]) ORDER BY art.revision_id, art.position`,
    [ids],
  )).rows;
  for (const row of rows) {
    const list = result.get(row.revision_id) ?? [];
    list[row.position] = row.display_name;
    result.set(row.revision_id, list);
  }
  return result;
}

// Rewrite one list item's content.tags in place using the batch display map.
export function applyPublicNames(content: { tags?: string }, revisionId: string, names: Map<string, string[]>): void {
  const raw = typeof content.tags === 'string' ? content.tags.split(/[,，、]/u).map(t => t.trim()).filter(Boolean) : [];
  if (!raw.length) return;
  const mapped = names.get(revisionId);
  if (!mapped?.length) return;
  content.tags = raw.map((label, i) => mapped[i] ?? label).join(', ');
}

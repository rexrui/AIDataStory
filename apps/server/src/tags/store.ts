import type { Db } from '../db.js';
import { uuid as uuidPattern } from '../assets/model.js';

// IB-21 · 016 全平台统一标签：词库无个人归属，规范名全局唯一。
// 未绑定词、仅草稿/私有稿使用的词以及撤回最后公开引用的词都保留在共享词库中；
// 资产本身仍逐项鉴权，词库接口不返回创建者、私有引用或全库使用量。
// 015 的按账号旧 ID 通过 tag_id_aliases 继续可解析，历史原文保存在 content 与 original。

export type TagStatus = 'active' | 'disabled' | 'isolated';
// scope 仅为兼容旧 CLI/网页保留的静态标记；统一词库中的可用词一律返回 'public'。
export type Candidate = { id: string; name: string; scope: 'public' };
export type TagSelection = { name?: string; id?: string };
export type PlannedTag = { tagId: string; selectedId?: string; ownerId: string; original: string; position: number };

export class TagPolicyError extends Error {
  code: 'TAG_INVALID' | 'TAG_DISABLED' | 'TAG_AMBIGUOUS';
  candidates?: Candidate[];
  constructor(code: TagPolicyError['code'], message: string, candidates?: Candidate[]) {
    super(message);
    this.code = code;
    if (candidates) this.candidates = candidates;
  }
}

// Match migration 016: collapse whitespace runs first, then trim, then lowercase.
export const canonicalTag = (value: string) => value.replace(/\s+/gu, ' ').trim().toLowerCase();
export const displayTag = (value: unknown) => String(value ?? '').trim().replace(/\s+/gu, ' ');
const validLabel = (value: string) => !!value && value.length <= 40 && !/[,，、\p{Cc}]/u.test(value);

// 当前可见公开引用判定（仅用于管理页公开计数等服务端聚合，不用于候选归属）。
export const sharedPredicate = (alias: string) => `EXISTS (
  SELECT 1 FROM asset_revision_tags art
  JOIN assets a ON a.id = art.asset_id
  JOIN users u ON u.id = a.owner_id
  WHERE art.tag_id = ${alias}.id
    AND a.published_revision_id = art.revision_id
    AND a.deleted_at IS NULL AND a.hidden_at IS NULL AND u.disabled_at IS NULL
)`;

type TagRow = {
  id: string; origin: 'owner' | 'legacy' | 'platform';
  canonical: string; display_name: string; status: TagStatus;
};

// 旧客户端传入 015 按账号 ID 时，经别名表解析到归并后的主 ID。
async function resolveTagId(db: Db, id: string): Promise<{ tag: TagRow; aliased: boolean } | undefined> {
  const direct = (await db.query<TagRow>(
    'SELECT id,origin,canonical,display_name,status FROM tags WHERE id=$1 FOR UPDATE', [id])).rows[0];
  if (direct) return { tag: direct, aliased: false };
  const aliased = (await db.query<TagRow>(
    `SELECT t.id,t.origin,t.canonical,t.display_name,t.status
     FROM tag_id_aliases a JOIN tags t ON t.id=a.tag_id
     WHERE a.old_id=$1 FOR UPDATE OF t`, [id])).rows[0];
  return aliased ? { tag: aliased, aliased: true } : undefined;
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

// 事务内把作者选择解析为平台稳定标签 ID。保留原调用签名（owner 仅用于绑定上的资产作者）。
// 未知/失效 ID 一律拒写，不按名称补建；名称未命中时在唯一约束下创建平台词。
export async function planTags(
  db: Db,
  owner: string,
  selections: TagSelection[],
  priorRevisionId: string | null = null,
): Promise<{ labels: string[]; bindings: PlannedTag[] }> {
  const prior = priorRevisionId
    ? (await db.query<{ tag_id: string; selected_id: string; original: string; position: number }>(
      'SELECT tag_id, selected_id, original, position FROM asset_revision_tags WHERE revision_id=$1 ORDER BY position', [priorRevisionId])).rows
    : [];
  const labels: string[] = [];
  const bindings: PlannedTag[] = [];
  const seenNames = new Set<string>();
  const seenIds = new Set<string>();
  let position = 0;
  // 空选择数组表示调用方显式清空标签；不改标签的写路径会传入原 content 中的名称以保留 ID。

  const carry = (tag: TagRow, original: string, selectedId?: string): void => {
    if (seenIds.has(tag.id)) return;
    seenIds.add(tag.id);
    labels.push(original);
    bindings.push({ tagId: tag.id, selectedId: selectedId ?? tag.id, ownerId: owner, original, position });
    position += 1;
  };

  for (const selection of selections) {
    if (selection.id) {
      if (!uuidPattern.test(selection.id)) throw new TagPolicyError('TAG_INVALID', '标签 ID 格式不正确；不会按名称自动新建或改绑。');
      const resolved = await resolveTagId(db, selection.id);
      if (!resolved || resolved.tag.status === 'isolated') {
        throw new TagPolicyError('TAG_INVALID', '所选标签已失效，请刷新候选后重试；不会按名称自动新建或改绑。');
      }
      const { tag } = resolved;
      // 旧修订上已保留的选择允许随新版本继续，即使该词后来被停用。
      const carried = prior.some(p => p.tag_id === tag.id || p.selected_id === selection.id);
      if (!carried && tag.status === 'disabled') {
        throw new TagPolicyError('TAG_DISABLED', '该平台标签已停用，不能新增关联；已有引用保留，可移除后重试。');
      }
      const previous = prior.find(p => p.selected_id === selection.id || p.tag_id === tag.id);
      carry(tag, previous?.original ?? tag.display_name, selection.id);
      continue;
    }

    const name = displayTag(selection.name ?? '');
    if (!validLabel(name)) throw new TagPolicyError('TAG_INVALID', '每个标签最多 40 个字符，且不能包含逗号、顿号或控制字符。');
    const key = canonicalTag(name);
    if (seenNames.has(key)) continue;
    seenNames.add(key);

    // 未改动的位置优先沿用旧绑定及其原始拼写/选择 ID。
    const previous = prior.find(p => canonicalTag(p.original) === key && !seenIds.has(p.tag_id));
    if (previous) {
      const tag = (await db.query<TagRow>(
        'SELECT id,origin,canonical,display_name,status FROM tags WHERE id=$1 FOR UPDATE', [previous.tag_id])).rows[0];
      if (tag) { carry(tag, previous.original, previous.selected_id); continue; }
    }

    // 全局规范名唯一索引是 partial（不含 isolated）；名称解析同样排除隔离词，
    // 允许隔离词与正常词同名共存。
    const existing = (await db.query<TagRow>(
      `SELECT id,origin,canonical,display_name,status FROM tags
       WHERE canonical=$1 AND status<>'isolated' ORDER BY id LIMIT 1 FOR UPDATE`, [key])).rows[0];
    if (existing) {
      if (existing.status === 'disabled') throw new TagPolicyError('TAG_DISABLED', '该平台标签已停用，不能新增关联；请刷新候选或改用其他标签。');
      carry(existing, name);
      continue;
    }

    // 并发同名创建由 partial 唯一索引 tags_canonical_uniq 兜底；冲突目标必须带相同谓词。
    const created = (await db.query<TagRow>(
      `INSERT INTO tags (id,origin,canonical,display_name,status)
       VALUES (gen_random_uuid(),'platform',$1,$2,'active')
       ON CONFLICT (canonical) WHERE status<>'isolated'
       DO UPDATE SET canonical=EXCLUDED.canonical
       RETURNING id,origin,canonical,display_name,status`,
      [key, name])).rows[0];
    if (created.status !== 'active') throw new TagPolicyError('TAG_DISABLED', '标签已停用。');
    carry(created, name);
  }
  if (labels.join(', ').length > 240) throw new TagPolicyError('TAG_INVALID', '标签总长度不能超过 240 个字符。');
  return { labels, bindings };
}

// 全平台候选词库：所有启用的统一词（含未绑定、草稿/私稿词），不返回归属与用量。
// owner 参数仅为保持调用签名；旧客户端兼容地收到 scope:"public"。
export async function listCandidates(db: Db, _owner?: string): Promise<Candidate[]> {
  const rows = (await db.query<{ id: string; name: string }>(
    `SELECT id, display_name AS name FROM tags
     WHERE status='active'
     ORDER BY lower(display_name), id`,
  )).rows;
  return rows.map(r => ({ id: r.id, name: r.name, scope: 'public' as const }));
}

// 网页后台显式建词：平台共用、幂等；停用规范名返回冲突。
export async function createSharedWord(db: Db, name: string): Promise<{ id: string; name: string; created: boolean } | { disabled: boolean }> {
  const clean = displayTag(name);
  if (!validLabel(clean)) throw new TagPolicyError('TAG_INVALID', '标签须为 1–40 个字符，且不含逗号、顿号或控制字符。');
  const key = canonicalTag(clean);
  const existing = (await db.query<{ id: string; name: string; status: TagStatus }>(
    `SELECT id, display_name AS name, status FROM tags
     WHERE canonical=$1 AND status<>'isolated' ORDER BY id LIMIT 1`, [key])).rows[0];
  if (existing) {
    if (existing.status === 'disabled') return { disabled: true };
    return { id: existing.id, name: existing.name, created: false };
  }
  const row = (await db.query<{ id: string; display_name: string; status:TagStatus }>(
    `INSERT INTO tags (id,origin,canonical,display_name,status)
     VALUES (gen_random_uuid(),'platform',$1,$2,'active')
     ON CONFLICT (canonical) WHERE status<>'isolated'
     DO UPDATE SET canonical=EXCLUDED.canonical
     RETURNING id, display_name,status`, [key, clean])).rows[0];
  if(row.status!=='active')return {disabled:true};
  return { id: row.id, name: row.display_name, created: true };
}

export type AdminTagRow = {
  id: string; display_name: string; canonical: string; status: TagStatus;
  origin: 'owner' | 'legacy' | 'platform'; public_refs: number; governable: boolean;
};

// 管理后台只给公开引用计数（当前可见公开修订），不返回创建者或私有/历史用量。
export async function listAdminRows(db: Db): Promise<AdminTagRow[]> {
  return (await db.query<AdminTagRow>(
    `SELECT t.id,t.display_name,t.canonical,t.status,t.origin,
            (SELECT count(*)::int FROM asset_revision_tags art
             JOIN assets a ON a.id=art.asset_id JOIN users u ON u.id=a.owner_id
             WHERE art.tag_id=t.id AND a.published_revision_id=art.revision_id
               AND a.deleted_at IS NULL AND a.hidden_at IS NULL AND u.disabled_at IS NULL) AS public_refs,
            (t.status <> 'isolated') AS governable
     FROM tags t
     ORDER BY (t.status='isolated'), lower(t.display_name), t.id`,
  )).rows;
}

export type RenameResult = { ok: true; id: string } | { ok: false; reason: 'invalid' | 'duplicate' | 'missing' };

// 管理员改公共展示名时同步规范名；与另一规范名冲突返回 duplicate（路由层给 409）。
export async function renameTag(db: Db, id: string, name: string): Promise<RenameResult> {
  const clean = displayTag(name);
  if (!validLabel(clean)) return { ok: false, reason: 'invalid' };
  const key = canonicalTag(clean);
  const current = (await db.query<{ id: string; status: TagStatus }>(
    'SELECT id,status FROM tags WHERE id=$1 FOR UPDATE', [id])).rows[0];
  if (!current || current.status === 'isolated') return { ok: false, reason: 'missing' };
  const clash = (await db.query<{ id: string }>(
    `SELECT id FROM tags WHERE canonical=$1 AND id<>$2 AND status<>'isolated'`, [key, id])).rows[0];
  if (clash) return { ok: false, reason: 'duplicate' };
  const row = (await db.query<{ id: string }>(
    `UPDATE tags SET display_name=$2, canonical=$3, updated_at=now() WHERE id=$1 RETURNING id`,
    [id, clean, key])).rows[0];
  return row ? { ok: true, id: row.id } : { ok: false, reason: 'missing' };
}

// 保持旧调用签名（tag-discovery 等测试与既有模块使用布尔返回）。
export async function adminRename(db: Db, id: string, name: string): Promise<boolean> {
  const result = await renameTag(db, id, name);
  return result.ok;
}

export async function adminSetStatus(db: Db, id: string, status: 'active' | 'disabled'): Promise<boolean> {
  return Boolean((await db.query(
    `UPDATE tags SET status=$2, updated_at=now()
     WHERE id=$1 AND status<>'isolated'
     RETURNING id`,
    [id, status],
  )).rows[0]);
}

// Map revision positions to the current display names (post-merge tag ids).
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

-- IB-21 · 016 全平台统一标签：按当前展示名规范归并 015 的按账号词库。
-- 规则（Sprint-03 SA + 归并复核）：
--   * 规范名 = 先把连续空白压缩为一个空格，再 trim，最后小写。
--   * 按 canonical(display_name) 分组；同组停用优先作为主 ID，其次最早创建、同时间取最小 ID。
--   * isolated 历史词保持隔离待核：即使与正常词同名也不参与归并，且被排除在全局唯一索引外。
--   * 归并前先删除 015 的所有者命名空间唯一索引，避免规范化改名碰撞。
--   * 建立 old_id -> 主 ID 别名；asset_revision_tags.tag_id 重指主 ID，
--     同修订碰撞保留最早位置；selected_id、original 与历史修订原样保留。
--   * 移除 tags.owner_id 与用户级联（标签不随作者注销删除），非隔离词规范名全局唯一。
-- 本迁移由 ads_schema_migrations 账本保证只执行一次，文件内也自写账本以便手工执行。
BEGIN;

-- 旧 ID（015 的按账号标签 UUID）到归并后主 ID 的归档映射，旧客户端可继续提交原 ID。
CREATE TABLE IF NOT EXISTS tag_id_aliases (
  old_id     uuid PRIMARY KEY,
  tag_id     uuid NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
  reason     text NOT NULL DEFAULT 'merge-016',
  created_at timestamptz NOT NULL DEFAULT now()
);

-- 归并前先移除 015 的所有者命名空间索引/外键/列，避免后续规范化更新触发旧碰撞。
DROP INDEX IF EXISTS tags_owner_canonical_uniq;
DROP INDEX IF EXISTS tags_legacy_canonical_uniq;
DROP INDEX IF EXISTS tags_owner_idx;
ALTER TABLE tags DROP CONSTRAINT IF EXISTS tags_owner_id_fkey;
ALTER TABLE tags DROP COLUMN IF EXISTS owner_id;

-- 规范名表达式：先压缩空白，再 trim，再小写。
-- 非隔离词按“当前展示名”的规范名归组并选出稳定主 ID：最早创建优先，同时间取最小 ID。
-- 组内任一停用词只影响“合并后状态”（any_disabled），不改变主 ID 选择（SRE 归并复核）。
CREATE TEMP TABLE _tag_merge_primary ON COMMIT DROP AS
SELECT lower(btrim(regexp_replace(display_name, '[[:space:]]+', ' ', 'g'))) AS gkey,
       (array_agg(id ORDER BY created_at ASC, id ASC))[1] AS primary_id,
       bool_or(status = 'disabled') AS any_disabled
FROM tags
WHERE status <> 'isolated'
GROUP BY 1;

-- 每个非隔离旧 ID 到其主 ID 的映射（主 ID 自身也是一行）。
CREATE TEMP TABLE _tag_merge_map ON COMMIT DROP AS
SELECT t.id AS old_id, p.gkey, p.primary_id, (t.id = p.primary_id) AS is_primary
FROM tags t
JOIN _tag_merge_primary p
  ON p.gkey = lower(btrim(regexp_replace(t.display_name, '[[:space:]]+', ' ', 'g')))
WHERE t.status <> 'isolated';

-- 同一修订若绑定了将被归并到同一主 ID 的多个词（跨账号同名），只保留最早位置的一条。
CREATE TEMP TABLE _tag_binding_dedup ON COMMIT DROP AS
SELECT art.revision_id, art.position,
       row_number() OVER (PARTITION BY art.revision_id, m.primary_id
                          ORDER BY art.position ASC, art.tag_id ASC) AS rn
FROM asset_revision_tags art
JOIN _tag_merge_map m ON m.old_id = art.tag_id;

-- Keep the removed positions with the surviving binding so readiness can
-- distinguish a legitimate merge from a partially lost revision.
ALTER TABLE asset_revision_tags ADD COLUMN IF NOT EXISTS merged_slots jsonb NOT NULL DEFAULT '[]';
-- Record the exact ordered old IDs independently of the expanded display slots.
ALTER TABLE asset_revision_tags ADD COLUMN IF NOT EXISTS merged_ids uuid[];
WITH retired AS (
  SELECT art.revision_id,m.primary_id,
    array_agg(art.selected_id ORDER BY art.position) AS ids,
    jsonb_agg(jsonb_build_object('position',art.position,'original',art.original,
       'selected_id',art.selected_id) ORDER BY art.position) AS slots
  FROM asset_revision_tags art
  JOIN _tag_binding_dedup d USING (revision_id,position)
  JOIN _tag_merge_map m ON art.tag_id=m.old_id
  WHERE d.rn>1 GROUP BY art.revision_id,m.primary_id
)
UPDATE asset_revision_tags b SET merged_slots=r.slots,merged_ids=array_prepend(b.selected_id,r.ids)
FROM retired r, _tag_merge_map m, _tag_binding_dedup d
WHERE b.revision_id=r.revision_id AND b.tag_id=m.old_id AND m.primary_id=r.primary_id
  AND d.revision_id=b.revision_id AND d.position=b.position AND d.rn=1;

DELETE FROM asset_revision_tags art
USING _tag_binding_dedup d
WHERE art.revision_id = d.revision_id AND art.position = d.position AND d.rn > 1;

-- 归档所有被归并掉的旧 ID（ON CONFLICT 支持重复演练）。
INSERT INTO tag_id_aliases(old_id, tag_id, reason)
SELECT m.old_id, m.primary_id, 'merge-016'
FROM _tag_merge_map m
WHERE NOT m.is_primary
ON CONFLICT (old_id) DO NOTHING;

-- 重指存活绑定到主 ID；selected_id 刻意不改，保留用户当时选择的原始 ID。
UPDATE asset_revision_tags art
SET tag_id = m.primary_id
FROM _tag_merge_map m
WHERE art.tag_id = m.old_id AND m.old_id <> m.primary_id;

-- 主行收口规范名与停用状态（同组任一停用则主词停用，旧引用仍保留）。
UPDATE tags t
SET canonical = p.gkey,
    status = CASE WHEN p.any_disabled THEN 'disabled' ELSE 'active' END,
    updated_at = now()
FROM _tag_merge_primary p
WHERE t.id = p.primary_id;

-- 隔离词只规范化 canonical（同样先压缩后 trim），继续隔离；允许与正常词同名。
UPDATE tags
SET canonical = lower(btrim(regexp_replace(display_name, '[[:space:]]+', ' ', 'g'))),
    updated_at = now()
WHERE status = 'isolated';

-- 删除已被归并的非主词（绑定均已重指；别名 old_id 不引用 tags，故不阻碍删除）。
DELETE FROM tags t
USING _tag_merge_map m
WHERE t.id = m.old_id AND NOT m.is_primary;

-- 放开 origin 取值：016 之后新建的平台统一词使用 'platform'。
ALTER TABLE tags DROP CONSTRAINT IF EXISTS tags_origin_check;
ALTER TABLE tags ADD CONSTRAINT tags_origin_check CHECK (origin IN ('owner', 'legacy', 'platform'));

-- 非隔离词规范名全平台唯一；isolated 不参与唯一约束，可与正常词同名共存待核。
CREATE UNIQUE INDEX IF NOT EXISTS tags_canonical_uniq
  ON tags(canonical) WHERE status <> 'isolated';
CREATE INDEX IF NOT EXISTS tag_aliases_tag_idx ON tag_id_aliases(tag_id);

-- 自写迁移账本，保证手工执行 016 也有记录；应用启动时的账本写入幂等。
CREATE TABLE IF NOT EXISTS ads_schema_migrations(filename text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now());
INSERT INTO ads_schema_migrations(filename) VALUES ('016-platform-tags.sql') ON CONFLICT DO NOTHING;

COMMIT;

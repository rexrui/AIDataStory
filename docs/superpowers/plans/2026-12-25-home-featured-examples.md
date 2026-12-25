# 首页选例 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 首页优先展示视频同款复刻、品牌玩伴、视频精剪与拼接。

**Architecture:** 只调整首页公开查询的排序。保持可见性检查、公开版本字段、时间排序回退和无候选静态卡片。

**Tech Stack:** Node.js 24、TypeScript、PostgreSQL、PGlite。

## Global Constraints

不改 Prompt、AI App、发现页、CLI 或线上资产；不加入私有内容。

---

### Task 1: 验证并调整首页公开样例

**Files:** `apps/server/src/assets/store.ts`、`apps/server/test/topic-lists.test.mjs`。

**Interfaces:** `assetStore(db).examples()` 仍返回每类一项的公开字段；从首页 `public-examples` 读取结果。

- [ ] 在临时库先发布指定样例，再发布同类新资产。对每类验证 `assert.equal(cards[type].id,id)`；撤回时验证 `assert.equal(cards[type].id,other)`，无候选时验证 `assert.equal(cards[type],undefined)`。覆盖重新发布和未公开工作稿。
- [ ] `node --test apps/server/test/topic-lists.test.mjs` 应出现选错 ID 的失败。
- [ ] 在原有 `ORDER BY a.type` 后增加 `(a.id = ANY($1::uuid[])) DESC`，绑定三条已核对的公开 ID，保留 `r.created_at DESC,a.id`。
- [ ] `npm --prefix apps/server test` 和 `node --test apps/marketing/marketing.test.mjs` 无失败；用桌面及手机、两种系统主题点击检查三张卡片和详情地址。
- [ ] `git diff --cached --check` 后提交 `git commit -m "Prefer selected public examples on the homepage"`，同步独立分支及 PR。

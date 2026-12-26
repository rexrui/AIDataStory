import type {usage} from './usage.js';

export function usageView({stats,rating,version}:Awaited<ReturnType<typeof usage>>,form:string,role:'guest'|'author'|'reader'){
 return `<div class="usage-panel">
  <div><strong data-counts>浏览 ${stats.views} 人 · 下载 ${stats.downloads} 人</strong>
   <details><summary>统计说明</summary>仅统计已登录且非作者的用户。每人对同一资产的浏览和完整附件下载各计一次。</details>
  </div>
  ${role==='reader'&&rating?`${form}<input type="hidden" name="version" value="${version}">
   <button class="secondary" name="action" value="unrate">撤销历史评分</button>
  </form>`:''}
 </div>`;
}

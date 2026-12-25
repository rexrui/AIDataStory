import type {usage} from './usage.js';

export function usageView({stats,reused,rating,version}:Awaited<ReturnType<typeof usage>>,form:string,role:'guest'|'author'|'reader'){
 const controls=`<div class="usage-controls">
  <button class="secondary" type="button" data-reuse ${reused?'hidden':''}>我已复用</button>
  <dialog aria-labelledby="reuse-title">
   <h3 id="reuse-title">确认已复用这项资产？</h3>
   <p>确认后将计入复用人数，无法撤销。你可以稍后评分。</p>
   <div><button class="secondary" type="button" autofocus data-cancel>取消</button><button class="primary" type="button" data-confirm>确认复用</button></div>
   <span role="status"></span>
  </dialog>
  <div data-reused ${reused?'':'hidden'}>
   <strong>✓ 已复用</strong>
   <div data-current ${rating?'':'hidden'}>我的评分 <b>${rating?rating+' 分':''}</b>
    <button class="secondary" type="button" data-edit>修改评分</button><button class="secondary" type="button" data-remove>撤销评分</button>
   </div>
   ${form}<input type="hidden" name="version" value="${version}">
    <fieldset ${rating?'hidden':''}><legend>我的评分</legend>
     <div class="rating-options">${[1,2,3,4,5].map(n=>`<label><input type="radio" name="rating" value="${n}" aria-label="${n} 分" required ${n===rating?'checked':''}><span>${n}</span></label>`).join('')}</div>
     <button class="primary" type="submit">提交评分</button>
    </fieldset>
   </form>
  </div>
  <span role="status" tabindex="-1"></span>
 </div>`;
 return `<div class="usage-panel">
  <div>
   <strong data-counts>浏览 ${stats.views} 人 · 下载 ${stats.downloads} 人 · 复用 ${stats.reuses} 人</strong>
   <div data-average>${stats.rating_average===null?'暂无评分':`平均 ${Number(stats.rating_average.toFixed(2))} 分 · ${stats.rating_count} 人评分`}</div>
   <details><summary>统计说明</summary>仅统计已登录且非作者的用户。每人对同一资产的浏览、下载、复用各计一次，跨日期、版本、附件和设备不重复累计。成功打开公开详情计浏览，完整下载附件计下载，亲自确认使用过才计复用。评分只计算当前有效的分数，撤销评分仍保留复用记录。</details>
  </div>
  ${role==='reader'?controls:role==='guest'?'<a href="/login">登录后确认复用</a>':''}
 </div>`;
}

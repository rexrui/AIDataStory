import {esc,page} from '../identity/views.js';
import type {Profile} from '../identity/store.js';

export function importView(actor:Profile,csrf:string,assets:{id:string;title:string}[]){
 return page('资产关系',`<div class="source-import" data-import data-csrf="${esc(csrf)}">
  <section class="wb-paper source-links" id="source-relations">
   <h2>核对资产关系</h2>
   <p>选择自己的资产，依据正文中的“依赖、调用、替代”核对方向。确认后仅自己可见。</p>
   <form method="post" data-load autocomplete="off">
    <label>最近编辑的资产<select name="recent">
     <option value="">按资产 ID 查找</option>
     ${assets.map(a=>'<option value="'+esc(a.id)+'">'+esc(a.title||'未命名资产')+'</option>').join('')}
    </select></label>
    <label data-by-id>当前资产 ID<input name="asset" required placeholder="粘贴自己的资产 ID" spellcheck="false"></label>
    <button type="submit" class="secondary">查看关系</button>
   </form>
   <p role="status" data-link-status></p><p tabindex="-1" role="alert" data-link-error></p>
   <div data-links></div>
  </section>
 </div>`,actor,csrf,'<link rel="stylesheet" href="/source-import.css"><script type="module" src="/source-import.mjs"></script>');
}

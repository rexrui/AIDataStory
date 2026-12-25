import type {Summary} from './social.js';

const icon=(path:string)=>`<svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><path d="${path}"/></svg>`;
const star=icon('M12 2l3 6.5 7 1-5 5 1.2 7-6.2-3.4-6.2 3.4 1.2-7-5-5 7-1z');
const bookmark=icon('M6 3h12v18l-6-4-6 4z');
const bubble=icon('M4 4h16v13H9l-5 4z');

export function socialView(id:string,state:Summary,page:{html:string;next:string},start:string,signed:boolean){
 const {stars,starred,favorite,comments}=state;
 const login=`登录后可 Star、私密收藏或发表评论。<a href="/login?asset=${id}">登录</a>`;
 const count=`<span data-comment-count>${comments}</span>`;
 return `<div class="asset-action-group">
  <div class="asset-actions">
   <button type="button" data-toggle="star" aria-label="${starred?'取消 Star':'Star'}" aria-describedby="star-count" aria-pressed="${starred}" title="公开表示认可，每个账号计一次">${star}<span>${starred?'已 Star':'Star'}</span><b id="star-count">${stars}</b></button>
   <button type="button" data-toggle="favorite" aria-pressed="${favorite}" title="仅自己可见 · 在我的收藏中查看">${bookmark}<span>${favorite?'已收藏':'收藏'}</span></button>
   <a href="#discussion">${bubble}评论 ${count}</a>
  </div>
  ${signed?'<small role="status" data-toggle-status></small>':`<small role="status" data-login hidden>${login}</small>`}
 </div>
 <section id="discussion" class="wb-paper" data-asset="${id}" aria-labelledby="discussion-title">
  <h2 id="discussion-title" tabindex="-1">讨论（${count}）</h2>
  ${signed?`${start}<textarea name="body" aria-label="评论" rows="2" maxlength="1000" required placeholder="分享用法或向作者提问…"></textarea>
   <button class="primary" name="action" value="comment">发表评论</button></form>`:`<p>${login}</p>`}
  <div role="status" data-feedback></div>
  <p data-empty ${comments?'hidden':''}>还没有评论</p>
  <a href="#community" class="skip" data-skip>跳过讨论</a>
  <div data-comments>${page.html}</div>
  <div role="status" data-load-status></div>
  <button class="secondary" type="button" data-more="${page.next}" ${page.next?'':'hidden'}>加载更多评论</button>
 </section>`;
}

export const escapeHTML=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function badges(a){
 const type=escapeHTML(a.type)+(a.subtype?' · '+escapeHTML(a.subtype):'');
 const status=({public:'公开',private:'私有',draft:'草稿',hidden:'已隐藏'})[a.visibility]??'本人资产';
 const visibility=a.visibility==='deleted'?'<span class="atlas-visibility atlas-deleted">已删除</span>':
   a.mine?'<span class="atlas-visibility '+(a.visibility==='public'?'public':'')+'">'+status+' · 我的</span>':'<span class="public">公开</span>';
 return `<div class="asset-badges"><span>${type}</span>${visibility}</div>`;
}
export function inspectorHTML(a){
 return `<button class="close" data-close-inspector aria-label="关闭资产摘要">×</button>${badges(a)}
 <h2>${escapeHTML(a.title)}</h2><div class="asset-meta"><span>${escapeHTML(a.author)}</span><span>${escapeHTML(a.updated)}</span></div>
 <p>${escapeHTML(a.description)}</p><button class="primary" data-detail="${escapeHTML(a.id)}">查看资产</button>
 <button class="secondary" data-show-list="${escapeHTML(a.id)}">在列表中查看</button>`;
}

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

// The focus endpoint groups by asset. Multiple documents can attest to
// the same directed relationship; keep all distinct provenance links.
export function relationshipRows(center,peer,labels){
 const rows=new Map();
 for(const edge of peer.edges){
  const {direction,kind,source,href,target,targetHref}=edge;
  if(direction!=='in'&&direction!=='out')continue;
  const key=direction+':'+kind;
  const [from,to]=direction==='out'?[center,peer]:[peer,center];
  const row=rows.get(key)??{direction,kind,from:from.title,to:to.title,label:labels[kind]??kind,sources:new Set()};
  const link=(text,url)=>url?.startsWith('/')&&!url.startsWith('//')?
   `<a href="${escapeHTML(url)}">${escapeHTML(text)}</a>`:escapeHTML(text);
  if(href||targetHref)row.sources.add(link(source,href)+(targetHref?' → '+link(target,targetHref):''));
  rows.set(key,row);
 }
 return [...rows.values()].map(({direction,kind,from,to,label,sources})=>
  `<div class="focus-edge"><button type="button" data-direction="${direction}" data-kind="${escapeHTML(kind)}"
    aria-label="${escapeHTML(from)}，${escapeHTML(label)}，${escapeHTML(to)}">${escapeHTML(from)} → <b>${escapeHTML(label)}</b> → ${escapeHTML(to)}</button>
    ${[...sources].map(s=>'<small>出处 · '+s+'</small>').join('')}</div>`).join('');
}

// Split plain text before escaping so a match cannot introduce markup or split an entity.
export function highlight(text,query){
 const words=[...new Set((query||'').trim().split(/\s+/u).filter(Boolean))].sort((a,b)=>b.length-a.length);
 if(!words.length)return escapeHTML(text);
 const pattern=words.map(word=>word.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')).join('|');
 return text.split(new RegExp('('+pattern+')','giu'))
  .map((part,i)=>i%2?'<mark>'+escapeHTML(part)+'</mark>':escapeHTML(part)).join('');
}

export function semanticMatch(item,query,effectiveMode){
 return effectiveMode==='semantic'&&!!query.trim()&&item.matched_fields?.length===0;
}

// A fallback page replaces the previous window, even when the same peer
// also appeared in the semantic results.
export function appendFocusPage(groups,page){
 if(page.pagination_reset)groups.length=0;
 groups.push(...page.groups);
 return !!page.pagination_reset;
}

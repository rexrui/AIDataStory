import {protectedAsset} from '../assets/team-access.js';
import {randomUUID} from 'node:crypto';
import type {Db} from '../db.js';
import {esc} from '../identity/views.js';
import {types,uuid,type Form,type AssetType,type Content} from './model.js';
import {draftFor} from './documents.js';
import {compare,duplicateGroups,type Review} from './duplicates.js';

export function reviewPanel(review:Review,action='save'){
 if(!review.matches.length)return '';
 const high=review.confirmation;
 return `<section class="dup-panel" role="${high?'alert':'status'}" aria-label="查重结果">
  <header><strong>${high?'发现高度重复资产 · 尚未保存':review.matches.every(m=>m.level==='name')?'存在同名资产':'发现疑似重复资产'}（${review.matches.length}）</strong>
  ${high?`<input form="studio-edit" type="hidden" name="duplicate_action" value="${esc(action)}"><button type="submit" class="secondary" form="studio-edit" name="confirm_duplicate" value="${esc(high)}">仍然保存</button>`:''}</header>
  ${high?'<p>请先核对内容。继续保存不会合并或覆盖匹配项。</p>':''}
  <div class="dup-scroll">${review.matches.map(m=>`<details><summary>${esc(m.title)} · ${types[m.type]}${m.primary===m.asset_id?' · 推荐主资产':''}　<small>${m.reasons.join('、')}</small></summary>
   <p>${esc(m.topic_name||'未分类')} · ${esc(m.author)}　${m.href?`<a href="${esc(m.href)}" target="_blank" rel="noopener">${m.mine?'编辑已有资产':'查看与收藏'} ↗</a>`:''}</p>
   <p>${esc(m.summary||'暂无用途说明')}</p></details>`).join('')}</div>
 </section>`;
}

export async function moderationPage(db:Db,user:string,csrf:string,cursor:string,done:boolean){
 const {items,next_cursor}=await duplicateGroups(db,user,true,cursor);
 type Item=typeof items[number];
 const card=(item:Item|Item['matches'][number],primary?:string|null)=>`<div class="dup-card">
  <small>${types[item.type]} · ${esc(item.topic_name||'未分类')} · ${item.status==='public'?'公开':item.status==='private'?'私有':'草稿'}</small>
  <strong>${item.href?`<a href="${esc(item.href)}" target="_blank" rel="noopener">${esc(item.title)} ↗</a>`:esc(item.title)}${primary===item.asset_id?' · 推荐主资产':''}</strong>
  <small>${esc(item.author)} · v${item.version}</small>
  <p>${item.summary===undefined?'非公开工作稿，仅显示归属与匹配依据':esc(item.summary||'暂无用途说明')}</p>
 </div>`;
 const decisions=(a:Item,b:Item['matches'][number])=>`<form class="dup-form" method="post" action="/admin/duplicates">
  <input type="hidden" name="csrf" value="${esc(csrf)}">
  <input type="hidden" name="lr" value="${a.revision_id}"><input type="hidden" name="rr" value="${b.revision_id}">
  <input type="hidden" name="left" value="${a.asset_id}"><input type="hidden" name="lv" value="${a.version}">
  <input type="hidden" name="right" value="${b.asset_id}"><input type="hidden" name="rv" value="${b.version}">
  <select aria-label="处理对象" name="target">${[a,b].map((r,i)=>`<option value="${r.asset_id}">${i?'B':'A'} · ${esc(r.title)}</option>`).join('')}</select>
  <select name="op" aria-label="处理方式"><option value="ignore">标记非重复</option><option value="primary">推荐为主资产</option>
  ${a.status==='public'||b.status==='public'?'<option value="hide">隐藏公开资产</option>':''}
  ${a.mine||b.mine?'<option value="delete">移入已删除（仅本人）</option>':''}</select>
  <input name="reason" maxlength="200" required placeholder="填写处理理由" aria-label="处理理由">
  <label><input type="checkbox" name="confirm" value="1" required> 确认本次处理</label>
  <button class="primary">提交处理</button>
 </form>`;
 return `<section class="dup-admin"><nav><a href="/discover?view=list">← 全部可见资产</a>　<a href="/discover?view=list&deleted=1">已删除与恢复</a></nav>
 <p>按匹配依据逐条核对。标记只对当前版本有效，推荐不会自动合并资产。</p>
 ${done?'<p role="status">处理已记录。</p>':''}
 ${items.map(a=>`<section class="dup-panel"><header><strong>${esc(a.title)} · ${a.matches.length} 项匹配</strong></header>
 ${a.matches.map(b=>`<details><summary>${esc(b.title)}　<small>${b.reasons.join('、')}</small></summary>
 <div class="dup-pair">${card(a,b.primary)}${card(b,b.primary)}</div>${decisions(a,b)}</details>`).join('')}</section>`).join('')||'<p>本页未发现待核对的重复资产。</p>'}
 ${next_cursor?`<a href="/discover?view=list&duplicates=1&after=${next_cursor}">继续查看 →</a>`:''}
 ${cursor?'<a href="/discover?view=list&duplicates=1">　回到首组</a>':''}</section>`;
}

export async function decide(db:Db,actor:string,form:Form){
 const {left,right,op,target=left,confirm}=form;
 const reason=typeof form.reason==='string'?form.reason.trim():'';
 if([form.lr,form.rr].some(v=>v!==undefined&&(typeof v!=='string'||!uuid.test(v))))return 400;
 if(typeof left!=='string'||typeof right!=='string'||!uuid.test(left)||!uuid.test(right)||left>=right||
    (target!==left&&target!==right)||typeof op!=='string'||!['primary','ignore','hide','delete'].includes(op)||
    !reason||reason.length>200||confirm!=='1')return 400;
 type Doc={revision:string;id:string;version:number;owner_id:string;published_revision_id:string|null;working_revision_id:string;content:Content;type:AssetType};
 const run=async(tx:Db)=>{
  const {rows}=await tx.query<Doc>(`SELECT a.*,r.id AS revision,r.content FROM assets a
   JOIN asset_revisions r ON r.id IN (a.working_revision_id,a.published_revision_id) AND r.asset_id=a.id
    AND r.id=COALESCE(CASE WHEN a.id=$1 THEN $3::uuid ELSE $4::uuid END,a.working_revision_id)
   JOIN users u ON u.id=a.owner_id WHERE a.id IN ($1,$2)
   AND NOT ${protectedAsset("a")} AND a.deleted_at IS NULL AND a.hidden_at IS NULL AND u.disabled_at IS NULL ORDER BY a.id FOR UPDATE OF a`,[left,right,form.lr??null,form.rr??null]);
  if(rows.length!==2||rows[0].version!==Number(form.lv)||rows[1].version!==Number(form.rv)||
     !compare(rows[0].content,rows[1].content,true))return 409;
  const doc=rows[target===left?0:1];
  if(op==='delete'&&doc.owner_id!==actor)return 403;
  if(op==='delete'&&await draftFor(tx,actor,target))return 409;
  if(op==='hide'&&doc.published_revision_id!==doc.revision)return 409;
  if(op==='hide'||op==='delete'){
   await tx.query(`UPDATE assets SET published_revision_id=NULL,published_topic_id=NULL,
     ${op==='hide'?'hidden_at':'deleted_at'}=now(),version=version+1,updated_at=now() WHERE id=$1`,[target]);
   await tx.query('INSERT INTO asset_events(id,asset_id,revision_id,kind) VALUES ($1,$2,$3,$4)',
    [randomUUID(),target,doc.revision,op==='hide'?'withdraw':'delete']);
  }
  await tx.query(`INSERT INTO duplicate_decisions(id,actor,first_id,second_id,first_version,second_version,operation,target,reason,first_revision,second_revision)
   VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,[randomUUID(),actor,left,right,rows[0].version,rows[1].version,op,target,reason,rows[0].revision,rows[1].revision]);
  return 303;
 };
 if(!db.serialized)throw Error('Transaction required');
 return db.serialized(target,run);
}

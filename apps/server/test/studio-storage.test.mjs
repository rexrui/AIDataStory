import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {openDb} from '../dist/db.js';
import {assetStore} from '../dist/assets/store.js';
import {contentFrom,contentKeys} from '../dist/assets/model.js';
import {findTargets,readTarget,saveDraft} from '../dist/assets/studio-storage.js';
import {StudioError} from '../dist/assets/studio-protocol.js';

const draft=(type,values)=>({type,values,evidence:[]});
const error=status=>e=>e instanceof StudioError&&e.status===status;
test('studio draft transactions',async t=>{
  const db=await openDb({dataDir:'memory://'});
  t.after(()=>db.close());
  const owner=randomUUID(),other=randomUUID();
  for(const id of [owner,other])await db.query("INSERT INTO users(id,email,password_hash,nickname) VALUES($1,$2,'fixture','测试作者')",[id,id+'@example.test']);
  const save=(d,target,token,user=owner)=>db.serialized(user,tx=>saveDraft(tx,user,d,target,token));
  const row=async id=>(await db.query(`SELECT a.*,r.content FROM assets a JOIN asset_revisions r ON r.id=a.working_revision_id WHERE a.id=$1`,[id])).rows[0];
  const count=async()=>Number((await db.query('SELECT count(*) FROM asset_revisions')).rows[0].count);

  await t.test('five types create private drafts and isolate typed fields',async()=>{
    for(const [type,extra] of Object.entries({prompt:{body:'例句'},skill:{body:'执行步骤'},tool:{subtype:'api'},agent:{goal:'评估'},ai_app:{audience:'维护团队'}})){
      const s=await save(draft(type,{title:'示例 '+type,...extra}));
      const a=await row(s.id);
      assert.equal(a.working_status,'draft');
      assert.equal(a.published_revision_id,null);
      assert.equal(a.owner_id,owner);
      assert.equal(a.type,type);
      assert.equal(s.version,1);
      assert.deepEqual(await readTarget(db,owner,s.id,1),s);
      for(const [k,v] of Object.entries(extra))assert.equal(a.content[k],v);
    }
    const before=await count();
    for(const values of [{},{title:''},{permissions:'权限'},{bodyHtml:'<p>覆盖</p>'},{attachment:{}},{tags:[]},{url:'file:///tmp'},{body:'[[引用]]'},{title:'长'.repeat(121)}])
      await assert.rejects(save(draft('ai_app',values)),error(422));
    await assert.rejects(save(draft('tool',{subtype:'unknown'})),error(422));
    assert.equal(await count(),before);
  });

  await t.test('literal scoped search, disabled users, hidden, deleted and pending edits',async()=>{
    const before=await count();
    const [s]=await findTargets(db,owner,'AI_APP','ai_app');
    assert.equal(s.title,'示例 ai_app');
    assert.deepEqual(await findTargets(db,other,''),[]);
    assert.deepEqual(await findTargets(db,owner,'%'),[]);
    assert.deepEqual(await findTargets(db,owner,s.id),[s]);
    assert.equal(await count(),before);
    const change=draft('ai_app',{title:'修改'});
    await assert.rejects(readTarget(db,other,s.id,1),error(404));
    await assert.rejects(save(change,s,'',other),error(404));
    await assert.rejects(save(change,{...s,version:2}),error(409));
    await assert.rejects(save(change,{...s,id:'invalid'}),error(404));
    await assert.rejects(save(draft('agent',{goal:'转换'}),s),error(409));
    await db.query('UPDATE users SET disabled_at=now() WHERE id=$1',[other]);
    await assert.rejects(save(change,undefined,'',other),error(404));
    for(const key of ['hidden_at','deleted_at']){
      await db.query('UPDATE assets SET '+key+'=now() WHERE id=$1',[s.id]);
      assert.deepEqual(await findTargets(db,owner,s.id),[]);
      await assert.rejects(save(change,s),error(404));
      await db.query('UPDATE assets SET '+key+'=NULL WHERE id=$1',[s.id]);
    }
    await db.query("INSERT INTO document_drafts(owner_id,doc_id,base_version,kind,content,visibility) VALUES ($1,$2,1,'ai_app','{}','draft')",[owner,s.id]);
    assert.deepEqual(await findTargets(db,owner,s.id),[]);
    await assert.rejects(readTarget(db,owner,s.id,1),error(409));
    await assert.rejects(save(change,s),error(409));
    assert.equal(await count(),before);
  });

  await t.test('one winner for a shared version, no-op retry, explicit clear, undo and stale undo',async()=>{
    const prior=await save(draft('agent',{title:'初始',goal:'不改',bounds:'旧范围'}));
    const before=await count();
    const patch=draft('agent',{bounds:'',workflow:'新工作流'});
    const attempts=await Promise.allSettled([save(patch,prior),save(patch,prior)]);
    const [next]=attempts.filter(x=>x.status==='fulfilled').map(x=>x.value);
    assert.equal(attempts.filter(x=>error(409)(x.reason)).length,1);
    assert.equal(next.content.goal,'不改');
    assert.equal(next.content.bounds,'');
    assert.deepEqual(await save(patch,next),next);
    assert.equal(await count(),before+1);
    const undo=draft(prior.type,Object.fromEntries(contentKeys(prior.type).map(k=>[k,prior.content[k]])));
    const restored=await save(undo,next);
    assert.deepEqual(restored.content,prior.content);
    assert.equal(restored.version,3);
    await assert.rejects(save(undo,next),error(409));
    await assert.rejects(readTarget(db,owner,prior.id,1),error(409));
    assert.equal(await count(),before+2);
  });

  await t.test('ten consecutive confirmed edits retain one target and the original fields',async()=>{
    let s=await save(draft('ai_app',{title:'维护应用',audience:'工程师',body:'核对告警'}));
    const id=s.id;
    for(let i=1;i<=10;i++){
      const next=await save(draft('ai_app',{summary:'第'+i+'次修订'}),s);
      assert.equal(next.version,i+1);
      assert.equal(next.id,id);
      assert.equal(next.content.body,'核对告警');
      assert.equal(next.content.audience,'工程师');
      assert.equal(next.content.summary,'第'+i+'次修订');
      s=next;
    }
    assert.equal((await findTargets(db,owner,'维护应用')).length,1);
    assert.equal((await row(id)).published_revision_id,null);
  });

  await t.test('published revision unchanged, editable fields preserve protected bindings',async()=>{
    const original={...contentFrom('ai_app',{title:'巡检 | Checks',topic:'office',audience:'团队',summary:'用途',body:'富文本'}),
      bodyHtml:'<p>富文本</p>',refs:[randomUUID()],attachment:{id:randomUUID(),name:'sample.txt',size:3,objectKey:'synthetic'},
      materials:[{kind:'url',name:'资料',url:'https://example.test/',access:'private'}]};
    const id=await assetStore(db).create(owner,'ai_app',original,'private',true,randomUUID(),[],true);
    // Seed a legacy rich revision without involving a file backend.
    const old=await row(id);
    await db.query('UPDATE asset_revisions SET content=$1 WHERE id=$2',[JSON.stringify(original),old.working_revision_id]);
    const s=await readTarget(db,owner,id,1);
    for(const k of ['bodyHtml','refs','materials','attachment'])assert.equal(s.content[k],undefined);
    await assert.rejects(save(draft('ai_app',{body:''}),s),error(422));
    await assert.rejects(save(draft('ai_app',{audience:''}),s),error(422));
    await save(draft('ai_app',{summary:'已更新'}),s);
    const current=await row(id);
    assert.equal(current.published_revision_id,old.working_revision_id);
    assert.equal(current.working_status,'private');
    assert.deepEqual(current.content,{...original,summary:'已更新'});
    assert.deepEqual((await db.query('SELECT content FROM asset_revisions WHERE id=$1',[old.working_revision_id])).rows[0].content,original);
  });

  await t.test('signed duplicate review binds values and rollback leaves no new drafts',async()=>{
    const d=draft('skill',{body:'合成复核材料'.repeat(10),title:'合成'});
    await save(d);
    const before=await count();
    let token;
    await assert.rejects(save(d),e=>error(409)(e)&&!!(token=e.confirmation));
    await assert.rejects(save({...d,values:{...d.values,title:'变更'}},undefined,token),error(409));
    assert.equal(await count(),before);
    await save(d,undefined,token);
    assert.equal(await count(),before+1);
    await assert.rejects(save(d,undefined,token),error(409));
    for(let i=0;i<5;i++)await save(draft('tool',{title:'候选'+i}));
    assert.equal((await findTargets(db,owner,'')).length,10);
  });
});

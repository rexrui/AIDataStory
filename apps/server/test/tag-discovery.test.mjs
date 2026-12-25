import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {openDb} from '../dist/db.js';
import {assetStore} from '../dist/assets/store.js';
import {discover,filters} from '../dist/discovery/store.js';
import {adminRename,planTags} from '../dist/tags/store.js';

test('public search and counts follow renames without changing the owner view',async t=>{
  const db=await openDb({dataDir:'memory://'});
  t.after(()=>db.close());
  const owner=randomUUID(), reader=randomUUID();
  await db.query(`INSERT INTO users(id,email,password_hash,nickname)
    VALUES($1,'author@example.test','fixture','author'),($2,'reader@example.test','fixture','reader')`,[owner,reader]);
  const tag='蓝册', display='青册';
  const content={title:'资料整理 | Filing',summary:'按日期归档',body:'归档方法',tags:tag,topic:'office'};
  const plan=await planTags(db,owner,[{name:tag}]);
  const store=assetStore(db);
  const id=await store.create(owner,'prompt',content,'draft',true,randomUUID(),plan.bindings);
  assert.equal(await adminRename(db,plan.bindings[0].tagId,display),true);
  assert.equal((await store.examples()).find(row=>row.id===id).tags,display);
  for(const field of ['q','tag']){
    const count=async (value,access)=>(await discover(db,filters({[field]:value}),access)).total;
    for(const access of [{},{viewer:reader}]){
      assert.equal(await count(display,access),1);
      assert.equal(await count(tag,access),0);
    }
    for(const access of [{viewer:owner},{owner,managementStatus:''}]){
      assert.equal(await count(tag,access),1);
      assert.equal(await count(display,access),0);
    }
  }
  assert.equal((await store.owned(owner,id))[0].content.tags,tag);
  assert.equal(await store.removePublic(owner,id,1,'withdraw','private'),true);
  assert.equal((await discover(db,filters({tag:display}))).total,0);
  assert.equal((await discover(db,filters({tag}),{owner})).total,1);
});

test('readiness verifies namespace keys, exact ledger, asset owner and immutable selection after public renames',async t=>{
  const {verifyTagSchema}=await import('../dist/tags/health.js');
  const db=await openDb({dataDir:'memory://'});
  t.after(()=>db.close());
  const author=randomUUID(), reader=randomUUID();
  await db.query(`INSERT INTO users(id,email,password_hash,nickname)
    VALUES($1,'one@example.test','fixture','one'),($2,'two@example.test','fixture','two')`,[author,reader]);
  const store=assetStore(db);
  const create=async(owner,selection,publish)=>{
    const plan=await planTags(db,owner,[selection]);
    await store.create(owner,'prompt',{title:'test',body:'',topic:'office',tags:plan.labels.join(', ')},'draft',publish,randomUUID(),plan.bindings);
    return plan.bindings[0].tagId;
  };
  const original=await create(author,{name:'blue'},true);
  await adminRename(db,original,'cyan');
  assert.equal(await create(reader,{name:'cyan'},false),original);
  await adminRename(db,original,'azure');
  const other=await create(author,{name:'green'},false);
  const health=await verifyTagSchema(db);
  assert.equal(health.ok,true,health.issues.join(', '));
  for(const [sql,args,issue] of [
    ['UPDATE asset_revision_tags SET tag_id=$1 WHERE owner_id=$2',[other,reader],'revision_binding_consistency'],
    ['UPDATE asset_revision_tags SET owner_id=$1 WHERE owner_id=$2',[author,reader],'revision_binding_consistency'],
    ['DROP INDEX tags_owner_canonical_uniq',[],'namespace_indexes'],
    ['ALTER TABLE asset_revision_tags DROP CONSTRAINT asset_revision_tags_tag_id_fkey',[],'primary_key_constraints'],
    ["DELETE FROM ads_schema_migrations WHERE filename LIKE '014%'",[],'migration_ledger'],
    ["INSERT INTO ads_schema_migrations(filename) VALUES('999-future.sql')",[],'migration_ledger'],
  ]){
    await db.query('BEGIN');
    try{
      await db.query(sql,args);
      const result=await verifyTagSchema(db);
      assert.ok(result.issues.some(i=>i.startsWith(issue)),sql);
    }finally{await db.query('ROLLBACK');}
  }
});

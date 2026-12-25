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

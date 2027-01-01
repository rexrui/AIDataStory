import {guardName,englishKey,AddressError} from '../dist/assets/default-address.js';
import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';
import {insertTagBindings} from '../dist/assets/store.js';
import {planTags,parseTagSelections,canonicalTag} from '../dist/tags/store.js';
import pg from 'pg';
import {compare,inspect,indexMissing,lockEvidence} from '../dist/assets/duplicates.js';
import {contentFrom,fields,uuid,validate} from '../dist/assets/model.js';

export function prepareAgents(rows,topics){
 assert.ok(Array.isArray(rows)&&rows.length===3,'Expected exactly three Agents');
 assert.equal(new Set(rows.map(row=>row.id)).size,3);
 assert.equal(new Set(rows.map(row=>row.title)).size,3);
 return rows.map(row=>{
  assert.ok(uuid.test(row.id)&&uuid.test(row.rev));
  const content=contentFrom('agent',row);
  assert.equal(validate('agent',content,true,topics),'');
  for(const key of ['body','workflow','audience','dependencies'])assert.ok(content[key],key);
  for(const key of Object.keys(fields))if(Object.hasOwn(row,key))assert.equal(content[key],row[key],key+' changed during normalization');
  return {id:row.id,rev:row.rev,content:JSON.parse(JSON.stringify(content))};
 });
}

export async function importAgents(db,rows,nickname){
 if(db.serialized)return db.serialized('agent-import:'+nickname,conn=>importAgents(conn,rows,nickname));
 const topics=(await db.query('SELECT id,name FROM topics')).rows.map(t=>[t.id,t.name]);
 const prepared=prepareAgents(rows,topics);
 const users=(await db.query('SELECT id,nickname,role,disabled_at FROM users WHERE lower(nickname)=lower($1)',[nickname])).rows;
 assert.ok(users.length===1&&users[0].nickname===nickname&&users[0].role==='admin'&&users[0].disabled_at===null,'Expected one active matching administrator');
 const owner=users[0].id;
 const ids=prepared.map(r=>r.id);
 const check=async()=>{
  const found=(await db.query(`SELECT a.id,a.type,a.owner_id,a.working_status,a.published_revision_id,a.deleted_at,a.hidden_at,r.content
  FROM assets a JOIN asset_revisions r ON r.id=a.working_revision_id AND r.asset_id=a.id WHERE a.id=ANY($1::uuid[])`,[ids])).rows;
  for(const row of found){
   const expected=prepared.find(r=>r.id===row.id);
   assert.equal(row.type,'agent');assert.equal(row.owner_id,owner);assert.equal(row.working_status,'private');
   assert.equal(row.published_revision_id,null);assert.equal(row.deleted_at,null);assert.equal(row.hidden_at,null);
   assert.deepEqual(row.content,expected.content);
  }
  return found.length;
 };
 const before=await check();
 if(before===3)return {inserted:0,ids};
 assert.equal(before,0,'Partial batch, refusing to write');
 const names=new Set();
 for(const {id,content} of prepared){
  const key=englishKey(content.title);
  if(names.has(key))throw new AddressError('PATH_CONFLICT');
  names.add(key);
  await guardName(db,owner,id,'agent',content.title);
 }
 const matches=(await db.query(`SELECT count(*)::int AS n FROM assets a JOIN asset_revisions r ON r.id=a.working_revision_id AND r.asset_id=a.id
  WHERE a.owner_id=$1 AND a.type='agent' AND a.deleted_at IS NULL AND r.content->>'title'=ANY($2::text[])`,[owner,prepared.map(r=>r.content.title)])).rows[0].n;
 assert.equal(matches,0,'A same-name Agent already exists; no overwrite');
 // Lock the entire batch in the same order as interactive writes, then recheck.
 await lockEvidence(db,prepared.map(row=>row.content));
 let warnings=0;
 for(const [i,row] of prepared.entries()){
  const {matches}=await inspect(db,owner,'','agent',row.content,'import',0);
  const within=prepared.slice(0,i).map(previous=>compare(row.content,previous.content,true)).filter(Boolean);
  const hits=[...matches,...within];
  if(hits.some(hit=>hit.level==='high'))throw new Error('Duplicate found; review individual assets before importing');
  warnings+=hits.length;
 }
 await db.query(`WITH data AS (SELECT * FROM jsonb_to_recordset($2::jsonb) AS d(id uuid,rev uuid,content jsonb)),
  a AS (INSERT INTO assets(id,owner_id,type,working_revision_id,working_status) SELECT id,$1,'agent',rev,'private' FROM data RETURNING id)
  INSERT INTO asset_revisions(id,asset_id,content) SELECT rev,d.id,content FROM data d JOIN a USING(id)`,[owner,JSON.stringify(prepared)]);
 // Preserve the exact legacy source text and first occurrence positions.
 for(const row of prepared){
  const text=row.content.tags;
  const words=text.split(/[,，、]/u).map(canonicalTag);
  const plan=await planTags(db,owner,parseTagSelections(text));
  for(const binding of plan.bindings)binding.position=words.indexOf(canonicalTag(binding.original));
  await insertTagBindings(db,row.rev,row.id,plan.bindings);
 }
 assert.equal(await check(),3);
 await indexMissing(db);
 return {inserted:3,ids,...(warnings?{warnings}:{})};
}

if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
 try{
  assert.equal(process.argv[2],'--apply');
  assert.equal(process.argv[3],'RexHua');
  const chunks=[];for await(const chunk of process.stdin)chunks.push(chunk);
  const input=JSON.parse(Buffer.concat(chunks).toString('utf8'));
  const client=new pg.Client({host:'/var/run/postgresql',database:'aidatastory',user:'postgres'});
  await client.connect();
  try{
   await client.query("BEGIN; SET LOCAL lock_timeout='3s'; LOCK TABLE users IN SHARE MODE");
   const result=await importAgents(client,input,process.argv[3]);
   await client.query('COMMIT');
   console.log(JSON.stringify(result));
  }catch(error){await client.query('ROLLBACK');throw error;}
  finally{await client.end();}
 }catch(error){console.error('Import refused:',error instanceof assert.AssertionError?'batch or account validation failed':error.code??error.name);process.exitCode=1;}
}

import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createApp} from '../dist/app.js';
import {openDb} from '../dist/db.js';
import {hashPassword} from '../dist/identity/security.js';

test('account Code registration and one-time legacy claims',async t=>{
 const db=await openDb({dataDir:'memory://'}),origin='http://127.0.0.1';
 const app=createApp(db,{origin});
 t.after(async()=>{await app.close();await db.close();});
 const post=(url,values,cookie='')=>app.inject({method:'POST',url,headers:{origin,cookie,'content-type':'application/x-www-form-urlencoded'},payload:new URLSearchParams(values).toString()});
 const register=(fields={})=>post('/register',{email:randomUUID()+'@example.test',nickname:'ValidName',password:'x',...fields});
 const settings=async response=>{
  assert.equal(response.statusCode,303);
  const cookie=response.headers['set-cookie'].split(';')[0];
  const html=(await app.inject({url:'/settings',headers:{cookie}})).body;
  const csrf=html.match(/name="csrf" value="([^"]+)"/)[1];
  return {html,save:fields=>post('/settings',{csrf,...fields},cookie)};
 };
 await t.test('registration requires a valid, non-reserved Code independently of nickname',async()=>{
  assert.equal((await register()).statusCode,400);
  for(const user_code of ['','ab','a'.repeat(33),'1abc','Ab c','a.b','中文名','Admin','API','skills','root','SYSTEM'])
   assert.equal((await register({user_code})).statusCode,400,user_code);
  assert.match((await app.inject('/register')).body,/name="user_code"[^>]+required/);
 });
 await t.test('preserves case, rejects duplicate registrations and changes, permits nickname edits',async()=>{
  const {save,html}=await settings(await register({user_code:'Test_A-1'}));
  assert.match(html,/value="Test_A-1" readonly/);
  assert.match(html,/复制 Code/);
  assert.equal((await register({user_code:'test_a-1'})).statusCode,409);
  for(const user_code of ['','test_a-1','Other'])assert.equal((await save({user_code})).statusCode,409);
  assert.equal((await save({nickname:'New'})).statusCode,303);
  assert.deepEqual((await db.query('SELECT nickname,user_code FROM users')).rows,[{nickname:'New',user_code:'Test_A-1'}]);
 });
 await t.test('legacy login, atomic conflicting claim, then one successful claim',async()=>{
  const id=randomUUID(),email='legacy@example.test';
  await db.query('INSERT INTO users(id,email,password_hash,nickname) VALUES ($1,$2,$3,$4)',[id,email,await hashPassword('x'),'Original']);
  const {save,html}=await settings(await post('/login',{email,password:'x'}));
  assert.match(html,/name="user_code"/);
  assert.equal((await save({user_code:'Admin'})).statusCode,400);
  assert.equal((await save({nickname:'Wrong',user_code:'TEST_A-1'})).statusCode,409);
  const profile=async()=> (await db.query('SELECT nickname,user_code FROM users WHERE id=$1',[id])).rows[0];
  assert.deepEqual(await profile(),{nickname:'Original',user_code:null});
  const results=await Promise.all(['One','Two'].map(user_code=>save({user_code,nickname:user_code})));
  assert.deepEqual(results.map(r=>r.statusCode).sort(),[303,409]);
  const winner=['One','Two'][results.findIndex(r=>r.statusCode===303)];
  assert.deepEqual(await profile(),{nickname:winner,user_code:winner});
  for(const value of [null,'Other'])await assert.rejects(db.query('UPDATE users SET user_code=$1 WHERE id=$2',[value,id]),{code:'23514'});
  for(const code of ['Admin','123','test_A-1'])await assert.rejects(db.query("INSERT INTO users(id,email,password_hash,nickname,user_code) VALUES ($1,$2,'x','x',$3)",[randomUUID(),randomUUID(),code]),{code:code==='test_A-1'?'23505':'23514'});
 });
});

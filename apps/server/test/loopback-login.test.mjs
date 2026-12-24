import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {openDb} from '../dist/db.js';
import {createApp} from '../dist/app.js';
test('local login accepts exact loopback aliases, not other ports or origins',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'ads-loopback-')),db=await openDb({dataDir:dir});
 const app=createApp(db,{origin:'http://127.0.0.1:60937'});
 try{
  const post=(url,origin,payload)=>app.inject({method:'POST',url,headers:{origin,'content-type':'application/x-www-form-urlencoded'},payload:new URLSearchParams(payload).toString()});
  const credentials={user_code:'Loopback',email:'loopback@example.test',password:'x',nickname:'Loopback'};
  assert.equal((await post('/register','http://localhost:60937',credentials)).statusCode,303);
  assert.equal((await post('/login','http://localhost:60937',credentials)).statusCode,303);
  assert.equal((await post('/login','http://127.0.0.1:60937',credentials)).statusCode,303);
  for(const origin of ['http://localhost:60938','http://localhost.evil.test:60937','https://attacker.test','null'])
   assert.equal((await post('/login',origin,credentials)).statusCode,403);
 }finally{await app.close();await db.close();await rm(dir,{recursive:true,force:true});}
});
test('production primary and www origins allow real login while unrelated origins remain blocked',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'ads-public-origin-')),db=await openDb({dataDir:dir});
 const app=createApp(db,{origin:'https://192.0.2.10',additionalOrigins:['https://iceblueai.com','https://www.iceblueai.com']});
 try{
  const request=(path,origin,payload)=>app.inject({method:'POST',url:path,headers:{origin,'content-type':'application/x-www-form-urlencoded'},payload:new URLSearchParams(payload).toString()});
  const user={user_code:'PublicOrigin',email:'public-origin@example.test',password:'x',nickname:'PublicOrigin'};
  assert.equal((await request('/register','https://iceblueai.com',user)).statusCode,303);
  for(const origin of ['https://iceblueai.com','https://www.iceblueai.com'])
   assert.equal((await request('/login',origin,user)).statusCode,303);
  for(const origin of ['https://iceblueai.com.evil.test','http://iceblueai.com','https://untrusted.example'])
   assert.equal((await request('/login',origin,user)).statusCode,403);
 }finally{await app.close();await db.close();await rm(dir,{recursive:true,force:true});}
});

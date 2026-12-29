import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import test from 'node:test';
import assert from 'node:assert/strict';
import {createApp} from '../dist/app.js';
import {openDb} from '../dist/db.js';

test('assistant is lazy, public files revalidate and session responses stay private',async t=>{
 const db=await openDb({dataDir:'memory://'});
 const app=createApp(db,{origin:'http://127.0.0.1',marketingDir:new URL('../../../outputs/aidatastory-homepage/',import.meta.url).pathname});
 t.after(async()=>{await app.close();await db.close();});
 const home=await app.inject("/");
 assert.equal(home.statusCode,200);
 assert.doesNotMatch(home.body,/data-assistant-toggle|capture-chat|assistant\.mjs|assistant\/bootstrap/);
 assert.doesNotMatch(home.headers["content-security-policy"],/connect-src/);
 for(const url of ['/login','/discover']){
  const page=await app.inject(url);
  assert.equal(page.body.match(/data-assistant-toggle/g)?.length,1);
  assert.match(page.headers['content-security-policy'],/connect-src 'self'/);
  assert.doesNotMatch(page.body,/src="\/capture-chat.mjs"|atlas-capture/);
  assert.match(page.headers['cache-control'],/no-store/);
 }
 const discover=await app.inject('/discover');
 const path=discover.body.match(/href="(\/shell-discovery\.css\?v=[a-f0-9]+)"/)[1];
 const sheet=await app.inject({url:path,headers:{'accept-encoding':'gzip'}});
 assert.equal(sheet.headers['content-encoding'],'gzip');
 assert.match(sheet.headers['cache-control'],/immutable/);
 const stale=await app.inject(path+'old');
 assert.doesNotMatch(stale.headers['cache-control'],/immutable/);
 assert.doesNotMatch(discover.body,/shell-chat|capture-chat\.css/);
 for(const name of ['material-skill','extract-skill']){
  const script=await app.inject('/'+name+'.mjs');
  assert.equal(script.statusCode,200);
  assert.equal((await app.inject('/'+name+'.css')).statusCode,200);
  assert.match(script.body,/复制未保存的内容/);
  assert.doesNotMatch(script.body,/fetch\(|location\.|replaceChildren|\.value\s*=/);
  const button={disabled:false},input={value:'尚未保存'},notice={setAttribute(){}};
  let submit;
  const root={querySelectorAll:()=>[button],addEventListener:(_,fn)=>{submit=fn;},prepend:el=>assert.equal(el,notice),input};
  Function('document',script.body)({getElementById:()=>root,createElement:()=>notice});
  assert.ok(button.disabled);
  assert.equal(input.value,'尚未保存');
  let prevented=false;
  submit({preventDefault(){prevented=true;}});
  assert.ok(prevented);
 }
 const session=await app.inject('/assistant/bootstrap');
 assert.equal(session.json().account,'guest');
 assert.equal(session.json().csrf,'');
 assert.match(session.headers['cache-control'],/no-store/);
 for(const url of ['/assistant.mjs','/atlas.css','/capture-chat.css','/product-app.css']){
  const first=await app.inject(url);
  assert.equal(first.statusCode,200);
  assert.ok(first.headers.etag);
  const cached=await app.inject({url,headers:{'if-none-match':first.headers.etag}});
  assert.equal(cached.statusCode,304);
  assert.equal(cached.body,'');
 }
});

test('product uses one movable launcher and links account settings to the same assistant',async()=>{
 const {page,settingsForm}=await import('../dist/identity/views.js');
 const actor={id:'demo-user',nickname:'Demo',user_code:'DemoUser',interests:[],bio:''};
 const form=settingsForm(actor,'csrf',false);
 const html=page('个人设置',form,actor,'csrf');
 assert.equal(html.match(/data-assistant-toggle/g)?.length,1);
 assert.doesNotMatch(html.match(/<header[\s\S]*?<\/header>/)[0],/data-assistant-toggle|brand-star/);
 assert.match(html,/<button type="button" data-assistant-toggle data-account="demo-user" aria-label="打开 AI 资产助手" aria-expanded="false" aria-controls="capture-chat"/);
 assert.match(form,/id="assistant-settings".*远程 AI.*ai-consent.mjs/);
 assert.match(form,/action="\/settings"/);
 const mark='<i class="glass-mark" aria-hidden="true"></i>';
 assert.equal(html.split(mark).length-1,2);
 const web=name=>readFileSync(new URL('../../web/'+name,import.meta.url),'utf8');
 assert.ok(web('capture-chat.mjs').includes(mark));
 const art=web('product-shell.css').match(/\.glass-mark\{[^}]*url\("data:image\/svg\+xml;base64,([^"]+)"/)[1];
 assert.match(web('assistant-entry.css'),/\[data-assistant-toggle\] \.glass-mark\{filter:brightness\(0\) invert\(1\)/);
 const icon=html.match(/rel="icon" href="data:image\/svg\+xml;base64,([^"]+)"/)[1];
 const digest=value=>createHash('sha256').update(Buffer.from(value,'base64')).digest('hex');
 assert.equal(digest(art),'85838c277cd242f77550d17cf4e4f1efcaf5daffbc4490aec5a2fedb9a5f7397');
 assert.equal(digest(icon),'4a25593ac976f0d2ef8f7b7d5587f8fa8af42300b8664a63bce60935563746c0');
});

test('narrow launcher clears full consent rows without overwriting the preferred position',()=>{
 const source=readFileSync(new URL('../../web/assistant.mjs',import.meta.url),'utf8');
 const row={getBoundingClientRect:()=>({left:16,right:304,top:490,bottom:534,height:44})};
 const doc={elementsFromPoint:()=>[],querySelector:()=>null,querySelectorAll:()=>[],getElementById:()=>({parentElement:row})};
 const avoid=Function('document','innerWidth','node',source.slice(source.indexOf(' function avoid('),source.indexOf(' function enabled()'))+';return avoid')(doc,320,{});
 const bounds={top:16,h:630};
 assert.ok(avoid(248,455,bounds)+52<=490);
 doc.getElementById=()=>null;
 doc.querySelectorAll=selector=>selector==='.team-space label'?[row]:[];
 assert.ok(avoid(248,455,bounds)+52<=490);
 doc.querySelectorAll=()=>[];
 doc.querySelector=selector=>selector==='[data-copy-status]'?row:null;
 assert.ok(avoid(248,455,bounds)+52<=490);
 doc.querySelector=()=>null;
 assert.equal(avoid(248,455,bounds),455);
 // At 320px the only gap on the preferred edge is between scan positions.
 doc.querySelectorAll=selector=>selector.includes('main input')?
  [[0,141],[196,568]].map(([top,bottom])=>({getBoundingClientRect:()=>({top,bottom,left:240,right:310,height:bottom-top})})):[];
 const y=avoid(248,338,{top:20,h:476});
 assert.ok(y>=141&&y+52<=196);
 assert.equal(avoid(20,338,{top:20,h:476}),338);
});

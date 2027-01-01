import test from 'node:test';
import assert from 'node:assert/strict';
import {highlight} from '../../web/discovery-views.mjs';
import {usageView} from '../dist/community/usage-view.js';
import {discoveryData} from '../dist/assets/discovery.js';

test('highlight escapes the original text and treats search terms literally',()=>{
 assert.equal(highlight('<img> A+b 中文中文 &amp;', '中文 a+b img'),
  '&lt;<mark>img</mark>&gt; <mark>A+b</mark> <mark>中文</mark><mark>中文</mark> &amp;amp;');
 assert.equal(highlight('abc .* [','.* ['),'abc <mark>.*</mark> <mark>[</mark>');
 assert.equal(highlight('<script>', ''),'&lt;script&gt;');
});

test('discovery preserves the summary and includes only supplied search context',()=>{
 const asset={id:'a',content:{title:'title',body:'entire body',summary:'summary'}};
 const [legacy,full]=discoveryData([asset,{...asset,matched_fields:['body'],snippet:'…body'}]);
 assert.equal('snippet' in legacy,false);
 assert.equal(full.summary,'summary');
 assert.equal(full.snippet,'…body');
 assert.deepEqual(full.matched_fields,['body']);
 assert.ok(!JSON.stringify(full).includes('entire body'));
});

test('public usage excludes averages and only an existing rating can be withdrawn',()=>{
 const state={stats:{views:3,downloads:2,reuses:1,rating_count:1,rating_average:4},rating:4,reused:true,version:2};
 for(const role of ['guest','author','reader']){
  const view=usageView(state,'<form>',role);
  assert.match(view,/浏览 3 人 · 下载 2 人/);
  assert.doesNotMatch(view,/复用|平均|name="rating"|data-reuse/);
  assert.equal(view.includes('value="unrate"'),role==='reader');
 }
 assert.doesNotMatch(usageView({...state,rating:null},'<form>','reader'),/<form>|评分/);
});

test('only the owner gets their team revision alongside the visible revision',()=>{
 const item={id:'a',content:{title:'title'},visibility:'team',revision:'visible',team_revision:'other'};
 const [team,mine]=discoveryData([item,{...item,mine:true}]);
 assert.equal(team.revision_id,'visible');
 assert.equal(team.team_revision,undefined);
 assert.equal(mine.team_revision,'other');
});

test('public direct actions target the available content and safe entry',async()=>{
 const {documentDetail}=await import('../dist/assets/document-view.js');
 const {contentFrom}=await import('../dist/assets/model.js');
 const page=(type,extra={})=>documentDetail(type,contentFrom(type,{title:'演示',topic:'office',body:'示例',...extra}),undefined,{id:'demo',published_revision_id:'abc12345'},'/discover','演示');
 assert.match(page('prompt'),/data-copy-source="\/assets\/demo\/copy"/);
 for(const type of ['skill','agent','tool']){
  const html=page(type);
  assert.doesNotMatch(html,/查看步骤|查看配置|查看示例|data-use-section/);
  assert.match(html,/文档目录/);
  assert.match(html,/复制正文/);
 }
 for(const url of ['https://iceblueai.com/skills/RexHua/video-remix/'])assert.match(page('agent',{url}),/在线体验 ↗/);
 for(const url of ['https://github.com/example','https://iceblueai.com/other/','https://example.test/APP/RexHua/SocioSync/'])assert.match(page('ai_app',{url}),/外部入口 ↗/);
 for(const url of ['javascript:alert(1)','https://a:b@example.test/',''])assert.doesNotMatch(page('ai_app',{url}),/外部入口 ↗|在线体验 ↗/);
});

test('community links only redirect to authenticated discovery presets',async t=>{
 const {default:Fastify}=await import('fastify');
 const {register}=await import('../dist/assets/community-actions.js');
 const app=Fastify();
 t.after(()=>app.close());
 register(app,{},async req=>({actor:req.headers.cookie?{id:'reader'}:undefined}));
 assert.equal((await app.inject('/community')).headers.location,'/login');
 const get=url=>app.inject({url,headers:{cookie:'session=fixture'}});
 assert.equal((await get('/community')).headers.location,'/discover?view=list&saved=favorite');
 assert.equal((await get('/community?saved=star')).headers.location,'/discover?view=list&saved=star');
 assert.equal((await get('/community?saved=other')).statusCode,400);
});

test('published workbench attribution fallback is exact and never overrides an entry',async()=>{
 const {parseDocument,DomUtils}=await import('htmlparser2');
 const {documentDetail}=await import('../dist/assets/document-view.js');
 const {contentFrom}=await import('../dist/assets/model.js');
 const asset='4ebb77aa-f745-4c54-81a3-692f70c7491e',workbench='https://iceblueai.com/skills/RexHua/video-remix/';
 const actions=({id=asset,source=workbench,url='',experience,type='skill'}={})=>{
  const content={...contentFrom(type,{title:'演示',body:workbench,source}),url};
  const html=documentDetail(type,content,undefined,{id,published_revision_id:'abc12345'},'/discover','演示',undefined,undefined,{experience});
  return DomUtils.findAll(e=>e.attribs.class==='doc-action',parseDocument(html).children)
   .map(e=>[e.name,DomUtils.textContent(e),e.attribs.href]);
 };
 const copy=['button','复制正文',undefined];
 assert.deepEqual(actions(),[['a','在线体验 ↗',workbench],copy]);
 for(const source of ['',workbench+'?x',workbench+'#x',workbench+'index.html','https://iceblueai.com/APP/RexHua/SocioSync/','https://example.org/'])
  assert.deepEqual(actions({source}),[copy]);
 assert.deepEqual(actions({id:'other'}),[copy]);
 assert.deepEqual(actions({type:'agent'}),[copy]);
 assert.deepEqual(actions({url:'javascript:void(0)'}),[copy]);
 const url='https://example.org/';
 assert.deepEqual(actions({url}),[['a','外部入口 ↗',url],copy]);
 assert.deepEqual(actions({url,experience:'/APP/test/'}),[['a','在线体验 ↗','/APP/test/'],copy]);
 const socio='https://iceblueai.com/APP/RexHua/SocioSync/';
 for(const suffix of ['','?preview=1','index.html'])assert.deepEqual(actions({url:socio+suffix}),[['a','外部入口 ↗',socio+suffix],copy]);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {PGlite} from '@electric-sql/pglite';
import {planTurn} from '../dist/assets/studio-planner.js';
import {Redactions} from '../dist/assets/extract-review.js';
import {readFile} from 'node:fs/promises';
import {appendEvent} from '../dist/assets/team-access.js';
import {readSources,recheckSources,searchReferences} from '../dist/assets/studio-sources.js';

const remote={signal:new AbortController().signal,delta:async()=>{}};
const file=(filename,bytes)=>({filename,data:Buffer.from(bytes).toString('base64')});
const read=(inputs,redactions=new Redactions())=>readSources(null,'',inputs,redactions,remote);
function pdf(lines, cid = false) {
  const kids = lines.map((_, i) => (4 + 2 * i) + ' 0 R');
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count ' + lines.length + ' /Kids [' + kids.join(' ') + '] >>',
    cid ? '<< /Type /Font /Subtype /Type0 /BaseFont /STSong-Light /Encoding /UniGB-UCS2-H ' +
      '/DescendantFonts [<< /Type /Font /Subtype /CIDFontType0 /BaseFont /STSong-Light ' +
      '/CIDSystemInfo << /Registry (Adobe) /Ordering (GB1) /Supplement 4 >> >>] >>' :
      '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  for (const line of lines) {
    // PDF.js clips off-page glyphs; fit even the boundary case on the page.
    const fontSize = Math.min(12, 500 / line.length).toFixed(4);
    const operand = cid ? '<' + Buffer.from(line,'utf16le').swap16().toString('hex') + '>' : '(' + line + ')';
    const stream = 'BT /F1 ' + fontSize + ' Tf 40 700 Td ' + operand + ' Tj ET\n';
    objects.push('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] ' +
      '/Resources << /Font << /F1 3 0 R >> >> /Contents ' + (objects.length + 2) + ' 0 R >>');
    objects.push('<< /Length ' + stream.length + ' >>\nstream\n' + stream + 'endstream');
  }
  let data = '%PDF-1.4\n';
  let table = 'xref\n0 ' + (objects.length + 1) + '\n0000000000 65535 f \n';
  for (const [i, object] of objects.entries()) {
    table += data.length.toString().padStart(10, '0') + ' 00000 n \n';
    data += (i + 1) + ' 0 obj\n' + object + '\nendobj\n';
  }
  return Buffer.from(data + table + 'trailer\n<< /Size ' + (objects.length + 1) +
    ' /Root 1 0 R >>\nstartxref\n' + data.length + '\n%%EOF\n');
}

test('joint PDF, paste and text sources retain original page gaps and learn across file and page boundaries',async()=>{
 const masks=new Redactions();
 masks.learn('客户名称：示例风筝。');
 const sources=await read([
  file('handbook.pdf',pdf(['维护面板','','更新工单','密码：','春季代号。','密钥：'],true)),
  file('guide.md','夏季代号。\f示例风筝，维护记录'),
  {text:'示例风筝、春季代号、夏季代号。保留工单。'}
 ],masks);
 assert.deepEqual(sources[0].pages.map(p=>p.page),[1,3,4,5,6]);
 assert.match(sources[0].warnings.join(''),/2/);
 assert.equal(new Set(sources.map(s=>s.id)).size,3);
 assert.match(JSON.stringify(sources),/维护面板/);
 assert.match(JSON.stringify(sources),/保留工单/);
 assert.doesNotMatch(JSON.stringify(sources)+masks.clean('指令使用春季代号和夏季代号'),/春季代号|夏季代号|示例风筝/);
 assert.deepEqual(await read([]),[]);
 const [masked]=await read([{text:'file:///synthetic/example.md 和 /tmp/fixture.txt'}]);
 assert.doesNotMatch(masked.pages[0].text,/example|fixture/);
 const keyHeader=['-----BEGIN','PRIVATE','KEY-----'].join(' ');
 await assert.rejects(read([{text:keyHeader},{text:'fragment'}]),{status:400});
});

test('reject ambiguous inputs and cumulative overflows rather than returning excerpts',async()=>{
 for(const batch of [[{text:' '}],[{text:'a',version:1}],[file('../test.txt','hello')],[{filename:'x.md',data:'YQ==!'}],
   [file('bad.exe','ab')],[file('bad.pdf','not a pdf')],[{assetId:'bad',version:1}]]){
  await assert.rejects(read(batch),{status:400});
 }
 for(const batch of [Array(6).fill({text:'a'}),[{text:'a'.repeat(240000)},{text:'b'}],
  [file('pages.txt','x\f'.repeat(499)+'x'),{text:'last'}],[{filename:'x.md',data:'A'.repeat(28*1024*1024)}]]){
  await assert.rejects(read(batch),{status:413});
 }
});

test('reference follows working, public and team visibility and rejects stale grants',async t=>{
 const db=new PGlite('memory://');
 t.after(()=>db.close());
 const owner=randomUUID(),assetId=randomUUID(),revision=randomUUID();
 await db.exec(`CREATE TABLE users(id uuid,disabled_at timestamptz,user_code text,nickname text);
 CREATE TABLE assets(id uuid,owner_id uuid,working_revision_id uuid,version int,hidden_at timestamptz,deleted_at timestamptz,type text DEFAULT 'skill',published_revision_id uuid);
 CREATE TABLE ads_schema_migrations(filename text);
 CREATE TABLE asset_revisions(id uuid,asset_id uuid,content jsonb);`);
 await db.exec(await readFile(new URL('../migrations/022-ads-ext-team-events.sql',import.meta.url),'utf8'));
 await db.query('INSERT INTO users(id) VALUES ($1)',[owner]);
 await db.query('INSERT INTO assets VALUES ($1,$2,$3,1)',[assetId,owner,revision]);
 await db.query('INSERT INTO asset_revisions VALUES ($1,$2,$3)',[revision,assetId,JSON.stringify({title:'巡检',body:'整理步骤',attachments:[{name:'internal'}],source:'internal',bodyHtml:'internal'})]);
 const input={assetId,version:1};
 const run=user=>readSources(db,user,[input],new Redactions(),remote);
 const sources=await run(owner);
 assert.match(sources[0].pages[0].text,/整理步骤/);
 assert.doesNotMatch(JSON.stringify(sources),/internal/);
 await assert.rejects(run(randomUUID()),{status:404});
 await recheckSources(db,owner,sources);
 await db.exec('UPDATE assets SET version=2');
 await assert.rejects(recheckSources(db,owner,sources),{status:409});
 await db.exec('UPDATE assets SET version=1,hidden_at=now()');
 await assert.rejects(run(owner),{status:404});
 await db.exec('UPDATE assets SET hidden_at=NULL,deleted_at=now()');
 await assert.rejects(run(owner),{status:404});
 await db.exec('UPDATE assets SET deleted_at=NULL');
 const reader=randomUUID(),shared=randomUUID(),team=randomUUID();
 await db.query('INSERT INTO users(id) VALUES ($1)',[reader]);
 await db.query('INSERT INTO asset_revisions VALUES ($1,$2,$3)',[shared,assetId,JSON.stringify({title:'Visible',body:'reviewed'})]);
 const search=()=>searchReferences(db,reader,'vis');
 assert.deepEqual(await search(),[]);
 await db.query('UPDATE assets SET published_revision_id=$1',[shared]);
 const [pub]=await search();
 assert.deepEqual(Object.keys(pub).sort(),['id','title','type','version']);
 assert.deepEqual(await searchReferences(db,reader,'巡检'),[]);
 const load=target=>readSources(db,reader,[{assetId,version:target.version}],new Redactions(),remote);
 const published=await load(pub);
 assert.match(published[0].pages[0].text,/reviewed/);
 assert.doesNotMatch(JSON.stringify(published),/整理步骤|internal/);
 await db.exec('UPDATE assets SET version=3');
 await recheckSources(db,reader,published);
 await db.exec('UPDATE assets SET published_revision_id=NULL');
 await assert.rejects(recheckSources(db,reader,published),{status:404});
 await appendEvent(db,'create',owner,{team,name:'synthetic'});
 const membership=await appendEvent(db,'assign',owner,{team,member:owner});
 await appendEvent(db,'assign',owner,{team,member:reader});
 await appendEvent(db,'publish',owner,{team,asset:assetId,revision:shared,membership});
 const [teamTarget]=await search();
 const teamSources=await load(teamTarget);
 assert.match(teamSources[0].warnings[0],/团队版/);
 await assert.rejects(load(pub),{status:409});
 await appendEvent(db,'remove',owner,{team,member:reader});
 await assert.rejects(recheckSources(db,reader,teamSources),{status:404});
 await appendEvent(db,'assign',owner,{team,member:reader});
 await assert.rejects(recheckSources(db,reader,teamSources),{status:409});
 await db.exec('UPDATE users SET disabled_at=now()');
 assert.deepEqual(await search(),[]);
 await assert.rejects(run(owner),{status:404});
});

test('a reselected PDF keeps one source, while another file of the same name remains distinct',async()=>{
 const a=file('guide.pdf',pdf(['检修单'],true)),b=file('guide.pdf',pdf(['盘点单'],true));
 const prior=await read([a]);
 const added=await readSources(null,'',[a,b],new Redactions(),remote,prior);
 assert.equal(added.length,1);
 assert.match(added[0].pages[0].text,/盘点单/);
 assert.notEqual(added[0].id,prior[0].id);
 assert.equal((await read([a,a])).length,1);
});

test('unchanged TXT uploads keep the original source and changed bytes with the same name add one',async()=>{
 const a=file('input.txt','盘点蓝色货架。'),b=file('input.txt','盘点红色货架。');
 const prior=await read([a]);
 const added=await readSources(null,'',[a,b],new Redactions(),remote,prior);
 assert.equal(added.length,1);
 assert.match(added[0].pages[0].text,/红色/);
 assert.notEqual(added[0].id,prior[0].id);
});

test('studio keeps paragraph boundaries and withheld images never supply pixels',async()=>{
 const absent={withheldImage:true};
 const [source,image]=await readSources(null,'',[
  file('notes.txt','示例\r\n合计 10 件。\r\n\r\n安排\u2029下一段。'),absent
 ],new Redactions(),{...remote,imageAllowed:true,send:async()=>assert.fail('withheld image sent')});
 assert.equal(source.pages[0].text,'示例\n合计 10 件。\n\n安排\n\n下一段。');
 assert.equal(image.kind,'image');
 assert.deepEqual(image.pages,[]);
 assert.match(image.warnings[0],/未发送图片/);
 await assert.rejects(read([{...absent,data:'bad'}]));
});

test('verification labels span PDF pages, TXT boundaries and lines without consuming equipment data',async()=>{
 const codes=Array.from({length:3},()=>randomUUID().slice(0,8));
 const mask=new Redactions();
 const inputs=[file('check.pdf',pdf(['核对码：',codes[0]+'。','核对码：'],true)),
  file('check.txt',codes[1]+'。\n核对码：\n'+codes[2]+'。\n设备编号 P-17，每季度保养，9 月 18 日，温度 62℃，压力 0.34MPa。')];
 const original=structuredClone(inputs);
 const sources=await read(inputs,mask);
 assert.deepEqual(inputs,original);
 const output=JSON.stringify(sources);
 for(const code of codes){
  assert.ok(!output.includes(code));
  assert.ok(!mask.clean('再核实'+code).includes(code));
 }
 for(const fact of ['P-17','每季度','9 月 18 日','62','0.34MPa'])assert.ok(output.includes(fact),fact);
});

test('labelled app fields in short and excerpted TXT and a multi-page PDF have independent quotes',async()=>{
 const title='林场巡查 v2.1',summary='按林区、日期汇总 12 组记录';
 const line='AI App 名称：'+title+'。用途：'+summary+'。正文：标记 0 处遗漏。';
 for(const [name,bytes,page,end] of [
  ['daily.txt',line,1,'。'],
  ['long.txt',line+'\n'+'巡查记录。'.repeat(12000),1,'。'],
  ['notes.txt','App 名称 : '+title+'. 用途: '+summary+'. 正文: 标记 0 处遗漏。',1,'.'],
  ['comma.txt','名称：'+title+'，用途：'+summary+'，正文：标记 0 处遗漏。',1,''],
  ['table.txt','名称：'+title+'；用途：'+summary+'；正文：标记 0 处遗漏。',1,''],
  ['cards.txt','AI App 名称：'+title+'\r\n用途：'+summary+'。\r\n正文：标记 0 处遗漏。',1,'。'],
  ['rows.txt','应用名称：\n'+title+'\n用途：\n'+summary+'。\n正文：标记 0 处遗漏。',1,'。'],
  ['sheet.pdf',pdf(['使用手册',line,'应用入口：https://example.test/hidden'],true),2,'。']
 ]){
  const sources=await read([file(name,bytes)]);
  const {draft,message}=await planTurn({text:'按附件创建一个 AI App',history:[],sources},remote);
  assert.equal(draft.values.title,title,name);
  assert.equal(draft.values.summary,summary+end,name);
  assert.match(draft.values.body,/0 处遗漏/,name);
  assert.doesNotMatch(message,/无法确定应用名称/);
  assert.equal(message.includes('部分摘录'),name==='long.txt');
  for(const [field,value,other] of [['title',title,summary],['summary',summary,title]]){
   const refs=draft.evidence.filter(e=>e.field===field);
   assert.ok(refs.length,name+' '+field);
   for(const e of refs){
    assert.equal(e.source,sources[0].id);
    assert.equal(e.page,page);
    assert.ok(sources[0].pages[page-1].text.includes(e.quote));
    assert.ok(e.quote.includes(value)&&!e.quote.includes(other)&&!e.quote.includes('正文'),name);
   }
  }
  if(name.endsWith('.pdf')){
   assert.equal(draft.values.url,undefined);
   assert.doesNotMatch(JSON.stringify(draft),/example\.test/);
   assert.match(message,/第 3 页.*脱敏/);
  }
 }
});

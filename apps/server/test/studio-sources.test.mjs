import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {PGlite} from '@electric-sql/pglite';
import {Redactions} from '../dist/assets/extract-review.js';
import {readSources,recheckSources} from '../dist/assets/studio-sources.js';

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

test('reference only selects the active owner working text and must still match at reuse',async t=>{
 const db=new PGlite('memory://');
 t.after(()=>db.close());
 const owner=randomUUID(),assetId=randomUUID(),revision=randomUUID();
 await db.exec(`CREATE TABLE users(id uuid,disabled_at timestamptz);
 CREATE TABLE assets(id uuid,owner_id uuid,working_revision_id uuid,version int,hidden_at timestamptz,deleted_at timestamptz);
 CREATE TABLE asset_revisions(id uuid,asset_id uuid,content jsonb);`);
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
 await db.exec('UPDATE assets SET deleted_at=NULL;UPDATE users SET disabled_at=now()');
 await assert.rejects(run(owner),{status:404});
});

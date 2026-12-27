import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {crc32,deflateRawSync} from 'node:zlib';
import Fastify from 'fastify';
import {openDb} from '../dist/db.js';
import {extractPages,selection} from '../dist/assets/material-pages.js';
import {register} from '../dist/assets/material-skill.js';
import {identityStore} from '../dist/identity/store.js';
import {sessionToken,csrfFor} from '../dist/identity/security.js';
import {assetStore} from '../dist/assets/store.js';
import {contentFrom} from '../dist/assets/model.js';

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
test('offline Type0 Chinese text without ToUnicode keeps page numbers and blank-page warnings',async()=>{
  const lines=['跳过','晴天，气温上升。','','测量记录：十二点'];
  const rows=await extractPages(pdf(lines,true),'document.pdf',[4,2,3]);
  assert.deepEqual(rows.map(r=>[r.page,r.text]),[[2,lines[1]],[3,''],[4,lines[3]]]);
  assert.match(rows[1].warnings.join(''),/补录/);
});

function zip(entries) {
  const locals = [], records = [];
  let offset = 0;
  for (const [entry, content, extra = Buffer.alloc(0)] of entries) {
    const name = Buffer.from(entry), body = Buffer.from(content), compressed = deflateRawSync(body), crc = crc32(body);
    const local = Buffer.alloc(30), record = Buffer.alloc(46);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4); local.writeUInt16LE(0x800, 6); local.writeUInt16LE(8, 8);
    local.writeUInt32LE(crc, 14); local.writeUInt32LE(compressed.length, 18); local.writeUInt32LE(body.length, 22);
    local.writeUInt16LE(name.length, 26); local.writeUInt16LE(extra.length, 28);
    record.writeUInt32LE(0x02014b50, 0);
    record.writeUInt16LE(20, 4); record.writeUInt16LE(20, 6); record.writeUInt16LE(0x800, 8); record.writeUInt16LE(8, 10);
    record.writeUInt32LE(crc, 16); record.writeUInt32LE(compressed.length, 20); record.writeUInt32LE(body.length, 24);
    record.writeUInt16LE(name.length, 28); record.writeUInt16LE(extra.length, 30); record.writeUInt32LE(offset, 42);
    locals.push(local, name, extra, compressed); records.push(record, name, extra);
    offset += local.length + name.length + extra.length + compressed.length;
  }
  const directory = Buffer.concat(records), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

test('selected PDF pages retain original numbers, skip other pages and flag scans',async()=>{
 const data=pdf(['skip','Second','','Fourth']);
 const result=await extractPages(data,'report.pdf',[4,2,2]);
 assert.deepEqual(result.map(r=>[r.page,r.text]),[[2,'Second'],[4,'Fourth']]);
 for(const row of await extractPages(data,'report.pdf',[3,5]))assert.match(row.warnings.join(''),/扫描/);
});

test('PPTX uses presentation order, ignores notes and distinguishes chart gaps',async()=>{
 const slides=[1,2,3,4];
 const pptx=zip([
  ['[Content_Types].xml','<Types/>'],
  ['ppt/presentation.xml','<p:presentation>'+slides.map(n=>'<p:sldId r:id="r'+n+'"/>').join('')+'</p:presentation>'],
  ['ppt/_rels/presentation.xml.rels','<Relationships>'+slides.map(n=>'<Relationship Id="r'+n+'" Target="slides/slide'+(5-n)+'.xml"/>').join('')+'</Relationships>'],
  ...slides.map(n=>['ppt/slides/slide'+n+'.xml','<p:sld><a:t>slide &amp; '+n+'</a:t>'+(n===1?'<c:chart/>':'')+'</p:sld>']),
  ['ppt/notesSlides/notesSlide1.xml','<a:t>skip</a:t>']
 ]);
 const result=await extractPages(pptx,'method.pptx',[2,4]);
 assert.deepEqual(result.map(r=>r.text),['slide & 3','slide & 1']);
 assert.match(result[1].warnings.join(''),/图表/);
 assert.match((await extractPages(pptx,'method.ppt',[2]))[0].warnings.join(''),/旧 PPT/);
});

test('page batching limits the count, not the original page number',async()=>{
 for(const input of [[0],[1.5],['2'],[1000001],Array(61).fill(2)])assert.deepEqual(selection(input),[]);
 const data=Buffer.from('skip\f'.repeat(60)+'x'.repeat(60000)+'\fend');
 const pages=await extractPages(data,'source.md',[61,62]);
 assert.equal(pages[0].text.length,60000);assert.equal(pages[0].warnings.length,0);
 assert.match(pages[1].warnings.join(''),/截断/);
 assert.equal((await extractPages(data,'source.md',[62]))[0].text,'end');
});

test('authenticated material access, deletion, excerpt offset and idempotent private draft',async t=>{
 const db=await openDb({dataDir:'memory://'}),app=Fastify(),people=identityStore(db),store=assetStore(db);
 t.after(async()=>{await app.close();await db.close();});
 const seed=code=>people.register(code+'@example.invalid',code,'test',code);
 const token=await seed('Author'),other=await seed('Other');
 const owner=(await people.actor(token)).id;
 await db.query("UPDATE users SET role='admin' WHERE id=$1",[(await people.actor(other)).id]);
 const data=Buffer.from('private original');
 const file={id:randomUUID(),name:'source.txt',size:data.length,access:'private'};
 const assetId=await store.create(owner,'skill',contentFrom('skill',{title:'source'},file),'draft',false);
 const revision=(await store.owned(owner,assetId))[0].working_revision_id;
 register(app,db,async req=>{
   const token=sessionToken(req.headers.cookie);
   return {actor:await people.actor(token),csrf:csrfFor(token),token};
 },{read:async()=>data});
 const post=(path,payload,session=token)=>app.inject({method:'POST',url:'/workspace/materials/'+path,headers:{cookie:'ads_session='+session},payload:{csrf:csrfFor(session),...payload}});
 const request={assetId,fileId:file.id,revision,pages:[1]};
 assert.equal((await post('pages',request,other)).statusCode,404);
 assert.equal((await post('pages',{...request,csrf:'no'})).statusCode,403);
 assert.equal((await post('pages',request)).json().pages[0].text,'private original');
 await db.query('UPDATE assets SET deleted_at=now() WHERE id=$1',[assetId]);
 assert.equal((await post('pages',request)).statusCode,404);
 const excerpt=await post('pages',{filename:'source.txt',data:data.toString('base64'),pages:[61],first:61});
 assert.equal(excerpt.json().pages[0].page,61);
 const draft={title:'方法',steps:'review',scenario:'scenario',requestId:randomUUID(),publish:true,attachment:file,pages:excerpt.json().pages};
 const {id}=(await post('draft',draft)).json();
 assert.ok(id);assert.equal((await post('draft',draft)).json().id,id);
 const [saved]=await store.owned(owner,id);
 assert.equal(saved.published_revision_id,null);assert.equal(saved.working_status,'draft');
 assert.match(saved.content.body,/review/);assert.doesNotMatch(JSON.stringify(saved.content),/private original|source.txt/);
});

test('whole material keeps final pages, reports blank pages and rejects overflow',async()=>{
 const {wholeMaterial}=await import('../dist/assets/material-pages.js');
 const {partition}=await import('../dist/assets/assistant-material.js');
 const lines=[...Array(60).fill('hello'),'','final'];
 const result=await wholeMaterial(pdf(lines),'test.pdf');
 assert.equal(result.pageCount,62);
 assert.deepEqual(result.skipped,[61]);
 assert.deepEqual(result.pages.at(-1),{page:62,text:'final'});
 const text='你'.repeat(39999)+'🌍'+'好'.repeat(80000);
 const chunks=partition((await wholeMaterial(Buffer.from(text),'test.md')).pages);
 assert.equal(chunks.flat().map(p=>p.text).join(''),text);
 assert.ok(chunks.every(chunk=>chunk.length&&chunk.every(p=>p.text.length<=40000&&p.text.isWellFormed())));
 await assert.rejects(wholeMaterial(Buffer.from('x'.repeat(240001)),'test.txt'));
 await assert.rejects(wholeMaterial(Buffer.from('x\f'.repeat(500)+'x'),'test.txt'));
});

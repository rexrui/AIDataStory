import {test} from 'node:test';
import assert from 'node:assert/strict';
import * as files from '../dist/assets/files.js';
const {attachmentFor}=files;
import {editor} from '../dist/assets/views.js';
import {contentFrom,types} from '../dist/assets/model.js';
const pdf=Buffer.from('%PDF-1.7\nfixture\n%%EOF');
for(const type of Object.keys(types))test(type+' accepts a PDF and exposes the shared attachment field',()=>{
 const file=attachmentFor(type,{name:'材料.pdf',bytes:pdf});assert.ok(file);
 const html=editor({type,content:contentFrom(type,{}),csrf:'test',canUpload:true});
 assert.match(html,/name="attachment"/);assert.match(html,/\.pdf/);
});
test('attachment path is generated from validated identities and carries checksum',()=>{
 const file=attachmentFor('agent',{name:'材料.pdf',bytes:pdf});
 assert.equal(typeof files.locateAttachment,'function');
 const result=files.locateAttachment(file,'marketing','agent','12345678-1234-1234-1234-123456789abc',pdf,true);
 assert.match(result.objectKey,/^assets\/marketing\/agent\/12345678-1234-1234-1234-123456789abc\/[\da-f-]+\/file.pdf$/);
 assert.match(result.sha256,/^[\da-f]{64}$/);assert.equal(result.access,'private');
 assert.throws(()=>files.locateAttachment(file,'../escape','agent','bad',pdf));
});
test('100 MiB is inclusive across PDF, text and legacy Office',()=>{
 const bytes=Buffer.alloc(100*1024*1024,'x');
 for(const [name,signature]of [['ok.txt','text'],['ok.pdf','%PDF-'],['ok.ppt',Buffer.from('d0cf11e0a1b11ae1','hex')]]){
  Buffer.from(signature).copy(bytes);
  assert.equal(attachmentFor('agent',{name,bytes})?.size,bytes.length,name);
 }
});
test('large JSON validation checks structure without expanding the file into objects',()=>{
 const bytes=Buffer.alloc(6*1024*1024,32);
 for(const [sample,ok] of [
  ['{"a":[null,true,false,-1.23E+3,{},[],"文本"]}',true],
  ['[0,]',false],['{}[]',false],['{"x":01}',false],['"bad\\x"',false],['[1e]',false],
  ['['.repeat(600)+']'.repeat(600),false]
 ]){
  bytes.fill(32);bytes.write(sample);
  assert.equal(Boolean(attachmentFor('tool',{name:'data.json',bytes})),ok,sample.slice(0,50));
 }
});
test('rejects spoofed PDF, executable, invalid text and oversized PDF',()=>{
 for(const upload of [{name:'fake.pdf',bytes:Buffer.from('not PDF')},{name:'run.exe',bytes:pdf},{name:'bad.json',bytes:Buffer.from('{')},{name:'large.pdf',bytes:Buffer.concat([pdf,Buffer.alloc(100*1024*1024)])}])assert.equal(attachmentFor('agent',upload),null);
});
test('Skill ZIP is stored without extraction; other types reject ZIP',()=>{
 const zip={name:'skill.zip',bytes:Buffer.from('504b0506000000000000000000000000000000000000','hex')};
 assert.ok(attachmentFor('skill',zip));assert.equal(attachmentFor('agent',zip),null);
});

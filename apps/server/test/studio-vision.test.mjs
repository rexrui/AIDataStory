import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {crc32,deflateSync,inflateSync} from 'node:zlib';
import {cleanPng} from '../dist/assets/studio-vision.js';
import {readSources} from '../dist/assets/studio-sources.js';
import {Redactions} from '../dist/assets/extract-review.js';
import {StudioError} from '../dist/assets/studio-protocol.js';

function chunk(kind,bytes){
 const data=Buffer.concat([Buffer.from(kind),bytes]);
 const size=Buffer.alloc(4),crc=Buffer.alloc(4);
 size.writeUInt32BE(bytes.length);
 crc.writeUInt32BE(crc32(data));
 return Buffer.concat([size,data,crc]);
}
function png(width=2,height=1,pixels=[0,12,34,56,0,10,20,30,255]){
 const header=Buffer.alloc(13);
 header.writeUInt32BE(width);
 header.writeUInt32BE(height,4);
 header[8]=8;
 header[9]=6;
 return Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),chunk('IHDR',header),
  chunk('tEXt',Buffer.from('Comment\0private-metadata')),chunk('IDAT',deflateSync(Buffer.from(pixels))),chunk('IEND',Buffer.alloc(0))]);
}
const pixels=bytes=>inflateSync(bytes.subarray(41,41+bytes.readUInt32BE(33)));
const image={filename:'private-name.png',data:png().toString('base64')};
const read=(inputs,send,options={},db=null)=>readSources(db,randomUUID(),inputs,new Redactions(),
 {signal:new AbortController().signal,delta:async()=>{},send,imageAllowed:true,...options});
const response=fields=>Response.json({output:[{content:[{type:'output_text',text:JSON.stringify(fields)}]}]});

test('PNG re-encoding removes metadata and invisible colors and reconstructs each row filter',async()=>{
 const clean=await cleanPng(png());
 assert.equal(clean.includes('private-metadata'),false);
 assert.deepEqual([...pixels(clean)],[0,255,255,255,10,20,30]);
 for(const filter of [0,1,2,3,4]){
  const delta=[0,0,10,5,10][filter],second=[0,10,10,10,10][filter];
  const sample=png(2,2,[0,10,10,10,255,10,10,10,255,filter,
    10-delta,10-delta,10-delta,255-[0,0,255,127,255][filter],
    10-second,10-second,10-second,filter?0:255]);
  assert.deepEqual([...pixels(await cleanPng(sample))],[0,10,10,10,10,10,10,0,10,10,10,10,10,10]);
 }
});

test('invalid later inputs, overflows and restricted references prevent even the first dispatch',async()=>{
 let calls=0;
 const send=async()=>{calls++;return response({text:'unexpected'});};
 const broken=png();
 broken[broken.length-1]^=1;
 for(const bytes of [broken,png(5000),png(3000,3000),png(1,1,new Uint8Array(10000)),png(1,1,[5,0,0,0,0]),Buffer.concat([png(),Buffer.of(0)])]){
  await assert.rejects(read([image,{...image,data:bytes.toString('base64')}],send),StudioError);
 }
 for(const items of [[{text:'密码：'+'春'.repeat(600)}],[{text:'文'.repeat(200000)},{text:'字'.repeat(50000)}],[{text:'a',extra:true}]]){
  await assert.rejects(read([image,...items],send),StudioError);
 }
 const ref={assetId:randomUUID(),version:1};
 await assert.rejects(read([image,ref],send,{},{query:async()=>({rows:[]})}),{status:404});
 const visible={query:async()=>({rows:[{title:'站内',working:1}]})};
 for(const [inputs,options] of [[[image,ref],{}],[[image],{imageAllowed:false}],[[image],{imageAllowed:undefined}],[[image],{send:undefined}]]){
  const [source]=await read(inputs,send,options,visible);
  assert.deepEqual(source.pages,[]);
  assert.match(source.warnings[0],/未发送/);
 }
 assert.equal(calls,0);
});

test('only sanitized pixels reach the mock and chart observations retain source and uncertainty',async()=>{
 let calls=0;
 const results=await read([image,{text:'客户：风筝样本。\n春季项目'},image],async body=>{
  calls++;
  assert.doesNotMatch(JSON.stringify(body),/private-name|风筝样本|春季项目/);
  assert.equal(body.store,false);
  const url=body.input[0].content[1].image_url;
  assert.match(url,/^data:image\/png;base64,/);
  assert.deepEqual(Buffer.from(url.split(',')[1],'base64'),await cleanPng(png()));
  return response(calls===1?{text:'风筝样本销量增加',unit:'件',range:'上半年',uncertainty:'末月模糊',region:'右上',axes:'月份',legend:'产品'}:{text:'客户：春季项目。'});
 });
 assert.equal(calls,2);
 assert.notEqual(results[0].id,results[2].id);
 assert.equal(results[0].pages[0].page,1);
 assert.match(results[0].pages[0].text,/图1.*销量增加\n单位:件;范围:上半年;不确定处:末月模糊\n区域:右上;坐标轴:月份;图例:产品/);
 assert.doesNotMatch(JSON.stringify(results),/风筝样本|春季项目/);
 assert.match(results[2].pages[0].text,/图2/);
});

test('unreadable output gives no evidence, cancellation and revocation stop subsequent requests',async()=>{
 const [source]=await read([image],async()=>response({text:42}));
 assert.deepEqual(source.pages,[]);
 assert.match(source.warnings[0],/未能可靠/);
 const [over]=await read([image],async()=>response({text:'a'.repeat(70000)}));
 assert.deepEqual(over.pages,[]);
 const controller=new AbortController();
 let calls=0;
 await assert.rejects(read([image,image],async()=>{
  calls++;controller.abort();return response({text:'late'});
 },{signal:controller.signal}),{name:'AbortError'});
 assert.equal(calls,1);
 await assert.rejects(read([image,image],async()=>{calls++;throw new StudioError(403,'授权变化');}),{status:403});
 assert.equal(calls,2);
});

test('prior blank pages still count before dispatch on an appended batch',async()=>{
 const masks=new Redactions();
 let calls=0;
 const remote={imageAllowed:true,signal:new AbortController().signal,send:async()=>{calls++;return response({text:'unexpected'});}};
 const prior=await readSources(null,'',[{filename:'gaps.txt',data:Buffer.from('visible'+'\f'.repeat(499)).toString('base64')}],masks,remote);
 assert.equal(prior[0].pages.length,1);
 await assert.rejects(readSources(null,'',[image],masks,remote,prior.map(s=>({...s}))),{status:413});
 assert.equal(calls,0);
 assert.equal(prior[0].pages[0].text,'visible');
});

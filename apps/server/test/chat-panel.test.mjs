import test from 'node:test';
import assert from 'node:assert/strict';
import {preference,resultText,historyBounds,composerKey} from '../../web/capture-chat.mjs';

test('consent requires the current account and revision, never a legacy chat grant',()=>{
 const current={account:'member',revision:'1'};
 for(const state of ['allowed','denied','unset']){
   assert.deepEqual(preference({...current,state},'member'),{state,revision:'1'});
 }
 for(const data of [{...current,modelEnabled:true},{...current,state:'allowed',account:'other'},{account:'member',state:'allowed'}]){
   assert.throws(()=>preference(data,'member'));
 }
});

test('old search templates offer reading instead of saving and preserve user content',()=>{
 for(const reply of ['找到 2 项。显示前 2 条，可按编号查看、比较或另存。','已选中该条，输入「用第1个另存」可整理摘记。','请说具体编号，例如「打开第一个」或「用第二个另存」。']){
   const turn={text:'帮我查查PPT相关的资产',reply,results:[{title:'另存功能'}]};
   assert.doesNotMatch(resultText(turn),/另存/);
   assert.equal(turn.text,'帮我查查PPT相关的资产');
   assert.equal(turn.results[0].title,'另存功能');
   assert.equal(resultText({...turn,card:{}}),reply);
 }
 assert.equal(resultText({reply:'确认另存',derived:true,results:[]}),'确认另存');
});

test('switching the selected item only replaces the prefix supplied by the panel',async()=>{
 const {followQuestion}=await import('../../web/capture-chat.mjs');
 const first=followQuestion('适合谁？',undefined,1);
 assert.equal(followQuestion(first.text,first.prefix,2).text,'第2条适合谁？');
 assert.equal(followQuestion(first.text,first.prefix,1).text,first.text);
 assert.equal(followQuestion('第1条适合谁？',undefined,1).prefix,undefined);
 assert.equal(followQuestion('对比第1条',first.prefix,2).text,'第2条对比第1条');
});

test('history divider preserves a readable chat and clamps restored widths',()=>{
 assert.deepEqual(historyBounds(1120,260),{min:200,max:360,now:260});
 for(const width of [680,700,800,1120]){
   const {min,max,now}=historyBounds(width,500);
   assert.equal(now,max);
   assert(max<=width*.4&&max<=360&&width-max-12>=400);
   assert.equal(historyBounds(width,0).now,min);
 }
});

test('composer distinguishes newline, send, IME selection, repeat and pending sends',()=>{
 const key=(options={},composing=false,locked=false)=>composerKey({key:'Enter',...options},composing,locked);
 for(const options of [{},{ctrlKey:true},{metaKey:true}])assert.equal(key(options),'send');
 assert.equal(key({altKey:true}),'newline');
 for(const options of [{isComposing:true},{keyCode:229},{key:'Tab'},{shiftKey:true}])assert.equal(key(options),undefined);
 assert.equal(key({},true),undefined);
 assert.equal(key({repeat:true}),'ignore');
 assert.equal(key({},false,true),'ignore');
});

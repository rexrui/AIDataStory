import test from 'node:test';
import assert from 'node:assert/strict';
import {materialIntent as intent} from '../../web/chat-material.mjs';

test('assistant routes attachments and explicit text before embedded source links',()=>{
 const url='https://github.com/example/guide/tree/main/example';
 assert.equal(intent('',{name:'notes.pdf'}).kind,'file');
 assert.equal(intent('',{name:'SKILL.md'}).kind,'markdown');
 assert.equal(intent('拆分为几个方法',{name:'notes.md'}).kind,'file');
 assert.deepEqual(intent('导入 '+url),{kind:'github',url});
 assert.deepEqual(intent('提炼 Skill：记录 '+url),{kind:'text',text:'记录 '+url});
 assert.equal(intent('https://github.com.example.org/guide'),undefined);
});

test('only explicit positive selection saves an active material, follow-ups retain the target',()=>{
 const ask=s=>intent(s,null,'skill');
 assert.deepEqual(ask('只保存第 2 条'),{kind:'save',index:1});
 assert.deepEqual(ask('保存第三个'),{kind:'save',index:2});
 assert.deepEqual(ask('第 1 条怎么用？'),{kind:'explain',index:0});
 assert.deepEqual(ask('把第 2 条改成通用版'),{kind:'refine',index:1});
 assert.deepEqual(ask('精简成 3 步'),{kind:'refine',index:undefined});
 assert.equal(ask('不要保存第2条'),undefined);
 assert.equal(ask('搜索报告模板'),undefined);
 assert.equal(intent('保存第二条'),undefined);
});

test('import limits and negative instructions never cause implicit model extraction',async()=>{
 const {markdownBody}=await import('../../web/chat-material.mjs');
 for(const size of [163840,163841]){
  const file={name:'notes.MD',size};
  for(const line of ['','仅导入','不要提炼，仅导入','不用总结','只导入不要生成 Skill']){
   assert.equal(intent(line,file).kind,'markdown');
  }
  assert.equal(intent('提炼 Skill',file).kind,'file');
 }
 assert.equal((await markdownBody(new Blob(['a'.repeat(40000)]))).length,40000);
 await assert.rejects(markdownBody(new Blob(['a'.repeat(40001)])),/四万字/);
 await assert.rejects(markdownBody(new Blob(['a'.repeat(163840)])),/四万字/);
 await assert.rejects(markdownBody(new Blob(['a'.repeat(163841)])),/160 KiB/);
 for(const line of ['不外发','不要发送给模型','只在本地处理','不要提炼','禁止使用远程 AI']){
  assert.equal(intent(line,{name:'book.pdf'}).kind,'hold');
  assert.equal(intent(line+'，精简第二条',null,'skill').kind,'hold');
 }
});

test('a disclosure veto overrides extraction for every attachment, paste and revision',()=>{
 for(const veto of ['禁止外传','不要发给火山方舟','请勿发给第三方','不能外发','不得传到云端','仅限本地','只做本地处理','仅做本地提炼','请在本机上完成','提炼仅限站内','保持离线','本地和远程都试试','请勿\n发 出']){
  for(const ext of ['txt','pdf','pptx','md']){
   const file={name:'sample.'+ext};
   assert.equal(intent('提炼 Skill，'+veto,file).kind,'hold');
   assert.equal(intent('提炼 Skill',file).kind,'file');
  }
  assert.equal(intent('提炼 Skill：核对库存。\n'+veto).kind,'hold');
  assert.equal(intent(veto+'，精简第二条',null,'skill').kind,'hold');
 }
 assert.equal(intent('提炼 Skill：核对库存。').kind,'text');
 assert.equal(intent('精简第二条',null,'skill').kind,'refine');
});

test('a local edit takes precedence over an embedded paste command',()=>{
 for(const line of ['这份材料只在本地重新提炼 Skill：精简第一条','只在本地，提炼 Skill：精简第 1 条',
  '提炼 Skill：当前材料仅在本机处理','提炼 Skill：请精简，只在本地','请把这份材料提炼 Skill：不要外传']){
  assert.deepEqual(intent(line,null,'skill'),{kind:'hold',restrictActive:true},line);
 }
 for(const line of ['提炼 Skill：核对库存。请勿外发','禁止外传，提炼 Skill：核对库存。']){
  assert.deepEqual(intent(line,null,'skill'),{kind:'hold',restrictActive:false},line);
 }
 assert.equal(intent('仅在本地',{name:'new.txt'},'skill').restrictActive,false);
 assert.equal(intent('提炼 Skill：核对库存。',null,'skill').kind,'text');
 assert.equal(intent('精简第一条',null,'skill').kind,'refine');
});

test('a veto needs separate source text to leave the active batch unrestricted',()=>{
 for(const ref of ['上面那份材料','刚上传的文件','你刚总结的内容','上一轮的结果']){
  for(const line of ['提炼 Skill：把'+ref+'精简一下，只在本地处理','仅本机。提炼 Skill：'+ref+'请改写',
   '提炼 Skill：仅本地。请换个标题，对象是'+ref+'。']){
   assert.equal(intent(line,null,'skill').restrictActive,true,line);
  }
 }
 for(const body of ['仅限本地','请勿外发。继续','缩短一点，只在本地','盘点流程。请重写。禁止外传']){
  assert.equal(intent('提炼 Skill：'+body,null,'skill').restrictActive,true,body);
 }
 assert.equal(intent('提炼 Skill：盘点流程。核对库存。请勿外发',null,'skill').restrictActive,false);
});

test('unmarked directions are not pasted procedures, even after a veto clause',()=>{
 for(const instruction of ['按原稿列出要点','对照首版梳理流程','前两步对调','首条缩成一句话','篇幅减半',
  '写得短些','前两条合成一条','简明扼要些','压到三行','用刚出的版本做底稿','开头那句拿掉',
  '字数减半，格式不变','参照本轮候选列出操作要点','以原稿为准','内容控制在三行以内']){
  for(const body of [instruction+'，只在本地处理','请勿外发。'+instruction]){
   assert.equal(intent('提炼 Skill：'+body,null,'skill').restrictActive,true,body);
  }
 }
 for(const body of ['新材料如下。把货物分类。核对库存。','新材料如下。清点其他品类的货物。',
  '统计本周访问量。','配送操作。检查包裹。记录状态。','盘点库存并登记差异。']){
  assert.equal(intent('提炼 Skill：'+body+'禁止外传',null,'skill').restrictActive,false,body);
 }
});

test('the object of an action must identify a source, not refer to a prior result',()=>{
 for(const task of ['整理它','检查上述内容','分析这段材料','复核刚刚给的文本','整理之前的结果','核对第二步',
  '整理前两条','检查原文','整理成表格','生成一个大纲','核对这段文字','核对它的库存','整理上述库存','核对原表库存',
  '把上面那份材料换成清单。核对库存','整理这段原文']){
  assert.equal(intent('提炼 Skill：'+task+'。请勿外发',null,'skill').restrictActive,true,task);
 }
 for(const verb of ['复核','整理','分析']){
  for(const ref of ['刚上传的文件','你刚总结的内容','本批材料','这份材料']){
   assert.equal(intent('提炼 Skill：'+verb+ref+'，只在本地处理',null,'skill').restrictActive,true,verb+ref);
  }
  for(const marker of ['','新材料如下。']){
   assert.equal(intent('提炼 Skill：'+marker+verb+'库存差异，禁止外传。',null,'skill').restrictActive,false);
  }
 }
});

test('a type correction preserves disclosure policy and an explicit veto still wins',async()=>{
 const {refusesRemote}=await import('../../web/material-policy.mjs');
 for(const text of ['不对，我要沉淀为AI App资产','不是 Skill，是 AI App','不对，我要 App','去掉客户名称','再提醒一下，这里不会直接发消息。']){
  assert.equal(refusesRemote(text),false,text);
 }
 for(const text of ['不对，我要 AI App，不要外发','不要把材料发给第三方','不对，我要 App，只在本地','别交给模型','请勿发给 AI App','不要用 AI','停止外发','禁用外部模型','关闭远程处理','停止发送给模型','关掉外发','这里不会直接发消息。请勿外发。']){
  assert.equal(refusesRemote(text),true,text);
 }
});

test('scope constraints on an existing App update allow the PDF, while vetoes win',()=>{
 const line='帮我更新之前那个 App，只补上效果复盘，其他不动。';
 const pdf={name:'guide.pdf'};
 assert.equal(intent(line,pdf).kind,'file');
 assert.equal(intent(line+'禁止外发',pdf).kind,'hold');
 assert.equal(intent(line+'不要提炼',pdf).kind,'hold');
});

test('an attached correction routes as a file unless extraction or disclosure is refused',()=>{
 const pdf={name:'report.pdf'};
 for(const line of ['不对，我要沉淀为AI App资产','不对，换用这份新 PDF，我要沉淀为AI App资产','不对，把新附件一起加上，我要沉淀为AI App资产','不是 Skill，是 AI App']){
  for(const active of [null,'skill']){
   assert.equal(intent(line,pdf,active).kind,'file');
   for(const veto of ['禁止外发','不要提炼','禁用外部模型'])assert.equal(intent(line+'，'+veto,pdf,active).kind,'hold');
  }
 }
});

test('the verb 识别 does not cancel an attached chart, explicit denials still win',()=>{
 const route=text=>intent(text,{name:'chart.png'},'skill').kind;
 assert.equal(route('仅本次允许识别图表'),'file');
 for(const text of ['别识别图表','不要识别图片','识别图表但禁止外发','识别图表，别上传'])assert.equal(route(text),'hold');
});

test('quality constraints keep the attachment but do not override refusal',()=>{
 const pdf={name:'guide.pdf'};
 for(const line of ['根据这份维护材料生成一个 AI App 预览；材料没有使用入口时先留空，不要编造网址或页号',
  '根据这份维护材料生成一个 AI App；没有使用入口时留空，不要编造页号']){
  assert.equal(intent(line,pdf).kind,'file');
  for(const veto of ['不读取附件','禁止外发','不要提炼','不要提交','不要识别图片']){
   assert.equal(intent(line+'，'+veto,pdf).kind,'hold');
   assert.equal(intent(veto+'。'+line,pdf,'skill').kind,'hold');
  }
 }
});

test('an explicit same-source correction can request deduplication without removing vetoes',()=>{
 const file={name:'guide.pdf'};
 const line='不对，我要沉淀为AI App资产；沿用刚才同一份 PDF 纠正，不要重复取材';
 assert.equal(intent(line,file,'skill').kind,'file');
 for(const veto of ['不读取附件','不要再用原材料','禁止外发']){
  assert.equal(intent(line+'，'+veto,file,'skill').kind,'hold');
 }
});

test('attachment edit guards only exempt a standalone field preservation clause',()=>{
 const route=text=>intent(text,{name:'三页提纲.txt'}).kind;
 for(const guard of ['正文别动','标题不改','受众保持不变','正文不要修改','正文别改']){
  const text='把摘要改为 核对受众再整理三页，'+guard;
  assert.equal(route(text),'file');
  for(const deny of ['不读取附件','禁止外发','不要再用原材料'])assert.equal(route(text+'，'+deny),'hold');
 }
 assert.equal(route('把摘要改为新摘要，正文别动附件内容'),'hold');
 for(const q of ['按这份材料更新现有工作版的用途，正文别动','请按这份回访材料更新现有工作版的用途，正文别动。','按材料调整该资产的用途，正文别动']){
  assert.deepEqual(intent(q,{name:'回访.pdf'}),{kind:'file',summaryEdit:true});
  for(const veto of ['禁止读取','别上传','不能外发','不要使用附件','禁止解析'])
   assert.equal(route(q+'，'+veto),'hold');
 }
 assert.equal(route('更新现有工作版的用途，正文别动附件内容'),'hold');
});

test('a local conversion requires a positive instruction and respects simultaneous reading vetoes',async()=>{
 const {localProposalType}=await import('../../web/chat-studio.mjs');
 for(const line of ['整理为 App，不能外发。','整理成 AI App，禁止外发。','不能外发，整理为 App。']){
  assert.deepEqual(intent(line,null,'skill'),{kind:'hold',restrictActive:true});
  assert.equal(localProposalType(line),'ai_app');
 }
 for(const veto of ['禁止读取附件','不要再处理材料','不许识别文件','不要整理为 App']){
  assert.equal(localProposalType('整理为 App，'+veto+'，不能外发。'),null);
 }
 assert.equal(localProposalType('只在站内处理，不能外发。'),undefined);
});

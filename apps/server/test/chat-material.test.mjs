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

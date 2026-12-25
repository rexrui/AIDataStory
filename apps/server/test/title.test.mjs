import {test} from 'node:test';
import assert from 'node:assert/strict';
import {bilingualTitle,contentFrom,validate,titleError,types} from '../dist/assets/model.js';

test('consistent bilingual names for every asset type, including English product identifiers',()=>{
 for(const kind of Object.keys(types)){
  const c=contentFrom(kind,{title:'  ppt-kit｜ PPT 模板  '});
  assert.equal(c.title,'PPT 模板 | ppt-kit');
  assert.equal(bilingualTitle(c.title),c.title);
  assert.equal(contentFrom(kind,{title:'草稿｜'},undefined,true).title,'草稿｜');
 }
});
test('partial and ambiguous names can be drafted but not published or set private',()=>{
 for(const title of ['中文','Test','中文 | ',' | English','A|B','甲|乙','甲 | Test | A','中文 | 123']){
  const c=contentFrom('prompt',{title,summary:'说明',body:'测试',topic:'office'});
  assert.equal(validate('prompt',c,false),'');
  assert.equal(validate('prompt',c,true),titleError);
  assert.equal(validate('prompt',c,false,undefined,true),titleError);
 }
});

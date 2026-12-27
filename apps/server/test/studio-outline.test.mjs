import test from 'node:test';
import assert from 'node:assert/strict';
import {appOutline} from '../../web/studio-document.mjs';

test('App preview keeps short descriptions and complete clauses in source order',()=>{
 for(const [first,second] of [['',''],['1.','2.'],['1)','2)'],['（一）','（二）'],['功能一：','功能二：'],['一、','二、'],['- ','- '],['功能：','功能：']]){
  assert.deepEqual(appOutline(first+'筛选\n按日期筛选。\n'+second+'核对\n选择日期，核对差异。导出结果。'),[
   {title:'筛选',description:'按日期筛选'},{title:'核对',description:'选择日期，核对差异'}
  ]);
 }
});
test('App outline does not invent capabilities or duplicate unstructured prose',()=>{
 assert.deepEqual(appOutline(''),[]);
 assert.deepEqual(appOutline('输入：清单\n输出：差异'),[]);
 assert.deepEqual(appOutline('用于核对差异。\n比例为 1.2%。'),[]);
 assert.deepEqual(appOutline('1.2%'),[]);
 assert.deepEqual(appOutline('筛选：按日期筛选。\n核对：选择日期，核对差异。'),[
  {title:'筛选',description:'按日期筛选。'},{title:'核对',description:'选择日期，核对差异。'}
 ]);
 assert.deepEqual(appOutline('功能：核对：逐条检查'),[{title:'核对',description:'逐条检查'}]);
 assert.deepEqual(appOutline('1) 核对\n2) 筛选\n3) 导出'),[{title:'核对',description:''},{title:'筛选',description:''}]);
});
test('Usage notes and limits do not displace unnumbered features',()=>{
 for(const prefix of ['','使用']){
  assert.deepEqual(appOutline(prefix+'说明\n仅供仓库主管使用。\n'+prefix+'边界\n只读汇总数据。'),[]);
 }
 const one='库存核对\n逐行核实存量。';
 const two=one+'\n库存导出\n按季度，导出结果。';
 assert.deepEqual(appOutline(one+'\n使用边界\n仅供仓库主管使用。'),[{title:'库存核对',description:'逐行核实存量'}]);
 for(const prefix of ['','用途：核对差异\n','使用说明\n仅供仓库主管使用。\n']){
  assert.deepEqual(appOutline(prefix+two).map(item=>item.title),['库存核对','库存导出']);
 }
});

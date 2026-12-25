import test from 'node:test';
import assert from 'node:assert/strict';
import {proposalState} from '../../web/capture-chat.mjs';

test('text confirmation keeps only the latest live preview actionable',()=>{
 const original={card:{version:1},proposalId:'a',expires:200};
 const revision={card:{version:2},proposalId:'b',expires:210};
 const turns=[original,revision,{text:'确认'}];
 const latest=turns.findLast(turn=>turn.card);
 assert.equal(proposalState(original,latest,100),'inactive');
 assert.equal(proposalState(revision,latest,100),'active');
 assert.equal(proposalState(revision,latest,210),'expired');
 for(const [patch,expected] of [[{cancelled:true},'inactive'],[{saved:'draft'},'saved'],[{proposalId:undefined},'expired'],[{expires:undefined},'expired']]){
   const closed={...revision,...patch};
   assert.equal(proposalState(closed,closed,100),expected);
   assert.equal(proposalState(original,closed,100),'inactive');
 }
});

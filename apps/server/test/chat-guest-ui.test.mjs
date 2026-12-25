import test from 'node:test';
import assert from 'node:assert/strict';
import {guestReply} from '../../web/capture-chat.mjs';

test('missing guest sources discard the selection and derived comparison together',()=>{
 const stale={context:'old',reply:'old comparison',results:[{title:'old'},{unavailable:true}]};
 const response=guestReply(stale);
 assert.equal(response.reset,true);
 assert.equal(response.context,undefined);
 assert.deepEqual(Object.keys(response.turn),['reply']);
 assert.doesNotMatch(response.turn.reply,/old/);
});

test('invalidation resets history even when a fresh search returns valid public items',()=>{
 const fresh={reply:'new',results:[{title:'new'}]};
 assert.deepEqual(guestReply({...fresh,invalidated:true,context:'new'}),{reset:true,turn:fresh,context:'new'});
 assert.equal(guestReply({invalidated:true,reply:'expired'}).reset,true);
 assert.equal(guestReply(fresh).reset,false);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {guestReply,publicResultLink} from '../../web/capture-chat.mjs';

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

test('only public results on discovery carry supported local filters',()=>{
 const href='/assets/12345678-1234-1234-1234-123456789abc';
 const page=new URL('https://example.test/discover?view=list&q=PPT&type=Skill&from=/other&session=secret&assistant=1&tag=https://example.test#other');
 assert.equal(new URL(publicResultLink(href,page),page).searchParams.get('from'),'/discover?view=list&q=PPT&type=Skill');
 assert.equal(publicResultLink('/workspace/123',page),'/workspace/123');
 assert.equal(publicResultLink(href,new URL('/login',page)),href);
 assert.equal(publicResultLink('//example.test/'+href,page),'//example.test/'+href);
});

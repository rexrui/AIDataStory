import test from 'node:test';
import assert from 'node:assert/strict';
import {readEvents} from '../../web/chat-studio.mjs';

test('a complete final event can end at EOF, a partial one cannot complete a turn',async()=>{
 const partial='{"event":"delta","text":"已读"}\r\n';
 const messages=[];
 const read=tail=>readEvents(new Response(partial+tail),e=>messages.push(e.text));
 assert.equal((await read('{"event":"done","message":"完成"}')).message,'完成');
 await assert.rejects(read('{"event":"done","message":"截'),/中断/);
 await assert.rejects(read('{"event":"error","status":400,"error":"材料不可读"}'),{status:400,message:'材料不可读'});
 assert.deepEqual(messages,['已读','已读','已读']);
});

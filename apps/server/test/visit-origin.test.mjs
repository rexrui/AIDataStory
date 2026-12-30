import {test} from 'node:test';
import assert from 'node:assert/strict';
import {markVisitProxy,visitOrigin,upstreamHost} from '../dist/assets/visit-origin.js';
import {createApp} from '../dist/app.js';

test('only explicit internal hosts on the real local proxy support both exact public origins',()=>{
  const origins=new Set(['https://one.test','https://two.test']);
  const upstream='gateway.internal:8080';
  function accept({origin='https://one.test',host=upstream,trust='127.0.0.1',peer='127.0.0.1',
    configured=upstream,site='same-origin',mode='same-origin'}={}){
    const req={raw:{socket:{remoteAddress:peer}},headers:{origin,host,'sec-fetch-site':site,'sec-fetch-mode':mode,
      'x-forwarded-host':'one.test','x-forwarded-for':'127.0.0.1','x-forwarded-proto':'https'}};
    markVisitProxy(req,trust,configured);
    return visitOrigin(req,origins);
  }
  for(const origin of origins){
    assert.equal(accept({origin}),true);
    assert.equal(accept({origin,host:new URL(origin).host,trust:false}),true);
  }
  for(const parameters of [{trust:false},{peer:'192.0.2.1'},{configured:null},{host:'other.test'},
    {origin:'http://one.test'},{origin:'https://one.test:1234'},{origin:'null'},
    {mode:'cors'},{site:'same-site'},{site:'cross-site'},{mode:null},{site:null},
    {host:'two.test',configured:'two.test'}])assert.equal(accept(parameters),false);
  for(const value of ['gateway','127.0.0.1:8080',upstream])assert.equal(upstreamHost(value),value);
  for(const value of ['', '*','x:0','x:65536','https://x','x/y','x,y','x..y',' a','user@host','a:1:2'])
    assert.throws(()=>upstreamHost(value),/Invalid/);
  for(const [trustProxy,visitUpstreamHost] of [[false,upstream],['127.0.0.1','two.test']])
    assert.throws(()=>createApp({}, {origin:'https://one.test',additionalOrigins:['https://two.test'],trustProxy,visitUpstreamHost}),/trusted local proxy/);
});

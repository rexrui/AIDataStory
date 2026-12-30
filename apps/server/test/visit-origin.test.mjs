import {test} from 'node:test';
import assert from 'node:assert/strict';
import {markVisitProxy,visitOrigin,visitProxy,upstreamHost} from '../dist/assets/visit-origin.js';

test('a trusted proxy binds exactly two browser origins to a third allowed Host',()=>{
  const sources=['https://one.test','https://two.test'];
  const upstream='gateway.test:8080',third='https://'+upstream;
  const origins=new Set([...sources,third,'https://other.test']);
  const proxy=visitProxy('127.0.0.1',upstream,sources,origins);
  const direct=visitProxy(false,undefined,undefined,origins);
  function accept({origin=sources[0],host=upstream,peer='127.0.0.1',site='same-origin',mode='same-origin'}={},binding=proxy){
    const req={raw:{socket:{remoteAddress:peer}},headers:{origin,host,'sec-fetch-site':site,'sec-fetch-mode':mode,
      'x-forwarded-host':upstream,'x-forwarded-for':'127.0.0.1','x-forwarded-proto':'https'}};
    markVisitProxy(req,binding);
    return visitOrigin(req,origins);
  }
  for(const origin of origins){
    assert.equal(accept({origin,host:new URL(origin).host},null),true);
    assert.equal(accept({origin,host:new URL(origin).host}),true);
  }
  assert.equal(direct,undefined);
  for(const origin of sources){
    assert.equal(accept({origin}),true);
    assert.equal(accept({origin},null),false);
    assert.equal(accept({origin,host:origin===sources[0]?'two.test':'one.test'}),false);
  }
  for(const parameters of [{peer:'192.0.2.1'},{host:'other.test'},{host:'gateway.test'},{origin:'https://other.test'},
    {origin:'http://one.test'},{origin:'https://one.test:1234'},{origin:'null'},
    {mode:'cors'},{site:'same-site'},{site:'cross-site'},{mode:null},{site:null}])assert.equal(accept(parameters),false);
  for(const value of ['gateway','127.0.0.1:8080',upstream])assert.equal(upstreamHost(value),value);
  for(const value of ['', '*','x:0','x:65536','https://x','x/y','x,y','x..y',' a','user@host','a:1:2'])
    assert.throws(()=>upstreamHost(value),/Invalid/);
  for(const values of [undefined,[],[''],[third],[...sources,third],[sources[0],sources[0]],['https://outside.test'],
    ['https://one.test/'],[' https://one.test'],['http://one.test'],['https://*.test']])
    assert.throws(()=>visitProxy('127.0.0.1',upstream,values,origins),/trusted local proxy/);
  assert.throws(()=>visitProxy(false,upstream,sources,origins),/trusted local proxy/);
  assert.throws(()=>visitProxy('127.0.0.1',undefined,sources,origins),/trusted local proxy/);
});

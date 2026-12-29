import test from 'node:test';
import assert from 'node:assert/strict';
import {trackAssetExit} from '../../web/capture-chat.mjs';

function fixture(modern){
 const origin='https://example.test';
 const win=Object.assign(new EventTarget(),{location:{origin}});
 const dialog=Object.assign(new EventTarget(),{contains:a=>a.inside});
 if(modern){
  win.navigation=new EventTarget();
  win.NavigateEvent=class {get sourceElement(){return null;}};
 }
 const exit=trackAssetExit(dialog,win);
 function start(path,attrs={},props={}){
  const a=Object.assign(new URL(path,origin),{inside:true,hasAttribute:()=>false,closest:()=>a},attrs);
  const e=Object.assign(new Event(modern?'navigate':'click',{cancelable:true}),{button:0,sourceElement:a},props);
  dialog.closest=()=>a;
  (win.navigation||dialog).dispatchEvent(e);
  return e;
 }
 return {start,exit};
}

for(const modern of [true,false])test('only same-tab assistant asset and account exits collapse the destination '+(modern?'(navigation)':'(click)'),()=>{
 const {start,exit}=fixture(modern);
 for(const path of ['/workspace/example','/assets/example','/workspace/example?read=1','/login','/login?asset=example','/register','/recover']){
  start(path);assert.equal(exit(),true);assert.equal(exit(),false);
  start(path,{target:'_blank'});assert.equal(exit(),false);
  start(path,{hasAttribute:()=>true});assert.equal(exit(),false);
  start(path).preventDefault();assert.equal(exit(),false);
 }
 for(const path of ['/login-extra','https://other.test/login','/settings#assistant-settings','https://other.test/assets/example','/workspace']){
  start(path);assert.equal(exit(),false);
 }
 if(modern){
  start('/assets/example',{inside:false});assert.equal(exit(),false);
  const controller=new AbortController();
  start('/assets/example',{},{signal:controller.signal});controller.abort();assert.equal(exit(),false);
  start('/assets/example');start('/discover');assert.equal(exit(),false);
 }else{
  for(const props of [{button:1},{ctrlKey:true},{altKey:true},{shiftKey:true},{metaKey:true}]){
   start('/assets/example',{},props);assert.equal(exit(),false);
  }
 }
});

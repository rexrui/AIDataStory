import {visitScheduler} from './assets/visit-daily.js';
import {activate} from './assets/team-access.js';
import {indexMissing} from './assets/duplicates.js';
import { resolve } from 'node:path';
import { createApp } from './app.js';
import { openDb,businessAvailable } from './db.js';
import { configuredTos } from './assets/tos.js';
import {relationshipArk} from './knowledge/relationship-model.js';

const port=Number(process.env.PORT??60937);
if(!Number.isInteger(port)||port<1024||port>65535) throw new Error('Invalid PORT');
const url=new URL(process.env.APP_ORIGIN??`http://127.0.0.1:${port}`);
if(!['http:','https:'].includes(url.protocol) || url.username || url.password || url.pathname!=='/' || url.search || url.hash) throw new Error('APP_ORIGIN must be a site origin');
const local=['127.0.0.1','localhost'].includes(url.hostname);
const production=process.env.NODE_ENV==='production';
if((production || !local) && (!process.env.DATABASE_URL||url.protocol!=='https:')) throw new Error('Public or production use requires DATABASE_URL and HTTPS origin');
const additionalOrigins=(process.env.ADS_ADDITIONAL_ORIGINS??'').split(',').map(v=>v.trim()).filter(Boolean).map(v=>{
 const extra=new URL(v);
 if(extra.protocol!=='https:'||extra.origin!==v)throw new Error('ADS_ADDITIONAL_ORIGINS requires comma-separated canonical HTTPS origins without paths');
 return extra.origin;
});
const attachmentStorage=await configuredTos(process.env);
const db=await openDb({databaseUrl:process.env.DATABASE_URL,dataDir:local?resolve(process.env.ADS_DATA_DIR??'.data/identity'):undefined,migrate:!production});
try{await activate(db);}catch(error){await db.close();throw error;}
const app=createApp(db,{origin:url.origin,additionalOrigins,marketingDir:process.env.ADS_MARKETING_DIR,visitUpstreamHost:process.env.ADS_VISIT_UPSTREAM_HOST,
 visitProxyOrigins:process.env.ADS_VISIT_PROXY_ORIGINS?.split(','),trustProxy:process.env.ADS_TRUST_LOCAL_PROXY==='1'?'127.0.0.1':false,attachmentDir:local&&!production?resolve(process.env.ADS_ATTACHMENT_DIR??'.data/attachments'):undefined,attachmentStorage,officePreviewDir:process.env.ADS_PREVIEW_DIR,relationshipAI:relationshipArk(process.env)});
let closing=false,active:Promise<void>|undefined,timer:NodeJS.Timeout|undefined;
const visits=visitScheduler(db);
async function index(){
 if(await businessAvailable(db)&&!closing)await indexMissing(db);
}
async function stop(){
 if(closing)return;
 closing=true;
 clearInterval(timer);

 try{
  await Promise.allSettled([active,app.close(),visits.close()]).then(results=>{
   if(results[1].status==='rejected')throw Error('Shutdown failed');
  });
 }finally{await db.close();}
}
function signal(){void stop().catch(()=>{process.exitCode=1;});}
process.on('SIGINT',signal);
process.on('SIGTERM',signal);
try{
 visits.start();
 active=index();
 await active;
 active=undefined;
 if(!closing){
  await app.listen({host:'127.0.0.1',port});
  if(!closing){
   console.log(`AIDataStory: ${url.origin}`);
   timer=setInterval(()=>{
    if(closing||active)return;
    active=index().catch(()=>console.error('Duplicate index maintenance deferred.')).finally(()=>{active=undefined;});
   },30000);
   timer.unref();
  }
 }
}catch{
 process.stderr.write('AIDataStory could not start.\n');process.exitCode=1;
 await stop();
}

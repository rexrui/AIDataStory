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
const app=createApp(db,{origin:url.origin,additionalOrigins,marketingDir:process.env.ADS_MARKETING_DIR,trustProxy:process.env.ADS_TRUST_LOCAL_PROXY==='1'?'127.0.0.1':false,attachmentDir:local&&!production?resolve(process.env.ADS_ATTACHMENT_DIR??'.data/attachments'):undefined,attachmentStorage,officePreviewDir:process.env.ADS_PREVIEW_DIR,relationshipAI:relationshipArk(process.env)});
// Finish migration and bulk-import indexing independently of live saves.
if(await businessAvailable(db))await indexMissing(db);
let closing=false,indexing=false;
const interval=setInterval(async()=>{
 if(closing||indexing)return;
 indexing=true;
 try{if(await businessAvailable(db))await indexMissing(db);}catch{console.error('Duplicate index maintenance deferred.');}
 finally{indexing=false;}
},30000);
interval.unref();
async function close(){if(closing)return;closing=true;clearInterval(interval);try{await app.close();}finally{await db.close();}}
process.once('SIGINT',()=>void close());process.once('SIGTERM',()=>void close());
try { await app.listen({host:'127.0.0.1',port}); console.log(`AIDataStory: ${url.origin}`); }
catch { await close(); process.stderr.write('AIDataStory could not start.\n');process.exitCode=1; }

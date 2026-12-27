import {createHmac,randomBytes,randomUUID} from 'node:crypto';
import type {FastifyInstance,FastifyReply,FastifyRequest} from 'fastify';
import type {Db} from '../db.js';
import {identityStore,type Profile} from '../identity/store.js';
import {digest,equalHex} from '../identity/security.js';
import {assetStore} from './store.js';
import {checkSubmission} from './assist.js';
import {lockEvidence} from './duplicates.js';
import {similar} from './extract-match.js';
import type {Content,Form} from './model.js';
import {invalid,readSource,resolveLink,SourceError} from './source-reader.js';
import {reviewRelations} from './source-relations.js';
import {importView} from './source-import-view.js';

type Context=(req:FastifyRequest)=>Promise<{actor?:Profile;token:string;csrf:string}>;
type Identity={owner:string;token:string;machine:boolean};
type Previous={id:string;revision:string;content:Content;same:boolean};
type Candidate=Awaited<ReturnType<typeof readSource>>;
const secret=randomBytes(32);
const sign=(data:unknown)=>createHmac('sha256',secret).update(JSON.stringify(data)).digest('hex');
const conflict=():never=>{throw new SourceError(409,'预览已失效或内容有变化，请检查差异并重新预览。');};
const denied=():never=>{throw new SourceError(403,'登录或授权已失效，请重新验证。');};
const limit={bodyLimit:320*1024};
const machineBase='/api/v1/manage/source/';
export const sourcePaths=[machineBase+'preview',machineBase+'save'];

async function existing(db:Db,owner:string,{origin,version}:Candidate){
 return (await db.query<Previous>(`SELECT a.id,r.id revision,r.content,(d.content->>'version'=$3) AS same
  FROM document_drafts d JOIN assets a ON a.owner_id=d.owner_id AND a.id::text=d.content->>'asset'
  JOIN asset_revisions r ON r.asset_id=a.id AND r.id=a.working_revision_id
  WHERE d.owner_id=$1 AND d.kind='skill_source' AND d.base_version=-3 AND d.content->>'origin'=$2
   AND a.hidden_at IS NULL AND a.deleted_at IS NULL
  ORDER BY same DESC,d.seq DESC LIMIT 1`,[owner,origin,version])).rows[0];
}
const fields=({source,license,title,body,summary}:Content)=>({source,license,title,body,summary});

async function transfer(db:Db,auth:Identity,candidate:Candidate,proof?:string){
 const {owner,token,machine}=auth;
 const {mode,content,origin,version}=candidate;
 const validation=await checkSubmission(db,content,true);
 if(validation)invalid(validation);
 const binding=[owner,digest(token),machine,origin,version,mode,content];
 if(proof){
  const [expires,snapshot,signature]=proof.split('.');
  if(Number(expires)<=Date.now()||!equalHex(signature,sign([binding,expires,snapshot])))return conflict();
  await lockEvidence(db,[content]);
 }
 const previous=await existing(db,owner,candidate);
 if(proof&&previous?.same)return {asset_id:previous.id,reused:true,status:'existing'};
 const matches=(await similar(db,owner,content.title,content.body)).filter(m=>m.id!==previous?.id);
 // Bind the owner's exact working version and the visible comparison list.
 // A failed request can replay the same receipt without replacing any edits.
 const snapshot=sign([previous?.id,previous?.revision,matches]);
 if(!proof){
  const expires=String(Date.now()+5*60000);
  const review=[expires,snapshot,sign([binding,expires,snapshot])].join('.');
  const current=previous&&fields(previous.content);
  const next=fields(content);
  return {...next,mode,review,similar:matches,
   change:previous?.same?'existing':previous?'new_version':'new',
   changed:(Object.keys(next) as (keyof typeof next)[]).filter(key=>next[key]!==current?.[key]),
   ...(previous?{previous:{...current,asset_id:previous.id}}:{})};
 }
 if(!equalHex(proof.split('.')[1],snapshot))return conflict();
 // Plain text only. Pasted references are inert and cannot create graph edges.
 const id=await assetStore(db).create(owner,'skill',content,'draft',false,randomUUID(),[],true);
 // Never use the asset's own document key, which belongs to editor autosave.
 await db.query(`INSERT INTO document_drafts(owner_id,doc_id,kind,base_version,visibility,content)
  VALUES($1,$2,'skill_source',-3,'draft',$3::jsonb)`,[owner,randomUUID(),JSON.stringify({asset:id,origin,version})]);
 return {asset_id:id,reused:false,status:'draft'};
}

async function authorized(db:Db,auth:Identity){
 const {owner,token,machine}=auth;
 if(!machine)return (await identityStore(db).actor(token))?.id===owner;
 return !!(await db.query(`SELECT t.id FROM machine_tokens t JOIN users u ON u.id=t.user_id
  WHERE t.user_id=$1 AND t.token_hash=$2 AND t.manage_assets AND t.revoked_at IS NULL
  AND t.expires_at>clock_timestamp() AND u.disabled_at IS NULL FOR SHARE OF t,u`,[owner,digest(token)])).rows.length;
}
type Operation='preview'|'save'|'relations'|'confirm';
async function run(db:Db,auth:Identity,operation:Operation,input:Form){
 let candidate:Candidate|undefined,proof:string|undefined;
 if(operation==='preview'||operation==='save'){
  let source=input;
  if(operation==='save'){
   const {review,rights,confirm,...rest}=input;
   if(confirm!==true||rights!==true||typeof review!=='string'||!/^\d{13}\.[a-f0-9]{64}\.[a-f0-9]{64}$/.test(review))
    invalid('请预览当前内容，核实授权并明确确认。');
   proof=review;
   source=rest;
  }
  // Remote reads finish before entering the account change lock.
  candidate=await readSource(source,!auth.machine);
 }
 if(!db.serialized)throw new SourceError(503,'暂时无法核对账号，请稍后再试。');
 return db.serialized('identity:active-admins',async tx=>{
  if(!await authorized(tx,auth))return denied();
  if(candidate)return transfer(tx,auth,candidate,proof);
  return reviewRelations(tx,auth.owner,input,operation==='confirm');
 });
}

async function handle(req:FastifyRequest,reply:FastifyReply,work:()=>Promise<unknown>){
 try{
  if(Object.keys(req.query as Form).length)invalid();
  if(req.method==='POST'&&(req.headers['content-type']?.split(';')[0].trim().toLowerCase()!=='application/json'||
   !req.body||typeof req.body!=='object'||Array.isArray(req.body)))invalid();
  return await work();
 }catch(error){
  if(!(error instanceof SourceError))throw error;
  const code=error.status===403?'SCOPE_REQUIRED':error.status===404?'ASSET_NOT_FOUND':
   error.status===409?'CONFLICT':error.status===503?'SERVICE_UNAVAILABLE':'INVALID_ARGUMENT';
  return reply.code(error.status).send({error:{code,message:error.message},request_id:req.id});
 }
}

export function register(app:FastifyInstance,db:Db,context:Context){
 app.post('/workspace/import/resolve',limit,async(req,reply)=>handle(req,reply,async()=>{
  const {actor,csrf}=await context(req);
  const input=req.body as Form;
  if(!actor||typeof input.csrf!=='string'||!equalHex(input.csrf,csrf))return denied();
  return resolveLink(input.link);
 }));
 app.get('/workspace/import',async(req,reply)=>{
  if(!(req.query as Form).asset)return reply.redirect('/workspace?assistant=1');
  const {actor,csrf}=await context(req);
  if(!actor)return reply.redirect('/login');
  const {rows}=await db.query<{id:string;title:string}>(`SELECT a.id,r.content->>'title' title
   FROM assets a JOIN asset_revisions r ON r.asset_id=a.id AND r.id=a.working_revision_id
   WHERE a.owner_id=$1 AND a.hidden_at IS NULL AND a.deleted_at IS NULL ORDER BY a.updated_at DESC,a.id LIMIT 50`,[actor.id]);
  return reply.header('Cache-Control','private, no-store').type('text/html; charset=utf-8').send(importView(actor,csrf,rows));
 });
 for(const op of ['preview','save','relations','confirm'] as const){
  app.post('/workspace/import/'+op,limit,async(req,reply)=>handle(req,reply,async()=>{
   const {actor,token,csrf}=await context(req);
   const {csrf:submitted,...input}=req.body as Form;
   if(!actor||typeof submitted!=='string'||!equalHex(submitted,csrf))return denied();
   return run(db,{owner:actor.id,token,machine:false},op,input);
  }));
 }
}

type Authorize=(req:FastifyRequest,reply:FastifyReply)=>Promise<{user_id:string}|undefined|null>;
export function registerSourceMachine(app:FastifyInstance,db:Db,authorize:Authorize){
 for(const op of ['preview','save','relations'] as const){
  const relations=op==='relations';
  app.route({method:relations?'GET':'POST',url:relations?'/api/v1/manage/assets/:id/relations':machineBase+op,...limit,
   handler:async(req,reply)=>{
    const auth=await authorize(req,reply);
    if(!auth)return;
    const token=req.headers.authorization!.slice('Bearer '.length);
    const input=relations?{asset:(req.params as Form).id}:req.body as Form;
    return handle(req,reply,()=>run(db,{owner:auth.user_id,token,machine:true},op,input));
   }});
 }
}

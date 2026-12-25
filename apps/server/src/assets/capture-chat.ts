import {randomUUID} from 'node:crypto';
import type {FastifyInstance,FastifyRequest} from 'fastify';
import type {Db} from '../db.js';
import type {Profile} from '../identity/store.js';
import {equalHex} from '../identity/security.js';
import {uuid,type AssetType} from './model.js';

type Card={type:AssetType;version:number;fields:Record<string,string>;changed:string[]};
type Turn={text:string;reply:string;base:number;parent:number;card?:Card;at:string};
type Chat={id:string;seq:string;turns:Turn[]};
export type ChatContext={current?:Card;history:{text:string;reply:string}[]};
type Suggest=(actor:string,text:string,context:ChatContext)=>Promise<{
 status?:number;reply?:string;type?:AssetType;suggestions?:Record<string,string>
}>;

// Private work-in-progress documents, separate from new (0) and existing (>0) asset drafts.
const scope="owner_id=$1 AND kind='capture_chat' AND base_version=-1";
export async function readChat(db:Db,owner:string,id:string){
 if(!uuid.test(id))return;
 return (await db.query<Chat>(`SELECT doc_id AS id,seq::text,content->'turns' AS turns
   FROM document_drafts WHERE ${scope} AND doc_id=$2`,[owner,id])).rows[0];
}
export function chatCard(chat:Chat|undefined,version:number){
 return chat?.turns.find(t=>t.card?.version===version)?.card;
}

async function writeTurn(db:Db,owner:string,chat:Chat,turn:Turn){
 const turns=[...chat.turns,turn];
 const content=JSON.stringify({title:turns[0].text.replace(/\s+/g,' ').slice(0,80),turns});
 if(Buffer.byteLength(content)>2*1024*1024)return {status:413};
 const save=async(conn:Db)=>{
   if(chat.seq==='0'){
     await conn.query('SELECT id FROM users WHERE id=$1 FOR UPDATE',[owner]);
     const count=await conn.query<{n:number}>(`SELECT count(*)::int AS n FROM document_drafts WHERE ${scope}`,[owner]);
     if(count.rows[0].n>=100)return {status:422};
   }
   const params=[owner,chat.id,content];
   const result=await conn.query<{seq:string}>(chat.seq==='0'
    ? `INSERT INTO document_drafts(owner_id,doc_id,base_version,kind,content,visibility)
       VALUES($1,$2,-1,'capture_chat',$3,'private') ON CONFLICT DO NOTHING RETURNING seq::text`
    : `UPDATE document_drafts SET seq=DEFAULT,content=$3,updated_at=now()
       WHERE ${scope} AND doc_id=$2 AND seq=$4 RETURNING seq::text`,
    chat.seq==='0'?params:[...params,chat.seq]);
   if(!result.rows[0])return {status:409};
   return {id:chat.id,seq:result.rows[0].seq,turns};
 };
 return db.serialized?db.serialized('capture:'+owner,save):save(db);
}

export function captureChat(app:FastifyInstance,db:Db,ctx:(r:FastifyRequest)=>Promise<{actor?:Profile|null,csrf:string}>,suggest:Suggest){
 const root='/workspace/chats';
 app.get(root,async(r,p)=>{
   const {actor}=await ctx(r);
   if(!actor)return p.code(403).send();
   return (await db.query(`SELECT doc_id AS id,seq::text,content->>'title' AS title,updated_at AS updated
     FROM document_drafts WHERE ${scope} ORDER BY updated_at DESC LIMIT 100`,[actor.id])).rows;
 });
 app.get(root+'/:id',async(r,p)=>{
   const {actor}=await ctx(r);
   if(!actor)return p.code(403).send();
   return await readChat(db,actor.id,(r.params as {id:string}).id)??p.code(404).send();
 });
 const inFlight=new Set<string>();
 for(const op of ['turn','delete'])app.post(root+'/'+op,{bodyLimit:24576},async(r,p)=>{
   const {actor,csrf}=await ctx(r),b=r.body as Record<string,unknown>;
   if(!actor||typeof b?.csrf!=='string'||!equalHex(b.csrf,csrf))return p.code(403).send();
   const fresh=b.id===undefined&&op==='turn';
   const chat:Chat|undefined=fresh?{id:randomUUID(),seq:'0',turns:[]}
    :typeof b.id==='string'?await readChat(db,actor.id,b.id):undefined;
   if(!chat)return p.code(404).send();
   if(!fresh&&b.seq!==chat.seq)return p.code(409).send();
   if(op==='delete'){
     const removed=await db.query(`DELETE FROM document_drafts WHERE ${scope} AND doc_id=$2 AND seq=$3 RETURNING doc_id`,[actor.id,chat.id,chat.seq]);
     return removed.rows.length?{ok:true}:p.code(409).send();
   }
   if(typeof b.text!=='string'||!b.text.trim()||b.text.length>4000)return p.code(400).send();
   if(chat.turns.length>=100)return p.code(413).send();
   const latest=chat.turns.findLast(t=>t.card)?.card;
   const index=chat.turns.findIndex(t=>t.card&&t.card.version===b.base);
   if(b.base!==undefined&&index<0)return p.code(400).send();
   const last=chat.turns.at(-1);
   const current=index>=0?chat.turns[index].card:last?.card??chatCard(chat,last?.base??0);
   // Only follow the chosen branch. Never feed later revisions into an older card.
   const history:ChatContext['history']=[];
   const parent=index>=0?index:chat.turns.length-1;
   let i=parent;
   while(i>=0&&history.length<6){
     const t=chat.turns[i];
     history.unshift({text:t.text,reply:t.reply});
     i=t.parent;
   }
   const lock=actor.id+':'+(fresh?'new':chat.id);
   if(inFlight.has(lock))return p.code(409).send();
   inFlight.add(lock);
   try{
     const result=await suggest(actor.id,b.text,{current,history});
     if(result.status)return p.code(result.status).send();
     const turn:Turn={text:b.text,reply:result.reply||'已整理为资产卡片。',at:new Date().toISOString(),parent,base:current?.version??0};
     if(result.type&&result.suggestions){
       const prior=current?.fields??{};
       const fields=result.suggestions;
       const changed=Object.keys({...prior,...fields}).filter(k=>fields[k]!==prior[k]);
       turn.card={type:result.type,version:(latest?.version??0)+1,fields,changed};
     }
     const saved=await writeTurn(db,actor.id,chat,turn);
     if(saved.status)return p.code(saved.status).send();
     return saved;
   }finally{inFlight.delete(lock);}
 });
}

import type {FastifyInstance,FastifyRequest} from 'fastify';
import type {Db} from '../db.js';
import type {Profile} from '../identity/store.js';

export function register(app:FastifyInstance,_db:Db,context:(req:FastifyRequest)=>Promise<{actor?:Profile;csrf:string;token:string}>){
 app.get('/community',async(req,reply)=>{
  if(!(await context(req)).actor)return reply.redirect('/login');
  const {saved='favorite'}=req.query as {saved?:unknown};
  if(saved!=='favorite'&&saved!=='star')return reply.code(400).send();
  return reply.redirect('/discover?view=list&saved='+saved);
 });
}

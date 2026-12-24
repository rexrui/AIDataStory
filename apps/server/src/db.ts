import { readFile } from 'node:fs/promises';
import pg from 'pg';

export interface Db {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<{ rows: T[] }>;
  serialized?<T>(key:string,work:(db:Db)=>Promise<T>):Promise<T>;
  close(): Promise<void>;
}

export async function openDb({databaseUrl, dataDir, migrate=true}: {databaseUrl?: string; dataDir?: string;migrate?:boolean}): Promise<Db> {
  if (!databaseUrl && !dataDir) throw new Error('Configure DATABASE_URL or an explicit local development data directory.');
  const migrations = await Promise.all(['001-identity.sql','002-assets.sql','003-discovery.sql','004-community.sql','005-machine.sql','006-account-safety.sql','007-editor-tags.sql','008-documents.sql','010-asset-knowledge.sql','011-relationship-ai.sql','012-cli.sql','013-duplicates.sql','014-user-code.sql'].map(file=>readFile(new URL('../migrations/'+file,import.meta.url),'utf8')));
  if (databaseUrl) {
    const pool = new pg.Pool({connectionString:databaseUrl, max:5, connectionTimeoutMillis:3000, statement_timeout:5000});
    pool.on('error', () => process.stderr.write('Idle PostgreSQL connection failed.\n'));
    try { if(migrate) { for(const sql of migrations) await pool.query(sql); } else await pool.query('SELECT users.user_code,users.disabled_at,assets.published_topic_id,machine_tokens.manage_assets,machine_tokens.can_publish,machine_tokens.can_withdraw,machine_tokens.can_delete FROM users,assets,topics,follows,machine_tokens,account_recovery,document_drafts,document_uploads,asset_documents,asset_links,knowledge_files,relationship_settings,relationship_previews,relationship_jobs,relationship_suggestions,duplicate_index,duplicate_decisions LIMIT 0'); } catch (error) { await pool.end(); throw error; }
    return {query:async <T>(query:string,params:unknown[] = []) => ({rows:(await pool.query(query,params)).rows as T[]}), close:()=>pool.end(),
      async serialized(key,work){
        const client=await pool.connect();
        try{
          await client.query('BEGIN');
          await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[key]);
          const result=await work({query:async<T>(sql:string,args:unknown[]=[])=>({rows:(await client.query(sql,args)).rows as T[]}),close:async()=>{}});
          await client.query('COMMIT');
          return result;
        }catch(err){await client.query('ROLLBACK');throw err;}
        finally{client.release();}
      }};
  }
  const {PGlite} = await import('@electric-sql/pglite');
  const engine = new PGlite(dataDir!);
  try { for(const sql of migrations) await engine.exec(sql); } catch (error) { await engine.close(); throw error; }
  return {query:<T>(query:string,params:unknown[] = []) => engine.query<T>(query,params), close:()=>engine.close(),
    serialized:(_key,work)=>engine.transaction(tx=>work({query:<T>(sql:string,args:unknown[]=[])=>tx.query<T>(sql,args),close:async()=>{}}))};
}

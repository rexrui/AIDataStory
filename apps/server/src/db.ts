import { readFile } from 'node:fs/promises';
import pg from 'pg';
import { verifyTagSchema, formatTagHealth, type TagHealth } from './tags/health.js';

export interface Db {
  connectPg?():Promise<pg.PoolClient>;
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<{ rows: T[] }>;
  serialized?<T>(key:string,work:(db:Db)=>Promise<T>):Promise<T>;
  close(): Promise<void>;
}

// 009-knowledge.sql is the retired pre-asset knowledge tree and stays intentionally
// unregistered; never auto-scan the migrations directory (IB-02 / QA05 audit Q1).
export const migrationFiles=['001-identity.sql','002-assets.sql','003-discovery.sql','004-community.sql','005-machine.sql','006-account-safety.sql','007-editor-tags.sql','008-documents.sql','010-asset-knowledge.sql','011-relationship-ai.sql','012-cli.sql','013-duplicates.sql','014-user-code.sql','015-owner-tags.sql','016-platform-tags.sql','017-assistant.sql','018-assistant-search.sql','019-usage.sql','020-asset-stars.sql','021-user-admin.sql','022-ads-ext-team-events.sql','023-ads-ext-visit-events.sql','024-ads-ext-visit-daily.sql','025-sociosync.sql','026-sociosync-import.sql'] as const;
// The 8d32168 baseline already applied 001-008 and 010-014 (idempotent replay on
// every old boot). When that full baseline is detected we stamp these as applied
// once instead of replaying them — in particular 007's global backfill/trigger.
const baselineFiles=migrationFiles.slice(0,13);
const ledgerTable='ads_schema_migrations';
const migrationLockKey='ads_schema_migrations';

// Read-only probe proving the complete 8d32168 baseline schema is present.
const baselineProbe=`SELECT editor_tags.active,users.user_code,users.disabled_at,assets.published_topic_id,machine_tokens.manage_assets,machine_tokens.can_publish,machine_tokens.can_withdraw,machine_tokens.can_delete FROM editor_tags,users,assets,topics,follows,machine_tokens,account_recovery,document_drafts,document_uploads,asset_documents,asset_links,knowledge_files,relationship_settings,relationship_previews,relationship_jobs,relationship_suggestions,duplicate_index,duplicate_decisions LIMIT 0`;

async function assertReady(db:Db,restricted=false):Promise<TagHealth>{
  await db.query('SELECT asset_id,user_id,viewed_at,downloaded_at,reused_at,rating,version FROM asset_usage LIMIT 0');
  await db.query('SELECT id,actor_id,target_id,action,reason,created_at FROM user_admin_events LIMIT 0');
  await db.query('SELECT user_id,event_id,disabled_at FROM user_admin_suspensions LIMIT 0');
  await db.query('SELECT id,seq,kind,actor_id,team_id,member_id,asset_id,revision_id,membership_id,team_name,created_at FROM ads_ext_team_events LIMIT 0');
  const events=await db.query<{ok:boolean}>(`SELECT has_table_privilege(current_user,'ads_ext_team_events','INSERT')
    AND EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='ads_ext_team_events'::regclass AND contype='p'
      AND pg_get_constraintdef(oid)='PRIMARY KEY (id)') AS ok`);
  if(!events.rows[0]?.ok)throw Error('Team ledger or permissions incomplete; refusing to start.');
  // The bridge only validates the append-only visit ledger. It never collects visits.
  const visits=await db.query<{ok:boolean}>(`SELECT
    has_table_privilege(current_user,'ads_ext_visit_events','SELECT') AND
    has_table_privilege(current_user,'ads_ext_visit_events','INSERT') AND
    (SELECT count(*)=5 FROM pg_attribute WHERE attrelid='ads_ext_visit_events'::regclass AND NOT attisdropped AND
      ((attname='id' AND atttypid='uuid'::regtype) OR
       (attname IN ('kind','subject','page') AND atttypid='text'::regtype) OR
       (attname='created_at' AND atttypid='timestamptz'::regtype))) AND
    EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='ads_ext_visit_events'::regclass AND contype='p'
      AND pg_get_constraintdef(oid)='PRIMARY KEY (id)') AND
    (SELECT count(DISTINCT split_part(pg_get_indexdef(indexrelid),' USING ',2))=3 FROM pg_index
      WHERE indrelid='ads_ext_visit_events'::regclass AND indisvalid AND indisready AND indpred IS NULL AND
      split_part(pg_get_indexdef(indexrelid),' USING ',2) IN
       ('btree (created_at)','btree (kind, subject, created_at)','btree (page, created_at)')) AS ok`);
  if(!visits.rows[0]?.ok)throw Error('Visit ledger or permissions incomplete; refusing to start.');
  // Append-only daily totals. No free-form strings or identity columns.
  const daily=await db.query<{ok:boolean}>(`SELECT
    has_table_privilege(current_user,'ads_ext_visit_daily','SELECT') AND
    has_table_privilege(current_user,'ads_ext_visit_daily','INSERT') AND
    (SELECT array_agg(attname::text || ':' || atttypid::regtype::text ORDER BY attnum)
       FROM pg_attribute WHERE attrelid='ads_ext_visit_daily'::regclass AND attnum>0 AND NOT attisdropped)
       = ARRAY['id:uuid','visit_day:date','scope:integer','guests:integer','users:integer','views:integer','partial:boolean'] AND
    EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='ads_ext_visit_daily'::regclass AND contype='p'
      AND pg_get_constraintdef(oid)='PRIMARY KEY (id)') AND
    EXISTS (SELECT 1 FROM pg_index WHERE indrelid='ads_ext_visit_daily'::regclass
      AND indisvalid AND indisready AND indpred IS NULL AND
      split_part(pg_get_indexdef(indexrelid),' USING ',2)='btree (visit_day, scope)') AS ok`);
  if(!daily.rows[0]?.ok)throw Error('Daily visit ledger or permissions incomplete; refusing to start.');
  const admin=await db.query<{ok:boolean}>(`SELECT
    NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid='user_admin_events'::regclass AND attnum>0 AND NOT attisdropped AND attname IN ('previous_role','resulting_role')) AND
    has_column_privilege(current_user,'users','disabled_at','UPDATE') AND
    has_table_privilege(current_user,'sessions','DELETE') AND
    has_column_privilege(current_user,'machine_tokens','revoked_at','UPDATE') AND
    has_table_privilege(current_user,'user_admin_events','INSERT') AND
    has_table_privilege(current_user,'user_admin_suspensions','INSERT') AND
    has_table_privilege(current_user,'user_admin_suspensions','DELETE') AND
    EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='user_admin_suspensions'::regclass AND contype='u'
      AND pg_get_constraintdef(oid)='UNIQUE (event_id)') AND
    (SELECT count(*)=4 FROM pg_constraint WHERE contype='f' AND convalidated AND (
      (conrelid='user_admin_events'::regclass AND confrelid='users'::regclass
        AND pg_get_constraintdef(oid) IN ('FOREIGN KEY (actor_id) REFERENCES users(id)','FOREIGN KEY (target_id) REFERENCES users(id)'))
      OR (conrelid='user_admin_suspensions'::regclass AND pg_get_constraintdef(oid) IN
        ('FOREIGN KEY (user_id) REFERENCES users(id)','FOREIGN KEY (event_id) REFERENCES user_admin_events(id)')))) AND
    EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='user_admin_events'::regclass AND contype='p'
      AND pg_get_constraintdef(oid)='PRIMARY KEY (id)') AND
    EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='user_admin_suspensions'::regclass AND contype='p'
      AND pg_get_constraintdef(oid)='PRIMARY KEY (user_id)') AS ok`);
  if(!admin.rows[0]?.ok)throw new Error('User administration schema or permissions incomplete; refusing to start.');
  const usage=await db.query<{ok:boolean}>(`SELECT
    has_table_privilege(current_user,'asset_usage','INSERT') AND
    has_table_privilege(current_user,'asset_usage','UPDATE') AND
    EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='asset_usage'::regclass AND contype='p'
      AND pg_get_constraintdef(oid)='PRIMARY KEY (asset_id, user_id)') AS ok`);
  if(!usage.rows[0]?.ok)throw new Error('Usage schema or permissions incomplete; refusing to start.');
  await db.query('SELECT asset_id,user_id,created_at FROM asset_stars LIMIT 0');
  const stars=await db.query<{ok:boolean}>(`SELECT
    has_table_privilege(current_user,'asset_stars','INSERT') AND
    has_table_privilege(current_user,'asset_stars','DELETE') AND
    EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='asset_stars'::regclass AND contype='p'
      AND pg_get_constraintdef(oid)='PRIMARY KEY (asset_id, user_id)') AS ok`);
  if(!stars.rows[0]?.ok)throw new Error('Star schema or permissions incomplete; refusing to start.');
  await db.query('SELECT owner_id,op,request_id,chat_id,digest,result,expires_at FROM assistant_requests LIMIT 0');
  const {rows}=await db.query<{ok:boolean}>(`SELECT
    has_table_privilege(current_user,'assistant_requests','INSERT') AND
    has_table_privilege(current_user,'assistant_requests','UPDATE') AND
    has_table_privilege(current_user,'assistant_requests','DELETE') AND
    EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='assistant_requests'::regclass
      AND contype='p' AND pg_get_constraintdef(oid)='PRIMARY KEY (owner_id, op, request_id)') AS ok`);
  if(!rows[0]?.ok)throw new Error('Assistant receipt schema or permissions incomplete; refusing to start.');
  const pending=await db.query<{ok:boolean}>(`SELECT
    has_table_privilege(current_user,'duplicate_pending','SELECT') AND
    has_table_privilege(current_user,'duplicate_pending','INSERT') AND
    has_table_privilege(current_user,'duplicate_pending','UPDATE') AND
    has_table_privilege(current_user,'duplicate_pending','DELETE') AND
    has_function_privilege(current_user,'ads_title_pairs(text)','EXECUTE') AND
    EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid='asset_revisions'::regclass
      AND tgtype=5 AND NOT tgisinternal AND tgqual IS NULL AND tgname='ads_pending_insert' AND tgenabled IN ('O','A') AND tgfoid='ads_pending_revision()'::regprocedure) AND
    EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='duplicate_pending'::regclass AND contype='p'
      AND pg_get_constraintdef(oid)='PRIMARY KEY (revision)') AND
    EXISTS (SELECT 1 FROM pg_index WHERE indexrelid='assistant_title_pairs'::regclass
      AND indrelid='asset_revisions'::regclass AND indisvalid AND indisready AND indpred IS NULL
      AND pg_get_indexdef(indexrelid) LIKE '% USING gin (ads_title_pairs((content ->> ''title''::text)))%') AS ok`);
  if(!pending.rows[0]?.ok)throw new Error('Assistant search schema or permissions incomplete; refusing to start.');
  await db.query('SELECT c.state,h.command,i.file,g.scope,m.frozen_wechat FROM sociosync.current_items c,sociosync.history h,sociosync.images i,sociosync.grants g,sociosync.imports m LIMIT 0');
  const grants=await db.query<{ok:boolean}>(`SELECT bool_and(has_table_privilege(current_user,relation,'INSERT')) AS ok
    FROM (VALUES ('sociosync.history'),('sociosync.images'),('sociosync.grants'),('sociosync.imports')) AS tables(relation)`);
  if(!grants.rows[0]?.ok)throw Error('SocioSync storage permissions incomplete; refusing to start.');
  if(restricted)await verifySocioSyncRole(db);
  const health=await verifyTagSchema(db);
  if(!health.ok){
    process.stderr.write(formatTagHealth(health)+'\n');
    throw new Error('Tag schema self-check failed; refusing to start. Apply migrations 015 through 026 and reconcile bindings.');
  }
  return health;
}

export async function verifySocioSyncRole(db:Db){
    const access=await db.query<{ok:boolean}>(`SELECT
      has_schema_privilege(current_user,'sociosync','USAGE')
      AND NOT has_schema_privilege(current_user,'sociosync','CREATE')
      AND NOT EXISTS (SELECT FROM pg_namespace n WHERE n.nspname='sociosync' AND
        (pg_has_role(current_user,n.nspowner,'MEMBER') OR EXISTS (SELECT FROM aclexplode(coalesce(n.nspacl,acldefault('n',n.nspowner))) a WHERE a.grantee=0)))
      AND NOT EXISTS (SELECT FROM pg_class c JOIN pg_namespace n ON c.relnamespace=n.oid
        WHERE n.nspname='sociosync' AND c.relkind IN ('r','v') AND (
          pg_has_role(current_user,c.relowner,'MEMBER') OR
          has_table_privilege(current_user,c.oid,'UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') OR
          (c.relkind='v' AND has_table_privilege(current_user,c.oid,'INSERT')) OR
          EXISTS (SELECT FROM aclexplode(coalesce(c.relacl,acldefault('r',c.relowner))) a WHERE a.grantee=0)))
      AS ok`);
    if(!access.rows[0]?.ok)throw Error('SocioSync requires a separate least-privileged runtime role.');
}

async function ensureLedger(db:Db){
  await db.query(`CREATE TABLE IF NOT EXISTS ${ledgerTable}(filename text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`);
}
async function appliedSet(db:Db):Promise<Set<string>>{
  const rows=(await db.query<{filename:string}>(`SELECT filename FROM ${ledgerTable} ORDER BY filename`)).rows;
  if(rows.some((row,i)=>row.filename!==migrationFiles[i]))throw new Error('Unknown migration or ledger gap. Reconcile the schema before startup.');
  return new Set(rows.map(r=>r.filename));
}
async function stampBaseline(db:Db){
  for(const file of baselineFiles){
    await db.query(`INSERT INTO ${ledgerTable}(filename) VALUES($1) ON CONFLICT(filename) DO NOTHING`,[file]);
  }
}

export async function openDb({databaseUrl, dataDir, migrate=true}: {databaseUrl?: string; dataDir?: string;migrate?:boolean}): Promise<Db> {
  if (!databaseUrl && !dataDir) throw new Error('Configure DATABASE_URL or an explicit local development data directory.');
  const migrations = await Promise.all(migrationFiles.map(file=>readFile(new URL('../migrations/'+file,import.meta.url),'utf8')));
  const sqlFor=Object.fromEntries(migrationFiles.map((file,i)=>[file,migrations[i]])) as Record<string,string>;
  if (databaseUrl) {
    const pool = new pg.Pool({connectionString:databaseUrl, max:5, connectionTimeoutMillis:3000, statement_timeout:5000});
    pool.on('error', () => process.stderr.write('Idle PostgreSQL connection failed.\n'));
    try {
      if(migrate){
        // Migrations run on one lock-held client without the 5s request statement timeout.
        const client=await pool.connect();
        let locked=false;
        try{
          // Session-local on this dedicated client only; reset before returning it to the pool.
          await client.query('SET statement_timeout=0');
          await client.query('SELECT pg_advisory_lock(hashtextextended($1,0))',[migrationLockKey]);
          locked=true;
          const exec:Db['query']=async<T>(sql:string,params:unknown[]=[]) => ({rows:(await client.query(sql,params)).rows as T[]});
          await ensureLedger({query:exec} as Db);
          const applied=await appliedSet({query:exec} as Db);
          if(applied.size===0){
            let baseline=false;
            try{ await client.query(baselineProbe); baseline=true; }catch{ baseline=false; }
            // Full 8d32168/production baseline: one-time explicit stamp, no 007 replay.
            if(baseline)await stampBaseline({query:exec} as Db);
          }
          const done=await appliedSet({query:exec} as Db);
          for(const file of migrationFiles){
            if(done.has(file))continue;
            await client.query(sqlFor[file]);
            await client.query(`INSERT INTO ${ledgerTable}(filename) VALUES($1) ON CONFLICT(filename) DO NOTHING`,[file]);
          }
        } finally {
          if(locked)await client.query('SELECT pg_advisory_unlock(hashtextextended($1,0))',[migrationLockKey]).catch(()=>{});
          await client.query('RESET statement_timeout').catch(()=>{});
          client.release();
        }
      } else {
        // Skip-migrate path is strictly read-only: probe the baseline and verify the tag schema.
        await pool.query(baselineProbe);
      }
      const db:Db={connectPg:()=>pool.connect(),query:async <T>(query:string,params:unknown[] = []) => ({rows:(await pool.query(query,params)).rows as T[]}), close:()=>pool.end(),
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
      await assertReady(db,!migrate);
      return db;
    } catch(error) {
      await pool.end().catch(()=>{});
      throw error;
    }
  }
  const {PGlite} = await import('@electric-sql/pglite');
  const engine = new PGlite(dataDir!);
  try {
    const pdb:Db={query:<T>(query:string,params:unknown[]=[])=>engine.query<T>(query,params),close:async()=>{}};
    if(migrate){
      await ensureLedger(pdb);
      const applied=await appliedSet(pdb);
      if(applied.size===0){
        let baseline=false;
        try{ await engine.query(baselineProbe); baseline=true; }catch{ baseline=false; }
        if(baseline)await stampBaseline(pdb);
      }
      const done=await appliedSet(pdb);
      for(const file of migrationFiles){
        if(done.has(file))continue;
        await engine.exec(sqlFor[file]);
        await engine.query(`INSERT INTO ${ledgerTable}(filename) VALUES($1) ON CONFLICT(filename) DO NOTHING`,[file]);
      }
    }
    const db:Db={query:<T>(query:string,params:unknown[] = []) => engine.query<T>(query,params), close:()=>engine.close(),
      serialized:(_key,work)=>engine.transaction(tx=>work({query:<T>(sql:string,args:unknown[]=[])=>tx.query<T>(sql,args),close:async()=>{}}))};
    await assertReady(db);
    return db;
  } catch (error) { await engine.close(); throw error; }
}

export async function businessAvailable(db:Db){
 try{return (await db.query("SELECT 1 FROM ads_ext_team_events WHERE kind='activation' AND seq>0 LIMIT 1")).rows.length===1;}
 catch{return false;}
}

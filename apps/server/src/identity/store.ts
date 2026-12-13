import { randomUUID } from 'node:crypto';
import type { Db } from '../db.js';
import { digest, randomToken, sessionAge } from './security.js';

export type Profile={id:string;role:'member'|'admin';nickname:string;bio:string;interests:string[]};
export const topics = [['knowledge','知识管理'],['content','内容创作'],['marketing','智能营销'],['finance','智能财务'],['office','办公效率']] as const;
const expiry = () => new Date(Date.now()+sessionAge*1000).toISOString();

export function identityStore(db:Db) {
  return {
    async register(email:string,nickname:string,hash:string) {
      const id=randomUUID(), token=randomToken();
      const result=await db.query(`WITH account AS (
        INSERT INTO users(id,email,nickname,password_hash) VALUES ($1,$2,$3,$4)
        ON CONFLICT(email) DO NOTHING RETURNING id
      ) INSERT INTO sessions(user_id,token_hash,expires_at)
        SELECT id,$5,$6::timestamptz FROM account RETURNING user_id`,[id,email,nickname,hash,digest(token),expiry()]);
      return result.rows.length ? token : null;
    },
    async credential(email:string) {
      return (await db.query<{id:string;password_hash:string}>('SELECT id,password_hash FROM users WHERE email=$1 AND disabled_at IS NULL',[email])).rows[0];
    },
    async issue(id:string, previous:string) {
      const token=randomToken();
      await db.query(`WITH revoked AS (DELETE FROM sessions WHERE token_hash=$4 AND user_id=$1)
        INSERT INTO sessions(user_id,token_hash,expires_at) VALUES($1,$2,$3::timestamptz)`,[id,digest(token),expiry(),digest(previous)]);
      return token;
    },
    async actor(token:string) {
      if (!token) return undefined;
      return (await db.query<Profile>(`SELECT u.id,u.role,u.nickname,u.bio,u.interests FROM sessions s
        JOIN users u ON s.user_id=u.id WHERE s.token_hash=$1 AND s.expires_at>now() AND u.disabled_at IS NULL`,[digest(token)])).rows[0];
    },
    async save(id:string,nickname:string,bio:string,interests:string[]) {
      await db.query('UPDATE users SET nickname=$2,bio=$3,interests=$4::text[] WHERE id=$1',[id,nickname,bio,interests]);
    },
    async revoke(token:string) { if(token) await db.query('DELETE FROM sessions WHERE token_hash=$1',[digest(token)]); },
    async cleanup() { await db.query('DELETE FROM sessions WHERE expires_at<=now()'); },
  };
}

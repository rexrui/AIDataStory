import { uuid } from './model.js';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import {
  check,
  connections,
  enabled,
  lease,
  mainPool,
  ownerWriteLease,
  root,
  schema,
} from './direct-core.js';
import { clearStage } from './direct-files.js';
import { storage, ownedKey, verified, type Item } from './direct-objects.js';
import { chunk } from './sandbox-storage.js';

export async function reconcile(
  collect = false,
  db?: import('../db.js').Db,
  direct?: import('./direct-objects.js').OpenStore,
) {
  check(enabled());
  const owner = process.env.ICE_DIRECT_OWNER_ID;
  check(owner === undefined || uuid.test(owner), 'SCOPE_REQUIRED', 403);
  const pool = connections(true, db);
  try {
    return await pool.run(async (c) => {
      const summary = { checked: 0, expired: 0, removed: 0, damaged: 0, unknown: 0, failed: 0 };
      const known = new Set<string>();
      const apps = await c.query(
        `SELECT DISTINCT a.* FROM direct_apps a JOIN direct_revisions r USING(asset_id) WHERE r.spec->'manifest' ? 'files'
 ${mainPool() ? 'AND EXISTS (SELECT FROM direct_grants g WHERE g.owner_id=a.owner_id AND NOT g.revoked AND g.files)' : ''}
 AND ($1::uuid IS NULL OR (a.owner_id=$1 AND EXISTS (
   SELECT FROM assets t WHERE t.id=a.asset_id AND t.owner_id=$1)))`,
        [owner ?? null],
      );
      for (const app of apps.rows) {
        const s = schema(app.asset_id),
          openStore = await storage(process.env, direct);
        if (collect && !app.revoked && !app.stopped) {
          await lease(c, app.backup_until, s, true);
          summary.expired +=
            (
              await c.query(
                `UPDATE ${s}.files f SET state='deleted',expires_at=now()+interval '7 days'
 WHERE ($1::uuid IS NULL OR f.actor=$1) AND state IN ('uploading','prepared','pending') AND expires_at<=now()
 AND NOT EXISTS(SELECT FROM ${s}.refs x WHERE (x.preview,x.actor,x.file_id)=(f.preview,f.actor,f.id))`,
                [owner ?? null],
              )
            ).rowCount ?? 0;
        }
        const rows = await c.query(
          `SELECT f.*,expires_at<=now() AND coalesce(protected_until<=now(),true) AND NOT EXISTS
 (SELECT FROM ${s}.refs x WHERE (x.preview,x.actor,x.file_id)=(f.preview,f.actor,f.id)) AS eligible FROM ${s}.files f WHERE ($1::uuid IS NULL OR f.actor=$1) FOR UPDATE`,
          [owner ?? null],
        );
        for (const row of rows.rows) {
          const scope = {
            owner: mainPool() ? app.owner_id : undefined,
            asset: app.asset_id,
            preview: row.preview,
            actor: row.actor,
            id: row.id,
          };
          const store = openStore(scope);
          for (const item of row.objects as Item[]) {
            ownedKey(scope, item);
            check(!known.has(item.key), 'OBJECT_DAMAGED');
            known.add(item.key);
          }
          if (collect && row.state === 'deleted' && row.eligible && !app.revoked && !app.stopped) {
            ownerWriteLease(c);
            try {
              for (const i of row.objects) {
                ownerWriteLease(c);
                await store.remove(i);
              }
              await clearStage(row.id);
              await c.query(`DELETE FROM ${s}.files WHERE preview=$1 AND actor=$2 AND id=$3`, [
                row.preview,
                row.actor,
                row.id,
              ]);
              summary.removed++;
            } catch {
              summary.failed++;
            }
          } else if (['pending', 'active'].includes(row.state)) {
            try {
              for (const i of row.objects) {
                for (let start = 0; start < i.bytes; start += chunk) await verified(store, i, start);
                summary.checked++;
              }
            } catch {
              summary.damaged++;
              await c.query('SELECT direct_fence($1)', [app.asset_id]);
            }
          }
        }
      }
      // A recursive local listing would also enumerate other users' objects.
      if (owner !== undefined) return { ...summary, unknownObjectsChecked: false };
      if (process.env.ICE_DIRECT_STORE === 'local') {
        const folder = join(root(), 'objects');
        for (const entry of await readdir(folder, { recursive: true, withFileTypes: true }).catch((e) => {
          if (e.code === 'ENOENT') return [];
          throw e;
        })) {
          if (entry.isDirectory()) continue;
          const key = join(entry.parentPath, entry.name).slice(folder.length + 1);
          if (!known.has(key)) summary.unknown++;
        }
      }
      return summary;
    });
  } finally {
    await pool.close();
  }
}

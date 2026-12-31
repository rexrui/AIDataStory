import { check, type Tx } from './core.js';
import { MiB } from '../assets/sandbox-storage.js';

// The caller already holds the publication/SDK transaction lock. Both scopes
// share an atomic commit with the response and any changes to app data.
export const limits = {
  app: { requests: 1200, bytes: 2048 * MiB },
  actor: { requests: 360, bytes: 768 * MiB },
};
export async function meter(c: Tx, asset: string, actor: string, bytes: number, requests: number) {
  for (const scope of ['app', 'actor'] as const) {
    const limit = limits[scope];
    const result = (
      await c.query(
        `INSERT INTO direct_traffic AS t(asset_id,subject,minute,hour,requests,bytes)
 VALUES($1,$2,date_trunc('minute',now()),date_trunc('hour',now()),$3,$4)
 ON CONFLICT(asset_id,subject) DO UPDATE SET
 requests=CASE WHEN t.minute=excluded.minute THEN t.requests ELSE 0 END + excluded.requests,
 bytes=CASE WHEN t.hour=excluded.hour THEN t.bytes ELSE 0 END + excluded.bytes,
 minute=excluded.minute,hour=excluded.hour RETURNING requests,bytes`,
        [asset, scope === 'app' ? 'app' : actor, requests, bytes],
      )
    ).rows[0];
    for (const metric of ['requests', 'bytes'] as const) {
      const n = Number(result[metric]),
        max = limit[metric],
        added = metric === 'requests' ? requests : bytes;
      if (n >= max * 0.8 && n - added < max * 0.8) console.warn('Direct traffic >=80%', scope, asset, metric);
      check(n <= max, 'QUOTA_EXCEEDED', 429);
    }
  }
}

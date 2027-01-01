import type { AttachmentStorage } from './files.js';
import { check, sha, mainPool, type Tx } from './direct-core.js';
import { socialHome, transition, servesDirect } from './direct-address.js';
function format(b: Buffer) {
  if (b.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) return 'png';
  if (b.subarray(0, 3).toString('hex') === 'ffd8ff') return 'jpeg';
  if (b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP') return 'webp';
  check(['GIF87a', 'GIF89a'].includes(b.toString('ascii', 0, 6)), 'OBJECT_DAMAGED');
  return 'gif';
}
import { chunk } from './sandbox-storage.js';

// The host keeps this capability outside the untrusted frame. Recheck the binding on every call.
export async function mayExport(c: Tx, a: any, preview: boolean) {
  return (
    mainPool() &&
    !preview &&
    a.route === socialHome &&
    a.actor === a.owner_id &&
    a.spec.privateLive === true &&
    a.spec.bind_builtin === true &&
    !servesDirect((await transition(c, a.asset_id))?.to) &&
    !!(
      await c.query(
        `SELECT FROM direct_revisions r JOIN asset_revisions v ON v.id=r.id AND v.asset_id=r.asset_id
      WHERE r.asset_id=$1 AND r.spec->>'bind_builtin'='true' AND v.content->>'url'=$2`,
        [a.asset_id, 'https://iceblueai.com' + socialHome],
      )
    ).rowCount
  );
}
export async function exportPage(c: Tx, a: any, b: any, r: any, storage?: AttachmentStorage) {
  check(b.migration && r.proof === b.migration && (await mayExport(c, a, b.preview)), 'SCOPE_REQUIRED', 403);
  const owner = a.owner_id;
  await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', ['sociosync:' + owner]);
  // These ledgers are append-only for the site role. Include row identities and exact JSON for restore drift.
  const counts = (
    await c.query(
      `SELECT count(*)::int AS "historyCount",
    (SELECT count(*)::int FROM sociosync.images WHERE owner_id=$1) AS "imageCount",
    string_agg(encode(sha256(convert_to(row(id,seq,state::text,command,signature,label,at)::text,'UTF8')),'hex'),'' ORDER BY id,seq) AS history,
    (SELECT string_agg(hash,'' ORDER BY hash) FROM sociosync.images WHERE owner_id=$1) AS images
    FROM sociosync.history WHERE owner_id=$1`,
      [owner],
    )
  ).rows[0];
  const digest = sha(JSON.stringify([owner, a.asset_id, a.generation, counts]));
  if (r.method === 'snapshot') {
    b.snapshot = digest;
    return {
      assetId: a.asset_id,
      ownerId: owner,
      preview: false,
      digest,
      historyCount: counts.historyCount,
      imageCount: counts.imageCount,
    };
  }
  check(r.digest === digest && b.snapshot === digest, 'SNAPSHOT_CHANGED', 409);
  if (r.method === 'image') {
    check(
      storage &&
        /^[a-f0-9]{64}$/.test(r.hash) &&
        Number.isSafeInteger(r.offset) &&
        r.offset >= 0 &&
        r.offset % chunk === 0,
    );
    const row = (
      await c.query('SELECT file FROM sociosync.images WHERE owner_id=$1 AND hash=$2', [owner, r.hash])
    ).rows[0];
    check(row, 'NOT_FOUND', 404);
    const bytes = await storage.read(row.file);
    check(sha(bytes) === r.hash && r.offset < bytes.length, 'OBJECT_DAMAGED');
    return {
      data: bytes.subarray(r.offset, r.offset + chunk).toString('base64'),
      more: r.offset + chunk < bytes.length,
      mime: 'image/' + format(bytes),
    };
  }
  check(
    ['images', 'history'].includes(r.method) &&
      typeof r.after === 'string' &&
      /^(?:[1-9][0-9]{0,8})?$/.test(r.after),
  );
  const offset = Number(r.after),
    history = r.method === 'history',
    limit = history ? 4 : 100;
  const rows = (
    await c.query(
      history
        ? 'SELECT id,seq,state::text,command,signature,label,at FROM sociosync.history WHERE owner_id=$1 ORDER BY id,seq LIMIT $2 OFFSET $3'
        : "SELECT hash,(file->>'size')::int AS bytes,file->>'name' AS name FROM sociosync.images WHERE owner_id=$1 ORDER BY hash LIMIT $2 OFFSET $3",
      [owner, limit + 1, offset],
    )
  ).rows;
  const items = rows.slice(0, limit).map((row) => {
    if (history) return row;
    const ext = row.name.split('.').pop().toLowerCase();
    check(['png', 'jpeg', 'jpg', 'webp', 'gif'].includes(ext), 'OBJECT_DAMAGED');
    return { hash: row.hash, bytes: row.bytes, mime: 'image/' + (ext === 'jpg' ? 'jpeg' : ext) };
  });
  return { items, after: rows.length > limit ? String(offset + limit) : '' };
}

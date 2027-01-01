import { exportPage, mayExport } from './direct-migration.js';
import { byId, directWrite, isHome, servesDirect, transition } from './direct-address.js';
import { meter } from './direct-traffic.js';
import { files, clearStage } from './direct-files.js';
import { budget, directOwnerAllowed, mainPool } from './direct-core.js';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { digest, randomToken } from '../identity/security.js';
import { readManifest } from './experience-package.js';
import { checkedPart, chunk } from './sandbox-storage.js';
import { plan, binary } from './sandbox-routes.js';
import { valid } from './sandbox-contract.js';
import { check, connections, Denied, sha } from './direct-core.js';
import { data } from './direct-data.js';
import { packages } from './direct-packages.js';
import type { FastifyReply } from 'fastify';

export function runtime(
  db: import('../db.js').Db,
  store?: import('./direct-objects.js').OpenStore,
  attachments?: import('./files.js').AttachmentStorage,
) {
  const pool = connections(false, db);
  return {
    close: pool.close,
    async request(
      id: string,
      preview: boolean,
      session: string,
      b: any,
      body: any,
      bindings: Map<string, any>,
      reply: FastifyReply,
    ) {
      try {
        const response = await pool.run(async (c) => {
          if (!id) {
            const address = (await c.query('SELECT asset_id FROM direct_apps WHERE route=$1', [body.path]))
              .rows[0];
            check(address, 'NOT_FOUND', 404);
            id = address.asset_id;
          }
          const a = (
            await c.query(
              `SELECT d.*,direct_actor($2) AS actor,r.id,r.spec FROM direct_apps d
 LEFT JOIN direct_revisions r ON r.asset_id=d.asset_id AND r.id=d.${preview ? 'preview' : 'active'} AND NOT r.revoked AND r.policy=1
 LEFT JOIN assets t ON t.id=d.asset_id JOIN users u ON u.id=d.owner_id
 WHERE d.asset_id=$1 AND NOT d.revoked AND NOT d.stopped AND u.disabled_at IS NULL
 AND t.owner_id=d.owner_id AND t.deleted_at IS NULL AND t.hidden_at IS NULL
 ${
   mainPool()
     ? `AND EXISTS (SELECT FROM direct_grants g WHERE g.owner_id=d.owner_id AND NOT g.revoked
    AND (g.files OR NOT (r.spec->'manifest' ? 'files')))`
     : ''
 }
 ${preview ? '' : "AND ((t.published_revision_id=r.id AND r.published) OR (t.published_revision_id IS NULL AND t.working_status='private' AND r.spec->>'privateLive'='true'))"}`,
              [id, session],
            )
          ).rows[0];
          if (!a) {
            const direct = (await c.query('SELECT 1 FROM direct_apps WHERE asset_id=$1', [id])).rowCount;
            if (!direct && !b?.generation) return undefined;
            throw new Denied('NOT_FOUND', 404);
          }
          check(a.id, 'NOT_FOUND', 404);
          check(a.actor, 'AUTH_REQUIRED', 401);
          const hash = a.spec.bundle_sha256;
          check(
            directOwnerAllowed(a.owner_id, a.actor) &&
              (!(preview || a.spec.privateLive) || a.actor === a.owner_id) &&
              (b
                ? b.generation === a.generation &&
                  b.revision === a.id &&
                  b.actor === a.actor &&
                  b.sha === hash
                : body.path === byId(a.route, id) ||
                  (body.path === a.route &&
                    (!isHome(a.route) || (!preview && servesDirect((await transition(c, id))?.to))))),
            'NOT_FOUND',
            404,
          );
          const cleanup =
            b &&
            body.request?.op === 'direct' &&
            ['fileCancel', 'fileRemove'].includes(body.request.request?.op);
          if (!cleanup) await meter(c, id, a.actor, 0, 1);
          const account = async (value: unknown) => {
            if (!cleanup) await meter(c, id, a.actor, Buffer.byteLength(JSON.stringify(value)), 0);
            return value;
          };
          const dir = join(packages(), id, hash);
          if (!b) {
            const manifest = await readManifest(packages(), id, hash);
            const text = await readFile(join(dir, 'index.html'));
            const entry = a.spec.files.find((f: any) => f.path === 'index.html');
            check(
              entry &&
                entry.size === text.length &&
                sha(text) === entry.sha256 &&
                entry.sha256 === manifest['index.html'] &&
                bindings.size < 10000,
              'SERVICE_NOT_READY',
              503,
            );
            const binding = randomToken();
            const migration = (await mayExport(c, a, preview)) ? randomToken() : undefined;
            const opening = {
              binding,
              migration,
              plan: { ...plan(text.toString(), manifest), sdkVersion: 2 },
            };
            await account(opening);
            bindings.set(digest(binding), {
              id,
              session,
              preview,
              actor: a.actor,
              sha: hash,
              migration,
              generation: a.generation,
              revision: a.id,
              expires: Date.now() + 3600000,
            });
            return opening;
          }
          const r = body.request;
          if (valid(r) && r.op === 'resource') {
            const file = a.spec.files.find((f: any) => f.path === r.path);
            check(file && file.path !== 'index.html');
            const bytes = await checkedPart(join(dir, file.path), file.sha256, file.size, r.offset);
            await meter(c, id, a.actor, bytes.length, 0);
            return { bytes, more: file.size > r.offset + chunk };
          }
          check(r?.op === 'direct' && r.request && typeof r.request.op === 'string');
          if (r.request.op === 'migration') {
            const result = await exportPage(c, a, b, r.request, attachments);
            check(
              (await c.query('SELECT direct_actor($1) AS actor', [session])).rows[0].actor === a.actor,
              'AUTH_REQUIRED',
              401,
            );
            return account({ result });
          }
          if (
            !preview &&
            isHome(a.route) &&
            !['list', 'get', 'resolve', 'fileStat', 'fileRead'].includes(r.request.op)
          )
            await directWrite(c, id);
          if (r.request.op.startsWith('file')) {
            const result = await files(c, a, preview, r.request, store);
            if (!['fileStat', 'fileRead', 'fileCancel', 'fileRemove'].includes(r.request.op))
              await budget(c, 'ice_' + id.replaceAll('-', ''));
            check(
              (await c.query('SELECT direct_actor($1) AS actor', [session])).rows[0].actor === a.actor,
              'AUTH_REQUIRED',
              401,
            );
            return account({ result });
          }
          check(Buffer.byteLength(JSON.stringify(r.request)) <= 135168);
          const result = await data(c, a, a.actor, preview, r.request);
          check(
            (await c.query('SELECT direct_actor($1) AS actor', [session])).rows[0].actor === a.actor,
            'AUTH_REQUIRED',
            401,
          );
          return account({ result });
        });
        if (
          response &&
          typeof response === 'object' &&
          'bytes' in response &&
          Buffer.isBuffer(response.bytes) &&
          'more' in response
        )
          return binary(reply, response.bytes, !!response.more);
        const request = body.request?.request;
        if (
          response &&
          body.request?.op === 'direct' &&
          (request?.op === 'fileFinish' || request?.op === 'fileCancel')
        )
          await clearStage(request.id).catch(() => {});
        return response;
      } catch (e) {
        const err =
          e instanceof Denied
            ? e
            : new Denied((e as any)?.code === '23505' ? 'UNIQUE_CONFLICT' : 'SERVICE_NOT_READY', 503);
        return reply.code(err.status).send({ code: err.code, ...err.extra });
      }
    },
  };
}

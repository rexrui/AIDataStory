import {privateHome,registerAddresses,type Detail} from './default-address.js';
import {enabled,site} from './direct-core.js';
import {sandboxRoutes} from './sandbox-routes.js';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { uuid } from './model.js';
import type { FastifyInstance } from 'fastify';
import type { Db } from '../db.js';
import { digest, randomToken, sessionToken } from '../identity/security.js';
import { approved, configuration, hostFor, type Declaration, type Experience, readManifest } from './experience-package.js';
import { data, sdk } from './experience-data.js';

type Active = { id: string; revision:string; owner_id: string; app: Experience };
export const selection = (preview: boolean) =>
  "SELECT a.id,a.owner_id,r.id AS revision,r.content->'experience' AS app FROM assets a " +
  'JOIN users u ON a.owner_id=u.id ' +
  'JOIN asset_revisions r ON r.asset_id=a.id AND r.id=a.' +
  (preview ? 'working' : 'published') +
  '_revision_id ' +
  'WHERE a.hidden_at IS NULL AND a.deleted_at IS NULL AND u.disabled_at IS NULL AND a.id=$1';

export function experienceRoutes(app: FastifyInstance, db: Db, origins: ReadonlySet<string>, detail: Detail, direct?: import('./direct-objects.js').OpenStore) {
  const config = configuration(origins);
  if (!config && (process.env.ICE_APP_STORAGE === 'private-pg-v1' || process.env.ICE_APP_DATA_URL !== undefined))
    console.error('Private application configuration unavailable; hosting disabled');
  if(enabled()){
    if(!origins.has(site())||config&&!config.sandbox)throw Error('Direct hosting requires same-origin sandbox');
    return sandboxRoutes(app,db,origins,detail,config?.root??'',direct);
  }
  if (!config) return registerAddresses(app,db,detail);
  if(config.sandbox)return sandboxRoutes(app,db,origins,detail,config.root);
  // Single-process, bounded and ephemeral. A restart requires re-entry through
  // the main site. Never put a main-site session token on an application origin.
  const grants = new Map<string, { host: string; session: string; expires: number; ticket: boolean }>();
  function grant(key: string, host: string, ticket: boolean) {
    const found = grants.get(key);
    if (found && found.host === host && found.ticket === ticket && found.expires > Date.now()) return found;
  }
  async function lookup(id: string, preview: boolean) {
    const enabled = configuration(origins);
    if (!enabled || enabled.root !== config?.root || enabled.domain !== config.domain) return;
    const row = (await db.query<Active>(selection(preview), [id])).rows[0];
    if (!row?.app || (row.app.data === 'postgres' && !approved(enabled, row.id, row.app.sha256))) return;
    return row;
  }
  registerAddresses(app,db,detail,async (req,reply,target)=>{
    const preview = req.url.split('?')[0] === privateHome || (req.query as { preview?: string }).preview === '1';
    const {id,path}=target;
    if (!uuid.test(id)) return reply.code(404).send();
    const active = await lookup(id, preview);
    if (!active || active.app.path !== path || target.revision && target.revision!==active.revision) return reply.code(404).send();
    const session = digest(sessionToken(req.headers.cookie));
    const actor = (
      await db.query<{ user_id: string }>(
        'SELECT user_id FROM sessions s JOIN users u ON u.id=s.user_id WHERE token_hash=$1 AND expires_at>now() AND disabled_at IS NULL',
        [session],
      )
    ).rows[0];
    if (preview && actor?.user_id !== active.owner_id) return reply.code(404).send();
    const host = hostFor(active.id, active.app.sha256, preview) + '.' + config.domain;
    reply.header('referrer-policy', 'no-referrer');
    if (!actor || (!preview && active.app.data === 'static')) return reply.redirect('https://' + host + '/');
    const ticket = randomToken();
    for (const [key, value] of grants) if (value.expires <= Date.now()) grants.delete(key);
    if (grants.size >= 10000) return reply.code(503).send();
    grants.set(digest(ticket), { host, session, ticket: true, expires: Date.now() + 30000 });
    return reply.redirect('https://' + host + '/_open?t=' + ticket);
  });
  app.route({
    method: ['GET', 'POST', 'PATCH', 'DELETE'],
    url: '/_ice/*',
    bodyLimit: 3 * 1024 * 1024,
    handler: async (req, reply) => {
      const host = req.headers.host ?? '',
        label = host.split('.')[0];
      const missing = () => reply.code(404).send();
      if (
        !/^[dp]-[a-f0-9]{32}-[a-f0-9]{26}$/.test(label) ||
        host !== label + '.' + config.domain ||
        req.headers['x-ice-proxy'] !== 'v1'
      )
        return missing();
      const preview = label.startsWith('d-'),
        asset = label.slice(2, 34);
      const active = await lookup(asset, preview);
      if (!active || hostFor(active.id, active.app.sha256, preview) !== label) return missing();
      const path = (req.params as { '*': string })['*'] || 'index.html';
      reply.header('referrer-policy', 'no-referrer');
      if (path === '_open' && req.method === 'GET') {
        const t = (req.query as { t?: string }).t;
        if (typeof t !== 'string' || !/^[a-f0-9]{64}$/.test(t)) return missing();
        const secret = randomToken();
        const granted = grant(digest(t), host, true);
        if (!granted) return missing();
        grants.delete(digest(t));
        grants.set(digest(secret), { ...granted, ticket: false, expires: Date.now() + 3600000 });
        return reply
          .header('set-cookie', '__Host-ice=' + secret + '; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=3600')
          .redirect('/', 303);
      }
      const token = req.headers.cookie?.match(/(?:^|;\s*)__Host-ice=([a-f0-9]{64})(?:;|$)/)?.[1];
      const access = token && grant(digest(token), host, false);
      const actor = access
        ? (
            await db.query<{ id: string }>(
              'SELECT u.id FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=$1 AND s.expires_at>now() AND u.disabled_at IS NULL',
              [access.session],
            )
          ).rows[0]
        : undefined;
      if (preview && actor?.id !== active.owner_id) return missing();
      const manifest = await readManifest(config.root, active.id, active.app.sha256);
      if (path.startsWith('_data/')) {
        if (active.app.data !== 'postgres' || !manifest['schema.json']) return missing();
        if (!actor) return reply.code(401).send();
        const json = await readFile(join(config.root, active.id, active.app.sha256, 'schema.json'), 'utf8');
        if (digest(json) !== manifest['schema.json']) return missing();
        return data(
          db,
          req,
          reply,
          path.slice(6),
          active.id,
          actor.id,
          preview,
          JSON.parse(json).collections as Declaration,
        );
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') return missing();
      if (path === '_sdk.js') return reply.type('text/javascript').send(sdk);
      if (path === 'schema.json' || !Object.hasOwn(manifest, path)) return missing();
      return reply
        .header('x-accel-redirect', '/_ice_static/' + active.id + '/' + active.app.sha256 + '/' + path)
        .send();
    },
  });
}

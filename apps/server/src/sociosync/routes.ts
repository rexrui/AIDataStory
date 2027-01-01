import { withLive } from './live.js'
import { Denied } from '../assets/direct-core.js'
import { homeState, servesDirect, socialHome } from '../assets/direct-address.js'
import { sendShell } from '../assets/sandbox-routes.js'
import { Displays } from './display.js'
declare const SOCIO_FILES: { entry: string; css: string; files: string[]; preload: string[] }
import { migrate } from './import.js'
import { readFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import type { Db } from '../db.js'
import type { AttachmentStorage } from '../assets/files.js'
import { digest, equalHex } from '../identity/security.js'
import { withIdentity } from '../identity/access.js'
import { ensure, format, Problem } from './store.js'
import { InputError, maxImageBytes } from './local-protocol.js'
import { Repository, NotFound, Unavailable } from './repository.js'

const root = '/APP/RexHua/SocioSync/api/'
type Context = (
  req: FastifyRequest,
) => Promise<{ actor?: { id: string } | null; token: string; csrf: string }>
export function sociosync(app: FastifyInstance, db: Db, context: Context, files?: AttachmentStorage) {
  const displays = new Displays()
  const home = socialHome
  async function writable(tx: Db, owner: string) {
    const to = await homeState(tx, owner, home)
    ensure(!to || to === 'builtin', '原应用已冻结写入')
  }
  app.get(home, async (req, reply) => {
    const { actor, csrf } = await context(req)
    if (!actor) {
      const work = (req.query as { work?: string }).work
      return reply.redirect(
        '/login?app=sociosync' + (work && /^[a-f0-9-]{36}$/.test(work) ? '&work=' + work : ''),
        303,
      )
    }
    if (servesDirect(await homeState(db, actor.id, home))) return sendShell(reply)
    const preload = SOCIO_FILES.preload.map((file) => `<link rel="modulepreload" href="${file}">`).join('')
    reply.headers({
      'cache-control': 'private, no-store',
      'referrer-policy': 'no-referrer',
      'content-security-policy':
        "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob:; connect-src 'self'; frame-ancestors 'none'; form-action 'none'; base-uri 'none'",
    })
    return reply
      .type('text/html; charset=utf-8')
      .send(
        `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="sociosync-owner" content="${actor.id}"><meta name="csrf" content="${csrf}"><meta name="color-scheme" content="only light"><meta name="viewport" content="width=device-width,initial-scale=1"><title>SocioSync · 作品库</title><link rel="stylesheet" href="${SOCIO_FILES.css}">${preload}<body><div id="root"><div class="rail" inert><nav><div class="brand"><svg width="28" height="26" viewBox="0 0 28 26"><path fill="#096553" d="M0 5L13 0V21L0 26Z M16 5L28 0V21L16 26Z"/><path stroke="white" stroke-width="2" d="M4 11L9 9M20 16 24 14"/></svg><span>SocioSync</span></div></nav></div><main aria-busy="true"><div class="ow-page ow-gallery"><div class="ow-inner"><header class="ow-head"><h1>作品库</h1></header></div></div></main></div><script type="module" src="${SOCIO_FILES.entry}"></script></body></html>`,
      )
  })
  for (const file of SOCIO_FILES.files) {
    app.get(home + file, async (req, reply) => {
      if (!(await context(req)).actor) return reply.code(401).send()
      return reply
        .header('cache-control', 'private, max-age=31536000, immutable')
        .type(file.endsWith('.css') ? 'text/css' : 'text/javascript')
        .send(await readFile(new URL('../../web/' + file, import.meta.url)))
    })
  }
  app.register(async (api) => {
    api.addContentTypeParser(
      'application/octet-stream',
      { parseAs: 'buffer', bodyLimit: maxImageBytes },
      (_req, b, done) => done(null, b),
    )
    api.setErrorHandler((e, req, reply) => {
      const status =
        e instanceof Denied
          ? e.status
          : e instanceof Problem
            ? 409
            : e instanceof NotFound
              ? 404
              : e instanceof Unavailable
                ? 503
                : e instanceof InputError || e instanceof TypeError || e instanceof RangeError
                  ? 400
                  : ((e as { statusCode?: number }).statusCode ?? 500)
      const message =
        e instanceof Problem
          ? e.message
          : status === 404
            ? '未找到'
            : status >= 500
              ? '服务暂不可用'
              : '请求格式无效'
      return reply
        .code(status)
        .send({ error: { message, field: e instanceof Problem ? e.field : undefined } })
    })
    api.addHook('onRequest', async (req, reply) => {
      reply.header('cache-control', 'private, no-store')
      const route = req.routeOptions.url!
      const importing = route.startsWith(root + 'import/')
      const auth = req.headers.authorization
      if (auth !== undefined) {
        const raw = /^Bearer (ads_[a-f0-9]{64})$/.exec(auth)?.[1]
        if (!raw || route === root + 'token') return reply.code(403).send()
        const grant = (
          await db.query<{ user_id: string; scope: string }>(
            `SELECT t.user_id,g.scope
      FROM public.machine_tokens t JOIN sociosync.grants g ON g.token_id=t.id JOIN public.users u ON u.id=t.user_id
      WHERE t.token_hash=$1 AND t.revoked_at IS NULL AND t.expires_at>now() AND u.disabled_at IS NULL`,
            [digest(raw)],
          )
        ).rows[0]
        if (!grant) return reply.code(401).send()
        const migration = grant.scope === 'import'
        if (importing && !migration) return reply.code(403).send()
        if (migration) {
          if (!importing && route !== root + 'upload') return reply.code(403).send()
          if (route === root + 'upload' && req.headers['x-sociosync-owner'] !== grant.user_id)
            return reply.code(403).send()
          migrations.add(req)
        }
        if (
          grant.scope !== 'write' &&
          (route === root + 'command' || (route === root + 'upload' && !migration))
        )
          return reply.code(403).send()
        actors.set(req, grant.user_id)
      } else {
        if (importing) return reply.code(403).send()
        const { actor, csrf } = await context(req)
        if (!actor) return reply.code(401).send()
        const value = req.headers['x-csrf-token']
        if (
          (req.method === 'POST' || value !== undefined) &&
          (typeof value !== 'string' || !equalHex(value, csrf))
        )
          return reply.code(403).send()
        actors.set(req, actor.id)
      }
    })
    const migrations = new WeakSet<FastifyRequest>()
    const actors = new WeakMap<FastifyRequest, string>()
    // A cutover never changes the scope of an existing token. Stale cookie clients cannot
    // silently keep using the old ledger or acquire authority over the new one.
    api.addHook('preHandler', async (req, reply) => {
      const owner = actors.get(req)!
      const path = req.routeOptions.url!.slice(root.length)
      if (path === 'token' || path === 'wechat' || !servesDirect(await homeState(db, owner, home))) return
      if (!req.headers.authorization || migrations.has(req)) return reply.code(403).send()
      const write = path === 'command' || path === 'upload'
      const result = await withLive(
        db,
        files,
        owner,
        digest(req.headers.authorization.slice(7)),
        write,
        async (live) => {
          if (path === 'upload') {
            ensure(Buffer.isBuffer(req.body))
            return live.upload(req.body)
          }
          if (path === 'item/:id') return live.get((req.params as { id: string }).id)
          if (path === 'asset/:hash') return live.image((req.params as { hash: string }).hash)
          if (path === 'display/:size/:hash') {
            const { hash, size } = req.params as { hash: string; size: string }
            ensure(size === '480' || size === '1200')
            const bytes = await live.image(hash)
            return (await displays.get(owner, hash, size === '480' ? 480 : 1200, async () => bytes)).bytes
          }
          if (path === 'session') return { ok: true }
          if (path === 'cards') return live.cards((req.body as { first?: boolean })?.first === true)
          const body = req.body as Parameters<Repository['run']>[1]
          ensure(
            req.headers['content-type']?.startsWith('application/json') &&
              body &&
              typeof body === 'object' &&
              !Array.isArray(body),
          )
          return live.run(path, body)
        },
      )
      if (path === 'package') reply.type('application/zip')
      if (path === 'asset/:hash') reply.type('image/' + format(result as Buffer))
      if (path === 'display/:size/:hash') reply.type('image/webp')
      return reply.send(result)
    })
    const repo = (req: FastifyRequest) => new Repository(db, actors.get(req)!, files)
    api.post(root + 'token', async (req, reply) => {
      const { token } = await context(req),
        owner = actors.get(req)!
      const binding = req.body as { scope?: string; owner?: string; token_hash?: string; confirm?: boolean }
      const scope = binding?.scope
      ensure(scope === 'read' || scope === 'write' || scope === 'import')
      ensure(
        req.headers['content-type']?.split(';')[0].trim() === 'application/json' &&
          Object.keys(binding).length === 4 &&
          binding.owner === owner &&
          binding.confirm === true &&
          typeof binding.token_hash === 'string' &&
          /^[a-f0-9]{64}$/.test(binding.token_hash),
        '须本人确认账号、权限及本地凭证摘要',
      )
      const id = randomUUID()
      const result = await withIdentity(db, token, owner, async (tx) => {
        const { rows } = await tx.query(
          `INSERT INTO public.machine_tokens(id,user_id,token_hash,label,expires_at)
      VALUES($1,$2,$3,$4,now()+CASE WHEN $4='SocioSync import' THEN interval '1 hour' ELSE interval '30 days' END) ON CONFLICT (token_hash) DO NOTHING RETURNING expires_at`,
          [id, owner, binding.token_hash, 'SocioSync ' + scope],
        )
        ensure(rows.length === 1, '请重新生成独立凭证')
        await tx.query('INSERT INTO sociosync.grants(token_id,scope) VALUES($1,$2)', [id, scope])
        return { id, scope, owner, expires_at: rows[0].expires_at }
      })
      return result ?? reply.code(403).send()
    })
    api.get(root + 'import/identity', async (req) => ({
      user_id: actors.get(req),
      scopes: ['sociosync:import'],
    }))
    for (const mode of ['preflight', 'apply', 'verify']) {
      api.post(root + 'import/' + mode, { bodyLimit: maxImageBytes }, async (req) => {
        const owner = actors.get(req)!,
          buffer = req.body
        ensure(Buffer.isBuffer(buffer) && req.headers['x-sociosync-owner'] === owner, '目标账号不匹配')
        if (!db.serialized) throw new Unavailable()
        return db.serialized('sociosync:' + owner, async (tx) => {
          if (mode === 'apply') await writable(tx, owner)
          return migrate(tx, owner, files, buffer, mode, req.headers['x-sociosync-digest'])
        })
      })
    }
    api.post(root + 'session', async () => ({ ok: true }))
    api.post(root + 'cards', async (req) =>
      repo(req).cards((req.body as { first?: boolean })?.first === true),
    )
    api.get(root + 'display/:size/:hash', async (req, reply) => {
      const { hash, size } = req.params as { hash: string; size: string }
      ensure(size === '480' || size === '1200')
      const source = await repo(req).authorized(hash)
      const result = await displays.get(actors.get(req)!, hash, size === '480' ? 480 : 1200, source)
      if (result.gif) reply.header('x-sociosync-gif', '1')
      return reply.type('image/webp').send(result.bytes)
    })
    api.get(root + 'item/:id', async (req) => {
      const { id } = req.params as { id: string }
      return repo(req).get(id)
    })
    api.get(root + 'asset/:hash', async (req, reply) => {
      const bytes = await repo(req).image((req.params as { hash: string }).hash)
      return reply.type('image/' + format(bytes)).send(bytes)
    })
    api.post(root + 'upload', { bodyLimit: maxImageBytes }, async (req) => {
      ensure(Buffer.isBuffer(req.body))
      const owner = actors.get(req)!,
        bytes = req.body
      if (!db.serialized) throw new Unavailable()
      const result = await db.serialized('sociosync:' + owner, async (tx) => {
        await writable(tx, owner)
        if (migrations.has(req))
          ensure(
            !(await tx.query('SELECT 1 FROM sociosync.history WHERE owner_id=$1 LIMIT 1', [owner])).rows
              .length,
            '目标已有作品，停止上传',
          )
        return new Repository(tx, owner, files).upload(bytes)
      })
      displays.warm(owner, result.hash, bytes)
      return result
    })
    api.post(root + 'wechat', async (_req, reply) =>
      reply.code(503).send({ error: { code: 'WECHAT_DISABLED', message: '微信同步未启用' } }),
    )
    for (const path of [
      'list',
      'get',
      'history',
      'report',
      'weekly',
      'command',
      'resolve',
      'check',
      'package',
      'publication-preview',
      'wechat-preview',
    ]) {
      api.post(root + path, { bodyLimit: 4 * 1024 * 1024 }, async (req, reply) => {
        const data = req.body as Parameters<Repository['run']>[1]
        ensure(
          req.headers['content-type']?.startsWith('application/json') &&
            data &&
            typeof data === 'object' &&
            !Array.isArray(data),
        )
        const owner = actors.get(req)!
        if (['command', 'check', 'package', 'publication-preview', 'wechat-preview'].includes(path)) {
          if (!db.serialized) throw new Unavailable()
          const result = await db.serialized('sociosync:' + owner, async (tx) => {
            if (path === 'command') await writable(tx, owner)
            return new Repository(tx, owner, files).run(path, data)
          })
          if (path === 'package') reply.type('application/zip')
          return result
        }
        return repo(req).run(path, data)
      })
    }
  })
}

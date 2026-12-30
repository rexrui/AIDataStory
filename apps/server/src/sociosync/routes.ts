import { readFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import type { Db } from '../db.js'
import type { AttachmentStorage } from '../assets/files.js'
import { digest, equalHex, randomToken } from '../identity/security.js'
import { withIdentity } from '../identity/access.js'
import { ensure, format, Problem } from './store.js'
import { InputError, maxImageBytes } from './local-protocol.js'
import { Repository, NotFound, Unavailable } from './repository.js'

const root = '/APP/RexHua/SocioSync/api/'
type Context = (
  req: FastifyRequest,
) => Promise<{ actor?: { id: string } | null; token: string; csrf: string }>
export function sociosync(app: FastifyInstance, db: Db, context: Context, files?: AttachmentStorage) {
  const home = '/APP/RexHua/SocioSync/'
  app.get(home, async (req, reply) => {
    const { actor, csrf } = await context(req)
    if (!actor) {
      const work = (req.query as { work?: string }).work
      return reply.redirect(
        '/login?app=sociosync' + (work && /^[a-f0-9-]{36}$/.test(work) ? '&work=' + work : ''),
        303,
      )
    }
    reply.headers({
      'cache-control': 'private, no-store',
      'referrer-policy': 'no-referrer',
      'content-security-policy':
        "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob:; connect-src 'self'; frame-ancestors 'none'; form-action 'none'; base-uri 'none'",
    })
    return reply
      .type('text/html; charset=utf-8')
      .send(
        `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="csrf" content="${csrf}"><meta name="color-scheme" content="only light"><meta name="viewport" content="width=device-width,initial-scale=1"><title>SocioSync · 作品库</title><link rel="stylesheet" href="sociosync.css"><body><div id="root"></div><script src="sociosync.js"></script></body></html>`,
      )
  })
  for (const file of ['sociosync.css', 'sociosync.js']) {
    app.get(home + file, async (req, reply) => {
      if (!(await context(req)).actor) return reply.code(401).send()
      return reply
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
        e instanceof Problem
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
      const auth = req.headers.authorization
      if (auth !== undefined) {
        const raw = /^Bearer (ads_[a-f0-9]{64})$/.exec(auth)?.[1]
        if (!raw || route === root + 'token') return reply.code(403).send()
        const grant = (
          await db.query<{ user_id: string; writable: boolean }>(
            `SELECT t.user_id,g.writable
      FROM machine_tokens t JOIN sociosync_grants g ON g.token_id=t.id JOIN users u ON u.id=t.user_id
      WHERE t.token_hash=$1 AND t.revoked_at IS NULL AND t.expires_at>now() AND u.disabled_at IS NULL`,
            [digest(raw)],
          )
        ).rows[0]
        if (!grant) return reply.code(401).send()
        if (!grant.writable && [root + 'command', root + 'upload'].includes(route))
          return reply.code(403).send()
        actors.set(req, grant.user_id)
      } else {
        const { actor, csrf } = await context(req)
        if (!actor) return reply.code(401).send()
        const value = req.headers['x-csrf-token']
        if (req.method === 'POST' && (typeof value !== 'string' || !equalHex(value, csrf)))
          return reply.code(403).send()
        actors.set(req, actor.id)
      }
    })
    const actors = new WeakMap<FastifyRequest, string>()
    const repo = (req: FastifyRequest) => new Repository(db, actors.get(req)!, files)
    api.post(root + 'token', async (req, reply) => {
      const { token } = await context(req),
        owner = actors.get(req)!
      const scope = (req.body as { scope?: string })?.scope
      ensure(scope === 'read' || scope === 'write')
      const raw = 'ads_' + randomToken(),
        id = randomUUID()
      const result = await withIdentity(db, token, owner, async (tx) => {
        const { rows } = await tx.query(
          `INSERT INTO machine_tokens(id,user_id,token_hash,label,expires_at)
      VALUES($1,$2,$3,$4,now()+interval '30 days') RETURNING expires_at`,
          [id, owner, digest(raw), 'SocioSync ' + scope],
        )
        await tx.query('INSERT INTO sociosync_grants(token_id,writable) VALUES($1,$2)', [
          id,
          scope === 'write',
        ])
        return { id, scope, token: raw, expires_at: rows[0].expires_at }
      })
      return result ?? reply.code(403).send()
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
      return repo(req).upload(req.body)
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
          const result = await db.serialized('sociosync:' + owner, (tx) =>
            new Repository(tx, owner, files).run(path, data),
          )
          if (path === 'package') reply.type('application/zip')
          return result
        }
        return repo(req).run(path, data)
      })
    }
  })
}

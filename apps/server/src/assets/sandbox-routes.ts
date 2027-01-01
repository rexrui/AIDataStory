import {namedPath,isHome} from './direct-address.js';
import {enabled,site} from './direct-core.js';
import {runtime} from './direct-runtime.js';
import { join } from 'node:path';
import { readFile, stat } from 'node:fs/promises';
import type { FastifyInstance, FastifyReply } from 'fastify';
import sanitize from 'sanitize-html';
import { DomUtils, parseDocument } from 'htmlparser2';
import { uuid } from './model.js';
import type { Db } from '../db.js';
import { approved, configuration, readManifest, type Experience, type Manifest } from './experience-package.js';
import { selection } from './experience-routes.js';
import { digest, randomToken, sessionToken } from '../identity/security.js';
import { visitOrigin } from './visit-origin.js';
import { withPrivateData } from './private-data.js';
import { privatePg, clean, checkedPart, hash, chunk, reserve } from './sandbox-storage.js';
import { data } from './experience-data.js';
import { valid, exact } from './sandbox-contract.js';
import { fileOperation } from './sandbox-files.js';


const shell = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>应用</title>
<style>
:root{color-scheme:light;background:#f5f8fc;color:#13233e;font:16px system-ui}
body{margin:0;display:grid;min-height:100dvh;place-items:center;text-align:center}
iframe{border:0;width:100%;height:100dvh;background:white}
h1{display:flex;align-items:center;justify-content:center;gap:14px;font-size:22px;margin:0}
h1:before{content:"";height:20px;width:20px;border:2px solid #c8def6;border-top-color:#0875eb;border-radius:50%;animation:spin .9s linear infinite}
@keyframes spin{to{transform:rotate(360deg)}}
[data-state] h1:before{animation:none;border-color:#0875eb;color:#0875eb;content:"−";font:20px/18px system-ui}
[data-state=login] h1:before{border-radius:4px;height:13px;margin-top:7px;content:"";box-shadow:0 -8px 0 -4px #f5f8fc,0 -10px 0 -3px #0875eb}
[data-state=failed] h1:before{content:"↻";border:none;font-size:26px}
p{color:#526987;margin:12px 0 18px}p:empty{display:none}
a{display:inline-block;color:#293f62;text-decoration:none;font-weight:600;background:white;border:1px solid #ccdaeb;padding:11px 29px;border-radius:9px}
a:last-child{margin-left:12px;background:#283e61;color:white}
[hidden]{display:none}
</style><script defer src="/_sandbox/host.js"></script></head>
<body><main role="status"><h1><span>正在打开应用…</span></h1><p></p><nav hidden><a href="/discover">返回</a><a></a></nav></main></body></html>`;

export function plan(source: string, manifest: Manifest) {
  const doc = parseDocument(source);
  function path(raw: string, pattern: RegExp) {
    const name = raw.replace(/^\.\//, '').split(/[?#]/)[0];
    if (!Object.hasOwn(manifest, name) || !pattern.test(name)) throw Error('Unsupported resource');
    return name;
  }
  const scripts = [],
    styles = [];
  for (const el of DomUtils.findAll((e) => ['script', 'style', 'link'].includes(e.name), doc.children)) {
    const a = el.attribs;
    if (el.name === 'script')
      scripts.push({
        module: a.type === 'module',
        ...(a.src ? { path: path(a.src, /\.m?js$/i) } : { text: DomUtils.textContent(el) }),
      });
    if (el.name === 'style') styles.push({ text: DomUtils.textContent(el) });
    if (el.name === 'link' && a.rel === 'stylesheet') styles.push({ path: path(a.href, /\.css$/i) });
  }
  const media = (tagName: string, a: Record<string, string>) => {
    if (a.src) {
      const name = path(a.src, /\.(png|jpe?g|gif|webp|mp3|mp4)$/i);
      const ext = name.split('.').pop()!.toLowerCase();
      a['data-ice'] = name;
      a['data-mime'] =
        ext === 'mp4' ? 'video/mp4' : ext === 'mp3' ? 'audio/mpeg' : 'image/' + (ext === 'jpg' ? 'jpeg' : ext);
      delete a.src;
    }
    return { tagName, attribs: a };
  };
  const html = sanitize(source, {
    allowedTags: [
      ...sanitize.defaults.allowedTags,
      'img',
      'input',
      'label',
      'button',
      'select',
      'option',
      'textarea',
      'canvas',
      'audio',
      'video',
      'progress',
    ],
    allowedAttributes: {
      '*': [
        'id',
        'class',
        'title',
        'role',
        'aria-*',
        'type',
        'value',
        'name',
        'placeholder',
        'disabled',
        'checked',
        'selected',
        'for',
        'alt',
        'width',
        'height',
        'controls',
        'data-ice',
        'data-mime',
        'style',
      ],
    },
    transformTags: { img: media, video: media, audio: media },
  });
  return { html, scripts, styles };
}

export function sendShell(reply:FastifyReply) {
  return reply.header('cache-control','private, no-store').header('x-accel-buffering','no')
    .header('referrer-policy','no-referrer')
    .header('content-security-policy', "default-src 'none'; frame-src 'self'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'")
    .type('text/html').send(shell);
}
type Active = { id: string; owner_id: string; revision: string; app: Experience };
type Binding = {
  id: string;
  preview: boolean;
  session: string;
  revision: string;
  sha: string;
  expires: number;
  actor?: string;
};
export function sandboxRoutes(app: FastifyInstance, db: Db, origins: ReadonlySet<string>, root: string, store?: import('./direct-objects.js').OpenStore, attachments?:import('./files.js').AttachmentStorage) {
  const direct=enabled()?runtime(db,store,attachments):undefined;
  const origin=direct?site():'https://iceblueai.com';
  const bindings = new Map<string, Binding>();
  const sweep = async () => {
    for (const [key, b] of bindings) if (b.expires <= Date.now()) bindings.delete(key);
    if(root)await clean(root);
  };
  app.addHook('onReady', sweep);
  const timer = setInterval(() => sweep().catch(() => console.warn('Experience cleanup unavailable')), 60000);
  timer.unref();
  app.addHook('onClose', async () => {
    clearInterval(timer);await direct?.close();
  });
  app.get('/APP/:author/:slug/', async (req, reply) => {
    const path=req.url.split('?')[0];
    if (!uuid.test(path.slice(-37,-1)) && !(direct && namedPath(path))) return reply.code(404).send();
    return sendShell(reply);
  });
  app.get('/_sandbox/host.js', async (_, reply) =>
    reply.type('text/javascript').send(await readFile(new URL('./sandbox-host.js', import.meta.url),'utf8').then(js=>js.replaceAll('https://iceblueai.com',origin))),
  );
  app.get('/_sandbox/frame', async (req, reply) => {
    if (req.headers['sec-fetch-dest'] !== 'iframe') return reply.code(404).send();
    const nonce = randomToken();
    const js = await readFile(new URL('./sandbox-frame.js', import.meta.url), 'utf8');
    return reply
      .header(
        'content-security-policy',
        `sandbox allow-scripts; default-src 'none'; script-src 'nonce-${nonce}' blob:; style-src 'unsafe-inline'; img-src blob:; media-src blob:; connect-src 'none'; frame-src 'none'; worker-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors ${origin}`,
      )
      .header('referrer-policy', 'no-referrer')
      .header(
        'permissions-policy',
        'camera=(), microphone=(), geolocation=(), display-capture=(), payment=(), usb=(), clipboard-read=(), clipboard-write=()',
      )
      .type('text/html')
      .send(
        '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><body><script nonce="' +
          nonce +
          '">' +
          js.replaceAll('https://iceblueai.com',origin) +
          '</script>',
      );
  });
  for (const endpoint of ['open', 'call'])
    app.post('/_sandbox/' + endpoint, { bodyLimit: 5 * 1024 * 1024 }, async (req, reply) => {
      const h = req.headers,
        config = configuration(origins);
      const missing = () => reply.code(404).send();
      if (
        (!direct&&(!config?.sandbox||config.root!==root)) ||
        h.origin !== origin ||
        !visitOrigin(req, origins) ||
        h['sec-fetch-site'] !== 'same-origin' ||
        h['sec-fetch-mode'] !== 'same-origin' ||
        h['x-ice-app'] !== '1' ||
        h['content-type'] !== 'application/json'
      )
        return missing();
      reply.headers({
        'cache-control': 'private, no-store',
        'content-security-policy': "default-src 'none'; sandbox; frame-ancestors 'none'",
        'cross-origin-resource-policy': 'same-origin',
      });
      const body = req.body as any,
        session = digest(sessionToken(h.cookie));
      const opening = endpoint === 'open';
      if (
        opening
          ? !exact(body, ['path', 'preview']) || typeof body.path !== 'string' || typeof body.preview !== 'boolean'
          : !exact(body, ['binding', 'request']) || typeof body.binding !== 'string'
      )
        return missing();
      const b = opening ? undefined : bindings.get(digest(body.binding));
      if (!opening && (!b || b.session !== session || b.expires <= Date.now())) return missing();
      const id: string = b?.id ?? body.path.slice(-37, -1),
        preview: boolean = b?.preview ?? body.preview;
      if (!uuid.test(id)) {
        if(!direct || !opening || !(namedPath(body.path)||isHome(body.path))) return missing();
        return direct.request('',preview,session,b,body,bindings,reply);
      }
      if(direct){
        const result=await direct.request(id,preview,session,b,body,bindings,reply);
        if(result!==undefined||reply.sent)return result;
      }
      if(!config?.sandbox||config.root!==root)return missing();
      const actor = (
        await db.query<{ id: string }>(
          'SELECT u.id FROM sessions s JOIN users u ON u.id=s.user_id WHERE token_hash=$1 AND expires_at>now() AND u.disabled_at IS NULL',
          [session],
        )
      ).rows[0]?.id;
      if (preview && !actor && opening) return reply.code(401).send();
      const row = (await db.query<Active>(selection(preview), [id])).rows[0];
      if (
        !row?.app ||
        (preview && actor !== row.owner_id) ||
        (opening && row.app.path !== body.path) ||
        (b && (b.actor !== actor || b.revision !== row.revision || b.sha !== row.app.sha256))
      )
        return missing();
      const pg = row.app.data === 'postgres',
        sha = row.app.sha256,
        dir = join(root, id, sha);
      if (pg && !approved(config, id, sha))
        return missing();
      if (pg && !actor) return reply.code(opening ? 401 : 404).send();
      try {
        const manifest = await readManifest(root, id, sha);
        const text = async (name: string) => {
          const bytes = await readFile(join(dir, name));
          if (hash(bytes) !== manifest[name]) throw Error('Invalid resource');
          return bytes.toString();
        };
        if (opening) {
          if (pg && privatePg())
            await withPrivateData(root,id,sha,row.app.path,JSON.parse(await text('schema.json')).collections,async()=>{});
          const content = plan(await text('index.html'), manifest);
          if (bindings.size >= 10000) return reply.code(503).send();
          const binding = randomToken();
          bindings.set(digest(binding), {
            id,
            preview,
            session,
            actor,
            revision: row.revision,
            sha,
            expires: Date.now() + 3600000,
          });
          return { binding, plan: content };
        }
        const r = body.request;
        if (r?.op === 'resource' && valid(r) && r.op === 'resource') {
          if (
            r.path === 'schema.json' ||
            !Object.hasOwn(manifest, r.path) ||
            !/\.(?:m?js|css|json|png|jpe?g|webp|gif|mp[34])$/i.test(r.path) ||
            r.offset % chunk
          )
            return missing();
          const file = join(dir, r.path),
            size = (await stat(file)).size;
          if (r.offset >= size) return missing();
          return binary(reply, await checkedPart(file, manifest[r.path], size, r.offset), size > r.offset + chunk);
        }
        if (!pg || !actor || !manifest['schema.json']) return missing();
        const schema = JSON.parse(await text('schema.json')).collections;
        const execute = async (db:Db) => {
          if (['begin', 'part', 'finish', 'cancel', 'download', 'thumbnail', 'removeFile', 'upload'].includes(r?.op))
            return await fileOperation(db, reply, root, id, preview, actor, digest(body.binding), r);
          if (!valid(r) || !('collection' in r)) return missing();
          const method = { list: 'GET', get: 'GET', remove: 'DELETE', create: 'POST', update: 'PATCH' }[r.op];
          const release = ['POST', 'PATCH'].includes(method) ? await reserve(root, 'data', 131072, db) : undefined;
          try {
            return await data(
              db,
              {
                method,
                headers: { ...h, host: new URL(origin).host },
                body: 'value' in r ? r.value : undefined,
                query: r.op === 'list' ? { limit: String(r.limit), after: r.after } : {},
              },
              reply,
              r.collection + ('id' in r ? '/' + r.id : ''),
              id,
              actor,
              preview,
              schema,
            );
          } finally {
            release?.();
          }
        };
        return await (privatePg() ? withPrivateData(root,id,sha,row.app.path,schema,execute) : execute(db));
      } catch {
        return opening ? missing() : reply.code(422).send({ error: 'UNAVAILABLE' });
      }
    });
}
export function binary(reply: FastifyReply, b: Buffer, more: boolean) {
  return reply
    .header('content-disposition', 'attachment')
    .header('x-ice-more', more ? '1' : '0')
    .type('application/octet-stream')
    .send(b);
}

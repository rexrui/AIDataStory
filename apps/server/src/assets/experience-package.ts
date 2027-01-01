import { realpathSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { chmod, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join, isAbsolute } from 'node:path';
import type { Db } from '../db.js';
import { uuid, type Content } from '../assets/model.js';
import { withPrivateData } from './private-data.js';
import { writeLease, checkPool, privatePg, completed, copyRange, fileHash, part, reserve, durable, checkHeadroom, privateHost, checkStaged } from './sandbox-storage.js';
import { inspectBundle, sandboxReport } from './experience-validate.js';

export type Experience = {
  path: string;
  sha256: string;
  files: number;
  bytes: number;
  data: 'static' | 'postgres';
};
export type Config = { root: string; domain: string; postgres: boolean; sandbox?: boolean };
export type Declaration = Record<string, Record<string, 'string' | 'boolean' | 'number'>>;
export type Manifest = Record<string, string>;
export class InvalidBundle extends Error {}
export function approved(config: Config, id: string, sha: string) {
  return config.postgres && uuid.test(id) && /^[a-f0-9]{64}$/.test(sha) &&
    !!process.env.ICE_APP_APPROVED?.split(',').includes(id + ':' + sha);
}
function requireApproval(config: Config, id: string, sha: string) {
  if (!approved(config, id, sha))
    throw new InvalidBundle('应用数据未启用或包未审批。请先创建无数据的资产，用 asset check --app ./dist --performance 获取摘要，审批后再更新。');
}
export function configuration(origins: ReadonlySet<string>): Config | undefined {
  const { ICE_APP_ROOT: root, ICE_APP_DOMAIN: domain, ICE_APP_ISOLATION: attested } = process.env;
  if (
    attested === 'sandbox-v1' &&
    root &&
    isAbsolute(root) &&
    root !== '/' &&
    !domain &&
    origins.has('https://iceblueai.com')
  ) {
    try {
      privateHost(root);
      const st = statSync(root);
      if (st.isDirectory() && realpathSync(root) === root && !(st.mode & 0o077) && st.uid === process.getuid?.())
        return { root, domain: '', sandbox: true, postgres: process.env.ICE_APP_DATA === 'postgres-v1' };
    } catch {}
    return;
  }
  if (
    process.env.ICE_APP_DATA_URL !== undefined || process.env.ICE_APP_STORAGE !== undefined || process.env.ICE_APP_HOST_ROOT !== undefined ||
    !root ||
    !isAbsolute(root) ||
    !domain ||
    attested !== 'nginx-v1' ||
    !/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(domain)
  )
    return;
  for (const value of origins) {
    const u = new URL(value);
    if (
      u.hostname.split('.').slice(-2).join('.') === domain.split('.').slice(-2).join('.') ||
      u.hostname === domain ||
      u.hostname.endsWith('.' + domain) ||
      domain.endsWith('.' + u.hostname)
    )
      return;
  }
  try {
    const info = statSync(root);
    if (!info.isDirectory() || root === '/' || realpathSync(root) !== root || (info.mode & 0o027) !== 0) return;
  } catch {
    return;
  }
  return { root, domain, postgres: process.env.ICE_APP_DATA === 'postgres-v1' };
}

export function hostedPath(origins: ReadonlySet<string>, e: Content['experience']) {
  if (!e) return;
  const config = configuration(origins);
  if (config && (e.data === 'static' || config.postgres)) return e.path;
}

export const builtinOrigins = new Set(['https://iceblueai.com']);
export const retiredHome = '/APP/RexHua/SocioSync/';
export const builtinPaths = new Set(
  [retiredHome, '/skills/RexHua/video-remix/'].flatMap((path) => [path, path + 'index.html']),
);
export function isRegisteredHtml(value: string, origins: ReadonlySet<string>, paths: ReadonlySet<string>) {
  try {
    const u = new URL(value);
    return (
      u.protocol === 'https:' &&
      !u.username &&
      !u.password &&
      origins.has(u.origin) &&
      paths.has(u.pathname) &&
      /^\/(?:APP|skills)\/[\w-]+\/[\w-]+\/(?:[\w./-]+\.html)?$/.test(u.pathname)
    );
  } catch {
    return false;
  }
}
export function hostFor(id: string, hash: string, preview: boolean) {
  return (preview ? 'd-' : 'p-') + id.replaceAll('-', '') + '-' + hash.slice(0, 26);
}
const checksum = (b: Buffer) => createHash('sha256').update(b).digest('hex');
export async function verify(root: string, id: string, hash: string, manifest: Manifest) {
  for (const [name, sum] of Object.entries(manifest)) {
    if ((await fileHash(join(root, id, hash, name))) !== sum) throw new InvalidBundle('包文件校验失败');
  }
}
export async function readManifest(root: string, id: string, hash: string): Promise<Manifest> {
  const files: Manifest = JSON.parse(await readFile(join(root, id, hash, '.manifest'), 'utf8'));
  const check = createHash('sha256');
  for (const entry of Object.entries(files)) check.update(JSON.stringify(entry));
  if (!Object.hasOwn(files, 'index.html') || check.digest('hex') !== hash) throw new InvalidBundle('清单校验失败');
  return files;
}
async function registered(root:string,id:string,sha:string,path:string,schema:Declaration) {
  try {
    await withPrivateData(root,id,sha,path,schema,async()=>{});
  } catch {
    throw new InvalidBundle('独立应用库连接、权限、路径或字段登记不匹配，请核对审批。');
  }
}

// Optional early check for large uploads. Final validation always uses actual bytes.
export async function preflightData(db:Db,config:Config,owner:string,review:unknown) {
  const {asset_id:id,sha256, declaration} = (review ?? {}) as Record<string,unknown>;
  if (typeof id !== 'string' || typeof sha256 !== 'string' || !declaration ||
      typeof declaration !== 'object' || JSON.stringify(declaration).length > 65536)
    throw new InvalidBundle('请先创建资产，提供 UUID 和合法的应用声明。');
  requireApproval(config,id,sha256);
  const row = (await db.query<{path:string}>(`SELECT coalesce(
    (SELECT content->'experience'->>'path' FROM asset_revisions
      WHERE asset_id=a.id AND content->'experience'->>'path' IS NOT NULL ORDER BY created_at LIMIT 1),
    '/APP/' || u.user_code || '/app-' || a.id::text || '/') AS path
    FROM assets a JOIN users u ON u.id=a.owner_id WHERE a.id=$1 AND a.owner_id=$2 AND a.deleted_at IS NULL`,
    [id,owner])).rows[0];
  if (!row?.path) throw new InvalidBundle('无法核验应用归属或用户名。');
  await registered(config.root,id,sha256,row.path,declaration as Declaration);
}

export async function verifySaved(db: Db, config: Config | undefined, id: string, e: Experience) {
  if (!config) throw new InvalidBundle('体验隔离未启用');
  if (e.data === 'postgres') requireApproval(config, id, e.sha256);
  try {
    writeLease();
    await verify(config.root, id, e.sha256, await readManifest(config.root, id, e.sha256));
    if (e.data === 'postgres' && privatePg()) {
      const schema = await readFile(join(config.root,id,e.sha256,'schema.json'));
      if (checksum(schema) !== (await readManifest(config.root,id,e.sha256))['schema.json']) throw Error();
      await registered(config.root,id,e.sha256,e.path,JSON.parse(schema.toString()).collections);
    } else if (e.data === 'postgres') await db.query('SELECT ice_apps.provision($1)', [id]);
    writeLease();
  } catch {
    throw new InvalidBundle('已登记包或应用库缺失或校验失败');
  }
}
type Piece = { path: string; size: number; sha256: string; text?: Buffer; start: number };
async function staged(root: string, owner: string, upload: string, files: unknown) {
  const u = completed(root, owner, 'static', upload);
  try {
    if (!Array.isArray(files) || !files.length || files.length > 512) throw Error();
    let start = 0;
    const pieces = new Map<string, Piece>();
    for (const { path, size, sha256 } of files) {
      if (
        typeof path !== 'string' ||
        path.length > 180 ||
        typeof sha256 !== 'string' ||
        !Number.isSafeInteger(size) ||
        size <= 0 ||
        start + size > u.size ||
        pieces.has(path)
      )
        throw Error();
      if ((await fileHash(u.path, start, start + size - 1)) !== sha256) throw Error();
      const text = /\.(html|css|m?js|json|svg)$/i.test(path) ? await part(u.path, start, size) : undefined;
      pieces.set(path, { path, size, sha256, text, start });
      start += size;
    }
    if (start !== u.size) throw Error();
    return { pieces, bundle: inspectBundle([...pieces.values()], true) };
  } finally {
    u.unlock();
  }
}
export async function prepareBundle(
  db: Db,
  config: Config | undefined,
  id: string,
  owner: string,
  content: Content,
  input: unknown,
) {
  if (!config) throw new InvalidBundle('体验隔离未启用');
  const app = input as { files: unknown; sha256: string; upload?: string };
  let bundle, pieces: Map<string, Piece> | undefined;
  try {
    if (config.sandbox && app.upload)
      ({ pieces, bundle } = await staged(config.root, owner, app.upload, app.files));
    else bundle = inspectBundle(app.files);
    if (config.sandbox) {
      if (sandboxReport(bundle.contents).blockers.length) throw Error();
      for (const [name, bytes] of bundle.contents) {
        if (!/\.(?:png|jpe?g|webp|gif|mp3|mp4)$/i.test(name)) continue;
        const item = pieces?.get(name);
        let prefix: Buffer = bytes;
        if (item) {
          const read = completed(config.root, owner, 'static', app.upload!);
          try {
            prefix = await part(read.path, item.start, Math.min(16, item.size));
          } finally {
            read.unlock();
          }
        }
        const ext = name.split('.').pop()!.toLowerCase();
        const ok =
          ext === 'png'
            ? prefix.subarray(0, 8).toString('hex') === '89504e470d0a1a0a'
            : ext === 'gif'
              ? /^GIF8[79]a/.test(prefix.toString())
              : ext === 'webp'
                ? prefix.subarray(0, 4).toString() === 'RIFF' && prefix.subarray(8, 12).toString() === 'WEBP'
                : ext === 'mp4'
                  ? prefix.subarray(4, 8).toString() === 'ftyp'
                  : ext === 'mp3'
                    ? prefix.subarray(0, 3).toString() === 'ID3' ||
                      (prefix[0] === 255 && (prefix[1] & 224) === 224)
                    : prefix.subarray(0, 3).toString('hex') === 'ffd8ff';
        if (!ok) throw Error();
      }
    }
  } catch {
    throw new InvalidBundle('请检查包格式、依赖及声明');
  }
  const { contents, bytes, sha256, schema } = bundle;
  if (app.sha256 !== sha256) throw new InvalidBundle('包摘要不一致');
  if (schema) requireApproval(config, id, sha256);
  const code = (
    await db.query<{ code: string }>('SELECT user_code AS code FROM users WHERE id=$1', [owner])
  ).rows[0].code;
  const slug =
    content.title
      .split('|')
      .at(-1)
      ?.trim()
      .replace(/[^a-zA-Z0-9_-]+/g, '-')
      .slice(0, 48) || 'app';
  const prior = (
    await db.query<{ path: string }>(
      "SELECT content->'experience'->>'path' AS path FROM asset_revisions WHERE asset_id=$1 AND content->'experience'->>'path' IS NOT NULL ORDER BY created_at LIMIT 1",
      [id],
    )
  ).rows[0];
  if(!prior?.path&&!code)throw new InvalidBundle('请先设置用户名再添加体验包。');
  const path = prior?.path ?? '/APP/' + code + '/' + (schema && privatePg() ? 'app' : slug) + '-' + id + '/';
  let fields: Declaration | undefined;
  if (schema && privatePg()) {
    await registered(config.root,id,sha256,path,schema.collections);
  } else if (schema) {
    fields = (await db.query<{ fields: Declaration }>(
      'SELECT fields FROM ice_apps.registry WHERE asset=$1 FOR UPDATE', [id],
    )).rows[0]?.fields ?? {};
    for (const [name, columns] of Object.entries(schema.collections as Declaration)) {
      const target = (fields[name] ??= {});
      for (const [key, type] of Object.entries(columns)) {
        if (target[key] && target[key] !== type) throw new InvalidBundle('不允许修改已登记字段类型');
        target[key] = type;
      }
    }
    if (Object.keys(fields).length > 64 || Object.values(fields).some((v) => Object.keys(v).length > 64))
      throw new InvalidBundle('累计声明超过上限');
  }
  content.experience = { path, sha256, bytes, files: contents.size, data: schema ? 'postgres' : 'static' };
  // Only materialize after validation, duplicate review and explicit consent.
  return async () => {
    if (schema && privatePg()) {
      requireApproval(config,id,sha256);
      await registered(config.root,id,sha256,path,schema.collections);
    }
    if (fields) {
      requireApproval(config, id, sha256);
      await db.query('INSERT INTO ice_apps.registry(asset,path) VALUES($1,$2) ON CONFLICT(asset) DO NOTHING', [id, path]);
      await db.query('UPDATE ice_apps.registry SET fields=$2 WHERE asset=$1', [id, JSON.stringify(fields)]);
      await db.query('SELECT ice_apps.provision($1)', [id]);
    }
    const incoming = pieces ? completed(config.root, owner, 'static', app.upload!) : undefined;
    let release: (() => void) | undefined;
    try {
      if (config.sandbox) {
        try {
          if (!incoming) release = await reserve(config.root, 'static', bytes + 6 * 1024 * 1024);
          await checkHeadroom(config.root);
        } catch {
          throw new InvalidBundle('体验存储空间不足或忙，请核对当前版本');
        }
      }
      if (privatePg()) {
        // Reject pathological directory fan-out before allocating the stage.
        const dirs = new Set<string>();
        for (const name of contents.keys()) {
          const parts = name.split('/');
          while (parts.pop() && parts.length) dirs.add(parts.join('/'));
        }
        if ((dirs.size + contents.size + 2) * 4096 + 160 * 1024 > 6 * 1024 * 1024)
          throw new InvalidBundle('目录及清单开销超出预留。');
      }
      const manifest: Manifest = {};
      const parent = join(config.root, id);
      await mkdir(parent, { recursive: true, mode: config.sandbox ? 0o700 : 0o750 });
      const stage = await mkdtemp(join(parent, '.pending-'));
      try {
        for (const [name, value] of contents) {
          const item = pieces?.get(name);
          manifest[name] = item?.sha256 ?? checksum(value);
          privateHost(config.root);
          writeLease();
          await mkdir(join(stage, name, '..'), { recursive: true, mode: config.sandbox ? 0o700 : 0o750 });
          if (item && incoming) await copyRange(incoming.path, join(stage, name), item.start, item.size);
          else await writeFile(join(stage, name), value, { flag: 'wx', mode: config.sandbox ? 0o600 : 0o640 });
        }
        writeLease();
        await writeFile(join(stage, '.manifest'), JSON.stringify(manifest), { flag: 'wx', mode: 0o600 });
        if (config.sandbox) {
          for (const name of [...Object.keys(manifest), '.manifest']) {
            await durable(join(stage, name));
            await durable(join(stage, name, '..'));
          }
          await durable(stage);
          try {
            await checkStaged(config.root, stage, bytes);
          } catch {
            throw new InvalidBundle('私卷实占、可用空间或文件数超限，未切换版本');
          }
        }
        writeLease();
        await chmod(stage, config.sandbox ? 0o700 : 0o750);
        try {
          privateHost(config.root);
          writeLease();
          await rename(stage, join(parent, sha256));
        } catch (e) {
          if (!['EEXIST', 'ENOTEMPTY'].includes((e as NodeJS.ErrnoException).code ?? '')) throw e;
        }
        if (config.sandbox) {
          await durable(parent);
          await durable(config.root);
        }
        await verify(config.root, id, sha256, await readManifest(config.root, id, sha256));
        if (privatePg()) {
          await checkPool(config.root);
          if (schema) await registered(config.root,id,sha256,path,schema.collections);
        }
        writeLease();
      } finally {
        privateHost(config.root);
        await rm(stage, { recursive: true, force: true });
      }
    } catch (error) {
      if (error instanceof InvalidBundle || !process.env.ICE_APP_STORAGE) throw error;
      throw new InvalidBundle('托管写入已暂停或存储异常，请核对版本。');
    } finally {
      release?.();
      await incoming?.close();
    }
  };
}

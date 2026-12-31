import { dirname, join } from 'node:path';
import { mkdir, open, readFile, rename, rm, stat, statfs, writeFile } from 'node:fs/promises';
import { inspectBundle, sandboxReport } from '../assets/experience-validate.js';
import { copyRange, durable, fileHash, chunk, MiB } from '../assets/sandbox-storage.js';
import { verify, readManifest } from '../assets/experience-package.js';
import { plan } from '../assets/sandbox-routes.js';
import { validateManifest } from './manifest.js';
import { canonical, check, Denied, root, sha, type Tx } from './core.js';
export const stage = (op: string) => join(root(), 'staging', op);
export const packages = () => join(root(), 'packages');
export function metadata(spec: any) {
  try {
    const m = validateManifest(spec.manifest);
    check(Buffer.byteLength(canonical(m)) <= 262144 && sha(canonical(m)) === spec.manifest_sha256);
    const files = spec.files.map((f: any) => ({
      ...f,
      text: Buffer.from(f.path === 'index.html' ? '<html>' : /\.json$/i.test(f.path) ? '{}' : ''),
    }));
    const bundle = inspectBundle(files, true);
    check(
      !bundle.schema &&
        bundle.sha256 === spec.bundle_sha256 &&
        bundle.bytes === spec.bytes &&
        !sandboxReport(bundle.contents).blockers.length,
    );
  } catch {
    throw new Denied('INVALID_MANIFEST');
  }
}
export async function capacity(c: Tx) {
  const row = (
    await c.query(
      `SELECT coalesce(sum((spec->>'bytes')::bigint),0) used FROM direct_operations WHERE result IS NULL OR result->>'state' IN ('published','preview')`,
    )
  ).rows[0];
  const disk = await statfs(root());
  return Math.max(
    0,
    Math.min(512 * MiB - Number(row.used), Math.floor((disk.bavail * disk.bsize - 256 * MiB) / 2)),
  );
}
export async function append(file: string, r: any, total: number, received: number) {
  const b = Buffer.from(r.data, 'base64');
  check(
    b.toString('base64') === r.data &&
      sha(b) === r.sha256 &&
      b.length > 0 &&
      b.length === Math.min(chunk, total - r.offset) &&
      r.offset % chunk === 0 &&
      r.offset >= 0 &&
      r.offset <= received,
  );
  if (r.offset < received) {
    check((await fileHash(file, r.offset, r.offset + b.length - 1)) === r.sha256, 'OPERATION_CONFLICT', 409);
    return received;
  }
  await mkdir(dirname(file), { recursive: true, mode: 0o700 });
  const stream = await open(file, received ? 'r+' : 'w', 0o600);
  try {
    await stream.truncate(received);
    check((await stream.write(b, 0, b.length, received)).bytesWritten === b.length);
    await stream.sync();
  } finally {
    await stream.close();
  }
  return received + b.length;
}
export async function freeze(id: string, op: string, spec: any, reuse: boolean) {
  const sha256 = spec.bundle_sha256,
    dir = join(packages(), id, sha256),
    temp = stage(op) + '-package';
  if (!reuse && !(await stat(dir).catch(() => null))) {
    await rm(temp, { recursive: true, force: true });
    await mkdir(temp, { recursive: true, mode: 0o700 });
    try {
      let start = 0;
      const pieces = [];
      for (const f of spec.files) {
        const target = join(temp, f.path);
        await mkdir(dirname(target), { recursive: true, mode: 0o700 });
        await copyRange(stage(op), target, start, f.size);
        start += f.size;
        check((await fileHash(target)) === f.sha256, 'INVALID_MANIFEST');
        pieces.push({
          ...f,
          text: /\.(html|m?js|json|css)$/i.test(f.path) ? await readFile(target) : undefined,
        });
      }
      try {
        const bundle = inspectBundle(pieces, true);
        check(!sandboxReport(bundle.contents).blockers.length);
        plan(
          bundle.contents.get('index.html')!.toString(),
          Object.fromEntries(pieces.map((f) => [f.path, f.sha256])),
        );
      } catch {
        throw new Denied('INVALID_MANIFEST');
      }
      await writeFile(
        join(temp, '.manifest'),
        JSON.stringify(Object.fromEntries(pieces.map((f) => [f.path, f.sha256]))),
        { mode: 0o600, flush: true },
      );
      await mkdir(dirname(dir), { recursive: true, mode: 0o700 });
      await rename(temp, dir);
      await durable(dirname(dir));
    } finally {
      await rm(temp, { recursive: true, force: true });
    }
  }
  await verify(packages(), id, sha256, await readManifest(packages(), id, sha256));
}

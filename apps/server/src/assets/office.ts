import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { chmod, lstat, mkdir, mkdtemp, open, readdir, rename, rmdir, unlink, writeFile } from 'node:fs/promises';
import { extname, join, resolve } from 'node:path';
import type { Attachment } from './model.js';

export const officeExtensions = ['ppt', 'pptx', 'doc', 'docx', 'xls', 'xlsx'] as const;
type Extension = typeof officeExtensions[number];
const mainParts = { pptx: 'ppt/presentation.xml', docx: 'word/document.xml', xlsx: 'xl/workbook.xml' } as const;
const oleSignature = Buffer.from('d0cf11e0a1b11ae1', 'hex');
import {maxFileBytes as maxSource,MiB} from './file-limits.js';
const maxUnpacked = 64 * 1024 * 1024;
const maxPdf = 25 * 1024 * 1024;
const maxEntries = 4096;
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

function extensionOf(name: string): Extension | undefined {
  const extension = extname(name).slice(1).toLowerCase();
  return officeExtensions.find(allowed => allowed === extension);
}

function safeName(encoded: Buffer, utf8: boolean): string | undefined {
  if (!utf8 && encoded.some(byte => byte > 0x7f)) return;
  const name = decoder.decode(encoded);
  if (!name || /[\\:\u0000-\u001f\u007f]/u.test(name) || /%(?:2f|5c|25|3a|0[0-9a-f]|1[0-9a-f]|7f)/iu.test(name)) return;
  const segments = name.replace(/\/$/, '').split('/').map(segment => decodeURIComponent(segment).normalize('NFC').toLowerCase());
  if (segments.some(segment => !segment || segment === '.' || segment === '..' || /[. ]$/.test(segment))) return;
  if (segments.some(segment => /^(?:vbaproject(?:\.\w+)?|vbadata\.xml|_vba_project.*|(?:intl)?macrosheets|dialogsheets|activex)$/.test(segment))) return;
  return name;
}

function safeExtras(bytes: Buffer, start: number, length: number): boolean {
  const end = start + length;
  while (start < end) {
    if (start + 4 > end) return false;
    const field = bytes.readUInt16LE(start);
    // ZIP64, extended language data and alternate Unicode paths can change how
    // other readers interpret the sizes or path that we validated.
    if (field === 0x0001 || field === 0x0008 || field === 0x7075 || field === 0x9901) return false;
    start += 4 + bytes.readUInt16LE(start + 2);
  }
  return start === end;
}

// Central-directory sizes and offsets are untrusted. Cross-check each local
// header and its byte range without inflating data or using any archive paths.
type Part = { data: Buffer; method: number; size: number; crc: number };
export function presentationParts(bytes: Buffer) {
  const parts = new Map<string, Part>();
  return validPackage(bytes, mainParts.pptx, parts) ? parts : undefined;
}
function validPackage(bytes: Buffer, required: string, parts?: Map<string, Part>): boolean {
  let end = -1;
  for (let offset = bytes.length - 22; offset >= Math.max(0, bytes.length - 22 - 0xffff); offset--) {
    if (bytes.readUInt32LE(offset) === 0x06054b50 && offset + 22 + bytes.readUInt16LE(offset + 20) === bytes.length) {
      end = offset;
      break;
    }
  }
  if (end === -1 || bytes.readUInt32LE(end + 4) !== 0) return false;
  const entries = bytes.readUInt16LE(end + 10);
  const start = bytes.readUInt32LE(end + 16);
  if (!entries || entries > maxEntries || entries !== bytes.readUInt16LE(end + 8) || start + bytes.readUInt32LE(end + 12) !== end) return false;

  const seen = new Set<string>();
  const ranges: [number, number][] = [];
  let offset = start, unpacked = 0, hasTypes = false, hasMain = false;
  for (let index = 0; index < entries; index++) {
    if (offset + 46 > end || bytes.readUInt32LE(offset) !== 0x02014b50) return false;
    const flags = bytes.readUInt16LE(offset + 8), method = bytes.readUInt16LE(offset + 10);
    const crc = bytes.readUInt32LE(offset + 16), packed = bytes.readUInt32LE(offset + 20), size = bytes.readUInt32LE(offset + 24);
    const nameSize = bytes.readUInt16LE(offset + 28), extras = bytes.readUInt16LE(offset + 30), comment = bytes.readUInt16LE(offset + 32);
    const local = bytes.readUInt32LE(offset + 42);
    const next = offset + 46 + nameSize + extras + comment;
    const mode = (bytes.readUInt32LE(offset + 38) >>> 16) & 0xf000;
    unpacked += size;
    if (!nameSize || next > end || local + 30 > start || unpacked > Math.max(maxUnpacked,bytes.length+32*MiB) || bytes.readUInt16LE(offset + 34) !== 0) return false;
    // Allow UTF-8, data descriptors and the deflate level hints, not encrypted,
    // ZIP64, patched, or other unsupported representations.
    if ((method !== 0 && method !== 8) || flags & ~(method === 8 ? 0x80e : 0x808) || (method === 0 && packed !== size)) return false;
    if (mode !== 0 && mode !== 0x8000 && mode !== 0x4000) return false;
    const encoded = bytes.subarray(offset + 46, offset + 46 + nameSize);
    if (!safeExtras(bytes, offset + 46 + nameSize, extras)) return false;
    const name = safeName(encoded, Boolean(flags & 0x800));
    if (!name) return false;
    const folded = decodeURIComponent(name.replace(/\/$/, '')).normalize('NFC').toLowerCase();
    if (seen.has(folded)) return false;
    seen.add(folded);
    if (name.endsWith('/') && size !== 0 || mode === 0x4000 && !name.endsWith('/')) return false;
    if (bytes.readUInt32LE(local) !== 0x04034b50 || bytes.readUInt16LE(local + 6) !== flags ||
        bytes.readUInt16LE(local + 8) !== method || bytes.readUInt16LE(local + 26) !== nameSize) return false;
    const localName = local + 30;
    const localExtras = bytes.readUInt16LE(local + 28);
    const data = localName + nameSize + localExtras;
    let finish = data + packed;
    if (finish > start || !bytes.subarray(localName, localName + nameSize).equals(encoded)) return false;
    if (!safeExtras(bytes, localName + nameSize, localExtras)) return false;
    if (flags & 0x8) {
      for (const [position, value] of [[14, crc], [18, packed], [22, size]]) {
        const localValue = bytes.readUInt32LE(local + position);
        if (localValue !== 0 && localValue !== value) return false;
      }
      if (finish + 4 <= start && bytes.readUInt32LE(finish) === 0x08074b50) finish += 4;
      if (finish + 12 > start || bytes.readUInt32LE(finish) !== crc ||
          bytes.readUInt32LE(finish + 4) !== packed || bytes.readUInt32LE(finish + 8) !== size) return false;
      finish += 12;
    } else if (bytes.readUInt32LE(local + 14) !== crc ||
        bytes.readUInt32LE(local + 18) !== packed || bytes.readUInt32LE(local + 22) !== size) return false;
    parts?.set(name, { data: bytes.subarray(data, data + packed), method, size, crc });
    ranges.push([local, finish]);
    hasTypes ||= name === '[Content_Types].xml' && size > 0;
    hasMain ||= name === required && size > 0;
    offset = next;
  }
  ranges.sort(([a], [b]) => a - b);
  let covered = 0;
  for (const [start, finish] of ranges) {
    if (start !== covered) return false;
    covered = finish;
  }
  return offset === end && covered === start && hasTypes && hasMain;
}

export function officeUploadAllowed(name: string, bytes: Buffer): boolean {
  const extension = extensionOf(name);
  if (!extension || !bytes.length || bytes.length > maxSource) return false;
  if (extension === 'ppt' || extension === 'doc' || extension === 'xls') {
    return bytes.length >= 512 && bytes.subarray(0, oleSignature.length).equals(oleSignature);
  }
  try {
    return validPackage(bytes, mainParts[extension]);
  } catch {
    // Invalid part-name encodings and malformed archives must fail closed.
    return false;
  }
}

type Preview = { state: 'pending' | 'ready' | 'failed'; path?: string; message?: string };
const hashName = /^[0-9a-f]{64}$/;
const pendingTimeout = 5 * 60_000;
const maxPending = 2;
const maxCached = 64;
const unavailable = '暂时无法生成预览，请下载原件查看。';
const timedOut = '预览生成超时，请下载原件查看。';
const busy = '预览队列已满，请稍后重试或下载原件查看。';
const failed = (message = unavailable): Preview => ({ state: 'failed', message });
const pending: Preview = { state: 'pending' };
// The app is a single Node service. Serialize admissions even if multiple
// cache objects exist; a directory rename is the on-disk publication point.
const admissions = new Map<string, Promise<void>>();
const jobEntries = new Set(['result.pdf', 'error', ...officeExtensions.map(extension => 'input.' + extension)]);

function errno(error: unknown, ...codes: string[]): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && codes.includes(String(error.code));
}

async function existing(path: string) {
  try {
    return await lstat(path);
  } catch (error) {
    if (!errno(error, 'ENOENT')) throw error;
  }
}

async function validPdf(path: string): Promise<boolean> {
  let handle;
  try {
    // O_NONBLOCK also prevents an unexpected FIFO from tying up an app thread.
    handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const info = await handle.stat();
    if (!info.isFile() || info.size < 5 || info.size > maxPdf) return false;
    const signature = Buffer.alloc(5);
    const { bytesRead } = await handle.read(signature, 0, 5, 0);
    return bytesRead === 5 && signature.toString('ascii') === '%PDF-';
  } catch (error) {
    if (!errno(error, 'ENOENT', 'ELOOP', 'ENXIO')) throw error;
    return false;
  } finally {
    await handle?.close();
  }
}

export class OfficePreviewCache {
  private readonly dir: string;
  constructor(dir: string) {
    this.dir = resolve(dir);
  }

  async ensure(file: Attachment, bytes: Buffer, retryError = false): Promise<Preview> {
    const previous = admissions.get(this.dir);
    let release!: () => void;
    const queued = new Promise<void>(done => { release = done; });
    admissions.set(this.dir, queued);
    try {
      await previous;
      return await this.ensureSerial(file, bytes, retryError);
    } catch {
      return failed();
    } finally {
      release();
      if (admissions.get(this.dir) === queued) admissions.delete(this.dir);
    }
  }

  private async ensureSerial(file: Attachment, bytes: Buffer, retryError: boolean): Promise<Preview> {
    const extension = extensionOf(file.name);
    if (!extension || !bytes.length || bytes.length > maxSource || file.size !== bytes.length) return failed();
    const hash = createHash('sha256').update(bytes).digest('hex');
    const job = join(this.dir, hash);
    await mkdir(this.dir, { recursive: true, mode: 0o2750 });
    if (!(await existing(this.dir))?.isDirectory()) return failed();
    const entry = await existing(job);
    if (entry) {
      if (!entry.isDirectory()) return failed();
      const marker = await existing(join(job, 'pending'));
      if (marker) return marker.isFile() && Date.now() - marker.mtimeMs < pendingTimeout ? pending : failed(timedOut);
      const path = join(job, 'result.pdf');
      const error = await existing(join(job, 'error'));
      if (!retryError || !error?.isFile() || Date.now() - error.mtimeMs < 60_000) {
        const result: Preview = !error && await validPdf(path) ? { state: 'ready', path } : failed();
        await this.prune(hash, false);
        return result;
      }
      // Only the author-triggered index operation may replace a terminal
      // failure. Never remove a pending job or an unexpected cache entry.
      const entries = await readdir(job);
      if (entries.length !== 1 || entries[0] !== 'error' || !officeUploadAllowed(file.name, bytes)) return failed();
      await unlink(join(job, 'error'));
      await rmdir(job);
    }
    if (!officeUploadAllowed(file.name, bytes)) return failed();
    if (await this.prune(hash, true) >= maxPending) return failed(busy);

    const staging = await mkdtemp(join(this.dir, '.job-'));
    const input = 'input.' + extension;
    try {
      await chmod(staging, 0o2770);
      // Explicit chmod overrides the application's restrictive umask.
      for (const [name, data] of [[input, bytes], ['pending', '']] as const) {
        const path = join(staging, name);
        await writeFile(path, data, { flag: 'wx', mode: 0o640 });
        await chmod(path, 0o640);
      }
      await rename(staging, job);
      return pending;
    } finally {
      for (const name of [input, 'pending']) {
        await unlink(join(staging, name)).catch(error => { if (!errno(error, 'ENOENT')) throw error; });
      }
      await rmdir(staging).catch(error => { if (!errno(error, 'ENOENT')) throw error; });
    }
  }

  private async prune(except: string, admitting: boolean): Promise<number> {
    let waiting = 0;
    const terminal: { name: string; age: number }[] = [];
    for (const entry of await readdir(this.dir, { withFileTypes: true })) {
      if (!entry.isDirectory() || !hashName.test(entry.name)) continue;
      const job = join(this.dir, entry.name);
      if (await existing(join(job, 'pending'))) {
        waiting++;
        continue;
      }
      const result = await existing(join(job, 'result.pdf'));
      const error = await existing(join(job, 'error'));
      if (result || error) terminal.push({ name: entry.name, age: (result ?? error)!.mtimeMs });
    }
    const slots = maxCached - Math.min(waiting + (admitting ? 1 : 0), maxPending);
    let excess = terminal.length - slots;
    terminal.sort((a, b) => a.age - b.age);
    for (const { name } of terminal) {
      if (excess <= 0) break;
      if (name === except) continue;
      const job = join(this.dir, name);
      const entries = await readdir(job, { withFileTypes: true });
      // Never follow links or remove unexpected files/directories. Pending is
      // not on the allowlist, including if a marker appeared after the scan.
      if (entries.some(entry => !jobEntries.has(entry.name) || !entry.isFile())) continue;
      for (const entry of entries) await unlink(join(job, entry.name));
      await rmdir(job);
      excess--;
    }
    return waiting;
  }
}

import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Attachment } from '../assets/model.js';
import { OfficePreviewCache, officeExtensions } from '../assets/office.js';

type Extraction = { state: 'ready'; text: string; truncated: boolean } |
  { state: 'pending' | 'unsupported' | 'failed' };
const failed = { state: 'failed' } as const;
const maxText = 60_000;

// V8 heap limits alone don't cover ArrayBuffers or native decompression.
// Never fall back to launching an unrestricted parser if prlimit is missing.
const MiB = 1024 * 1024;
const pdfCommand = process.platform === 'linux'
  ? ['/usr/bin/prlimit', '--as=' + 896 * MiB, '--data=' + 224 * MiB, '--core=0', '--', process.execPath]
  : [process.execPath];

function bounded(text: string, truncated = false): Extraction {
  truncated ||= text.length > maxText;
  // PostgreSQL text cannot contain NUL or a lone surrogate at the cutoff.
  text = text.slice(0, maxText).replaceAll('\0', ' ').replace(/[\uD800-\uDFFF]/gu, '');
  return text.trim() ? { state: 'ready', text, truncated } : failed;
}

type Selected = {page:number;text:string;truncated:boolean};
function readPdf(bytes: Buffer): Promise<Extraction>;
function readPdf(bytes: Buffer, selection:number[]|'all'): Promise<Selected[]|typeof failed>;
function readPdf(bytes: Buffer, selection?:number[]|'all'): Promise<Extraction|Selected[]> {
  return new Promise(resolve => {
    const budget = selection === 'all' ? 240_000 : maxText;
    const pdfReader=fileURLToPath(new URL(selection?'./material-pdf.js':'./extract-pdf.mjs',import.meta.url));
    const [command, ...args] = pdfCommand;
    const child = execFile(command, [
      ...args, '--jitless', '--disable-wasm-trap-handler', '--v8-pool-size=1',
      '--permission', '--allow-fs-read=' + pdfReader, '--disable-sigusr1',
      '--disallow-code-generation-from-strings', '--max-old-space-size=96',
      pdfReader, String(budget), ...(selection ? [JSON.stringify(selection)] : []),
    ], {
      // Keep thread stacks and libc arena reservations small within RLIMIT_AS.
      env: { MALLOC_ARENA_MAX: '1', UV_THREADPOOL_SIZE: '1' },
      timeout: selection === 'all' ? 30_000 : 8_000, killSignal: 'SIGKILL', maxBuffer: 6 * budget + (selection ? 32768 : 1024),
    }, (error, stdout) => {
      if (error) return resolve(failed);
      try {
        const result = JSON.parse(stdout);
        if(selection)return resolve(Array.isArray(result)&&(selection==='all'?result.length<=500:result.length===selection.length)&&
          result.every((row,i)=>row.page===(selection==='all'?i+1:selection[i])&&typeof row.text==='string'&&typeof row.truncated==='boolean')?result:failed);
        resolve(typeof result.text === 'string' && typeof result.truncated === 'boolean'
          ? bounded(result.text, result.truncated) : failed);
      } catch {
        resolve(failed);
      }
    });
    // Early exit (e.g. a missing bundle) can close the pipe before the write.
    child.stdin!.on('error', () => child.kill('SIGKILL'));
    child.stdin!.end(bytes);
  });
}

async function readPreview(path: string): Promise<Extraction> {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  let bytes: Buffer;
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size < 5 || info.size > 25 * MiB) return failed;
    bytes = Buffer.alloc(info.size);
    if ((await handle.read(bytes)).bytesRead !== info.size) return failed;
  } finally {
    await handle.close();
  }
  return readPdf(bytes);
}

export async function extractText(file: Attachment, bytes: Buffer, officeDir?: string): Promise<Extraction> {
  try {
    if (!bytes.length || bytes.length !== file.size || bytes.length > 5 * MiB) return failed;
    if (file.sha256 !== undefined && createHash('sha256').update(bytes).digest('hex') !== file.sha256) return failed;
    const extension = extname(file.name).slice(1).toLowerCase();
    if (['txt', 'md', 'json'].includes(extension)) {
      return bounded(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    }
    if (extension === 'pdf') return await readPdf(bytes);
    if (!officeExtensions.some(allowed => extension === allowed)) return { state: 'unsupported' };
    if (!officeDir) return failed;
    const result = await new OfficePreviewCache(officeDir).ensure(file, bytes, true);
    if (result.state === 'pending') return { state: 'pending' };
    if (result.state !== 'ready' || !result.path) return failed;
    return await readPreview(result.path);
  } catch {
    return failed;
  }
}

export function selectedPdf(bytes:Buffer, pages:number[]|'all'){
  return readPdf(bytes,pages);
}

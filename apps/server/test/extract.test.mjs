import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { channel } from 'node:diagnostics_channel';
import { mkdtemp, rm, utimes, truncate, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { extractText } from '../dist/knowledge/extract.js';

const attachment = (name, bytes) => ({
  id: 'sample', name, size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'),
});
const extract = (name, bytes) => extractText(attachment(name, bytes), bytes);

test('plain text, Markdown and JSON are decoded as UTF-8 without a BOM', async () => {
  const text = '{"内容":"# 笔记"}';
  const bytes = Buffer.from('\ufeff' + text);
  for (const name of ['note.TXT', 'note.md', 'note.json']) {
    const file = attachment(name, bytes);
    if (name === 'note.md') delete file.sha256;
    assert.deepEqual(await extractText(file, bytes), { state: 'ready', text, truncated: false });
  }
});

test('empty, corrupt and mismatched contents fail without returning any text', async () => {
  for (const bytes of [Buffer.alloc(0), Buffer.from(' \t\n'), Buffer.from([0xff, 0xfe])]) {
    assert.deepEqual(await extract('note.txt', bytes), { state: 'failed' });
  }
  const bytes = Buffer.from('first');
  const file = attachment('note.txt', bytes);
  assert.deepEqual(await extractText({ ...file, size: 3 }, bytes), { state: 'failed' });
  assert.deepEqual(await extractText(file, Buffer.from('other')), { state: 'failed' });
});

test('5 MiB input and 60,000 output limits are inclusive; truncation preserves Unicode', async () => {
  const bytes = Buffer.alloc(5 * 1024 * 1024 + 1, 'x');
  assert.deepEqual(await extract('limit.txt', bytes), { state: 'failed' });
  const text = 'x'.repeat(60_000);
  assert.deepEqual(await extract('limit.txt', bytes.subarray(1)), { state: 'ready', text, truncated: true });
  assert.deepEqual(await extract('limit.txt', Buffer.from(text)), { state: 'ready', text, truncated: false });
  const unicode = text.slice(1) + '🌊';
  assert.deepEqual(await extract('limit.txt', Buffer.from(unicode)), {
    state: 'ready', text: text.slice(1), truncated: true,
  });
});

test('archives and images are not indexed', async () => {
  for (const name of ['archive.zip', 'image.jpg', 'image.png']) {
    assert.deepEqual(await extract(name, Buffer.from('not searchable')), { state: 'unsupported' });
  }
});

// An ASCII PDF with real pages, text operators and a cross-reference table.
function pdf(lines) {
  const kids = lines.map((_, i) => (4 + 2 * i) + ' 0 R');
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count ' + lines.length + ' /Kids [' + kids.join(' ') + '] >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  for (const line of lines) {
    // PDF.js clips off-page glyphs; fit even the boundary case on the page.
    const fontSize = Math.min(12, 500 / line.length).toFixed(4);
    const stream = 'BT /F1 ' + fontSize + ' Tf 40 700 Td (' + line + ') Tj ET\n';
    objects.push('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] ' +
      '/Resources << /Font << /F1 3 0 R >> >> /Contents ' + (objects.length + 2) + ' 0 R >>');
    objects.push('<< /Length ' + stream.length + ' >>\nstream\n' + stream + 'endstream');
  }
  let data = '%PDF-1.4\n';
  let table = 'xref\n0 ' + (objects.length + 1) + '\n0000000000 65535 f \n';
  for (const [i, object] of objects.entries()) {
    table += data.length.toString().padStart(10, '0') + ' 00000 n \n';
    data += (i + 1) + ' 0 obj\n' + object + '\nendobj\n';
  }
  return Buffer.from(data + table + 'trailer\n<< /Size ' + (objects.length + 1) +
    ' /Root 1 0 R >>\nstartxref\n' + data.length + '\n%%EOF\n');
}

test('PDF extraction returns only page text and stops at page 60', async () => {
  const pages = Array.from({ length: 60 }, (_, i) => 'Page ' + (i + 1));
  const text = pages.join('\n');
  assert.deepEqual(await extract('book.pdf', pdf(pages)), { state: 'ready', text, truncated: false });
  assert.deepEqual(await extract('book.PDF', pdf([...pages, 'excluded'])), { state: 'ready', text, truncated: true });
});

test('PDF extraction limits long pages and fails cleanly on missing or corrupt text', async () => {
  const long = await extract('book.pdf', pdf(['a'.repeat(60_001)]));
  assert.equal(long.state, 'ready');
  assert.equal(long.truncated, true);
  assert.equal(long.text.length, 60_000);
  for (const bytes of [pdf(['']), Buffer.from('%PDF-1.7\ncorrupt\n%%EOF')]) {
    assert.deepEqual(await extract('book.pdf', bytes), { state: 'failed' });
  }
});

test('a killed PDF subprocess fails closed and the next request still succeeds', async () => {
  // Interrupt the real child while the parent may still be writing to stdin.
  const children = channel('child_process');
  let worker;
  const interrupt = ({ process: child }) => {
    child.once('spawn', () => {
      if (!child.spawnargs.some(arg => arg.endsWith('extract-pdf.mjs'))) return;
      worker = child;
      child.kill('SIGKILL');
    });
  };
  children.subscribe(interrupt);
  try {
    assert.deepEqual(await extract('book.pdf', Buffer.alloc(5 * 1024 * 1024)), { state: 'failed' });
  } finally {
    children.unsubscribe(interrupt);
  }
  assert.equal(worker.signalCode, 'SIGKILL');
  assert.ok(worker.spawnargs.includes('--jitless'));
  if (process.platform === 'linux') {
    assert.equal(worker.spawnfile, '/usr/bin/prlimit');
    assert.ok(worker.spawnargs.includes('--as=' + 896 * 1024 * 1024));
    assert.ok(worker.spawnargs.includes('--data=' + 224 * 1024 * 1024));
    assert.ok(worker.spawnargs.includes('--core=0'));
  }
  assert.deepEqual(await extract('retry.pdf', pdf(['Recovered'])), {
    state: 'ready', text: 'Recovered', truncated: false,
  });
});

test('Office extraction queues once, then reads only a bounded ready preview', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'extract-preview-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const bytes = Buffer.alloc(512);
  bytes.write('d0cf11e0a1b11ae1', 'hex');
  const file = attachment('slides.ppt', bytes);
  const job = join(dir, file.sha256);
  const result = join(job, 'result.pdf');
  assert.deepEqual(await extractText(file, bytes), { state: 'failed' });
  assert.deepEqual(await extractText(file, bytes, dir), { state: 'pending' });
  await writeFile(result, pdf(['Preview text']));
  assert.deepEqual(await extractText(file, bytes, dir), { state: 'pending' });
  await unlink(join(job, 'pending'));
  assert.deepEqual(await extractText(file, bytes, dir), { state: 'ready', text: 'Preview text', truncated: false });
  await truncate(result, 25 * 1024 * 1024 + 1);
  assert.deepEqual(await extractText(file, bytes, dir), { state: 'failed' });
});
test('explicit Office retry requeues only a cooled-down terminal error',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'knowledge-retry-'));
 t.after(()=>rm(dir,{recursive:true,force:true}));
 const bytes=Buffer.alloc(512);bytes.write('d0cf11e0a1b11ae1','hex');
 const f=attachment('retry.doc',bytes),job=join(dir,f.sha256);
 const error=join(job,'error');
 assert.equal((await extractText(f,bytes,dir)).state,'pending');
 await unlink(join(job,'input.doc'));
 await writeFile(error,'conversion failed');
 await unlink(join(job,'pending'));
 assert.equal((await extractText(f,bytes,dir)).state,'failed');
 await utimes(error,1,1);
 assert.equal((await extractText(f,bytes,dir)).state,'pending');
 assert.equal((await extractText(f,bytes,dir)).state,'pending');
});

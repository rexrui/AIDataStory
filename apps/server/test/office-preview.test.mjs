import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, symlink, truncate, unlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { crc32, deflateRawSync } from 'node:zlib';

const moduleUrl = new URL('../dist/assets/office.js', import.meta.url);
const office = await import(moduleUrl).catch(error => {
  if (error.code === 'ERR_MODULE_NOT_FOUND' && error.url === moduleUrl.href) return {};
  throw error;
});
const names = { docx: 'word/document.xml', pptx: 'ppt/presentation.xml', xlsx: 'xl/workbook.xml' };
const types = { docx: 'wordprocessingml.document', pptx: 'presentationml.presentation', xlsx: 'spreadsheetml.sheet' };
const mainXml = {
  docx: '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body/></w:document>',
  pptx: '<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:sldSz cx="9144000" cy="6858000"/></p:presentation>',
  xlsx: '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheets/></workbook>',
};

// Small but actual ZIP records, with local headers, checksums, compressed data and a central directory.
function zip(entries) {
  const locals = [], records = [];
  let offset = 0;
  for (const [entry, content, extra = Buffer.alloc(0)] of entries) {
    const name = Buffer.from(entry), body = Buffer.from(content), compressed = deflateRawSync(body), crc = crc32(body);
    const local = Buffer.alloc(30), record = Buffer.alloc(46);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4); local.writeUInt16LE(0x800, 6); local.writeUInt16LE(8, 8);
    local.writeUInt32LE(crc, 14); local.writeUInt32LE(compressed.length, 18); local.writeUInt32LE(body.length, 22);
    local.writeUInt16LE(name.length, 26); local.writeUInt16LE(extra.length, 28);
    record.writeUInt32LE(0x02014b50, 0);
    record.writeUInt16LE(20, 4); record.writeUInt16LE(20, 6); record.writeUInt16LE(0x800, 8); record.writeUInt16LE(8, 10);
    record.writeUInt32LE(crc, 16); record.writeUInt32LE(compressed.length, 20); record.writeUInt32LE(body.length, 24);
    record.writeUInt16LE(name.length, 28); record.writeUInt16LE(extra.length, 30); record.writeUInt32LE(offset, 42);
    locals.push(local, name, extra, compressed); records.push(record, name, extra);
    offset += local.length + name.length + extra.length + compressed.length;
  }
  const directory = Buffer.concat(records), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}
function packageBytes(extension = 'docx', extra = [], revision = '') {
  return zip([
    ['[Content_Types].xml', '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/' + names[extension] + '" ContentType="application/vnd.openxmlformats-officedocument.' + types[extension] + '.main+xml"/></Types>'],
    ['_rels/.rels', '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="' + names[extension] + '"/></Relationships>'],
    [names[extension], mainXml[extension] + (revision ? '<!--' + revision + '-->' : '')],
    ...extra,
  ]);
}
function uploadAllowed() {
  assert.equal(typeof office.officeUploadAllowed, 'function');
  return office.officeUploadAllowed;
}
const descriptor = (bytes, name = '测试.DOCX') => ({ id: 'x', name, size: bytes.length });
const hashOf = bytes => createHash('sha256').update(bytes).digest('hex');
const samplePdf = Buffer.from('%PDF-1.7\npreview\n%%EOF\n');
async function tempCache(t) {
  assert.equal(typeof office.OfficePreviewCache, 'function');
  const dir = await mkdtemp(join(tmpdir(), 'office-cache-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return { dir, cache: new office.OfficePreviewCache(dir) };
}

test('Office upload accepts structurally valid packages only for the matching document type', () => {
  const allowed = uploadAllowed();
  assert.deepEqual(office.officeExtensions, ['ppt','pptx','doc','docx','xls','xlsx']);
  for (const extension of Object.keys(names)) {
    const bytes = packageBytes(extension);
    for (const candidate of [...Object.keys(names), 'pdf', 'exe', 'zip', 'docm', 'xls']) {
      assert.equal(allowed('客户报告.' + candidate.toUpperCase(), bytes), candidate === extension, candidate);
    }
  }
  assert.equal(allowed('missing.docx', zip([['word/document.xml', mainXml.docx]])), false);
  assert.equal(allowed('bad.doc', Buffer.alloc(512)), false);
  assert.equal(allowed('bad.docx', Buffer.from('PK\u0003\u0004')), false);
  assert.equal(allowed('large.docx', Buffer.alloc(5 * 1024 * 1024 + 1)), false);
});

test('Office upload rejects unsafe package names, duplicate parts, and macro parts', () => {
  const allowed = uploadAllowed();
  for (const path of ['../part.xml', '/part.xml', 'folder\\part.xml', 'folder/%2E%2E/part.xml', 'WORD/Document.xml', 'word/vbaProject.bin', 'word/vbaData.xml', 'xl/macrosheets/sheet1.xml']) {
    assert.equal(allowed('upload.docx', packageBytes('docx', [[path, '<xml/>']])), false, path);
  }
});

test('Office upload rejects unsupported encrypted and malformed ZIP metadata', () => {
  const allowed = uploadAllowed();
  const doc = packageBytes();
  assert.equal(allowed('truncated.docx', doc.subarray(0, doc.length - 1)), false);
  for (const change of [
    (buf, directory) => buf.writeUInt16LE(0x801, directory + 8),
    (buf, directory) => buf.writeUInt32LE(70 * 1024 * 1024, directory + 24),
    (buf, directory) => buf.writeUInt32LE(1, directory + 42),
    (buf, directory) => buf.writeUInt16LE(2, directory + 28),
    (buf, directory) => buf.writeUInt16LE(1, directory + 34),
    buf => buf.writeUInt16LE(0xffff, buf.length - 14),
  ]) {
    const changed = Buffer.from(doc);
    change(changed, changed.readUInt32LE(changed.length - 6));
    assert.equal(allowed('malformed.docx', changed), false);
  }
  assert.equal(allowed('oversized-unpacked.docx', packageBytes('docx', [['word/media/limit.bin', Buffer.alloc(65 * 1024 * 1024)]])), false);
  assert.equal(allowed('too-many.docx', packageBytes('docx', Array.from({ length: 4096 }, (_, index) => ['word/part' + index + '.xml', '<p/>']))), false);
});

test('Office upload rejects invalid extra-field metadata and alternate path fields', () => {
  const allowed = uploadAllowed();
  for (const extra of [
    Buffer.from('0a000800', 'hex'), // declared payload extends beyond the field
    Buffer.from('75700000', 'hex'), // an alternate Unicode path field is not supported
    Buffer.from('01000000', 'hex'), // ZIP64 is not supported for small previews
  ]) {
    assert.equal(allowed('upload.docx', packageBytes('docx', [['word/extra.xml', '<xml/>', extra]])), false);
  }
});

test('Office preview atomically deduplicates concurrent SHA256 jobs and admits two pending jobs', async t => {
  const { dir, cache } = await tempCache(t);
  const first = packageBytes(), second = packageBytes('pptx'), third = packageBytes('xlsx');
  const jobs = await Promise.all([
    cache.ensure(descriptor(first), first),
    new office.OfficePreviewCache(dir).ensure(descriptor(first, '复制件.docx'), first),
    cache.ensure(descriptor(second, '展示.pptx'), second),
    cache.ensure(descriptor(third, '表格.xlsx'), third),
  ]);
  assert.deepEqual(jobs.map(x => x.state), ['pending', 'pending', 'pending', 'failed']);
  assert.match(jobs[3].message, /稍后/);
  assert.deepEqual((await readdir(dir)).sort(), [hashOf(first), hashOf(second)].sort());
  const job = join(dir, hashOf(first));
  assert.deepEqual((await readdir(job)).sort(), ['input.docx', 'pending']);
  assert.deepEqual(await readFile(join(job, 'input.docx')), first);
});

test('Office preview returns a bounded PDF and does not requeue ready or failed jobs', async t => {
  const { dir, cache } = await tempCache(t);
  const bytes = packageBytes(), file = descriptor(bytes), job = join(dir, hashOf(bytes));
  assert.equal((await cache.ensure(file, bytes)).state, 'pending');
  const path = join(job, 'result.pdf');
  await writeFile(path, samplePdf);
  await unlink(join(job, 'pending'));
  assert.deepEqual(await cache.ensure(file, bytes), { state: 'ready', path });
  await truncate(path, 25 * 1024 * 1024 + 1);
  assert.equal((await cache.ensure(file, bytes)).state, 'failed');
  await writeFile(path, 'not a PDF');
  assert.equal((await cache.ensure(file, bytes)).state, 'failed');
  await unlink(path);
  await symlink('/etc/passwd', path);
  assert.equal((await cache.ensure(file, bytes)).state, 'failed');
  await unlink(path);
  await writeFile(join(job, 'error'), 'private diagnostic');
  const result = await cache.ensure(file, bytes);
  assert.equal(result.state, 'failed');
  assert.doesNotMatch(result.message, /private diagnostic/);
  assert.equal((await readdir(job)).includes('pending'), false);
});

test('Office preview reports expired jobs without removing pending work', async t => {
  const { dir, cache } = await tempCache(t);
  const bytes = packageBytes(), file = descriptor(bytes), job = join(dir, hashOf(bytes));
  assert.equal((await cache.ensure(file, bytes)).state, 'pending');
  const stale = new Date(Date.now() - 15 * 60_000);
  await utimes(join(job, 'pending'), stale, stale);
  assert.equal((await cache.ensure(file, bytes)).state, 'failed');
  assert.deepEqual((await readdir(job)).sort(), ['input.docx', 'pending']);
});

test('Office preview trims older completed jobs without touching pending or unrecognized directories', async t => {
  const { dir, cache } = await tempCache(t);
  const bytes = packageBytes(), ready = hashOf(bytes), now = Date.now();
  const pending = 'f'.repeat(64), outside = 'not-a-job';
  for (const name of [pending, outside, ready, ...Array.from({ length: 65 }, (_, index) => index.toString(16).padStart(64, '0'))]) {
    const path = join(dir, name);
    await mkdir(path);
    await chmod(path, 0o770);
    await writeFile(join(path, 'result.pdf'), samplePdf);
    const age = name === ready ? 0 : 100_000 - Number.parseInt(name.slice(-2), 16) * 100 || 100_000;
    const modified = new Date(now - age);
    await utimes(join(path, 'result.pdf'), modified, modified);
  }
  await writeFile(join(dir, pending, 'pending'), '');
  assert.equal((await cache.ensure(descriptor(bytes), bytes)).state, 'ready');
  const kept = await readdir(dir);
  assert.equal(kept.length, 65); // 63 terminal jobs + one reserved slot + unrecognized directory
  assert.ok(kept.includes(ready) && kept.includes(pending) && kept.includes(outside));
  assert.equal(kept.includes('0'.repeat(64)), false);
});

test('preview deployment confines and serializes the worker', async () => {
  const root = new URL('../../../ops/aidatastory/', import.meta.url);
  const read = name => readFile(new URL(name, root), 'utf8').catch(error => {
    if (error.code === 'ENOENT') return '';
    throw error;
  });
  const [watch, dispatch, worker, script] = await Promise.all(['ads-preview.path', 'preview-dispatch.sh', 'ads-preview@.service', 'preview-convert.sh'].map(read));
  assert.match(watch, /^PathExistsGlob=\/var\/lib\/aidatastory-previews\/\*\/pending$/m);
  assert.match(dispatch, /systemctl start/);
  assert.match(worker, /^User=adspreview$/m);
  assert.match(worker, /^PrivateNetwork=yes$/m);
  assert.match(worker, /^TemporaryFileSystem=\/var\/lib\/aidatastory-previews(?::ro)?$/m);
  assert.match(worker, /^BindPaths=\/var\/lib\/aidatastory-previews\/%i:\/work$/m);
  assert.doesNotMatch(worker, /^InaccessiblePaths=.*\/run\/systemd(?:\s|$)/m);
  assert.match(worker, /^TemporaryFileSystem=\/run\/systemd:ro$/m);
  assert.match(worker, /^MemoryMax=600M$/m);
  assert.doesNotMatch(worker, /^EnvironmentFile=/m);
  assert.match(script, /MacroSecurityLevel/);
  assert.match(script, /DisableActiveContent/);
  assert.match(script, /\/org\.openoffice\.Office\.Writer\/Content\/Update">\s*<prop oor:name="Link" oor:op="fuse"><value>2<\/value>/);
});

const identifier = (name) =>
  /^[a-z][a-z0-9_]{0,39}$/.test(name) &&
  !['constructor', 'prototype', 'actor', 'preview', 'row_version'].includes(name);
const positive = (n) => Number.isSafeInteger(n) && n > 0;

const sensitive =
  /(?:ads_[a-f0-9]{64}|-----BEGIN [A-Z ]*PRIVATE KEY|(?:postgres(?:ql)?|mysql):\/\/|(?:gh[pousr]_|github_pat_|sk-)[\w-]{16,}|AKIA[A-Z0-9]{16}|Bearer\s+\S+|(?:password|api[_-]?key|access[_-]?token|secret|authorization|token)["']?\s*[:=]\s*["']?[^"',\s}]+)/i;

export function validateManifest(m) {
  const valid = (ok, field) => {
    if (!ok) throw Error(field);
  };
  const object = (o) => o && typeof o === 'object' && !Array.isArray(o);
  const shape = (o, keys) => object(o) && Object.keys(o).every((k) => keys.includes(k));
  const table = (o) =>
    object(o) && Object.keys(o).length > 0 && Object.keys(o).length <= 32 && Object.keys(o).every(identifier);
  const list = (a, allowed) =>
    Array.isArray(a) && a.length > 0 && new Set(a).size === a.length && a.every((x) => allowed.includes(x));
  valid(
    shape(m, [
      'manifestVersion',
      'type',
      'title',
      'summary',
      'topic',
      'audience',
      'dist',
      'entry',
      'sdkVersion',
      'data',
      'files',
    ]) &&
      m.manifestVersion === 1 &&
      m.type === 'ai_app' &&
      m.dist === 'dist' &&
      m.entry === 'index.html' &&
      m.sdkVersion === 2 &&
      !sensitive.test(JSON.stringify(m)),
    'manifestVersion/type/dist/entry/sdkVersion',
  );
  for (const [k, max] of Object.entries({ title: 120, summary: 800, topic: 50, audience: 300 }))
    valid(typeof m[k] === 'string' && m[k].trim() && m[k].length <= max && !/[\x00-\x1f]/.test(m[k]), k);
  const parts = m.title.split(/[|｜]/).map((x) => x.trim());
  const chinese = (x) => /\p{Script=Han}/u.test(x);
  if (chinese(parts[1])) parts.reverse();
  valid(parts.length === 2 && chinese(parts[0]) && !chinese(parts[1]) && /[a-z]/i.test(parts[1]), 'title');
  m.title = parts.join(' | ');
  valid(m.title.length <= 120, 'title');
  if (m.files !== undefined) {
    valid(table(m.files), 'files');
    for (const [name, p] of Object.entries(m.files)) {
      const images = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
      const docs = ['text/plain', 'text/markdown', 'text/csv', 'application/pdf'];
      valid(
        shape(p, ['accept', 'maxBytes', 'variants']) &&
          positive(p.maxBytes) &&
          Array.isArray(p.variants) &&
          ((list(p.accept, images) &&
            p.maxBytes <= 16777216 &&
            (!p.variants.length || list(p.variants, ['thumb', 'display']))) ||
            (list(p.accept, docs) && p.maxBytes <= 134217728 && !p.variants.length)),
        'files.' + name,
      );
    }
  }
  const d = m.data;
  valid(
    shape(d, ['engine', 'schemaVersion', 'access', 'collections']) &&
      d.engine === 'postgres' &&
      positive(d.schemaVersion) &&
      d.access === 'per_user' &&
      table(d.collections),
    'data',
  );
  for (const [name, c] of Object.entries(d.collections)) {
    valid(shape(c, ['fields', 'indexes', 'uniqueIndexes']) && table(c.fields), name);
    for (const [key, f] of Object.entries(c.fields)) {
      const path = name + '.' + key;
      if (f?.type === 'file' || f?.type === 'files') {
        valid(
          shape(f, ['type', 'required', 'policy', 'maxItems']) &&
            typeof f.policy === 'string' &&
            Object.hasOwn(m.files ?? {}, f.policy) &&
            (f.required === undefined || typeof f.required === 'boolean') &&
            (f.type === 'file' ? f.maxItems === undefined : positive(f.maxItems) && f.maxItems <= 100),
          path,
        );
        continue;
      }
      valid(
        shape(f, ['type', 'required', 'maxLength', 'default']) &&
          ['string', 'boolean', 'number'].includes(f.type) &&
          (f.required === undefined || typeof f.required === 'boolean'),
        path,
      );
      valid(
        (f.maxLength === undefined ||
          (f.type === 'string' && positive(f.maxLength) && f.maxLength <= 32768)) &&
          (f.default === undefined ||
            (typeof f.default === f.type &&
              (f.type !== 'number' || Number.isFinite(f.default)) &&
              (f.type !== 'string' || f.default.length <= (f.maxLength ?? 32768)))),
        path,
      );
    }
    const indexes = new Set();
    for (const k of ['indexes', 'uniqueIndexes']) {
      if (c[k] === undefined) continue;
      valid(Array.isArray(c[k]) && c[k].length <= 8, name + '.' + k);
      for (const index of c[k]) {
        valid(
          list(index, Object.keys(c.fields)) &&
            index.every((x) => !c.fields[x].type.startsWith('file')) &&
            index.length <= 3 &&
            !indexes.has(index.join()),
          name + '.' + k,
        );
        indexes.add(index.join());
      }
    }
  }

  return m;
}

// Only these operations are serializable. The frame cannot choose a URL, HTTP headers or identity.
type RecordRequest = { collection: string } & (
  | { op: 'list'; limit: number; after: string }
  | { op: 'get' | 'remove'; id: string }
  | { op: 'create'; value: unknown }
  | { op: 'update'; id: string; value: unknown }
);
export type Request =
  | RecordRequest
  | {op:"direct"; request:unknown}
  | { op: 'resource'; path: string; offset: number }
  | { op: 'ready' | 'failed' }
  | { op: 'file'; file: Blob; name?: string; type?: string }
  | { op: 'upload'; base64: string; name?: string; type?: string }
  | { op: 'download' | 'thumbnail' | 'removeFile'; id: string };

export function exact(value: unknown, keys: string[]): boolean {
  return (
    !!value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.keys(value).length === keys.length &&
    keys.every((k) => Object.hasOwn(value, k))
  );
}
export function valid(value: unknown): value is Request {
  if (!value || typeof value !== 'object' || !('op' in value)) return false;
  const v = value as Request;
  const key = (s: unknown) => typeof s === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(s);
  if(v.op==='direct')return exact(v,['op','request'])&&!!v.request&&typeof v.request==='object';
  if (v.op === 'ready' || v.op === 'failed') return exact(v, ['op']);
  if (v.op === 'resource')
    return (
      exact(v, ['op', 'path', 'offset']) &&
      typeof v.path === 'string' &&
      v.path.length <= 180 &&
      Number.isSafeInteger(v.offset) &&
      v.offset >= 0
    );
  if (v.op === 'file')
    return (
      v.file instanceof Blob &&
      v.file.size > 0 &&
      v.file.size <= 134217728 &&
      (exact(v, ['op', 'file']) ||
        (typeof v.name === 'string' && typeof v.type === 'string' && exact(v, ['op', 'file', 'name', 'type'])))
    );
  if (v.op === 'upload')
    return (
      typeof v.base64 === 'string' &&
      v.base64.length <= 2800000 &&
      (exact(v, ['op', 'base64']) ||
        (typeof v.name === 'string' &&
          (exact(v, ['op', 'base64', 'name']) ||
            (typeof v.type === 'string' && exact(v, ['op', 'base64', 'name', 'type'])))))
    );
  if (v.op === 'download' || v.op === 'thumbnail' || v.op === 'removeFile')
    return exact(v, ['op', 'id']) && key(v.id);
  if (!('collection' in v) || typeof v.collection !== 'string' || !/^[a-z][a-z0-9_]{0,39}$/.test(v.collection))
    return false;
  const shape = (...fields: string[]) => exact(v, ['op', 'collection', ...fields]);
  switch (v.op) {
    case 'list':
      return (
        shape('limit', 'after') &&
        Number.isInteger(v.limit) &&
        v.limit >= 1 &&
        v.limit <= 100 &&
        (v.after === '' || key(v.after))
      );
    case 'get':
    case 'remove':
      return shape('id') && key(v.id);
    case 'create':
    case 'update':
      return (
        (v.op === 'create' ? shape('value') : shape('id', 'value') && key(v.id)) &&
        !!v.value &&
        typeof v.value === 'object' &&
        !Array.isArray(v.value) &&
        Object.values(v.value).every((x) => typeof x === 'string' || typeof x === 'boolean' || Number.isFinite(x))
      );
    default:
      return false;
  }
}

export function sandboxSdk(port: MessagePort) {
  let seq = 0,
    closed = false;
  const pending = new Map<number, { resolve: (result: unknown) => void; reject: (reason: Error) => void }>();
  port.onmessage = ({ data }) => {
    const task = pending.get(data?.seq);
    if (!task) return;
    pending.delete(data.seq);
    if (data.ok === true) task.resolve(data.result);
    else task.reject(Object.assign(Error(data.code||'IceBlue request denied'),{code:data.code,version:data.version}));
  };
  function send(request: Request) {
    return new Promise<unknown>((resolve, reject) => {
      if (closed || !valid(request)) throw Error('Invalid request');
      pending.set(++seq, { resolve, reject });
      port.postMessage({ seq, request });
    });
  }
  return {
    send,
    collection: (collection: string) => ({
      list: (limit = 20, after = '') => send({ op: 'list', collection, limit, after }),
      get: (id: string) => send({ op: 'get', collection, id }),
      create: (value: unknown) => send({ op: 'create', collection, value }),
      update: (id: string, value: unknown) => send({ op: 'update', collection, id, value }),
      remove: (id: string) => send({ op: 'remove', collection, id }),
    }),
    files: {
      upload: (base64: string | Blob, name?: string, type?: string) =>
        typeof base64 !== 'string'
          ? send({ op: 'file', file: base64, ...(name ? { name, type: type ?? base64.type } : {}) })
          : send({
              op: 'upload',
              base64,
              ...(name === undefined ? {} : { name }),
              ...(type === undefined ? {} : { type }),
            }),
      download: (id: string) => send({ op: 'download', id }),
      thumbnail: (id: string) => send({ op: 'thumbnail', id }),
      remove: (id: string) => send({ op: 'removeFile', id }),
    },
    close() {
      closed = true;
      port.close();
      for (const task of pending.values()) task.reject(Error('Closed'));
      pending.clear();
    },
  };
}

// Host owns both the peer selection and the call closure. Supply one new port per
// trusted bootstrap, never a window message from a package or an opaque origin.
export function bindFrame(
  port: MessagePort,
  current: () => boolean,
  call: (request: Request) => Promise<unknown>,
) {
  let last = 0,
    closed = false;
  const close = () => {
    closed = true;
    port.close();
  };
  const active = () => !closed && current();
  port.onmessageerror = close;
  port.onmessage = async ({ data, ports }) => {
    if (
      !active() ||
      ports.length ||
      !exact(data, ['seq', 'request']) ||
      data.seq !== last + 1 ||
      !valid(data.request)
    )
      return close();
    const seq = ++last;
    try {
      const result = await call(data.request);
      if (!active()) return close();
      port.postMessage({ seq, ok: true, result: data.request.op === 'download' ? true : result });
    } catch (e:any) {
      if (active()) port.postMessage({ seq, ok: false,code:e?.code,version:e?.version });
    }
  };
  return close;
}

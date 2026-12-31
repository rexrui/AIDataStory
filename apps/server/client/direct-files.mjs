export function directFiles(call) {
  const block = 3145728;
  async function read(id, { variant = 'original', signal } = {}) {
    const chunks = [];
    let mime;
    for (let offset = 0; offset < 134217728; offset += block) {
      signal?.throwIfAborted();
      const part = await call({ op: 'fileRead', id, variant, offset });
      mime = part.mime;
      chunks.push(Uint8Array.from(atob(part.data), (c) => c.charCodeAt(0)));
      if (!part.more) return new Blob(chunks, { type: mime });
    }
    throw Error('Invalid size');
  }
  async function upload(
    blob,
    {
      policy = 'images',
      name = blob.name || 'upload',
      operationId = crypto.randomUUID(),
      signal,
      onProgress,
    } = {},
  ) {
    if (!(blob instanceof Blob) || !blob.size || blob.size > 134217728)
      throw Object.assign(Error('Invalid file size'), { code: 'QUOTA_EXCEEDED' });
    signal?.throwIfAborted();
    const retry = async (request) => {
      try {
        return await call(request);
      } catch (e) {
        if (e.code && e.code !== 'SERVICE_NOT_READY') throw e;
        return call(request);
      }
    };
    const begin = await retry({
      op: 'fileBegin',
      policy,
      name,
      operationId,
      mime: blob.type,
      bytes: blob.size,
    });
    const { id } = begin,
      parts = [];
    try {
      for (let offset = 0; offset < blob.size; offset += block) {
        signal?.throwIfAborted();
        const piece = blob.slice(offset, offset + block);
        const sha256 = Array.from(
          new Uint8Array(await crypto.subtle.digest('SHA-256', await piece.arrayBuffer())),
          (x) => x.toString(16).padStart(2, '0'),
        ).join('');
        parts.push(sha256);
        if (offset < begin.offset) {
          if (sha256 !== begin.parts[parts.length - 1])
            throw Object.assign(Error('Operation conflict'), { code: 'OPERATION_CONFLICT' });
        } else {
          const data = await new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(reader.result.split(',')[1]);
            reader.onerror = reject;
            reader.readAsDataURL(piece);
          });
          await retry({ op: 'filePart', id, offset, data, sha256 });
        }
        onProgress?.(Math.min(1, (offset + piece.size) / blob.size));
      }
      signal?.throwIfAborted();
      await retry({ op: 'filePrepare', id, parts });
      signal?.throwIfAborted();
      return await retry({ op: 'fileFinish', id, parts });
    } catch (e) {
      if (signal?.aborted || e.code === 'INVALID_FILE') await call({ op: 'fileCancel', id }).catch(() => {});
      throw e;
    }
  }
  return {
    upload,
    read,
    stat: (id) => call({ op: 'fileStat', id }),
    thumbnail: async (id) => URL.createObjectURL(await read(id, { variant: 'thumb' })),
    remove: (id, ifVersion) => call({ op: 'fileRemove', id, ifVersion }),
    download: (id) => {
      if (!navigator.userActivation.isActive) throw Error('User activation required');
      return call({ op: 'fileDownload', id });
    },
  };
}

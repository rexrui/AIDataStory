import { directFiles } from './direct-files.mjs';
import { sandboxSdk } from '../src/assets/sandbox-contract.ts';
async function receive(e) {
  const { send, collection, files } = sandboxSdk(channel.port1);
  async function resource(path, type) {
    const parts = [];
    for (let offset = 0; offset < 134217728;) {
      const { bytes, more } = await send({ op: 'resource', path, offset });
      parts.push(bytes);
      offset += bytes.byteLength;
      if (!more) break;
    }
    return new Blob(parts, { type });
  }
  try {
    const { html, styles, scripts } = e.data;
    const call = (request) => send({ op: 'direct', request });
    const key = () => crypto.randomUUID();
    const migration = {
      snapshot:()=>call({op:'migration',method:'snapshot'}),
      history:(digest,after='')=>call({op:'migration',method:'history',digest,after}),
      images:(digest,after='')=>call({op:'migration',method:'images',digest,after}),
      async image(digest,hash){
        const chunks=[];
        for(let offset=0;offset<16777216;offset+=3145728){
          const part=await call({op:'migration',method:'image',digest,hash,offset});
          chunks.push(Uint8Array.from(atob(part.data),x=>x.charCodeAt(0)));
          if(!part.more)return new Blob(chunks,{type:part.mime});
        }
        throw Error('Invalid size');
      },
    };
    const v2 = {
      ...(e.data.migration?{migration}:{}),
      files: directFiles(call),
      collection: (collection) => ({
        list: (limit = 20, after = '', where = {}) => call({ op: 'list', collection, limit, after, where }),
        get: (id) => call({ op: 'get', collection, id }),
        create: (value, operationId = key()) => call({ op: 'create', collection, value, operationId }),
        update: (id, value, ifVersion, operationId = key()) =>
          call({ op: 'update', collection, id, value, ifVersion, operationId }),
        remove: (id, ifVersion, operationId = key()) =>
          call({ op: 'remove', collection, id, ifVersion, operationId }),
      }),
      commit: (operations, operationId = key()) => call({ op: 'commit', operations, operationId }),
      resolve: (operationId) => call({ op: 'resolve', operationId }),
    };
    window.IceBlue = Object.freeze({
      collection,
      files: {
        ...files,
        thumbnail: async (id) =>
          URL.createObjectURL(new Blob([(await files.thumbnail(id)).bytes], { type: 'image/webp' })),
      },
      resource,
      ...(e.data.sdkVersion === 2 ? {...v2,work:e.data.work} : {}),
    });
    document.body.innerHTML = html;
    for (const item of styles) {
      const style = document.createElement('style');
      style.textContent = item.path ? await (await resource(item.path, 'text/css')).text() : item.text;
      document.head.append(style);
    }
    const lazy = new IntersectionObserver((entries) => {
      for (const { target, isIntersecting } of entries)
        if (isIntersecting) {
          lazy.unobserve(target);
          resource(target.dataset.ice, target.dataset.mime)
            .then((blob) => (target.src = URL.createObjectURL(blob)))
            .catch(() => target.removeAttribute('src'));
        }
    });
    for (const el of document.querySelectorAll('[data-ice]')) lazy.observe(el);
    for (const item of scripts) {
      const blob = item.path
        ? await resource(item.path, 'text/javascript')
        : new Blob([item.text], { type: 'text/javascript' });
      await new Promise((resolve, reject) => {
        const script = document.createElement('script');
        if (item.module) script.type = 'module';
        script.onload = resolve;
        script.onerror = reject;
        script.src = URL.createObjectURL(blob);
        document.body.append(script);
      });
    }
    await send({ op: 'ready' });
  } catch {
    await send({ op: 'failed' });
  }
}
const channel = new MessageChannel();
if (parent !== window) {
  channel.port1.onmessage = receive;
  parent.postMessage(location.hash.slice(1), 'https://iceblueai.com', [channel.port2]);
}

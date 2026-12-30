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
    window.IceBlue = Object.freeze({
      collection,
      files: {
        ...files,
        thumbnail: async (id) =>
          URL.createObjectURL(new Blob([(await files.thumbnail(id)).bytes], { type: 'image/webp' })),
      },
      resource,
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

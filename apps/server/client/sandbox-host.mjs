import { bindFrame } from '../src/assets/sandbox-contract.ts';
const main = document.querySelector('main');
const states = {
  login: ['登录后继续', '登录后将重新检查访问权限。', '去登录'],
  denied: ['无法打开应用', '请确认链接和账号是否正确。'],
  failed: ['应用加载失败', '请检查网络连接后重试。', '重试'],
};
let frame,
  active = false,
  close = () => {},
  timer;
function stop() {
  active = false;
  clearTimeout(timer);
  close();
  frame?.remove();
}
function show(key) {
  stop();
  const [title, message, action] = states[key];
  main.hidden = false;
  main.dataset.state = key;
  main.querySelector('span').textContent = title;
  main.querySelector('p').textContent = message;
  main.querySelector('nav').hidden = false;
  const link = main.querySelector('a:last-child');
  link.hidden = !action;
  link.textContent = action || '';
  link.href =
    key === 'login'
      ? '/login?sandbox=' + encodeURIComponent(location.pathname + location.search)
      : location.href;
  try {
    const source = new URL(document.referrer);
    if (source.origin === location.origin && /^\/(?:assets\/[a-f0-9-]{36}|discover)$/.test(source.pathname))
      main.querySelector('a').href = source.href;
  } catch {}
}
const block = 3 * 1024 * 1024;
async function post(endpoint, body) {
  const res = await fetch('/_sandbox/' + endpoint, {
    method: 'POST',
    mode: 'same-origin',
    redirect: 'error',
    cache: 'no-store',
    headers: { 'content-type': 'application/json', 'x-ice-app': '1' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(20000),
  });
  if (!res.ok) {
    const detail = await res.json().catch(() => ({}));
    throw Object.assign(Error(String(res.status)), { code: detail.code, version: detail.version });
  }
  return res;
}
const hex = async (b) =>
  Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', b)), (v) =>
    v.toString(16).padStart(2, '0'),
  ).join('');
async function start() {
  const { binding, plan, migration } = await (
    await post('open', {
      path: location.pathname,
      preview: new URLSearchParams(location.search).get('preview') === '1',
    })
  ).json();
  frame = document.createElement('iframe');
  frame.sandbox = 'allow-scripts';
  frame.referrerPolicy = 'no-referrer';
  frame.title = '应用';
  const challenge = crypto.randomUUID();
  frame.src = '/_sandbox/frame#' + challenge;
  frame.hidden = true;
  timer = setTimeout(() => show('failed'), 60000);
  let loads = 0;
  frame.onload = () => {
    if (++loads > 1) show('denied');
  };
  const accept = (e) => {
    if (
      !frame.isConnected ||
      e.source !== frame.contentWindow ||
      e.data !== challenge ||
      e.ports.length !== 1
    )
      return;
    removeEventListener('message', accept);
    const target = frame.contentWindow,
      port = e.ports[0];
    active = true;
    const current = () => active && frame.isConnected && frame.contentWindow === target;
    const rpc = async (request) => {
      if (!current()) throw Error();
      return post('call', { binding, request });
    };
    let confirmed=false;
    close = bindFrame(port, current, async (r) => {
      if (r.op === 'direct' && plan.sdkVersion === 2) {
        if(r.request?.op==='migration'){
          if(!migration)throw Error('Unavailable');
          if(!confirmed&&r.request.method==='snapshot'){
            confirmed=window.confirm('允许当前私有应用读取你原作品库的全部历史和图片（含未引用图片）用于迁移吗？');
          }
          if(!confirmed)throw Object.assign(Error('Denied'),{code:'SCOPE_REQUIRED'});
          return (await (await rpc({op:'direct',request:{...r.request,proof:migration}})).json()).result;
        }
        if (r.request?.op !== 'fileDownload') return (await (await rpc(r)).json()).result;
        const chunks = [];
        for (let offset = 0; offset < 134217728; offset += block) {
          const { result } = await (
            await rpc({
              op: 'direct',
              request: { op: 'fileRead', id: r.request.id, variant: 'original', offset },
            })
          ).json();
          chunks.push(Uint8Array.from(atob(result.data), (x) => x.charCodeAt(0)));
          if (!result.more && current()) {
            const link = document.createElement('a');
            link.href = URL.createObjectURL(new Blob(chunks, { type: 'application/octet-stream' }));
            link.download = result.name;
            link.click();
            setTimeout(() => URL.revokeObjectURL(link.href), 60000);
            return true;
          }
        }
        throw Error('Download failed');
      }
      if (r.op === 'ready') {
        clearTimeout(timer);
        main.hidden = true;
        frame.hidden = false;
        return true;
      }
      if (r.op === 'failed') {
        show('failed');
        return;
      }
      if (r.op === 'resource' || r.op === 'thumbnail') {
        const res = await rpc(r);
        return { bytes: await res.arrayBuffer(), more: res.headers.get('x-ice-more') === '1' };
      }
      if (r.op === 'file') {
        const { upload } = await (await rpc({ op: 'begin', size: r.file.size })).json();
        const parts = [];
        try {
          for (let offset = 0; offset < r.file.size; offset += block) {
            const piece = r.file.slice(offset, offset + block);
            const sha256 = await hex(await piece.arrayBuffer());
            parts.push(sha256);
            const data = await new Promise((resolve, reject) => {
              const reader = new FileReader();
              reader.onload = () => resolve(reader.result.split(',')[1]);
              reader.onerror = reject;
              reader.readAsDataURL(piece);
            });
            const req = { op: 'part', upload, offset, data, sha256 };
            await rpc(req).catch(() => rpc(req));
          }
          return await (await rpc({ op: 'finish', upload, parts, name: r.name, type: r.type })).json();
        } catch (e) {
          await rpc({ op: 'cancel', upload }).catch(() => {});
          throw e;
        }
      }
      if (r.op === 'download') {
        const chunks = [];
        let filename = 'download';
        for (let offset = 0; offset < 128 * 1024 * 1024; offset += block) {
          const res = await rpc({ ...r, offset });
          chunks.push(await res.blob());
          filename = decodeURIComponent(res.headers.get('x-ice-name') || 'download');
          if (res.headers.get('x-ice-more') !== '1') break;
        }
        if (!current()) throw Error();
        const a = document.createElement('a');
        a.download = filename;
        a.href = URL.createObjectURL(new Blob(chunks, { type: 'application/octet-stream' }));
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 60000);
        return true;
      }
      return (await rpc(r)).json();
    });
    const work=new URLSearchParams(location.search).get('work');
    if(plan.sdkVersion===2 && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(work))plan.work=work;
    if(migration)plan.migration=true;
    port.postMessage(plan);
  };
  addEventListener('message', accept);
  close = () => removeEventListener('message', accept);
  document.body.append(frame);
}
addEventListener('pagehide', stop);
addEventListener('pageshow', (e) => {
  if (e.persisted) location.reload();
});
if (location.origin !== 'https://iceblueai.com')
  location.replace('https://iceblueai.com' + location.pathname + location.search);
else
  start().catch((e) =>
    show(e.message === '401' ? 'login' : e.message === '404' || e.message === '403' ? 'denied' : 'failed'),
  );

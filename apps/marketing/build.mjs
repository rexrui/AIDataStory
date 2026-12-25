import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const source = new URL('../../outputs/aidatastory-homepage/', import.meta.url);
const out = process.argv[2] ? resolve(process.argv[2]) : fileURLToPath(new URL('./dist/', import.meta.url));
const { ADS_DISCOVER_URL, ADS_REGISTER_URL } = process.env;
const discover = ADS_DISCOVER_URL || '/discover', register = ADS_REGISTER_URL || '/register';
if (Boolean(ADS_DISCOVER_URL) !== Boolean(ADS_REGISTER_URL)) throw new Error('Configure both routes or use the site defaults.');
const demo = process.env.ADS_MARKETING_DEMO === '1';
if (demo && ADS_DISCOVER_URL) throw new Error('Demo and deployment routes are mutually exclusive.');
function route(value) {
  if (!/^(?:\/(?!\/)|https:\/\/)/i.test(value) || /[\s\\<>"']/.test(value)) throw new Error('Invalid route: use an absolute HTTPS URL or a site-root path.');
  const url = new URL(value, 'https://aidatastory.invalid');
  if (url.username || url.password) throw new Error('Invalid route: credentials in links are not allowed.');
  return value.replaceAll('&', '&amp;');
}
const previewPath = demo ? relative(out, fileURLToPath(new URL('../../outputs/aidatastory-product-prototype/index.html', import.meta.url))).split(sep).map(encodeURIComponent).join('/') : '';
const discoverHref = demo ? `${previewPath}#/discover` : route(discover);
const registerHref = demo ? `${previewPath}#/register` : route(register);
const original = await readFile(new URL('index.html', source), 'utf8');
const actions = /<div class="hero-actions">[\s\S]*?<\/div>/g;
if ([...original.matchAll(actions)].length !== 1) throw new Error('Expected exactly one approved hero action group.');
const loginHref = demo ? `${previewPath}#/login` : route(discover.startsWith('/') ? '/login' : new URL('/login', discover).href);
const entry=demo?'':`<a data-assistant-toggle href="${discoverHref.split('#')[0]}#assistant" aria-label="AI 资产助手" aria-expanded="false">AI 助手</a>`;
const html = original.replace('href="/login"',()=>`href="${loginHref}"`).replace('href="/discover">探索',()=>`href="${discoverHref}">探索`).replace(actions, () => `<div class="hero-actions"${demo ? ' aria-describedby="demo-route-note"' : ''}>
          <a class="button-primary" href="${discoverHref}">进入资产宇宙 <span aria-hidden="true">↗</span></a>
          <a class="text-action" href="${registerHref}">${demo ? '注册体验（演示）' : '注册'} <span aria-hidden="true">→</span></a>
        </div>${demo ? '\n        <p id="demo-route-note" style="margin:10px 0 0;color:var(--subtle);font-size:12px">当前为本地预览，不创建真实账号。</p>' : ''}`);
await mkdir(out, { recursive: true });
await copyFile(new URL('galaxy.js', source), resolve(out, 'galaxy.js'));
await copyFile(new URL('iceblue-wechat.jpg', source), resolve(out, 'iceblue-wechat.jpg'));
const built=demo?html:html.replace('<a class="account-entry"',()=>entry+'<a class="account-entry"')
  .replace('</head>','<link rel="stylesheet" href="/capture-chat.css"><script type="module" src="/assistant.mjs"></script></head>');
await writeFile(resolve(out, 'index.html'), built);
console.log(`${demo ? 'Local demo' : 'Configured'} homepage built in ${out}`);

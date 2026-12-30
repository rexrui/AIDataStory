import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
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
// Keep the deploy path fixed. Bind the HTML to the exact bytes we write, so
// even a proxy that ignores the query string cannot run a mismatched renderer.
const galaxy = await readFile(new URL('galaxy.js', source));
const digest = createHash('sha256').update(galaxy).digest();
const renderer = '<script defer src="./galaxy.js"></script>';
if (original.split(renderer).length !== 2) throw new Error('Expected one deferred star renderer.');
const versioned = `<script defer src="./galaxy.js?v=${digest.toString('hex').slice(0, 16)}" integrity="sha256-${digest.toString('base64')}"></script>`;
const actions = /<div class="hero-actions">[\s\S]*?(<button id="ai-open"[^>]*>[^<]*<\/button>)[\s\S]*?<\/div>/g;
if ([...original.matchAll(actions)].length !== 1) throw new Error('Expected exactly one approved hero action group.');
const loginHref = demo ? `${previewPath}#/login` : route(discover.startsWith('/') ? '/login' : new URL('/login', discover).href);
const html = original.replace('href="/login"',()=>`href="${loginHref}"`).replace('href="/discover">探索',()=>`href="${discoverHref}">探索`).replace(actions, (_, aiButton) => `<div class="hero-actions"${demo ? ' aria-describedby="demo-route-note"' : ''}>
          <a class="button-primary" href="${discoverHref}">进入资产宇宙 <span aria-hidden="true">↗</span></a>
          ${aiButton}
          <a class="text-action" href="${registerHref}">${demo ? '注册体验（演示）' : '注册'} <span aria-hidden="true">→</span></a>
        </div>${demo ? '\n        <p id="demo-route-note" style="margin:10px 0 0;color:var(--subtle);font-size:12px">当前为本地预览，不创建真实账号。</p>' : ''}`);
await mkdir(out, { recursive: true });
await writeFile(resolve(out, 'galaxy.js'), galaxy);
await copyFile(new URL('iceblue-wechat.jpg', source), resolve(out, 'iceblue-wechat.jpg'));
await writeFile(resolve(out, 'index.html'), html.replace(renderer, versioned));
console.log(`${demo ? 'Local demo' : 'Configured'} homepage built in ${out}`);

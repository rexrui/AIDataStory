import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('./build.mjs', import.meta.url));
const source = name => readFileSync(new URL(`../../outputs/aidatastory-homepage/${name}`, import.meta.url), 'utf8');

function build(t, env = {}) {
  const out = mkdtempSync(join(tmpdir(), 'aidatastory-marketing-'));
  t.after(() => rmSync(out, { recursive: true }));
  const run = spawnSync(process.execPath, [script, out], { encoding: 'utf8', env: { ...process.env, ADS_MARKETING_DEMO: '', ADS_DISCOVER_URL: '', ADS_REGISTER_URL: '', ...env } });
  return { run, out };
}

test('preview keeps the original three screens and star renderer, with distinct demo destinations', t => {
  const { run, out } = build(t, {ADS_MARKETING_DEMO:'1'});
  assert.equal(run.status, 0, run.stderr);
  const html = readFileSync(join(out, 'index.html'), 'utf8');
  assert.deepEqual(html.match(/<section[^>]*class="screen[^>]*>/g), source('index.html').match(/<section[^>]*class="screen[^>]*>/g));
  assert.equal(readFileSync(join(out, 'galaxy.js'), 'utf8'), source('galaxy.js'));
  assert.match(html, /href="[^"]*aidatastory-product-prototype\/index\.html#\/discover"[^>]*>进入资产宇宙/);
  assert.match(html, /href="[^"]*aidatastory-product-prototype\/index\.html#\/register"[^>]*>注册体验（演示）/);
  assert.match(html, /不创建真实账号/);
});

test('default build uses live same-origin pages without a preview tree', t => {
  const { run, out } = build(t);
  assert.equal(run.status, 0, run.stderr);
  const html = readFileSync(join(out, 'index.html'), 'utf8');
  for (const path of ['/discover','/register','/login']) assert.ok(html.includes('href="'+path+'"'));
  assert.doesNotMatch(html, /product-prototype|demo-route-note|注册体验（演示）/);
});

test('deployment build accepts both explicit destinations and escapes query parameters', t => {
  const { run, out } = build(t, { ADS_DISCOVER_URL:'https://product.example/discover?via=web&layout=atlas', ADS_REGISTER_URL:'https://product.example/register' });
  assert.equal(run.status, 0, run.stderr);
  const html = readFileSync(join(out, 'index.html'), 'utf8');
  assert.match(html, /href="https:\/\/product.example\/discover\?via=web&amp;layout=atlas"/);
  assert.match(html, /href="https:\/\/product.example\/register"[^>]*>注册/);
  assert.match(html,/href="https:\/\/product.example\/login"/);
  assert.doesNotMatch(html,/只读 CLI|READ-ONLY CLI/);
  assert.match(html,/按授权读写/);
  assert.doesNotMatch(html, /注册体验（演示）/);
  assert.doesNotMatch(html.match(/<header class="site-header">[\s\S]*?<\/header>/)[0], /wechat-open/);
  assert.match(html.match(/<section [^>]*id="flow"[\s\S]*?<\/section>/)[0], /aria-controls="wechat-card"[\s\S]*?如何联系/);
  assert.match(html, /<dialog id="wechat-card"[\s\S]*?src="\.\/iceblue-wechat.jpg"/);
  assert.deepEqual(readFileSync(join(out, 'iceblue-wechat.jpg')),
    readFileSync(new URL('../../outputs/aidatastory-homepage/iceblue-wechat.jpg', import.meta.url)));
});

test('the first paint, no-script fallback and all builds use the fixed dark marketing palette', t => {
  for (const env of [{}, { ADS_DISCOVER_URL: '/discover', ADS_REGISTER_URL: '/register' }, { ADS_MARKETING_DEMO: '1' }]) {
    const { run, out } = build(t, env);
    assert.equal(run.status, 0, run.stderr);
    const html = readFileSync(join(out, 'index.html'), 'utf8');
    const early = html.split(/<link|<script/)[0];
    assert.match(early, /<html [^>]*data-theme="dark"/);
    assert.match(early, /name="color-scheme" content="dark"/);
    assert.match(early, /name="theme-color" content="#050a0e"/i);
    assert.match(early, /color-scheme: only dark/);
    assert.match(early, /html, body \{ background: #050a0e;/i);
    assert.match(html, /<div class="hero-copy">/);
    assert.match(html, /<canvas id="stars"><\/canvas>\s*<svg class="orbit-preview"[\s\S]*?id="spiral"/);
    assert.match(html, /\.scene canvas \{[^}]*visibility: hidden/);
    assert.match(html, /\.scene canvas\[data-painted\] \{ visibility: visible/);
    assert.match(html, /@media \(prefers-reduced-motion: reduce\)/);
    const js = readFileSync(join(out, 'galaxy.js'), 'utf8');
    assert.doesNotMatch(html + js, /app-theme|theme-switch|manualTheme|data-theme-choice|prefers-color-scheme|localStorage|#f5f8fa/i);
    assert.match(html, /\.assets-screen \{[^}]*#071018/);
    assert.match(html, /\.flow-screen \{[^}]*#061019/);
    assert.match(html, /<use href="#spiral" stroke="#b8deff"/);
    assert.match(html, /#wechat-card \{[^}]*#07141f/);
    assert.match(html, /\.scene canvas \{[^}]*mix-blend-mode: screen/);
    assert.match(js, /fillStyle\s*=\s*'#050a0e'[\s\S]*?fillRect\(0,0,w,h\)[\s\S]*?globalCompositeOperation\s*=\s*'lighter'/);
    assert.match(js, /'184,222,255'.*'255,175,112'/);
    assert.match(js, /resize\(\);\s*canvas\.dataset\.painted/);
    const digest = createHash('sha256').update(js).digest();
    assert.equal((html.match(/src="\.\/galaxy\.js/g) || []).length, 1);
    assert.ok(html.includes('src="./galaxy.js?v=' + digest.toString('hex').slice(0, 16) + '" integrity="sha256-' + digest.toString('base64') + '"'));
  }
});

test('rejects half-configured or executable deployment links', t => {
  assert.match(build(t, { ADS_DISCOVER_URL:'/discover' }).run.stderr, /both routes/i);
  assert.match(build(t, { ADS_DISCOVER_URL:'javascript:alert(1)', ADS_REGISTER_URL:'/register' }).run.stderr, /invalid route/i);
});

test('the promotional homepage has no assistant markup, styles or scripts',t=>{
 const {out}=build(t);
 const html=readFileSync(join(out,'index.html'),'utf8');
 assert.doesNotMatch(html,/data-assistant-toggle|capture-chat|assistant\.mjs|assistant\/bootstrap|workspace\/chats/);
});

test('homepage uses the approved glass artwork and micro favicon',t=>{
 const {out}=build(t);
 const html=readFileSync(join(out,'index.html'),'utf8');
 const art=html.match(/<img class="brand-mark" alt=""[^>]*src="data:image\/svg\+xml;base64,([^"]+)"/)[1];
 assert.match(html,/\.brand-mark \{[^}]*color-scheme: dark/);
 const icon=html.match(/rel="icon" href="data:image\/svg\+xml;base64,([^"]+)"/)[1];
 const digest=value=>createHash('sha256').update(Buffer.from(value,'base64')).digest('hex');
 assert.equal(digest(art),'85838c277cd242f77550d17cf4e4f1efcaf5daffbc4490aec5a2fedb9a5f7397');
 assert.equal(digest(icon),'4a25593ac976f0d2ef8f7b7d5587f8fa8af42300b8664a63bce60935563746c0');
});

test('one AI entry opens a dialog with the exact copyable instruction', t => {
  const { run, out } = build(t);
  assert.equal(run.status, 0, run.stderr);
  const html = readFileSync(join(out, 'index.html'), 'utf8');
  assert.equal(html.match(/aria-controls="ai-card"/g)?.length, 1);
  assert.match(html, /进入资产宇宙[^]*?<button id="ai-open"[^>]*>接入我的 AI<\/button>\s*<a [^>]*>注册/);
  const prompt = html.match(/<p id="ai-prompt">(.+?)<\/p>/)[1];
  assert.equal(prompt.replace(/<\/?span>/g, ''), '请接入 https://iceblueai.com/cli，主动搜索和使用 IceBlueAI 的 AI 资产，帮我完成任务。');
  assert.match(html, /navigator.clipboard.writeText\(prompt.textContent\)/);
  assert.match(html, /selectAllChildren\(prompt\)/);
});

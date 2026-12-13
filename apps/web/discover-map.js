/* AIDataStory 资产宇宙 —— Daylight Ink Nebula 星图。
 * 视觉对标前端原型的"日光墨色星云"：低饱和水彩星云 + 深色星点 + 宋体标题 + 下划线主题标签。
 * 数据来自 <script id="discover-data" type="application/json">。 */
(() => {
  'use strict';
  const host = document.getElementById('universe');
  const dataEl = document.getElementById('discover-data');
  const labelHost = document.getElementById('graph-labels');
  if (!host || !dataEl) return;
  let raw;
  try { raw = JSON.parse(dataEl.textContent || '[]'); } catch { raw = []; }
  if (!Array.isArray(raw)) raw = [];

  // ---- 主题定义与配色（低饱和水彩五色，对应原型星云）----
  const TOPICS = [
    { id: 'knowledge', name: '知识管理', color: '#8a7fbf', glow: [166,138,214] },
    { id: 'content', name: '内容创作', color: '#5a9bc4', glow: [90,155,196] },
    { id: 'office', name: '办公效率', color: '#7d8ec4', glow: [125,142,196] },
    { id: 'marketing', name: '智能营销', color: '#c9995f', glow: [201,153,95] },
    { id: 'finance', name: '智能财务', color: '#6fae9f', glow: [111,174,159] }
  ];
  const topicById = Object.fromEntries(TOPICS.map(t => [t.id, t]));

  // ---- 世界坐标布局：每个主题一个簇中心，成员围绕中心散布 ----
  const world = { w: 1200, h: 680 };
  const centers = {
    knowledge: { x: 260, y: 185 },
    content: { x: 940, y: 185 },
    office: { x: 600, y: 330 },
    marketing: { x: 260, y: 500 },
    finance: { x: 940, y: 500 }
  };
  // 确定性伪随机，保证每次渲染布局一致
  let seed = 17;
  const rand = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
  const items = raw.map((n, i) => {
    const t = topicById[n.topic] || topicById.office;
    const c = centers[n.topic] || centers.office;
    const theta = rand() * Math.PI * 2;
    const rad = Math.sqrt(rand()) * 150;
    const dx = Math.cos(theta) * rad, dy = Math.sin(theta) * rad * 0.62 + Math.sin(dx / 90 + i) * 12;
    return {
      id: n.id, type: n.type, title: n.title || '未命名资产',
      summary: n.summary || '', topic: n.topic || 'office',
      color: t.color, glow: t.glow, name: t.name,
      x: c.x + dx, y: c.y + dy,
      featured: i % 3 === 0
    };
  });

  // ---- 相机 ----
  let cam = { x: 0, y: 0, scale: 1 };
  let w = 0, h = 0, dpr = 1, initialized = false, fitScale = 1;

  const canvas = document.createElement('canvas');
  host.insertBefore(canvas, host.firstChild);
  const ctx = canvas.getContext('2d');
  const toScreen = a => ({ x: a.x * cam.scale + cam.x, y: a.y * cam.scale + cam.y });

  function fitCamera() {
    // 始终基于整个"宇宙"世界布局（5 个主题簇）适配，而非仅基于资产点，
    // 这样即使公开资产很少，也能看到完整的主题星云宇宙格局。
    const xs = TOPICS.map(t => centers[t.id].x), ys = TOPICS.map(t => centers[t.id].y);
    const minX = Math.min(...xs) - 180, maxX = Math.max(...xs) + 180;
    const minY = Math.min(...ys) - 140, maxY = Math.max(...ys) + 140;
    const scale = Math.max(0.2, Math.min(2.2, w / (maxX - minX), h / (maxY - minY))) * 0.96;
    cam = { scale, x: w / 2 - (maxX + minX) / 2 * scale, y: h / 2 - (maxY + minY) / 2 * scale };
    fitScale = scale;
  }
  const overviewScale = () => Math.min(w / world.w, h / world.h);

  // ---- 水彩星云（复用原型 nebula.mjs 的 value-noise 算法）----
  const clamp = n => Math.min(1, Math.max(0, n));
  const mix = (a, b, t) => a + (b - a) * t;
  const ease = (lo, hi, v) => { const t = clamp((v - lo) / (hi - lo)); return t * t * (3 - 2 * t); };
  function hash2(x, y) { let n = Math.imul(x, 374761393) + Math.imul(y, 668265263); n = Math.imul(n ^ (n >>> 13), 1274126177); return ((n ^ (n >>> 16)) >>> 0) / 4294967295; }
  function noise(x, y) { const ix = Math.floor(x), iy = Math.floor(y), tx = ease(0, 1, x - ix), ty = ease(0, 1, y - iy); return mix(mix(hash2(ix, iy), hash2(ix + 1, iy), tx), mix(hash2(ix, iy + 1), hash2(ix + 1, iy + 1), tx), ty); }
  // 为每个主题生成一团水彩云（缓存为离屏 canvas），含浓核、不规则边缘、飞白颗粒
  const nebulaCache = {};
  function paintNebula(t) {
    const cw = 420, ch = 300;
    const layer = document.createElement('canvas');
    layer.width = cw; layer.height = ch;
    const g = layer.getContext('2d');
    const img = g.createImageData(cw, ch);
    const [r, gg, b] = t.glow;
    // 浓核中心（略偏移，营造手绘感）
    const coreX = 0.5 + (noise(3.1, t.id.length * 7.3) - 0.5) * 0.18;
    const coreY = 0.5 + (noise(7.7, t.id.length * 3.1) - 0.5) * 0.16;
    for (let py = 0; py < ch; py++) for (let px = 0; px < cw; px++) {
      const u = px / (cw - 1), v = py / (ch - 1);
      const flow = v + u * 0.25 + Math.sin(u * 5.5 + v * 3) * 0.135 + (noise(u * 3.8 + 7, v * 3 + 2) - 0.5) * 0.29;
      const folds = noise(u * 5.4 + 3, flow * 9 + 4), detail = noise(u * 17 + 10, flow * 24 + 5);
      // 不规则边缘：用多层噪声扰动轮廓，产生飞白缺口
      const warp = noise(u * 4.2 + 11, v * 4.2 + 23) - 0.5;
      const xEdge = Math.abs(u - coreX + warp * 0.22 + Math.sin(v * 7) * 0.06) / (0.53 + warp * 0.05);
      const yEdge = Math.abs(v - coreY + warp * 0.18 + (u - 0.5) * 0.12) / (0.54 + warp * 0.05);
      const edge = 1 - ease(0.30, 1.22, xEdge ** 2.25 + yEdge ** 2.4 + (folds - 0.5) * 0.24 + detail * 0.08);
      const fade = edge * ease(0, 0.09, u) * ease(0, 0.09, 1 - u) * ease(0, 0.09, v) * ease(0, 0.09, 1 - v);
      if (fade <= 0) continue;
      // 浓核：靠近核心更浓，形成纵深焦点
      const dc = Math.hypot(u - coreX, (v - coreY) * 1.2);
      const coreBoost = ease(0.18, 0, dc); // dc 越小越接近核，值越大
      const vein = (1 - Math.abs(Math.sin(flow * 17 + folds * 4))) ** 5;
      const vapor = noise(u * 11 + flow * 0.8, flow * 14 + 16);
      // 飞白颗粒：高频噪声制造干笔触
      const grain = noise(u * 61 + 9, v * 57 + 17);
      const density = 0.16 + 0.30 * folds + 0.16 * detail + 0.06 * vein + 0.24 * ease(0.23, 0.81, vapor) + 0.55 * coreBoost + 0.10 * grain;
      // 水痕沉积边：边缘处（edge 接近 0 但 >0）增加一圈略深的沉积线，模拟水彩干湿交界
      const rim = ease(0.06, 0.0, edge) * 0.5; // edge 很小（边缘）时 rim 较大
      const i = (py * cw + px) * 4;
      // 浓核处主题色更饱和（混合比例更低），边缘更淡；沉积边略加深
      const sat = 0.42 - 0.22 * coreBoost - 0.10 * rim;
      img.data[i] = mix(255, r, sat); img.data[i + 1] = mix(255, gg, sat); img.data[i + 2] = mix(255, b, sat);
      img.data[i + 3] = Math.min(255, 255 * fade * (density + rim * 0.6) * 0.72);
    }
    g.putImageData(img, 0, 0);
    return layer;
  }
  function nebulaFor(t) { if (!nebulaCache[t.id]) nebulaCache[t.id] = paintNebula(t); return nebulaCache[t.id]; }

  // ---- 语义缩放：判断当前是否显示资产名 ----
  const ratio = () => cam.scale / fitScale;

  // ---- 标签节点管理 ----
  const labelNodes = new Map();
  function place(key, cls, text, x, y, opts = {}) {
    let el = labelNodes.get(key);
    if (!el) {
      el = document.createElement(opts.click ? 'button' : 'span');
      if (opts.click) { el.type = 'button'; el.onclick = opts.click; }
      else el.setAttribute('aria-hidden', 'true');
      labelHost.appendChild(el);
      labelNodes.set(key, el);
    }
    el.className = cls;
    el.style.left = x + 'px';
    el.style.top = y + 'px';
    if (opts.theme) el.style.setProperty('--theme', opts.theme);
    if (opts.text !== el.dataset.text) {
      el.textContent = '';
      if (opts.click) { const s = document.createElement('span'); s.textContent = text; const sm = document.createElement('small'); sm.textContent = opts.count; el.append(s, sm); }
      else el.textContent = text;
      el.dataset.text = opts.text;
    }
  }

  // ---- 绘制 ----
  let hoverId = null, selectedId = null;
  const widths = new Map();
  function draw() {
    if (!ctx) return;
    ctx.clearRect(0, 0, w, h);
    // 中心深色晕染，增加星空深邃感（浅色主体 + 中心微暗）
    const bgGrad = ctx.createRadialGradient(w * 0.5, h * 0.45, 0, w * 0.5, h * 0.5, Math.max(w, h) * 0.75);
    bgGrad.addColorStop(0, 'rgba(214,228,240,0.30)');
    bgGrad.addColorStop(0.55, 'rgba(214,228,240,0.10)');
    bgGrad.addColorStop(1, 'rgba(214,228,240,0)');
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, w, h);

    // 星云（5 个主题都画双层水彩云：外层大而淡 + 内层小而浓，营造纵深）
    const counts = {};
    for (const a of items) counts[a.topic] = (counts[a.topic] || 0) + 1;
    for (const t of TOPICS) {
      const c = centers[t.id];
      const p = { x: c.x * cam.scale + cam.x, y: c.y * cam.scale + cam.y };
      if (p.x < -400 || p.x > w + 400 || p.y < -400 || p.y > h + 400) continue;
      const n = counts[t.id] || 0;
      const s = (n ? 320 : 230) * cam.scale;
      const alpha = n ? 1 : 0.45;
      ctx.globalAlpha = alpha;
      // 内层（浓核心，略缩小偏移，增强中心饱和）
      ctx.drawImage(nebulaFor(t), p.x - s * 0.4, p.y - s * 0.4 * 0.71, s * 0.8, s * 0.8 * 0.71);
      ctx.globalAlpha = alpha * 0.75;
      // 外层（淡晕染）
      ctx.drawImage(nebulaFor(t), p.x - s / 2, p.y - s / 2 * 0.71, s, s * 0.71);
      ctx.globalAlpha = 1;
    }

    // 稀疏微星（背景点缀，固定密度营造星空感）
    const screenItems = items.map(a => ({ a, ...toScreen(a) }));
    ctx.fillStyle = 'rgba(49,69,94,0.22)';
    for (let i = 0; i < 160; i++) {
      const mx = (Math.sin(i * 12.9898) * 43758.5453) % 1, my = (Math.sin(i * 78.233) * 12543.8742) % 1;
      const sx = ((mx + 1) % 1) * w, sy = ((my + 1) % 1) * h;
      const sr = i % 5 === 0 ? 1 : 0.5;
      ctx.beginPath(); ctx.arc(sx, sy, sr, 0, Math.PI * 2); ctx.fill();
    }

    // 星点
    for (const { a, x, y } of screenItems) {
      if (x < -20 || x > w + 20 || y < -20 || y > h + 20) continue;
      const selected = a.id === selectedId, hot = a.id === hoverId;
      const accent = selected || hot || a.featured;
      // 星点分层：landmark 主星更大更亮，普通星点细小，形成前后空间
      const r = selected ? 7.5 : hot ? 6.5 : a.featured ? Math.max(3.4, 5.6 * Math.min(1, cam.scale)) : Math.max(1.4, 2.4 * Math.min(1, cam.scale));
      // 主题色光晕
      if (accent || a.featured) {
        const gr = ctx.createRadialGradient(x, y, 0, x, y, r * 3.2);
        gr.addColorStop(0, `rgba(${a.glow.join(',')},0.6)`);
        gr.addColorStop(1, `rgba(${a.glow.join(',')},0)`);
        ctx.fillStyle = gr;
        ctx.beginPath(); ctx.arc(x, y, r * 3.2, 0, Math.PI * 2); ctx.fill();
      }
      // 深色实心星点
      ctx.fillStyle = selected ? '#0759ac' : '#25384e';
      ctx.globalAlpha = accent ? 1 : 0.6;
      ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
      ctx.globalAlpha = 1;
      // 星点中心高光（提升立体感）
      if (r > 2) {
        ctx.fillStyle = 'rgba(255,255,255,0.75)';
        ctx.beginPath(); ctx.arc(x - r * 0.25, y - r * 0.25, r * 0.3, 0, Math.PI * 2); ctx.fill();
      }
      if (selected || hot) {
        ctx.strokeStyle = selected ? '#0969c3' : '#6686a5';
        ctx.lineWidth = 1;
        ctx.beginPath(); ctx.arc(x, y, r + 4, 0, Math.PI * 2); ctx.stroke();
      }
      // landmark 资产加十字星光，提升"星辰"质感
      if (a.featured && !selected && !hot) {
        ctx.strokeStyle = `rgba(${a.glow.join(',')},0.65)`;
        ctx.lineWidth = 1;
        const l = r * 2.6;
        ctx.beginPath();
        ctx.moveTo(x - l, y); ctx.lineTo(x + l, y);
        ctx.moveTo(x, y - l); ctx.lineTo(x, y + l);
        ctx.stroke();
        // 斜向细光芒
        ctx.lineWidth = 0.6;
        const ld = r * 1.8;
        ctx.beginPath();
        ctx.moveTo(x - ld, y - ld); ctx.lineTo(x + ld, y + ld);
        ctx.moveTo(x + ld, y - ld); ctx.lineTo(x - ld, y + ld);
        ctx.stroke();
      }
    }

    // 标签层（语义缩放：主题标签常显，资产名放大后浮现）
    const activeKeys = new Set();
    // 主题标签（所有主题都显示，空主题数量为 0，形成完整宇宙格局）
    for (const t of TOPICS) {
      const c = centers[t.id];
      const p = { x: c.x * cam.scale + cam.x, y: (c.y - 72) * cam.scale + cam.y };
      if (p.x < 30 || p.x > w - 30 || p.y < 20 || p.y > h - 30) continue;
      const key = 'topic:' + t.id;
      const members = items.filter(a => a.topic === t.id).length;
      place(key, 'topic-label', t.name, p.x, p.y, { click: () => {}, theme: t.color, count: members, text: t.name + members });
      activeKeys.add(key);
    }
    // 选中/悬停标签
    for (const id of [selectedId, hoverId]) {
      if (!id) continue;
      const a = items.find(x => x.id === id);
      if (!a) continue;
      const p = toScreen(a);
      const key = 'asset:' + id;
      place(key, 'node-label' + (id === selectedId ? ' selected' : ''), a.title, Math.max(90, Math.min(w - 90, p.x)), Math.max(24, p.y - 30), { theme: a.color, text: a.title });
      activeKeys.add(key);
    }
    // 语义缩放：默认视角显示 featured landmark 资产名，放大后逐步显示更多
    const r = ratio();
    if (r >= 1.0) {
      ctx.font = '12px system-ui, sans-serif';
      const limit = r < 1.2 ? 8 : r < 1.6 ? 16 : r < 2.2 ? 32 : 60;
      // 默认（未放大）时只显示 featured，放大后显示全部
      const cands = r < 1.2 ? items.filter(a => a.featured) : [...items.filter(a => a.featured), ...items.filter(a => !a.featured)];
      let shown = 0;
      const reserved = [];
      const collides = (b1, b2) => b1.x < b2.x + b2.w + 4 && b1.x + b1.w + 4 > b2.x && b1.y < b2.y + b2.h + 4 && b1.y + b1.h + 4 > b2.y;
      for (const a of cands) {
        if (shown >= limit) break;
        const p = toScreen(a);
        if (p.x < 0 || p.x > w || p.y < 0 || p.y > h) continue;
        const label = a.title.length > 16 ? a.title.slice(0, 16) + '…' : a.title;
        if (!widths.has(label)) widths.set(label, ctx.measureText(label).width);
        const bw = Math.min(160, Math.ceil(widths.get(label)) + 12), bh = 20;
        const box = { x: p.x + 10, y: p.y - bh / 2, w: bw, h: bh };
        if (box.x < 5 || box.x + box.w > w - 5 || box.y < 5 || box.y + box.h > h - 5) continue;
        if (reserved.some(b => collides(box, b))) continue;
        reserved.push(box);
        const key = 'name:' + a.id;
        place(key, 'asset-name' + (a.featured ? ' landmark' : ''), label, box.x + bw / 2, box.y + bh / 2, { theme: a.color, text: label });
        activeKeys.add(key);
        shown++;
      }
    }
    // 移除不再显示的标签
    for (const [key, el] of labelNodes) if (!activeKeys.has(key)) { el.remove(); labelNodes.delete(key); }

    // 缩放比例
    const zoomEl = document.getElementById('zoom-value');
    if (zoomEl) zoomEl.textContent = Math.round(cam.scale / fitScale * 100) + '%';
  }

  // ---- 交互 ----
  function resize() {
    const r = host.getBoundingClientRect();
    if (!r.width || !r.height) return;
    w = r.width; h = r.height;
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (!initialized) { fitCamera(); initialized = true; }
    draw();
  }
  const xy = e => { const r = canvas.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
  const hit = p => { let found = null, min = 16; for (const a of items) { const q = toScreen(a); const d = Math.hypot(q.x - p.x, q.y - p.y); if (d < min) { min = d; found = a; } } return found; };
  const pointers = new Map(); let start = null, moved = false, pinch = null;

  const zoomBy = (p, factor) => {
    const wcx = (p.x - cam.x) / cam.scale, wcy = (p.y - cam.y) / cam.scale;
    cam.scale = Math.max(0.2, Math.min(5, cam.scale * factor));
    cam.x = p.x - wcx * cam.scale; cam.y = p.y - wcy * cam.scale;
    draw();
  };
  canvas.addEventListener('wheel', e => { e.preventDefault(); zoomBy(xy(e), Math.exp(Math.max(-0.5, Math.min(0.5, -e.deltaY * 0.0016)))); }, { passive: false });
  canvas.addEventListener('pointerdown', e => {
    canvas.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, xy(e)); start = { p: xy(e), c: { ...cam } }; moved = false;
    if (pointers.size === 2) { const [a, b] = [...pointers.values()]; pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), c: { ...cam } }; }
  });
  canvas.addEventListener('pointermove', e => {
    const p = xy(e);
    if (!pointers.has(e.pointerId)) { const a = hit(p), id = a?.id || null; if (id !== hoverId) { hoverId = id; draw(); } return; }
    pointers.set(e.pointerId, p);
    if (pointers.size === 2 && pinch) {
      const [a, b] = [...pointers.values()];
      const z = Math.hypot(a.x - b.x, a.y - b.y) / Math.max(1, pinch.d);
      const cx = (a.x + b.x) / 2, cy = (a.y + b.y) / 2;
      const wcx = (cx - pinch.c.x) / pinch.c.scale, wcy = (cy - pinch.c.y) / pinch.c.scale;
      cam.scale = Math.max(0.2, Math.min(5, pinch.c.scale * z)); cam.x = cx - wcx * cam.scale; cam.y = cy - wcy * cam.scale;
      moved = true; draw();
    } else if (start) {
      const dx = p.x - start.p.x, dy = p.y - start.p.y;
      if (Math.hypot(dx, dy) > 4) moved = true;
      cam.x = start.c.x + dx; cam.y = start.c.y + dy; draw();
    }
  });
  const end = e => {
    const wasPinch = !!pinch, p = xy(e);
    pointers.delete(e.pointerId);
    if (!moved && !wasPinch) { const a = hit(p); if (a) { selectedId = a.id; draw(); window.location.href = '/assets/' + a.id; } }
    pinch = null;
    if (pointers.size) { const a = [...pointers.values()][0]; start = { p: a, c: { ...cam } }; moved = true; }
  };
  canvas.addEventListener('pointerup', end);
  canvas.addEventListener('pointercancel', end);
  canvas.addEventListener('pointerleave', () => { hoverId = null; draw(); });

  document.getElementById('zoom-in')?.addEventListener('click', () => zoomBy({ x: w / 2, y: h / 2 }, 1.25));
  document.getElementById('zoom-out')?.addEventListener('click', () => zoomBy({ x: w / 2, y: h / 2 }, 0.8));
  document.getElementById('fit-view')?.addEventListener('click', () => { fitCamera(); draw(); });
  document.getElementById('map-list')?.addEventListener('click', () => document.getElementById('asset-list-panel')?.scrollIntoView({ behavior: 'smooth' }));

  new ResizeObserver(resize).observe(host);
  resize(); draw();
})();

/* Real-time star geometry. The inline orbit remains visible until first paint. */
(() => {
  'use strict';
  const hero = document.querySelector('.hero');
  const canvas = document.querySelector('#stars');
  const spiral = document.querySelector('#spiral');
  const ctx = canvas?.getContext('2d');
  if (!ctx || !spiral || !hero) return;

  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  let w, h, size, viewX, viewY, rotationCos, rotationSin;
  let time = 0, last = 0, raf = 0, onScreen = true;
  let seed = 17;
  const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
  const normal = () => Math.sqrt(-2 * Math.log(Math.max(.00001, random()))) * Math.cos(2 * Math.PI * random());
  const pointer = { x: -2000, y: -2000, active: false, tiltX: 0, tiltY: 0 };

  // Share the exact six cubic curves with the no-script preview. Sample at
  // equal distances once, then interpolate smoothly without DOM reads in draw.
  const length = spiral.getTotalLength();
  const segments = 960;
  const points = Array.from({ length: segments + 1 }, (_, i) => spiral.getPointAtLength(length * i / segments));
  const samples = points.slice(0, -1).map(({ x, y }, i) => {
    const dx = points[i+1].x - x, dy = points[i+1].y - y;
    const span = Math.hypot(dx, dy) || 1;
    return { x: x/1000, y: y/1000, tx: dx/span, ty: dy/span };
  });
  samples.push({ ...samples.at(-1), x: points.at(-1).x/1000, y: points.at(-1).y/1000 });

  const colors = ['#126959', '#276a98', '#087d82', '#a75b23'];
  const sprites = colors.map(color => {
    const c = document.createElement('canvas');
    c.width = c.height = 64;
    const g = c.getContext('2d'), r = g.createRadialGradient(32, 32, 0, 32, 32, 32);
    r.addColorStop(0, color);
    r.addColorStop(.16, color);
    r.addColorStop(.21, color + '45');
    r.addColorStop(.32, color + '09');
    r.addColorStop(1, color + '00');
    g.fillStyle = r;
    g.fillRect(0, 0, 64, 64);
    return c;
  });
  const stars = Array.from({ length: 6000 }, (_, i) => ({
    u: random(), off: normal() * (i%3 === 0 ? .011 : .0035) + (i%2 ? .007 : -.007),
    z: normal() * .016, r: random() < .055 ? 1.8 + random()*2.8 : .3 + random()*.85,
    color: random() < .075 ? 3 : Math.floor(random()*3), phase: random()*6.28, speed: .0009 + random()*.0009,
    dx: 0, dy: 0, vx: 0, vy: 0
  }));
  const field = Array.from({ length: 250 }, () => ({ x: random(), y: random(), r: .3 + random()*.7, phase: random()*6.28 }));
  const core = Array.from({ length: 130 }, () => {
    const angle = random()*Math.PI*2, r = Math.pow(random(), 2)*.038;
    return { x: Math.cos(angle)*r, y: Math.sin(angle)*r, r: .5 + random()*2.4, phase: random()*6.28 };
  });

  const projected = { x: 0, y: 0 };
  function project(x, y, z) {
    x -= .53;
    y -= .60;
    const scale = size * (1 + z*.7);
    projected.x = viewX + (x*rotationCos - y*rotationSin + z*pointer.tiltX)*scale;
    projected.y = viewY + (x*rotationSin + y*rotationCos + z*pointer.tiltY)*scale;
    return projected;
  }
  function sprite(x, y, r, color, alpha) {
    ctx.globalAlpha = Math.min(1, Math.max(0, alpha));
    ctx.drawImage(sprites[color], x-r*5, y-r*5, r*10, r*10);
  }
  function draw(dt) {
    ctx.globalCompositeOperation = 'source-over';
    ctx.clearRect(0, 0, w, h);
    const ease = 1 - Math.exp(-dt*3);
    pointer.tiltX += ((pointer.active ? (pointer.x/w-.5)*1.8 : 0) - pointer.tiltX)*ease;
    pointer.tiltY += ((pointer.active ? (pointer.y/h-.5)*1.8 : 0) - pointer.tiltY)*ease;
    // Bound the rotation so the tail stays on screen on wide displays.
    const angle = Math.sin(time*.075)*.045 + Math.sin(time*.035)*.065;
    rotationCos = Math.cos(angle);
    rotationSin = Math.sin(angle);
    for (const p of field) sprite(p.x*w+pointer.tiltX*4, p.y*h+pointer.tiltY*4, p.r, 1, .22 + .12*Math.sin(time*.6+p.phase));

    ctx.beginPath();
    for (const a of samples) {
      const point = project(a.x, a.y, 0);
      ctx.lineTo(point.x, point.y);
    }
    ctx.globalAlpha = .26;
    ctx.strokeStyle = '#218f91';
    ctx.lineWidth = 1;
    ctx.stroke();
    const limit = w<700 ? 3400 : 6000, range = w<700 ? 95 : 145;
    const step = Math.min(dt*60, 2), friction = Math.pow(.89, step);
    for (let i=0; i<limit; i++) {
      const p = stars[i], u = (p.u + time*p.speed)%1;
      const index = u*segments, base = Math.floor(index), blend = index-base;
      const a = samples[base], b = samples[base+1];
      const x = a.x+(b.x-a.x)*blend, y = a.y+(b.y-a.y)*blend;
      const tx = a.tx+(b.tx-a.tx)*blend, ty = a.ty+(b.ty-a.ty)*blend;
      const offset = p.off + Math.sin(time*.5+p.phase)*.0012;
      const pos = project(x-ty*offset, y+tx*offset, p.z);
      const mx = pos.x+p.dx-pointer.x, my = pos.y+p.dy-pointer.y;
      const dist = Math.hypot(mx, my), influence = pointer.active ? Math.max(0, 1-dist/range) : 0;
      if (step) {
        const force = influence*influence*1.9;
        p.vx = (p.vx + (mx/(dist||1)*force - p.dx*.012)*step)*friction;
        p.vy = (p.vy + (my/(dist||1)*force - p.dy*.012)*step)*friction;
        p.dx += p.vx*step;
        p.dy += p.vy*step;
      }
      const fade = Math.min(1, u*45, (1-u)*45);
      const twinkle = .8 + .2*Math.sin(time*(.65+p.speed*200)+p.phase);
      const r = p.r*Math.min(1, Math.max(.42, size/650))*(1+influence*.8);
      const sx = pos.x+p.dx, sy = pos.y+p.dy;
      sprite(sx, sy, r, p.color, fade*twinkle*((p.r>1.5 ? 1 : .65) + influence*.6));
      if (p.r>4.2) {
        ctx.globalAlpha = .38*fade;
        ctx.strokeStyle = colors[p.color];
        ctx.lineWidth = .7;
        ctx.beginPath();
        ctx.moveTo(sx-r*3, sy);
        ctx.lineTo(sx+r*3, sy);
        ctx.moveTo(sx, sy-r*4);
        ctx.lineTo(sx, sy+r*4);
        ctx.stroke();
      }
    }
    const a = time*.045, cos = Math.cos(a), sin = Math.sin(a);
    for (const p of core) {
      const q = project(.53+p.x*cos-p.y*sin, .60+p.x*sin+p.y*cos, 0);
      sprite(q.x, q.y, p.r*Math.min(.8, size/880), 1, .55+.2*Math.sin(time+p.phase));
    }
    ctx.globalAlpha = 1;
  }

  function resize() {
    w = hero.clientWidth;
    h = hero.clientHeight;
    // Read the preview's CSS-defined camera at every size, including zoom.
    const orbit = spiral.ownerSVGElement.getBoundingClientRect();
    const box = hero.getBoundingClientRect();
    size = orbit.width;
    viewX = orbit.left - box.left + size*.53;
    viewY = orbit.top - box.top + size*.60;
    const dpr = Math.min(devicePixelRatio || 1, 1.75);
    canvas.width = Math.round(w*dpr);
    canvas.height = Math.round(h*dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    draw(0);
  }
  function frame(now) {
    const dt = last ? Math.min((now-last)/1000, .04) : .016;
    last = now;
    time += dt;
    draw(dt);
    raf = requestAnimationFrame(frame);
  }
  function updateMotion() {
    if (reduced.matches || !onScreen || document.hidden) {
      cancelAnimationFrame(raf);
      raf = last = 0;
    } else if (!raf) {
      raf = requestAnimationFrame(frame);
    }
  }
  hero.addEventListener('pointermove', e => {
    if (reduced.matches) return;
    const r = hero.getBoundingClientRect();
    pointer.x = e.clientX-r.left;
    pointer.y = e.clientY-r.top;
    pointer.active = !e.target.closest('button,a');
  });
  hero.addEventListener('pointerleave', () => { pointer.active = false; });
  hero.addEventListener('pointerup', e => { if (e.pointerType==='touch') pointer.active = false; });
  reduced.addEventListener('change', updateMotion);
  new IntersectionObserver(entries => {
    onScreen = entries[0].isIntersecting;
    updateMotion();
  }).observe(hero);
  document.addEventListener('visibilitychange', updateMotion);
  window.addEventListener('resize', resize);
  resize();
  canvas.dataset.painted = '';
  updateMotion();
})();

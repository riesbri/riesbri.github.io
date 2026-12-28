// The page's animations. The artwork is drawn by the processor into small canvases, and the
// graphics chip only has to show them. Animating the SVGs directly made Chrome hang the GPU
// on an M4 Mac, so keep vector artwork out of the page's own animations.
(() => {
  const root = document.documentElement;
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const $ = (selector, parent = document) => parent.querySelector(selector);
  const $$ = (selector, parent = document) => [...parent.querySelectorAll(selector)];
  const clamp = (value, low, high) => Math.min(high, Math.max(low, value));
  const mix = (a, b, t) => a + (b - a) * t;
  const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
  const INK = '#1c211f', density = Math.min(devicePixelRatio || 1, 2);
  // willReadFrequently asks for a canvas in ordinary memory, drawn without the GPU.
  const paper = canvas => canvas.getContext('2d', { willReadFrequently: true });

  /* ---------- Easing, for canvas drawings and for CSS ---------- */
  function springEasing(bounce) {
    const points = [];
    for (let i = 0; i <= 40; i++) points.push(i === 40 ? 1 : +(1 - Math.exp(-6.5 * i / 40) * Math.cos(bounce * i / 40)).toFixed(4));
    return `linear(${points})`;
  }
  const soft = springEasing(6), lively = springEasing(11), glide = 'cubic-bezier(.16, 1, .3, 1)';
  const curves = {};
  function curve(easing) {
    if (curves[easing]) return curves[easing];
    if (easing === 'linear') return curves[easing] = t => t;
    const numbers = (easing.match(/-?[\d.]+(?=[,)\s]|$)/g) || []).map(Number);
    if (easing.startsWith('linear(')) return curves[easing] = t => {
      const at = clamp(t, 0, 1) * (numbers.length - 1), i = Math.min(Math.floor(at), numbers.length - 2);
      return mix(numbers[i], numbers[i + 1], at - i);
    };
    const [x1, y1, x2, y2] = { 'ease-out': [0, 0, .58, 1], 'ease-in': [.42, 0, 1, 1], 'ease-in-out': [.42, 0, .58, 1] }[easing] || numbers;
    const bezier = (a, b, u) => 3 * a * u * (1 - u) ** 2 + 3 * b * u * u * (1 - u) + u ** 3;
    return curves[easing] = t => {
      if (t <= 0 || t >= 1) return clamp(t, 0, 1);
      let low = 0, high = 1;
      for (let i = 0; i < 18; i++) { const u = (low + high) / 2; if (bezier(x1, x2, u) < t) low = u; else high = u; }
      return bezier(y1, y2, (low + high) / 2);
    };
  }

  /* ---------- A small scene: the subset of SVG that the artwork uses ---------- */
  const radians = Math.PI / 180;
  const parse = text => [...String(text).matchAll(/(\w+)\(([^)]*)\)/g)].map(([, name, values]) => [name, values.trim().split(/[\s,]+/).map(parseFloat)]);
  function apply(ctx, list) {
    for (const [name, v] of list) {
      if (name === 'translate') ctx.translate(v[0], v[1] || 0);
      else if (name === 'translateX') ctx.translate(v[0], 0);
      else if (name === 'translateY') ctx.translate(0, v[0]);
      else if (name === 'scale') ctx.scale(v[0], v[1] ?? v[0]);
      else if (name === 'skewX') ctx.transform(1, 0, Math.tan(v[0] * radians), 1, 0, 0);
      else if (name === 'rotate') { if (v.length > 1) ctx.translate(v[1], v[2]); ctx.rotate(v[0] * radians); if (v.length > 1) ctx.translate(-v[1], -v[2]); }
    }
  }
  const measure = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  let clock = 0;

  class Shape {
    constructor(tag, attrs = {}) { this.tag = tag; this.attrs = attrs; this.children = []; this.tweens = []; this.cache = {}; }
    static from(element) {
      const shape = new Shape(element.tagName, Object.fromEntries([...element.attributes].map(({ name, value }) => [name, value])));
      const color = element.getAttribute('style')?.match(/color:\s*([^;]+)/);
      if (color) shape.attrs.color = color[1];
      shape.children = [...element.children].map(Shape.from);
      return shape;
    }
    setAttribute(name, value) {
      if (this.attrs[name] === value) return;
      this.attrs[name] = value;
      if (name === 'transform') this.cache.transform = null;
      else if (!/^(fill|stroke|opacity|display|color)/.test(name)) this.cache.path = null;
    }
    removeAttribute(name) { delete this.attrs[name]; }
    replaceChildren() { this.children = []; }
    all(test, found = []) { if (test(this)) found.push(this); for (const child of this.children) child.all(test, found); return found; }
    // The same call as element.animate(), on the scene's own clock.
    animate(frames, { duration, delay = 0, easing = 'linear', fill = 'none', transformOrigin }) {
      const { offset, ...properties } = frames, tracks = {};
      for (const name in properties) {
        const values = properties[name];
        tracks[name] = { at: values.map((_, i) => offset?.[i] ?? i / (values.length - 1)), values };
        if (name === 'transform') {
          const full = parse(values.find(value => value !== 'none'));
          const lists = values.map(value => value === 'none' ? full.map(([name, v]) => [name, v.map(() => name === 'scale' ? 1 : 0)]) : parse(value));
          // "none" to "scale() rotate()" and back only blends when the lists match.
          const longest = lists.reduce((a, b) => b.length > a.length ? b : a);
          tracks[name].values = lists.map(list => longest.map(([name, v], i) => list[i] || [name, v.map(() => name === 'scale' ? 1 : 0)]));
        }
      }
      this.tweens.push({ start: clock + delay / 1000, duration: duration / 1000, ease: curve(easing), fill, tracks, origin: transformOrigin?.split(' ').map(parseFloat) });
    }
    moving() {
      const state = {};
      this.tweens = this.tweens.filter(tween => tween.fill === 'forwards' || tween.fill === 'both' || clock < tween.start + tween.duration);
      for (const { start, duration, ease, fill, tracks, origin } of this.tweens) {
        if (clock < start && fill !== 'backwards' && fill !== 'both') continue;
        const t = ease(clamp((clock - start) / duration, 0, 1));
        for (const name in tracks) {
          const { at, values } = tracks[name];
          let i = 0;
          while (i < at.length - 2 && t > at[i + 1]) i++;
          const f = (t - at[i]) / (at[i + 1] - at[i]), a = values[i], b = values[i + 1];
          state[name] = name === 'transform' ? a.map(([fn, v], k) => [fn, v.map((x, n) => mix(x, b[k][1][n] ?? x, f))]) : mix(a, b, f);
          if (name === 'transform') state.origin = origin;
        }
      }
      return state;
    }
    path() {
      if (this.cache.path) return this.cache.path;
      const a = this.attrs, n = name => parseFloat(a[name]) || 0, path = new Path2D(this.tag === 'path' ? a.d : undefined);
      if (this.tag === 'circle' || this.tag === 'ellipse') path.ellipse(n('cx'), n('cy'), n('rx') || n('r'), n('ry') || n('r'), 0, 0, Math.PI * 2);
      if (this.tag === 'rect') { if (n('rx')) path.roundRect(n('x'), n('y'), n('width'), n('height'), n('rx')); else path.rect(n('x'), n('y'), n('width'), n('height')); }
      return this.cache.path = path;
    }
    length() {
      if (this.cache.length) return this.cache.length;
      measure.setAttribute('d', this.attrs.d);
      return this.cache.length = measure.getTotalLength();
    }
  }

  function render(ctx, shape, inherited, scene) {
    const a = shape.attrs;
    if (a.display === 'none' || shape.tag === 'defs' || shape.tag === 'title') return;
    const moving = shape.tweens.length ? shape.moving() : {};
    const opacity = (a.opacity === undefined ? 1 : +a.opacity) * (moving.opacity ?? 1);
    if (opacity <= .003) return;
    const style = { ...inherited };
    for (const name of ['fill', 'stroke', 'stroke-width', 'color']) if (a[name] !== undefined) style[name] = a[name];
    ctx.save();
    if (moving.transform) {
      const [x, y] = moving.origin || [0, 0];
      ctx.translate(x, y); apply(ctx, moving.transform); ctx.translate(-x, -y);
    }
    if (a.transform) apply(ctx, shape.cache.transform ||= parse(a.transform));
    if (a['clip-path']) {
      const clip = scene.ids[a['clip-path'].slice(5, -1)].children[0];
      ctx.clip(clip.path());
    }
    if (opacity < 1 && a['data-in'] && shape.children.length) {
      // Fade a whole object, not each of its overlapping parts.
      const layer = scene.layer ||= document.createElement('canvas');
      layer.width = ctx.canvas.width; layer.height = ctx.canvas.height;
      const inner = paper(layer);
      inner.setTransform(ctx.getTransform());
      inner.lineCap = inner.lineJoin = 'round';
      for (const child of shape.children) render(inner, child, style, scene);
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalAlpha *= opacity;
      ctx.drawImage(layer, 0, 0);
      ctx.restore();
      return;
    }
    ctx.globalAlpha *= opacity;
    if (shape.tag === 'use') render(ctx, scene.ids[a.href.slice(1)], style, scene);
    else if (shape.tag === 'g' || shape.tag === 'svg') for (const child of shape.children) render(ctx, child, style, scene);
    else {
      const colour = value => value === 'currentColor' ? style.color : value?.startsWith('url(') ? scene.patterns[value.slice(5, -1)] : value;
      const path = shape.path(), width = parseFloat(style['stroke-width']);
      if (style.fill && style.fill !== 'none') { ctx.fillStyle = colour(style.fill); ctx.fill(path); }
      if (style.stroke && style.stroke !== 'none' && width > 0) {
        let show = true;
        if (a['stroke-dasharray']) {
          const length = shape.length(), offset = moving.strokeDashoffset ?? 0;
          show = Math.abs(offset) < .999;
          ctx.setLineDash([length, length]); ctx.lineDashOffset = offset * length;
        }
        if (show) { ctx.strokeStyle = colour(style.stroke); ctx.lineWidth = width; ctx.stroke(path); }
      }
    }
    ctx.restore();
  }

  function texture(ctx, scale, size, angle, paint) {
    const tile = document.createElement('canvas'), [w, h] = size;
    tile.width = Math.max(2, Math.round(w * scale)); tile.height = Math.max(2, Math.round(h * scale));
    const inner = paper(tile);
    inner.scale(tile.width / w, tile.height / h);
    inner.fillStyle = INK;
    paint(inner);
    const pattern = ctx.createPattern(tile, 'repeat');
    pattern.setTransform(new DOMMatrix().rotate(angle).scale(w / tile.width, h / tile.height));
    return pattern;
  }

  /* ---------- Pieces below the fold rise into place ---------- */
  const watcher = new IntersectionObserver(entries => {
    for (const { isIntersecting, target } of entries) if (isIntersecting) release(target);
  }, { rootMargin: '0px 0px -7% 0px' });
  function release(element) {
    watcher.unobserve(element);
    if (!element.classList.contains('wait')) return;
    element.classList.add('arrive');
    element.classList.remove('wait');
    setTimeout(() => element.classList.remove('arrive'), 1500);
  }
  const waits = [];
  function arrive(element, lean = 0, delay = 0) {
    if (element.getBoundingClientRect().top < innerHeight * .9) return;
    element.style.setProperty('--lean', lean + 'deg');
    element.style.setProperty('--delay', delay + 's');
    element.classList.add('wait');
    waits.push(element);
    watcher.observe(element);
  }
  const wide = innerWidth > 760;
  for (const heading of $$('section > h2')) arrive(heading);
  for (const card of $$('.card')) {
    const column = [...card.parentElement.children].indexOf(card) % (card.closest('.projects') ? 3 : 2);
    arrive(card, column % 2 ? 2 : -2, wide ? column * .09 : 0);
  }
  $$('.more').forEach(more => arrive(more));
  $$('.about > div').forEach((column, index) => arrive(column, 0, wide ? index * .09 : 0));
  addEventListener('beforeprint', () => waits.forEach(release));

  /* ---------- The bubble greets in each language ---------- */
  const greeting = $('.greeting text'), languages = $$('[data-hello]');
  let speaking = 0, hovered = false;
  function speak(index) {
    speaking = index;
    languages.forEach((row, i) => row.classList.toggle('speaking', i === index));
    greeting.textContent = languages[index].dataset.hello;
  }
  setInterval(() => {
    const { top, bottom } = greeting.getBoundingClientRect();
    if (bottom > 0 && top < innerHeight && !hovered && !document.hidden && !root.classList.contains('still')) speak((speaking + 1) % languages.length);
  }, 2300);
  languages.forEach((row, index) => {
    row.addEventListener('pointerenter', () => { hovered = true; speak(index); });
    row.addEventListener('pointerleave', () => { hovered = false; });
  });

  /* ---------- The computer ---------- */
  const picture = $('.stage .art'), stage = $('.stage');
  const desk = Shape.from($('#rig').content.firstElementChild);
  const part = {};
  desk.all(shape => { if (shape.attrs.id) part[shape.attrs.id] = shape; });
  const twinkles = desk.all(shape => shape.attrs.class === 'twinkle');
  const draw = (parent, tag, attrs) => { const shape = new Shape(tag, attrs); parent.children.push(shape); return shape; };
  const breakButton = $('#break'), breakLabel = $('span', breakButton);
  const fail = $('.fail'), letters = $$('b', fail), underline = $('svg path', fail);

  // Damped springs, stepped by the frame loop.
  class Spring {
    constructor(value, stiffness = 170, damping = 17) { Object.assign(this, { value, target: value, speed: 0, stiffness, damping }); }
    step(dt) {
      this.speed += (this.stiffness * (this.target - this.value) - this.damping * this.speed) * dt;
      this.value += this.speed * dt;
    }
  }
  const rig = {
    lookX: new Spring(0, 120, 17), lookY: new Spring(0, 120, 17),
    tilt: new Spring(0, 130, 9), hop: new Spring(0, 260, 13), squash: new Spring(0, 330, 13),
    handX: new Spring(0, 90, 9), handY: new Spring(0, 90, 9), handTurn: new Spring(0, 80, 8),
    mugY: new Spring(0, 320, 13), mugTurn: new Spring(0, 240, 10),
    orange: new Spring(0, 360, 14), blue: new Spring(0, 420, 18),
    lids: new Spring(1, 900, 48), bugX: new Spring(0, 160, 20), bugY: new Spring(0, 160, 20)
  };
  let events = [], mode = 'idle', nextBlink = 3.6, nextGlance = 0, waveStart = -9, pumpStart = -9;
  let pointer = null, pointerTime = -9, scrollTime = -9, bugStart = -1, glitch = 0, glitchFrame = 0, smokeStart = -9, crawl = null;
  const after = (seconds, action) => events.push({ time: clock + seconds, action });

  function pick(kind, name) {
    for (const option of desk.all(node => node.attrs['data-' + kind])) {
      if (option.attrs['data-' + kind] === name) option.removeAttribute('display');
      else option.setAttribute('display', 'none');
    }
  }
  let expression = '';
  // Expressions change behind closed eyes, as a hand-drawn character would.
  function face(eyes, mouth) {
    if (expression === eyes + mouth) return;
    expression = eyes + mouth;
    rig.lids.target = .04;
    after(.07, () => { pick('eyes', eyes); pick('mouth', mouth); rig.lids.target = 1; });
  }
  function beam(width, height) {
    const w = 180 * width, h = 125 * height;
    part['beam-rect'].setAttribute('x', 255 - w / 2);
    part['beam-rect'].setAttribute('y', 157 - h / 2);
    part['beam-rect'].setAttribute('width', w);
    part['beam-rect'].setAttribute('height', h);
  }
  let power = null; // the picture opens from a bright line, like a cathode-ray tube
  function boot() { power = clock; beam(0, 0); }
  function burst(x, y, count = 10) {
    part.burst.setAttribute('transform', `translate(${x} ${y})`);
    part.burst.replaceChildren();
    for (let i = 0; i < count; i++) {
      const ray = draw(part.burst, 'path', { d: 'M22 0H38', 'stroke-dasharray': 1, transform: `rotate(${i * 360 / count})` });
      ray.animate({ strokeDashoffset: [1, 0, -1], opacity: [1, 1, 0] }, { duration: 480, easing: 'ease-out', fill: 'both' });
    }
  }

  /* The last word of the headline fails with the computer. */
  const poses = [
    ['translate(.02em, .03em) rotate(9deg)', '40% 80%'],
    ['translate(.1em, .06em) rotate(-17deg)', '50% 80%'],
    ['translate(.15em, .05em) rotate(13deg)', '50% 80%'],
    ['translate(.27em, .05em) rotate(68deg)', '50% 78%'],
    ['translate(.95em, .05em) rotate(400deg)', '50% 76%']
  ];
  let fallen = [];
  function collapse() {
    fallen = letters.map((letter, index) => {
      const [transform, transformOrigin] = poses[index];
      letter.style.transformOrigin = transformOrigin;
      return letter.animate([
        { transform: 'none', easing: 'cubic-bezier(.5, 0, .9, .5)' },
        { transform, offset: .5, easing: 'ease-out' },
        { transform: `${transform} translateY(-.045em)`, offset: .68, easing: 'ease-in' },
        { transform }
      ], { duration: index === 4 ? 900 : 620, delay: [130, 40, 90, 0, 170][index], fill: 'both' });
    });
    fallen.push(underline.animate({ transform: ['none', 'translateY(5px) scaleY(1.5) rotate(3deg)', 'translateY(2px) rotate(1.5deg)'] }, { duration: 600, delay: 260, fill: 'both', easing: 'ease-out' }));
  }
  function repair() {
    letters.forEach((letter, index) => {
      letter.animate({ transform: [poses[index][0], `translateY(-.16em) rotate(${index % 2 ? 4 : -4}deg)`, 'none'], offset: [0, .3, 1] }, { duration: 850, delay: index * 45, easing: 'ease-out', fill: 'backwards' });
    });
    for (const animation of fallen) animation.cancel();
    sweep(250);
  }
  function sweep(delay) {
    underline.animate({ clipPath: ['inset(-10px 100% -10px 0)', 'inset(-10px 0 -10px 0)'] }, { duration: 650, delay, easing: glide, fill: 'backwards' });
  }

  // From the vents, under the smile, to the corner of the screen.
  const route = [[126, 192], [150, 224], [176, 212], [205, 203], [240, 208], [276, 203], [312, 189]];
  function along(points, t) {
    const at = clamp(t, 0, .9999) * (points.length - 1), i = Math.floor(at), f = at - i;
    const p = n => points[clamp(n, 0, points.length - 1)];
    return [0, 1].map(k => .5 * (2 * p(i)[k] + (p(i + 1)[k] - p(i - 1)[k]) * f
      + (2 * p(i - 1)[k] - 5 * p(i)[k] + 4 * p(i + 1)[k] - p(i + 2)[k]) * f * f
      + (3 * p(i)[k] - p(i - 1)[k] - 3 * p(i + 1)[k] + p(i + 2)[k]) * f ** 3));
  }

  const status = (label, state = '') => {
    breakLabel.textContent = label;
    breakButton.className = state;
    breakButton.setAttribute('aria-disabled', state === 'busy');
  };

  /* A bug gets in, the machine fails, it finds the cause and recovers. */
  function incident() {
    if (mode !== 'idle' || root.classList.contains('still')) return;
    mode = 'incident';
    waveStart = -9;
    status('Uh-oh…', 'busy');
    bugStart = clock;
    crawl = 0;
    part.bug.removeAttribute('display');
    after(.45, () => face('open', 'oh'));
    after(2.35, () => { // bite
      rig.tilt.speed += 40;
    });
    after(2.55, () => {
      mode = 'failed';
      glitch = 1;
      smokeStart = clock;
      expression = 'dead';
      pick('eyes', 'dead'); pick('mouth', 'dead');
      rig.lids.value = rig.lids.target = 1;
      rig.tilt.speed += 150; rig.hop.speed -= 170; rig.mugY.speed -= 190; rig.mugTurn.speed += 130;
      rig.handX.target = -30; rig.handY.target = 74; rig.handTurn.target = 118;
      part.flash.animate({ opacity: [.95, 0] }, { duration: 200 });
      collapse();
      status('Debugging…', 'busy');
    });
    after(3.7, () => { glitch = .16; });
    after(3.95, () => {
      part.finder.removeAttribute('display');
      finder = { start: clock };
    });
    after(5.55, () => {
      rig.tilt.speed -= 60;
      const [x, y] = [rig.bugX.value, rig.bugY.value];
      burst(x, y);
      part['bug-body'].animate({ transform: ['none', 'scale(1.5) rotate(90deg)', 'scale(0) rotate(240deg)'] }, { duration: 300, easing: 'ease-in', fill: 'forwards' });
    });
    after(5.85, () => {
      finder = null;
      part.finder.setAttribute('display', 'none');
      part.bug.setAttribute('display', 'none');
      part['bug-body'].tweens = [];
      crawl = null;
      glitch = 0;
      mode = 'fixed';
      expression = 'happy';
      pick('eyes', 'happy'); pick('mouth', 'grin');
      boot();
      status('Fixed', 'fixed');
      rig.handX.target = rig.handY.target = rig.handTurn.target = 0;
      part.fixed.setAttribute('transform', 'translate(312 192)');
      part.fixed.removeAttribute('display');
      part.fixed.children[0].animate({ transform: ['scale(0)', 'none'] }, { duration: 650, easing: lively });
      part['fixed-tick'].setAttribute('stroke-dasharray', 1);
      part['fixed-tick'].animate({ strokeDashoffset: [1, 0] }, { duration: 320, delay: 220, fill: 'backwards', easing: 'ease-out' });
      repair();
    });
    after(6.15, () => { pumpStart = clock; rig.hop.speed -= 260; rig.squash.speed -= .8; rig.mugY.speed -= 90; });
    after(6.7, () => { rig.hop.speed -= 200; rig.tilt.speed += 50; });
    after(8.1, () => {
      part.fixed.animate({ opacity: [1, 0] }, { duration: 250, fill: 'forwards' });
      after(.27, () => { part.fixed.setAttribute('display', 'none'); part.fixed.tweens = []; });
      face('open', 'smile');
      status('Break it again');
      mode = 'idle';
    });
  }
  let finder = null;

  const steam = (x, phase, height) => {
    const points = [];
    for (let i = 0; i <= 8; i++) {
      const t = i / 8;
      points.push(`${(x + Math.sin(t * 5.2 - clock * 2.3 + phase) * (2.5 + 5.5 * t) + t * 3).toFixed(1)} ${(273 - t * height).toFixed(1)}`);
    }
    return 'M' + points[0] + 'L' + points.slice(1).join('L');
  };

  function pose(dt) {
    clock += dt;
    const due = events.filter(event => event.time <= clock).sort((a, b) => a.time - b.time);
    events = events.filter(event => event.time > clock);
    for (const event of due) event.action();

    // Where to look: a bug first, then the pointer, then around the room.
    if (crawl !== null) {
      crawl = smooth(.15, 2.3, clock - bugStart);
      const [x, y] = along(route, crawl), [ax, ay] = along(route, crawl + .02);
      rig.bugX.value = x; rig.bugY.value = y;
      const moving = crawl < .985 ? 1 : 0, shiver = finder ? Math.sin(clock * 70) * 1.3 : 0;
      const heading = moving ? Math.atan2(ay - y, ax - x) * 180 / Math.PI : -24 + (mode === 'failed' ? Math.sin(clock * 9) * 5 : 0);
      const size = smooth(0, .3, clock - bugStart);
      part.bug.setAttribute('transform', `translate(${x + shiver} ${y}) rotate(${heading}) scale(${size})`);
      part['bug-legs'].setAttribute('transform', `skewX(${Math.sin(clock * 42) * (moving ? 17 : 4)})`);
      rig.lookX.target = clamp((x - 258) / 4.2, -15, 15);
      rig.lookY.target = clamp((y - 150) / 6, -8, 9);
    } else if (pointer && clock - pointerTime < 3.5) {
      const box = deskBox;
      const dx = pointer.x - (box.left + box.width * .5), dy = pointer.y - (box.top + box.height * .37);
      const distance = Math.hypot(dx, dy) || 1, pull = 1 - Math.exp(-distance / 240);
      rig.lookX.target = dx / distance * 17 * pull;
      rig.lookY.target = dy / distance * 12 * pull;
      nextGlance = clock + 1;
    } else if (clock > nextGlance) {
      const [x, y] = [[0, 0], [-14, 1], [0, 0], [9, -6], [-6, 7]][Math.floor(Math.random() * 5)];
      rig.lookX.target = x; rig.lookY.target = y;
      nextGlance = clock + 1.4 + Math.random() * 2.2;
    }
    if (clock - scrollTime < .5 && crawl === null) rig.lookY.target = 11;
    if (mode === 'failed') { rig.lookX.target *= .3; rig.lookY.target = 5; }
    rig.tilt.target = mode === 'failed' ? 3.2 : rig.lookX.value * .11;

    if (clock > nextBlink) {
      if (mode === 'idle' && expression !== 'happygrin') {
        rig.lids.target = .04;
        after(.085, () => { rig.lids.target = 1; });
        nextBlink = clock + (Math.random() < .2 ? .28 : 2.4 + Math.random() * 3.4);
      } else nextBlink = clock + 1;
    }

    // Short, fixed steps keep the springs steady at any frame rate.
    const steps = Math.max(1, Math.ceil(dt / .006));
    for (let i = 0; i < steps; i++) for (const name in rig) if (!name.startsWith('bug')) rig[name].step(dt / steps);

    const breath = Math.sin(clock * 1.9), shake = glitch > .5 ? Math.sin(clock * 88) * 2.2 : 0;
    const squash = clamp(rig.squash.value + breath * .0035, -.3, .3), hop = Math.min(rig.hop.value, 3);
    part.computer.setAttribute('transform', `translate(${shake} ${hop}) translate(240 284) scale(${1 + squash * .6} ${1 - squash}) translate(-240 -284)`);
    part.head.setAttribute('transform', `rotate(${rig.tilt.value} 240 258)`);
    part['orange-book'].setAttribute('transform', `translate(240 338) scale(${1 + rig.orange.value * .25} ${1 - rig.orange.value}) translate(-240 -338)`);
    part['blue-book'].setAttribute('transform', `translate(0 ${rig.blue.value})`);
    part.bookmark.setAttribute('transform', `rotate(${breath * 1.6 + rig.blue.value} 290 352)`);
    part.mug.setAttribute('transform', `translate(0 ${Math.min(rig.mugY.value, 1.5)}) rotate(${rig.mugTurn.value * .5} 79 352)`);

    // Face and picture
    const jitter = glitch > .5 ? (Math.random() - .5) * 16 : 0;
    part['face-front'].setAttribute('transform', `translate(${rig.lookX.value + jitter} ${rig.lookY.value})`);
    part.eyes.setAttribute('transform', `translate(${rig.lookX.value * .22} ${146 + rig.lookY.value * .15}) scale(1 ${clamp(rig.lids.value, .03, 1.2)}) translate(0 -146)`);
    if (glitch && clock > glitchFrame) {
      glitchFrame = clock + .055;
      const loud = glitch > .5 || Math.random() < .13;
      part.screen.setAttribute('fill', glitch > .5 && Math.random() < .3 ? '#ff642b' : '#1c211f');
      part.ghosts.setAttribute('opacity', loud ? .85 : 0);
      part['ghost-a'].setAttribute('transform', `translate(${6 + Math.random() * 14} ${rig.lookY.value - 2})`);
      part['ghost-b'].setAttribute('transform', `translate(${-6 - Math.random() * 14} ${rig.lookY.value + 2})`);
      part.noise.replaceChildren();
      if (loud) for (let i = 0; i < 6; i++) draw(part.noise, 'rect', { x: 160 + Math.random() * 100, y: 100 + Math.random() * 112, width: 20 + Math.random() * 120, height: 1.5 + Math.random() * 5, opacity: .35 + Math.random() * .6 });
    } else if (!glitch && glitchFrame) {
      glitchFrame = 0;
      part.screen.setAttribute('fill', '#304ffa');
      part.ghosts.setAttribute('opacity', 0);
      part.noise.replaceChildren();
    }
    if (power !== null) {
      const t = clock - power;
      beam(smooth(0, .16, t), mix(.025, 1, smooth(.17, .36, t)));
      part.flash.setAttribute('opacity', t < .17 ? 0 : .8 * (1 - smooth(.2, .6, t)));
      if (t > .6) { power = null; part.flash.setAttribute('opacity', 0); }
    }
    part.led.setAttribute('fill', mode === 'failed' && clock % .3 < .15 ? '#1c211f' : mode === 'fixed' ? '#97d787' : '#ff6329');

    if (finder) { // search twice, then lock on
      const t = clock - finder.start;
      const x = mix(mix(214, 262, smooth(.35, .6, t)), rig.bugX.value, smooth(.8, 1.05, t));
      const y = mix(mix(140, 168, smooth(.35, .6, t)), rig.bugY.value, smooth(.8, 1.05, t));
      const size = mix(1.75, 1, smooth(1, 1.2, t)) * (1 + .25 * Math.exp(-Math.max(0, t - 1.2) * 9) * Math.sin(Math.max(0, t - 1.2) * 30));
      part.finder.setAttribute('transform', `translate(${x} ${y}) scale(${size * smooth(0, .16, t)}) rotate(${90 * smooth(.95, 1.2, t)})`);
    }

    // Arm: the hose bends from the shoulder to wherever the hand is.
    const waved = clock - waveStart, waving = smooth(0, .25, waved) * (1 - smooth(1.7, 2.15, waved)), swing = Math.sin(waved * 11.5) * waving;
    const pumped = clock - pumpStart, pumping = smooth(0, .15, pumped) * (1 - smooth(1.1, 1.5, pumped)), lift = Math.sin(pumped * 13) * pumping;
    const shoulderX = 330 + rig.tilt.value, shoulderY = 203 + hop;
    const wristX = 428 + rig.handX.value + swing * 13, wristY = 164 + rig.handY.value + hop * .5 + breath * 1.6 + lift * 12 - pumping * 10;
    const bendX = shoulderX + 66 + (wristX - 428) * .35, bendY = shoulderY + 40 + (wristY - 164) * .5 + (mode === 'failed' ? 14 : 0);
    const turn = 17 + rig.handTurn.value + swing * 19 + rig.handX.speed * .02 + breath * 1.2 + lift * 6;
    part.hose.setAttribute('d', `M${shoulderX} ${shoulderY}Q${bendX} ${bendY} ${wristX} ${wristY}`);
    part['hose-shine'].setAttribute('d', `M${shoulderX + 19} ${shoulderY - 1}Q${bendX - 1} ${bendY - 14} ${wristX - 6} ${wristY + 3}`);
    part.hand.setAttribute('transform', `translate(${wristX} ${wristY}) rotate(${turn}) translate(-15 -21.6)`);
    part.marks.setAttribute('opacity', mode === 'failed' ? 0 : clamp(.35 + .65 * Math.max(waving, pumping, .5 + .5 * Math.sin(clock * 1.3)), 0, 1));

    part['steam-a'].setAttribute('d', steam(66, 0, 38));
    part['steam-b'].setAttribute('d', steam(86, 1.7, 31));
    [...part.smoke.children].forEach((puff, index) => {
      const t = (clock - smokeStart - index * .28) / 1.6;
      const visible = t > 0 && t < 1;
      puff.setAttribute('r', visible ? 15 * Math.sin(Math.PI * Math.sqrt(t)) : 0);
      puff.setAttribute('stroke-width', visible ? 2.8 : 0);
      if (visible) puff.setAttribute('transform', `translate(${188 + index * 19 + Math.sin(t * 5 + index) * 8} ${72 - t * 78})`);
    });
    twinkles.forEach((star, index) => {
      const [x, y] = [[63, 86], [37, 125], [435, 277], [460, 246]][index];
      const size = 1 + .17 * Math.sin(clock * 2.1 + index * 1.9), depth = [.5, .8, .4, .7][index];
      star.setAttribute('transform', `translate(${x - rig.lookX.value * depth} ${y - rig.lookY.value * depth}) scale(${size}) rotate(${10 * Math.sin(clock * 1.1 + index)}) translate(${-x} ${-y})`);
    });
  }

  /* The desk assembles itself. */
  function entrance() {
    mode = 'arriving';
    after(2.95, () => { mode = 'idle'; });
    const pieces = name => desk.all(node => node.attrs['data-in'] === name);
    const enter = (name, frames, duration, delay, easing) => pieces(name).forEach((element, index) =>
      element.animate(frames, { duration, delay: delay + index * 70, easing, fill: 'backwards' }));
    const fall = (distance, turn) => ({ transform: [`translateY(${-distance}px) rotate(${turn}deg)`, 'none'], opacity: [0, 1, 1], offset: [0, .25, 1] });
    const drop = 'cubic-bezier(.55, 0, .95, .55)';
    for (const line of pieces('line')) line.setAttribute('stroke-dasharray', 1);
    for (const line of pieces('cord')) line.setAttribute('stroke-dasharray', 1);
    enter('line', { strokeDashoffset: [1, 0] }, 800, 100, glide);
    enter('shadow', { opacity: [0, 1] }, 500, 900, 'ease-out');
    enter('blue', { transform: ['translateX(190px) rotate(4deg)', 'none'], opacity: [0, 1, 1] }, 620, 220, glide);
    enter('orange', fall(210, 9), 360, 520, drop);
    enter('computer', fall(330, -7), 430, 830, drop);
    enter('saucer', { transform: ['translateX(-130px)', 'none'], opacity: [0, 1, 1] }, 600, 380, glide);
    enter('mug', fall(170, -14), 380, 700, drop);
    enter('steam', { opacity: [0, 1] }, 900, 1700, 'ease-out');
    pieces('cord').forEach(line => line.animate({ strokeDashoffset: [1, 0], opacity: [0, 1, 1], offset: [0, .02, 1] }, { duration: 620, delay: 1300, fill: 'backwards', easing: 'ease-in-out' }));
    enter('arm', { transform: ['translate(330px, 203px) scale(0) rotate(70deg) translate(-330px, -203px)', 'translate(330px, 203px) scale(1) rotate(0deg) translate(-330px, -203px)'] }, 850, 1480, soft);
    pieces('spark').forEach((star, index) => {
      const at = ['63px 86px', '37px 125px', '435px 277px', '460px 246px'][index];
      star.animate({ transform: ['scale(0) rotate(-120deg)', 'none'] }, { duration: 800, delay: 1750 + index * 110, easing: lively, fill: 'backwards', transformOrigin: at });
    });
    part.marks.animate({ opacity: [0, 1] }, { duration: 300, delay: 1950, fill: 'backwards' });
    beam(0, 0);
    pick('eyes', 'happy');
    rig.lids.value = rig.lids.target = 1;
    after(.88, () => { rig.orange.speed += 2.2; rig.blue.speed += 60; });
    after(1.08, () => { rig.mugY.speed -= 60; });
    after(1.26, () => { rig.squash.speed += 3; rig.orange.speed += 4.4; rig.blue.speed += 110; rig.mugY.speed -= 210; rig.mugTurn.speed -= 150; rig.tilt.speed += 45; });
    after(1.6, boot);
    after(1.95, () => { waveStart = clock; });
    after(2.9, () => face('open', 'smile'));
    sweep(1050);
  }

  // The canvas is a little larger than the drawing, so that nothing is cut off at its edges.
  const pad = { left: 26, right: 40, top: 96, bottom: 12 };
  const canvas = document.createElement('canvas'), ctx = paper(canvas);
  const scene = { ids: part, patterns: {} };
  let scale = 1;
  function fitDesk() {
    const width = picture.offsetWidth;
    if (!width) return;
    const unit = width / 510;
    scale = unit * density;
    canvas.width = Math.ceil((510 + pad.left + pad.right) * scale);
    canvas.height = Math.ceil((430 + pad.top + pad.bottom) * scale);
    canvas.style.cssText = `left:${-pad.left * unit}px;top:${-pad.top * unit}px;width:${canvas.width / density}px;height:${canvas.height / density}px`;
    scene.patterns.dots = texture(ctx, scale, [5, 5], 30, inner => { inner.arc(2, 2, 1.05, 0, 7); inner.fill(); });
    scene.patterns.lines = texture(ctx, scale, [5, 6], 26, inner => inner.fillRect(0, 0, 1, 6));
  }
  function drawDesk() {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.setTransform(scale, 0, 0, scale, pad.left * scale, pad.top * scale);
    ctx.lineCap = ctx.lineJoin = 'round';
    render(ctx, desk, { fill: 'none', stroke: INK, 'stroke-width': 3.5 }, scene);
  }

  /* ---------- The cord, from the desk to the postcard ---------- */
  const postcard = $('.postcard'), about = $('#about');
  const TILE = 420; // the strip is cut into short canvases, and only the one with the plug is redrawn
  let cord = null, tip = 0, plugged = false, plugTime = -9, cordReady = false;
  function layCord() {
    cord?.strip.remove();
    cord = null;
    const content = document.body.getBoundingClientRect(), gutter = root.clientWidth - content.right;
    if (gutter < 70) return;
    const box = picture.getBoundingClientRect(), unit = box.width / 510;
    const start = [box.left + 490 * unit + scrollX, box.top + 375 * unit + scrollY], right = content.right + scrollX;
    const socketY = postcard.offsetTop + postcard.offsetHeight * .5;
    const lane = right + clamp(gutter * .54, 57, 74), radius = Math.min(gutter * .22, 27);
    const curls = $$('section').map((section, index) => section.offsetTop + (index ? 165 : 210)).concat(about.offsetTop + about.offsetHeight - 40);
    const points = [];
    const bend = (a, b, c, d, count) => { for (let i = 0; i <= count; i++) { const t = i / count, u = 1 - t; points.push([0, 1].map(k => u ** 3 * a[k] + 3 * u * u * t * b[k] + 3 * u * t * t * c[k] + t ** 3 * d[k])); } };
    const top = start[1] + 95, bottom = socketY - 74;
    bend(start, [start[0] + 34, start[1]], [lane, start[1] + 8], [lane, top], 24);
    for (let y = top + 1.5; y < bottom; y += 1.5) {
      let x = lane + Math.sin((y - top) / 118) * radius * .5 * smooth(0, 140, y - top) * smooth(0, 120, bottom - y), dy = 0;
      curls.forEach((curl, index) => {
        const angle = smooth(-radius * 2.1, radius * 2.1, y - curl) * Math.PI * 2, side = index % 2 && gutter > 115 ? 1 : -1;
        x += side * radius * (1 - Math.cos(angle)) * .8;
        dy += radius * Math.sin(angle) * 1.5;
      });
      points.push([x, y + dy]);
    }
    bend([lane, bottom], [lane, bottom + 50], [lane + 2, socketY], [right + 34, socketY], 20);
    const lengths = [0], reach = [points[0][1]];
    for (let i = 1; i < points.length; i++) {
      lengths.push(lengths[i - 1] + Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]));
      reach.push(Math.max(reach[i - 1], points[i][1]));
    }
    const left = Math.floor(Math.min(start[0], right) - 14), above = Math.floor(start[1] - 40), width = root.clientWidth - left;
    const strip = document.createElement('div');
    strip.className = 'cord';
    strip.setAttribute('aria-hidden', 'true');
    strip.style.cssText = `left:${left}px;top:${above}px`;
    const tiles = [];
    for (let y = above; y < socketY + 60; y += TILE) {
      const tile = document.createElement('canvas');
      tile.width = Math.round(width * density); tile.height = TILE * density;
      tile.style.cssText = `top:${y - above}px;width:${width}px;height:${TILE}px`;
      strip.append(tile);
      tiles.push({ y, ctx: paper(tile), key: '' });
    }
    document.body.append(strip);
    cord = { strip, tiles, points, lengths, reach, total: lengths.at(-1), socketY, right, left, unit, sparked: clock2 - plugTime >= .8 };
    if (plugged || root.classList.contains('still')) { tip = cord.total; plugged = true; }
    tip = Math.min(tip, cord.total);
    drawCord();
  }
  const search = (list, value) => { let low = 0, high = list.length - 1; while (low < high) { const middle = low + high >> 1; if (list[middle] < value) low = middle + 1; else high = middle; } return low; };
  const plugShapes = [['M20-6h13M20 6h13', null, 4.5], ['M-9-5H-2V5H-9Z', INK, 3], ['M-2-8Q4-13 12-13h5q4 0 4 4V9q0 4-4 4h-5Q4 13-2 8Z', '#ff642b', 3], ['M6-5V5M11-6V6', null, 2]].map(([d, fill, width]) => [new Path2D(d), fill, width]);
  function drawCord() {
    const { tiles, points, lengths, socketY, right, left, unit } = cord;
    const visible = cordReady || root.classList.contains('still');
    const i = clamp(search(lengths, tip), 1, points.length - 1), t = clamp((tip - lengths[i - 1]) / (lengths[i] - lengths[i - 1] || 1), 0, 1);
    const end = [mix(points[i - 1][0], points[i][0], t), mix(points[i - 1][1], points[i][1], t)];
    const a = points[Math.max(0, i - 2)], b = points[Math.min(points.length - 1, i + 1)];
    const since = clock2 - plugTime, sparking = plugged && since < .7;
    for (const tile of tiles) {
      const low = tile.y - 45, high = tile.y + TILE + 45;
      // How much of this tile is filled: it is redrawn only when that changes.
      let last = -1, first = -1;
      for (let k = 0; k < i; k++) if (points[k][1] > low && points[k][1] < high) { if (first < 0) first = k; last = k; }
      const holdsTip = end[1] > low && end[1] < high, holdsSocket = socketY > low && socketY < high;
      const key = !visible ? 'empty' : `${first},${last},${holdsTip ? tip.toFixed(1) : ''},${holdsSocket ? plugged + (sparking ? since.toFixed(2) : '') : ''}`;
      if (key === tile.key) continue;
      tile.key = key;
      const c = tile.ctx;
      c.setTransform(1, 0, 0, 1, 0, 0);
      c.clearRect(0, 0, c.canvas.width, c.canvas.height);
      if (!visible) continue;
      c.setTransform(density, 0, 0, density, -left * density, -tile.y * density);
      c.lineCap = c.lineJoin = 'round';
      c.strokeStyle = INK;
      if (holdsSocket) {
        const press = sparking ? 1 - .45 * Math.exp(-since * 7) * Math.cos(since * 22) : 1;
        c.save();
        c.translate(right - 8, 0); c.scale(press, 1); c.translate(8 - right, 0);
        c.beginPath(); c.roundRect(right - 8, socketY - 27, 22, 54, 7); c.fillStyle = '#fffdf5'; c.fill(); c.lineWidth = 2.6; c.stroke();
        c.beginPath(); c.arc(right + 6, socketY - 17, 3, 0, 7); c.fillStyle = plugged ? '#97d787' : '#ff642b'; c.fill(); c.lineWidth = 1.6; c.stroke();
        c.restore();
        if (sparking && since < .42) for (const angle of [-75, -52, -30, 30, 52, 75]) {
          const u = since / .42, x = Math.cos(angle * radians), y = Math.sin(angle * radians), near = mix(18, 34, u), far = mix(20, 34, Math.min(1, u * 2));
          c.beginPath(); c.moveTo(right + 12 + x * near, socketY + y * near); c.lineTo(right + 12 + x * far, socketY + y * far); c.lineWidth = 3; c.stroke();
        }
      }
      if (first >= 0) {
        c.beginPath();
        let open = false;
        for (let k = Math.max(0, first - 1); k <= Math.min(i - 1, last + 1); k++) { if (open) c.lineTo(...points[k]); else c.moveTo(...points[k]); open = true; }
        if (last >= i - 2) c.lineTo(...end);
        c.lineWidth = 9 * unit; c.strokeStyle = INK; c.stroke();
        c.lineWidth = 2 * unit; c.strokeStyle = '#fbf6e8'; c.stroke();
      }
      if (holdsTip) {
        c.save();
        c.translate(...end); c.rotate(Math.atan2(b[1] - a[1], b[0] - a[0]));
        c.strokeStyle = INK;
        for (const [path, fill, width] of plugShapes) { if (fill) { c.fillStyle = fill; c.fill(path); } c.lineWidth = width; c.stroke(path); }
        c.restore();
      }
    }
  }
  // The plug nudges the card, which then flickers on like a lamp.
  function powerOn() {
    postcard.animate({ translate: ['0', '-7px', '2px', '0'] }, { duration: 320, easing: 'ease-out' });
    postcard.animate([
      { backgroundColor: '#e2e8ff' }, { backgroundColor: '#bccaff', offset: .12 }, { backgroundColor: '#e2e8ff', offset: .26 },
      { backgroundColor: '#fff3c4', offset: .42 }, { backgroundColor: '#fff3c4', offset: .55 }, { backgroundColor: '#e2e8ff' }
    ], { duration: 950, delay: 60 });
  }
  function pullCord(dt) {
    if (!cord || !cordReady) return false;
    const { reach, lengths, total, socketY } = cord;
    const visible = scrollY + innerHeight, end = root.scrollHeight - visible < 6 || visible > socketY + 190;
    const target = end ? total : lengths[search(reach, scrollY + innerHeight * .7)];
    if (tip === target) {
      if (tip === total && !plugged) {
        plugged = true;
        plugTime = clock2;
        cord.sparked = false;
        powerOn();
        setTimeout(launch, 330);
      }
      if (plugged && clock2 - plugTime < .8) { drawCord(); return true; }
      if (!cord.sparked) { drawCord(); cord.sparked = true; }
      return false;
    }
    if (Math.abs(target - tip) < .3) {
      tip = target;
      if (plugged && tip < total - 14) plugged = false;
      drawCord();
      return true; // one more frame settles at the target and plugs or unplugs the cord
    }
    tip += clamp((target - tip) * (1 - Math.exp(-dt * 6.5)), -5200 * dt, 5200 * dt);
    if (plugged && tip < total - 14) plugged = false;
    drawCord();
    return true;
  }

  /* ---------- The paper plane ---------- */
  const flightArt = $('.flight');
  const flightPath = document.createElementNS('http://www.w3.org/2000/svg', 'path'), awayPath = flightPath.cloneNode(), trailPath = flightPath.cloneNode();
  trailPath.setAttribute('d', 'M10 149c45 55 130 40 122-1-6-34-68-15-39 16 32 35 101-3 124-50');
  flightPath.setAttribute('d', 'M-700 250C-520 20-210 40 10 149c45 55 130 40 122-1-6-34-68-15-39 16 32 35 101-3 124-50');
  awayPath.setAttribute('d', 'M217 114C190 150 150 165 170 130 200 70 420-40 900-260');
  const sample = path => { const length = path.getTotalLength(), list = []; for (let i = 0; i <= 160; i++) { const { x, y } = path.getPointAtLength(length * i / 160); list.push([x, y]); } return { length, list }; };
  const flight = sample(flightPath), away = sample(awayPath), trail = sample(trailPath);
  const planeShapes = [['M149 72 332 16l-60 144-54-47-39 28 8-45Z', INK, 3.4, 1, 5], ['M149 72 332 16l-60 144-54-47-39 28 8-45Z', '#fffdf5', 3.4], ['M187 96 332 16l-114 97-39 28Z', '#ff743d', 3.4], ['m179 141 24-41 15 13Z', 'hatch', 3.4], ['M203 100 332 16', null, 2.7]].map(([d, ...rest]) => [new Path2D(d), ...rest]);
  let journey = null, hasFlown = false, sky = null;
  function openSky() {
    if (sky) return;
    const card = postcard.getBoundingClientRect(), art = flightArt.getBoundingClientRect(), unit = art.width / 360;
    const roomLeft = Math.min(card.left, 60), roomRight = Math.min(root.clientWidth - card.right, 60), over = 46;
    const canvas = document.createElement('canvas'), detail = Math.min(density, 1.5);
    canvas.className = 'sky';
    const width = card.width + roomLeft + roomRight, height = card.height + over * 2;
    canvas.width = Math.ceil(width * detail); canvas.height = Math.ceil(height * detail);
    canvas.style.cssText = `left:${-roomLeft - 1.5}px;top:${-over - 1.5}px;width:${width}px;height:${height}px`;
    postcard.append(canvas);
    const context = paper(canvas);
    sky = { canvas, context, unit: unit * detail, x: (art.left - card.left + roomLeft) * detail, y: (art.top - card.top + over) * detail };
    sky.hatch = texture(context, sky.unit, [6, 6], 40, inner => inner.fillRect(0, 0, 1.25, 6));
    flightArt.style.visibility = 'hidden';
  }
  function closeSky() { sky?.canvas.remove(); sky = null; flightArt.style.visibility = ''; }
  // The plane is drawn at rest, with its tail at 217,114 and its nose 39° up.
  function drawPlane({ list }, t, size, level, from, to) {
    const { context: c, canvas, unit, x, y } = sky;
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.clearRect(0, 0, canvas.width, canvas.height);
    c.setTransform(unit, 0, 0, unit, x, y);
    c.lineCap = c.lineJoin = 'round';
    c.strokeStyle = INK;
    if (to > from) {
      c.beginPath();
      for (let i = Math.floor(from * 160); i <= to * 160; i++) c.lineTo(...trail.list[i]);
      c.setLineDash([6, 8]); c.lineDashOffset = Math.floor(from * 160) / 160 * trail.length; c.lineWidth = 2.6; c.stroke(); c.setLineDash([]);
    }
    const at = clamp(t, 0, 1) * 159.999, i = Math.floor(at), a = list[i], b = list[i + 1], f = at - i;
    let turn = Math.atan2(b[1] - a[1], b[0] - a[0]) / radians + 39;
    turn = ((turn + 540) % 360 - 180) * (1 - level);
    c.translate(mix(a[0], b[0], f), mix(a[1], b[1], f)); c.rotate(turn * radians); c.scale(size, size); c.translate(-217, -114);
    for (const [path, fill, width, dx = 0, dy = 0] of planeShapes) {
      c.save(); c.translate(dx, dy);
      if (fill) { c.fillStyle = fill === 'hatch' ? sky.hatch : fill; c.fill(path); }
      c.lineWidth = width; c.stroke(path); c.restore();
    }
  }
  function launch() { if (journey || hasFlown || root.classList.contains('still')) return; hasFlown = true; openSky(); journey = { kind: 'arrive', time: 0 }; wake(); }
  function takeOff() { if (journey || !hasFlown || root.classList.contains('still')) return; openSky(); journey = { kind: 'leave', time: 0 }; wake(); }
  function fly(dt) {
    if (!journey) return;
    journey.time += dt;
    if (journey.kind === 'leave') {
      const t = clamp(journey.time / 1.05, 0, 1), eased = t * t * (1.6 - .6 * t);
      drawPlane(away, eased, mix(1, .5, smooth(.1, .8, t)), 1 - smooth(0, .12, t), eased, 1);
      if (t === 1) journey = { kind: 'arrive', time: -.35 };
      return;
    }
    const t = clamp(journey.time / 2.3, 0, 1), eased = 1 - (1 - t) ** 2.1, distance = eased * flight.length;
    drawPlane(flight, eased, mix(.42, 1, smooth(.62, 1, eased)), smooth(.93, 1, eased), 0, clamp((distance - flight.length + trail.length) / trail.length, 0, 1));
    if (t === 1) { journey = null; closeSky(); }
  }

  /* ---------- Start ---------- */
  let deskBox = stage.getBoundingClientRect(), clock2 = 0, lastScroll = scrollY, scrollAt = -9;
  fitDesk();
  stage.insertBefore(canvas, picture.nextSibling);
  picture.style.visibility = 'hidden'; // it keeps its place and its description
  $('.controls').hidden = false;
  arrive(postcard, -1.2);
  flightArt.style.visibility = 'hidden';
  new IntersectionObserver(([entry], observer) => {
    if (!entry.isIntersecting) return;
    observer.disconnect();
    setTimeout(launch, cord ? 3200 : 500);
  }, { threshold: .5 }).observe(postcard);

  // On a phone the desk starts below the fold, so its entrance waits until most of it can be seen.
  let held = false;
  function holdEntrance() {
    held = true;
    new IntersectionObserver(([entry], observer) => {
      if (held && entry.intersectionRatio < .6) return;
      observer.disconnect();
      held = false;
      wake();
    }, { threshold: .6 }).observe(picture);
  }

  let deskVisible = true;
  new IntersectionObserver(([entry]) => { deskVisible = entry.isIntersecting; if (deskVisible) wake(); }).observe(stage);
  addEventListener('pointermove', event => {
    if (event.pointerType === 'touch' || !deskVisible) return;
    pointer = { x: event.clientX, y: event.clientY };
    pointerTime = clock;
  }, { passive: true });
  addEventListener('scroll', () => { scrollTime = clock; wake(); }, { passive: true });
  const onComputer = event => {
    const box = picture.getBoundingClientRect(), x = (event.clientX - box.left) / box.width * 510, y = (event.clientY - box.top) / box.width * 510;
    return x > 105 && x < 345 && y > 45 && y < 280;
  };
  stage.addEventListener('pointermove', event => { stage.style.cursor = onComputer(event) && !event.target.closest('.controls') ? 'pointer' : ''; });
  stage.addEventListener('click', event => { if (!event.target.closest('.controls') && onComputer(event)) incident(); });
  breakButton.addEventListener('click', incident);
  $('.address a').addEventListener('click', takeOff);
  $('#copy-email').addEventListener('click', takeOff);

  let frameId = 0, previous = performance.now(), cordMoving = false;
  function schedule() {
    if (!frameId && !document.hidden && !root.classList.contains('still')) frameId = requestAnimationFrame(frame);
  }
  function wake() {
    if (frameId || document.hidden || root.classList.contains('still')) return;
    previous = performance.now();
    schedule();
  }

  const toggle = $('#motion');
  function setStill(still) {
    root.classList.toggle('still', still);
    const label = `${still ? 'Resume' : 'Pause'} page animations`;
    toggle.setAttribute('aria-label', label);
    toggle.title = label;
    if (!still) { wake(); return; }
    held = false;
    if (frameId) { cancelAnimationFrame(frameId); frameId = 0; }
    // Let a scene that has started reach its end before everything stops.
    for (let i = 0; i < 900 && mode !== 'idle'; i++) pose(.02);
    for (let i = 0; i < 25; i++) pose(.02);
    drawDesk();
    waits.forEach(release);
    journey = null; hasFlown = true; closeSky();
    cordReady = true;
    if (cord) { tip = cord.total; plugged = true; plugTime = -9; drawCord(); }
  }
  toggle.addEventListener('click', () => {
    const still = !root.classList.contains('still');
    setStill(still);
    try { localStorage.setItem('still', still ? '1' : ''); } catch {}
  });

  layCord();
  document.fonts?.ready.then(layCord);
  let laid = 0, size = '';
  new ResizeObserver(() => {
    clearTimeout(laid);
    laid = setTimeout(() => {
      const next = [root.clientWidth, document.body.offsetHeight, picture.offsetWidth].join();
      if (next === size) return;
      size = next;
      fitDesk(); drawDesk(); layCord();
    }, 120);
  }).observe(document.body);

  let stored = '';
  try { stored = localStorage.getItem('still'); } catch {}
  if (stored) setStill(true);
  else if (scrollY < innerHeight * .6) {
    entrance();
    holdEntrance();
    after(1.95, () => { cordReady = true; });
    // The first incident happens by itself, if someone is there to see it.
    after(5.4, () => { if (deskBox.bottom > 160 && !$('dialog[open]')) incident(); });
  } else cordReady = true;

  // At most 60 frames a second while something is happening, and 30 while the computer idles.
  // The loop sleeps when the desk is offscreen, the tab is hidden, or motion is paused.
  function frame(now) {
    frameId = 0;
    if (document.hidden || root.classList.contains('still')) return;
    const busy = mode !== 'idle' || journey || clock < 4 || clock - pointerTime < 1 || clock - waveStart < 2.3 || clock2 - scrollAt < 1.5 || cordMoving;
    if (now - previous < (busy ? 15 : 31)) { schedule(); return; }
    const dt = clamp((now - previous) / 1000, 0, .05);
    previous = now;
    clock2 += dt;
    if (scrollY !== lastScroll) { lastScroll = scrollY; scrollAt = clock2; }
    if (deskVisible && !held) { deskBox = picture.getBoundingClientRect(); pose(dt); drawDesk(); }
    else if (!cordReady && (!held || picture.getBoundingClientRect().bottom < 0)) cordReady = true; // the desk was skipped
    cordMoving = pullCord(dt);
    fly(dt);
    if ((deskVisible || !cordReady) && !held || journey || cordMoving) schedule();
  }
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      if (frameId) { cancelAnimationFrame(frameId); frameId = 0; }
    } else wake();
  });
  wake();
})();

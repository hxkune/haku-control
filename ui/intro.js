// SPDX-License-Identifier: GPL-3.0-only
'use strict';
// The haku intro, a second and a half: plays when the window opens for the first time after haku starts (the core opens
// the page as index.html#intro). A comet in the colours of the current effect comes out of the dark, winds down into the
// orbit of the wordmark (haku.svg) and draws it, its light rolling over the letters; where the orbit ends it hits, the
// logo catches fire from that point, and a wave of light runs out and leaves the window behind it while the logo shoots
// into its place in the sidebar. One WebGL shader draws it, every pixel a function of time. A click or a key skips it;
// without animations (Settings) it does not play, without WebGL the page just fades in.
// index.html?mock#intro@0.6 stands still at 0.6 s, to look at a frame.
(() => {
  const root = document.documentElement;
  if (!root.classList.contains('intro')) return;
  const FREEZE = (/^#intro@([\d.]+)$/.exec(location.hash) || [])[1];
  try { history.replaceState(null, '', location.pathname + location.search); } catch (e) { }
  const ov = $('#intro');
  ov.innerHTML = '<div class="bg"></div><canvas></canvas>';
  const cvs = ov.lastChild;

  // ---- timing (s): the hit, the window opens, the logo is in its place; the length of the logo's flight's shutter
  const HIT = .74, OPEN = .98, END = 1.5, SHUT = .014;
  // ---- the logo, in haku.svg's units: its middle, and the texture's box (room around it for the glow)
  const MID = [806, 479.5], BOX = [-264, -272, 2140, 1503];
  // the comet's way: TURN radians round the orbit's ellipse, the first of them still winding in; it ends at the orbit's thin end
  const TURN = 8.3, TH1 = -1.75;

  const clamp = x => x < 0 ? 0 : x > 1 ? 1 : x;
  function bezier(x1, y1, x2, y2) {   // CSS cubic-bezier()
    const f = (a, b, s) => 3 * a * s * (1 - s) * (1 - s) + 3 * b * s * s * (1 - s) + s * s * s;
    return x => { let lo = 0, hi = 1, s = x = clamp(x); for (let i = 0; i < 22; i++) { s = (lo + hi) / 2; if (f(x1, x2, s) < x) lo = s; else hi = s; } return f(y1, y2, s); };
  }
  const flyEase = bezier(.55, -.06, .12, 1), waveEase = bezier(.3, .1, .3, 1);

  const VERT = `#version 300 es
in vec2 a; void main() { gl_Position = vec4(a, 0., 1.); }`;
  const FRAG = `#version 300 es
precision highp float;
uniform vec2 R, W0;            // canvas; the wave's middle (px)
uniform float T, HIT, HEAD, WAVE, UNIT, PAPER, FLY;   // s; the comet's way so far; the wave's front (px); px per logo unit at rest; light theme; 0..1 of the flight
uniform vec3 P[3], C[3], BG, INK;   // the logo now, as the shutter opens and as it closes: its middle (px), px per unit; the effect's colours; the page's and the logo's
uniform int N;                       // samples over the shutter
uniform sampler2D LOGO, GLOW, HAZE;
out vec4 o;
const vec2 OC = vec2(781.5, 512.8), OA = vec2(758., 252.), MID = vec2(806., 479.5);
const vec4 BOX = vec4(-264., -272., 2140., 1503.);
const float TURN = 8.3, TH1 = -1.75, TAU = 6.2831853, CR = .943217, SR = -.332166;
vec3 pal(float x) { x = clamp(x, 0., 1.) * 2.; return x < 1. ? mix(C[0], C[1], x) : mix(C[1], C[2], x - 1.); }
vec2 uvOf(vec2 u) { return (u - BOX.xy) / BOX.zw; }
vec2 flat2(vec2 u) { u -= OC; return vec2(u.x * CR + u.y * SR, -u.x * SR + u.y * CR); }   // the orbit's own axes
float wind(float s) { float k = max(0., 1. - s / 2.6); return 1. + 1.5 * k * k; }            // how far out the comet still is
vec3 E = vec3(0.), Q = vec3(0.);   // light added; ink taken away (the light theme)
void add(vec3 c, float i) { E += c * i; Q += (1.02 - c) * i * 1.5; }
void neutral(float i) { E += i; Q += (1.02 - C[0]) * i * .8; }   // white light; on paper it is the first colour
void main() {
  vec2 px = vec2(gl_FragCoord.x, R.y - gl_FragCoord.y);
  vec2 u = (px - P[0].xy) / P[0].z + MID;
  float h = T - HIT, away = 1. - smoothstep(0., .55, FLY);
  // the page, open inside the wave
  float dw = length((px - W0) * vec2(1., 1.25)), open = WAVE > 0. ? smoothstep(WAVE - 150. * UNIT * 2.2, WAVE, dw) : 1.;

  // the logo: sharp (over the shutter while it flies), its glow near and far
  float n = fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453);
  float m = 0., mr = 0., mb = 0., sp = h > 0. ? 20. * exp(-h * 13.) : 0.;
  for (int i = 0; i < N; i++) {
    vec3 p = N == 1 ? P[0] : mix(P[1], P[2], (float(i) + n) / float(N));   // a random step: blur, not copies
    vec2 q = uvOf((px - p.xy) / p.z + MID);
    m += texture(LOGO, q).a;
    if (N == 1 && sp > .3) { mr = texture(LOGO, q - vec2(sp / BOX.z, 0.)).a; mb = texture(LOGO, q + vec2(sp / BOX.z, 0.)).a; }
  }
  m /= float(N);
  vec2 uv = uvOf(u);
  bool in1 = all(greaterThan(uv, vec2(0.))) && all(lessThan(uv, vec2(1.)));
  float g1 = in1 ? texture(GLOW, uv).a : 0., g2 = in1 ? texture(HAZE, uv).a : 0.;
  vec3 pc = pal((u.x - 60.) / 1480.);

  // the fire: from the comet's end point through the whole logo
  vec2 tip = OC + mat2(CR, SR, -SR, CR) * (OA * vec2(cos(TH1), sin(TH1)));
  float front = h > 0. ? h * 8200. - distance(u, tip) : -1e4;
  float lit = smoothstep(0., 260., front), hot = lit * exp(-max(front, 0.) / 620.);

  float solid = lit * m;
  if (T < HIT + .35) {
    // the comet: its place, then the light it leaves along its way (each turn round the ellipse on its own)
    vec2 f = flat2(u), q = f / OA;
    float r = length(q), th = atan(q.y, q.x), s0 = mod(TH1 + TURN - th, TAU), grad = length(f / (OA * OA)) / max(r, 1e-3);
    float hs = min(HEAD, TURN), ht = TH1 + TURN - hs, gone = h > 0. ? exp(-h * 16.) : 1.;
    vec2 hp = OA * wind(hs) * vec2(cos(ht), sin(ht));
    for (int n = 0; n < 2; n++) {
      float s = s0 + float(n) * TAU;
      float a = hs - s; if (s > TURN || a < -.02) continue;
      a = max(a, 0.);
      float d = abs(r - wind(s)) / max(grad, 1e-5) * (r > 0. ? 1. : 0.);
      float w = 3. + 13. * exp(-a * 1.7), core = w * w / (d * d + w * w);
      vec3 c = mix(vec3(1.), pal(a * .42), smoothstep(0., .4, a));
      add(c, (core * core * 1.5 + .16 * exp(-d / (60. * exp(-a) + 14.))) * exp(-a * 1.25) * gone * smoothstep(0., .12, hs));
    }
    // its head: a hard white point, a soft halo, a thin flare across
    vec2 dh = f - hp; float dd = dot(dh, dh), hd = sqrt(dd);
    neutral((420. / (dd + 420.) + 4500. / (dd + 9000.) * .5) * gone);
    add(C[0], 26000. / (dd + 60000.) * .55 * gone);
    // the orbit it has passed stays lit in its colours; the letters only catch its light as it goes by
    float lap = TURN - mod(th - TH1, TAU), dr = abs(r - 1.) / max(grad, 1e-5);
    float ring = exp(-pow(dr / 62., 4.)) * smoothstep(0., .1, hs - lap) * smoothstep(2.4, 2.75, lap);   // the stroke starts at the h
    float by = 1. / (1. + pow(hd / 250., 2.));
    float mm = m * (1. - lit);
    add(pc, mm * ring * (.85 + .6 * exp(-max(hs - lap, 0.) * 1.6)));
    add(mix(C[0], vec3(1.), .55), mm * by * (1. - ring) * 1.15 * smoothstep(.0, .5, hs));
    add(pc, mm * (1. - ring) * .05 * smoothstep(1.5, 5., hs));
    add(pc, g1 * ring * .35 * (1. - lit));
    // the shock running out in the orbit's plane
    if (h > 0.) {
      float z = h / .42, x = 1. - pow(1. - min(z, 1.), 3.), e = abs(r - 1. - 1.35 * x) / max(grad, 1e-5), k = (1. - min(z, 1.));
      add(mix(pc, vec3(1.), .35), exp(-e / (10. + 46. * x)) * k * k * 1.1);
      float dt = distance(u, tip);
      neutral(exp(-h * 20.) * 9000. / (dt * dt + 9000.) * 1.6);
    }
  }
  if (h > 0.) {
    // burning: colours apart at the edges, a glow that settles
    add(C[0], max(mr - m, 0.) * lit); add(C[2], max(mb - m, 0.) * lit);
    add(pc, g1 * (hot * 1.3 + lit * (.55 * exp(-h * 7.) + .16)) * away);
    add(pc, g2 * lit * (1.5 * exp(-h * 6.) + .22) * away);
  }
  if (WAVE > 0.) {   // the wave's edge
    float e = (dw - WAVE) / UNIT, k = 1. - smoothstep(0., .8, FLY);
    vec3 c = pal(.5 + (px.x - W0.x) / R.x);
    add(c, k * (.55 * exp(-abs(e) / 26.) + .3 * exp(-abs(e + 90.) / 150.)));
  }

  if (PAPER > .5) {
    vec3 t = exp(-Q); float lo = min(t.r, min(t.g, t.b));
    float al = 1. - (1. - open) * lo;
    vec3 c = BG * (t - (1. - open) * lo);   // over the page (it is the same paper) this is BG * t
    o = vec4(mix(c, INK, solid), mix(al, 1., solid));
  } else {
    vec3 c = BG * open + 1. - exp(-E * 1.25);   // light on light rolls off to white, it does not clip
    o = vec4(mix(c, max(INK, c * lit), solid), max(open, solid));
  }
  o.rgb += n / 255. * open;   // no bands in the dark
}`;

  // ---- the current effect's colours, made bright (dark ones left out), always three
  const rgb = c => (c.match(/[\d.]+/g) || [0, 0, 0]).slice(0, 3).map(v => v / 255);
  function colours() {
    const bright = list => list.map(h => {
      const n = parseInt(h.slice(1), 16), c = [n >> 16, n >> 8 & 255, n & 255], m = Math.max(...c);
      return m < 90 ? null : c.map(v => v / m);
    }).filter(Boolean);
    let c = [];
    try { c = bright(effPal(S.effect || cv('general', 'effect', 'flow'))); } catch (e) { }
    if (!c.length) c = bright(DEFAULT_PAL);
    return [c[0], c[c.length >> 1], c[c.length - 1]];
  }

  let gl, U, W, H, D, L, inkCss;
  function build(svg) {
    gl = cvs.getContext('webgl2', { alpha: true, premultipliedAlpha: true, antialias: false, powerPreference: 'low-power' });
    if (!gl) return false;
    // shortcut: at most 2560 px across, a 4K window gets it scaled up; raise it if the logo looks soft there
    W = innerWidth; H = innerHeight; D = Math.min(devicePixelRatio || 1, 2560 / W);
    cvs.width = Math.round(W * D); cvs.height = Math.round(H * D);
    L = Math.min(W * .46, H * .9, 680) / 1540;
    const pr = gl.createProgram();
    for (const [k, src] of [[gl.VERTEX_SHADER, VERT], [gl.FRAGMENT_SHADER, FRAG]]) { const s = gl.createShader(k); gl.shaderSource(s, src); gl.compileShader(s); gl.attachShader(pr, s); }
    gl.linkProgram(pr);
    if (!gl.getProgramParameter(pr, gl.LINK_STATUS)) throw new Error('intro: ' + gl.getAttachedShaders(pr).map(s => gl.getShaderInfoLog(s)).join(' '));
    gl.useProgram(pr);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const a = gl.getAttribLocation(pr, 'a'); gl.enableVertexAttribArray(a); gl.vertexAttribPointer(a, 2, gl.FLOAT, false, 0, 0);
    U = {}; for (const n of ['R', 'W0', 'T', 'HIT', 'HEAD', 'WAVE', 'UNIT', 'PAPER', 'FLY', 'P', 'C', 'BG', 'INK', 'N', 'LOGO', 'GLOW', 'HAZE']) U[n] = gl.getUniformLocation(pr, n);
    // the logo as three textures: sharp, blurred a little, blurred a lot
    const path = new Path2D(/\sd="([^"]+)"/.exec(svg)[1]);
    [['LOGO', L * D * 1.1, 0], ['GLOW', .3, 13], ['HAZE', .1, 80]].forEach(([n, k, blur], i) => {
      const c = document.createElement('canvas'); c.width = Math.round(BOX[2] * k); c.height = Math.round(BOX[3] * k);
      const g = c.getContext('2d'); g.setTransform(k, 0, 0, k, -BOX[0] * k, -BOX[1] * k); g.fillStyle = '#fff'; if (blur) g.filter = `blur(${blur * k}px)`; g.fill(path, 'evenodd');
      gl.activeTexture(gl.TEXTURE0 + i); gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, c); gl.generateMipmap(gl.TEXTURE_2D);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.uniform1i(U[n], i);
    });
    gl.viewport(0, 0, cvs.width, cvs.height);
    gl.uniform2f(U.R, cvs.width, cvs.height); gl.uniform2f(U.W0, cvs.width / 2, cvs.height / 2);
    gl.uniform1f(U.HIT, HIT); gl.uniform1f(U.UNIT, L * D); gl.uniform1f(U.PAPER, root.dataset.theme === 'light' ? 1 : 0);
    gl.uniform3fv(U.C, colours().flat()); gl.uniform3fv(U.BG, rgb(getComputedStyle(ov.firstChild).backgroundColor)); gl.uniform3fv(U.INK, rgb(getComputedStyle($('.brand .logo')).backgroundColor));
    return true;
  }

  // ---- where the logo is at t: [middle x, y (px), px per unit]
  let to;
  function target() {   // the sidebar's logo; hidden (a phone's width, the side bar closed): nowhere, it fades where it is
    const r = !document.body.classList.contains('collapsed') && $('.brand .logo').getBoundingClientRect();
    return r && r.width > 20 && r.right > 0 && r.bottom > 0 && r.left < W && r.top < H ? [(r.left + r.width / 2) * D, (r.top + r.height / 2) * D, r.width * D / 1540] : null;
  }
  function place(t) {
    const h = t - HIT, k = 1 - .06 * Math.pow(1 - clamp(t / HIT), 2) + (h > 0 ? .055 * Math.exp(-h * 11) * Math.cos(h * 20) : 0), s = L * D * k, x = cvs.width / 2, y = cvs.height / 2;
    if (t <= OPEN || !to) return [x, y, s];
    const e = flyEase((t - OPEN) / (END - OPEN)), dx = to[0] - x, dy = to[1] - y, bow = 4 * e * (1 - e) * .1;   // the way bows a little
    return [x + dx * e - dy * bow, y + dy * e + dx * bow, s * Math.pow(to[2] / s, e)];
  }
  function draw(t) {
    const fly = clamp((t - OPEN) / (END - OPEN)), P = [t, t - SHUT / 2, t + SHUT / 2].map(place), far = Math.hypot(P[1][0] - P[2][0], P[1][1] - P[2][1]);
    gl.uniform3fv(U.P, P.flat()); gl.uniform1i(U.N, fly > 0 && far > 1 ? 24 : 1);
    gl.uniform1f(U.T, t); gl.uniform1f(U.FLY, fly);
    gl.uniform1f(U.HEAD, TURN * Math.pow(clamp(t / HIT), 1.3));
    gl.uniform1f(U.WAVE, fly > .13 ? waveEase(clamp((fly - .13) / .87)) * (Math.hypot(W, H * 1.25) / 2 * D + 500 * L * D) : 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  // ---- running it
  let SVG = null, ready = false, started = false, done = false, raf = 0, last = 0, T = 0;
  function open() { root.classList.add('intro-out'); root.classList.remove('intro'); }
  function frame(now) {
    if (done) return;
    T += Math.min(now - (last || now), 50) / 1000; last = now;   // one late frame (the window still settling) holds it, it does not skip on
    const t = FREEZE ? +FREEZE : T;
    if (t >= OPEN && root.classList.contains('intro')) { to = target(); ov.firstChild.remove(); open(); }
    if (t >= END) { finish(); return; }
    draw(t);
    if (!to && t > OPEN) cvs.style.opacity = 1 - clamp((t - OPEN) / (END - OPEN) * 1.8);
    raf = requestAnimationFrame(frame);
  }
  function skip(e) {
    if (done || (e && e.type === 'keydown' && ['Shift', 'Control', 'Alt', 'Meta'].includes(e.key))) return;
    if (!started) { finish(); return; }   // still loading: the page is just there
    unhook(); cancelAnimationFrame(raf); open();
    ov.style.transition = 'opacity .2s ease'; ov.style.opacity = '0';
    setTimeout(finish, 220);   // a timer, not transitionend: it ends even when the fade never runs
  }
  const hidden = () => { if (document.hidden) finish(true); };   // back from the background is the page, not the rest of the film
  function unhook() {
    removeEventListener('keydown', skip, true); removeEventListener('pointerdown', skip, true);
    document.removeEventListener('visibilitychange', hidden);
  }
  function finish(still) {   // when it never started (no animations, no logo) the page is just there, without coming in
    if (done) return;
    done = true; cancelAnimationFrame(raf); unhook();
    if (started && !still) root.classList.add('intro-out');
    root.classList.remove('intro');
    ov.remove();
    if (gl) gl.getExtension('WEBGL_lose_context')?.loseContext();   // the graphics card is free again at once
    setTimeout(() => root.classList.remove('intro-out'), 700);   // after the page's own coming in (style.css)
  }
  addEventListener('keydown', skip, true); addEventListener('pointerdown', skip, true);
  document.addEventListener('visibilitychange', hidden);
  function go() {
    if (started || done || !SVG || !ready) return;
    if (stillMotion() || !root.classList.contains('intro')) { finish(); return; }   // off, or index.html's fallback already opened the page
    try {
      const film = build(SVG);
      started = true; ov.classList.add('run');
      if (!film) { skip(); return; }
      draw(0); gl.finish();   // the first draw readies the shader, still in the dark
    } catch (e) { console.error(e); finish(); return; }
    raf = requestAnimationFrame(frame);
    if (!FREEZE) setTimeout(skip, (END + 1.5) * 1000);   // frames that never come (or crawl) still give the window over
  }
  fetch('haku.svg').then(r => r.text()).then(s => { SVG = s; go(); }).catch(() => finish());
  // the first state says whether animations are on, and the effect whose colours to use
  if (wv) wv.addEventListener('message', e => { if (e.data && e.data.type === 'state') { ready = true; go(); } });
  setTimeout(() => { ready = true; go(); }, 800);
})();

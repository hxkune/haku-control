// SPDX-License-Identifier: GPL-3.0-only
'use strict';
// The screens' editors: the TRYX screen builder and the live LCD layouts. A plain script loaded before app.js: at the top
// level only declarations (they use app.js's helpers and state when called, never while loading); txbBind(), lcdBind().

// ---- the TRYX screen builder: a picture, GIF or video cut to the screen's shape, with texts and pictures over it.
// Made here (a JPEG, or an mp4 recorded from a canvas as it plays) and handed to the core (tryx_build), which keeps it
// as the device's own file and sends it like a picked one.
// shortcut: what is over the picture is baked into the file; live figures need the cooler's own layout (sysinfoDisplay), not known yet
// a video at this size, a still at 1.5x (2:1: the PANORAMA SE's 2240x1080 panel, 2160x1080 for a still)
// round: a Corsair LCD cap, 480x480 and round; its file is a pack of JPEG frames (txbPack), not an mp4
const TXB_SHAPES = { '2:1': [1440, 720], '16:9': [1280, 720], '4:3': [1024, 768], '3:2': [1080, 720], '1:1': [720, 720], round: [480, 480] };
const TXB_MAX = 30;   // seconds of video at most: ~8 MB at 2 Mbit/s
let TXB = null;
function txbOpen(d, from) {
  const lcd = d.kind === 'corsairlcd';
  TXB = { d, from, lcd, shape: lcd ? 'round' : /2D04$/i.test(d.host || '') ? '2:1' : '16:9', src: null, z: 1, cx: .5, cy: .5, layers: [], sel: -1, busy: 0, t0: performance.now(), font: getComputedStyle(document.body).fontFamily, dirty: 1, raf: 0 };
  $('#txb-shape').closest('label').classList.toggle('hidden', lcd);   // the LCD has one shape
  const note = $('#txb [data-i18n^="txb.note"]'); note.dataset.i18n = lcd ? 'txb.note.lcd' : 'txb.note'; note.textContent = t(note.dataset.i18n);
  $('#txb-title').textContent = t('txb.title', cv('dev.' + d.id, 'name', d.name));
  $('#txb-stage').setAttribute('aria-label', t('txb.stage'));
  if (!lcd) $('#txb-shape').value = TXB.shape;
  $('#txb-msg').textContent = ''; $('#txb-msg').classList.remove('warn'); $('#txb-go').disabled = false;   // a load the last close overtook left it off
  $('#txb').classList.remove('hidden'); txbSize(); txbZoom(1); txbLayers(); txbLoop(); $('#txb-src').focus();
}
const txbFreeSrc = s => { if (!s) return; if (s.el) { s.el.pause(); URL.revokeObjectURL(s.el.src); } (s.frames || []).forEach(f => f.bmp.close()); s.bmp?.close(); };
function txbClose() {
  if (TXB?.rec) { TXB.stop = 1; TXB.abort?.(); }   // while the video is made, closing stops it instead and keeps the work
  if (!TXB || TXB.busy) return;
  txbFreeSrc(TXB.src); TXB.layers.forEach(l => l.bmp?.close());
  $('#txb').classList.add('hidden');
  const from = TXB.from; TXB = null; from?.focus();
}
// an animation's frames no bigger than the largest video needs at zoom 1 (a still keeps its size, for zooming in)
const txbFit = (w, h) => { const k = Math.max(...Object.values(TXB_SHAPES).map(([W, H]) => Math.max(W / w, H / h)));
  return k < 1 ? { resizeWidth: Math.max(1, Math.round(w * k)), resizeHeight: Math.max(1, Math.round(h * k)), resizeQuality: 'high' } : {}; };
const TXB_MEM = 256 << 20;   // decoded animation frames at most, 4 bytes a pixel: past it the animation is cut short
let TXB_LOAD = 0;
// a picture, an animation (GIF, WebP, APNG: every frame decoded once) or a video. Each pick is its own load: one a newer
// pick or closing the builder overtook frees what it made and touches nothing; meanwhile nothing can be sent.
async function txbLoad(file) {
  const B = TXB, id = B.load = ++TXB_LOAD, now = () => TXB === B && B.load === id, msg = $('#txb-msg');
  let s = null, cut = 0;
  B.ld = 1; $('#txb-go').disabled = true; msg.textContent = t('txb.loading'); msg.classList.remove('warn');
  try {
    if (/^video\//.test(file.type)) {
      const v = document.createElement('video'); v.muted = true; v.loop = true; v.playsInline = true; v.src = URL.createObjectURL(file);
      s = { el: v };
      await new Promise((ok, no) => { v.onloadeddata = ok; v.onerror = no; });
      Object.assign(s, { w: v.videoWidth, h: v.videoHeight, dur: Math.min(v.duration || 0, TXB_MAX) });
      if (now()) v.play().catch(() => {});
    } else {
      s = { frames: [] };   // before the first frame: a failure halfway frees what was decoded
      if ('ImageDecoder' in window && await ImageDecoder.isTypeSupported(file.type)) {
        const data = await file.arrayBuffer();
        if (!now()) throw 0;
        const dec = new ImageDecoder({ data, type: file.type });
        try {
          await dec.tracks.ready;
          const n = Math.min(dec.tracks.selectedTrack?.frameCount || 1, 900);
          for (let i = 0, at = 0, mem = 0; i < n && at < TXB_MAX && now(); i++) {
            const { image } = await dec.decode({ frameIndex: i }), d = (image.duration || 0) / 1e6;   // µs
            let bmp = null;
            try { if (now()) bmp = await createImageBitmap(image, n > 1 ? txbFit(image.displayWidth, image.displayHeight) : {}); } finally { image.close(); }
            if (!bmp) break;
            if ((mem += bmp.width * bmp.height * 4) > TXB_MEM && s.frames.length) { bmp.close(); cut = 1; break; }
            s.frames.push({ bmp, at, dur: d < .02 ? .1 : d });   // as browsers show a GIF's 0 delay
            at += s.frames.at(-1).dur;
          }
        } finally { dec.close(); }
      } else s.frames.push({ bmp: await createImageBitmap(file), at: 0, dur: 0 });
      const fr = s.frames, f = fr[0].bmp, end = fr.at(-1);
      s = fr.length > 1 ? { frames: fr, w: f.width, h: f.height, dur: end.at + end.dur } : { bmp: f, w: f.width, h: f.height, dur: 0 };
    }
  } catch { txbFreeSrc(s); s = null; }
  if (!now()) return txbFreeSrc(s);   // a newer pick, or the builder closed meanwhile
  B.ld = 0; $('#txb-go').disabled = false;
  if (!s || !s.w) { txbFreeSrc(s); msg.textContent = t('txb.bad'); msg.classList.add('warn'); return; }   // what was there before stays
  txbFreeSrc(B.src); B.src = s; B.cx = B.cy = .5; txbZoom(1);
  msg.textContent = s.dur ? t(cut ? 'txb.cut' : B.lcd ? 'txb.anim.lcd' : 'txb.anim', Math.round(s.dur * 10) / 10) : ''; msg.classList.toggle('warn', !!cut);
}
function txbFrame(s, t) {
  const tt = t % s.dur; let i = 0;
  while (i < s.frames.length - 1 && s.frames[i + 1].at <= tt) i++;
  return s.frames[i].bmp;
}
const txbCover = (s, W, H) => Math.max(W / s.w, H / s.h) * TXB.z;
// one frame of the result at t seconds; sel: outline the chosen layer (the preview only)
function txbDraw(c, t, sel) {
  const B = TXB, x = c.getContext('2d'), W = c.width, H = c.height, s = B.src, font = B.font;
  x.fillStyle = '#000'; x.fillRect(0, 0, W, H);
  if (s) { const k = txbCover(s, W, H); x.drawImage(s.el || (s.frames ? txbFrame(s, t) : s.bmp), W / 2 - B.cx * s.w * k, H / 2 - B.cy * s.h * k, s.w * k, s.h * k); }
  B.layers.forEach((l, i) => {
    let w, h;
    if (l.text != null) {
      h = l.size / 100 * H;
      x.font = `700 ${h}px ${font}`; x.textAlign = 'center'; x.textBaseline = 'middle';
      x.shadowColor = 'rgba(0,0,0,.6)'; x.shadowBlur = H * .015; x.fillStyle = l.color;
      x.fillText(l.text, l.x * W, l.y * H); x.shadowBlur = 0;
      w = x.measureText(l.text).width;
    } else { w = l.size / 100 * W; h = w * l.bmp.height / l.bmp.width; x.drawImage(l.bmp, l.x * W - w / 2, l.y * H - h / 2, w, h); }
    l.box = [l.x - w / 2 / W, l.y - h / 2 / H, w / W, h / H];
    if (sel && i === B.sel) { x.setLineDash([6, 4]); x.strokeStyle = '#fff'; x.lineWidth = 1.5; x.strokeRect(l.x * W - w / 2 - 4, l.y * H - h / 2 - 4, w + 8, h + 8); x.setLineDash([]); }
  });
  if (B.lcd) { x.beginPath(); x.rect(0, 0, W, H); x.arc(W / 2, H / 2, Math.min(W, H) / 2, 0, 2 * Math.PI); x.fillStyle = '#000'; x.fill('evenodd'); }   // a round screen
}
// a video or an animation runs a loop and draws each new frame of its source; a still is drawn once per txbMark
// (every change of the scene marks it: txbClamp, txbMove, txbSel, txbLayers, the layer fields)
function txbLoop() {
  const B = TXB; if (!B) return;
  cancelAnimationFrame(B.raf); B.raf = 0;   // one loop, also when called again by hand
  if (B.busy || document.body.classList.contains('idle')) return;   // decorWake starts it again
  const s = B.src, tt = (performance.now() - B.t0) / 1000;
  if (s && (s.el || s.frames)) B.raf = requestAnimationFrame(txbLoop);
  const fr = s?.el ? s.el.currentTime : s?.frames ? txbFrame(s, tt) : null;
  if (!B.dirty && fr === B.df) return;
  B.dirty = 0; B.df = fr; B.draws = (B.draws || 0) + 1;
  txbDraw($('#txb-stage'), tt, 1);
}
function txbMark() { const B = TXB; if (!B) return; B.dirty = 1; if (!B.raf) B.raf = requestAnimationFrame(txbLoop); }
function txbSize() { const [w, h] = TXB_SHAPES[TXB.shape], c = $('#txb-stage'); c.width = 640; c.height = Math.round(640 * h / w); txbClamp(); }
// the picture always covers the frame: its centre stays where no edge shows
function txbClamp() {
  txbMark();
  const B = TXB, s = B.src, c = $('#txb-stage'); if (!s) return;
  const k = txbCover(s, c.width, c.height), hx = c.width / 2 / (s.w * k), hy = c.height / 2 / (s.h * k);
  B.cx = Math.min(1 - hx, Math.max(hx, B.cx)); B.cy = Math.min(1 - hy, Math.max(hy, B.cy));
}
function txbZoom(z) { const r = $('#txb-zoom'); TXB.z = Math.max(1, Math.min(4, z)); r.value = Math.round(TXB.z * 100); fill(r); txbClamp(); }
// du, dv: fractions of the frame; the chosen layer moves, else the picture under the frame
function txbMove(du, dv) {
  txbMark();
  const B = TXB, l = B.layers[B.sel], s = B.src, c = $('#txb-stage');
  if (l) { l.x = Math.min(1, Math.max(0, l.x + du)); l.y = Math.min(1, Math.max(0, l.y + dv)); return; }
  if (!s) return;
  const k = txbCover(s, c.width, c.height);
  B.cx -= du * c.width / (s.w * k); B.cy -= dv * c.height / (s.h * k); txbClamp();
}
function txbLayers() {
  txbMark();
  const B = TXB, X = '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg>';
  $('#txb-layers').innerHTML = B.layers.map((l, i) => `<div class="txb-layer${i === B.sel ? ' on' : ''}" data-i="${i}">
    ${l.text != null ? `<input type="text" class="txb-text" maxlength="60" spellcheck="false" value="${esc(l.text)}" aria-label="${esc(t('txb.text'))}"><input type="color" class="txb-color" value="${l.color}" aria-label="${esc(t('txb.color'))}">`
      : `<span class="muted txb-name">${esc(l.name)}</span>`}
    <input type="range" class="range txb-size" min="${l.text != null ? 3 : 5}" max="${l.text != null ? 40 : 100}" value="${l.size}" aria-label="${esc(t('txb.size'))}">
    <button class="sheet-x txb-del" type="button" title="${esc(t('txb.del'))}" aria-label="${esc(t('txb.del'))}">${X}</button></div>`).join('');
  $('#txb-layers').querySelectorAll('.range').forEach(fill);
  $('#txb-text').disabled = $('#txb-pic').disabled = B.layers.length >= 8;
}
const txbSel = i => { TXB.sel = i; txbMark(); $('#txb-layers').querySelectorAll('.txb-layer').forEach(r => r.classList.toggle('on', +r.dataset.i === i)); };
// the smallest mp4 a player takes: one H.264 track (WebCodecs chunks in avc form, avcc = its avcC), moov first, one chunk in mdat;
// the last frame lasts to the animation's end (dur, s): frames come slower when the window is hidden
function txbMp4(w, h, avcc, chunks, dur) {
  const T = 90000, u32 = v => [v >>> 24 & 255, v >>> 16 & 255, v >>> 8 & 255, v & 255], u16 = v => [v >>> 8 & 255, v & 255];
  const box = (type, ...p) => { const b = p.flat(Infinity); return [...u32(b.length + 8), ...[...type].map(ch => ch.charCodeAt(0)), ...b]; };
  const z = k => new Array(k).fill(0), matrix = [u32(0x10000), z(12), u32(0x10000), z(12), u32(0x40000000)];
  const at = chunks.map(c => Math.round(c.t * T / 1e6)), d = at.map((v, i) => i + 1 < at.length ? Math.max(1, at[i + 1] - v) : Math.max(T / 30, Math.round((dur || 0) * T) - v));
  const D = d.reduce((a, v) => a + v, 0), size = chunks.reduce((a, c) => a + c.b.length, 0);
  const ftyp = box('ftyp', [...'isom'].map(ch => ch.charCodeAt(0)), u32(512), [...'isomiso2avc1mp41'].map(ch => ch.charCodeAt(0)));
  const moov = off => box('moov',
    box('mvhd', z(12), u32(T), u32(D), u32(0x10000), u16(0x100), z(10), matrix, z(24), u32(2)),
    box('trak',
      box('tkhd', u32(3), z(8), u32(1), z(4), u32(D), z(16), matrix, u32(w * 65536), u32(h * 65536)),
      box('mdia',
        box('mdhd', z(12), u32(T), u32(D), u16(0x55c4), z(2)),
        box('hdlr', z(8), [...'vide'].map(ch => ch.charCodeAt(0)), z(12), [...'VideoHandler'].map(ch => ch.charCodeAt(0)), 0),
        box('minf',
          box('vmhd', u32(1), z(8)),
          box('dinf', box('dref', z(4), u32(1), box('url ', u32(1)))),
          box('stbl',
            box('stsd', z(4), u32(1), box('avc1', z(6), u16(1), z(16), u16(w), u16(h), u32(0x480000), u32(0x480000), z(4), u16(1), z(32), u16(24), u16(0xffff), box('avcC', [...avcc]))),
            box('stts', z(4), u32(d.length), d.map(v => [u32(1), u32(v)])),
            box('stss', z(4), u32(chunks.filter(c => c.key).length), chunks.map((c, i) => c.key ? u32(i + 1) : [])),
            box('stsc', z(4), u32(1), u32(1), u32(chunks.length), u32(1)),
            box('stsz', z(4), z(4), u32(chunks.length), chunks.map(c => u32(c.b.length))),
            box('stco', z(4), u32(1), u32(off)))))));
  const head = ftyp.concat(moov(ftyp.length + moov(0).length + 8), u32(size + 8), [...'mdat'].map(ch => ch.charCodeAt(0)));
  const out = new Uint8Array(head.length + size); out.set(head); let p = head.length;
  for (const c of chunks) { out.set(c.b, p); p += c.b.length; }
  return out;
}
// A Corsair LCD's file (drv_corsairlcd.c cl_parse): "HKLCD1\0\0", then for each frame its JPEG's length (u32 LE), how long
// it shows in ms (u16 LE) and the JPEG. Frame 0 is black (the screen with the lights off), then the still, or an animation
// at 25 frames a second at most. Each JPEG fits the 256 reports of 1016 bytes the screen takes.
const TXB_LCD_FRAMES = 300, TXB_LCD_JPG = 256 * 1016;
// A baseline JPEG the way Go's image/jpeg makes it (what OpenLinkHub sends these screens): 4:2:0, the standard tables of
// ITU T.81 Annex K, no APPn. Chromium's canvas JPEG (JFIF, an ICC profile, optimised Huffman tables) reached an iCUE LINK
// LCD and was not shown (report 711704f653).
const JPG_ZZ = [0, 1, 8, 16, 9, 2, 3, 10, 17, 24, 32, 25, 18, 11, 4, 5, 12, 19, 26, 33, 40, 48, 41, 34, 27, 20, 13, 6, 7, 14, 21, 28,
  35, 42, 49, 56, 57, 50, 43, 36, 29, 22, 15, 23, 30, 37, 44, 51, 58, 59, 52, 45, 38, 31, 39, 46, 53, 60, 61, 54, 47, 55, 62, 63];
const JPG_Q = [[16, 11, 10, 16, 24, 40, 51, 61, 12, 12, 14, 19, 26, 58, 60, 55, 14, 13, 16, 24, 40, 57, 69, 56, 14, 17, 22, 29, 51, 87, 80, 62,
  18, 22, 37, 56, 68, 109, 103, 77, 24, 35, 55, 64, 81, 104, 113, 92, 49, 64, 78, 87, 103, 121, 120, 101, 72, 92, 95, 98, 112, 100, 103, 99],
  [17, 18, 24, 47, 99, 99, 99, 99, 18, 21, 26, 66, 99, 99, 99, 99, 24, 26, 56, 99, 99, 99, 99, 99, 47, 66, 99, 99, 99, 99, 99, 99, ...Array(32).fill(99)]];
const jpgAc = s => s.split(' ').map(v => parseInt(v, 16));
const JPG_H = [   // [code counts by length 1..16, values]: DC luma, AC luma, DC chroma, AC chroma
  [[0, 1, 5, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0], [...Array(12).keys()]],
  [[0, 2, 1, 3, 3, 2, 4, 3, 5, 5, 4, 4, 0, 0, 1, 125], jpgAc('01 02 03 00 04 11 05 12 21 31 41 06 13 51 61 07 22 71 14 32 81 91 a1 08 23 42 b1 c1 15 52 d1 f0 ' +
    '24 33 62 72 82 09 0a 16 17 18 19 1a 25 26 27 28 29 2a 34 35 36 37 38 39 3a 43 44 45 46 47 48 49 4a 53 54 55 56 57 58 59 5a 63 64 65 66 67 68 69 6a ' +
    '73 74 75 76 77 78 79 7a 83 84 85 86 87 88 89 8a 92 93 94 95 96 97 98 99 9a a2 a3 a4 a5 a6 a7 a8 a9 aa b2 b3 b4 b5 b6 b7 b8 b9 ba c2 c3 c4 c5 c6 c7 c8 c9 ca ' +
    'd2 d3 d4 d5 d6 d7 d8 d9 da e1 e2 e3 e4 e5 e6 e7 e8 e9 ea f1 f2 f3 f4 f5 f6 f7 f8 f9 fa')],
  [[0, 3, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0], [...Array(12).keys()]],
  [[0, 2, 1, 2, 4, 4, 3, 4, 7, 5, 4, 4, 0, 1, 2, 119], jpgAc('00 01 02 03 11 04 05 21 31 06 12 41 51 07 61 71 13 22 32 81 08 14 42 91 a1 b1 c1 09 23 33 52 f0 ' +
    '15 62 72 d1 0a 16 24 34 e1 25 f1 17 18 19 1a 26 27 28 29 2a 35 36 37 38 39 3a 43 44 45 46 47 48 49 4a 53 54 55 56 57 58 59 5a 63 64 65 66 67 68 69 6a ' +
    '73 74 75 76 77 78 79 7a 82 83 84 85 86 87 88 89 8a 92 93 94 95 96 97 98 99 9a a2 a3 a4 a5 a6 a7 a8 a9 aa b2 b3 b4 b5 b6 b7 b8 b9 ba c2 c3 c4 c5 c6 c7 c8 c9 ca ' +
    'd2 d3 d4 d5 d6 d7 d8 d9 da e2 e3 e4 e5 e6 e7 e8 e9 ea f2 f3 f4 f5 f6 f7 f8 f9 fa')]];
function txbJpeg({ width: w, height: h, data: px }, q) {
  const sc = q < 50 ? 5000 / q : 200 - q * 2, qt = JPG_Q.map(tb => tb.map(v => Math.min(255, Math.max(1, Math.floor((v * sc + 50) / 100)))));
  const codes = JPG_H.map(([cnt, vals]) => { const c = []; let code = 0, k = 0; for (let l = 1; l <= 16; l++, code <<= 1) for (let i = 0; i < cnt[l - 1]; i++) c[vals[k++]] = [code++, l]; return c; });
  const C = Array.from({ length: 64 }, (_, i) => Math.cos((2 * (i >> 3) + 1) * (i & 7) * Math.PI / 16) * ((i & 7) ? .5 : Math.SQRT1_2 / 2));   // [x*8+u]
  const out = [], blk = new Float64Array(64), tmp = new Float64Array(64), zz = new Int32Array(64), dc = [0, 0, 0];
  let acc = 0, nb = 0;
  const put = ([v, n]) => { acc = (acc << n) | (v & ((1 << n) - 1)); nb += n; for (; nb >= 8; nb -= 8) { const b = (acc >> (nb - 8)) & 255; out.push(b); if (b === 255) out.push(0); } acc &= (1 << nb) - 1; };
  const size = v => { let a = Math.abs(v), n = 0; for (; a; a >>= 1) n++; return n; };
  const block = (ci, t) => {   // blk (level-shifted samples) -> DCT -> quantised in zigzag order -> Huffman
    for (let y = 0; y < 8; y++) for (let u = 0; u < 8; u++) { let a = 0; for (let x = 0; x < 8; x++) a += blk[y * 8 + x] * C[x * 8 + u]; tmp[y * 8 + u] = a; }
    for (let k = 0; k < 64; k++) { const n = JPG_ZZ[k], u = n & 7, v = n >> 3; let a = 0; for (let y = 0; y < 8; y++) a += tmp[y * 8 + u] * C[y * 8 + v]; zz[k] = Math.round(a / qt[t][n]); }
    const dcC = codes[t * 2], acC = codes[t * 2 + 1], d = zz[0] - dc[ci]; dc[ci] = zz[0];
    let n = size(d), run = 0; put(dcC[n]); if (n) put([d < 0 ? d - 1 : d, n]);
    for (let k = 1; k < 64; k++) {
      if (!zz[k]) { run++; continue; }
      for (; run > 15; run -= 16) put(acC[0xf0]);
      n = size(zz[k]); put(acC[run << 4 | n]); put([zz[k] < 0 ? zz[k] - 1 : zz[k], n]); run = 0;
    }
    if (run) put(acC[0]);
  };
  const at = (x, y) => (Math.min(y, h - 1) * w + Math.min(x, w - 1)) * 4;   // edges repeat when the size is not a multiple of 16
  for (let my = 0; my < h; my += 16) for (let mx = 0; mx < w; mx += 16) {
    for (let b = 0; b < 4; b++) {
      const ox = mx + (b & 1) * 8, oy = my + (b >> 1) * 8;
      for (let i = 0; i < 64; i++) { const p = at(ox + (i & 7), oy + (i >> 3)); blk[i] = .299 * px[p] + .587 * px[p + 1] + .114 * px[p + 2] - 128; }
      block(0, 0);
    }
    for (const [ci, kr, kg, kb] of [[1, -.168736, -.331264, .5], [2, .5, -.418688, -.081312]]) {   // Cb, Cr: each 2x2 averaged
      for (let i = 0; i < 64; i++) {
        let a = 0;
        for (let j = 0; j < 4; j++) { const p = at(mx + (i & 7) * 2 + (j & 1), my + (i >> 3) * 2 + (j >> 1)); a += kr * px[p] + kg * px[p + 1] + kb * px[p + 2]; }
        blk[i] = a / 4;
      }
      block(ci, 1);
    }
  }
  if (nb) put([0xff, 8 - nb]);   // pad the last byte with ones
  const seg = (m, b) => [0xff, m, (b.length + 2) >> 8, (b.length + 2) & 255, ...b];
  const head = [0xff, 0xd8, ...seg(0xdb, [0, 1].flatMap(t => [t, ...JPG_ZZ.map(n => qt[t][n])])),
    ...seg(0xc0, [8, h >> 8, h & 255, w >> 8, w & 255, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1]),
    ...seg(0xc4, JPG_H.flatMap(([cnt, vals], i) => [(i & 1) << 4 | i >> 1, ...cnt, ...vals])),
    ...seg(0xda, [3, 1, 0, 2, 0x11, 3, 0x11, 0, 63, 0])];
  const r = new Uint8Array(head.length + out.length + 2); r.set(head); r.set(out, head.length); r.set([0xff, 0xd9], r.length - 2);
  return r;
}
// a wait of the making that Cancel ends at once: stop() stops what it waits on (the encoder, the reader, the video), the
// wait throws "stopped", and a later settle of p is ignored
const txbWait = (B, p, stop) => new Promise((r, no) => {
  let over = 0;
  p.then(v => { if (!over++) { B.abort = null; r(v); } }, e => { if (!over++) { B.abort = null; no(e); } });
  B.abort = () => { if (over++) return; B.abort = null; try { stop?.(); } catch {} no(t('txb.stopped')); };
  if (B.stop) B.abort();
});
// a seek that may not happen (already there): its handler set first, gone after
const txbSeek = (el, at) => new Promise((r, no) => {
  el.onseeked = () => { el.onseeked = el.onerror = null; r(); }; el.onerror = () => { el.onseeked = el.onerror = null; no(t('txb.fail', 'seek')); };
  el.currentTime = at; if (!el.seeking) el.onseeked();
});
async function txbPack(B, s, c, msg) {
  const x = c.getContext('2d'), jpg = () => new Blob([txbJpeg(x.getImageData(0, 0, c.width, c.height), 85)]);
  x.fillStyle = '#000'; x.fillRect(0, 0, c.width, c.height);
  const parts = [[await jpg(), 1000]], dur = s?.dur || 0, n = dur ? Math.max(2, Math.min(TXB_LCD_FRAMES, Math.round(dur * 25))) : 1, step = dur / n;
  if (s?.el) s.el.pause();
  for (let i = 0; i < n; i++) {
    if (B.stop) throw t('txb.stopped');
    if (s?.el) await txbWait(B, txbSeek(s.el, i * step), () => { s.el.onseeked = s.el.onerror = null; });
    // no video to wait on: a task per frame, or the page froze for the whole pack and Cancel could not be clicked.
    // A posted message, not a timer: timers of a minimised (hidden) window run once a second
    else await new Promise(r => { const m = new MessageChannel(); m.port1.onmessage = () => { m.port1.close(); r(); }; m.port2.postMessage(0); });
    txbDraw(c, i * step); parts.push([await jpg(), Math.max(40, Math.round(step * 1000))]);
    if (dur) msg.textContent = t('txb.rec.lcd', Math.round((i + 1) / n * 100));
  }
  const out = [new Uint8Array([72, 75, 76, 67, 68, 49, 0, 0])];   // HKLCD1
  for (const [b, ms] of parts) {
    if (b.size > TXB_LCD_JPG) throw t('txb.big');
    const h = new DataView(new ArrayBuffer(6)); h.setUint32(0, b.size, true); h.setUint16(4, Math.min(65535, ms), true);
    out.push(h.buffer, b);
  }
  return new Blob(out);
}
async function txbMake() {
  if (!TXB || TXB.busy || TXB.ld) return;   // a save already on its way, or a picture still loading
  const B = TXB, s = B.src, [w0, h0] = TXB_SHAPES[B.shape], vid = !!(s && s.dur), msg = $('#txb-msg');
  const c = document.createElement('canvas'); c.width = vid || B.lcd ? w0 : w0 * 1.5; c.height = vid || B.lcd ? h0 : h0 * 1.5;
  // while the video is made, Cancel and the cross stay on: they stop it (txbClose); once sent, the save is the core's
  const busy = on => { B.busy = on; $('#txb').querySelectorAll('button, input, select').forEach(e => { e.disabled = on && !(B.rec && (e.id === 'txb-cancel' || e.id === 'txb-x')); }); };
  let enc = null;
  // B.stage: where the making is (prepare, frames, flush, pack, read, reply); the tests name it when one never ends
  B.stop = 0; B.rec = vid; B.stage = 'prepare'; busy(1); msg.classList.remove('warn');
  try {
    let blob;
    if (B.lcd) { B.stage = 'pack'; blob = await txbPack(B, s, c, msg); }
    else if (!vid) { txbDraw(c, 0); blob = await new Promise(r => c.toBlob(r, 'image/jpeg', .9)); }
    else {
      // WebCodecs, the software encoder first: MediaRecorder's mp4 came out empty on some PCs (its hardware encoder failing quietly)
      const base = { width: c.width, height: c.height, bitrate: 2e6, framerate: 30, avc: { format: 'avc' } };
      let cfg = null;
      for (const o of [{ codec: 'avc1.42E028', hardwareAcceleration: 'prefer-software' }, { codec: 'avc1.42E028' }, { codec: 'avc1.42E01F' }])
        if (!cfg && window.VideoEncoder && (await VideoEncoder.isConfigSupported({ ...base, ...o }).catch(() => ({}))).supported) cfg = { ...base, ...o };
      if (B.stop) throw t('txb.stopped');   // Cancel during the checks above, which cannot be stopped
      if (!cfg) throw t('txb.novideo');
      const chunks = []; let desc = null, err = null;
      enc = new VideoEncoder({ error: e => { err = e; }, output: (ch, meta) => {
        const d = meta?.decoderConfig?.description; if (d) desc = new Uint8Array(ArrayBuffer.isView(d) ? d.buffer.slice(d.byteOffset, d.byteOffset + d.byteLength) : d.slice(0));
        const b = new Uint8Array(ch.byteLength); ch.copyTo(b); chunks.push({ b, t: ch.timestamp, key: ch.type === 'key' });
      } });
      enc.configure(cfg);
      if (s.el) { s.el.loop = false; s.el.pause(); await txbWait(B, txbSeek(s.el, 0), () => { s.el.onseeked = s.el.onerror = null; }); await txbWait(B, s.el.play(), () => s.el.pause()); }
      const t0 = performance.now(); let last = -1, n = 0; B.stage = 'frames';
      // in real time, at most 30 frames a second, on a timer: rAF frames may never come (a hidden window, a headless test on a slow PC)
      // a frame's error ends the wait (each frame runs in its own timer call, out of reach of the catch below)
      await new Promise((r, no) => { const step = () => { try {
        const tt = s.el ? s.el.currentTime : (performance.now() - t0) / 1000;
        if (tt >= s.dur || s.el?.ended || err || B.stop) return r();
        if (tt - last >= 1 / 32 && enc.encodeQueueSize < 8) {
          txbDraw(c, tt); last = tt;
          const f = new VideoFrame(c, { timestamp: Math.round(tt * 1e6) });
          try { enc.encode(f, { keyFrame: n++ % 60 === 0 }); } finally { f.close(); }
        }
        msg.textContent = t('txb.rec', Math.round(tt / s.dur * 100)); setTimeout(step, 15);
      } catch (e) { no(e); } }; step(); });
      // Cancel closes the encoder: the flush it waits on ends with an AbortError, taken as stopped below
      B.stage = 'flush';
      if (!err && !B.stop) await txbWait(B, enc.flush(), () => enc.close()).catch(e => { err = e; });
      if (B.stop) throw t('txb.stopped');
      if (err || !desc || !chunks.length) throw t('txb.fail', err?.message || 'no video frames');
      B.stage = 'pack'; blob = new Blob([txbMp4(c.width, c.height, desc, chunks, s.dur)], { type: 'video/mp4' });
    }
    if (blob.size > 16 << 20) throw t('txb.big');
    let rd = null; B.stage = 'read';
    const data = await txbWait(B, new Promise((r, no) => { const f = rd = new FileReader(); f.onload = () => r(f.result.slice(f.result.indexOf(',') + 1)); f.onerror = () => no(f.error); f.readAsDataURL(blob); }), () => rd.abort());
    if (B.stop) throw t('txb.stopped');   // the last point Cancel can stop it: from here the core has it
    // the core answers this request (tryx_built): until it says saved, the builder keeps everything for another try
    const req = String(++TXB_REQ); B.stage = 'reply'; msg.textContent = t('txb.saving'); B.rec = false; busy(1);   // too late to stop from here
    const r = await new Promise(done => {
      const tm = setTimeout(() => done({ ok: 0, err: 'wait' }), 20000);
      B.wait = { req, done: m => { clearTimeout(tm); done(m); } };
      send({ cmd: 'tryx_build', id: String(B.d.id), ext: B.lcd ? 'hlcd' : vid ? 'mp4' : 'jpg', data, req });
    });
    B.wait = null;
    if (!r.ok) throw t('txb.nosave', t('txb.e.' + (['open', 'write', 'replace', 'wait'].includes(r.err) ? r.err : 'bad')));
    msg.textContent = t(B.lcd ? 'txb.saved.lcd' : 'txb.saved');   // on this PC; TRYX: the cable upload to the screen shows on the device card
  } catch (e) { msg.textContent = typeof e === 'string' ? e : t('txb.fail', e?.message || e); msg.classList.toggle('warn', e !== t('txb.stopped')); }
  finally {
    if (enc && enc.state !== 'closed') enc.close();
    if (vid && s.el) { s.el.loop = true; s.el.play().catch(() => {}); }
    B.rec = false; B.stop = 0; B.abort = null; B.stage = ''; B.dirty = 1; busy(0); txbLayers(); txbLoop();
  }
}
let TXB_REQ = 0;
// a file from the PC, picked in haku's own window: WebView2 159 opens none for <input type="file"> in a program run as
// admin (ui_web.cpp pick_file). Gives the File, or null: cancelled, not readable (said in the builder) or the builder closed
const FILE_TYPES = { png: 'image/png', apng: 'image/apng', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp', avif: 'image/avif', mp4: 'video/mp4', webm: 'video/webm' };
let PICK = null, PICK_REQ = 0;
async function txbPick(kind) {
  const B = TXB; PICK?.done({});   // a window asked for before and never answered
  const r = await new Promise(done => { PICK = { req: String(++PICK_REQ), done }; send({ cmd: 'file_pick', kind, req: PICK.req }); });
  if (!B || TXB !== B) return null;
  if (r.err) { $('#txb-msg').textContent = t(r.err === 'big' ? 'txb.huge' : 'txb.noread'); $('#txb-msg').classList.add('warn'); }
  return r.file || null;
}
function filePicked(m, data) {
  if (PICK?.req !== m.req) return;
  const P = PICK; PICK = null;
  P.done(data ? { file: new File([data], m.name, { type: FILE_TYPES[m.name.split('.').pop().toLowerCase()] || '' }) } : { err: m.err });
}

// their handlers: app.js calls this where this part of it once was, once its helpers are there
function txbBind() {
  if (wv) wv.addEventListener('sharedbufferreceived', e => {
    const b = e.getBuffer();
    try { filePicked(e.additionalData, b); } finally { wv.releaseBuffer(b); }   // File keeps a copy
  });
  $('#txb-src').addEventListener('click', async () => { const f = await txbPick('media'); if (f) txbLoad(f); });
  $('#txb-pic').addEventListener('click', async () => {
    const f = await txbPick('picture'), B = TXB; if (!f) return;
    try { const bmp = await createImageBitmap(f); if (TXB !== B) return bmp.close(); B.layers.push({ bmp, name: f.name, size: 30, x: .5, y: .5 }); B.sel = B.layers.length - 1; txbLayers(); }
    catch { $('#txb-msg').textContent = t('txb.bad'); }
  });
  $('#txb-text').addEventListener('click', () => {
    TXB.layers.push({ text: t('txb.text.new'), color: '#ffffff', size: 12, x: .5, y: .5 }); TXB.sel = TXB.layers.length - 1;
    txbLayers(); const i = $('#txb-layers .txb-layer:last-child .txb-text'); i.focus(); i.select();
  });
  $('#txb-shape').addEventListener('change', e => { TXB.shape = e.target.value; txbSize(); });
  $('#txb-zoom').addEventListener('input', e => txbZoom(e.target.value / 100));
  $('#txb-layers').addEventListener('input', e => {
    const l = TXB.layers[+e.target.closest('.txb-layer').dataset.i];
    if (e.target.classList.contains('txb-text')) l.text = e.target.value;
    if (e.target.classList.contains('txb-color')) l.color = e.target.value;
    if (e.target.classList.contains('txb-size')) { l.size = +e.target.value; fill(e.target); }
    txbMark();
  });
  $('#txb-layers').addEventListener('focusin', e => txbSel(+e.target.closest('.txb-layer').dataset.i));
  $('#txb-layers').addEventListener('click', e => {
    const row = e.target.closest('.txb-layer'); if (!row) return;
    if (e.target.closest('.txb-del')) { const i = +row.dataset.i; TXB.layers.splice(i, 1)[0].bmp?.close(); TXB.sel = -1; txbLayers(); $('#txb-stage').focus(); }
    else txbSel(+row.dataset.i);
  });
  { const st = $('#txb-stage'); let drag = null;
    st.addEventListener('pointerdown', e => {
      if (TXB.busy) return;
      const r = st.getBoundingClientRect(), u = (e.clientX - r.left) / r.width, v = (e.clientY - r.top) / r.height;
      txbSel(TXB.layers.findLastIndex(l => l.box && u >= l.box[0] && u <= l.box[0] + l.box[2] && v >= l.box[1] && v <= l.box[1] + l.box[3]));
      drag = { x: e.clientX, y: e.clientY, w: r.width, h: r.height }; st.setPointerCapture(e.pointerId);
    });
    st.addEventListener('pointermove', e => { if (!drag || TXB.busy) return; txbMove((e.clientX - drag.x) / drag.w, (e.clientY - drag.y) / drag.h); drag.x = e.clientX; drag.y = e.clientY; });
    ['pointerup', 'pointercancel'].forEach(n => st.addEventListener(n, () => { drag = null; }));
    st.addEventListener('wheel', e => { e.preventDefault(); if (!TXB.busy) txbZoom(TXB.z * (e.deltaY < 0 ? 1.1 : 1 / 1.1)); }, { passive: false });
    st.addEventListener('keydown', e => {
      const d = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
      if (d && !TXB.busy) { e.preventDefault(); txbMove(d[0] * .01, d[1] * .01); }
    });
  }
  $('#txb-go').addEventListener('click', txbMake);
  ['#txb-x', '#txb-cancel'].forEach(s => $(s).addEventListener('click', txbClose));
  $('#txb').addEventListener('pointerdown', e => { if (e.target.id === 'txb' && !TXB.busy) txbClose(); });   // a stray click never stops a video
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && TXB) txbClose(); });
}

// ---- live LCD layouts (haku Pro, experimental): [lcd.N] in the core's format (pro\lcdlive.cpp checks it again and
// draws it); a round 480 px screen whose pages are shown in turn. The preview draws as the core does; it asks the core
// for the values only while the editor is open (lcd_watch, which stops by itself)
const LCD_MAX = 6, LCD_W = 24, LCD_P = 4, LCD_PX = 480, LCD_HN = 120;
const LCD_SRC = ['time', 'date', 'cpu_t', 'gpu_t', 'cpu_l', 'gpu_l', 'mem', 'fan', 'music'], LCD_KIND = ['text', 'bar', 'ring', 'graph'];
const lcdTemp = s => s === 'cpu_t' || s === 'gpu_t', lcdTextOnly = s => s === 'time' || s === 'date' || s === 'music';
const LCD_RE = /^(\d+)\s+(\S+)\s+(\S+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+([0-9a-f]{6})\s+(\d+)\s+([cf-])(?:\s+(.*))?$/i;
// [src, kind, x, y, w, h, colour, size, unit]
const LCD_TPL = {
  blank: [],
  minimal: [['time', 'text', 90, 160, 300, 110, 'ffffff', 100, '-'], ['date', 'text', 110, 280, 260, 44, '9aa4b2', 30, '-']],
  monitoring: [['cpu_t', 'ring', 70, 80, 160, 160, 'ff8a3d', 32, 'c'], ['gpu_t', 'ring', 250, 80, 160, 160, '4fc3f7', 32, 'c'],
    ['cpu_l', 'bar', 90, 262, 300, 22, 'ff8a3d', 16, '-'], ['gpu_l', 'bar', 90, 296, 300, 22, '4fc3f7', 16, '-'],
    ['cpu_t', 'graph', 110, 330, 260, 60, 'ff8a3d', 16, 'c'], ['mem', 'text', 150, 394, 180, 30, '9aa4b2', 22, '-']],
  music: [['time', 'text', 120, 110, 240, 80, 'ffffff', 64, '-'], ['music', 'text', 70, 210, 340, 60, 'ffffff', 28, '-'], ['date', 'text', 120, 290, 240, 40, '9aa4b2', 26, '-']],
};
const LCD = { ed: null, from: null, undo: [], redo: [], last: '', orig: '', leave: 0, sel: -1, page: 1, snap: 1, req: 0, wait: 0, waitT: 0, err: '', sure: 0, watchT: 0, hist: {}, histAt: 0, raf: 0, drag: null, sig: '' };
const lcdClamp = (v, a, b) => Math.min(b, Math.max(a, Math.round(+v || 0)));
const lcdList = () => { const L = []; for (let n = 1; n <= LCD_MAX; n++) { const c = S.cfg['lcd.' + n]; if (c && c.name) L.push({ n, name: c.name, pages: +c.pages || 1, newer: !!c.v && c.v !== '1' }); } return L; };
const lcdOpts = sec => { const cur = +cv(sec, 'live', 0), L = lcdList();
  return `<option value="0">${t('lcd.live.none')}</option>` + L.map(l => `<option value="${l.n}"${cur === l.n ? ' selected' : ''}>${esc(l.name)}</option>`).join(''); };
function lcdParse(s, pages) {
  const m = LCD_RE.exec(String(s).trim());
  if (!m || !LCD_SRC.includes(m[2]) || !LCD_KIND.includes(m[3])) return null;
  return { page: Math.min(pages, Math.max(1, +m[1])), src: m[2], kind: m[3], x: +m[4], y: +m[5], w: +m[6], h: +m[7], color: '#' + m[8].toLowerCase(), size: +m[9], unit: m[10], rest: m[11] || '' };
}
const lcdStr = w => `${w.page} ${w.src} ${w.kind} ${w.x} ${w.y} ${w.w} ${w.h} ${w.color.slice(1).toUpperCase()} ${w.size} ${w.unit}${w.rest ? ' ' + w.rest : ''}`;
function lcdLoad(n, tpl) {
  const c = n ? S.cfg['lcd.' + n] || {} : {}, pages = lcdClamp(c.pages || 1, 1, LCD_P);
  const E = { n, name: c.name || '', pages, t: [], bg: [], w: [] };
  for (let p = 1; p <= LCD_P; p++) {
    E.t.push(lcdClamp(c['t' + p] || 10, 2, 600));
    E.bg.push('#' + (/^[0-9a-f]{6}$/i.test(c['bg' + p] || '') ? c['bg' + p] : '000000').toLowerCase());
  }
  for (let k = 1; k <= LCD_W; k++) { const w = c['w' + k] && lcdParse(c['w' + k], pages); if (w) E.w.push(w); }
  if (!n) E.w = (LCD_TPL[tpl] || []).map(([src, kind, x, y, w, h, col, size, unit]) => ({ page: 1, src, kind, x, y, w, h, color: '#' + col, size, unit, rest: '' }));
  return E;
}

// the values as the core shows them: {txt, share (0..1), ok}
function lcdVal(w) {
  const L = S.lcd || {}, d = new Date(), loc = LANG === 'ru' ? 'ru-RU' : LANG === 'fr' ? 'fr-FR' : 'en-US', p2 = x => String(x).padStart(2, '0');
  if (w.src === 'time') return { txt: p2(d.getHours()) + ':' + p2(d.getMinutes()), ok: true };
  if (w.src === 'date') return { txt: d.toLocaleDateString(loc, { weekday: 'short', day: 'numeric', month: 'short' }), ok: true };
  if (w.src === 'music') return !(L.music > 0) ? { txt: t('lcd.nodata'), ok: false } : !L.title ? { txt: t('lcd.nothing'), ok: true } : { txt: L.artist ? L.artist + ' — ' + L.title : L.title, ok: true };
  const v = L[w.src];
  if (v == null || !isFinite(v)) return { txt: t('lcd.nodata'), ok: false };
  if (lcdTemp(w.src)) return { txt: w.unit === 'f' ? Math.round(v * 9 / 5 + 32) + '°F' : Math.round(v) + (w.unit === 'c' ? '°C' : '°'), share: v / 100, ok: true };
  if (w.src === 'fan') return { txt: Math.round(v) + ' rpm', share: v / 3000, ok: true };
  return { txt: Math.round(v) + '%', share: v / 100, ok: true };
}
function lcdText(g, w, txt) {
  g.save(); g.beginPath(); g.rect(w.x, w.y, w.w, w.h); g.clip();
  g.fillStyle = w.color; g.font = `${w.size}px "Segoe UI", sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle';
  if (g.measureText(txt).width > w.w) { while (txt.length > 1 && g.measureText(txt + '…').width > w.w) txt = txt.slice(0, -1); txt += '…'; }
  g.fillText(txt, w.x + w.w / 2, w.y + w.h / 2); g.restore();
}
function lcdWidget(g, w) {
  const v = lcdVal(w), share = Math.min(1, Math.max(0, v.share || 0)), track = w.color + '3c', X = w.x, Y = w.y, W = w.w, H = w.h;
  if (w.kind === 'text' || lcdTextOnly(w.src)) return lcdText(g, w, v.txt);
  if (w.kind === 'bar') {
    g.fillStyle = track; g.fillRect(X, Y, W, H);
    if (!v.ok) return lcdText(g, w, v.txt);
    g.fillStyle = w.color;
    if (W >= H) g.fillRect(X, Y, W * share, H); else g.fillRect(X, Y + H * (1 - share), W, H * share);
    return;
  }
  if (w.kind === 'ring') {
    const side = Math.min(W, H), pw = Math.max(4, side / 10), r = (side - pw) / 2, cx = X + W / 2, cy = Y + H / 2, a0 = Math.PI * .75;
    g.save(); g.lineWidth = pw; g.lineCap = 'round';
    g.strokeStyle = track; g.beginPath(); g.arc(cx, cy, r, a0, a0 + Math.PI * 1.5); g.stroke();
    if (v.ok && share > 0) { g.strokeStyle = w.color; g.beginPath(); g.arc(cx, cy, r, a0, a0 + Math.PI * 1.5 * share); g.stroke(); }
    g.restore();
    return lcdText(g, w, v.txt);
  }
  // graph: the last two minutes, the oldest on the left
  g.save(); g.strokeStyle = track; g.lineWidth = 2; g.beginPath(); g.moveTo(X, Y + H - 1); g.lineTo(X + W, Y + H - 1); g.stroke();
  const hs = LCD.hist[w.src] || [], hn = hs.length, lo = lcdTemp(w.src) ? 20 : 0;
  const hi = w.src === 'fan' ? Math.max(1000, ...hs.filter(isFinite)) : 100, pts = [];
  hs.forEach((x, i) => { if (isFinite(x)) pts.push([X + W * (LCD_HN - hn + i) / (LCD_HN - 1), Y + (H - 2) * (1 - Math.min(1, Math.max(0, (x - lo) / (hi - lo))))]); });
  if (pts.length >= 2) {
    g.strokeStyle = w.color; g.lineWidth = 3; g.lineJoin = g.lineCap = 'round'; g.beginPath();
    pts.forEach(([x, y], i) => i ? g.lineTo(x, y) : g.moveTo(x, y)); g.stroke(); g.restore();
  } else { g.restore(); lcdText(g, w, v.txt); }
}
// drawn once per change or new values (no loop), not while the window is hidden
const lcdKick = () => { if (LCD.ed && !LCD.raf) LCD.raf = requestAnimationFrame(lcdFrame); };
function lcdFrame() {
  LCD.raf = 0;
  const c = $('#lcded .lcd-stage'), E = LCD.ed;
  if (!c || !E || document.body.classList.contains('idle')) return;
  const g = c.getContext('2d'), P = LCD.page, s = E.w[LCD.sel];
  g.fillStyle = E.bg[P - 1]; g.fillRect(0, 0, LCD_PX, LCD_PX);
  E.w.forEach(w => { if (w.page === P) lcdWidget(g, w); });
  if (s && s.page === P) {
    g.save(); g.lineWidth = 1.5; g.setLineDash([6, 4]);
    g.strokeStyle = '#000'; g.strokeRect(s.x + .5, s.y + .5, s.w - 1, s.h - 1);
    g.strokeStyle = '#fff'; g.lineDashOffset = 5; g.strokeRect(s.x + .5, s.y + .5, s.w - 1, s.h - 1);
    g.setLineDash([]); g.fillStyle = '#fff'; g.strokeStyle = '#000'; g.fillRect(s.x + s.w - 10, s.y + s.h - 10, 10, 10); g.strokeRect(s.x + s.w - 10, s.y + s.h - 10, 10, 10);
    g.restore();
  }
  g.fillStyle = 'rgba(0,0,0,.72)'; g.beginPath(); g.rect(0, 0, LCD_PX, LCD_PX); g.arc(240, 240, 240, 0, Math.PI * 2); g.fill('evenodd');   // the screen is round
}

// what had the focus, found again after a redraw
const lcdFocusKey = a => !a || !$('#lcded-body').contains(a) ? '' : a.dataset.k ? `[data-k="${a.dataset.k}"]`
  : a.dataset.act ? `[data-act="${a.dataset.act}"]${a.dataset.n ? `[data-n="${a.dataset.n}"]` : ''}` : a.classList.contains('lcd-stage') ? '.lcd-stage' : '';
const lcdFocus = (sel, alt) => { const b = $('#lcded-body'), f = (sel && b.querySelector(sel + ':not(:disabled)')) || (alt && b.querySelector(alt)); if (f) f.focus(); };
function lcdRender(force) {
  const body = $('#lcded-body');
  if (LCD.ed) return lcdRenderEd(force);
  const L = lcdList(), lock = proLocked(), full = L.length >= LCD_MAX;
  const sig = JSON.stringify([L, lock, LANG, LCD.err, LCD.sure, LCD.wait]);
  if (!force && sig === LCD.sig) return;
  LCD.sig = sig;
  const keep = lcdFocusKey(document.activeElement);
  body.innerHTML = `<p class="hint rules-note">${t('lcd.note')}</p>
    ${lock ? `<div class="rules-lock"><div><b>${t('lcd.lock')}</b><p class="muted">${t('lcd.lock.text')}</p></div><div class="btn-row"><button class="btn small primary" type="button" data-act="buy">${t('pro.buy')}</button><button class="btn small ghost" type="button" data-act="key">${t('pro.lock.key')}</button></div></div>` : ''}
    <div class="rules-list">${L.map(l => { const nm = esc(l.name), sure = LCD.sure === l.n; return `
      <div class="rule"><div class="rule-head"><b>${nm}</b><span class="grow"></span><span class="muted">${t('lcd.pages.n', l.pages)}</span>
        <button class="btn small" type="button" data-act="edit" data-n="${l.n}" aria-label="${t('rules.edit')}: ${nm}"${lock || l.newer ? ' disabled' : ''}${l.newer ? ` title="${t('lcd.newer')}"` : ''}><span>${t('rules.edit')}</span></button>
        <button class="btn small danger" type="button" data-act="del" data-n="${l.n}" aria-label="${t(sure ? 'rules.del.sure' : 'rules.del')}: ${nm}"${LCD.wait ? ' disabled' : ''}><span>${t(sure ? 'rules.del.sure' : 'rules.del')}</span></button>
      </div>${l.newer ? `<p class="rule-st warn">${t('lcd.newer')}</p>` : ''}</div>`; }).join('') || `<p class="hint">${t('lcd.empty')}</p>`}</div>
    ${LCD.err ? `<p class="hint warn" role="alert">${esc(LCD.err)}</p>` : ''}
    <div class="rules-new">
      <select class="select" data-k="tpl" aria-label="${t('lcd.tpl')}"${lock || full ? ' disabled' : ''}>${['minimal', 'monitoring', 'music', 'blank'].map(x => `<option value="${x}">${t('lcd.tpl.' + x)}</option>`).join('')}</select>
      <button class="btn small primary" type="button" data-act="new"${lock || full ? ' disabled' : ''}><span>+ ${t('lcd.new')}</span></button>
    </div>
    ${full ? `<p class="hint">${t('lcd.full', LCD_MAX)}</p>` : ''}`;
  lcdFocus(keep, '[data-act="new"]:not(:disabled), button:not(:disabled)');
}
function lcdRenderEd(force) {
  const body = $('#lcded-body'), E = LCD.ed;
  let c = body.querySelector('.lcd-stage');
  if (!c || force) {   // the canvas stays across redraws (a drag holds the pointer on it)
    body.innerHTML = `<div class="rule-ed"><div class="lcd-top"></div><div class="lcd-ed"><canvas class="lcd-stage" width="${LCD_PX}" height="${LCD_PX}" tabindex="0"></canvas><div class="lcd-side"></div></div><div class="lcd-foot"></div></div>`;
    c = body.querySelector('.lcd-stage');
  }
  c.setAttribute('aria-label', t('lcd.stage'));
  const keep = lcdFocusKey(document.activeElement);
  const opt = (v, cur, txt) => `<option value="${v}"${String(v) === String(cur) ? ' selected' : ''}>${txt}</option>`;
  const num = (k, v, a, b, lbl) => `<label class="re-fld"><span>${lbl}</span><input type="number" data-k="${k}" min="${a}" max="${b}" value="${v}"></label>`;
  const rng = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
  const P = LCD.page;
  body.querySelector('.lcd-top').innerHTML = `
    <label class="re-fld name"><span>${t('lcd.name')}</span><input type="text" data-k="name" maxlength="64" spellcheck="false" value="${esc(E.name)}"></label>
    <label class="re-fld"><span>${t('lcd.pages')}</span><select class="select" data-k="pages">${rng(1, LCD_P).map(n => opt(n, E.pages, n)).join('')}</select></label>
    ${E.pages > 1 ? `<label class="re-fld"><span>${t('lcd.page')}</span><select class="select" data-k="page">${rng(1, E.pages).map(n => opt(n, P, n)).join('')}</select></label>
    ${num('t', E.t[P - 1], 2, 600, t('lcd.secs'))}` : ''}
    <label class="re-fld"><span>${t('lcd.bg')}</span><input type="color" data-k="bg" value="${E.bg[P - 1]}"></label>`;
  const here = E.w.map((w, i) => [w, i]).filter(([w]) => w.page === P), s = E.w[LCD.sel];
  const name = w => t('lcd.src.' + w.src) + (lcdTextOnly(w.src) ? '' : ' · ' + t('lcd.kind.' + w.kind));
  body.querySelector('.lcd-side').innerHTML = `
    <b>${t('lcd.widgets')}</b>
    <div class="lcd-ws">${here.map(([w, i]) => `<button class="btn small" type="button" data-act="sel" data-n="${i}" aria-pressed="${i === LCD.sel}">${esc(name(w))}</button>`).reverse().join('') || `<p class="hint">${t('lcd.nowidgets')}</p>`}</div>
    <div class="lcd-row">
      <button class="btn small ghost" type="button" data-act="add"${E.w.length >= LCD_W ? ' disabled' : ''}><span>+ ${t('lcd.add')}</span></button>
      <button class="btn small ghost" type="button" data-act="undo"${LCD.undo.length ? '' : ' disabled'}><span>${t('undo')}</span></button>
      <button class="btn small ghost" type="button" data-act="redo"${LCD.redo.length ? '' : ' disabled'}><span>${t('lcd.redo')}</span></button>
      <label class="check"><input type="checkbox" data-k="snap"${LCD.snap ? ' checked' : ''}><span></span><em>${t('lcd.snap')}</em></label>
    </div>
    ${s ? `<div class="lcd-row">
      <button class="btn small" type="button" data-act="back"><span>${t('lcd.back')}</span></button>
      <button class="btn small" type="button" data-act="fwd"><span>${t('lcd.fwd')}</span></button>
      <button class="btn small" type="button" data-act="dup"${E.w.length >= LCD_W ? ' disabled' : ''}><span>${t('lcd.dup')}</span></button>
      <button class="btn small danger" type="button" data-act="wdel"><span>${t('rules.del')}</span></button>
    </div>
    <div class="lcd-props">
      <label class="re-fld wide"><span>${t('lcd.src')}</span><select class="select" data-k="src">${LCD_SRC.map(x => opt(x, s.src, t('lcd.src.' + x))).join('')}</select></label>
      ${lcdTextOnly(s.src) ? '' : `<label class="re-fld"><span>${t('lcd.kind')}</span><select class="select" data-k="kind">${LCD_KIND.map(x => opt(x, s.kind, t('lcd.kind.' + x))).join('')}</select></label>`}
      ${lcdTemp(s.src) ? `<label class="re-fld"><span>${t('lcd.unit')}</span><select class="select" data-k="unit">${opt('c', s.unit, '°C')}${opt('f', s.unit, '°F')}${opt('-', s.unit, '°')}</select></label>` : ''}
      ${E.pages > 1 ? `<label class="re-fld"><span>${t('lcd.page')}</span><select class="select" data-k="wpage">${rng(1, E.pages).map(n => opt(n, s.page, n)).join('')}</select></label>` : ''}
      <label class="re-fld"><span>${t('lcd.color')}</span><input type="color" data-k="color" value="${s.color}"></label>
      ${num('size', s.size, 8, 200, t('lcd.size'))}
      ${num('x', s.x, 0, 479, t('lcd.x'))}${num('y', s.y, 0, 479, t('lcd.y'))}${num('w', s.w, 8, 480, t('lcd.w'))}${num('h', s.h, 8, 480, t('lcd.h'))}
    </div>
    ${s.src === 'music' ? `<p class="hint">${t('lcd.music.note')}</p>` : ''}` : ''}`;
  body.querySelector('.lcd-foot').innerHTML = `
    <p class="hint">${t('lcd.save.note')}</p>
    <p class="hint warn re-err" role="alert">${esc(LCD.err)}</p>
    <div class="btns">
      <button class="btn small" type="button" data-act="cancel"><span>${t('cancel')}</span></button>
      <span class="grow"></span>
      <button class="btn primary small" type="button" data-act="save"${LCD.wait ? ' disabled aria-busy="true"' : ''}><span>${t('rules.save')}</span></button>
    </div>`;
  lcdFocus(keep);
  lcdKick();
}
function lcdCommit() {
  const j = JSON.stringify(LCD.ed);
  if (j === LCD.last) return;
  LCD.undo.push(LCD.last); if (LCD.undo.length > 50) LCD.undo.shift();
  LCD.redo = []; LCD.last = j; LCD.leave = 0;
}
function lcdStep(from, to) {
  if (!from.length) return;
  to.push(LCD.last); LCD.last = from.pop(); LCD.ed = JSON.parse(LCD.last); LCD.leave = 0;
  if (LCD.sel >= LCD.ed.w.length) LCD.sel = -1;
  LCD.page = Math.min(LCD.page, LCD.ed.pages);
  lcdRenderEd();
}
function lcdEdit(n, tpl) {
  LCD.ed = lcdLoad(n, tpl); LCD.last = LCD.orig = JSON.stringify(LCD.ed);
  LCD.undo = []; LCD.redo = []; LCD.sel = -1; LCD.page = 1; LCD.err = ''; LCD.sure = 0; LCD.leave = 0; LCD.hist = {};
  lcdRenderEd(true);
  send({ cmd: 'lcd_watch' });
  clearInterval(LCD.watchT);
  LCD.watchT = setInterval(() => { if (!document.body.classList.contains('idle')) send({ cmd: 'lcd_watch' }); lcdKick(); }, 3000);   // the clock moves on too
  lcdFocus('[data-k="name"]');
}
// back to the list (or closed); changes not saved go only on a second ask
function lcdEdClose(close) {
  if (LCD.last !== LCD.orig && !LCD.leave) { LCD.leave = 1; LCD.err = t('lcd.discard'); lcdRenderEd(); return false; }
  const n = LCD.ed?.n;
  clearInterval(LCD.watchT); cancelAnimationFrame(LCD.raf); LCD.raf = 0; LCD.drag = null;
  LCD.ed = null; LCD.err = ''; LCD.hist = {};
  if (close) return true;
  lcdRender(true);
  if (n) lcdFocus(`[data-act="edit"][data-n="${n}"]`);
  return true;
}
function lcdOpen(from) {
  LCD.from = from; LCD.ed = null; LCD.err = ''; LCD.sure = 0;
  $('#lcded').classList.remove('hidden');
  lcdRender(true);
}
function lcdClose() {
  if (LCD.ed && !lcdEdClose(true)) return;
  $('#lcded').classList.add('hidden');
  if (LCD.from?.isConnected) LCD.from.focus();
}
function lcdSend(o) {
  if (LCD.wait) return;
  LCD.wait = ++LCD.req; LCD.err = '';
  clearTimeout(LCD.waitT); LCD.waitT = setTimeout(() => lcdDone({ req: String(LCD.wait), err: 'save', n: 0 }), 5000);
  send({ ...o, req: String(LCD.wait) });
}
function lcdDone(m) {
  if (!LCD.wait || String(m.req) !== String(LCD.wait)) return;
  LCD.wait = 0; clearTimeout(LCD.waitT);
  LCD.err = m.err ? t('lcd.err.' + m.err) : '';
  if (LCD.ed && !m.err) { LCD.orig = LCD.last; lcdEdClose(); lcdFocus(`[data-act="edit"][data-n="${m.n}"]`); return; }
  if (LCD.ed) { lcdRenderEd(); lcdFocus('[data-act="save"]'); return; }
  lcdRender(true);
}
function lcdSave() {
  const E = LCD.ed, name = ruleClean(E.name).slice(0, 64).trim();
  if (!name) { LCD.err = t('lcd.v.name'); lcdRenderEd(); lcdFocus('[data-k="name"]'); return; }
  const kv = [`name=${name}`, 'v=1', `pages=${E.pages}`];
  for (let p = 0; p < E.pages; p++) kv.push(`t${p + 1}=${E.t[p]}`, `bg${p + 1}=${E.bg[p].slice(1).toUpperCase()}`);
  E.w.forEach((w, i) => kv.push(`w${i + 1}=${lcdStr(w)}`));
  lcdSend({ cmd: 'lcd_save', n: String(E.n || 0), kv: kv.join('\n') });
  lcdRenderEd();
}
// a widget kept inside the screen's square, on a grid of 10 with Snap on
function lcdFit(w) {
  w.w = lcdClamp(w.w, 8, LCD_PX); w.h = lcdClamp(w.h, 8, LCD_PX);
  w.x = lcdClamp(w.x, 0, Math.min(479, LCD_PX - w.w)); w.y = lcdClamp(w.y, 0, Math.min(479, LCD_PX - w.h));
  w.size = lcdClamp(w.size, 8, 200);
}
const lcdSnap = v => LCD.snap ? Math.round(v / 10) * 10 : Math.round(v);
function lcdShowXY(w) { ['x', 'y', 'w', 'h'].forEach(k => { const i = $(`#lcded-body [data-k="${k}"]`); if (i && i !== document.activeElement) i.value = w[k]; }); }

// typing redraws the preview; a finished change (change event) is one step of Undo
function lcdField(e, done) {
  const el = e.target, k = el.dataset.k, E = LCD.ed;
  if (!k || !E || k === 'tpl') return;
  const v = el.value, s = E.w[LCD.sel], P = LCD.page;
  if (k === 'snap') { if (done) LCD.snap = el.checked ? 1 : 0; return; }
  if (k === 'name') { E.name = v; if (done) lcdCommit(); return; }
  if (k === 'page') { if (done) { LCD.page = +v; LCD.sel = -1; lcdRenderEd(); } return; }
  if (!done && el.type === 'number' && (v === '' || !el.checkValidity())) return;   // half typed: the change event settles it
  if (k === 'pages') { E.pages = +v; E.w.forEach(w => { w.page = Math.min(w.page, E.pages); }); LCD.page = Math.min(LCD.page, E.pages); }
  else if (k === 't') E.t[P - 1] = lcdClamp(v, 2, 600);
  else if (k === 'bg') E.bg[P - 1] = v.toLowerCase();
  else if (!s) return;
  else if (k === 'src') { const old = s.src; s.src = v; if (lcdTextOnly(v)) s.kind = 'text'; s.unit = !lcdTemp(v) ? '-' : lcdTemp(old) ? s.unit : 'c'; }
  else if (k === 'kind' || k === 'unit') s[k] = v;
  else if (k === 'wpage') { s.page = +v; LCD.page = s.page; }
  else if (k === 'color') s.color = v.toLowerCase();
  else if (['size', 'x', 'y', 'w', 'h'].includes(k)) { s[k] = +v; lcdFit(s); }
  if (!done) { lcdKick(); return; }
  lcdCommit(); lcdRenderEd();
}
// on the preview: a widget is picked and moved, or resized by its corner; the keys do the same
const lcdAt = e => { const r = e.target.getBoundingClientRect(); return [(e.clientX - r.left) * LCD_PX / r.width, (e.clientY - r.top) * LCD_PX / r.height]; };
// each status: the values' history for the graphs, the preview, the list when the layouts changed
function lcdStatus() {
  const sig = JSON.stringify([lcdList(), proLocked(), LANG]);   // the screens' choice follows the layouts saved or deleted
  if (sig !== LCD.osig) {
    LCD.osig = sig;
    $$('.dev-live').forEach(x => { if (x !== document.activeElement) { x.innerHTML = lcdOpts(x.dataset.sec); x.disabled = proLocked(); } });
  }
  if ($('#lcded').classList.contains('hidden')) return;
  if (!S.pro) { LCD.leave = 1; lcdClose(); return; }
  const L = S.lcd, now = Date.now();
  if (L && now - LCD.histAt >= 950) {
    LCD.histAt = now;
    ['cpu_t', 'gpu_t', 'cpu_l', 'gpu_l', 'mem', 'fan'].forEach(k => { const h = LCD.hist[k] = LCD.hist[k] || []; h.push(L[k] == null ? NaN : +L[k]); if (h.length > LCD_HN) h.shift(); });
  }
  if (LCD.ed) lcdKick(); else lcdRender();
}

// their handlers: app.js calls this where this part of it once was, once its helpers are there
function lcdBind() {
  $('#lcded-body').addEventListener('click', e => {
    const b = e.target.closest('[data-act]'); if (!b || b.disabled) return;
    const act = b.dataset.act, n = +b.dataset.n, E = LCD.ed;
    if (act === 'buy') { send({ cmd: 'open', what: 'pro' }); return; }
    if (act === 'key') { lcdClose(); proGoKey(); return; }
    if (act === 'new') { lcdEdit(0, $('#lcded-body [data-k="tpl"]').value); return; }
    if (act === 'edit') { lcdEdit(n); return; }
    if (act === 'del') {
      if (LCD.sure !== n) { LCD.sure = n; LCD.err = ''; lcdRender(); return; }
      LCD.sure = 0; lcdSend({ cmd: 'lcd_delete', n: String(n) }); lcdRender(); return;
    }
    if (!E) return;
    if (act === 'cancel') { lcdEdClose(); return; }
    if (act === 'save') { lcdSave(); return; }
    if (act === 'undo') { lcdStep(LCD.undo, LCD.redo); return; }
    if (act === 'redo') { lcdStep(LCD.redo, LCD.undo); return; }
    if (act === 'sel') { LCD.sel = n; lcdRenderEd(); return; }
    const s = E.w[LCD.sel];
    if (act === 'add') { E.w.push({ page: LCD.page, src: 'cpu_t', kind: 'text', x: 180, y: 200, w: 120, h: 80, color: '#ffffff', size: 40, unit: 'c', rest: '' }); LCD.sel = E.w.length - 1; }
    else if (!s) return;
    else if (act === 'dup') { const d = { ...s, x: s.x + 10, y: s.y + 10 }; lcdFit(d); E.w.splice(LCD.sel + 1, 0, d); LCD.sel++; }
    else if (act === 'wdel') { E.w.splice(LCD.sel, 1); LCD.sel = -1; }
    else if (act === 'fwd' || act === 'back') {   // drawn later is on top: swapped with the next one on the same page
      const d = act === 'fwd' ? 1 : -1;
      let j = LCD.sel + d; while (j >= 0 && j < E.w.length && E.w[j].page !== s.page) j += d;
      if (j < 0 || j >= E.w.length) return;
      [E.w[LCD.sel], E.w[j]] = [E.w[j], E.w[LCD.sel]]; LCD.sel = j;
    }
    lcdCommit(); lcdRenderEd();
    if (act === 'wdel') lcdFocus('.lcd-stage');
  });
  $('#lcded-body').addEventListener('input', e => lcdField(e, false));
  $('#lcded-body').addEventListener('change', e => lcdField(e, true));
  $('#lcded-body').addEventListener('pointerdown', e => {
    if (!e.target.classList.contains('lcd-stage') || !LCD.ed || e.button) return;
    const [x, y] = lcdAt(e), E = LCD.ed;
    let i = E.w.length - 1;
    while (i >= 0 && !(E.w[i].page === LCD.page && x >= E.w[i].x && x < E.w[i].x + E.w[i].w && y >= E.w[i].y && y < E.w[i].y + E.w[i].h)) i--;
    e.target.focus();
    if (i !== LCD.sel) { LCD.sel = i; lcdRenderEd(); }
    if (i < 0) return;
    const w = E.w[i];
    LCD.drag = { x, y, resize: x >= w.x + w.w - 16 && y >= w.y + w.h - 16, b: { ...w } };
    e.target.setPointerCapture(e.pointerId);
  });
  $('#lcded-body').addEventListener('pointermove', e => {
    const D = LCD.drag, s = LCD.ed?.w[LCD.sel]; if (!D || !s) return;
    const [x, y] = lcdAt(e);
    if (D.resize) { s.w = lcdSnap(D.b.w + x - D.x); s.h = lcdSnap(D.b.h + y - D.y); }
    else { s.x = lcdSnap(D.b.x + x - D.x); s.y = lcdSnap(D.b.y + y - D.y); }
    lcdFit(s); lcdShowXY(s); lcdKick();
  });
  ['pointerup', 'pointercancel'].forEach(ev => $('#lcded-body').addEventListener(ev, () => { if (LCD.drag) { LCD.drag = null; lcdCommit(); lcdRenderEd(); } }));
  $('#lcded').addEventListener('keydown', e => {
    if (!LCD.ed) return;
    const typing = e.target.closest('input:not([type=checkbox]), textarea, select');
    if ((e.ctrlKey || e.metaKey) && !typing && ['z', 'y'].includes(e.key.toLowerCase())) {   // the editor's own Undo, not the window's
      e.preventDefault(); e.stopPropagation();
      if (e.key.toLowerCase() === 'y' || e.shiftKey) lcdStep(LCD.redo, LCD.undo); else lcdStep(LCD.undo, LCD.redo);
      return;
    }
    if (!e.target.classList.contains('lcd-stage')) return;
    const s = LCD.ed.w[LCD.sel]; if (!s) return;
    const d = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key], st = LCD.snap ? 10 : 1;
    if (d) {
      e.preventDefault();
      if (e.shiftKey) { s.w += d[0] * st; s.h += d[1] * st; } else { s.x += d[0] * st; s.y += d[1] * st; }
      lcdFit(s); lcdCommit(); lcdRenderEd();
    } else if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault(); LCD.ed.w.splice(LCD.sel, 1); LCD.sel = -1; lcdCommit(); lcdRenderEd();
    }
  });
  $('#lcded-x').addEventListener('click', lcdClose);
  $('#lcded').addEventListener('pointerdown', e => { if (e.target.id === 'lcded') lcdClose(); });
  document.addEventListener('keydown', e => {
    if (e.key !== 'Escape' || $('#lcded').classList.contains('hidden') || !pk.classList.contains('hidden')) return;
    e.preventDefault();
    if (LCD.ed) lcdEdClose(); else lcdClose();
  });
}

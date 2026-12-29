// SPDX-License-Identifier: GPL-3.0-only
'use strict';
// The effect constructor: its window, drafts and scenes. A plain script loaded before app.js: at the top level only
// declarations (they use app.js's helpers and state when called, never while loading); cmpBind() at the end.

// ---- the constructor ([custom], effects.c comp_*): up to 8 layers of plain shapes, each a line of words (l1..l8),
// and up to 3 of their settings shown on the effect panel (k1..k3: "layer setting from to name"; from > to runs it
// backwards, setting c is the layer's own colour). The editor works on a draft with its own undo: nothing reaches
// [custom] until Apply (comp_apply, all 11 keys as one change, for the profile it was opened in).
const fxc = fxPreview.comp, CMP_LP = Object.fromEntries(fxc.LPD.map((d, i) => [d[0], i]));
const CMP_P = { fill: ['v'], grad: ['a', 'sz', 'v'], wave: ['a', 'sz', 'v'], noise: ['a', 'sz', 'v'], dots: ['n', 'w', 'sf', 'v'],
  ring: ['x', 'y', 'sz', 'w', 'sf', 'dur', 'per'], spark: ['n', 'life', 'tail', 'v', 'w'] };
const CMP_TUT = {   // knob names are i18n keys, written in the window's language when the composition is taken
  reactor: { l: fxc.DEFAULT, k: ['2 c 0 0 cmp.k.colour', '2 per 6 2 cmp.k.waves', '3 n 1 30 cmp.k.sparks'] },
  lights: { l: ['s:grad c:p v:20', 's:dots n:12 w:35 sf:40 b:mask'], k: ['1 v -100 100 cmp.k.speed', '2 n 4 30 cmp.k.lights'] },
  music: { l: ['s:noise c:p sz:80 v:8 o:40 mp:o ma:60 ms:level', 's:ring c:#ffffff dur:0.6 per:0.9 w:8 sf:80 o:0 mp:o ma:100 ms:beat b:add'], k: ['2 c 0 0 cmp.k.beat', '1 ma 0 100 cmp.k.react'] },
};
const cmpNum = v => String(+(+v).toFixed(2));
const cmpLabel = s => String(s || '').replace(/[;#\[\]=\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40);
const cmpName = L => L.name || t('cmp.s.' + fxc.SHAPES[L.shape]);   // shown through esc(): a name is the user's text
// the settings a layer reads: its shape's, strength and the colour always, the rest once what needs them is on
const cmpUses = L => { const s = fxc.SHAPES[L.shape]; return ['c', 'o', 'hide', ...CMP_P[s], ...(s === 'ring' ? ['fade'] : []), ...(L.blend === 4 ? ['inv'] : []), ...(L.ap >= 0 ? ['aa', 'at'] : []), ...(L.mp >= 0 ? ['ma'] : [])]; };
// a knob from its words, on the layers it was saved with (null: not one)
function knobParse(s, layers) {
  const m = /^([1-8]) (\w+) (-?[\d.]+) (-?[\d.]+) ?(.*)$/.exec(String(s || '').trim()); if (!m) return null;
  const L = layers[m[1] - 1], lo = +m[3], hi = +m[4];
  if (!L || !(m[2] === 'c' || Object.hasOwn(CMP_LP, m[2])) || !isFinite(lo) || !isFinite(hi)) return null;
  return { L, p: m[2], lo, hi, label: cmpLabel(m[5]) };
}
const knobStr = (K, layers) => [layers.indexOf(K.L) + 1, K.p, cmpNum(K.lo), cmpNum(K.hi), K.label].join(' ').trim();
// a keyframe track (t1..t8, effects.c track_parse): a setting of one layer taken from keys over dur seconds, rep 0 loop,
// -1 bounce, N times; keys [t, v, ease l|h|s]. src: the words after the layer number as they were read, written back
// as they are while untouched (without Pro the core takes only tracks it already holds, word for word)
function trackParse(s, layers) {
  const T = fxc.track(s, layers.map((x, i) => x ? i : -1)); if (!T) return null;
  return { L: layers[T.layer], p: T.p, dur: T.dur, rep: T.rep, keys: T.kt.map((t, i) => [t, T.kv[i], T.ke[i]]), src: String(s).trim().replace(/^\S+\s+/, '') };
}
const trackStr = (T, layers, off = 0) => (layers.indexOf(T.L) + 1 + off) + ' ' + (T.src || [fxc.LPD[T.p][0], cmpNum(T.dur), T.rep < 0 ? 'bounce' : T.rep || 'loop',
  ...T.keys.map(([t, v, e]) => cmpNum(t) + ':' + cmpNum(v) + (e === 'l' ? '' : ':' + e))].join(' '));
const cmpWords = (L, K, T = []) => [L.map(fxc.line), K.map(x => knobStr(x, L)), T.map(x => trackStr(x, L))];
function cmpTut(id) {
  const T = CMP_TUT[id], L = T.l.map(fxc.parse);
  return { L, K: T.k.map(s => knobParse(s.replace(/cmp\.k\.\w+$/, x => t(x)), L)).filter(Boolean), T: [] };
}
// [custom] as the core reads it (nothing made: the reactor, with its knobs); get(k) is one saved key
function cmpLoad(get) {
  const raw = [], L = [];
  for (let i = 1; i <= fxc.MAX; i++) { const v = get('l' + i), x = v ? fxc.parse(v) : null; raw.push(x); if (x) L.push(x); }
  if (!L.length) return cmpTut('reactor');
  const T = []; for (let i = 1; i <= fxc.MAX; i++) { const x = trackParse(get('t' + i), raw); if (x) T.push(x); }
  return { L, K: [1, 2, 3].map(i => knobParse(get('k' + i), raw)).filter(Boolean), T };
}
const cmpNow = () => cmpLoad(k => cv('custom', k, ''));
// the lines, knobs and tracks to [custom], only the keys that change (a track's layer number may move with the lines)
function cmpWrite([lines, knobs, tracks], soon) {
  const set = soon ? setCfgSoon : setCfg, put = (k, v) => { if (cv('custom', k, '') !== v) set('custom', k, v); };
  for (let i = 0; i < fxc.MAX; i++) put('l' + (i + 1), lines[i] || '');
  for (let i = 0; i < 3; i++) put('k' + (i + 1), knobs[i] || '');
  for (let i = 0; i < fxc.MAX; i++) put('t' + (i + 1), tracks[i] || '');
}
const cmpHex = L => L.col === -2 ? rgb2hex(...L.rgb) : (p => p[Math.max(0, L.col) % p.length])(effPal('custom'));

// the effect panel: the knobs, and the button that opens the editor
function cmpSide(box) {
  const c = cmpNow();
  const html = c.K.map((K, i) => K.p === 'c'
    ? `<div class="set-row"><b>${esc(K.label || t('cmp.colour'))}</b><button type="button" class="sw" data-kn="${i}" aria-label="${esc(K.label || t('cmp.colour'))}"></button></div>`
    : `<div class="field"><div class="lbl"><span>${esc(K.label || t('cmp.p.' + K.p))}</span><b data-kn="${i}"></b></div><input type="range" class="range" data-kn="${i}" min="0" max="100" step="1" aria-label="${esc(K.label || t('cmp.p.' + K.p))}"></div>`).join('') +
    (c.K.length ? '' : `<p class="note">${t('cmp.knob.none')}</p>`) +
    (cv('custom', 'sc', '') === '1' && cmpStore('cscene.').some(s => s.L.length) ? `<p class="note">${t('cmp.sc.side')}</p>` : '') +   // the engine plays the scenes instead
    `<button class="btn small" type="button" id="cmp-open">${t('cmp.open')}</button>`;
  if (box.dataset.html !== LANG + 'custom' + html) {
    box.dataset.html = LANG + 'custom' + html; box.innerHTML = html;
    box.querySelector('#cmp-open').addEventListener('click', cmpOpen);
    box.querySelectorAll('input[data-kn]').forEach(r => {
      r.addEventListener('input', () => { cmpKnobSet(+r.dataset.kn, +r.value); fill(r); });
      r.addEventListener('change', renderEffectSide);
    });
    box.querySelectorAll('button[data-kn]').forEach(b => b.addEventListener('click', () =>
      openPicker(b, b.title, hex => { cmpKnobSet(+b.dataset.kn, hex); b.style.setProperty('--c', hex); b.title = hex; })));
  }
  c.K.forEach((K, i) => {
    const sw = box.querySelector(`button[data-kn="${i}"]`), r = box.querySelector(`input[data-kn="${i}"]`);
    if (sw) { const hex = cmpHex(K.L); sw.style.setProperty('--c', hex); sw.title = hex; }
    if (r) { const v = K.L.p[CMP_LP[K.p]]; setRange(r, K.hi === K.lo ? 0 : Math.round((v - K.lo) / (K.hi - K.lo) * 100)); box.querySelector(`b[data-kn="${i}"]`).textContent = cmpNum(v); }
  });
}
// a knob moved: v is 0..100 along from..to, or a colour
function cmpKnobSet(i, v) {
  const c = cmpNow(), K = c.K[i]; if (!K) return;
  if (K.p === 'c') { K.L.col = -2; K.L.rgb = hex2rgb(v); }
  else {
    const j = CMP_LP[K.p], d = fxc.LPD[j];
    K.L.p[j] = Math.min(d[3], Math.max(d[2], +(K.lo + (K.hi - K.lo) * v / 100).toFixed(2)));
    const b = $(`#fx-params b[data-kn="${i}"]`); if (b) b.textContent = cmpNum(K.L.p[j]);
  }
  cmpWrite(cmpWords(c.L, c.K, c.T), true);   // all of it: with nothing saved yet the reactor is written whole
}

// the editor window. cur: the draft's words; base: what [custom] holds (dirty when they differ); live: [custom] as
// last seen; prof: the profile the draft is for; tok: bumped on each open and profile change, so a late reply or
// timer of an earlier one does nothing; st: '' | 'sent' | 'applied' | 'err' (why); away: hidden behind the preset
// or share window it opened, coming back when that one closes; moved: a profile came on meanwhile (1: the draft was
// kept in Drafts, 2: Drafts were full)
// g: the gesture now (bumped on each press, release, cancel, key press, leaving the window), ag: the one of the last
// undo step; t, play, rate, pt: the preview's own clock (never saved); solo: the layer the preview shows alone
const CMP = { L: [], K: [], T: [], sel: 0, cur: '', hist: [], fut: [], ctl: '', g: 0, ag: -1, open: {}, raf: 0, last: 0, t: 0, play: 1, rate: 1, pt: 0, solo: null,
  base: '', live: '', prof: '', tok: 0, st: '', why: '', req: '', sent: '', timer: 0, away: 0, moved: 0, from: null, keep: null, rec: 0, rt: 0, recCur: '' };
let cmpReq = 0;
const cmpSnap = () => JSON.stringify(cmpWords(CMP.L, CMP.K, CMP.T));
const cmpLiveSnap = () => (c => JSON.stringify(cmpWords(c.L, c.K, c.T)))(cmpNow());
const cmpDirty = () => CMP.cur !== CMP.base;
// [lines, knobs, tracks] as all 19 "key=value" lines (an empty one clears that key), for comp_apply (with sc: 20) and a
// preset's fxkv
const cmpKv = ([l, k, tr = []], sc) => Array.from({ length: fxc.MAX }, (_, i) => 'l' + (i + 1) + '=' + (l[i] || '')).concat([0, 1, 2].map(i => 'k' + (i + 1) + '=' + (k[i] || '')),
  Array.from({ length: fxc.MAX }, (_, i) => 't' + (i + 1) + '=' + (tr[i] || '')), sc == null ? [] : ['sc=' + sc]).join('\n');
const cmpShown = () => !$('#cdlg').classList.contains('hidden') || !!CMP.away;
// the editor's layers, knobs and tracks from a snapshot's words
function cmpFrom(snap) {
  const [l, k, tr = []] = JSON.parse(snap), L = l.map(fxc.parse);
  return { L, K: k.map(s => knobParse(s, L)).filter(Boolean), T: tr.map(s => trackParse(s, L)).filter(Boolean) };
}
function cmpSet(snap) {   // the editor shows these words
  const si = CMP.L.indexOf(CMP.solo);   // the preview's solo stays on the same place in the list
  Object.assign(CMP, cmpFrom(snap)); CMP.sel = Math.max(0, Math.min(CMP.sel, CMP.L.length - 1));
  CMP.solo = CMP.L[si] || null; CMP.cur = snap;
}
// c: a composition to start from (a draft), else what [custom] holds
function cmpOpen(c) {
  const live = cmpLiveSnap();
  CMP.tok++; clearTimeout(CMP.timer);
  clearTimeout(CMP.rt);
  Object.assign(CMP, { sel: 0, hist: [], fut: [], ctl: '', open: {}, base: live, live, prof: cv('general', 'profile', ''), st: '', why: '', req: '', away: 0, moved: 0, note: '', solo: null, ab: 0,
    keep: null, rec: cv('crecover', 'at', '') ? 1 : 0, recCur: '',
    t: stillMotion() ? 3 : 0, play: stillMotion() ? 0 : 1, pt: 0 });   // reduced motion: a still frame until Play
  if (!(c && c.L)) CMP.from = document.activeElement;
  cmpSet(c && c.L ? JSON.stringify(cmpWords(c.L, c.K, c.T)) : live);
  cmpTutOpts();
  $('#cdlg-ask').classList.add('hidden');
  cmpBig(0);
  $('#cdlg').classList.remove('hidden');
  cmpRender(); cmpWFit();
  if (!CMP.raf) CMP.raf = requestAnimationFrame(cmpPreview);
  setTimeout(() => $('#cdlg-tut').focus(), 30);
}
function cmpTutOpts() {
  const D = cmpDrafts();
  $('#cdlg-tut').setAttribute('aria-label', t('cmp.tut'));
  $('#cdlg-tut').innerHTML = `<option value="">${t('cmp.tut')}</option>` + Object.keys(CMP_TUT).map(id => `<option value="${id}">${t('cmp.tut.' + id)}</option>`).join('') +
    (D.length ? `<optgroup label="${esc(t('cmp.drafts'))}">${D.map(d => `<option value="d${d.n}">${esc(d.name)}</option>`).join('')}</optgroup>` : '');
}
// the window goes; the draft goes with it (asked first in cmpTryClose)
function cmpClose() {
  CMP.tok++; clearTimeout(CMP.timer); clearTimeout(CMP.rt); CMP.away = 0; cmpBig(0);
  if (!CMP.rec && cv('crecover', 'at', '')) draftSend('r', '', () => {});   // a close the user chose: nothing to recover
  $('#cdlg').classList.add('hidden'); closePicker(); flushSets(); renderEffectSide();
  const f = CMP.from && CMP.from.isConnected ? CMP.from : $('#cmp-open'); if (f) f.focus();
}
function cmpTryClose() {
  if (!cmpDirty()) { cmpClose(); return; }
  $('#cdlg-ask-text').textContent = t('cmp.ask.text');
  $('#cdlg-ask').classList.remove('hidden'); $('#cdlg-row').classList.add('hidden');
  $('#cdlg-ask-keep').focus();
}
function cmpAskBack() { $('#cdlg-ask-export').classList.add('hidden'); $('#cdlg-ask-keep span').textContent = t('cmp.ask.keep'); $('#cdlg-ask').classList.add('hidden'); $('#cdlg-row').classList.remove('hidden'); $('#cdlg-close').focus(); }
// behind a window it opened (Save as a preset, Share), and back when that one closes
function cmpAway() { CMP.away = 1; cmpBig(0); $('#cdlg').classList.add('hidden'); closePicker(); }
function cmpBack() {
  if (!CMP.away) return;
  CMP.away = 0; $('#cdlg').classList.remove('hidden'); cmpRender();
  if (!CMP.raf) CMP.raf = requestAnimationFrame(cmpPreview);
  setTimeout(() => $('#cdlg-tut').focus(), 30);
}
// after each edit: a step of the editor's undo, one per gesture (a drag of a slider, a held key, a drag in the
// colour picker is one; a structural change, ctl '', is always its own); nothing is written
function cmpChanged(ctl) {
  const s = cmpSnap(); if (s === CMP.cur) return;
  if (!ctl || ctl !== CMP.ctl || CMP.g !== CMP.ag) { CMP.hist.push(CMP.cur); if (CMP.hist.length > 50) CMP.hist.shift(); }
  CMP.fut.length = 0; CMP.cur = s; CMP.ctl = ctl || ''; CMP.ag = CMP.g; CMP.note = ''; CMP.ab = 0;   // an edit shows the draft again
  if (CMP.st !== 'sent') CMP.st = '';
  cmpTools(); cmpRecSoon();
}
function cmpUndo(redo) {
  const from = redo ? CMP.fut : CMP.hist, to = redo ? CMP.hist : CMP.fut;
  if (!from.length) return;
  to.push(CMP.cur); cmpSet(from.pop()); CMP.ctl = '';
  if (CMP.st !== 'sent') CMP.st = '';
  cmpRender(); cmpRecSoon();
}
function cmpTools() {
  const dirty = cmpDirty();
  $('#cdlg-undo').disabled = !CMP.hist.length; $('#cdlg-redo').disabled = !CMP.fut.length;
  $('#cdlg-add').disabled = CMP.L.length >= fxc.MAX;
  document.querySelectorAll('#cdlg-blocks button').forEach(b => { b.disabled = CMP.L.length >= fxc.MAX; });
  cmpHand();
  $('#cdlg-apply').disabled = !dirty || CMP.st === 'sent'; $('#cdlg-revert').disabled = !dirty;
  if (!dirty) CMP.ab = 0;   // nothing to compare: the draft is what is applied
  const ab = $('#cdlg-ab'); ab.disabled = !dirty; ab.setAttribute('aria-pressed', String(!!CMP.ab));
  const st = $('#cdlg-st'), key = CMP.st === 'sent' ? 'cmp.st.sent' : CMP.st === 'err' ? 'cmp.st.err.' + CMP.why : dirty ? 'cmp.st.draft' : CMP.st === 'applied' ? 'cmp.st.applied' : '';
  st.textContent = [key ? t(key) : '', CMP.note].filter(Boolean).join(' · '); st.className = 'cdlg-st' + (CMP.st === 'err' ? ' bad' : dirty ? ' draft' : CMP.st === 'applied' ? ' ok' : '');
  const so = cmpSolo(), on = L => L.p[CMP_LP.hide] < 0.5;
  $('#cdlg-cap').textContent = [CMP.ab ? t('cmp.ab.on') : '', t('cmp.view.model'), CMP.L.some(L => on(L) && L.mp >= 0) ? t('cmp.view.demo') : '',
    so && !CMP.ab ? t('cmp.solo.on', CMP.L.indexOf(so) + 1) : '', so && !CMP.ab && so.blend === 4 ? t('cmp.mask.bw') : ''].filter(Boolean).join(' · ');
  const mv = $('#cdlg-moved'); mv.classList.toggle('hidden', !CMP.moved);
  if (CMP.moved) $('#cdlg-moved-text').textContent = t(['', 'cmp.moved', 'cmp.moved.full', 'cmp.moved.fail', 'cmp.moved.saving', 'cmp.draft.cap'][CMP.moved]);
  $('#cdlg-moved-retry').classList.toggle('hidden', CMP.moved !== 3);
  $('#cdlg-rec').classList.toggle('hidden', !CMP.rec);
  if (CMP.rec) { const at = +cv('crecover', 'at', 0); $('#cdlg-rec-text').textContent = t('cmp.rec', at ? new Date(at).toLocaleString(LANG, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : ''); }
}
// Apply: the draft as [custom], one change, for the profile it is for; the core answers comp_done
function cmpApply() {
  if (!cmpDirty() || CMP.st === 'sent') return;
  const req = String(++cmpReq), tok = CMP.tok;
  Object.assign(CMP, { st: 'sent', why: '', req, sent: CMP.cur });
  flushSets();   // the panel's knobs still on their way go first
  send({ cmd: 'comp_apply', p: CMP.prof, req, kv: cmpKv(JSON.parse(CMP.cur), cv('custom', 'sc', '')) });   // sc as it is: the scenes are set apart
  clearTimeout(CMP.timer);
  CMP.timer = setTimeout(() => { if (CMP.tok === tok) cmpDone({ req, err: 'noreply' }); }, 4000);
  cmpTools();
}
function cmpDone(m) {
  if (!CMP.req || m.req !== CMP.req) return;   // a reply for an editor closed, reopened or moved to another profile since
  clearTimeout(CMP.timer); CMP.req = '';
  // 'save': in use, only not on disk yet; 'prof', 'bad', 'noreply': not taken
  if (!m.err || m.err === 'save') { CMP.base = CMP.live = CMP.sent; cmpRecSoon(); }
  CMP.st = m.err ? 'err' : 'applied'; CMP.why = m.err || '';
  cmpTools(); renderEffectSide();
}
function cmpRevert() {
  if (!cmpDirty()) return;
  Object.assign(CMP, cmpFrom(CMP.base)); CMP.sel = Math.min(CMP.sel, CMP.L.length - 1);   // one step of undo, like any other change
  cmpChanged(''); cmpRender();
}
// a state came while the editor is up: [custom] changed (a preset, the phone, the panel) or another profile came on
function cmpState(switched) {
  const live = cmpLiveSnap();
  if (switched) {
    const dirty = cmpDirty();
    CMP.tok++; CMP.req = ''; clearTimeout(CMP.timer);
    if (dirty) cmpMovedSave();   // kept (marked with the old profile), never applied to the new one by itself
    Object.assign(CMP, { prof: cv('general', 'profile', ''), base: live, live, hist: [], fut: [], ctl: '', st: '', why: '', solo: null, ab: 0 });   // no undo across profiles
    if (!dirty) { cmpSet(live); CMP.moved = 0; }
    cmpTutOpts();
    if (!CMP.away) cmpRender();
    return;
  }
  if (live === CMP.live) { if (!CMP.away && cmpStk() !== CMP.stk) cmpRender(); return; }   // Pro came or went, the scenes or groups changed
  const dirty = cmpDirty();
  CMP.live = CMP.base = live;
  if (!dirty) cmpSet(live);
  if (!CMP.away) cmpRender();
  cmpRecSoon();
}

// ---- drafts ([cdraft.1..16], not a profile's): name, at (ms), prof, l1..l8, k1..k3. Written only when asked
// (closing with changes) or when a profile comes on under unapplied changes; never overwritten
const CDRAFT_MAX = 16;
function cmpDrafts() {
  const D = [];
  for (let n = 1; n <= CDRAFT_MAX; n++) if (cv('cdraft.' + n, 'at', '')) D.push({ n, name: cv('cdraft.' + n, 'name', '') || t('cmp.drafts'), at: +cv('cdraft.' + n, 'at', 0) });
  return D.sort((a, b) => b.at - a.at);
}
// the core writes a draft's section whole and answers draft_done once it is on disk (or not): err '' | 'full' | 'save' |
// 'bad', 'noreply' after 4 s; done(err, n) once per request. A late answer after noreply only refreshes the lists (its state)
const DRAFT_W = {};
function draftSend(slot, kv, done) {
  const req = String(++cmpReq);
  DRAFT_W[req] = { done, timer: setTimeout(() => draftDone({ req, err: 'noreply' }), 4000) };
  send({ cmd: 'draft_save', req, slot, kv });
}
function draftDone(m) {
  const w = DRAFT_W[m.req]; if (!w) return;
  delete DRAFT_W[m.req]; clearTimeout(w.timer); w.done(m.err || '', +m.n || 0);
}
// the editor's work as a draft's 22 lines: name, at, prof (the profile it was for; drafts belong to none), l1..l8, k1..k3, t1..t8
function cmpDraftKv() {
  const when = new Date().toLocaleString(LANG, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  return ['name=' + cmpLabel(t('cmp.draft.name', when)), 'at=' + Date.now(), 'prof=' + CMP.prof, cmpKv(JSON.parse(CMP.cur))].join('\n');
}
// the work into the first free draft; a second ask while one is on its way (a profile switch during Save the draft)
// waits for that same one, so the work is never kept twice
function cmpDraftSave(done) {
  if (CMP.keep) { CMP.keep.push(done); return; }
  const w = CMP.keep = [done];
  draftSend('', cmpDraftKv(), (err, n) => { if (CMP.keep === w) CMP.keep = null; w.forEach(f => f(err, n)); });
}
function cmpMovedSave() {
  const tok = CMP.tok; CMP.moved = 4;
  cmpDraftSave(err => {
    if (CMP.tok !== tok) return;
    CMP.moved = !err ? 1 : err === 'full' ? 2 : err === 'cap' ? 5 : 3; cmpTutOpts(); if (!CMP.away) cmpTools();
  });
  if (!CMP.away) cmpTools();
}
// the recovery copy [crecover]: the unapplied work, 3 s after the last change, for an editor that went without being
// closed (a crash, a power cut); cleared once nothing is unapplied and on a close. Never applied by itself
function cmpRecSoon() {
  clearTimeout(CMP.rt);
  if (!CMP.rec) CMP.rt = setTimeout(cmpRecWrite, 3000);   // an offer not answered yet: its copy stays as it is
}
function cmpRecWrite() {
  if (CMP.rec || !cmpShown()) return;
  const dirty = cmpDirty(), cur = dirty ? CMP.cur : '';
  if (cur === CMP.recCur && (dirty || !cv('crecover', 'at', ''))) return;
  const tok = CMP.tok; CMP.recCur = cur;
  draftSend('r', dirty ? cmpDraftKv() : '', err => {
    if (!err || CMP.tok !== tok) return;
    CMP.recCur = ''; CMP.note = t('cmp.rec.fail'); cmpTools();
  });
}
const cmpDraft = n => cmpLoad(k => cv('cdraft.' + n, k, ''));
const draftKeys = () => ['name', 'at', 'prof'].concat(Array.from({ length: fxc.MAX }, (_, i) => 'l' + (i + 1)), ['k1', 'k2', 'k3'], Array.from({ length: fxc.MAX }, (_, i) => 't' + (i + 1)));
const draftPut = (n, k, v) => { setCfgLocal('cdraft.' + n, k, v); send({ cmd: 'set', s: 'cdraft.' + n, k, v }); };   // no p: a draft is no profile's
// a draft's lines as a constructor's [lines, knobs, tracks] (kept in order: knobs and tracks point at layers by place)
const draftComp = n => (c => [c.L.map(fxc.line), c.K.map(x => knobStr(x, c.L)), c.T.map(x => trackStr(x, c.L))])(cmpDraft(n));
function draftSub(d) {
  const p = cv('cdraft.' + d.n, 'prof', ''), pn = p && cv('profile.' + p, 'name', '');
  const when = d.at ? new Date(d.at).toLocaleString(LANG, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '';
  return [t('draft.layers', draftComp(d.n)[0].length), when, pn ? t('draft.from', pn) : ''].filter(Boolean).join(' · ');
}
let DDLG = 0, DDLG_FROM = null;   // the draft in the window, and what to focus after it
function draftDialog(n) {
  const d = cmpDrafts().find(x => x.n === n); if (!d) return;
  DDLG = n; DDLG_FROM = document.activeElement;
  $('#ddlg-name').value = d.name; $('#ddlg-note').textContent = draftSub(d) + '. ' + t('draft.note');
  const del = $('#ddlg-del'); del.classList.remove('confirm'); del.querySelector('span').textContent = t('preset.delete');
  $('#ddlg-preset').disabled = presets().length >= 32;
  $('#ddlg').classList.remove('hidden');
  setTimeout(() => { $('#ddlg-name').focus(); $('#ddlg-name').select(); }, 30);
}
function draftClose() {
  $('#ddlg').classList.add('hidden'); DDLG = 0;
  if (FX_TAB === 'presets') buildEffects();
  const f = DDLG_FROM && DDLG_FROM.isConnected ? DDLG_FROM : $('#fx-tabs button[data-v="presets"]'); if (f) f.focus();
}
function cmpRender() { CMP.stk = cmpStk(); cmpList(); cmpEdit(); cmpKnobs(); cmpScenes(); cmpTools(); cmpPlayUi(); cmpWake(); }
// what besides [custom] changes the editor: the Pro lock, the stored scenes and groups
const cmpStk = () => JSON.stringify([proLocked(), Object.keys(S.cfg).filter(s => /^c(scene|group)\.\d+$/.test(s)).map(s => [s, S.cfg[s]])]);
function cmpList() {
  const n = CMP.L.length, off = L => L.p[CMP_LP.hide] >= 0.5, pal = effPal('custom');
  const chip = L => L.col === -1 && pal.length > 1 ? `linear-gradient(90deg,${pal.join(',')})` : cmpHex(L);
  $('#cdlg-list').innerHTML = CMP.L.map((L, i) => `<li class="${i === CMP.sel ? 'on' : ''}${off(L) ? ' off' : ''}" data-i="${i}" draggable="true">` +
    `<span class="cdlg-grip" title="${t('cmp.ws.grip')}" aria-hidden="true">⠿</span><span class="cdlg-chip" style="--c:${chip(L)}"></span>` +
    `<button type="button" class="cdlg-eye" data-a="eye" title="${t(off(L) ? 'cmp.show' : 'cmp.hide')}" aria-pressed="${!off(L)}">${off(L) ? '○' : '●'}</button>` +
    `<button type="button" class="cdlg-pick" data-a="pick" aria-current="${i === CMP.sel}">${i + 1} · ${esc(cmpName(L))}${L.blend ? ` <i>${t('cmp.b.' + fxc.BLENDS[L.blend])}</i>` : ''}</button>` +
    `<button type="button" class="cdlg-solo" data-a="solo" title="${t('cmp.solo')}" aria-pressed="${CMP.solo === L}">◐</button>` +
    `<button type="button" data-a="dup" title="${t('cmp.dup')}"${n < fxc.MAX ? '' : ' disabled'}>⧉</button>` +
    `<button type="button" data-a="up" title="${t('cmp.up')}"${i ? '' : ' disabled'}>▲</button><button type="button" data-a="down" title="${t('cmp.down')}"${i < n - 1 ? '' : ' disabled'}>▼</button>` +
    `<button type="button" data-a="del" title="${t('cmp.del')}"${n > 1 ? '' : ' disabled'}>✕</button></li>`).join('');
}
// the blocks: one per shape, drawn in the effect's colours. A click adds it over the chosen layer; dragged, it lands
// where it is let go (in the layers, or on the stage: a ring where it fell)
const CMP_DB = 'application/x-haku-block', CMP_DL = 'application/x-haku-layer', cmpBlockLine = i => 's:' + fxc.SHAPES[i] + ' c:p';
function cmpBlocks(pal) {
  const box = $('#cdlg-blocks'), sig = pal.join() + LANG; if (box.dataset.sig === sig) return;
  box.dataset.sig = sig;
  box.innerHTML = fxc.SHAPES.map((s, i) => `<button type="button" draggable="true" data-shape="${i}" title="${esc(t('cmp.ws.block', t('cmp.s.' + s)))}"${CMP.L.length < fxc.MAX ? '' : ' disabled'}><canvas width="32" height="18"></canvas><span>${t('cmp.s.' + s)}</span></button>`).join('');
  box.querySelectorAll('canvas').forEach((c, i) => c.getContext('2d').putImageData(new ImageData(fxc.frame([fxc.parse(cmpBlockLine(i))], pal, 32, 18, 1.5, [], 1.5), 32, 18), 0, 0));
}
function cmpInsert(shape, at, xy) {
  if (CMP.L.length >= fxc.MAX) return;
  const L = fxc.parse(cmpBlockLine(shape));
  if (xy && fxc.SHAPES[shape] === 'ring') { L.p[CMP_LP.x] = Math.round(xy[0]); L.p[CMP_LP.y] = Math.round(xy[1]); }
  CMP.L.splice(at, 0, L); CMP.sel = at; cmpChanged(''); cmpRender();
}
const cmpOver = () => Math.min(CMP.sel + 1, CMP.L.length);   // over the chosen layer: drawn on top of it
const cmpDragIs = (e, ty) => !!e.dataTransfer && [...e.dataTransfer.types].includes(ty);
const cmpDropClear = () => document.querySelectorAll('#cdlg .drop-a, #cdlg .drop-b, #cdlg .lift, #cdlg .drop').forEach(x => x.classList.remove('drop-a', 'drop-b', 'lift', 'drop'));
// where in the list a drop lands: before the row under the pointer or after it (below the last row: at the end)
function cmpDropAt(e) {
  const lis = [...$('#cdlg-list').children], li = e.target.closest('#cdlg-list li') || lis[lis.length - 1]; if (!li) return null;
  const r = li.getBoundingClientRect(), a = e.clientY < r.top + r.height / 2;
  return { li, a, at: +li.dataset.i + (a ? 0 : 1) };
}
// a point on the picture, 0..100 across and down (the shapes' own measure: the ring's x, y)
const cmpAt = e => { const r = $('#cdlg-frame').getBoundingClientRect(), c = v => Math.min(100, Math.max(0, v * 100)); return [c((e.clientX - r.left) / r.width), c((e.clientY - r.top) / r.height)]; };
// the handles on the picture: a ring goes where it is dragged, a gradient, wave or noise turns towards the pointer;
// the wheel sizes it (or counts, for dots and sparks). One drag is one step of undo; nothing is sent
const cmpGrip = L => !L || CMP.ab ? '' : ({ ring: 'xy', grad: 'a', wave: 'a', noise: 'a' })[fxc.SHAPES[L.shape]] || '';
const cmpWheelP = L => !L || CMP.ab ? '' : ['sz', 'n'].find(k => CMP_P[fxc.SHAPES[L.shape]].includes(k)) || '';
function cmpSetP(k, v) {   // a setting changed on the stage, shown on the inspector's slider too
  const L = CMP.L[CMP.sel], d = fxc.LPD[CMP_LP[k]]; v = Math.min(d[3], Math.max(d[2], v)); L.p[CMP_LP[k]] = v;
  const r = $(`#cdlg-edit input[type=range][data-p="${k}"]`); if (r) { r.value = v; fill(r); r.parentElement.querySelector('b').textContent = cmpNum(v); }
}
function cmpGrab(e) {
  const g = cmpGrip(CMP.L[CMP.sel]), [x, y] = cmpAt(e); if (!g) return;
  if (g === 'xy') { cmpSetP('x', Math.round(x)); cmpSetP('y', Math.round(y)); }
  else if (Math.hypot(x - 50, y - 50) > 1) cmpSetP('a', Math.round((Math.atan2(y - 50, x - 50) * 180 / Math.PI + 360) % 360));
  cmpChanged('stage' + CMP.sel); cmpWake();
}
let cmpFr;   // the stage's frame, there once cmpBind() ran
// the handles drawn over the picture (0..100 both ways, as the shapes measure), and what can be done there
function cmpHand() {
  const L = CMP.L[CMP.sel], g = cmpGrip(L), k = cmpWheelP(L), P = n => L.p[CMP_LP[n]], q = 16 / 9;   // q: a dot stays round on 16:9
  const el = (tag, a, c) => `<${tag} ${a} class="sh"/><${tag} ${a}${c ? ` class="${c}"` : ''}/>`;   // c: knob, or reach (how far a ring goes)
  let s = '';
  if (g === 'xy') {
    const x = P('x'), y = P('y'), r = P('sz') / 2;
    s = el('ellipse', `cx="${x}" cy="${y}" rx="${r}" ry="${r}"`, 'reach') + el('line', `x1="${x - 3}" y1="${y}" x2="${x + 3}" y2="${y}"`) +
      el('line', `x1="${x}" y1="${y - 3 * q}" x2="${x}" y2="${y + 3 * q}"`) + el('ellipse', `cx="${x}" cy="${y}" rx="1.2" ry="${1.2 * q}"`, 'knob');
  } else if (g === 'a') {
    const a = P('a') * Math.PI / 180, x = 50 + 35 * Math.cos(a), y = 50 + 35 * Math.sin(a);
    s = el('line', `x1="50" y1="50" x2="${x}" y2="${y}"`) + el('ellipse', `cx="50" cy="50" rx="1" ry="${q}"`, 'knob') + el('ellipse', `cx="${x}" cy="${y}" rx="1.6" ry="${1.6 * q}"`, 'knob');
  }
  $('#cdlg-hand').innerHTML = s;
  cmpFr.classList.toggle('grab', !!g);
  $('#cdlg-stage-hint').textContent = !L || CMP.ab ? '' : t('cmp.ws.do.' + (g || (k ? 'n' : 'none')));
  $('#cdlg-insp-t').textContent = L ? t('cmp.ws.layer', CMP.sel + 1, cmpName(L)) : '';
}
// the panels' widths: a splitter dragged, or moved with the arrows, back with a double-click; kept for the next time.
// CMPW is what was chosen, the window may show less (the stage keeps 300 px)
const CMP_W = { l: [180, 420, 240], r: [240, 520, 320] }, CMPW = { l: 240, r: 320 }, CMPW_NOW = {};
function cmpW(side, v, save) {
  const [lo, hi] = CMP_W[side], ws = $('#cdlg-ws'), o = side === 'l' ? 'r' : 'l';
  const room = ws.clientWidth ? ws.clientWidth - 16 - (CMPW_NOW[o] || CMPW[o]) - 300 : hi;
  v = Math.round(Math.max(lo, Math.min(hi, room, v)));
  CMPW_NOW[side] = v; ws.style.setProperty(side === 'l' ? '--cl' : '--cr', v + 'px');
  const sp = $(`.cdlg-split[data-side="${side}"]`); sp.setAttribute('aria-valuenow', v); sp.setAttribute('aria-valuemin', lo); sp.setAttribute('aria-valuemax', hi);
  if (save) { CMPW[side] = v; try { localStorage.setItem('cmpW', JSON.stringify(CMPW)); } catch (e) { } }
  cmpStripFit();
}
const cmpWFit = () => { cmpW('l', CMPW.l); cmpW('r', CMPW.r); };
// the strip's pixels follow its width on the screen (a panel moved, the window resized, the picture enlarged)
function cmpStripFit() {
  const s = $('#cdlg-strip'), w = Math.round(s.clientWidth * devicePixelRatio), h = Math.round(s.clientHeight * devicePixelRatio);
  if (w && (s.width !== w || s.height !== h)) { s.width = w; s.height = h; cmpWake(); }
}
// the chosen layer: its shape, colour, blending and settings, then what moves it (time, sound)
function cmpEdit() {
  const L = CMP.L[CMP.sel], box = $('#cdlg-edit'); if (!L) { box.innerHTML = ''; return; }
  const sel = (f, opts, v, lbl) => `<select class="select" data-f="${f}" aria-label="${esc(lbl)}">${opts.map(([x, s]) => `<option value="${x}"${x === v ? ' selected' : ''}>${esc(s)}</option>`).join('')}</select>`;
  const field = (lbl, ctl) => `<div class="field"><div class="lbl"><span>${lbl}</span></div>${ctl}</div>`;
  const rng = k => {
    const d = fxc.LPD[CMP_LP[k]], v = L.p[CMP_LP[k]], step = ['dur', 'per', 'life', 'at'].includes(k) ? 0.1 : 1;
    return `<div class="field"><div class="lbl"><span>${t('cmp.p.' + k)}</span><b>${cmpNum(v)}</b></div><input type="range" class="range" data-p="${k}" min="${d[2]}" max="${d[3]}" step="${step}" value="${v}" aria-label="${t('cmp.p.' + k)}"></div>`;
  };
  const chk = k => `<div class="set-row"><b>${t('cmp.p.' + k)}</b><label class="switch"><input type="checkbox" data-p="${k}"${L.p[CMP_LP[k]] >= 0.5 ? ' checked' : ''}><span></span></label></div>`;
  const cols = [[-1, t('cmp.c.grad')]].concat(Array.from({ length: 8 }, (_, i) => [i, t('cmp.c.pal', i + 1)]), [[-2, t('cmp.c.own')]]);
  // what time or sound can move: the settings this shape reads, and the one chosen before a shape change (marked)
  const uses = cmpUses(L), dead = i => i >= 0 && !uses.includes(fxc.LPD[i][0]);
  const mods = cur => [[-1, t('cmp.none')]].concat(fxc.LPD.slice(0, fxc.MOD).map((d, i) => [i, dead(i) ? t('cmp.dead', t('cmp.p.' + d[0])) : t('cmp.p.' + d[0])]).filter(([i]) => !dead(i) || i === cur));
  const deadNote = i => dead(i) ? `<p class="cdlg-dead">${t('cmp.dead', t('cmp.p.' + fxc.LPD[i][0]))}. ${t('cmp.dead.note')}</p>` : '';
  const shape = fxc.SHAPES[L.shape], open = (d, on) => on || CMP.open[d] ? ' open' : '';
  box.innerHTML = field(t('cmp.name'), `<input type="text" data-f="name" maxlength="24" spellcheck="false" value="${esc(L.name)}" placeholder="${esc(t('cmp.s.' + shape))}" aria-label="${t('cmp.name')}">`) +
    field(t('cmp.shape'), sel('shape', fxc.SHAPES.map((s, i) => [i, t('cmp.s.' + s)]), L.shape, t('cmp.shape'))) +
    field(t('cmp.colour'), `<div class="cdlg-col">${sel('col', cols, L.col, t('cmp.colour'))}${L.col === -2 ? `<button type="button" class="sw" id="cdlg-sw" style="--c:${cmpHex(L)}" title="${cmpHex(L)}" aria-label="${t('cmp.c.own')}"></button>` : ''}</div>`) +
    field(t('cmp.blend'), sel('blend', fxc.BLENDS.map((s, i) => [i, t('cmp.b.' + s)]), L.blend, t('cmp.blend'))) +
    (L.blend === 4 ? `<p class="note">${t('cmp.mask.note')}</p><button type="button" class="btn small ghost" data-a="maskview" aria-pressed="${CMP.solo === L}">${t('cmp.mask.view')}</button>` + chk('inv') : '') +
    rng('o') + CMP_P[shape].map(rng).join('') + (shape === 'ring' ? chk('fade') : '') +
    `<details class="fx-adv" data-d="anim"${open('anim', L.ap >= 0)}><summary>${t('cmp.anim')}</summary>${field(t('cmp.anim.what'), sel('ap', mods(L.ap), L.ap, t('cmp.anim.what')))}${deadNote(L.ap)}${L.ap >= 0 ? rng('aa') + rng('at') : ''}</details>` +
    `<details class="fx-adv" data-d="snd"${open('snd', L.mp >= 0)}><summary>${t('cmp.snd')}</summary>${field(t('cmp.snd.what'), sel('mp', mods(L.mp), L.mp, t('cmp.snd.what')))}${deadNote(L.mp)}` +
    (L.mp >= 0 ? field(t('cmp.ms'), sel('ms', [[0, t('cmp.ms.level')], [1, t('cmp.ms.bass')], [2, t('cmp.ms.beat')]], L.ms, t('cmp.ms'))) + rng('ma') : '') + `<p class="note">${t('cmp.snd.note')}</p></details>` +
    cmpKeysHtml(L, mods, open);
  box.querySelectorAll('input[type=range]').forEach(fill);
  box.querySelectorAll('details').forEach(d => d.addEventListener('toggle', () => { CMP.open[d.dataset.d] = d.open; }));
  const mv = box.querySelector('[data-a="maskview"]');
  if (mv) mv.addEventListener('click', () => { CMP.solo = CMP.solo === L ? null : L; cmpRender(); });   // the preview only
  const sw = box.querySelector('#cdlg-sw');
  if (sw) sw.addEventListener('click', () => openPicker(sw, cmpHex(L), hex => { L.rgb = hex2rgb(hex); sw.style.setProperty('--c', hex); sw.title = hex; cmpChanged('rgb' + CMP.sel, true); }));
}
// the chosen layer's keyframe tracks: made and changed with Pro; without it they play and can be removed
function cmpKeysHtml(L, mods, open) {
  const lock = proLocked(), dis = lock ? ' disabled' : '', mine = CMP.T.map((T, i) => [T, i]).filter(([T]) => T.L === L);
  const at = j => j == null ? '' : ` data-j="${j}"`;
  const num = (tk, v, lbl, min, max, j) => `<input type="number" class="cdlg-num" data-tk="${tk}"${at(j)} value="${cmpNum(v)}" min="${min}" max="${max}" step="any" aria-label="${esc(lbl)}" title="${esc(lbl)}"${dis}>`;
  const sel = (tk, opts, v, lbl, j) => `<select class="select" data-tk="${tk}"${at(j)} aria-label="${esc(lbl)}"${dis}>${opts.map(([x, s]) => `<option value="${x}"${x === v ? ' selected' : ''}>${esc(s)}</option>`).join('')}</select>`;
  const eases = ['l', 'h', 's'].map(e => [e, t('cmp.key.e.' + e)]);
  const rows = mine.map(([T, i]) => {
    const d = fxc.LPD[T.p], n = T.keys.length;
    return `<div class="cdlg-track" data-k="${i}"><div class="cdlg-track-head">${sel('p', mods(T.p).slice(1), T.p, t('cmp.key.what'))}` +
      num('dur', T.dur, t('cmp.key.dur'), 0.1, 600) +
      sel('rep', [['loop', t('cmp.key.loop')], ['bounce', t('cmp.key.bounce')], ['n', t('cmp.key.times')]], T.rep < 0 ? 'bounce' : T.rep ? 'n' : 'loop', t('cmp.key.rep')) +
      (T.rep > 0 ? num('n', T.rep, t('cmp.key.times'), 1, 99) : '') +
      `<button type="button" class="btn small ghost" data-ta="tdel" title="${t('cmp.key.tdel')}" aria-label="${t('cmp.key.tdel')}">✕</button></div>` +
      T.keys.map(([kt, kv, ke], j) => `<div class="cdlg-key"><span>${j + 1}</span>` + num('kt', kt, t('cmp.key.t'), 0, T.dur, j) + num('kv', kv, t('cmp.key.v'), d[2], d[3], j) + sel('ke', eases, ke, t('cmp.key.e'), j) +
        `<button type="button" class="btn small ghost" data-ta="kdel" data-j="${j}" title="${t('cmp.key.kdel')}" aria-label="${t('cmp.key.kdel')}"${lock || n < 2 ? ' disabled' : ''}>✕</button></div>`).join('') +
      `<button type="button" class="btn small ghost" data-ta="kadd"${lock || n >= fxc.CK_MAX ? ' disabled' : ''}>${t('cmp.key.kadd')}</button></div>`;
  }).join('');
  return `<details class="fx-adv" data-d="keys"${open('keys', mine.length)}><summary>${t('cmp.keys')}${mine.length ? ` (${mine.length})` : ''}</summary>` +
    (lock ? `<div class="rules-lock"><div><b>${t('cmp.keys.lock')}</b><p class="muted">${t('cmp.keys.lock.text')}</p></div><div class="btn-row"><button class="btn small primary" type="button" data-ta="buy">${t('pro.buy')}</button><button class="btn small ghost" type="button" data-ta="key">${t('pro.lock.key')}</button></div></div>` : '') +
    rows + `<button type="button" class="btn small ghost" data-ta="tadd"${lock || CMP.T.length >= fxc.MAX ? ' disabled' : ''}>${t('cmp.key.tadd')}</button><p class="note">${t('cmp.keys.note')}</p></details>`;
}
// the tracks drawn again after a change; the focus back on the same control (q: its selector within the track)
function cmpKeysAgain(k, q) {
  cmpEdit();
  const box = $('#cdlg-edit'), tr = box.querySelector(`.cdlg-track[data-k="${k}"]`);
  const f = (tr && q && tr.querySelector(q + ':not(:disabled)')) || box.querySelector('[data-ta="tadd"]:not(:disabled)') || box.querySelector('[data-d="keys"] summary');
  if (f) f.focus();
}
// the knobs: which layer and setting, the range the panel's slider runs over, a name
function cmpKnobs() {
  const ps = K => { const u = cmpUses(K.L), dead = k => k !== 'c' && !u.includes(k);
    return [['c', t('cmp.colour')]].concat(fxc.LPD.filter(d => !['fade', 'inv', 'hide'].includes(d[0]) && (!dead(d[0]) || d[0] === K.p))
      .map(d => [d[0], dead(d[0]) ? t('cmp.dead', t('cmp.p.' + d[0])) : t('cmp.p.' + d[0])])); };
  const dead = K => K.p !== 'c' && !cmpUses(K.L).includes(K.p);
  $('#cdlg-knobs').innerHTML = CMP.K.map((K, i) => `<div class="cdlg-knob" data-i="${i}">` +
    `<input type="text" data-f="label" maxlength="40" spellcheck="false" value="${esc(K.label)}" placeholder="${t('cmp.knob.name')}" aria-label="${t('cmp.knob.name')}">` +
    `<select class="select" data-f="L" aria-label="${t('cmp.knob.layer')}">${CMP.L.map((L, j) => `<option value="${j}"${L === K.L ? ' selected' : ''}>${j + 1} · ${esc(cmpName(L))}</option>`).join('')}</select>` +
    `<select class="select" data-f="p" aria-label="${t('cmp.knob.what')}">${ps(K).map(([v, s]) => `<option value="${v}"${v === K.p ? ' selected' : ''}>${esc(s)}</option>`).join('')}</select>` +
    (K.p === 'c' ? '<span></span><span></span>' : `<input type="number" data-f="lo" value="${cmpNum(K.lo)}" step="any" title="${t('cmp.knob.from')}" aria-label="${t('cmp.knob.from')}"><input type="number" data-f="hi" value="${cmpNum(K.hi)}" step="any" title="${t('cmp.knob.to')}" aria-label="${t('cmp.knob.to')}">`) +
    `<button type="button" class="btn small ghost" data-a="del" title="${t('cmp.del')}">✕</button></div>` +
    (dead(K) ? `<p class="cdlg-dead">${t('cmp.dead', t('cmp.p.' + K.p))}. ${t('cmp.dead.note')}</p>` : '')).join('') +
    (CMP.K.length < 3 ? `<button type="button" class="btn small ghost" data-a="add">${t('cmp.knob.add')}</button>` : '') + `<p class="note">${t('cmp.knob.note')}</p>`;
}

// ---- scenes ([cscene.1..8]: dur, fade, nm, l1..l8, t1..t8; played in turn while [custom] sc=1) and layer groups
// ([cgroup.1..16]: nm, l1..l8, t1..t8). Saving and moving them take Pro; loading, inserting, playing and deleting
// are free. The core writes each one whole and answers scene_done / group_done {req, err, n}
const SC_KEYS = ['dur', 'fade', 'nm'].concat(Array.from({ length: 8 }, (_, i) => 'l' + (i + 1)), Array.from({ length: 8 }, (_, i) => 't' + (i + 1)));
const SC_W = {};
// the stored ones, as the core counts them (up to the first gap)
function cmpStore(pre) {
  const out = [];
  for (let n = 1; n <= (pre === 'cscene.' ? fxc.SCENE_MAX : 16); n++) {
    const x = S.cfg[pre + n]; if (!x || !Object.keys(x).some(k => x[k] !== '' && x[k] != null)) break;
    const g = k => cv(pre + n, k, ''), L = [], T = [];
    for (let i = 1; i <= fxc.MAX; i++) L.push(g('l' + i) ? fxc.parse(g('l' + i)) : null);
    for (let i = 1; i <= fxc.MAX; i++) { const tr = g('t' + i) && trackParse(g('t' + i), L); if (tr) T.push(tr); }
    out.push({ n, nm: g('nm'), dur: +g('dur') || 10, fade: g('fade') === '' ? 1 : +g('fade'), L: L.filter(Boolean), T, get: g });
  }
  return out;
}
// the draft's layers and tracks as a scene's or group's lines (with dur, fade, nm)
const cmpScKv = (o, L = CMP.L, T = CMP.T) => cmpKv([L.map(fxc.line), [], T.map(x => trackStr(x, L))]).split('\n').filter(s => s[0] !== 'k')
  .concat(['nm=' + (o.nm || '')], o.dur == null ? [] : ['dur=' + cmpNum(o.dur), 'fade=' + cmpNum(o.fade)]).join('\n');
// back: the control the focus returns to once answered ([attr, n]; n becomes the one answered, as after a move)
function scSend(cmd, o, back) {
  const req = String(++cmpReq);
  SC_W[req] = setTimeout(() => scDone({ req, err: 'noreply' }), 4000);
  CMP.scBack = back; send(Object.assign({ cmd, req }, o)); CMP.scNote = ''; cmpScenes();
}
function scDone(m) {
  if (!(m.req in SC_W)) return;
  clearTimeout(SC_W[m.req]); delete SC_W[m.req];
  CMP.scNote = m.err ? t('cmp.sc.err.' + m.err) : '';
  if (!$('#cdlg').classList.contains('hidden')) {
    const box = $('#cdlg-scenes-box'), a = document.activeElement, mine = a === document.body || box.contains(a);
    cmpScenes();
    const [q, n0, fb = 'data-sa="sload"'] = CMP.scBack || [], n = +m.n || n0, at = s => s && box.querySelector(s + ':not(:disabled)');
    const f = mine && (at(q && `[${q}][data-n="${n}"]`) || at(`[${fb}][data-n="${n}"]`) || box.querySelector('summary'));
    if (f) f.focus();
  }
  renderEffectSide();
}
function cmpScenes() {
  const lock = proLocked(), busy = Object.keys(SC_W).length > 0, sc = cmpStore('cscene.'), gr = cmpStore('cgroup.');
  const dis = c => c || busy ? ' disabled' : '', pro = c => dis(lock || c);
  const btn = (a, n, txt, off, title) => `<button type="button" class="btn small ghost" data-sa="${a}" data-n="${n}"${title ? ` title="${esc(title)}" aria-label="${esc(title)}"` : ''}${off}>${txt}</button>`;
  const num = (f, n, v, lbl, min, max) => `<input type="number" class="cdlg-num" data-sf="${f}" data-n="${n}" value="${cmpNum(v)}" min="${min}" max="${max}" step="any" title="${esc(lbl)}" aria-label="${esc(lbl)}"${pro(false)}>`;
  const name = s => s.nm || t('cmp.sc.n', s.n), gname = g => g.nm || t('cmp.gr.n', g.n);
  const fits = g => CMP.L.length + g.L.length <= fxc.MAX && CMP.T.length + g.T.length <= fxc.MAX;
  // any rebuild (a state, a status, an answer) keeps the focused control, found again by its id or its data-sa/data-sf and n
  const host = $('#cdlg-scenes'), a = document.activeElement, ds = host.contains(a) ? a.dataset : {};
  const keep = !host.contains(a) ? '' : a.id ? '#' + a.id : ds.sa ? `[data-sa="${ds.sa}"][data-n="${ds.n}"]` : ds.sf ? `[data-sf="${ds.sf}"][data-n="${ds.n}"]` : '';
  host.innerHTML =
    (lock ? `<div class="rules-lock"><div><b>${t('cmp.sc.lock')}</b><p class="muted">${t('cmp.sc.lock.text')}</p></div><div class="btn-row"><button class="btn small primary" type="button" data-sa="buy">${t('pro.buy')}</button><button class="btn small ghost" type="button" data-sa="key">${t('pro.lock.key')}</button></div></div>` : '') +
    `<div class="set-row"><b>${t('cmp.sc.on')}</b><label class="switch"><input type="checkbox" data-sa="on" aria-label="${t('cmp.sc.on')}"${cv('custom', 'sc', '') === '1' ? ' checked' : ''}${dis(false)}><span></span></label></div>` +
    `<ol class="cdlg-store">${sc.map((s, i) => `<li><span class="grow">${esc(name(s))} <small class="muted">${t('cmp.sc.layers', s.L.length)}</small></span>` +
      num('dur', s.n, s.dur, t('cmp.sc.dur'), 1, 600) + num('fade', s.n, s.fade, t('cmp.sc.fade'), 0, 30) +
      btn('sload', s.n, t('cmp.sc.load'), dis(false)) + btn('sput', s.n, t('cmp.sc.put'), pro(!CMP.L.length), t('cmp.sc.put.t')) +
      btn('sup', s.n, '▲', pro(!i), t('cmp.up')) + btn('sdown', s.n, '▼', pro(i === sc.length - 1), t('cmp.down')) + btn('sdel', s.n, '✕', dis(false), t('cmp.sc.del')) + '</li>').join('')}</ol>` +
    (sc.length ? '' : `<p class="note">${t('cmp.sc.none')}</p>`) +
    `<div class="btn-row"><input type="text" id="cdlg-sc-name" maxlength="24" spellcheck="false" placeholder="${esc(t('cmp.sc.name'))}" aria-label="${esc(t('cmp.sc.name'))}"${pro(false)}>` +
    btn('sadd', 0, t('cmp.sc.add'), pro(sc.length >= fxc.SCENE_MAX || !CMP.L.length)) + btn('gadd', 0, t('cmp.gr.add'), pro(gr.length >= 16 || !CMP.L.length)) + '</div>' +
    `<b class="cdlg-sub">${t('cmp.gr')}</b><ol class="cdlg-store">${gr.map(g => `<li><span class="grow">${esc(gname(g))} <small class="muted">${t('cmp.sc.layers', g.L.length)}</small></span>` +
      btn('gins', g.n, t('cmp.gr.ins'), dis(!fits(g)), fits(g) ? '' : t('cmp.gr.nofit')) + btn('gdel', g.n, '✕', dis(false), t('cmp.gr.del')) + '</li>').join('')}</ol>` +
    (gr.length ? '' : `<p class="note">${t('cmp.gr.none')}</p>`) +
    `<p class="note">${t('cmp.sc.note')}</p><p class="cdlg-st bad" role="status" aria-live="polite">${esc(CMP.scNote || '')}</p>`;
  const f = keep && host.querySelector(keep);
  if (f && !f.disabled) f.focus();
}
// the layer shown alone, if it is still in the list
const cmpSolo = () => CMP.solo && CMP.L.includes(CMP.solo) ? CMP.solo : null;
// what the preview draws: all layers, or the solo one with the others hidden (a mask: as black and white, over white)
// shortcut: a soloed mask moves one place down, so a noise or spark mask gets another seed than in the composition
// Before (CMP.ab): the applied composition, whole, in the same picture, time and colours; only drawn, nothing sent
// Returns [layers, their tracks' words] (the tracks numbered by the layers shown)
function cmpShow() {
  if (CMP.ab) { const [l, , tr = []] = JSON.parse(CMP.base); return [l.map(fxc.parse), tr]; }
  const so = cmpSolo(), m = so && so.blend === 4 ? 1 : 0, tr = CMP.T.map(T => trackStr(T, CMP.L, m)); if (!so) return [CMP.L, tr];
  const L = CMP.L.map(x => { const c = fxc.parse(fxc.line(x)); c.p[CMP_LP.hide] = x === so ? 0 : 1; return c; });
  return [m ? [fxc.parse('s:fill c:#ffffff')].concat(L) : L, tr];
}
// the picture (2D, as on a fan or a panel) and the strip (as on a line of LEDs): one clock for both, at the effect's
// speed and colours; it runs only while the window shows (hidden or behind other windows: no frames). The clock runs
// on as the engine's does (no jump back to 0 the effect would not make); the slider shows the minute it is in
// Paused, the loop stops after one look (cmpDraw draws only if the picture changed); cmpWake starts it again
function cmpPreview(now) {
  CMP.raf = 0;
  if ($('#cdlg').classList.contains('hidden') || document.body.classList.contains('idle')) return;
  if (CMP.play && now - CMP.last < 33) { CMP.raf = requestAnimationFrame(cmpPreview); return; }
  CMP.last = now; CMP.ticks = (CMP.ticks || 0) + 1;
  const dt = CMP.pt ? Math.min(0.25, (now - CMP.pt) / 1000) : 0; CMP.pt = CMP.play ? now : 0;   // back from a pause of the loop: no jump
  if (CMP.play) CMP.t = (CMP.t + dt * CMP.rate * fxClockSpeed('custom', +cv('custom', 'speed', cv('general', 'speed', 5)), () => ''));
  cmpDraw(1);
  if (CMP.play) CMP.raf = requestAnimationFrame(cmpPreview);
}
// one look at the next frame: after anything done in the window (or a state that may bring other colours)
function cmpWake() { if (!CMP.raf && !$('#cdlg').classList.contains('hidden')) CMP.raf = requestAnimationFrame(cmpPreview); }
// still: on a pause the picture is drawn again only when what it shows changed (the frame is a function of these)
function cmpDraw(still) {
  const pal = effPal('custom').map(hex2rgb), [show, tw] = cmpShow(), lines = show.map(fxc.line), tt = CMP.t;
  cmpBlocks(pal);
  const v = $('#cdlg-view'), s = $('#cdlg-strip'), sig = [lines.join('|'), tw.join('|'), pal.join(), tt, v.width, v.height, s.width, s.height].join(';');
  if (still && !CMP.play && CMP.sig === sig) return;
  CMP.sig = sig; CMP.draws = (CMP.draws || 0) + 1;
  const pos = show.map((_, i) => i), tr = tw.map(x => fxc.track(x, pos)).filter(Boolean);
  v.getContext('2d').putImageData(new ImageData(fxc.frame(show, pal, v.width, v.height, tt, tr, tt), v.width, v.height), 0, 0);
  if (s.width) drawStrip(s, fxPreview('custom', pal, tt, 40, k => ((k[0] === 'l' ? lines : k[0] === 't' ? tw : [])[+k.slice(1) - 1] || '')));
  const r = $('#cdlg-t'), w = Math.floor(tt / 60) * 60;
  if (+r.min !== w) { r.min = w; r.max = w + 60; }
  if (+r.value !== +tt.toFixed(1)) { r.value = tt.toFixed(1); fill(r); }
  $('#cdlg-tv').textContent = tt.toFixed(1);
}
function cmpPlayUi() {
  const b = $('#cdlg-pp'); b.textContent = CMP.play ? '❚❚' : '▶'; b.title = t(CMP.play ? 'cmp.pause' : 'cmp.play'); b.setAttribute('aria-pressed', String(!!CMP.play));
  $('#cdlg-rate').value = String(CMP.rate);
}
// the picture enlarged (a wider window): its pixels grow, its computation only to 96 x 54, never to the window's size
const cmpIsBig = () => $('#cdlg .cdlg').classList.contains('big');
function cmpBig(on) {
  if (!!on === cmpIsBig()) return;
  const v = $('#cdlg-view'); $('#cdlg .cdlg').classList.toggle('big', !!on); v.width = on ? 96 : 64; v.height = on ? 54 : 36;
  cmpFr.style.setProperty('--gx', v.width); cmpFr.style.setProperty('--gy', v.height);   // the LED grid over it
  $('#cdlg-big').setAttribute('aria-pressed', String(!!on)); cmpStripFit();
  if (!$('#cdlg').classList.contains('hidden')) cmpDraw();
}

// their handlers: app.js calls this where this part of it once was, once its helpers are there
function cmpBind() {
  $('#ddlg-form').addEventListener('submit', e => {   // the name only
    e.preventDefault();
    const v = cmpLabel($('#ddlg-name').value); if (DDLG && v) draftPut(DDLG, 'name', v);
    draftClose();
  });
  $('#ddlg-open').addEventListener('click', () => { const n = DDLG; draftClose(); if (n) cmpOpen(cmpDraft(n)); });
  $('#ddlg-preset').addEventListener('click', () => {   // into My effects, not applied; the draft stays
    const n = DDLG, name = cmpLabel($('#ddlg-name').value) || t('fx.custom'); draftClose(); if (n) presetDialog(0, name, draftComp(n));
  });
  $('#ddlg-share').addEventListener('click', () => {
    const n = DDLG, name = cmpLabel($('#ddlg-name').value) || t('fx.custom'); if (!n) return; const [l, k] = draftComp(n);
    draftClose(); shareDialog({ name, effect: 'custom', palette: palStr(effPal('custom')), speed: cv('custom', 'speed', ''), bri: '', c: { l, k } });
  });
  $('#ddlg-del').addEventListener('click', () => {   // asked twice; nothing else is touched
    const b = $('#ddlg-del');
    if (!b.classList.contains('confirm')) { b.classList.add('confirm'); b.querySelector('span').textContent = t('preset.delete.sure'); return; }
    const n = DDLG; if (n) draftKeys().forEach(k => draftPut(n, k, ''));
    draftClose();
  });
  $('#ddlg-cancel').addEventListener('click', draftClose);
  $('#ddlg').addEventListener('pointerdown', e => { if (e.target.id === 'ddlg') draftClose(); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && !$('#ddlg').classList.contains('hidden')) draftClose(); });
  $('#cdlg-list').addEventListener('click', e => {
    const b = e.target.closest('button[data-a]'); if (!b) return;
    const i = +b.closest('li').dataset.i, L = CMP.L, a = b.dataset.a;
    if (a === 'pick') { CMP.sel = i; cmpRender(); return; }
    if (a === 'solo') { CMP.solo = CMP.solo === L[i] ? null : L[i]; cmpRender(); return; }   // the preview only: no undo step, never saved
    if (a === 'dup') { if (L.length >= fxc.MAX) return; L.splice(i + 1, 0, fxc.parse(fxc.line(L[i]))); CMP.sel = i + 1; }
    else if (a === 'eye') L[i].p[CMP_LP.hide] = L[i].p[CMP_LP.hide] >= 0.5 ? 0 : 1;
    else if (a === 'del') { if (L.length < 2) return; const [x] = L.splice(i, 1); CMP.K = CMP.K.filter(K => K.L !== x); CMP.T = CMP.T.filter(T => T.L !== x); if (CMP.solo === x) CMP.solo = null; if (CMP.sel > i) CMP.sel--; CMP.sel = Math.min(CMP.sel, L.length - 1); }
    else {
      const j = a === 'up' ? i - 1 : i + 1; if (j < 0 || j >= L.length) return;
      [L[i], L[j]] = [L[j], L[i]]; CMP.sel = CMP.sel === i ? j : CMP.sel === j ? i : CMP.sel;
    }
    cmpChanged(''); cmpRender();
  });
  $('#cdlg-blocks').addEventListener('click', e => { const b = e.target.closest('button[data-shape]'); if (b && !b.disabled) cmpInsert(+b.dataset.shape, cmpOver()); });
  $('#cdlg-blocks').addEventListener('dragstart', e => {
    const b = e.target.closest('button[data-shape]'); if (!b || b.disabled) { e.preventDefault(); return; }
    e.dataTransfer.setData(CMP_DB, b.dataset.shape); e.dataTransfer.effectAllowed = 'copy';
  });
  $('#cdlg-list').addEventListener('dragstart', e => {
    const li = e.target.closest('li'); if (!li) return;
    e.dataTransfer.setData(CMP_DL, li.dataset.i); e.dataTransfer.effectAllowed = 'move'; li.classList.add('lift');
  });
  $('#cdlg-list').addEventListener('dragover', e => {
    if (!cmpDragIs(e, CMP_DB) && !cmpDragIs(e, CMP_DL)) return;
    const d = cmpDropAt(e); if (!d) return; e.preventDefault();
    $('#cdlg-list').querySelectorAll('.drop-a, .drop-b').forEach(x => { if (x !== d.li) x.classList.remove('drop-a', 'drop-b'); });
    d.li.classList.toggle('drop-a', d.a); d.li.classList.toggle('drop-b', !d.a);
  });
  $('#cdlg-list').addEventListener('dragleave', e => { if (!$('#cdlg-list').contains(e.relatedTarget)) $('#cdlg-list').querySelectorAll('.drop-a, .drop-b').forEach(x => x.classList.remove('drop-a', 'drop-b')); });
  $('#cdlg-list').addEventListener('drop', e => {
    const d = cmpDropAt(e), b = e.dataTransfer.getData(CMP_DB), l = e.dataTransfer.getData(CMP_DL); cmpDropClear();
    if (!d || !/^\d$/.test(b || l)) return; e.preventDefault();
    if (b) { cmpInsert(+b, d.at); return; }
    const L = CMP.L, j = +l, to = d.at > j ? d.at - 1 : d.at; if (!L[j] || to === j) return;
    const [x] = L.splice(j, 1); L.splice(to, 0, x); CMP.sel = to;   // the knobs and tracks hold the layer itself: they go with it
    cmpChanged(''); cmpRender();
  });
  $('#cdlg').addEventListener('dragend', cmpDropClear);
  $('#cdlg-stage').addEventListener('dragover', e => { if (!cmpDragIs(e, CMP_DB)) return; e.preventDefault(); $('#cdlg-stage').classList.add('drop'); });
  $('#cdlg-stage').addEventListener('dragleave', e => { if (!$('#cdlg-stage').contains(e.relatedTarget)) $('#cdlg-stage').classList.remove('drop'); });
  $('#cdlg-stage').addEventListener('drop', e => {
    const b = e.dataTransfer.getData(CMP_DB); cmpDropClear(); if (!/^\d$/.test(b)) return;
    e.preventDefault(); cmpInsert(+b, cmpOver(), cmpAt(e));
  });
  cmpFr = $('#cdlg-frame');
  cmpFr.addEventListener('pointerdown', e => {
    if (e.button || !cmpGrip(CMP.L[CMP.sel])) return;
    try { cmpFr.setPointerCapture(e.pointerId); } catch (_) { }
    cmpFr.classList.add('drag'); e.preventDefault(); cmpGrab(e);
  });
  cmpFr.addEventListener('pointermove', e => { if (cmpFr.classList.contains('drag')) cmpGrab(e); });
  ['pointerup', 'pointercancel', 'lostpointercapture'].forEach(ev => cmpFr.addEventListener(ev, () => cmpFr.classList.remove('drag')));
  cmpFr.addEventListener('wheel', e => {
    const L = CMP.L[CMP.sel], k = cmpWheelP(L); if (!k || !e.deltaY) return;
    e.preventDefault(); cmpSetP(k, L.p[CMP_LP[k]] - Math.sign(e.deltaY) * (k === 'n' ? 1 : 5)); cmpChanged('wheel' + CMP.sel); cmpWake();
  }, { passive: false });
  try { const w = JSON.parse(localStorage.getItem('cmpW') || '{}'); ['l', 'r'].forEach(k => { if (isFinite(w[k])) CMPW[k] = +w[k]; }); } catch (e) { }
  document.querySelectorAll('.cdlg-split').forEach(sp => {
    const side = sp.dataset.side, dir = side === 'l' ? 1 : -1; let x0 = 0, w0 = 0;
    sp.addEventListener('pointerdown', e => {
      if (e.button) return; try { sp.setPointerCapture(e.pointerId); } catch (_) { }
      x0 = e.clientX; w0 = CMPW_NOW[side] || CMPW[side]; sp.classList.add('drag'); e.preventDefault();
    });
    sp.addEventListener('pointermove', e => { if (sp.classList.contains('drag')) cmpW(side, w0 + dir * (e.clientX - x0)); });
    ['pointerup', 'pointercancel'].forEach(ev => sp.addEventListener(ev, () => { if (!sp.classList.contains('drag')) return; sp.classList.remove('drag'); cmpW(side, CMPW_NOW[side], 1); }));
    sp.addEventListener('keydown', e => { const d = { ArrowLeft: -16, ArrowRight: 16 }[e.key]; if (!d) return; e.preventDefault(); cmpW(side, (CMPW_NOW[side] || CMPW[side]) + dir * d, 1); });
    sp.addEventListener('dblclick', () => cmpW(side, CMP_W[side][2], 1));
  });
  addEventListener('resize', () => { if (!$('#cdlg').classList.contains('hidden')) cmpWFit(); });
  $('#cdlg-edit').addEventListener('change', e => {
    const x = e.target, k = x.closest('.cdlg-track'), f = x.dataset.tk; if (!f || !k) return;
    const T = CMP.T[+k.dataset.k], j = +x.dataset.j, v = +x.value, q = `[data-tk="${f}"]` + (x.dataset.j ? `[data-j="${j}"]` : '');
    if (!T || proLocked()) return;
    const clamp = (p, y) => { const r = fxc.LPD[p]; return Math.min(r[3], Math.max(r[2], +y.toFixed(2))); };
    if (['dur', 'n', 'kt', 'kv'].includes(f) && !(x.value !== '' && isFinite(v))) { cmpKeysAgain(k.dataset.k, q); return; }   // not a number: back as it was
    if (f === 'p') { T.p = v; T.keys.forEach(K => { K[1] = clamp(v, K[1]); }); }
    else if (f === 'dur') { T.dur = Math.min(600, Math.max(0.1, +v.toFixed(2))); T.keys.forEach(K => { K[0] = Math.min(K[0], T.dur); }); }
    else if (f === 'rep') T.rep = x.value === 'bounce' ? -1 : x.value === 'n' ? 1 : 0;
    else if (f === 'n') T.rep = Math.min(99, Math.max(1, Math.round(v)));
    else if (f === 'kt') { T.keys[j][0] = Math.min(T.dur, Math.max(0, +v.toFixed(2))); T.keys.sort((a, b) => a[0] - b[0]); }   // keys in time order, as the core reads them
    else if (f === 'kv') T.keys[j][1] = clamp(T.p, v);
    else if (f === 'ke') T.keys[j][2] = x.value;
    T.src = ''; cmpChanged(''); cmpKeysAgain(k.dataset.k, q);
  });
  $('#cdlg-edit').addEventListener('click', e => {
    const b = e.target.closest('button[data-ta]'); if (!b || b.disabled) return;
    const a = b.dataset.ta, L = CMP.L[CMP.sel], k = b.closest('.cdlg-track'), T = k ? CMP.T[+k.dataset.k] : null;
    if (a === 'buy') { send({ cmd: 'open', what: 'pro' }); return; }
    if (a === 'key') { cmpTryClose(); if ($('#cdlg').classList.contains('hidden')) proGoKey(); return; }   // unapplied work: asked first
    let q = '';
    if (a === 'tdel') { if (!T) return; CMP.T.splice(CMP.T.indexOf(T), 1); }   // free: a track gone is no new keyframe
    else if (proLocked() || !L) return;
    else if (a === 'tadd') {
      if (CMP.T.length >= fxc.MAX) return;
      const u = cmpUses(L), i = fxc.LPD.findIndex((d, x) => x < fxc.MOD && u.includes(d[0]) && !CMP.T.some(y => y.L === L && y.p === x)), p = i < 0 ? CMP_LP.o : i;
      const r = fxc.LPD[p], v = L.p[p];   // from the value now to the far end of its range and back, so it shows at once
      CMP.T.push({ L, p, dur: 4, rep: -1, keys: [[0, v, 'l'], [4, v - r[2] > r[3] - v ? r[2] : r[3], 'l']], src: '' });
      CMP.open.keys = true; cmpChanged(''); cmpKeysAgain(CMP.T.length - 1, '[data-tk="p"]'); return;
    } else if (!T) return;
    else if (a === 'kadd') {
      const n = T.keys.length, z = T.keys[n - 1]; if (n >= fxc.CK_MAX) return;
      if (z[0] < T.dur) T.keys.push([T.dur, z[1], 'l']);   // at the end; the end taken: half way to the key before
      else { const y = T.keys[n - 2] || [0, z[1]]; T.keys.splice(n - 1, 0, [+((y[0] + z[0]) / 2).toFixed(2), +((y[1] + z[1]) / 2).toFixed(2), 'l']); }
      q = '[data-ta="kadd"]';
    } else if (a === 'kdel') { if (T.keys.length < 2) return; T.keys.splice(+b.dataset.j, 1); q = '[data-ta="kadd"]'; }
    else return;
    if (T) T.src = '';
    cmpChanged(''); cmpKeysAgain(k ? k.dataset.k : -1, q);
  });
  $('#cdlg-edit').addEventListener('input', e => {
    const r = e.target, L = CMP.L[CMP.sel]; if (r.type !== 'range' || !L) return;
    L.p[CMP_LP[r.dataset.p]] = +r.value;
    r.parentElement.querySelector('b').textContent = cmpNum(r.value);
    cmpChanged('p' + CMP.sel + r.dataset.p, true);
  });
  $('#cdlg-edit').addEventListener('change', e => {
    const x = e.target, L = CMP.L[CMP.sel]; if (!L || x.type === 'range' || x.dataset.tk) return;   // tracks: their own handler above
    if (x.dataset.f === 'name') { L.name = fxc.NAME(x.value); x.value = L.name; cmpChanged(''); cmpList(); cmpKnobs(); return; }   // the field keeps its focus
    if (x.type === 'checkbox') L.p[CMP_LP[x.dataset.p]] = x.checked ? 1 : 0;
    else if (x.dataset.f) {
      const f = x.dataset.f; L[f] = +x.value;
      // a setting just given to time or sound starts with a change that shows (a quarter, a half of its range)
      const d = fxc.LPD[L[f]], amt = f === 'ap' ? CMP_LP.aa : f === 'mp' ? CMP_LP.ma : -1;
      if (amt >= 0 && d && !L.p[amt]) L.p[amt] = Math.min(400, Math.round((d[3] - d[2]) / (f === 'ap' ? 4 : 2)));
    }
    cmpChanged(''); cmpRender();
  });
  $('#cdlg-knobs').addEventListener('change', e => {
    const x = e.target, row = x.closest('[data-i]'); if (!row || !x.dataset.f) return;
    const K = CMP.K[+row.dataset.i], f = x.dataset.f;
    if (f === 'label') K.label = cmpLabel(x.value);
    else if (f === 'L') K.L = CMP.L[+x.value];
    else if (f === 'p') { K.p = x.value; const d = fxc.LPD[CMP_LP[K.p]]; if (d) { K.lo = d[2]; K.hi = d[3]; } }
    else if (x.value !== '' && isFinite(+x.value)) K[f] = +x.value;
    cmpChanged(''); cmpKnobs();
  });
  $('#cdlg-knobs').addEventListener('click', e => {
    const b = e.target.closest('button[data-a]'); if (!b) return;
    if (b.dataset.a === 'add') { if (CMP.K.length >= 3) return; CMP.K.push({ L: CMP.L[CMP.sel], p: 'o', lo: 0, hi: 100, label: '' }); }
    else CMP.K.splice(+b.closest('[data-i]').dataset.i, 1);
    cmpChanged(''); cmpKnobs();
  });
  $('#cdlg-scenes').addEventListener('change', e => {
    const x = e.target;
    if (x.dataset.sa === 'on') { setCfg('custom', 'sc', x.checked ? '1' : ''); renderEffectSide(); return; }   // free: playing what is saved
    const f = x.dataset.sf; if (!f || proLocked()) return;
    const s = cmpStore('cscene.').find(y => y.n === +x.dataset.n), v = +x.value; if (!s) return;
    if (x.value === '' || !isFinite(v)) { cmpScenes(); return; }
    const dur = f === 'dur' ? Math.min(600, Math.max(1, v)) : s.dur, fade = Math.min(30, dur, Math.max(0, f === 'fade' ? v : s.fade));
    scSend('scene_save', { n: s.n, kv: SC_KEYS.map(k => k + '=' + (k === 'dur' ? cmpNum(dur) : k === 'fade' ? cmpNum(fade) : s.get(k))).join('\n') }, [`data-sf="${f}"`, s.n]);   // the scene whole, its timing changed
  });
  $('#cdlg-scenes').addEventListener('click', e => {
    const b = e.target.closest('button[data-sa]'); if (!b || b.disabled) return;
    const a = b.dataset.sa, n = +b.dataset.n;
    if (a === 'buy') { send({ cmd: 'open', what: 'pro' }); return; }
    if (a === 'key') { cmpTryClose(); if ($('#cdlg').classList.contains('hidden')) proGoKey(); return; }
    const back = [`data-sa="${a}"`, n, a[0] === 'g' ? 'data-sa="gdel"' : undefined];
    if (a === 'sdel') { scSend('scene_delete', { n }, back); return; }
    if (a === 'gdel') { scSend('group_delete', { n }, back); return; }
    if (a === 'sload' || a === 'gins') {   // into the draft, one step of undo; the tracks keep their words, so they apply without Pro
      const x = cmpStore(a === 'sload' ? 'cscene.' : 'cgroup.').find(y => y.n === n); if (!x) return;
      if (a === 'sload') {
        const ks = CMP.K.map(K => knobStr(K, CMP.L));   // the panel's knobs stay on the same layer numbers
        CMP.L = x.L; CMP.T = x.T; CMP.K = ks.map(s => knobParse(s, CMP.L)).filter(Boolean); CMP.sel = 0; CMP.solo = null;
      } else {
        if (CMP.L.length + x.L.length > fxc.MAX || CMP.T.length + x.T.length > fxc.MAX) return;
        CMP.sel = CMP.L.length; CMP.L = CMP.L.concat(x.L); CMP.T = CMP.T.concat(x.T);
      }
      cmpChanged(''); CMP.note = t(a === 'sload' ? 'cmp.sc.loaded' : 'cmp.gr.inserted'); cmpRender(); return;
    }
    if (proLocked()) return;
    const nm = fxc.NAME($('#cdlg-sc-name').value);
    if (a === 'sadd') scSend('scene_save', { n: 0, kv: cmpScKv({ nm, dur: 10, fade: 1 }) }, back);
    else if (a === 'gadd') scSend('group_save', { n: 0, kv: cmpScKv({ nm }) }, back);
    else if (a === 'sput') { const s = cmpStore('cscene.').find(y => y.n === n); if (s) scSend('scene_save', { n, kv: cmpScKv({ nm: nm || s.nm, dur: s.dur, fade: s.fade }) }, back); }
    else if (a === 'sup' || a === 'sdown') scSend('scene_move', { n, d: a === 'sup' ? -1 : 1 }, back);
  });
  ['input', 'change', 'click', 'keyup', 'pointerup'].forEach(ev => document.addEventListener(ev, cmpWake, true));
  addEventListener('resize', cmpWake);
  $('#cdlg-pp').addEventListener('click', () => { CMP.play = CMP.play ? 0 : 1; cmpPlayUi(); cmpWake(); });
  $('#cdlg-rs').addEventListener('click', () => { CMP.t = 0; cmpDraw(); });
  $('#cdlg-t').addEventListener('input', e => { CMP.t = +e.target.value; CMP.play = 0; cmpPlayUi(); cmpDraw(); });   // scrubbing holds the picture
  $('#cdlg-rate').addEventListener('change', e => { CMP.rate = +e.target.value || 1; });
  $('#cdlg-ab').addEventListener('click', () => { if (!cmpDirty()) return; CMP.ab = CMP.ab ? 0 : 1; cmpTools(); cmpDraw(); });
  $('#cdlg-big').addEventListener('click', () => cmpBig(!cmpIsBig()));
  // gestures for the undo: a press or release of the pointer or a key, a cancelled pointer, the window left
  ['pointerdown', 'pointerup', 'pointercancel', 'keyup'].forEach(ev => document.addEventListener(ev, () => { CMP.g++; }, true));
  document.addEventListener('keydown', e => { if (!e.repeat) CMP.g++; }, true);
  window.addEventListener('blur', () => { CMP.g++; });
  $('#cdlg-add').addEventListener('click', () => {
    if (CMP.L.length >= fxc.MAX) return;
    CMP.L.push(fxc.parse('s:grad c:p')); CMP.sel = CMP.L.length - 1; cmpChanged(''); cmpRender();
  });
  $('#cdlg-tut').addEventListener('change', e => {
    const id = e.target.value; e.target.value = '';
    const d = /^d(\d+)$/.exec(id), c = d ? cmpDraft(+d[1]) : CMP_TUT[id] ? cmpTut(id) : null; if (!c) return;
    CMP.L = c.L; CMP.K = c.K; CMP.T = c.T; CMP.sel = 0; cmpChanged(''); cmpRender();   // into the draft, one step of undo; applied only with Apply
  });
  $('#cdlg-undo').addEventListener('click', () => cmpUndo(false));
  $('#cdlg-redo').addEventListener('click', () => cmpUndo(true));
  $('#cdlg-apply').addEventListener('click', cmpApply);
  $('#cdlg-revert').addEventListener('click', cmpRevert);
  $('#cdlg-close').addEventListener('click', cmpTryClose);
  // Save the draft: the window goes only once the core says the draft is on disk; else it stays with the work in it
  $('#cdlg-ask-keep').addEventListener('click', () => {
    const b = $('#cdlg-ask-keep'), tok = CMP.tok; if (b.disabled) return;
    b.disabled = true; $('#cdlg-ask-text').textContent = t('cmp.draft.saving');
    cmpDraftSave(err => {
      b.disabled = false;
      if (CMP.tok !== tok) { if (!$('#cdlg-ask').classList.contains('hidden')) cmpAskBack(); return; }   // another profile came on: its banner says what became of it
      if (!err) { cmpAskBack(); cmpClose(); if (FX_TAB === 'presets') buildEffects(); return; }
      $('#cdlg-ask-text').textContent = t(err === 'full' ? 'cmp.draft.full' : err === 'cap' ? 'cmp.draft.cap' : 'cmp.draft.fail');   // never one overwritten: the window stays
      $('#cdlg-ask-keep span').textContent = t(err === 'full' ? 'cmp.ask.keep' : 'cmp.draft.retry');
      $('#cdlg-ask-export').classList.toggle('hidden', err === 'full'); cmpTutOpts();
    });
  });
  $('#cdlg-ask-drop').addEventListener('click', () => { cmpAskBack(); cmpClose(); });
  $('#cdlg-ask-back').addEventListener('click', cmpAskBack);
  $('#cdlg-ask-export').addEventListener('click', () => { cmpAskBack(); $('#cdlg-export').click(); });
  $('#cdlg-moved-retry').addEventListener('click', cmpMovedSave);
  $('#cdlg-rec-open').addEventListener('click', () => {   // into the editor as one step of undo; applied only with Apply
    const c = cmpLoad(k => cv('crecover', k, '')); CMP.rec = 0;
    CMP.L = c.L; CMP.K = c.K; CMP.T = c.T; CMP.sel = 0; cmpChanged(''); cmpRender(); $('#cdlg-tut').focus();
  });
  $('#cdlg-rec-drop').addEventListener('click', () => {
    CMP.rec = 0; CMP.recCur = ''; draftSend('r', '', () => {}); cmpTools(); cmpRecSoon(); $('#cdlg-tut').focus();
  });
  $('#cdlg-moved-open').addEventListener('click', () => {   // the profile's own composition; the draft stays in Drafts
    cmpSet(CMP.base); CMP.moved = 0; CMP.hist = []; CMP.fut = []; cmpRender(); cmpRecSoon(); $('#cdlg-close').focus();
  });
  $('#cdlg-moved-preset').addEventListener('click', () => $('#cdlg-save').click());
  $('#cdlg').addEventListener('pointerdown', e => { if (e.target.id === 'cdlg') cmpTryClose(); });
  $('#cdlg-save').addEventListener('click', () => {
    // nothing unapplied: the preset is what is lit, so it shows as the one in use, like any other preset saved
    const comp = JSON.parse(CMP.cur), lit = S.effect === 'custom' && CMP.cur === cmpLiveSnap();
    cmpAway(); presetDialog(0, t('fx.custom'), comp); PDLG.compLit = lit; });
  $('#cdlg-export').addEventListener('click', () => {
    const [l, k] = JSON.parse(CMP.cur);
    cmpAway(); shareDialog({ name: t('fx.custom'), effect: 'custom', palette: palStr(effPal('custom')), speed: cv('custom', 'speed', ''), bri: '', c: { l, k } });
  });
  document.addEventListener('keydown', e => {
    if ($('#cdlg').classList.contains('hidden') || !pk.classList.contains('hidden')) return;
    if (e.key === 'Escape') { if (cmpIsBig()) cmpBig(0); else if (!$('#cdlg-ask').classList.contains('hidden')) cmpAskBack(); else cmpTryClose(); return; }
    const k = e.key.toLowerCase();
    if ((e.ctrlKey || e.metaKey) && (k === 'z' || k === 'y') && !e.target.closest('input:not([type=range]):not([type=checkbox]), textarea, select')) { e.preventDefault(); cmpUndo(k === 'y' || e.shiftKey); }
  });
}

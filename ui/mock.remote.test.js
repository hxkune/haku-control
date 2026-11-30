// SPDX-License-Identifier: GPL-3.0-only
// Checks for the phone bridge (ui/remote.js) against a fake PC: node ui/mock.remote.test.js (not shipped: build.cmd drops mock.*)
'use strict';
const fs = require('fs'), path = require('path'), assert = require('assert');

// querySelector, events, classes, focus and select: enough for the PIN form and the banner
const el = () => ({ className: '', textContent: '', value: '', on: {}, q: {}, attr: {}, setAttribute(k, v) { this.attr[k] = v; }, appendChild() { },
  classList: { s: new Set(), add(c) { this.s.add(c); }, remove(c) { this.s.delete(c); }, toggle(c, on) { on ? this.s.add(c) : this.s.delete(c); }, contains(c) { return this.s.has(c); } },
  querySelector(s) { return this.q[s] = this.q[s] || el(); }, addEventListener(t, f) { this.on[t] = f; }, focus() { }, select() { } });
const made = [];
global.window = global;
global.document = Object.assign(el(), { hidden: false, body: el(), documentElement: el(), createElement: () => { const e = el(); made.push(e); return e; } });
global.location = { hash: '', pathname: '/', search: '' };
global.history = { replaceState() { } };
global.localStorage = { getItem: () => 'tok', setItem() { } };

// a fake clock: timers run only when the test moves time on
let now = 0, seq = 0;
const due = [];
global.setTimeout = (f, ms = 0) => { due.push({ id: ++seq, at: now + ms, f }); return seq; };
global.clearTimeout = id => { const i = due.findIndex(d => d.id === id); if (i >= 0) due.splice(i, 1); };
global.setInterval = (f, ms) => { due.push({ id: ++seq, at: now + ms, f, every: ms }); return seq; };
const flush = () => new Promise(r => setImmediate(r));
async function advance(ms) {
  const end = now + ms;
  for (;;) {
    await flush();
    due.sort((a, b) => a.at - b.at || a.id - b.id);
    const d = due[0];
    if (!d || d.at > end) break;
    now = d.at;
    if (d.every) d.at += d.every; else due.shift();
    d.f();
  }
  now = end; await flush();
}

// the fake PC: what it answers, and what it was asked
const pc = { rev: 1, up: true, paired: true, profile: '1', failState: 0, calls: [], prof: { 'profile.1': { name: 'Day' }, 'profile.2': { name: 'Night', pin: '1' } } };
global.fetch = async (url, o = {}) => {
  pc.calls.push(url + (o.body ? ' ' + o.body : ''));
  if (!pc.up) throw new Error('offline');
  if (url === '/api/state' && pc.failState > 0) { pc.failState--; throw new Error('offline'); }
  if (url === '/api/pair') { pc.paired = true; return { ok: true, status: 200, json: async () => ({ token: 'new' }) }; }
  if (!pc.paired) return { ok: false, status: 401, json: async () => ({}) };
  // what the PC does with a copy (app_profile_dup): the next free number, the source as it was
  if (url === '/api/cmd' && /"cmd":"profile_dup"/.test(o.body)) {
    const c = JSON.parse(o.body); let n = 1; while (pc.prof['profile.' + n]) n++;
    pc.prof['profile.' + n] = { ...pc.prof['profile.' + c.id], name: c.name, pin: undefined }; pc.rev++;
  }
  if (url === '/api/cmd' && /"cmd":"profile"/.test(o.body)) { pc.profile = JSON.parse(o.body).id; pc.rev++; }
  const body = url === '/api/state' ? { type: 'state', rev: pc.rev, cfg: { general: { profile: pc.profile }, ...pc.prof } }
    : url === '/api/status' ? { type: 'status', rev: pc.rev } : url === '/api/cmd' && /"cmd":"open"/.test(o.body) ? null : {};
  return { ok: !!body, status: body ? 200 : 400, json: async () => body };
};
eval(fs.readFileSync(path.join(__dirname, 'remote.js'), 'utf8'));

const got = [];
window.chrome.webview.addEventListener('message', e => got.push(e.data));
const send = o => window.chrome.webview.postMessage(JSON.stringify(o));
const states = () => got.filter(d => d.type === 'state').length;
const asked = (what, from = 0) => pc.calls.slice(from).filter(c => c === what).length;
const banner = () => made.find(e => e.className === 'remote-offline hidden');
const offline = () => !!banner() && !banner().classList.contains('hidden');
const last = () => got.filter(d => d.type === 'state').pop();
const visible = async v => { document.hidden = !v; document.on.visibilitychange(); await advance(0); };

(async () => {
  // ---- the first GET /api/state fails twice: the page says so, tries again after 1 s, then 2 s, and comes up
  pc.failState = 2;
  send({ cmd: 'hello' });
  await advance(0);
  assert.equal(asked('/api/state'), 1, 'hello asks for the state at once');
  assert.equal(states(), 0, 'nothing to show yet');
  assert.ok(offline(), 'the first ask failed: "PC not reachable" is shown');
  assert.equal(banner().attr.role, 'status', 'and read out by a screen reader');
  await advance(999);
  assert.equal(asked('/api/state'), 1, 'no second ask before its 1 s');
  await advance(1);
  assert.equal(asked('/api/state'), 2, 'the second ask after 1 s');
  await advance(1999);
  assert.equal(asked('/api/state'), 2, 'the third waits 2 s');
  await advance(1);
  assert.equal(asked('/api/state'), 3, 'the third ask after 2 s');
  assert.equal(states(), 1, 'the third went through: the state is shown');
  assert.equal(last().cfg.general.profile, '1', 'with the current profile');
  assert.ok(!offline(), 'and "PC not reachable" goes');
  assert.ok(!pc.calls.some(c => c === '/api/frame'), 'no frames asked while the PC was not reached');
  let n = pc.calls.length;
  send({ cmd: 'profile', id: '2' });
  await advance(0);
  assert.equal(asked('/api/cmd {"cmd":"profile","id":"2"}', n), 1, 'the next command goes to the PC');
  await advance(1000);
  assert.equal(last().cfg.general.profile, '2', 'and its result shows on the next ask');

  // ---- one loop only: hello again, a reload asked by the page, the page hidden and shown, a new rev
  n = pc.calls.length;
  send({ cmd: 'hello' }); send({ cmd: 'get' }); send({ cmd: 'hello' });
  await advance(0);
  assert.equal(asked('/api/state', n), 1, 'three asks for the state at once: one GET');
  n = pc.calls.length;
  await advance(5000);
  assert.equal(asked('/api/status', n), 5, 'and still one status ask a second after: ' + asked('/api/status', n));
  n = pc.calls.length;
  await visible(false);
  await advance(5000);
  assert.equal(asked('/api/status', n) + asked('/api/frame', n), 0, 'nothing asked while the page is hidden');
  await visible(true);
  assert.equal(asked('/api/status', n), 1, 'shown again: asked at once');
  await visible(false); await visible(true); await visible(false); await visible(true);
  n = pc.calls.length;
  await advance(3000);
  assert.equal(asked('/api/status', n), 3, 'shown and hidden many times: still one loop');

  const s0 = states();
  pc.rev++; pc.profile = '3';   // the PC switched profile (clock, program, or this phone)
  await advance(1000);
  assert.equal(states(), s0 + 1, 'a new rev reloads the state');
  assert.equal(last().cfg.general.profile, '3', 'the page gets the new profile');
  await advance(1000);
  assert.equal(states(), s0 + 1, 'a plain status poll does not reload');

  // ---- the PC away: retries back off to 5 s at most, the page shown again asks at once, back: the state reloaded once
  pc.up = false;
  await advance(1000);
  assert.ok(offline(), 'the PC gone: said');
  n = pc.calls.length;
  await advance(1000 + 2000 + 4000 + 5000 + 5000);
  assert.equal(pc.calls.length - n, 5, 'retries after 1, 2, 4, 5, 5 s: ' + pc.calls.slice(n));
  n = pc.calls.length;
  await advance(4000);
  assert.equal(pc.calls.length - n, 0, 'never more often than every 5 s');
  await visible(false); await visible(true);
  assert.equal(pc.calls.length - n, 1, 'the page shown again asks at once');
  // a command sent while the PC is away: said, not sent again by the retries
  n = pc.calls.length;
  send({ cmd: 'brightness', v: 40 });
  await advance(0);
  pc.up = true;
  await advance(5000);
  assert.equal(pc.calls.filter(c => /"cmd":"brightness"/.test(c)).length, 1, 'a command whose answer never came is not sent again');
  assert.ok(!offline(), 'the PC back: the banner goes');
  const s1 = states();
  await advance(3000);
  assert.equal(states(), s1, 'the state reloaded once on return, not again');

  // Duplicate on the phone: the PC gets it, and the copy shows up next to the original
  send({ cmd: 'profile_dup', id: '2', name: 'Night (copy)' });
  await advance(0);
  assert.ok(pc.calls.some(c => /\/api\/cmd .*"cmd":"profile_dup","id":"2"/.test(c)), 'the copy is asked of the PC');
  await advance(1000);
  const cfg = last().cfg;
  assert.equal(cfg['profile.3'] && cfg['profile.3'].name, 'Night (copy)', 'the phone shows the copy');
  assert.equal(cfg['profile.2'].name, 'Night', 'and the original is still there');

  send({ cmd: 'quit' });
  assert.ok(!pc.calls.some(c => /quit/.test(c)), 'PC-only commands stay on the phone');

  // ---- pairing: a 401 opens the PIN form and stops the asking; a PIN brings the state back, one loop
  pc.paired = false;
  await advance(1000);
  const box = made.find(e => e.className === 'wizard');
  assert.ok(box, 'a 401 asks for the PIN');
  assert.ok(!offline(), 'a 401 is not "PC not reachable"');
  n = pc.calls.length;
  await advance(10000);
  assert.equal(pc.calls.length - n, 0, 'nothing asked while the PIN is awaited: ' + pc.calls.slice(n));
  const pin = box.querySelector('.pin-in'), msg = box.querySelector('.pin-msg'), go = box.querySelector('.pin-go').on.click;
  pin.value = '123456'; pc.up = false;
  await go();
  assert.equal(msg.textContent, 'PC not reachable', 'an unreachable PC is said, not swallowed');
  pc.up = true; n = pc.calls.length;
  const s2 = states();
  await Promise.all([go(), go()]);
  assert.equal(pc.calls.slice(n).filter(c => c.startsWith('/api/pair')).length, 1, 'one pairing per press: ' + pc.calls.slice(n));
  assert.equal(msg.textContent, '', 'and the old message goes');
  assert.ok(box.classList.contains('hidden'), 'the PIN form closes');
  await advance(0);
  assert.equal(states(), s2 + 1, 'paired: the state comes at once');
  n = pc.calls.length;
  await advance(3000);
  assert.equal(asked('/api/status', n), 3, 'and one status ask a second, not two loops: ' + asked('/api/status', n));
  console.log('remote: all ok');
})().catch(e => { console.error('remote: FAIL', e.message); process.exit(1); });

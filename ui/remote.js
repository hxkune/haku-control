// SPDX-License-Identifier: GPL-3.0-only
'use strict';
// Remote control: when this page is opened from a phone (served by haku control's own small web server),
// it has no WebView2 bridge. This file provides one on top of the HTTP API:
//   page -> core: POST /api/cmd          core -> page: GET /api/state, /api/status (1 s), /api/frame (~8/s)
// The first visit asks for the PIN shown on the PC (Settings -> Phone) and keeps the token it gets.
(function () {
  const listeners = [];
  const emit = data => listeners.forEach(f => f({ data }));
  let token = '';
  try { token = localStorage.getItem('haku_token') || ''; } catch (e) { }
  const headers = () => token ? { 'X-Haku-Token': token } : {};

  async function api(path, body) {
    const r = await fetch(path, body ? { method: 'POST', headers: { ...headers(), 'Content-Type': 'application/json' }, body }
                                     : { headers: headers(), cache: 'no-store' });
    if (r.status === 401) { askPin(); throw new Error('pair'); }
    if (!r.ok) throw new Error(r.status);
    return r.json();
  }

  // One loop asks the PC, one request at a time: the full state first (and again whenever rev, which goes up on the PC
  // whenever the whole state changes, moves, or after the PC was away), then /api/status each second. A failed ask
  // tries again after 1, 2, 4, then every 5 s, and at once when the page is shown again; a 401 stops it until pairing.
  // It only ever reads: a command whose answer never came is not sent again.
  const EVERY = 1000, RETRY_MAX = 5000;
  let rev = null, stale = true, up = false, fails = 0, busy = false, again = false, timer = 0, frames = false;
  function check(soon) {   // the next ask, now (soon) or after its delay; never a second one beside it
    if (soon) stale = stale || soon === 'state';
    clearTimeout(timer); timer = 0;
    if (busy) { again = true; return; }
    if (document.hidden) return;   // visibilitychange calls again
    timer = setTimeout(ask, soon ? 0 : fails ? Math.min(RETRY_MAX, EVERY << (fails - 1)) : EVERY);
  }
  async function ask() {
    timer = 0;
    if (document.hidden) return;   // hidden since it was set: the page shown again asks
    busy = true; again = false;
    let paused = false;
    try {
      let st = stale ? null : await api('/api/status');
      if (!st || (st.rev !== undefined && st.rev !== rev)) { st = await api('/api/state'); rev = st.rev; stale = false; }
      emit(st);
      up = true; fails = 0; setOffline(false);
    } catch (e) {
      up = false; stale = true;
      if (e.message === 'pair') { paused = true; setOffline(false); } else { fails++; setOffline(true); }
    } finally { busy = false; }
    if (again) check(true); else if (!paused) check();
  }
  function connect(force) {
    if (!frames) {
      frames = true;
      let frameBusy = false;
      setInterval(async () => {
        if (document.hidden || frameBusy || !up) return;
        frameBusy = true;
        try { emit(await api('/api/frame')); } catch (e) { } finally { frameBusy = false; }
      }, 125);
    }
    check(force ? 'state' : true);
  }
  document.addEventListener('visibilitychange', () => { if (!document.hidden && frames) check(true); });

  const REFRESH = ['dev_add', 'dev_remove', 'remote_pin', 'remote_forget'];
  const LOCAL_ONLY = ['open', 'quit', 'close', 'autostart'];
  window.chrome = window.chrome || {};
  window.chrome.webview = {
    postMessage(s) {
      const o = JSON.parse(s);
      if (o.cmd === 'hello' || o.cmd === 'get') { connect(true); return; }
      if (LOCAL_ONLY.includes(o.cmd)) return;
      api('/api/cmd', s).then(() => { if (REFRESH.includes(o.cmd)) check('state'); })
        .catch(e => { if (e.message === 'pair') return; failed(e.message === '400'); check('state'); });   // the reload puts the page back to what the PC really has
    },
    addEventListener(type, f) { if (type === 'message') listeners.push(f); },
  };
  document.documentElement.classList.add('remote');

  // ---- connection lost banner
  let banner;
  function setOffline(off) {
    if (!banner) {
      banner = document.createElement('div');
      banner.className = 'remote-offline hidden'; banner.setAttribute('role', 'status');
      document.body.appendChild(banner);
    }
    banner.textContent = window.t ? t('remote.offline') : 'PC not reachable';
    banner.classList.toggle('hidden', !off);
  }

  // ---- a command that didn't go through
  let toast, toastT;
  function failed(refused) {
    if (!toast) {
      toast = document.createElement('div');
      toast.className = 'remote-offline remote-toast hidden'; toast.setAttribute('role', 'alert');
      document.body.appendChild(toast);
    }
    toast.textContent = window.t ? t(refused ? 'remote.refused' : 'remote.failed') : 'Not applied';
    toast.classList.remove('hidden');
    clearTimeout(toastT); toastT = setTimeout(() => toast.classList.add('hidden'), 3500);
  }

  // ---- pairing
  // the QR code on the PC links to /#pin=123456: pair with it straight away, and drop it from the address bar
  let linkPin = (/[#&]pin=(\d{6})/.exec(location.hash) || [])[1] || '';
  if (location.hash) history.replaceState(null, '', location.pathname + location.search);
  let pinBox;
  function askPin() {
    if (pinBox) { pinBox.classList.remove('hidden'); return; }
    const tt = (k, d) => (window.t ? t(k) : d);
    pinBox = document.createElement('div');
    pinBox.className = 'wizard';
    pinBox.innerHTML = `<div class="card wiz pin-card">
        <div class="wz-mark"></div>
        <h2>${tt('remote.pair.title', 'Connect to your PC')}</h2>
        <p class="muted">${tt('remote.pair.text', 'Enter the PIN shown in haku control on your PC: Settings → Phone.')}</p>
        <input type="text" inputmode="numeric" maxlength="6" autocomplete="one-time-code" class="pin-in" placeholder="000000">
        <p class="note pin-msg"></p>
        <button class="btn primary pin-go"><span>${tt('remote.pair.go', 'Connect')}</span></button>
      </div>`;
    document.body.appendChild(pinBox);
    const input = pinBox.querySelector('.pin-in'), msg = pinBox.querySelector('.pin-msg');
    let busy = false;
    const go = async () => {
      const pin = input.value.replace(/\D/g, '');
      if (pin.length !== 6) { input.focus(); return; }
      if (busy) return;   // a second press would come back 401: the PIN changes once one pairing took it
      busy = true; msg.textContent = '';
      let r;
      try { r = await fetch('/api/pair', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pin }) }); }
      catch (e) { msg.textContent = tt('remote.offline', 'PC not reachable'); return; }
      finally { busy = false; }
      if (r.ok) {
        token = (await r.json()).token;
        try { localStorage.setItem('haku_token', token); } catch (e) { }
        pinBox.classList.add('hidden');
        connect(true);
      } else {
        msg.textContent = r.status === 429 ? tt('remote.pair.wait', 'Too many tries — wait 30 s.') : tt('remote.pair.bad', 'Wrong PIN. Check the number on the PC.');
        input.select();
      }
    };
    pinBox.querySelector('.pin-go').addEventListener('click', go);
    input.addEventListener('keydown', e => { if (e.key === 'Enter') go(); });
    if (linkPin) { input.value = linkPin; linkPin = ''; go(); }
    else setTimeout(() => input.focus(), 50);
  }
})();

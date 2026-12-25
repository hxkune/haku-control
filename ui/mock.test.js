// SPDX-License-Identifier: GPL-3.0-only
// Regression checks on the design preview (not shipped: build.cmd drops mock.*). Open index.html?mock&test; the
// results show in a box at the top and in the console, and as window.TEST = { done, failed, log }.
(async function () {
  const sent = [], bridge = window.chrome.webview, post = bridge.postMessage;
  bridge.postMessage = s => { sent.push(JSON.parse(s)); post.call(bridge, s); };
  const wait = ms => new Promise(r => setTimeout(r, ms));
  // a state waited for in bounded real time (the run is in real time: tools/sim/ui-tests.ps1), named when it never comes
  const until = async (f, what, ms = 4000) => { for (const end = Date.now() + ms; !f(); await wait(4)) if (Date.now() > end) throw new Error('never came: ' + what); };
  const log = [], R = window.TEST = { done: false, failed: 0, log };
  const ok = (c, msg) => { if (!c) throw new Error(msg); };
  const sets = (s, k) => sent.filter(o => o.cmd === 'set' && o.s === s && o.k === k);
  const key = (el, k, ctrl) => { const e = new KeyboardEvent('keydown', { key: k, ctrlKey: !!ctrl, bubbles: true, cancelable: true }); el.dispatchEvent(e); return e; };
  await wait(400);   // the first state
  const tests = [];
  const test = (name, fn) => tests.push([name, fn]);
  const fresh = async () => { UNDO.length = 0; sent.length = 0; await wait(80); };

  test('undo after a profile switch leaves the new profile alone', async () => {
    await fresh();
    const br = $('#bright'); br.value = 40; br.dispatchEvent(new Event('input', { bubbles: true }));
    profGo(2); await wait(200);
    sent.length = 0;
    key(document.body, 'z', true); await wait(80);
    ok(!sent.some(o => o.cmd === 'brightness' || o.cmd === 'set'), 'Ctrl+Z after the switch sent ' + JSON.stringify(sent));
    ok($('#undo').classList.contains('hidden'), 'the undo button still shows');
  });

  test('a profile switch the core refuses: said, the one in use stays, its unsaved change kept, closed by hand', async () => {
    const was = cv('general', 'profile', ''), other = profiles().find(p => String(p.id) !== was);
    try {
      await fresh(); profErrShow('');
      setCfg('flow', 'speed', '6');
      window.mockProfFail = 2; profGo(other.id); await wait(30);
      ok($('#prof-btn').classList.contains('busy'), 'not shown as on its way');
      await wait(150);
      const box = $('#prof-err'), cur = profiles().find(p => String(p.id) === was);
      ok(!box.classList.contains('hidden') && $('span', box).textContent === t('prof.err.leave', cur.name), 'the refusal: ' + $('span', box).textContent);
      ok(box.getAttribute('role') === 'alert' && $('.x', box).getAttribute('aria-label') === t('close'), 'not read out or no name on its close');
      ok(cv('general', 'profile', '') === was && $('#prof-cur').textContent === cur.name && !$('#prof-btn').classList.contains('busy'), 'the switcher shows the refused one: ' + $('#prof-cur').textContent);
      ok(cv('flow', 'speed', '') === '6', 'the unsaved change is gone');
      $('.x', box).click();
      ok(box.classList.contains('hidden') && document.activeElement === $('#prof-btn'), 'not closed or the focus lost');
      window.mockProfFail = 4; profGo(other.id); await wait(180);
      ok($('span', box).textContent === t('prof.err.bad', other.name), 'a damaged file: ' + $('span', box).textContent);
      window.mockProfFail = 0; profGo(other.id); await wait(220);
      ok(cv('general', 'profile', '') === String(other.id) && box.classList.contains('hidden'), 'the retry did not switch or the old error stays');
    } finally { window.mockProfFail = 0; profErrShow(''); if (was) { profGo(+was); await wait(220); } }
  });

  test('a switch made by the core (clock, program) also starts undo over', async () => {
    await fresh();
    setCfg('flow', 'speed', '8');
    STATE.cfg.general.profile = '3'; bridge.postMessage(JSON.stringify({ cmd: 'get' })); await wait(120);
    sent.length = 0; undo(); await wait(80);
    ok(!sets('flow', 'speed').length, 'undo wrote into the new profile');
  });

  test('undo drops a drag still waiting to be sent', async () => {
    await fresh();
    const before = cv('flow', 'speed', '');
    setCfgSoon('flow', 'speed', '9'); undo(); await wait(120);
    const last = sets('flow', 'speed').pop();
    ok(last && last.v === before, 'last value sent: ' + JSON.stringify(last) + ', want ' + before);
    ok(cv('flow', 'speed', '') === before, 'the page shows ' + cv('flow', 'speed', ''));
  });

  test('a group change goes back on every device, each to its own value', async () => {
    await fresh();
    const n = groupNew(); groupAdd(n, 'zone.gpu'); groupAdd(n, 'zone.dev1');
    setCfg('zone.gpu', 'palette', '#111111'); setCfg('zone.dev1', 'palette', '#222222');
    await wait(20);
    setCfg(groupSec(n), 'palette', '#ABCDEF');
    ok(cv('zone.gpu', 'palette') === '#ABCDEF' && cv('zone.dev1', 'palette') === '#ABCDEF', 'the group did not spread');
    undo(); await wait(80);
    ok(cv('zone.gpu', 'palette') === '#111111', 'gpu: ' + cv('zone.gpu', 'palette'));
    ok(cv('zone.dev1', 'palette') === '#222222', 'dev1: ' + cv('zone.dev1', 'palette'));
    ok(STATE.cfg['zone.dev1'].palette === '#222222', 'the core has ' + STATE.cfg['zone.dev1'].palette);
    setMembers(n, []);
  });

  test('Cancel in the group window: nothing comes back later, nothing left to undo', async () => {
    await fresh();
    const n = groupNew(); groupDialog(n, true); groupAdd(n, 'zone.gpu');
    const name = $('#gdlg-name'); name.value = 'Temp'; name.dispatchEvent(new Event('input', { bubbles: true }));
    $('#gdlg-cancel').click(); await wait(120);
    ok(cv(groupSec(n), 'name', '') === '' && (STATE.cfg[groupSec(n)] || {}).name !== 'Temp', 'the name came back after Cancel');
    ok(!groupOf('zone.gpu'), 'the device stayed in the group');
    ok(!UNDO.length, 'undo has ' + UNDO.length + ' steps');
  });

  test('Done in the group window is one undo step', async () => {
    await fresh();
    const n = groupNew(); groupDialog(n, true); groupAdd(n, 'zone.gpu'); await wait(20); groupAdd(n, 'zone.dev1');
    $('#gdlg-form').requestSubmit(); await wait(60);
    ok(UNDO.length === 1, 'undo has ' + UNDO.length + ' steps');
    undo(); await wait(80);
    ok(!groupOf('zone.gpu') && !groupOf('zone.dev1'), 'devices still grouped');
  });

  test('Ctrl+Z in a text field stays the field\'s own', async () => {
    await fresh();
    setCfg('flow', 'speed', '6');
    const inp = document.createElement('input'); document.body.appendChild(inp); inp.focus();
    const e = key(inp, 'z', true); inp.remove();
    ok(!e.defaultPrevented && UNDO.length === 1, 'the page took Ctrl+Z from a text field');
  });

  test('a window keeps Tab inside and gives focus back when it closes', async () => {
    await fresh();
    const opener = document.createElement('button'); opener.textContent = 'opener'; document.body.appendChild(opener); opener.focus();
    const w = $('#report-dlg'); reportDialog();
    await until(() => w.contains(document.activeElement), 'the focus moving into the window');
    const f = [...w.querySelectorAll('button, input, textarea, select, [href]')].filter(x => !x.disabled && x.offsetParent);
    f[f.length - 1].focus(); ok(key(f[f.length - 1], 'Tab').defaultPrevented && document.activeElement === f[0], 'Tab left the window');
    const e = new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true }); f[0].dispatchEvent(e);
    ok(e.defaultPrevented && document.activeElement === f[f.length - 1], 'Shift+Tab left the window');
    key(document.body, 'Escape');
    await until(() => w.classList.contains('hidden') && document.activeElement === opener, 'Escape closing it and the focus going back');
    ok(document.activeElement === opener, 'focus is on ' + (document.activeElement.id || document.activeElement.tagName));
    opener.remove();
  });

  test('the days of a profile: each click flips that day only, the last one stays', async () => {
    await fresh();
    setCfg('profile.3', 'at', '22:00'); setCfg('profile.3', 'days', ''); profMenu(true);
    $('#prof-list .prof-row[data-id="3"] .prof-ren').click();
    const day = d => $(`#prof-panel .prof-day[data-d="${d}"]`).click(), days = () => cv('profile.3', 'days', '');
    day(7); ok(days() === '123456', 'Sunday off: ' + days());
    day(6); ok(days() === '12345', 'Saturday off: ' + days());
    day(7); day(6); ok(days() === '', 'all back is every day: ' + days());
    for (const d of '123456') day(d);
    day(7); ok(days() === '7', 'the last day went: ' + days());
    closeSheet();
  });

  test('two profiles at the same minute and day show the clash; the clock switched off does not', async () => {
    await fresh();
    setCfg('profile.2', 'at', '07:30'); setCfg('profile.2', 'days', '12345'); setCfg('profile.3', 'at', '07:30'); setCfg('profile.3', 'days', '5');
    setCfg('profile.3', 'at_off', '');
    profMenu(true); $('#prof-list .prof-row[data-id="3"] .prof-ren').click();
    ok($('#prof-panel .prof-edit .hint.warn'), 'no clash shown');
    $('#prof-panel .prof-day[data-d="6"]').click(); $('#prof-panel .prof-day[data-d="5"]').click();   // Saturday only
    ok(!$('#prof-panel .prof-edit .hint.warn'), 'a clash on days not in common');
    setCfg('profile.3', 'days', '5'); setCfg('profile.2', 'at_off', '1'); renderProfiles();
    ok(!$('#prof-panel .prof-edit .hint.warn'), 'a clash with a clock switched off');
    setCfg('profile.2', 'at', ''); setCfg('profile.3', 'at', ''); closeSheet();
  });

  test('pause shows on the switcher and is cleared by resume; Duplicate asks the core for a copy', async () => {
    await fresh();
    setCfg('profile.1', 'apps', 'cs2.exe'); profMenu(true);
    $('#prof-state .prof-pause').click();
    ok(cv('general', 'auto_pause', '') === '1' && !$('#prof-paused').classList.contains('hidden'), 'not paused');
    $('#prof-state .prof-pause').click();
    ok(cv('general', 'auto_pause', '') === '' && $('#prof-paused').classList.contains('hidden'), 'not resumed');
    $('#prof-list .prof-row[data-id="2"] .prof-ren').click(); sent.length = 0; $('#prof-panel .prof-dup').click();
    ok(sent.some(o => o.cmd === 'profile_dup' && o.id === '2' && o.name), 'sent ' + JSON.stringify(sent));
    setCfg('profile.1', 'apps', ''); closeSheet();
  });

  test('scenarios: an example saved from the profiles, told in words, moved with the focus, deleted in two steps; without Pro locked but switchable off', async () => {
    await fresh();
    const P = () => $('#rules-panel'), names = () => [1, 2, 3].map(i => cv('rule.' + i, 'name', '')), pro0 = { ...STATE.pro };
    try {
      ok(!$('#rules-open').classList.contains('hidden'), 'no Scenarios button by the profiles');
      $('#rules-open').click(); await until(() => SHEET.kind === 'rules' && P().offsetParent, 'the scenarios window');
      ok(document.activeElement === $('[data-act="new"]', P()), 'the focus is not on New');
      // the three examples, each saved as it comes: the editor closes and the focus lands on its Edit
      for (const [i, x] of [[1, 'game'], [2, 'away'], [3, 'work']]) {
        $(`[data-act="ex"][data-n="${x}"]`, P()).click(); ok(RULES.edit && $('.re-name', P()).value === t('rules.ex.' + x), 'the example ' + x + ' not in the editor');
        sent.length = 0; $('[data-act="save"]', P()).click();
        await until(() => !RULES.edit && cv('rule.' + i, 'name', '') === t('rules.ex.' + x), 'the example ' + x + ' saved');
        const o = sent.find(m => m.cmd === 'rule_save');
        ok(o && o.n === '0' && /^name=.+\n/.test(o.kv) && !/\bcmd|exec\b/.test(o.kv), 'sent ' + JSON.stringify(o));
        ok(document.activeElement.dataset.act === 'edit' && document.activeElement.dataset.n === String(i), 'the focus after saving: ' + document.activeElement.outerHTML.slice(0, 80));
      }
      // what a rule says: plain words, the profile by its name, no section, key or format of the file
      const txt = $('.rule[data-n="1"]', P()).innerText;
      ok(txt.includes(t('rules.ex.game')) && txt.includes('«' + profiles()[0].name + '»'), 'the row: ' + txt);
      ok(!/rule\.\d|\b[ac][1-8]\b|profile \d|\bfade \d|\bidle \d|[{}"]/.test(P().innerText), 'jargon in the window: ' + P().innerText);
      // moved up twice: the order is the priority, the focus follows it and falls to Down at the top
      $('[data-act="up"][data-n="3"]', P()).click(); await until(() => names()[1] === t('rules.ex.work'), 'moved up');
      ok(document.activeElement.dataset.act === 'up' && document.activeElement.dataset.n === '2', 'the focus after a move');
      $('[data-act="up"][data-n="2"]', P()).click(); await until(() => names()[0] === t('rules.ex.work'), 'moved to the top');
      ok(document.activeElement.dataset.act === 'down' && document.activeElement.dataset.n === '1', 'the focus at the top');
      // which one switched the profile, and why one holds or waits
      Object.assign(STATE.rules, { win: 1, by: 1 }); STATE.rules.list[0] = { act: 1, yield: 0, err: 0, bad: 0, cv: [1, 1, 0, 0, 0, 0] };
      STATE.prof_why = 4; emit(STATE); await wait(60); emit(STATE); await wait(60);
      ok($('.rule[data-n="1"]', P()).classList.contains('win') && $('.rule[data-n="1"] .rule-st', P()).textContent.trim(), 'the one in charge not marked');
      ok($('#prof-state').textContent.includes(t('prof.why.4', t('rules.ex.work'))), 'the switcher does not name the scenario: ' + $('#prof-state').textContent);
      STATE.rules.list[0] = { act: 0, yield: 0, err: 0, bad: 0, cv: [0, 0, 0, 0, 0, 0] }; Object.assign(STATE.rules, { win: 0, by: 0 }); STATE.prof_why = 0;
      // a failed save keeps the editor and says why; Escape goes back to the list
      window.mockRuleFail = 'save'; $('[data-act="edit"][data-n="2"]', P()).click(); $('[data-act="save"]', P()).click();
      await until(() => $('.re-err', P()) && $('.re-err', P()).textContent === t('rules.err.save'), 'the error in the editor');
      window.mockRuleFail = ''; key($('.re-name', P()), 'Escape'); await wait(20);
      ok(!RULES.edit && SHEET.kind === 'rules' && document.activeElement.dataset.act === 'edit', 'Escape did not go back to the list');
      // without Pro: editing, moving and new ones locked, switching off still works, back on refused
      Object.assign(STATE.pro, { on: 0, state: 'off' }); emit(STATE); await wait(60);
      ok($('.rules-lock', P()) && $('[data-act="new"]', P()).disabled && $('[data-act="edit"]', P()).disabled && $('[data-act="up"][data-n="2"]', P()).disabled, 'not locked without Pro');
      $('[data-act="on"][data-n="1"]', P()).click(); await until(() => cv('rule.1', 'on', '') === '0', 'switched off without Pro');
      ok($('[data-act="on"][data-n="1"]', P()).disabled, 'can be switched back on without Pro');
      Object.assign(STATE.pro, pro0); emit(STATE); await wait(60);
      ok(!$('.rules-lock', P()) && !$('[data-act="on"][data-n="1"]', P()).disabled, 'still locked with Pro back');
      // deleted in two steps, the rest move up; all three gone
      $('[data-act="del"][data-n="1"]', P()).click(); ok(RULES.sure === 1 && cv('rule.1', 'name', '') === t('rules.ex.work'), 'deleted at the first click');
      $('[data-act="del"][data-n="1"]', P()).click(); await until(() => names()[0] === t('rules.ex.game') && !cv('rule.3', 'name', ''), 'deleted');
      for (let i = 0; i < 2; i++) { $('[data-act="del"][data-n="1"]', P()).click(); $('[data-act="del"][data-n="1"]', P()).click(); await until(() => names()[0] !== (i ? t('rules.ex.away') : t('rules.ex.game')), 'deleted ' + i); }
      ok(!cv('rule.1', 'name', '') && $('.rules-list', P()).textContent.includes(t('rules.empty')), 'not all gone');
      // the open build has no scenarios: no button, the window closes
      const R0 = STATE.rules; STATE.rules = { none: 1 }; emit(STATE); await wait(60); STATE.rules = R0;
      ok($('#rules-open').classList.contains('hidden') && SHEET.kind !== 'rules', 'scenarios offered by the open build');
    } finally {
      window.mockRuleFail = ''; Object.assign(STATE.pro, pro0); STATE.prof_why = 0;
      for (let i = 1; i <= 16; i++) delete STATE.cfg['rule.' + i];
      emit(STATE); if (SHEET.kind === 'rules') closeSheet(); await wait(60);
    }
  });

  test('the old pages land on the new ones: a brand or the PC tab opens the catalogue filtered; the AI offer waits for a try or a download', async () => {
    await fresh();
    for (const [p, want] of [['nano', { brand: 'Nanoleaf' }], ['bulbs', { brand: 'AiDot' }], ['pc', { where: 'pc' }], ['brand-divoom', { brand: 'Divoom' }]]) {
      showTab(p);
      const fits = x => Object.entries(want).every(([k, v]) => x[k] === v);
      ok(tab === 'devices' && $('#tab-devices').classList.contains('active') && fits(CAT) && !CAT.q && $('#title').textContent === t('nav.devices'), p + ': ' + tab + ' ' + JSON.stringify(CAT));
      ok(CATV.length && CATV.every(fits) && $$('#cat-grid .cat-tile').length === CATV.length, p + ': not its devices: ' + CATV.map(x => x.name));
    }
    showTab('effects'); ok(tab === 'effects' && $('#tab-effects').classList.contains('active'), 'Lighting moved: ' + tab);
    showTab('fans'); ok(tab === 'fans', 'Cooling moved: ' + tab);
    showTab('nosuch'); ok(tab === 'home', 'an unknown page: ' + tab);
    $('#cat-reset').click();
    const was = S.ollama;
    S.ollama = { exe: 0, model: 0, stage: 0 }; MOOD.err = ''; updateAi();
    ok($('#mood-setup').classList.contains('hidden'), 'offer shown before a try');
    MOOD.err = 'noollama'; updateAi();
    ok(!$('#mood-setup').classList.contains('hidden'), 'no offer after a try');
    MOOD.err = ''; S.ollama = { exe: 0, model: 0, stage: 5, pct: 40 }; updateAi();
    ok(!$('#mood-setup').classList.contains('hidden'), 'a download hidden');
    S.ollama = was; updateAi();
  });

  test('every switch and tick box can be reached with Tab, has a name and says if it is on', async () => {
    await fresh();
    showTab('devices');
    const all = [...document.querySelectorAll('.switch input, .check input')];
    ok(all.length > 10, 'only ' + all.length + ' found');
    for (const i of all) {
      const where = i.id || i.dataset.toggle || i.className || i.closest('label').textContent.trim();
      ok(getComputedStyle(i).display !== 'none' && i.tabIndex === 0, where + ' not reachable');
      const name = i.getAttribute('aria-labelledby') ? document.getElementById(i.getAttribute('aria-labelledby'))?.textContent.trim() : i.closest('label').textContent.trim();
      ok(name, where + ' has no name');
      if (i.closest('.switch')) ok(i.getAttribute('role') === 'switch', where + ' not a switch');
    }
    const names = [...document.querySelectorAll('.dev-on')].map(i => document.getElementById(i.getAttribute('aria-labelledby')).textContent);
    ok(S.ext.devs.every(d => names.includes(d.name)), 'device switches not named after them: ' + names);
  });

  test('a fan added on Home is a tile there: it opens the fan in the sheet, and the groups never list it', async () => {
    await fresh();
    showTab('home');
    const f = fanWidgets()[0];
    ok(f && !heroItems().some(it => it.k === 'fan'), 'a fan is on Home before it was added');
    setCfg('ui', 'hero_fans', f.key); setCfg('ui', 'hero_order', f.key); drawHero();   // first: the compact preview shows one row
    ok(heroItems().some(it => it.key === f.key) && !heroItems(true).some(it => it.k === 'fan'), 'the fan tile is missing, or the groups list it');
    [...$$('#hero-keys button')].find(b => b.getAttribute('aria-label') === f.name).click(); await wait(60);
    ok(SHEET.kind === 'fan' && $('#sheet #fan-set') && tab === 'home', 'the fan did not open in the sheet on Home');
    closeSheet(); setCfg('ui', 'hero_fans', ''); setCfg('ui', 'hero_order', '');
  });

  test('the pencil opens the profile in its own panel: the menu closes, Enter keeps a new name, Esc keeps the old one', async () => {
    await fresh();
    showTab('home');   // the profile button lives here: focus comes back to it
    const name = cv('profile.2', 'name', '');
    profMenu(true); $('#prof-list .prof-row[data-id="2"] .prof-ren').click(); await wait(40);
    ok($('#prof-menu').classList.contains('hidden'), 'the menu stayed open');
    ok($('#sheet-body #prof-panel .prof-edit[data-id="2"]') && !$('#sheet').classList.contains('hidden'), 'not in the sheet');
    ok(!$('#prof-list .prof-edit'), 'the editor is still in the menu');
    ok(document.activeElement === $('#prof-panel .prof-name'), 'the name is not focused');
    ok($('#sheet .sheet').getAttribute('aria-labelledby') === 'prof-panel-h' && $('#sheet-page').classList.contains('hidden'), 'the sheet is not named or shows Open page');
    $('#prof-panel .prof-name').value = name + ' x'; key($('#prof-panel .prof-name'), 'Escape'); await wait(60);
    ok(cv('profile.2', 'name', '') === name && $('#sheet').classList.contains('hidden'), 'Esc did not keep the old name and close');
    ok(document.activeElement === $('#prof-btn'), 'focus is on ' + document.activeElement.id);
    profMenu(true); $('#prof-list .prof-row[data-id="2"] .prof-ren').click(); await wait(40);
    $('#prof-panel .prof-name').value = name + ' x'; key($('#prof-panel .prof-name'), 'Enter'); await wait(60);
    ok(cv('profile.2', 'name', '') === name + ' x' && $('#sheet').classList.contains('hidden'), 'Enter did not keep the name and close');
    ok($('#prof-panel').closest('#prof') && !$('#prof-panel .prof-edit'), 'the panel is not back in place and empty');
    setCfg('profile.2', 'name', name); renderProfiles();
  });

  test('this PC on Devices: the light tiles come first, the found hardware folds once haku lights some, what needs a step stays out', async () => {
    await fresh(); showTab('devices');
    const kids = [...$('#tab-devices').children];
    ok(kids.indexOf($('#cat-grid')) < kids.indexOf($('#pc-tools')) && $('#pc-tools .hw-card') && $('#ram-card').closest('#dev-store') && $('#gpu-card').closest('#dev-store'), 'the hardware list is above the light tiles, or a light card left its store');
    const was = S.hw;
    S.hw = { busy: 0, done: 1, items: [{ cat: 'ram', maker: 'G.Skill', name: 'F4', id: '' }, { cat: 'gpu', maker: 'NVIDIA', name: 'RTX 4070', id: '' }, { cat: 'usb', maker: 'Corsair', name: 'Hub', id: '1B1C0C3F' }] };
    const o = S.orgb; S.orgb = { state: 4, ctls: [] };
    updateHw();
    const lit = S.hw.items.map(hwRoute).filter(r => r.cls === 'on').length;
    ok(lit, 'the memory sticks are not lit by haku in the preview');
    ok(!$('#hw-more').classList.contains('hidden') && $$('#hw-rest .found-row').length === 2 && !$('#hw-more').open, 'the rest is not folded');
    ok($$('#hw-list .found-row').length === 1 && $('#hw-list [data-hw]'), 'the row that needs a step is not in sight with its button');
    S.hw = Object.assign({}, S.hw, { done: 0 }); updateHw();
    ok($('#hw-more').classList.contains('hidden') && $$('#hw-list .found-row').length === 3, 'not everything shows before the first look is done');
    S.hw = was; S.orgb = o; updateHw();
  });

  test('memory: the card and the hardware row say who lights each stick, from the core\'s ram_src; a maybe is explained', async () => {
    await fresh(); showTab('devices');
    const keep = { src: STATE.ram_src, own: STATE.ram_own }, it = { cat: 'ram', maker: 'G.Skill', name: 'F4', id: '' };
    const at = async (src, own) => { STATE.ram_src = src; STATE.ram_own = own; emit(STATE); await wait(60); };
    try {
      await at([0, 0], 0);
      ok($('#ram-status').textContent.endsWith(t('ram.src.haku')) && $('#ram-unsure').classList.contains('hidden') && hwRoute(it).cls === 'on', 'haku: ' + $('#ram-status').textContent);
      await at([1, 1], 0);
      ok($('#ram-status').textContent.endsWith(t('ram.src.orgb')) && hwRoute(it).text === t('ram.src.orgb'), 'OpenRGB: ' + $('#ram-status').textContent);
      await at([0, 2], 0);
      const x = $('#ram-status').textContent;
      ok(x.includes(t('ram.stick', 1, t('ram.src.haku'))) && x.includes(t('ram.stick', 2, t('ram.src.unsure'))), 'per stick: ' + x);
      ok(!$('#ram-unsure').classList.contains('hidden') && hwRoute(it).cls === 'warn', 'the maybe is not explained');
      await at([0, 0], 1);
      ok($('#ram-status').textContent.endsWith(t('ram.src.other')) && hwRoute(it).cls === 'off', 'given back: ' + $('#ram-status').textContent);
      STATE.ram_src = undefined; await at(undefined, 0);
      ok($('#ram-status').textContent.endsWith(t('ram.src.haku')), 'an older core without ram_src');
    } finally { await at(keep.src, keep.own); }
  });

  test('hardware nothing lights: Ask for support fills the report with the device and the diagnostics, and sends nothing', async () => {
    await fresh(); showTab('devices');
    const was = S.hw, o = S.orgb;
    try {
      S.hw = { busy: 0, done: 1, items: [{ cat: 'usb', maker: 'Lian Li', name: 'Strimer', id: '0CF2:A200' }, { cat: 'board', maker: 'ASRock', name: 'B650', id: '' }] };
      S.orgb = { state: 2, ctls: [] }; updateHw();
      ok(hwRoute(S.hw.items[0]).act === 'ask' && !hwRoute(S.hw.items[1]).act, 'routes: ' + JSON.stringify(S.hw.items.map(hwRoute)));
      const b = $('.hw-card [data-hw="0"]');   // folded under the rest when haku lights something else
      ok(b && b.textContent === t('hw.ask') && !$('.hw-card [data-hw="1"]'), 'the button: ' + (b && b.textContent));
      $('#report-attach').checked = false; sent.length = 0;
      b.click(); await wait(80);
      const x = $('#report-text').value;
      ok(!$('#report-dlg').classList.contains('hidden') && $('#report-attach').checked, 'the report is not open with the diagnostics');
      ok(x.includes('Lian Li Strimer') && x.includes('0CF2:A200') && /\n\[support usb 0CF2:A200\]$/.test(x) && !/hw\.ask/.test(x), 'text: ' + x);
      ok(x.length > 10 && !sent.some(m => m.cmd === 'report'), 'sent on its own: ' + JSON.stringify(sent));
    } finally { closeReport(); $('#report-text').value = ''; S.hw = was; S.orgb = o; updateHw(); }
  });

  test('a graphics card with no LEDs (EVGA RTX 2060 KO, by its subsystem) says it has none, with no Ask for support; another 2060 still asks', async () => {
    await fresh(); showTab('devices');
    const o = S.orgb;
    try {
      S.orgb = { state: 2, ctls: [] };
      const ko = { cat: 'gpu', maker: 'EVGA', name: 'NVIDIA GeForce RTX 2060', id: '10DE:1E89', sub: '3842:2068' };
      const r = hwRoute(ko), other = hwRoute(Object.assign({}, ko, { sub: '3842:2062' })), old = hwRoute(Object.assign({}, ko, { sub: undefined }));
      ok(r.text === t('hw.none') && r.cls === 'off' && !r.act, 'the KO: ' + JSON.stringify(r));
      ok(other.act === 'ask' && old.act === 'ask', 'another model, or a core without sub: ' + JSON.stringify([other, old]));
    } finally { S.orgb = o; }
  });

  test('hardware: a Corsair LCD is haku’s own screen, never asked for; other Corsair devices still go through OpenRGB', async () => {
    await fresh(); showTab('devices');
    const was = S.hw, o = S.orgb, devs = S.ext.devs;
    try {
      const lcd = { cat: 'usb', maker: 'Corsair', name: 'CORSAIR iCUE LINK AIO LCD Screen Module', id: '1B1C:0C4E' }, kb = { cat: 'usb', maker: 'Corsair', name: 'K70', id: '1B1C:1B49' };
      S.hw = { busy: 0, done: 1, items: [lcd, kb] }; S.orgb = { state: 2, ctls: [] }; S.ext.devs = devs.filter(d => d.kind !== 'corsairlcd');
      let r = hwRoute(lcd);
      ok(r.act === 'scan' && r.text === t('hw.haku.add') && hwRoute(kb).act === 'ask', 'not added yet: ' + JSON.stringify([r, hwRoute(kb)]));
      S.ext.devs = devs.concat([{ id: 77, kind: 'corsairlcd', host: '1B1C:0C4E', own: 0, online: 1, enabled: 1 }]);
      r = hwRoute(lcd); ok(r.cls === 'on' && r.text === t('hw.haku') && !r.act, 'added: ' + JSON.stringify(r));
      ok(hwRoute({ cat: 'usb', id: '1B1C:0C42' }).act === 'scan', 'an XC7 on the same PC is its own device');
      // a board's USB light controller: OpenRGB types it motherboard
      const asr = { cat: 'usb', maker: 'ASRock', name: 'LED Controller', id: '26CE:01A2' };
      S.orgb = { state: 2, ctls: [{ i: 0, name: 'ASRock Polychrome USB', type: 0, location: 'HID: x', serial: '' }, { i: 1, name: 'Corsair Vengeance', type: 1, location: 'I2C: x', serial: '' }] };
      r = hwRoute(asr); ok(r.act === 'add' ? r.ctls.length === 1 && r.ctls[0].i === 0 : r.text === t('hw.orgb'), 'ASRock USB: ' + JSON.stringify(r));   // the mock may have it added
      ok(hwRoute(kb).act === 'ask', 'a stick or a board of another maker is not the K70');
    } finally { S.hw = was; S.orgb = o; S.ext.devs = devs; updateHw(); }
  });

  test('hardware: a HyperX haku drives is its own by its whole id; a headset of the same maker is not', async () => {
    await fresh(); showTab('devices');
    const was = S.hw, o = S.orgb, devs = S.ext.devs;
    try {
      const ms = { cat: 'usb', maker: 'HP/HyperX', name: 'HyperX Pulsefire Haste', id: '03F0:0F8F' }, hs = { cat: 'usb', maker: 'HP/HyperX', name: 'HyperX Cloud', id: '03F0:0B92' };
      S.hw = { busy: 0, done: 1, items: [ms, hs] }; S.orgb = { state: 2, ctls: [] }; S.ext.devs = devs.filter(d => d.kind !== 'hyperx');
      let r = hwRoute(ms);
      ok(r.act === 'scan' && r.text === t('hw.haku.add') && hwRoute(hs).act === 'ask', 'not added yet: ' + JSON.stringify([r, hwRoute(hs)]));
      S.ext.devs = devs.concat([{ id: 78, kind: 'hyperx', host: '03F0:0F8F', own: 0, online: 1, enabled: 1 }]);
      r = hwRoute(ms); ok(r.cls === 'on' && r.text === t('hw.haku'), 'added: ' + JSON.stringify(r));
      // not added, but lit through OpenRGB: lit, as a Wooting is
      S.ext.devs = devs.filter(d => d.kind !== 'hyperx').concat([{ id: 79, kind: 'openrgb', title: 'OpenRGB', name: 'HyperX Pulsefire Haste', host: '127.0.0.1', sub: 9, leds: 1, online: 1, enabled: 1 }]);
      S.orgb = { state: 2, ctls: [{ i: 9, name: 'HyperX Pulsefire Haste', type: 6, location: 'HID: x', serial: '' }] };
      r = hwRoute(ms); ok(r.cls === 'on' && r.text === t('hw.orgb') && !r.act, 'added in OpenRGB: ' + JSON.stringify(r));
    } finally { S.hw = was; S.orgb = o; S.ext.devs = devs; updateHw(); }
  });

  test('hardware: a Wooting lit through OpenRGB is lit, not told to be found under Devices', async () => {
    await fresh(); showTab('devices');
    const was = S.hw, o = S.orgb, devs = S.ext.devs;
    try {
      const kb = { cat: 'usb', maker: 'Wooting', name: 'Wooting 60HE v2', id: '31E3:1342' };
      S.hw = { busy: 0, done: 1, items: [kb] }; S.ext.devs = devs.filter(d => d.kind !== 'wooting');
      S.orgb = { state: 2, ctls: [] };
      let r = hwRoute(kb); ok(r.act === 'scan' && r.text === t('hw.haku.add'), 'nowhere yet: ' + JSON.stringify(r));
      S.orgb = { state: 2, ctls: [{ i: 9, name: 'Wooting 60HEv2 zone', type: 5, location: 'HID: x', serial: '' }] };
      r = hwRoute(kb); ok(r.act === 'scan', 'found by OpenRGB, not added there: still haku’s own to add: ' + JSON.stringify(r));
      S.ext.devs = S.ext.devs.concat([{ id: 78, kind: 'openrgb', title: 'OpenRGB', name: 'Wooting 60HEv2', host: '127.0.0.1', sub: 9, leds: 61, online: 1, enabled: 1 }]);
      r = hwRoute(kb); ok(r.cls === 'on' && r.text === t('hw.orgb') && !r.act, 'added in OpenRGB: ' + JSON.stringify(r));
      S.ext.devs = S.ext.devs.concat([{ id: 79, kind: 'wooting', title: 'Wooting 60HE v2', host: '31E3:1342', own: 0, online: 1, enabled: 1 }]);
      r = hwRoute(kb); ok(r.cls === 'on' && r.text === t('hw.haku'), 'haku’s own driver first: ' + JSON.stringify(r));
    } finally { S.hw = was; S.orgb = o; S.ext.devs = devs; updateHw(); }
  });

  test('hardware: the iCUE LINK hub leads to its control on Cooling, never to a support request (report bee317226e)', async () => {
    await fresh(); showTab('devices');
    const was = S.hw, devs = S.ext.devs, ctl = cv('link', 'ctl', '0'), hub = { cat: 'usb', maker: 'Corsair', name: 'iCUE LINK System Hub', id: '1B1C:0C3F' };
    try {
      setCfg('link', 'ctl', '0'); S.ext.devs = devs.filter(d => d.kind !== 'icuelink');
      S.hw = { busy: 0, done: 1, items: [hub] }; updateHw();
      let r = hwRoute(hub); ok(r.act === 'lk' && r.text === t('hw.lk.ctl'), 'control off: ' + JSON.stringify(r));
      const b = $('#hw-list [data-hw="0"]');
      ok(b && b.textContent === t('hw.lk.open'), 'button: ' + (b && b.textContent));
      b.click(); await wait(120);
      ok($('#tab-fans').classList.contains('active'), 'Cooling is shown');
      ok(!$('#lk-card').classList.contains('hidden') && $('#lk-ctl'), 'the card with the switch is shown');
      setCfg('link', 'ctl', '1');
      r = hwRoute(hub); ok(r.act === 'scan' && r.text === t('hw.haku.add'), 'control on, LEDs not added: ' + JSON.stringify(r));
      S.ext.devs = devs.concat([{ id: 78, kind: 'icuelink', host: 'hub', own: 0, online: 1, enabled: 1 }]);
      r = hwRoute(hub); ok(r.cls === 'on' && !r.act, 'added: ' + JSON.stringify(r));
    } finally { setCfg('link', 'ctl', ctl); S.hw = was; S.ext.devs = devs; lkAsked = false; updateHw(); updateLink(); }
  });

  test("a board's ARGB connectors: one switch on its card lights each on its own, and the board whole again", async () => {
    await fresh(); showTab('devices');
    const card = () => $('#dev-st-8').closest('.card'), sw = () => card().querySelector('.dev-split'), n0 = S.ext.devs.length;
    const parts = () => S.ext.devs.filter(x => x.kind === 'openrgb' && x.sub >= 1000 && x.sub % 1000 === 4);
    try {
      ok(sw() && !sw().checked && card().querySelector('.dev-zone'), 'the board card has the switch, off, and its connector counts');
      sw().click(); await until(() => parts().length === 2 && sent.some(o => o.cmd === 'orgb_split' && o.id === '8' && o.on === '1'), 'two connector devices');
      await until(() => sw() && sw().checked, 'the switch shown on');
      const [a, b] = parts();
      ok(a.sub === 2004 && b.sub === 3004 && a.enabled && b.enabled && !devById(8).enabled, 'connectors by OpenRGB zone number, the board off: ' + JSON.stringify(parts().map(x => [x.sub, x.enabled])));
      ok($('#dev-st-8').textContent === t('zones.split.st') && !card().querySelector('.dev-zone'), 'the board says why it is off and leaves the counts to the connectors');
      ok($('#dev-st-' + a.id) && !$('#dev-st-' + a.id).closest('.card').querySelector('.dev-split'), 'a connector card is a device of its own, without the switch');
      sw().click(); await until(() => devById(8).enabled && parts().every(x => !x.enabled), 'the board whole again');
      await until(() => sw() && !sw().checked, 'the switch shown off');
      ok(parts().length === 2, 'connectors kept (their settings stay), not added twice');
    } finally { send({ cmd: 'orgb_split', id: '8', on: '0' }); parts().forEach(x => send({ cmd: 'dev_remove', id: String(x.id) })); await until(() => !parts().length && devById(8).enabled && S.ext.devs.length === n0, 'put back'); }
  });

  test('quick colours: the recent palettes stay within one settings line (report ff6f405b4e)', async () => {
    await fresh();
    const was = cv('general', 'recent', '');
    try {
      const long = Array.from({ length: 8 }, (_, i) => Array.from({ length: 4 }, (_, k) => '#' + ((i * 4 + k) * 99991 % 0xffffff).toString(16).padStart(6, '0')).join(','));
      setCfg('general', 'recent', long.slice(1).join(';'));
      rememberPal(long[0], true); await wait(30);
      const v = cv('general', 'recent', '');
      ok(('recent=' + v).length <= 255 && v.startsWith(palStr(parsePal(long[0]))) && v.split(';').length >= 2, v.length + ': ' + v);
    } finally { setCfg('general', 'recent', was); renderQuick(); }
  });

  test('OpenRGB is fetched unasked, once, when something here lights only through it', async () => {
    await fresh();
    const was = S.hw, o = S.orgb, n = () => sent.filter(x => x.cmd === 'orgb_setup').length, n0 = n();
    S.hw = { busy: 0, done: 1, items: [{ cat: 'usb', maker: 'Corsair', name: 'Hub', id: '1B1C0C3F' }] };
    S.orgb = { state: 4, ctls: [], auto: 0, exe: 0, setup: 0 }; updateHw();
    ok(n() === n0, 'not with Auto start off');
    S.orgb = { state: 4, ctls: [], auto: 1, exe: 0, setup: 0 }; updateHw();
    S.orgb = Object.assign({}, S.orgb, { setup: 0 }); updateHw();
    ok(n() === n0 + 1, 'once: ' + (n() - n0));
    S.hw = was; S.orgb = o; orgbFetched = false; updateHw();
  });

  test('OpenRGB: two sticks of one kit share a name, the second is not taken as added with the first', async () => {
    await fresh();
    const o = S.orgb, devs = S.ext.devs, N = 'Corsair Vengeance RGB DDR5';
    const a = { i: 0, name: N, type: 1 }, b = { i: 1, name: N, type: 1 };
    S.orgb = { state: 4, ctls: [a, b] };
    S.ext.devs = [{ id: 91, kind: 'openrgb', host: '127.0.0.1', sub: 0 }]; setCfgLocal('dev.91', 'match', N);
    ok(orgbDev(a) && orgbDev(a).id === 91 && !orgbAdded(b), 'the second stick counts as added with the first');
    S.ext.devs.push({ id: 92, kind: 'openrgb', host: '127.0.0.1', sub: 5 }); setCfgLocal('dev.92', 'match', N);
    ok(orgbDev(b) && orgbDev(b).id === 92, 'a stick whose number moved is not found by its rank');
    delete S.cfg['dev.91']; delete S.cfg['dev.92']; S.ext.devs = devs; S.orgb = o;
  });

  test('iCUE LINK: hidden until found, off until asked, then the PSU with its watts and a warning while iCUE runs', async () => {
    await fresh();
    const K = S.link;
    S.link = { st: 'off', found: 0 }; updateLink();
    ok($('#lk-card').classList.contains('hidden'), 'shown with no hub');
    ok(!$('#link-card') && $('#lk-card').closest('#tab-fans') && $('#lk-card').contains($('#link-on')) && $('#lk-card').contains($('#lk-ctl')), 'the readings and the control are not one card on Cooling');
    S.link = K; updateLink();
    ok(!$('#lk-card').classList.contains('hidden') && !$('#link-on').checked && !$('#link-list').children.length, 'read before it was switched on');
    $('#link-on').click(); await wait(60);
    ok(cv('link', 'on', '') === '1', 'the switch did not reach the settings');
    const rows = [...$('#link-list').children].map(r => r.textContent.replace(/\s+/g, ' '));
    ok(rows.length === 5 && rows[0].includes('25.6'), 'hub + 4 devices: ' + rows.length);
    ok(rows.some(r => r.includes('HX1000i') && r.includes(t('link.w', 157)) && r.includes('12.03 V 10.25 A')), 'the PSU row: ' + rows.join(' | '));
    ok(rows.some(r => r.includes('TITAN 360 AIO') && r.includes('35.2')), 'the AIO row');
    S.link = { st: 'nohub', found: 0 }; updateLink(); updateLk();
    ok(!$('#lk-card').classList.contains('hidden'), 'switched on, the hub gone: the card with the switch went too');
    S.link = Object.assign({}, K, { st: 'app', app: 'iCUE.exe' }); updateLink();
    ok($('#link-status').textContent === t('link.st.app', 'iCUE.exe') && !$('#link-list').children.length, 'no warning or stale rows while iCUE runs');
    setCfg('link', 'on', '0'); S.link = K; updateLink();
  });

  test('programs in the way: running is only possible; Leave, Close, End with a warning; Each time not for cooling', async () => {
    await fresh();
    const rows = () => [...$('#cf-list').children], row = id => rows().find(r => r.dataset.id === id), btn = (id, a) => row(id).querySelector(`[data-act="${a}"]`);
    ok(!$('#cf-card').classList.contains('hidden') && rows().length === 3 && $('#cf-status').textContent === t('cf.st.run', 2), 'card, rows or status');
    const arm = row('armoury').textContent;
    ok(arm.includes(t('cf.run')) && arm.includes(t('cf.cool')) && !arm.includes(t('cf.dev.held')), 'a running one claimed as certain: ' + arm);
    ok(btn('armoury', 'close') && btn('armoury', 'end') && btn('armoury', 'leave') && !btn('icue', 'close') && btn('icue', 'del'), 'actions only on the running ones, Remove on the installed');
    ok(btn('armoury', 'auto').disabled && btn('icue', 'auto').disabled && !btn('asrock', 'auto').disabled, 'Each time offered for a cooling program');
    btn('asrock', 'auto').click(); await wait(20);
    ok(cv('conflicts', 'stop', '') === 'asrock' && btn('asrock', 'auto').checked, 'Each time did not reach the settings');
    setCfg('conflicts', 'stop', 'icue,armoury,asrock'); updateConflicts();
    ok(row('icue').textContent.includes(t('cf.auto.paused')) && !btn('icue', 'auto').checked, 'an old rule on a cooling program not shown as paused');
    btn('armoury', 'leave').click(); await wait(20);
    ok(cv('conflicts', 'leave', '') === 'armoury' && cv('conflicts', 'stop', '') === 'icue,asrock', 'Leave did not keep it off the rule: ' + cv('conflicts', 'stop', ''));
    ok(row('armoury').textContent.includes(t('cf.left')) && !btn('armoury', 'close') && btn('armoury', 'unleave'), 'left to it, yet still offered to close');
    btn('armoury', 'unleave').click(); await wait(20);
    ok(cv('conflicts', 'leave', '') === '' && btn('armoury', 'close'), 'Undo');
    setCfg('conflicts', 'stop', '');
    // Close asks; this one only hides in the tray, and the row says so instead of claiming it closed
    btn('asrock', 'close').click(); await wait(60);
    ok(row('asrock').textContent.includes(t('cf.busy')) && !btn('asrock', 'close'), 'no Closing state');
    await wait(700);
    ok(row('asrock').textContent.includes(t('cf.fail.soft')) && btn('asrock', 'end'), 'a program left in the tray shown as closed');
    // End: nothing without a yes; the cooling one's warning says the fans are not taken over
    const conf = window.confirm; let asked = '';
    window.confirm = m => (asked = m, false);
    sent.length = 0; btn('armoury', 'end').click();
    ok(!sent.some(o => o.cmd === 'cf_end') && asked.includes(t('cf.end.q', 'ASUS Armoury Crate / Aura')) && asked.includes(t('cf.end.cool')), 'End went ahead or did not warn: ' + asked);
    window.confirm = m => (asked = m, true);
    btn('asrock', 'end').click(); await wait(20);
    window.confirm = conf;
    ok(sent.some(o => o.cmd === 'cf_end' && o.id === 'asrock') && !asked.includes(t('cf.end.cool')), 'End not sent, or the cooling warning on a lights-only program');
    await wait(700);
    ok(row('asrock').textContent.includes(t('cf.inst')) && $('#cf-status').textContent === t('cf.st.run', 1), 'not ended after the core said so');
    const a = S.cf; S.cf = { busy: '', a: [] }; updateConflicts();
    ok($('#cf-card').classList.contains('hidden'), 'shown with nothing in the way');
    S.cf = a; updateConflicts();
  });

  test('programs in the way: a refused device is confirmed, its program named only while it runs; a stranger is left alone', async () => {
    await fresh();
    const cf = S.cf, ll = S.ll, devs = S.ext.devs;
    const lc = { id: 'lianli', name: 'Lian Li L-Connect', w: 'fans', cool: 1, run: 0, inst: 1, bad: 0, fail: 0 };
    const kn = { id: 'tryx', name: 'TRYX KANALI', w: 'cooler', cool: 1, run: 0, inst: 0, bad: 1, fail: 0 };
    S.cf = { busy: '', a: cf.a.concat(lc, kn) }; S.ll = { st: 'busy', err: 5, g: [] };
    updateConflicts(); updateLL();
    const row = id => [...$('#cf-list').children].find(r => r.dataset.id === id), st = () => $('#ll-status').textContent;
    ok(st() === t('ll.st.busy', 5) + ' · ' + t('cf.why.unk') && !/L-Connect/.test(st()), 'the refusal pinned on a program not running: ' + st());
    ok(row('lianli').textContent.includes(t('cf.dev.held')), 'the refused device not under its program');
    lc.run = 1; updateLL();
    ok(st().includes(t('cf.why.run', 'Lian Li L-Connect')), 'a running L-Connect not named as the likely one: ' + st());
    ok(row('tryx').textContent.includes(t('cf.bad')) && !row('tryx').querySelector('[data-act="close"],[data-act="end"],[data-act="leave"]'), 'a stranger with its name offered to close');
    const d = { i: 77, kind: 'tryx', name: 'TRYX PANORAMA', enabled: 1, online: 0, own: 0, pro: 0, info: 'COM5 busy' };
    ok(devStatus(d) === t('tx.busy') + ' · ' + t('cf.why.unk'), 'TRYX busy: ' + devStatus(d));
    kn.run = 1; kn.bad = 0;
    ok(devStatus(d) === t('tx.busy') + ' · ' + t('cf.why.run', 'TRYX KANALI'), 'TRYX busy with KANALI running: ' + devStatus(d));
    S.ext.devs = devs.concat(d); updateConflicts();
    ok(row('tryx').textContent.includes(t('cf.dev.held')), 'the busy screen not under KANALI');
    S.cf = cf; S.ll = ll; S.ext.devs = devs; updateConflicts(); updateLL();
  });

  test('reconnect: waits grow and say so, Retry now starts over; a device given back to its own lighting is not retried', async () => {
    await fresh();
    const d = S.ext.devs.find(x => x.id === 10);
    Object.assign(d, { online: 0, fails: 4 }); buildDevices(); updateDevices();
    const card = () => $('#dev-st-10').closest('.card'), rt = () => card().querySelector('.dev-retry');
    ok($('#dev-st-10').textContent.includes(t('dev.waits')) && !rt().hidden, 'a device failing again and again: no Retry now or no word that it waits longer');
    d.fails = 1; updateDevices();
    ok(!$('#dev-st-10').textContent.includes(t('dev.waits')) && !rt().hidden, 'one failure already called a long wait');
    d.own = 1; updateDevices();
    ok(rt().hidden && !$('#dev-st-10').textContent.includes(t('dev.waits')), 'a device left to its own lighting offered a retry');
    d.own = 0; updateDevices();
    sent.length = 0; rt().click();
    ok(sent.some(o => o.cmd === 'dev_retry') && rt().disabled, 'Retry now not sent, or clickable again at once');
    await wait(150);
    ok(rt().hidden && S.ext.devs.find(x => x.id === 10).online, 'back online, yet Retry now still shown');
  });

  test('path: one device seen directly and through OpenRGB, the user picks which lights it, the other lets go; kept on restart', async () => {
    await fresh();
    STATE.ext.kinds.push({ kind: 'aura', title: 'ASUS Aura (board)', per_led: 1 });
    STATE.ext.devs.push({ id: 14, kind: 'aura', title: 'ASUS Aura (board)', name: 'ASUS board LEDs', host: 'USB', sub: 0, leds: 8, per_led: 1, online: 1, enabled: 1, type: 'board', info: 'ASUS Aura · motherboard · USB' });
    emit(STATE); await wait(80);
    const sel = id => $('#dev-st-' + id).closest('.card').querySelector('.dev-path'), st = id => $('#dev-st-' + id).textContent;
    const pick = async v => { sent.length = 0; sel(8).value = v; sel(8).dispatchEvent(new Event('change', { bubbles: true })); await wait(120); };
    ok(sel(8) && sel(8).value === '' && [...sel(8).options].some(o => o.value === 'orgb:14'), 'the board through OpenRGB not offered as the ASUS board');
    ok(!sel(7), 'Corsair memory offered as an ASUS device');
    await pick('orgb:14');
    const sets = sent.filter(o => o.cmd === 'set' && o.s === 'dev.8').map(o => o.k);
    ok(sets.indexOf('path') >= 0 && sets.indexOf('path') < sets.indexOf('same'), 'the pair sent before its path: ' + sets);
    ok(devById(14).held && !devById(8).held && st(14).includes(t('path.st.orgb', 'B550-F')), 'the direct one still lights it, or says nothing: ' + st(14));
    ok(!devWaits(devById(14)) && $('#dev-st-14').closest('.card').querySelector('.dev-retry').hidden, 'a device let go on purpose waits for a retry');
    ok(!sel(6) || ![...sel(6).options].some(o => o.value.endsWith(':14')), 'a device already paired offered to another card');
    // the path taken does not answer: the card says so, it does not claim it is lit
    devById(8).online = 0; updateDevices();
    ok(st(14).includes(t('dev.offline.ctl')), 'a failed handover shown as working: ' + st(14));
    // restart: the core reads the pair from the settings again
    STATE.ext.devs.forEach(d => { d.same = d.held = 0; }); window.chrome.webview.postMessage(JSON.stringify({ cmd: 'hello' })); await wait(120);
    ok(devById(14).held && sel(8).value === 'orgb:14', 'the choice lost on restart');
    await pick('direct:14');
    ok(devById(8).held && !devById(14).held && st(8).includes(t('path.st.direct', 'ASUS board LEDs')), 'OpenRGB still lights it: ' + st(8));
    await pick('');
    ok(!devById(8).held && !devById(14).held && !devById(14).same && sel(8).value === '', 'Not the same device left one of them let go');
    STATE.ext.devs.pop(); STATE.ext.kinds.pop(); delete STATE.cfg['dev.8']; emit(STATE); await wait(80);
  });

  test('OpenRGB: the card says what a controller takes, or why it is not lit; a connector of a board added whole says the board lights it', async () => {
    await fresh();
    const d = devById(2), info = d.info, st = id => $('#dev-st-' + id).textContent;
    d.cap = 1; updateDevices();
    ok(st(2).includes(t('drive.1')), 'haku through Direct not said: ' + st(2));
    d.cap = 3; updateDevices();
    ok(st(2).includes(t('drive.3')), 'steady colour only not said: ' + st(2));
    d.cap = 5; d.online = 0; updateDevices();
    ok(st(2) === t('cap.5'), 'a mode that did not switch not said: ' + st(2));
    d.cap = 4; d.info = 'OpenRGB · Keyboard · steady colour for the whole board only'; updateDevices();
    ok(st(2) === t('cap.4b'), 'a connector of a steady-colour board not told to add the board: ' + st(2));
    d.cap = 0; d.online = 1; d.info = info;
    STATE.ext.devs.push({ id: 15, kind: 'openrgb', title: 'OpenRGB', name: 'B550-F header 2', host: '127.0.0.1', sub: 2004, leds: 10, per_led: 1, online: 0, enabled: 1, covered: 8, type: 'strip', info: '' });
    emit(STATE); await wait(80);
    ok(st(15) === t('orgb.covered', 'B550-F') && !devWaits(devById(15)), 'a covered connector shown as not reachable: ' + st(15));
    STATE.ext.devs.pop(); emit(STATE); await wait(80);
  });

  test('about: the components list credits OpenRGB as a separate program, with its licence and sources', async () => {
    await fresh(); showTab('settings');
    const c = $('#comp'); c.open = true; await wait(30);
    const tx = $('#comp-list').textContent;
    ok(tx.includes(t('orgb.credit')) && tx.includes('GPL-2.0') && tx.includes('codeberg.org/OpenRGB/OpenRGB'), 'OpenRGB not credited: ' + tx.slice(0, 120));
    ok(['en', 'ru', 'fr'].every(l => STR[l]['orgb.credit'] && STR[l]['comp.orgb'] && STR[l]['path.note']), 'a language misses the new texts');
    c.open = false;
  });

  test('the offline list: the chip is a button, each name opens its device card, Esc goes back to the chip', async () => {
    await fresh();
    showTab('home'); updateChips();
    const c = $('#chips .chip.has-off');
    ok(c && c.tagName === 'BUTTON', 'no offline chip, or not a button');
    c.focus(); c.click(); await wait(20);
    const row = $('#chip-pop .off-row');
    ok(!$('#chip-pop').classList.contains('hidden') && document.activeElement === row, 'the list is not open with focus in it');
    key(row, 'Escape'); await wait(20);
    ok($('#chip-pop').classList.contains('hidden') && document.activeElement === $('#chips .chip.has-off'), 'Esc did not go back to the chip');
    $('#chips .chip.has-off').click(); await wait(20);
    const h = JSON.parse($('#chip-pop .off-row').dataset.h);
    $('#chip-pop .off-row').click(); await wait(60);
    ok(!$('#sheet').classList.contains('hidden') && $('#sheet-body .card') && SHEET.kind === h.k, 'the name did not open its card');
    closeSheet(); await wait(20);
  });

  test('simpler: General holds the app, its look and the files; Help is the header ? button and in Ctrl+K; the profile form says profile', async () => {
    await fresh();
    try {
      showTab('settings'); setCat('app');
      const cat = q => $(q).closest('[data-cat]').dataset.cat;
      ok(cat('#lang') === 'app' && cat('#theme') === 'app' && cat('#data-card [data-open="ini"]') === 'app', 'General does not hold the look and the files');
      ok($$('#set-cats button').map(b => b.dataset.v).join() === 'app,control,integr,about' && $('#set-cats [data-v="app"]').textContent === t('set.c.general'), 'the tabs: ' + $$('#set-cats button').map(b => b.dataset.v));
      for (const old of ['look', 'data']) { setCat(old); ok($('#set-cats [data-v="app"]').classList.contains('on') && !$('#theme').closest('.cat-off'), 'an old category does not land on General: ' + old); }
      ok(!$('#nav [data-tab="help"]'), 'Help is still in the nav');
      const hb = $('#help-btn');
      ok(hb.getAttribute('aria-label') === t('nav.help') && hb.title === t('nav.help'), 'the ? button has no name');
      hb.click(); await wait(20);
      ok(tab === 'help' && $('#tab-help').classList.contains('active') && hb.classList.contains('on') && hb.getAttribute('aria-current') === 'page', 'the ? button did not open Help');
      ok($('#nav').style.getPropertyValue('--nh') === '0px' && !$('#nav button.active'), 'a nav page still marked on Help');
      showTab('home'); ok(!hb.classList.contains('on') && !hb.hasAttribute('aria-current'), 'the ? button stays on');
      cmdkOpen(); $('#cmdk-q').value = t('nav.help'); cmdkFilter();
      ok(CMDK.shown.some(x => x.id === 'p-help'), 'Ctrl+K does not find Help: ' + CMDK.shown.map(x => x.id));
      cmdkRun(CMDK.shown.findIndex(x => x.id === 'p-help')); ok(tab === 'help', 'Ctrl+K did not open Help');
      ok($('#prof-new [type="submit"] span').dataset.i18n === 'prof.save', 'the profile form says preset');
    } finally { cmdkClose(); showTab('home'); setCat('app'); }
  });

  test('the theme code is folded behind a small Code button', async () => {
    await fresh();
    showTab('settings'); setCat('app');
    ok($('#code').classList.contains('hidden') && !$('#code-open').classList.contains('hidden'), 'the code field shows by itself');
    $('#code-open').click();
    ok(!$('#code').classList.contains('hidden') && document.activeElement === $('#code-in') && $('#code-open').classList.contains('hidden'), 'Code did not open the field');
    key($('#code-in'), 'Escape'); await wait(20);
    ok($('#code').classList.contains('hidden') && document.activeElement === $('#code-open'), 'Esc did not fold it back');
    showTab('effects');
  });

  test('a phone opens the effect settings in the sheet: the same card, kept up to date, back in place on close', async () => {
    await fresh();
    showTab('effects'); $('#fx-tune').style.display = 'flex'; // shown on phones only: shown here so focus has a place to come back to
    $('#fx-tune').focus(); $('#fx-tune').click(); await wait(80);
    ok($('#sheet-body .fx-side') && !$('#sheet').classList.contains('hidden'), 'not in the sheet');
    ok($$('#fx-name').length === 1, 'the settings card is there twice');
    ok($('#sheet-page').classList.contains('hidden'), 'Open page shown for the page already open');
    const was = S.effect; S.effect = was === 'wave' ? 'flow' : 'wave'; renderEffectSide();
    ok($('#sheet-body #fx-name').textContent === fxName(S.effect) && $('#fx-tune-name').textContent === fxName(S.effect), 'not updated');
    key(document.body, 'Escape'); await wait(60);
    ok($('#sheet').classList.contains('hidden') && $('.fx-layout > .fx-side'), 'not back in place');
    ok(document.activeElement === $('#fx-tune'), 'focus is on ' + document.activeElement.id);
    S.effect = was; renderEffectSide(); $('#fx-tune').style.display = '';
  });

  test('a setting changed while a device is unreachable says it is saved, only while that is true', async () => {
    await fresh();
    const d = S.ext.devs.find(x => x.id === 3), w = S.ext.devs.find(x => x.id === 1), ck = $('#dev-chk-3');
    const set = (id, v) => { const s = $(`#dev-chk-${id}`).closest('.card').querySelector('.dev-type'); s.value = v; s.dispatchEvent(new Event('change', { bubbles: true })); };
    set(1, 'tv'); ok($('#dev-chk-1').textContent === '', 'an online device says saved for later');
    set(3, 'lamp'); ok(ck.textContent === t('dev.saved'), 'no note: ' + ck.textContent);
    d.enabled = 0; updateDevices(); ok(ck.textContent === '', 'a switched-off device would not apply it');
    d.enabled = 1; d.online = 1; updateDevices(); ok(ck.textContent === '', 'still shown once online');
    d.online = 0; updateDevices(); ok(ck.textContent === '', 'came back after it applied');
    setCfg('dev.1', 'type', 'auto'); setCfg('dev.3', 'type', 'auto'); w.online = 1;
  });

  // fans: the browser has no core, so nothing here reaches a QUADRO; the mock stands in for what fans.c reports
  const fanEmit = async () => { bridge.postMessage(JSON.stringify({ cmd: 'get' })); await wait(120); };
  const fanReset = async () => {
    const F = STATE.fans; Object.assign(F, { link: 1, age: 400, rfail: 0, wd: [0, 0], log: [] });
    F.f.forEach(f => Object.assign(f, { em: '', own: 0, want: -1, out: -1, ok: 1, err: '' }));
    Object.keys(STATE.cfg.fans || {}).forEach(k => { STATE.cfg.fans[k] = ''; });
    if (SHEET.kind === 'fan') closeSheet();
    FAN.draft = null; FAN.open = null; FAN.fold = {};
    await fanEmit(); showTab('fans'); FAN.back = 0; FAN.sig = ''; updateFans();
  };
  const fanSheetOf = async i => { $(`#fan-panel [data-f="${i}"]`).click(); await wait(120); };

  test('fans: a card looks like its fan: picked in its settings, shared by a group, a pump its own; iCUE LINK and Lian Li on their own', async () => {
    await fresh(); await fanReset();
    const ic = i => $(`#fan-panel [data-f="${i}"] .fanic`), lit = el => el.querySelectorAll('.fi-lit > *').length, look = el => el.dataset.look;
    ok(ic(0) && look(ic(0)) === '', 'a plain fan by default (its picture)');
    ok(ic(0).classList.contains('on') && !ic(2).classList.contains('on'), 'lit and turning while it runs, still when stopped');
    await fanSheetOf(0);
    ok($$('#fs-look button').length === 6 && $('#fs-look [data-v=""]').classList.contains('on'), 'the picker');
    $('#fs-look [data-v="inf"]').click(); await wait(60);
    ok(STATE.cfg.fans.fan1_look === 'inf' && look(ic(0)) === 'inf' && $('#fs-look [data-v="inf"]').getAttribute('aria-pressed') === 'true', 'picked: ' + STATE.cfg.fans.fan1_look);
    $('#fs-kind [data-v="pump"]').click(); await wait(60);
    ok($('#fs-look-f').classList.contains('hidden') && ic(0).innerHTML.includes(PUMP_BLADE) && !ic(0).querySelector('.fi-bl'), 'a pump: its block and impeller, no picker');
    setCfg('fans', 'fan1_kind', ''); setCfg('fans', 'g1_name', 'Front'); setCfg('fans', 'g1', '1,2'); setCfg('fans', 'fan2_look', 'inf'); FAN.sig = ''; updateFans();
    ok(look($('#fan-panel [data-g="1"] .fanic')) === 'inf', 'a group of the same look shows it');
    setCfg('fans', 'fan2_look', 'sl'); FAN.sig = ''; updateFans();
    ok(look($('#fan-panel [data-g="1"] .fanic')) === '', 'a mixed group shows a plain one');
    updateLL(); const ll = $$('#ll-list .found-row');
    ok(ll.length === 3 && ll.every(r => look(r.querySelector('.fanic')) === 'sl'), 'Lian Li groups: lit edges');
    // lianli.c's give-up after 10 asks: the group says its board ARGB sync would not go off, or back on
    const g0 = S.ll.g[0], sm = () => $('#ll-list .found-row small').textContent;
    ok(!sm().includes(t('ll.sync.1')) && !sm().includes(t('ll.sync.2')), 'a group that synced as asked says nothing: ' + sm());
    g0.sync = 1; updateLL(); ok(sm().includes(t('ll.sync.1')), 'sync would not go off: ' + sm());
    g0.sync = 2; updateLL(); ok(sm().includes(t('ll.sync.2')) && !sm().includes(t('ll.sync.1')), 'sync would not go back on: ' + sm());
    delete g0.sync; updateLL(); ok(!sm().includes(t('ll.sync.2')), 'the note goes with it: ' + sm());
    await fanReset();
  });

  test('fans: a Lian Li group that lost its pairing: Pair binds it, a failure says why', async () => {
    await fresh(); await fanReset();
    const row = mac => [...$$('#ll-list .found-row')].find(r => r.textContent.includes(mac)), mac = '41:c9:ef:62:32:e1', g = () => STATE.ll.g.find(x => x.mac === mac);
    const snap = { ...g() }; updateLL();
    ok(row(mac).textContent.includes(t('ll.free')) && !row(mac).textContent.includes(t('ll.other')) && !row(mac).querySelector('select'), 'says lost, no speed: ' + row(mac).textContent);
    ok(!row('3a:10:c4:22:9e:05').querySelector('[data-bind]') && !row('7c:9c:06:f5:17:e1').querySelector('[data-bind]'), 'Pair only on the lost one');
    window.mockBindFail = 'no'; row(mac).querySelector('[data-bind]').click(); await wait(20);
    ok(sent.some(o => o.cmd === 'll_bind' && o.mac === mac), 'Pair sent nothing');
    ok(row(mac).textContent.includes(t('ll.bd.run')) && !row(mac).querySelector('[data-bind]'), 'while it runs: ' + row(mac).textContent);
    await wait(400);
    ok(row(mac).textContent.includes(t('ll.bd.no')) && row(mac).querySelector('[data-bind]'), 'failed: why, and Pair again: ' + row(mac).textContent);
    delete window.mockBindFail; row(mac).querySelector('[data-bind]').click(); await wait(400);
    ok(row(mac).querySelector('select') && !row(mac).querySelector('[data-bind]') && !row(mac).textContent.includes(t('ll.free')) && !row(mac).textContent.includes(t('ll.bd.no')), 'bound: a speed, nothing else: ' + row(mac).textContent);
    STATE.ll.g[STATE.ll.g.indexOf(g())] = snap; delete STATE.ll.bd;
    await fanReset();
  });

  test('fans: a lost link keeps the page and says so; the readings show as old', async () => {
    await fresh(); await fanReset();
    STATE.fans.link = 0; STATE.fans.age = 12000; await fanEmit();
    ok(fansOn(), 'the tab went away');
    ok($('#fans-status').textContent === t('fans.nolink', 12), 'status: ' + $('#fans-status').textContent);
    ok($('#fan-panel').classList.contains('stale') && $$('#fan-panel [data-live-f]').length === 4, 'the tiles are gone or not marked old');
    ok($('#fan-panel [data-live-f]').textContent.includes(t('fans.st.stale')), 'a tile does not say the reading is old');
    await fanReset();
  });

  test('fans: a picked mode is not shown as done until the QUADRO confirms it; the emergency reason shows', async () => {
    await fresh(); await fanReset(); await fanSheetOf(0);
    $('#fs-mode [data-v="fix"]').click();
    const row = () => $('#fan-panel [data-live-f="0"]').textContent;
    ok(row().includes(t('fans.st.pend')) && !row().includes(t('fans.st.ok')), 'before the core answers: ' + row());
    await fanEmit(); ok(row().includes(t('fans.st.ok')), 'after the read-back: ' + row());
    STATE.fans.f[0].ok = 0; await fanEmit(); ok(row().includes(t('fans.st.unconf')), 'not kept: ' + row());
    STATE.fans.f[0].ok = -1; await fanEmit(); ok(row().includes(t('fans.st.fail')), 'write failed: ' + row());
    STATE.fans.f[0].em = 'nosensor'; await fanEmit(); ok(row().includes(t('fans.em.nosensor')), 'emergency: ' + row());
    await fanReset();
  });

  test('fans: iCUE LINK control is off until switched on; then its fan and pump are haku’s, a pump never under 50; off gives the hub back', async () => {
    await fresh(); await fanReset();
    const st = () => $('#lk-status').textContent, row = i => $(`#fan-panel [data-live-f="${i}"]`);
    ok(!$('#lk-card').classList.contains('hidden') && !$('#lk-ctl').checked && st() === t('lk.st.off') && !row(11), 'before: ' + st());
    $('#lk-ctl').click(); await wait(60);
    ok(cv('link', 'ctl', '') === '1' && $('#link-on').disabled && st() === t('lk.st.wait'), 'taking: ' + st());
    await wait(400); FAN.sig = ''; updateFans();
    ok(st().startsWith(t('lk.st.held')) && st().includes(t('lk.st.noleds')), 'held, no lights with the LCD cap: ' + st());
    const was = STATE.link.st; STATE.link.st = 'stuck'; await fanEmit(); FAN.sig = ''; updateFans();   // link.c gave_up
    ok(st() === t('link.st.stuck') && t('link.st.stuck') !== 'link.st.stuck', 'left alone after two tries: ' + st());
    STATE.link.st = was; await fanEmit(); FAN.sig = ''; updateFans();
    ok(fanName(11) === t('fans.lch') + ' 1' && fanName(30) === t('fans.lpump') + ' 20' && fanMin(30) === 50 && fanMin(11) === 20, 'names or floors: ' + fanName(11) + ' / ' + fanName(30));
    ok(row(11) && row(30) && row(11).textContent.includes(t('fans.lk.def')), 'the LINK tiles: ' + (row(11) || {}).textContent);
    await fanSheetOf(30);
    ok($('#fs-mode [data-v=""]').textContent === t('fans.asis.lk') && $('#fs-del-note').textContent === t('fans.remove.note.lk'), 'the sheet speaks of the hub');
    setCfg('fans', 'fan31_pct', '30'); $('#fs-mode [data-v="fix"]').click(); await fanEmit();
    ok(+$('#fs-pct').min === 50 && +$('#fs-pct').value === 50, 'the pump slider goes under 50: ' + $('#fs-pct').min + ' ' + $('#fs-pct').value);
    ok(row(30).textContent.includes(t('fans.lk.sent')), 'a set pump: ' + row(30).textContent);
    // hot coolant: what was sent (100), never the QUADRO's “confirmed”
    Object.assign(STATE.fans.f[30], { em: 'coolant', want: 50, out: 100 }); await fanEmit();
    ok(JSON.stringify(fanState(30)) === JSON.stringify([t('fans.em.coolant') + '. ' + t('fans.lk.em', 100), 'bad']), 'hot coolant on the hub: ' + fanState(30));
    STATE.fans.f[30].em = '';
    closeSheet();
    $('#lk-ctl').click(); await wait(400); FAN.sig = ''; updateFans();
    ok(cv('link', 'ctl', '') === '0' && !$('#link-on').disabled && st() === t('lk.st.off') && !row(11) && STATE.fans.f.length === 4, 'given back: ' + st());
    await fanReset();
  });

  test('fans: a curve that does not read is flagged; typed point values stay between the neighbours and 20..100', async () => {
    await fresh(); await fanReset();
    setCfg('fans', 'fan1', 'curve'); setCfg('fans', 'fan1_curve', '50:40,30:60'); await fanEmit(); await fanSheetOf(0);
    ok(!$('#fs-bad').classList.contains('hidden'), 'no warning for a curve going backwards');
    ok(!fanParse('50:40,30:60') && !fanParse('30:40') && !fanParse('30:40,50:101') && !fanParse('30:40,a:50') && fanParse('30:30,50:45'), 'fanParse');
    setCfg('fans', 'fan1_curve', '30:30,50:45,70:75,85:100'); FAN.draft = null; updateFans();
    ok($('#fs-bad').classList.contains('hidden'), 'the warning stays on a good curve');
    FAN.sel = 1; updateFans();
    const x = $('#fs-pt-x'), y = $('#fs-pt-y');
    x.value = '999'; x.dispatchEvent(new Event('change')); y.value = '5'; y.dispatchEvent(new Event('change')); await wait(400);
    ok(cv('fans', 'fan1_curve', '') === '30:30,50:45,70:75,85:100', 'an edit reached the core before Apply: ' + cv('fans', 'fan1_curve', ''));
    ok(fanSer(FAN.draft.pts) === '30:30,69:20,70:75,85:100' && !$('#fs-draft').classList.contains('hidden'), 'the draft: ' + fanSer(FAN.draft.pts));
    $('#fs-apply').click(); await wait(60);
    ok(cv('fans', 'fan1_curve', '') === '30:30,69:20,70:75,85:100' && $('#fs-draft').classList.contains('hidden'), 'saved: ' + cv('fans', 'fan1_curve', ''));
    x.value = ''; x.dispatchEvent(new Event('change'));
    ok(x.value === '69', 'an empty field did not come back: ' + x.value);
    // the keyboard: right goes to the next point, up adds five
    const c = $('#fs-cv'); c.focus(); key(c, 'ArrowRight'); key(c, 'ArrowUp'); await wait(400);
    $('#fs-apply').click(); await wait(60);
    ok(cv('fans', 'fan1_curve', '') === '30:30,69:20,70:80,85:100', 'keys: ' + cv('fans', 'fan1_curve', ''));
    // another kind of source starts from its own default; the GPU curve waits for the GPU
    $('#fs-src [data-v="t1"]').click();
    ok(cv('fans', 'fan1_src', 'gpu') === 'gpu', 'a source change went out before Apply');
    $('#fs-apply').click(); await wait(60);
    ok(cv('fans', 'fan1_src', '') === 't1' && cv('fans', 'fan1_curve_gpu', '') === '30:30,69:20,70:80,85:100' && cv('fans', 'fan1_curve', '') === fanScale('t1').def,
      'the GPU curve went to the water sensor: ' + cv('fans', 'fan1_curve', '') + ' / ' + cv('fans', 'fan1_curve_gpu', ''));
    ok($('#fs-src [data-v="t1"]').textContent.includes('31'), 'the source shows no temperature: ' + $('#fs-src [data-v="t1"]').textContent);
    $('#fs-src [data-v="gpu"]').click();
    ok(fanSer(FAN.draft.pts) === '30:30,69:20,70:80,85:100', 'back on the GPU, its curve is gone: ' + fanSer(FAN.draft.pts));
    // Cancel sends nothing; the reading keeps coming and leaves the draft and the focus alone
    key(c, 'ArrowUp'); const d = fanSer(FAN.draft.pts); c.focus(); await fanEmit(); await fanEmit();
    ok(fanSer(FAN.draft.pts) === d && document.activeElement === c, 'a reading reset the draft or the focus');
    const n = sent.length; $('#fs-cancel').click(); await wait(60);
    ok(sent.length === n && cv('fans', 'fan1_src', '') === 't1' && !fanDirty(FAN.draft), 'Cancel sent ' + (sent.length - n));
    // Reset puts the source's default into the draft, to be applied like any edit
    $('#fs-reset').click();
    ok(fanSer(FAN.draft.pts) === fanSer(fanParse(fanScale('t1').def)), 'reset: ' + fanSer(FAN.draft.pts));
    await fanReset();
  });

  test('fans: the chart is what fans.c sets: the curve first, then the floor', async () => {
    await fresh(); await fanReset();
    const p = fanParse('20:20,40:100');
    ok(fanOut(p, 30, 50) === 60 && fanOut(p, 22, 50) === 50 && fanOut(p, 40, 50) === 100 && fanAt(p, 30) === 60, 'fanOut: ' + fanOut(p, 30, 50));
    // a group whose fans have different floors draws one applied line per floor
    setCfg('fans', 'g1_name', 'Front'); setCfg('fans', 'g1', '1,3'); setCfg('fans', 'fan1', 'curve'); setCfg('fans', 'fan3', 'curve');
    setCfg('fans', 'fan1_min', '50'); setCfg('fans', 'fan3_min', '35'); await fanEmit();
    $('#fan-panel [data-g="1"] .fan-hd').click(); await wait(120);
    ok(FAN.open.g === 1 && FAN.open.i == null && !$('#fs-ctl').classList.contains('hidden'), 'the group did not open');
    await fanReset();
  });

  test('fans: the originals could not be saved, or the temperature went and the write failed: each says so', async () => {
    await fresh(); await fanReset();
    setCfg('fans', 'fan1', 'fix'); Object.assign(STATE.fans.f[0], { own: 0, ok: -1, err: 'save', want: -1, out: -1 }); await fanEmit();
    const row = () => $('#fan-panel [data-live-f="0"]').textContent;
    ok(row().includes(t('fans.st.save')) && !row().includes(t('fans.st.ok')), 'save failed: ' + row());
    Object.assign(STATE.fans.f[0], { own: 1, ok: -1, err: 'write', em: 'nosensor', want: 100 }); await fanEmit();
    ok(row().includes(t('fans.em.nosensor')) && row().includes(t('fans.em.fail', 100)) && row().includes(t('fans.err.write')) && !row().includes(t('fans.em.ok', 100)), 'emergency: ' + row());
    Object.assign(STATE.fans.f[0], { ok: 1, err: '' }); await fanEmit();
    ok(row().includes(t('fans.em.ok', 100)), 'emergency confirmed: ' + row());
    await fanReset();
  });

  test('fans: a fan opened inside its group keeps its own name and limits; the shared ones stay with the group', async () => {
    await fresh(); await fanReset();
    setCfg('fans', 'g1_name', 'Front'); setCfg('fans', 'g1', '1,3'); setCfg('fans', 'fan1', 'curve'); setCfg('fans', 'fan3', 'fix'); await fanEmit();
    $('#fan-panel [data-g="1"] .fan-hd').click(); await wait(120);
    ok(!$('#fs-diff').classList.contains('hidden') && $('#fs-diff').textContent.includes(t('fans.diff.mode')), 'the mode differs and nothing says so');
    $('#fan-panel [data-gm="2"]').click(); await wait(120);
    ok(FAN.open.g === 1 && FAN.open.i === 2 && !$('#fs-crumb').classList.contains('hidden') && !$('#fs-shared').classList.contains('hidden') && $('#fs-ctl').classList.contains('hidden'), 'the member view');
    const m = $('#fs-min'); m.value = '40'; m.dispatchEvent(new Event('change'));
    ok(cv('fans', 'fan3_min', '') === '40' && cv('fans', 'fan1_min', '') === '', 'the floor went to the wrong fan');
    $('#fs-up').click(); await wait(60);
    ok(FAN.open.g === 1 && FAN.open.i == null, 'back to the group');
    await fanReset();
  });

  test('fans: the history takes no old readings, marks a lost link once and keeps each source to itself', async () => {
    await fresh(); await fanReset();
    setCfg('fans', 'fan1', 'curve'); setCfg('fans', 'fan1_curve', '20:20,40:100'); await fanEmit(); await fanSheetOf(0);
    const F = STATE.fans, h = () => FAN.hist[0], older = () => h().forEach(p => { p.at -= 3000; });
    FAN.hist[0] = [];
    fanSample({ ...F, age: 9000 });
    ok(!h().length, 'a reading 9 s old went in as now');
    fanSample({ ...F, gage: 9000 });
    ok(h().length === 1 && h()[0].t == null && h()[0].src === 'gpu', 'an old GPU temperature went in: ' + JSON.stringify(h()));
    older(); Object.assign(F.f[0], { own: 1, want: 60, pct: 58, em: '' }); fanSample({ ...F, gage: 600 });
    ok(h().length === 2 && h()[1].t === 41 && h()[1].w === 60 && h()[1].p === 58, 'the sample: ' + JSON.stringify(h()[1]));
    fanSample({ ...F, link: 0 }); fanSample({ ...F, link: 0 });
    ok(h().filter(p => p.lost).length === 1, 'the lost link: ' + h().filter(p => p.lost).length);
    setCfg('fans', 'fan1_src', 't1'); F.f[0].em = 'nosensor'; fanSample({ ...F });
    const l = h()[h().length - 1];
    ok(l.src === 't1' && l.t === 31.4 && l.em === 'nosensor', 'after the change: ' + JSON.stringify(l));
    const s = fanHistText(h()[1], 65000, 't1');
    ok(s.includes(t('fans.gpu')) && s.includes('1:05') && s.includes(t('fans.hist.w', 60)) && s.includes(t('fans.hist.p', 58)), 'an older GPU reading: ' + s);
    ok(fanHistText(l, 0, 't1').includes(t('fans.em.nosensor')) && fanHistText(h()[2], 0, 't1') === t('fans.hist.lost'), 'the marks: ' + fanHistText(l, 0, 't1'));
    FAN.sig = ''; updateFans(); drawFanHist(0);
    ok($('#fs-legend').textContent.includes(fanDeg(31.4)) && !$('#fs-legend').textContent.includes(t('fans.gpu')), 'the legend: ' + $('#fs-legend').textContent);
    const b = $('#fs-hl [data-l="t"]'); b.click();
    ok(!FAN.hl.t && b.getAttribute('aria-pressed') === 'false', 'the line did not go off'); b.click();
    ok(FAN.hl.t && b.getAttribute('aria-pressed') === 'true', 'the line did not come back');
    F.f[0].em = ''; FAN.hist[0] = []; await fanReset();
  });

  test('fans: a saved curve gives the draft its points only, and is offered for its kind of source', async () => {
    await fresh(); await fanReset();
    ['1', '2'].forEach(n => setCfg('fans', 'fan' + n, 'curve')); setCfg('fans', 'fan1_min', '45'); setCfg('fans', 'fan2_min', '30');
    setCfg('fans', 'fan1_curve', '30:40,60:80,80:100'); await fanEmit(); await fanSheetOf(0);
    const nm = $('#fs-sv-name'), sv = $('#fs-sv');
    $('#fs-sv-save').click();
    ok(cv('fans', 'c1_name', '') === '' && $('#fs-sv-msg').textContent === t('fans.sv.noname'), 'saved without a name');
    nm.value = ' Quiet;er '; $('#fs-sv-save').click();
    ok(cv('fans', 'c1', '') === '30:40,60:80,80:100' && cv('fans', 'c1_k', '') === 'gpu' && cv('fans', 'c1_name', '') === 'Quieter', 'the save: ' + cv('fans', 'c1_name', ''));
    await fanSheetOf(1);
    ok(sv.options.length === 2 && sv.options[1].textContent === 'Quieter', 'not offered on fan 2');
    sv.value = '1'; sv.dispatchEvent(new Event('change'));
    ok(fanSer(FAN.draft.pts) === '30:40,60:80,80:100' && cv('fans', 'fan2_curve', '') === '', 'the draft: ' + fanSer(FAN.draft.pts));
    $('#fs-apply').click(); await wait(60);
    ok(cv('fans', 'fan2_curve', '') === '30:40,60:80,80:100' && cv('fans', 'fan2_min', '') === '30' && cv('fans', 'fan1_min', '') === '45', 'the limits moved');
    $('#fs-src [data-v="t1"]').click();
    ok(sv.options.length === 1 && sv.disabled, 'a GPU curve offered for the water');
    $('#fs-src [data-v="gpu"]').click(); sv.value = '1'; sv.dispatchEvent(new Event('change')); $('#fs-sv-del').click();
    ok(cv('fans', 'c1_name', '') === '' && cv('fans', 'c1', '') === '' && sv.options.length === 1, 'not deleted');
    await fanReset();
  });

  test('fans: limits are kept in 20..100 per fan; the group window keeps focus and says what a fan gets', async () => {
    await fresh(); await fanReset(); await fanSheetOf(1);
    $('#fs-lim').open = true;
    const m = $('#fs-min'); m.value = '5'; m.dispatchEvent(new Event('change'));
    ok(cv('fans', 'fan2_min', '') === '20' && m.value === '20', 'min: ' + cv('fans', 'fan2_min', ''));
    m.value = '35'; m.dispatchEvent(new Event('change'));
    closeSheet(); await wait(80);
    setCfg('fans', 'g1_name', 'Front'); setCfg('fans', 'g1', '1'); setCfg('fans', 'fan1', 'fix'); setCfg('fans', 'fan1_pct', '60'); FAN.sig = ''; updateFans();
    const b2 = () => $('#fs-members [data-m="1"]');
    $('#fan-panel [data-g="1"]').click(); await until(() => FAN.open?.g === 1 && b2(), 'the group window');   // beside the panel on a wide window, else the sheet $('#fs-lim').open = true;
    ok(b2().textContent.includes(t('fans.join', fanMode(0))) && b2().textContent.includes(t('fans.join.min', 35)), 'no preview: ' + b2().textContent);
    // where the focus went, when it is lost: the focused element, the windows open and the focus moves since here
    const moves = [], seen = e => moves.push(e.type + ':' + (e.target.dataset?.m != null ? 'm' + e.target.dataset.m : e.target.id || e.target.tagName));
    const where = () => JSON.stringify({ active: document.activeElement?.id || document.activeElement?.dataset?.m || document.activeElement?.tagName, page: document.hasFocus(),
      open: [...document.querySelectorAll('#sheet:not(.hidden), dialog[open], [role="dialog"]:not(.hidden)')].map(e => e.id || e.className), moves: moves.slice(-12) });
    document.addEventListener('focusin', seen, true); document.addEventListener('focusout', seen, true);
    try {
      b2().focus(); const el = document.activeElement;
      ok(el === b2(), 'the fan button took no focus: ' + where());
      updateFans(); updateFans();
      ok(document.activeElement === el && el.isConnected, 'a status took the focus away: ' + where());
      b2().click(); await wait(60);
      ok(cv('fans', 'fan2', '') === 'fix' && cv('fans', 'fan2_pct', '') === '60' && cv('fans', 'fan2_min', '') === '35', 'joined: mode/pct copied, its own floor kept');
      ok(document.activeElement && document.activeElement.dataset.m === '1', 'focus lost after the click: ' + where());
    } finally { document.removeEventListener('focusin', seen, true); document.removeEventListener('focusout', seen, true); }
    await fanReset();
  });

  test('fans: "give every channel back" says what happened; long names stay inside the tile', async () => {
    await fresh(); await fanReset();
    setCfg('fans', 'fan1', 'fix'); setCfg('fans', 'fan3', 'curve'); setCfg('fans', 'fan3_name', 'A really long name for the pump'); await fanEmit();
    $('#fans-back').click();
    ok(cv('fans', 'fan1', '') === '' && cv('fans', 'fan3', '') === '', 'not every channel cleared');
    ok($('#fans-back-msg').textContent === t('fans.back.wait'), 'before the core: ' + $('#fans-back-msg').textContent);
    STATE.fans.rfail = 1; await fanEmit();
    ok($('#fans-back-msg').textContent === t('fans.back.fail', 1), 'a failure: ' + $('#fans-back-msg').textContent);
    STATE.fans.rfail = 0; await fanEmit();
    ok($('#fans-back-msg').textContent === t('fans.back.ok'), 'done: ' + $('#fans-back-msg').textContent);
    const tile = $('#fan-panel [data-f="2"]'), nm = tile.querySelector('b');
    ok(tile.scrollWidth <= tile.clientWidth + 1 && (nm.scrollWidth <= nm.clientWidth || getComputedStyle(nm).textOverflow === 'ellipsis') && nm.title === 'A really long name for the pump', 'the name spills out of the tile');
    STATE.fans.log = [{ t: '12:00:01', m: 'fan 1: read-back "differs"', n: 3 }]; await fanEmit();
    ok(!$('#fans-log-d').classList.contains('hidden') && $('#fans-log').textContent.includes(String.fromCharCode(215) + '3'), 'the error log');
    await fanReset();
  });

  test('fans: a stalled control loop is said for as long as it lasts; channels that did not go back are a lasting problem', async () => {
    await fresh(); await fanReset();
    const m = $('#fans-back-msg');
    STATE.fans.wd = [1, 0]; await fanEmit();
    ok(m.textContent === t('fans.wd.back', 'QUADRO', 1) && m.classList.contains('warn') && !m.classList.contains('bad'), 'given back: ' + m.textContent);
    STATE.fans.wd = [3, 0]; STATE.fans.rfail = 2; await fanEmit(); await fanEmit();
    ok(m.textContent === t('fans.wd.fail', 'QUADRO', 2) && m.classList.contains('bad'), 'not given back, still said a round later: ' + m.textContent);
    STATE.fans.wd = [3, 2]; await fanEmit();
    ok(m.textContent === t('fans.wd.fail', 'QUADRO', 2), 'the worst one first: ' + m.textContent);
    STATE.fans.wd = [0, 2]; STATE.fans.rfail = 0; await fanEmit();
    ok(m.textContent === t('fans.wd.busy', t('fans.wd.board'), 1) && m.classList.contains('warn'), 'the board busy: ' + m.textContent);
    STATE.fans.wd = [0, 0]; await fanEmit();
    ok(m.textContent === '' && !m.classList.contains('warn') && !m.classList.contains('bad'), 'running again, nothing left: ' + m.textContent);
    await fanReset();
  });

  test('fans: the board\'s channels follow the QUADRO\'s, and stay on their own without one', async () => {
    await fresh(); await fanReset();
    const F = STATE.fans, q = F.f.slice();
    const b = () => ({ b: 1, rpm: 900, pct: 40, own: 0, want: -1, out: -1, ok: 1, em: '', err: '' });
    await fanEmit(); updateFans();
    ok($('#fans-beta').classList.contains('hidden'), 'a QUADRO alone: no beta mark');
    F.chip = 'NCT6799D'; F.f.push(b(), Object.assign(b(), { rpm: -1, pct: null })); await fanEmit(); updateFans();
    ok($$('#fan-panel [data-live-f]').length === 6, 'tiles: ' + $$('#fan-panel [data-live-f]').length);
    const tile = $('#fan-panel [data-f="4"]').textContent, dead = $('#fan-panel [data-live-f="5"]').textContent;
    ok(tile.includes(t('fans.bch') + ' 1') && tile.includes(t('fans.asis.b')), 'the board tile: ' + tile);
    ok(dead.includes('—'), 'an unread board fan: ' + dead);
    ok($('#fans-h').textContent === 'QUADRO · NCT6799D', 'heading: ' + $('#fans-h').textContent);
    ok(!$('#fans-beta').classList.contains('hidden'), 'board headers keep the beta mark');
    F.q = 0; delete F.link; F.f.splice(0, 4, null, null, null, null); await fanEmit(); updateFans();
    ok($$('#fan-panel [data-live-f]').length === 2 && !$('#fan-panel').classList.contains('stale'), 'without a QUADRO: ' + $$('#fan-panel [data-live-f]').length);
    ok($('#fans-h').textContent === 'NCT6799D', 'heading: ' + $('#fans-h').textContent);
    F.f.splice(0, F.f.length, ...q); F.q = 1; delete F.chip;
    await fanReset();
  });

  test('fans: the CPU is a source where it reads, never the unset one; no QUADRO, no QUADRO in the words', async () => {
    await fresh(); await fanReset();
    const F = STATE.fans;
    setCfg('fans', 'fan1', 'curve'); await fanEmit(); await fanSheetOf(0);
    ok(fanSrc(0) === 'gpu' && !$('#fs-src [data-v="cpu"]'), 'no CPU reading: ' + fanSrc(0));
    F.cpuok = 1; await fanEmit(); FAN.draft = null; updateFans();
    ok(fanSrc(0) === 'gpu' && $('#fs-src [data-v="cpu"]'), 'the CPU offered, the GPU kept: ' + fanSrc(0));
    setCfg('fans', 'fan1_src', 'cpu'); F.cpu = 52; await fanEmit(); FAN.draft = null; updateFans();
    const b = $('#fs-src [data-v="cpu"]');
    ok(fanSrc(0) === 'cpu' && b.classList.contains('on') && b.textContent.includes('52'), 'the CPU: ' + b.textContent);
    ok(fanCurveRaw(0) === fanScale('cpu').def && fanTemp('cpu') === 52, 'its own default curve: ' + fanCurveRaw(0));
    F.q = 0; await fanEmit(); updateFans();
    ok($('#fans-back').textContent === t('fans.back.all.b') && $('#fans-note').textContent === t('fans.note.b'), 'the board wording: ' + $('#fans-back').textContent);
    F.q = 1; delete F.cpu; delete F.cpuok; setCfg('fans', 'fan1_src', ''); await fanEmit(); updateFans();
    ok($('#fans-back').textContent === t('fans.back.all'), 'the QUADRO wording back: ' + $('#fans-back').textContent);
    await fanReset();
  });

  test('fans: Apply sends a group\'s curves and sources as one change, and Undo takes it back as one', async () => {
    await fresh(); await fanReset();
    setCfg('fans', 'g1_name', 'Front'); setCfg('fans', 'g1', '1,2'); ['1', '2'].forEach(n => setCfg('fans', 'fan' + n, 'curve')); await fanEmit();
    $('#fan-panel [data-g="1"] .fan-hd').click(); await wait(120);
    $('#fs-src [data-v="t1"]').click(); const n = sent.length; $('#fs-apply').click(); await wait(60);
    const out = sent.slice(n), fs = out.filter(o => o.cmd === 'fans_set');
    ok(fs.length === 1 && ['fan1_curve=', 'fan1_src=t1', 'fan2_curve=', 'fan2_src=t1', 'fan1_curve_gpu=', 'fan2_curve_gpu='].every(x => fs[0].kv.includes(x)), 'one change: ' + JSON.stringify(fs));
    ok(!out.some(o => o.cmd === 'set' && o.s === 'fans' && /_(curve|src)/.test(o.k)), 'a curve or a source went alone');
    ok(cv('fans', 'fan2_src', '') === 't1' && STATE.cfg.fans.fan2_src === 't1' && STATE.cfg.fans.fan1_curve === fanScale('t1').def, 'the core: ' + STATE.cfg.fans.fan1_curve);
    const m = sent.length; undo(); await wait(60);
    const b = sent.slice(m).filter(o => o.cmd === 'fans_set');
    ok(b.length === 1 && b[0].kv.split('\n').includes('fan1_src=') && cv('fans', 'fan2_src', 'gpu') === 'gpu' && STATE.cfg.fans.fan2_src === '', 'undo: ' + JSON.stringify(b));
    await fanReset();
  });

  test('fans: a fan joins a group in one change: its mode, source, curve and the membership together, its own limits and kind kept; Undo takes it all back', async () => {
    await fresh(); await fanReset();
    const cur = '30:30,60:70,80:100';
    setCfg('fans', 'g1_name', 'Front'); setCfg('fans', 'g1', '1'); setCfg('fans', 'g2_name', 'Back'); setCfg('fans', 'g2', '3,2');
    [['fan1', 'curve'], ['fan1_src', 't1'], ['fan1_curve', cur], ['fan2', 'fix'], ['fan2_pct', '40'], ['fan2_src', 'gpu'], ['fan2_min', '35'], ['fan2_kind', 'pump'], ['fan2_name', 'Rear']].forEach(([k, v]) => setCfg('fans', k, v));
    await fanEmit(); FAN.sig = ''; updateFans(); await wait(0); undoReset();
    $('#fan-panel [data-g="1"] .fan-hd').click(); await wait(120);
    const n = sent.length; $('#fs-members [data-m="1"]').click(); await wait(60);
    const out = sent.slice(n), fs = out.filter(o => o.cmd === 'fans_set'), kv = fs.length === 1 ? fs[0].kv.split('\n') : [];
    ok(fs.length === 1 && ['fan2=curve', 'fan2_src=t1', 'fan2_curve=' + cur, 'g1=1,2', 'g2=3'].every(x => kv.includes(x)), 'not one change: ' + JSON.stringify(fs));
    ok(!kv.some(x => /^fan2_(min|kind|name)=/.test(x)) && !out.some(o => o.cmd === 'set' && o.s === 'fans'), 'a key went alone, or its own ones were sent: ' + JSON.stringify(out));
    ok(STATE.cfg.fans.fan2 === 'curve' && STATE.cfg.fans.fan2_src === 't1' && STATE.cfg.fans.g1 === '1,2' && cv('fans', 'fan2_min', '') === '35' && cv('fans', 'fan2_kind', '') === 'pump', 'the core: ' + JSON.stringify(STATE.cfg.fans));
    const m = sent.length; undo(); await wait(60);
    const b = sent.slice(m).filter(o => o.cmd === 'fans_set'), bk = b.length === 1 ? b[0].kv.split('\n') : [];
    ok(b.length === 1 && ['fan2=fix', 'fan2_src=gpu', 'fan2_curve=', 'g1=1', 'g2=3,2'].every(x => bk.includes(x)), 'undo not one change: ' + JSON.stringify(b));
    ok(STATE.cfg.fans.fan2 === 'fix' && STATE.cfg.fans.fan2_src === 'gpu' && STATE.cfg.fans.g1 === '1' && STATE.cfg.fans.g2 === '3,2', 'undo left a mix: ' + JSON.stringify(STATE.cfg.fans));
    await fanReset();
  });

  test('fans: a Home tile says when its readings are old or a fan of its group is in trouble, and never turns on old readings', async () => {
    await fresh(); await fanReset();
    const F = STATE.fans, P = CanvasRenderingContext2D.prototype, fill = P.fillText;
    const drawn = () => { const out = []; P.fillText = function (s, ...a) { out.push(String(s)); return fill.call(this, s, ...a); }; try { drawHero(); } finally { P.fillText = fill; } out.includes = s => out.join(' ').includes(s); return out; };
    const label = k => { const h = HERO.hits.findIndex(h => h.key === k), b = $(`#hero-keys button[data-i="${h}"]:not([data-pw])`); return b ? b.getAttribute('aria-label') : null; };
    const spun = async k => { drawHero(); const a = (FAN_SPIN[k] || {}).a; await wait(60); drawHero(); return FAN_SPIN[k].a !== a; };
    const rpm = `${F.f[0].rpm} ${t('fans.rpmu')}`;
    setCfg('ui', 'hero_fans', 'fan0'); setCfg('ui', 'hero_order', 'fan0'); showTab('home'); await wait(30);
    ok(!fanTileSt([0]) && drawn().some(s => s.startsWith(rpm)) && label('fan0') === fanName(0) && await spun('fan0'), 'fresh: ' + label('fan0'));
    F.link = 0; await fanEmit();
    ok(drawn().includes(t('fans.tile.nolink')) && !drawn().some(s => s.startsWith(rpm)) && label('fan0') === fanName(0) + ', ' + t('fans.st.stale'), 'the link lost: ' + label('fan0'));
    ok(!await spun('fan0'), 'it turns on readings from before the link went');
    F.link = 1; F.age = 30000; await fanEmit();
    ok(drawn().includes(t('fans.tile.old')) && label('fan0').includes(t('fans.st.old')) && !await spun('fan0') && fanState(0)[1] === 'bad', 'old readings: ' + label('fan0'));
    F.age = 400; await fanEmit();
    ok(!fanTileSt([0]) && drawn().some(s => s.startsWith(rpm)) && label('fan0') === fanName(0) && await spun('fan0'), 'not back once the readings are: ' + label('fan0'));
    F.f[0].rpm = -1; await fanEmit();
    ok(drawn().some(s => s.startsWith('— ' + t('fans.rpmu'))), 'an unread rpm shown as a number');
    F.f[0].rpm = 1180;
    // a group: its second fan in trouble, the first one fine
    setCfg('fans', 'g1_name', 'Front'); setCfg('fans', 'g1', '1,2'); setCfg('fans', 'fan2', 'fix');
    Object.assign(F.f[1], { own: 1, want: 50, ok: -1 }); await fanEmit();
    setCfg('ui', 'hero_fans', 'fang1'); setCfg('ui', 'hero_order', 'fang1'); drawHero();
    ok(fanState(0)[1] === '' && drawn().includes(t('fans.tile.err')) && label('fang1').includes(fanName(1) + ': ' + t('fans.st.fail')), 'the error on the second fan: ' + label('fang1'));
    F.f[1].em = 'stale'; await fanEmit();
    ok(drawn().includes(t('fans.tile.em')) && label('fang1').includes(fanName(1) + ': ' + t('fans.em.stale')), 'its emergency: ' + label('fang1'));
    F.link = 0; await fanEmit();
    ok(drawn().includes(t('fans.tile.nolink')), 'no connection comes first');
    setCfg('ui', 'hero_fans', ''); setCfg('ui', 'hero_order', ''); await fanReset();
  });

  test('fans: a Home tile warns when a fan of it reads no rpm while driven (the second of a group too), worse states first, gone once rpm is back', async () => {
    await fresh(); await fanReset();
    const F = STATE.fans, keep = F.f.map(f => ({ rpm: f.rpm, pct: f.pct })), P = CanvasRenderingContext2D.prototype, fill = P.fillText;
    const drawn = () => { const out = []; P.fillText = function (s, ...a) { out.push(String(s)); return fill.call(this, s, ...a); }; try { drawHero(); } finally { P.fillText = fill; } out.includes = s => out.join(' ').includes(s); return out; };
    const label = k => { const h = HERO.hits.findIndex(h => h.key === k), b = $(`#hero-keys button[data-i="${h}"]:not([data-pw])`); return b ? b.getAttribute('aria-label') : null; };
    const samples = async n => { for (let k = 0; k < n; k++) await fanEmit(); };
    try {
      // a group: the first fan fine at 50%, the second driven at 50% and reading 0 rpm, several readings in a row
      setCfg('fans', 'g1_name', 'Front'); setCfg('fans', 'g1', '1,2'); setCfg('fans', 'fan1', 'fix'); setCfg('fans', 'fan2', 'fix');
      Object.assign(F.f[0], { own: 1, want: 50, ok: 1, pct: 50, rpm: 1100 }); Object.assign(F.f[1], { own: 1, want: 50, ok: 1, pct: 50, rpm: 0 });
      setCfg('ui', 'hero_fans', 'fang1'); setCfg('ui', 'hero_order', 'fang1'); showTab('home');
      await samples(1); drawHero();
      ok(!fanTileSt([0, 1]), 'one reading is not yet a warning');
      await samples(2); drawHero();
      ok(fanNoRpm(1) && !fanNoRpm(0) && fanState(1)[1] === '', 'the fan\'s own state: ' + fanNoRpm(1) + ' ' + fanState(1));
      ok(drawn().includes(t('fans.tile.norpm')), 'the tile shows no warning: ' + drawn().join(' | '));
      ok(label('fang1').includes(fanName(1) + ': ' + t('fans.norpm')), 'the name for a screen reader: ' + label('fang1'));
      ok(fanTileSt([0, 1])[2] === true, 'marked as worse than a warning');
      // worse states of the group come first: a control error on the first fan, then an emergency on the second
      F.f[0].ok = -1; await fanEmit(); drawHero();
      ok(drawn().includes(t('fans.tile.err')) && !drawn().includes(t('fans.tile.norpm')) && label('fang1').includes(fanName(0) + ': ' + t('fans.st.fail')) && !fanTileSt([0, 1])[2], 'the error first: ' + label('fang1'));
      F.f[0].ok = 1; F.f[1].em = 'stale'; await fanEmit(); drawHero();
      ok(drawn().includes(t('fans.tile.em')) && label('fang1').includes(fanName(1) + ': ' + t('fans.em.stale')), 'the emergency first: ' + label('fang1'));
      F.f[1].em = ''; F.link = 0; await fanEmit(); drawHero();
      ok(drawn().includes(t('fans.tile.nolink')), 'no connection first');
      F.link = 1; await samples(3); drawHero();
      ok(fanTileSt([0, 1])?.[0] === t('fans.tile.norpm'), 'the warning after the link is back: ' + fanTileSt([0, 1]));
      // the rpm back: gone at once
      F.f[1].rpm = 900; await fanEmit(); drawHero();
      ok(!fanTileSt([0, 1]) && !label('fang1').includes(t('fans.norpm')), 'still warned once rpm is back: ' + label('fang1'));
      ok(!drawn().includes(t('fans.tile.norpm')), 'still drawn once rpm is back');
      // “No speed signal” ticked: no warning
      F.f[1].rpm = 0; await samples(3); ok(fanTileSt([0, 1]), 'the warning not back');
      setCfg('fans', 'fan2_notach', '1'); drawHero();
      ok(!fanTileSt([0, 1]) && !drawn().includes(t('fans.tile.norpm')), 'warned with “No speed signal” ticked');
      // a fan on its own tile
      setCfg('fans', 'fan2_notach', ''); setCfg('fans', 'g1', ''); setCfg('fans', 'g1_name', '');
      setCfg('ui', 'hero_fans', 'fan1'); setCfg('ui', 'hero_order', 'fan1'); await fanEmit(); drawHero();
      ok(drawn().includes(t('fans.tile.norpm')) && label('fan1') === fanName(1) + ', ' + t('fans.norpm'), 'a fan alone: ' + label('fan1'));
      F.f[1].rpm = 900; await fanEmit(); drawHero();
      ok(!drawn().includes(t('fans.tile.norpm')) && label('fan1') === fanName(1), 'a fan alone, rpm back: ' + label('fan1'));
    } finally {
      F.f.forEach((f, i) => Object.assign(f, keep[i])); setCfg('ui', 'hero_fans', ''); setCfg('ui', 'hero_order', ''); await fanReset();
    }
  });

  test('fans: Cooling is there on a PC, empty until a fan controller or a Lian Li receiver alone is found, and never on a phone', async () => {
    await fresh(); await fanReset();
    const F = STATE.fans, L = STATE.ll, keep = { on: F.on, q: F.q, st: L.st }, vis = s => !$(s).classList.contains('hidden') && !!$(s).offsetParent;
    // [the QUADRO or the board found, the QUADRO, the board chip, Lian Li state] -> tab
    for (const [on, q, chip, st, want] of [[0, 0, '', 'none', 0], [0, 0, '', 'ok', 1], [0, 0, '', 'err', 1], [0, 0, '', 'busy', 1], [1, 1, '', 'none', 1], [1, 0, 'NCT6799D', 'none', 1], [1, 1, 'NCT6799D', 'ok', 1]]) {
      Object.assign(F, { on, q }); if (chip) F.chip = chip; else delete F.chip; L.st = st; await fanEmit();
      const c = JSON.stringify([on, q, chip, st]);
      ok(fansOn() === !!want, 'the tab: ' + c);
      showTab('fans'); await wait(30);
      ok(tab === 'fans' && $('#nav [data-tab="fans"]').offsetParent && vis('#fans-none') === !want, 'Cooling, or its empty state: ' + c);
      if (want) {
        ok(vis('#ll-card') === (st !== 'none') && vis('#fan-main') === !!on && vis('#tab-fans .fans-top') === !!on, 'the page: ' + c);
        if (!on) ok($('#ll-status').textContent === (st === 'ok' ? t('ll.st.ok', L.g.length) : t('ll.st.' + st, L.err || 0) + (st === 'busy' ? cfWhy('lianli') : '')), 'the receiver: ' + $('#ll-status').textContent);
      }
    }
    document.documentElement.classList.add('remote'); showTab('fans');
    ok(!fansOn() && tab === 'home' && !$('#nav [data-tab="fans"]').offsetParent, 'a phone got the fans: ' + tab); document.documentElement.classList.remove('remote');
    Object.assign(F, keep); delete F.chip; L.st = keep.st; await fanReset();
  });

  test('fans: a curve edit left for Fixed keeps Apply / Cancel in sight when another fan is picked; nothing goes out by itself', async () => {
    for (const grp of [0, 1]) {
      await fresh(); await fanReset();
      if (grp) { setCfg('fans', 'g1_name', 'Front'); setCfg('fans', 'g1', '1,2'); }
      ['1', '2'].forEach(n => setCfg('fans', 'fan' + n, 'curve')); await fanEmit();
      if (grp) { $('#fan-panel [data-g="1"] .fan-hd').click(); await wait(120); } else await fanSheetOf(0);
      const c = $('#fs-cv'), was = cv('fans', 'fan1_curve', ''); c.focus(); key(c, 'ArrowUp'); const d = fanSer(FAN.draft.pts);
      $('#fs-mode [data-v="fix"]').click(); await wait(60);
      const n = sent.length, o = JSON.stringify(FAN.open);
      $('#fan-panel [data-f="2"]').click(); await wait(120);
      const w = grp ? 'group: ' : 'fan: ';
      ok(JSON.stringify(FAN.open) === o && FAN.draft && fanSer(FAN.draft.pts) === d && fanDirty(FAN.draft), w + 'the draft or the open fan changed');
      ok(!$('#fs-draft').classList.contains('hidden') && !!$('#fs-draft').offsetParent && document.activeElement === $('#fs-apply'), w + 'Apply is not in sight');
      ok(!sent.slice(n).some(x => /curve|src/.test(x.k || x.kv || '')) && cv('fans', 'fan1_curve', '') === was && cv('fans', 'fan1', '') === 'fix', w + 'something went out');
      $('#fs-cancel').click(); await wait(60);
      ok(!fanDirty(FAN.draft) && $('#fs-draft').classList.contains('hidden') && cv('fans', 'fan1_curve', '') === was, w + 'Cancel');
      $('#fan-panel [data-f="2"]').click(); await wait(120);
      ok(FAN.open && FAN.open.i === 2, w + 'the other fan did not open after Cancel');
    }
    await fanReset();
  });

  test('fans: a reading that is not there stays a gap in the history, rpm and the read-back each on its own', async () => {
    await fresh(); await fanReset(); await fanSheetOf(0);
    const F = STATE.fans, f = F.f[0], keep = { rpm: f.rpm, pct: f.pct }, h = () => FAN.hist[0], older = () => h().forEach(p => { p.at -= 3000; });
    FAN.hist[0] = [];
    for (const [rpm, pct] of [[-1, null], [800, null], [0, 35], [900, 40]]) { older(); Object.assign(f, { rpm, pct }); fanSample({ ...F }); }
    ok(JSON.stringify(h().map(p => p.r)) === '[null,800,0,900]' && JSON.stringify(h().map(p => p.p)) === '[null,null,35,40]', 'the samples: ' + JSON.stringify(h()));
    const s = fanHistText(h()[0], 0, 'gpu');
    ok(s.includes('— ' + t('fans.rpmu')) && s.includes(t('fans.hist.p', '—')) && fanHistText(h()[2], 0, 'gpu').includes('0 ' + t('fans.rpmu')), 'the legend: ' + s);
    drawFanHist(0);
    Object.assign(f, keep); FAN.hist[0] = []; await fanReset();
  });

  test('fans: saved curves keep to their kind, one name in each; old ones without a kind are offered apart and get it by hand', async () => {
    await fresh(); await fanReset();
    const F = STATE.fans, sv = $('#fs-sv'), k = $('#fs-sv-k'), nm = $('#fs-sv-name'), pick = (e, v) => { e.value = v; e.dispatchEvent(new Event('change')); };
    [['40:30,70:100', 't', 'Old'], ['30:30,60:100', '', 'NoKind'], ['30:40,80:100', 'gpu', 'Gpu one']].forEach(([c, kk, n], j) => { setCfg('fans', `c${j + 1}`, c); setCfg('fans', `c${j + 1}_k`, kk); setCfg('fans', `c${j + 1}_name`, n); });
    F.cpuok = 1; F.cpu = 50; setCfg('fans', 'fan1', 'curve'); setCfg('fans', 'fan1_src', 'cpu'); await fanEmit(); await fanSheetOf(0);
    const names = () => [...sv.options].slice(1).map(o => o.parentNode.label + ': ' + o.textContent);
    ok(JSON.stringify(names()) === JSON.stringify([t('fans.sv.k.none') + ': Old', t('fans.sv.k.none') + ': NoKind']), 'on the CPU: ' + names());
    nm.value = 'Same'; $('#fs-sv-save').click();
    $('#fs-src [data-v="t1"]').click(); nm.value = 'Same'; $('#fs-sv-save').click();
    ok(cv('fans', 'c4_name', '') === 'Same' && cv('fans', 'c4_k', '') === 'cpu' && cv('fans', 'c5_name', '') === 'Same' && cv('fans', 'c5_k', '') === 'liq' && cv('fans', 'c4', '') !== cv('fans', 'c5', ''), 'one overwrote the other: ' + cv('fans', 'c5_k', ''));
    ok(names()[0] === t('fans.sv.k.liq') + ': Same' && names().length === 3, 'on the water: ' + names());
    pick(sv, '1');
    ok(!k.classList.contains('hidden') && fanSer(FAN.draft.pts) === '40:30,70:100', 'an old one: no category choice, or not taken');
    pick(k, 'liq');
    ok(cv('fans', 'c1_k', '') === 'liq' && k.classList.contains('hidden') && sv.value === '1' && $('#fs-sv-msg').textContent === t('fans.sv.k.done', 'Old', t('fans.sv.k.liq')), 'set: ' + cv('fans', 'c1_k', ''));
    setCfg('fans', 'c6', '35:30,50:100'); setCfg('fans', 'c6_name', 'Same'); fanSavedList(FAN.draft); pick(sv, '6'); pick(k, 'cpu');
    ok(cv('fans', 'c6_k', '') === '' && $('#fs-sv-msg').textContent === t('fans.sv.k.taken', 'Same', t('fans.sv.k.cpu')), 'two of one name in one kind: ' + cv('fans', 'c6_k', ''));
    $('#fs-src [data-v="gpu"]').click();
    ok(names()[0] === t('fans.sv.k.gpu') + ': Gpu one' && !names().some(x => /Same|Old/.test(x) && !x.startsWith(t('fans.sv.k.none'))), 'on the GPU: ' + names());
    delete F.cpuok; delete F.cpu; await fanReset();
  });

  test('fans: the chart runs as fans.c does past its range; a point out there is kept, picked by keys, never by the edge', async () => {
    await fresh(); await fanReset();
    const p = fanParse('25:30,35:70,110:100'), sc = fanScale('t1');
    ok(fanAt(p, 55) === 78 && fanOut(p, 20, 50) === 50 && fanOut(p, 55, 50) === 78 &&JSON.stringify(fanVis(p, sc)) === '[[15,30],[25,30],[35,70],[55,78]]', 'fanVis: ' + JSON.stringify(fanVis(p, sc)));
    ok(JSON.stringify(fanVis(fanParse('0:40,110:100'), fanScale('cpu'))) === '[[20,51],[100,95]]' && JSON.stringify(fanVis(fanParse('20:20,100:100'), fanScale('cpu'))) === '[[20,20],[100,100]]', 'the ends');
    setCfg('fans', 'fan1', 'curve'); setCfg('fans', 'fan1_src', 't1'); setCfg('fans', 'fan1_curve', '25:30,35:70,110:100'); setCfg('fans', 'fan1_min', '50'); await fanEmit(); await fanSheetOf(0);
    const c = $('#fs-cv'), g = fanGeo(c, sc), r = c.getBoundingClientRect(), ev = (n, x, y) => c.dispatchEvent(new PointerEvent(n, { clientX: r.left + g.px(x), clientY: r.top + g.py(y), pointerId: 1, bubbles: true }));
    c.setPointerCapture = () => {};
    ev('pointerdown', 55, 100);
    ok(!FAN.drag, 'the point at 110 was picked at the edge');
    ev('pointerdown', 35, 70); ev('pointermove', 40, 80); ev('pointerup', 40, 80);
    ok(fanSer(FAN.draft.pts) === '25:30,40:80,110:100', 'a drag moved another point: ' + fanSer(FAN.draft.pts));
    key(c, 'ArrowRight'); key(c, 'ArrowDown');
    ok(FAN.sel === 2 && fanSer(FAN.draft.pts) === '25:30,40:80,110:95' && $('#fs-pt-x').value === '110', 'the keys: ' + fanSer(FAN.draft.pts));
    $('#fs-src [data-v="gpu"]').click(); $('#fs-src [data-v="t1"]').click();
    ok(fanSer(FAN.draft.pts) === '25:30,40:80,110:95', 'a source switch changed it: ' + fanSer(FAN.draft.pts));
    $('#fs-apply').click(); await wait(60);
    ok(STATE.cfg.fans.fan1_curve === '25:30,40:80,110:95', 'applied: ' + STATE.cfg.fans.fan1_curve);
    delete c.setPointerCapture; await fanReset();
  });

  test('a group: Colour and its swatch keep the group window open, the colour goes to every member', async () => {
    await fresh();
    const n = groupNew(); groupDialog(n, true);
    const zs = heroItems(true).slice(0, 2).map(i => i.zone); zs.forEach(z => groupAdd(n, z)); gdlgDevs();
    $('#gdlg-zone .seg button[data-m="static"]').click();
    ok(!$('#gdlg').classList.contains('hidden'), 'Colour closed the group window');
    $('#gdlg-zone .swatches .sw').click();
    ok(!$('#gdlg').classList.contains('hidden') && !pk.classList.contains('hidden'), 'the swatch closed the group window or opened no picker');
    PK.onChange('#112233');
    ok(zs.every(z => cv(z, 'palette', '').startsWith('#112233') && cv(z, 'mode', '') === 'static'), 'members: ' + zs.map(z => cv(z, 'mode', '') + ' ' + cv(z, 'palette', '')).join(' / '));
    $('#gdlg-cancel').click();
  });

  test('TRYX: your own picture opens the builder on the picked file, its sending shows in the status', async () => {
    await fresh();
    STATE.ext.devs.push({ id: 14, kind: 'tryx', title: 'TRYX PANORAMA', name: 'TRYX PANORAMA', host: '18D1:2D03', sub: 0, leds: 1, per_led: 0, online: 1, enabled: 1, type: 'screen', info: 'TRYX PANORAMA · COM5 · USB' });
    STATE.cfg['dev.14'] = { kind: 'tryx' }; await fanEmit();
    const card = () => $('#dev-st-14').closest('.card'), sel = card().querySelector('.dev-theme');
    ok([...sel.options].some(o => o.value === '-1'), 'no option for your own picture');
    sel.value = '-1'; sel.dispatchEvent(new Event('change', { bubbles: true }));
    ok(!$('#txb').classList.contains('hidden') && TXB.shape === '16:9' && !sets('dev.14', 'theme').length && sel.value !== '-1', 'picking "your own" without a file: ' + JSON.stringify(sent));
    txbClose(); Object.assign(STATE.cfg['dev.14'], { media: 'C:\\Pictures\\cat.gif', theme: '-1' }); await fanEmit();
    ok(card().querySelector('.dev-media-name').textContent === 'cat.gif' && card().querySelector('.dev-theme').value === '-1', 'the picked file: ' + card().querySelector('.dev-media-name').textContent);
    STATE.ext.devs[STATE.ext.devs.length - 1].info += ' · upload 42%'; await fanEmit();
    ok($('#dev-st-14').textContent === t('tx.up', 42), 'the status while sending: ' + $('#dev-st-14').textContent);
    STATE.ext.devs[STATE.ext.devs.length - 1].info = 'TRYX PANORAMA · COM5 · USB · upload failed · no adb'; await fanEmit();
    ok($('#dev-st-14').textContent === t('tx.up.noadb'), 'the status without adb: ' + $('#dev-st-14').textContent);
    ok(!card().querySelector('.live, .zone, .dev-type, .dev-cal, .dev-ident'), 'the screen card has no light settings');
    STATE.ext.devs.pop(); delete STATE.cfg['dev.14']; await fanEmit();
  });

  test('TRYX: Choose a file asks haku for its file window, never the browser; the file opens in the builder, cancel and errors are told apart', async () => {
    await fresh();
    STATE.ext.devs.push({ id: 14, kind: 'tryx', title: 'TRYX PANORAMA', name: 'TRYX PANORAMA', host: '18D1:2D04', sub: 0, leds: 1, per_led: 0, online: 1, enabled: 1, type: 'screen', info: 'TRYX PANORAMA · COM5 · USB' });
    STATE.cfg['dev.14'] = { kind: 'tryx' }; await fanEmit();
    ok(!document.querySelector('input[type=file]'), 'a browser file input is back: it opens nothing in a program run as admin');
    const c = document.createElement('canvas'); c.width = 60; c.height = 30; c.getContext('2d').fillRect(0, 0, 60, 30);
    const png = await (await new Promise(r => c.toBlob(r, 'image/png'))).arrayBuffer(), msg = () => $('#txb-msg').textContent;
    const asked = kind => { const a = sent.filter(o => o.cmd === 'file_pick'), o = a.at(-1); ok(a.length === 1 && o.kind === kind && o.req, 'asked: ' + JSON.stringify(a)); sent.length = 0; return o.req; };
    sent.length = 0; $('#dev-st-14').closest('.card').querySelector('.dev-media').click();
    let req = asked('media');
    ok(!$('#txb').classList.contains('hidden'), 'the builder is not open');
    emit({ type: 'file_picked', req, err: '' }); await wait(10); ok(!TXB.src && !msg(), 'cancelled: ' + msg());
    for (const [err, k] of [['big', 'txb.huge'], ['read', 'txb.noread']]) { $('#txb-src').click(); emit({ type: 'file_picked', req: asked('media'), err }); await wait(10); ok(msg() === t(k) && msg() !== k && !TXB.src, err + ': ' + msg()); }
    $('#txb-src').click(); req = asked('media');
    mockFile({ type: 'file_picked', req: 'other', name: 'a.png' }, png); await wait(10); ok(!TXB.src, 'an answer to another request was taken');
    mockFile({ type: 'file_picked', req, name: 'My photo.PNG' }, png); await until(() => TXB.src, 'the picture in the builder'); ok(TXB.src.w === 60 && TXB.src.h === 30 && !msg(), 'opened: ' + msg());
    $('#txb-pic').click(); mockFile({ type: 'file_picked', req: asked('picture'), name: 'logo.png' }, png); await until(() => TXB.layers.length === 1, 'the picture on top'); ok(TXB.layers[0].name === 'logo.png', 'its name');
    $('#txb-src').click(); req = asked('media'); txbClose(); mockFile({ type: 'file_picked', req, name: 'late.png' }, png); await wait(10); ok(!TXB && $('#txb').classList.contains('hidden'), 'a late file reopened the builder');
  });

  test('TRYX: the screen builder makes a JPEG from a still with a text over it and hands it to the core', async () => {
    await fresh();
    STATE.ext.devs.push({ id: 14, kind: 'tryx', title: 'TRYX PANORAMA', name: 'TRYX PANORAMA', host: '18D1:2D04', sub: 0, leds: 1, per_led: 0, online: 1, enabled: 1, type: 'screen', info: 'TRYX PANORAMA · COM5 · USB' });
    STATE.cfg['dev.14'] = { kind: 'tryx' }; await fanEmit();
    const card = () => $('#dev-st-14').closest('.card');
    card().querySelector('.dev-build').click();
    ok(!$('#txb').classList.contains('hidden') && document.activeElement === $('#txb-src') && TXB.shape === '2:1' && $('#txb-shape').value === '2:1', 'the builder did not open in 2:1');
    const c = document.createElement('canvas'); c.width = 400; c.height = 400; c.getContext('2d').fillStyle = '#c33'; c.getContext('2d').fillRect(0, 0, 400, 400);
    await txbLoad(new File([await new Promise(r => c.toBlob(r, 'image/png'))], 'red.png', { type: 'image/png' }));
    ok(TXB.src && !TXB.src.dur && $('#txb-msg').textContent === '', 'the still: ' + $('#txb-msg').textContent);
    txbMove(.5, 0); ok(TXB.cx === .5, 'a square in 2:1 moved sideways: ' + TXB.cx);
    txbMove(0, .5); ok(TXB.cy < .5 && TXB.cy > .2, 'it did not move up within its edge: ' + TXB.cy);
    $('#txb-text').click(); const ti = $('#txb-layers .txb-text');
    ok(TXB.layers.length === 1 && document.activeElement === ti, 'no text row');
    ti.value = 'CPU'; ti.dispatchEvent(new Event('input', { bubbles: true }));
    ok(TXB.layers[0].text === 'CPU' && TXB.sel === 0, 'the text: ' + TXB.layers[0].text);
    txbMove(.1, 0); ok(Math.abs(TXB.layers[0].x - .6) < 1e-9, 'the chosen text did not move');
    // a still picture: drawn again only on a change (the loop driven by hand: a background page gets no rAF)
    txbLoop(); let d0 = TXB.draws; txbLoop(); txbLoop(); ok(TXB.draws === d0, 'a still, unchanged: not drawn again: ' + (TXB.draws - d0));
    ok(!TXB.raf, 'a still: the loop runs on with nothing to draw');
    txbSel(-1); ok(TXB.raf, 'a change of the chosen layer asks for no frame'); txbLoop(); ok(!TXB.raf && TXB.draws === d0 + 1, 'the choice: drawn once, then stopped'); d0 = TXB.draws;
    txbSel(0); txbLoop(); d0 = TXB.draws;
    txbMove(-.1, 0); txbLoop(); txbLoop(); ok(TXB.draws === d0 + 1, 'moved: drawn once: ' + (TXB.draws - d0));
    ti.value = 'GPU'; ti.dispatchEvent(new Event('input', { bubbles: true })); txbLoop(); ok(TXB.draws === d0 + 2, 'new text: drawn: ' + (TXB.draws - d0));
    document.body.classList.add('idle'); await wait(20); ti.value = 'CPU'; ti.dispatchEvent(new Event('input', { bubbles: true })); txbMove(.1, 0); txbLoop();
    ok(TXB.draws === d0 + 2, 'behind other windows: no frames: ' + (TXB.draws - d0));
    document.body.classList.remove('idle'); await wait(20); ok(TXB.draws === d0 + 3, 'back in front: drawn again: ' + (TXB.draws - d0));
    sent.length = 0; await txbMake();
    const o = sent.find(x => x.cmd === 'tryx_build');
    ok(o && o.id === '14' && o.ext === 'jpg' && o.data.startsWith('/9j/'), 'sent: ' + JSON.stringify(o && { ...o, data: o.data.slice(0, 8) }));
    ok(!$('#txb').classList.contains('hidden') && TXB?.src && TXB.layers.length === 1 && $('#txb-msg').textContent === t('txb.saved') && !$('#txb-go').disabled,
      'after the save the builder says saved on this PC and keeps the work: ' + $('#txb-msg').textContent);
    txbClose(); await fanEmit();
    ok(card().querySelector('.dev-media-name').textContent === 'tryx-14.jpg', 'the file: ' + card().querySelector('.dev-media-name').textContent);
    STATE.ext.devs.pop(); delete STATE.cfg['dev.14']; await fanEmit();
  });

  test('TRYX: the builder makes an mp4 of an animation that the browser itself plays, at the screen size', async () => {
    await fresh();
    STATE.ext.devs.push({ id: 14, kind: 'tryx', title: 'TRYX PANORAMA', name: 'TRYX PANORAMA', host: '18D1:2D04', sub: 0, leds: 1, per_led: 0, online: 1, enabled: 1, type: 'screen', info: 'TRYX PANORAMA · COM5 · USB' });
    STATE.cfg['dev.14'] = { kind: 'tryx' }; await fanEmit();
    $('#dev-st-14').closest('.card').querySelector('.dev-build').click();
    const frames = [];
    for (const [i, col] of ['#c33', '#3c3', '#33c'].entries()) {
      const c = document.createElement('canvas'); c.width = 200; c.height = 100; const x = c.getContext('2d'); x.fillStyle = col; x.fillRect(0, 0, 200, 100);
      frames.push({ bmp: await createImageBitmap(c), at: i * .2, dur: .2 });
    }
    TXB.src = { frames, w: 200, h: 100, dur: .6 };
    // where a run that never ends stopped: the builder's own line while it makes the video, then the video's load
    const name = document.title; let step = 'making';
    const shown = setInterval(() => { document.title = `${name} · ${step}: ${$('#txb-msg').textContent} · ${Math.round(performance.now() / 1000)} s`; }, 1000);
    try {
      sent.length = 0; await txbMake();
      const o = sent.find(x => x.cmd === 'tryx_build');
      ok(o && o.ext === 'mp4' && $('#txb-msg').textContent === t('txb.saved'), 'sent: ' + JSON.stringify(o && { ...o, data: o.data.slice(0, 8) }) + ' / ' + $('#txb-msg').textContent);
      const v = document.createElement('video'); v.muted = true; v.src = 'data:video/mp4;base64,' + o.data; step = 'the made mp4 loading';
      const err = await new Promise(r => { v.onloadeddata = () => r(''); v.onerror = () => r('error ' + v.error?.message); setTimeout(() => r('never loaded in 15 s'), 15000); });
      ok(!err && v.videoWidth === 1440 && v.videoHeight === 720 && Math.abs(v.duration - .6) < .15, `the mp4: ${err} ${v.videoWidth}x${v.videoHeight} ${v.duration} s`);
      v.removeAttribute('src'); v.load();
    } finally { clearInterval(shown); document.title = name; if (TXB) txbClose(); STATE.ext.devs.pop(); delete STATE.cfg['dev.14']; await fanEmit(); }
  });

  // a Corsair LCD (drv_corsairlcd.c): its pack "HKLCD1\0\0" + [u32 length, u16 ms, JPEG]..., read back as the driver does
  const clDev = info => ({ id: 15, kind: 'corsairlcd', title: 'Corsair LCD', name: 'Corsair iCUE LINK LCD', host: '1B1C:0C4E', sub: 0, leds: 1, per_led: 0, online: /busy$/.test(info) ? 0 : 1, enabled: 1, type: 'screen', info });
  const clFrames = b64 => {
    const b = Uint8Array.from(atob(b64), c => c.charCodeAt(0)), v = new DataView(b.buffer), out = [];
    if (new TextDecoder().decode(b.slice(0, 8)) !== 'HKLCD1\0\0') return null;
    for (let o = 8; o + 6 <= b.length;) { const n = v.getUint32(o, true); out.push({ ms: v.getUint16(o + 4, true), jpg: b.slice(o + 6, o + 6 + n) }); o += 6 + n; }
    return out;
  };
  const jpgSegs = j => {   // the markers up to SOS: [{m: 'c0', b: the segment's bytes}]
    const r = [{ m: 'd8' }]; let p = 2;
    while (p < j.length && j[p] === 0xff) { const m = j[p + 1], n = j[p + 2] << 8 | j[p + 3]; r.push({ m: m.toString(16), b: j.slice(p + 4, p + 2 + n) }); if (m === 0xda) break; p += 2 + n; }
    return r;
  };
  const clPixel = async (jpg, x, y) => { const c = document.createElement('canvas'); c.width = c.height = 480; const g = c.getContext('2d'); const b = await createImageBitmap(new Blob([jpg], { type: 'image/jpeg' })); g.drawImage(b, 0, 0); b.close(); return [...g.getImageData(x, y, 1, 1).data.slice(0, 3)]; };

  test('the check level (README facts): on the card and in Add before anything is added; one model checked is not the line; a kind with no fact has none', async () => {
    await fresh();
    STATE.ext.devs.push({ ...clDev(''), id: 16, kind: 'wooting', title: 'Wooting', name: 'Wooting 80HE', host: '31E3:1402', type: 'keyboard', leds: 80, per_led: 1 },
      { ...clDev(''), id: 17, kind: 'aura', title: 'ASUS Aura (board)', name: 'ROG logo', host: '0B05:19AF', type: 'board', leds: 3, per_led: 1 });
    await fanEmit();
    const chk = id => $('#dev-st-' + id)?.parentElement.querySelector('.dev-chk');   // the card's head: its name, state and kind
    ok(chk(16)?.textContent === t('chk.hw', 'Wooting 60HE v2') && /60HE v2/.test(t('chk.hw', 'Wooting 60HE v2')), 'Wooting: ' + chk(16)?.textContent);
    ok($('#dev-st-17') && !chk(17), 'a kind the README has no fact for got a level: ' + !!$('#dev-st-17') + ' [' + chk(17)?.outerHTML + ']');
    const ks = $('#man-kind');
    for (const [k, want] of [['wled', t('chk.sim')], ['nanoleaf', t('chk.hw', 'Nanoleaf Blocks')]]) {
      ks.value = k; manualHints(); ok(ks.value === k && $('#man-note').textContent.endsWith(want), k + ' in Add: ' + $('#man-note').textContent);
    }
    for (const L of ['ru', 'fr']) for (const key of ['chk.hw', 'chk.sim', 'chk.none']) ok(STR[L][key] && STR[L][key] !== STR.en[key], L + ' ' + key + ' missing');
    STATE.ext.devs = STATE.ext.devs.filter(d => d.id !== 16 && d.id !== 17); await fanEmit();   // the tests after it add their own 16
  });

  test('frames and sending (Help, Diagnostics): the core\'s measurements, a send rate from two readings, nothing sent', async () => {
    await fresh();
    const P0 = STATE.perf, d = STATE.ext.devs[0], li = () => [...$$('#perf-list li')].map(l => l.textContent);
    STATE.perf = { fps10: 0, chg10: 0, avg_us: 0, max_us: 0, want: 30 }; await fanEmit();
    ok(li()[0] === t('perf.wait'), 'before the first window: ' + li()[0]);
    STATE.perf = { fps10: 298, chg10: 51, avg_us: 1250, max_us: 14200, want: 30 };
    Object.assign(d, { ns: 1000, nf: 0 }); PERF.at = -Infinity; PERF.ns = {}; await fanEmit();
    ok(li()[0] === t('perf.loop', '29.8', 30, '5.1', '1.3', '14'), 'the loop line: ' + li()[0]);
    ok(li().includes(t('perf.dev.wait', d.name)), 'one reading is no rate yet: ' + li().join(' | '));
    Object.assign(d, { ns: 1060, nf: 2 }); PERF.at = performance.now() - 2000; await fanEmit();
    const row = li().find(s => s.startsWith(d.name + ':')), r = +(row.match(/([\d.]+)/) || [])[1];
    ok(r > 27 && r <= 30 && row === t('perf.dev', d.name, r.toFixed(1), 2), '60 frames over ~2 s: ' + row);
    const off = STATE.ext.devs.find(x => x.enabled && !x.online && !x.own && !x.held && !x.covered);
    ok(!off || li().includes(t('perf.dev.off', off.name || off.title, off.fails || 0)), 'a device not connected: ' + li().join(' | '));
    ok(STATE.ext.devs.filter(x => x.own || x.held || x.covered || !x.enabled).every(x => !li().some(s => s.startsWith((x.name || x.title) + ':'))), 'a device haku does not send to has a line');
    ok(!sent.some(o => o.cmd !== 'get'), 'showing the measurements sent: ' + JSON.stringify(sent.filter(o => o.cmd !== 'get')));
    for (const L of ['ru', 'fr']) for (const key of ['perf.title', 'perf.text', 'perf.loop', 'perf.wait', 'perf.dev', 'perf.dev.wait', 'perf.dev.off']) ok(STR[L][key] && STR[L][key] !== STR.en[key], L + ' ' + key + ' missing');
    STATE.perf = P0; delete d.ns; delete d.nf; await fanEmit();
  });

  test('check for problems (Help): hidden until asked, a row per kind with its reason and action, nothing sent or changed', async () => {
    await fresh();
    CHK.on = false; $('#dchk-list').classList.add('hidden'); await fanEmit();
    ok($('#dchk-list').classList.contains('hidden'), 'the list shows before Check is pressed');
    $('#dchk-run').click();
    const txt = () => $('#dchk-list').textContent.replace(/\s+/g, ' ');
    ok(!$('#dchk-list').classList.contains('hidden') && txt().includes('Bedside' + t('dev.offline') + t('dchk.off.net')), 'the mock\'s lamp not reachable: ' + txt());
    const D0 = STATE.ext.devs.map(d => ({ ...d })), B0 = STATE.bulbs.map(b => ({ ...b })), P0 = STATE.prof, W0 = STATE.fans.wd;
    try {
    STATE.ext.devs.forEach(d => d.online = 1); STATE.bulbs.forEach(b => b.online = 1); STATE.prof = { err: 0, id: 0, n: 0 }; STATE.fans.wd = [0, 0]; await fanEmit();
    ok(txt().trim() === t('dchk.none'), 'all reachable: ' + txt());
    const dev = id => STATE.ext.devs.find(d => d.id === id), kb = dev(2), gpu = dev(6), ram = dev(7), mouse = dev(10);
    STATE.ext.devs.push({ ...clDev('Corsair iCUE LINK LCD · screen · USB'), mx: 1 }); STATE.cfg['dev.15'] = { kind: 'corsairlcd', media: 'C:\\pics\\cat.hlcd' };
    STATE.ext.kinds.push({ kind: 'corsairlcd', title: 'Corsair LCD', per_led: 0 });   // drv_corsairlcd.c's title: its first word pairs it with OpenRGB's Corsair devices
    kb.online = 0; gpu.cap = 6; Object.assign(mouse, { cap: 4, online: 0 });
    STATE.ext.devs.push({ ...gpu, id: 16, name: 'Corsair iCUE Link System Hub', cap: 7, online: 0 });   // drv_openrgb.c same_as: in the list twice
    STATE.prof = { err: 1, id: 2, n: 1 }; STATE.fans.wd = [3, 0];
    sent.length = 0; await fanEmit();
    const rows = [...$$('#dchk-list .found-row')].map(r => ({ k: r.querySelector('.kind').textContent, s: r.querySelector('.what').textContent, a: r.querySelector('[data-a]').dataset.a }));
    const has = (c, why, todo, a) => rows.some(r => r.k === t('dchk.c.' + c) && r.s.includes(why) && r.s.includes(todo) && r.a === a);
    const all = rows.map(r => r.k + ' ' + r.s + ' [' + r.a + ']').join(' | ');
    ok(has('media', t('dchk.media', 'cat.hlcd'), t('dchk.media.do'), 'open'), 'a screen\'s file gone: ' + all);
    ok(has('off', kb.name, t('dchk.off.orgb'), 'open'), 'an OpenRGB device not reachable: ' + all);
    ok(has('two', t('cap.6'), t('dchk.cap6.do'), 'open'), 'one that is the same device as another: ' + all);
    ok(has('two', t('cap.7'), t('dchk.cap7.do'), 'open'), 'one controller in the list twice: ' + all);
    ok(has('two', t('dchk.pair', 'Corsair iCUE LINK LCD'), t('dchk.pair.do'), 'open') && rows.some(r => r.s.startsWith(ram.name)), 'the path question never answered: ' + all);
    ok(has('cap', mouse.name, t('dchk.cap4.do'), 'open') && !rows.some(r => r.k === t('dchk.c.off') && r.s.startsWith(mouse.name)), 'not supported, not told as unreachable too: ' + all);
    ok(has('left', t('prof.label'), t('dchk.prof.do'), 'prof'), 'a profile not saved: ' + all);
    ok(has('left', t('fans.wd.fail', 'QUADRO', 1), t('dchk.wd.do'), 'log'), 'fans not given back: ' + all);
    STATE.cfg['dev.7'] = { same: '' }; await fanEmit();
    ok(!$('#dchk-list').textContent.includes(t('dchk.pair.do')), 'None answered, still asked');
    ok(!sent.some(o => o.cmd !== 'get'), 'the check sent: ' + JSON.stringify(sent.filter(o => o.cmd !== 'get')));
    $('#dchk-list [data-a="log"]').click(); ok(sent.filter(o => o.cmd !== 'get').length === 1 && sent.at(-1).cmd === 'open' && sent.at(-1).what === 'log', 'the log button: ' + JSON.stringify(sent.at(-1)));
    for (const L of ['ru', 'fr']) for (const key of Object.keys(STR.en).filter(k => k.startsWith('dchk.'))) ok(STR[L][key] && STR[L][key] !== STR.en[key], L + ' ' + key + ' missing');
    } finally {   // a failed check above must not leave its devices to the tests after it
    STATE.ext.devs.splice(0, Infinity, ...D0); STATE.bulbs.splice(0, Infinity, ...B0); STATE.ext.kinds = STATE.ext.kinds.filter(k => k.kind !== 'corsairlcd');
    delete STATE.cfg['dev.15']; delete STATE.cfg['dev.7']; STATE.prof = P0; STATE.fans.wd = W0; CHK.on = false; $('#dchk-list').classList.add('hidden'); await fanEmit();
    }
  });

  test('Corsair LCD: a screen card with the builder and the follow switch, no theme; the program holding it is named', async () => {
    await fresh();
    STATE.ext.devs.push(clDev('Corsair iCUE LINK LCD · screen · USB')); STATE.cfg['dev.15'] = { kind: 'corsairlcd' }; await fanEmit();
    const card = () => $('#dev-st-15').closest('.card');
    ok(card().querySelector('.dev-build') && card().querySelector('.dev-media') && card().querySelector('.dev-follow')?.checked && !card().querySelector('.dev-theme'), 'the card: ' + card().innerHTML.slice(0, 200));
    ok(!card().querySelector('.live, .zone, .dev-type, .dev-cal, .dev-ident') && t('cl.note') !== 'cl.note' && card().textContent.includes(t('cl.note')), 'the screen card has light settings or no note');
    ok(t('cl.lights') !== 'cl.lights' && card().textContent.includes(t('cl.lights')), 'the screen card does not say where the cooler\'s lights are');   // report 182018bfd3
    ok(card().querySelector('.dev-chk')?.textContent === t('chk.none'), 'the check level on the card: ' + card().querySelector('.dev-chk')?.textContent);
    ok(gdWhyNot(STATE.ext.devs.at(-1)) === t('gd.t.screen'), 'the test colour offered for a screen');
    card().querySelector('.dev-follow').click(); ok(sets('dev.15', 'screen_follow').some(o => +o.v === 0), 'the switch did not save: ' + JSON.stringify(sent));
    STATE.ext.devs[STATE.ext.devs.length - 1] = clDev('iCUE.exe busy'); await fanEmit();
    ok($('#dev-st-15').textContent === t('cl.busy', 'iCUE'), 'busy: ' + $('#dev-st-15').textContent);
    ok(cfDev({ id: 'icue', run: 1 }) === 'wait' && cfDev({ id: 'icue', run: 0 }) !== 'wait', 'iCUE running not shown as making the screen wait');
    STATE.ext.devs.pop(); delete STATE.cfg['dev.15']; await fanEmit();
  });

  test('Corsair LCD: the builder makes a round 480x480 pack, black first, and hands it to the core; a TRYX after it has its shapes back', async () => {
    await fresh();
    STATE.ext.devs.push(clDev('Corsair iCUE LINK LCD · screen · USB')); STATE.cfg['dev.15'] = { kind: 'corsairlcd' }; await fanEmit();
    $('#dev-st-15').closest('.card').querySelector('.dev-build').click();
    ok(!$('#txb').classList.contains('hidden') && TXB.lcd && TXB.shape === 'round' && $('#txb-shape').closest('label').classList.contains('hidden'), 'the builder did not open round');
    const note = () => $('#txb [data-i18n^="txb.note"]').textContent;
    ok(t('txb.note.lcd') !== 'txb.note.lcd' && note() === t('txb.note.lcd'), 'the hint: ' + note());
    const c = document.createElement('canvas'); c.width = c.height = 400; c.getContext('2d').fillStyle = '#c33'; c.getContext('2d').fillRect(0, 0, 400, 400);
    await txbLoad(new File([await new Promise(r => c.toBlob(r, 'image/png'))], 'red.png', { type: 'image/png' }));
    sent.length = 0; await txbMake();
    const o = sent.find(x => x.cmd === 'tryx_build'), f = o && clFrames(o.data);
    ok(o && o.id === '15' && o.ext === 'hlcd' && f && f.length === 2 && f[0].ms === 1000, 'sent: ' + JSON.stringify(o && { ...o, data: o.data.slice(0, 12) }) + ' ' + JSON.stringify(f?.map(x => x.ms)));
    const black = await clPixel(f[0].jpg, 240, 240), mid = await clPixel(f[1].jpg, 240, 240), edge = await clPixel(f[1].jpg, 4, 4);
    ok(black.every(v => v < 16) && mid[0] > 160 && mid[1] < 90 && edge.every(v => v < 16), `frames: black ${black}, the middle ${mid}, the corner ${edge}`);
    ok(f.every(x => jpgSegs(x.jpg).map(s => s.m).join() === 'd8,db,c0,c4,da'), 'the pack\'s JPEGs are not the baseline kind: ' + f.map(x => jpgSegs(x.jpg).map(s => s.m)).join(' | '));
    ok($('#txb-msg').textContent === t('txb.saved.lcd'), 'the message: ' + $('#txb-msg').textContent);
    txbClose(); await fanEmit();
    ok($('#dev-st-15').closest('.card').querySelector('.dev-media-name').textContent === 'corsairlcd-15.hlcd' && !STATE.cfg['dev.15'].theme, 'the file: ' + JSON.stringify(STATE.cfg['dev.15']));
    STATE.ext.devs.pop(); delete STATE.cfg['dev.15'];
    STATE.ext.devs.push({ id: 14, kind: 'tryx', title: 'TRYX PANORAMA', name: 'TRYX PANORAMA', host: '18D1:2D04', sub: 0, leds: 1, per_led: 0, online: 1, enabled: 1, type: 'screen', info: 'TRYX PANORAMA · COM5 · USB' });
    STATE.cfg['dev.14'] = { kind: 'tryx' }; await fanEmit();
    $('#dev-st-14').closest('.card').querySelector('.dev-build').click();
    ok(!TXB.lcd && TXB.shape === '2:1' && $('#txb-shape').value === '2:1' && !$('#txb-shape').closest('label').classList.contains('hidden') && note() === t('txb.note'), 'the TRYX builder after the LCD: ' + note());
    txbClose(); STATE.ext.devs.pop(); delete STATE.cfg['dev.14']; await fanEmit();
  });

  test('Corsair LCD: the JPEG is Go-like baseline (no APPn, 4:2:0, Annex K Huffman tables) and decodes to the picture', async () => {
    const w = 480, h = 480, img = new ImageData(w, h);
    for (let i = 0; i < w * h; i++) img.data.set([(i % w) >> 1, (i / w | 0) >> 1, 200, 255], i * 4);
    const j = txbJpeg(img, 85), segs = jpgSegs(j), m = segs.map(s => s.m).join();
    ok(m === 'd8,db,c0,c4,da' && j[j.length - 2] === 0xff && j[j.length - 1] === 0xd9, 'markers: ' + m);
    const sof = segs.find(s => s.m === 'c0').b, dht = segs.find(s => s.m === 'c4').b;
    ok(sof.length === 15 && sof[0] === 8 && (sof[1] << 8 | sof[2]) === h && (sof[3] << 8 | sof[4]) === w && [sof[7], sof[10], sof[13]].join() === '34,17,17', 'SOF0: ' + [...sof]);
    const tabs = []; for (let p = 0; p < dht.length;) { const cnt = [...dht.slice(p + 1, p + 17)], n = cnt.reduce((a, b) => a + b); tabs.push({ tc: dht[p], cnt, vals: [...dht.slice(p + 17, p + 17 + n)] }); p += 17 + n; }
    const code = (tb, v) => { let c = 0, k = 0; for (let l = 1; l <= 16; l++, c <<= 1) for (let i = 0; i < tb.cnt[l - 1]; i++, c++) if (tb.vals[k++] === v) return c.toString(2).padStart(l, '0'); };
    const ac = new Set([0, 0xf0]); for (let r = 0; r < 16; r++) for (let s = 1; s <= 10; s++) ac.add(r << 4 | s);
    ok(tabs.map(x => x.tc + ':' + x.vals.length).join() === '0:12,16:162,1:12,17:162' && [tabs[1], tabs[3]].every(x => x.vals.every(v => ac.has(v)) && new Set(x.vals).size === ac.size),
      'DHT: ' + tabs.map(x => x.tc + ':' + x.vals.length));
    // the code words T.81 Annex K gives: EOB and ZRL for luma and chroma, the DC size 0
    ok([code(tabs[1], 0), code(tabs[1], 0xf0), code(tabs[3], 0), code(tabs[3], 0xf0), code(tabs[0], 0), code(tabs[2], 0)].join() === '1010,11111111001,00,1111111010,00,00', 'standard codes');
    const px = await Promise.all([[0, 0], [100, 300], [479, 479]].map(([x, y]) => clPixel(j, x, y)));
    ok(px.every((p, i) => { const [x, y] = [[0, 0], [100, 300], [479, 479]][i]; return Math.abs(p[0] - (x >> 1)) < 6 && Math.abs(p[1] - (y >> 1)) < 6 && Math.abs(p[2] - 200) < 6; }), 'decoded: ' + JSON.stringify(px));
  });

  test('Corsair LCD: an animation goes frame by frame at 25 a second, each with its time, black first', async () => {
    await fresh();
    STATE.ext.devs.push(clDev('Corsair iCUE LINK LCD · screen · USB')); STATE.cfg['dev.15'] = { kind: 'corsairlcd' }; await fanEmit();
    $('#dev-st-15').closest('.card').querySelector('.dev-build').click();
    const frames = [];
    for (const [i, col] of ['#c33', '#3c3', '#33c'].entries()) {
      const c = document.createElement('canvas'); c.width = c.height = 100; const x = c.getContext('2d'); x.fillStyle = col; x.fillRect(0, 0, 100, 100);
      frames.push({ bmp: await createImageBitmap(c), at: i * .2, dur: .2 });
    }
    TXB.src = { frames, w: 100, h: 100, dur: .6 };
    try {
      sent.length = 0; await txbMake();
      const o = sent.find(x => x.cmd === 'tryx_build'), f = o && clFrames(o.data);
      ok(f && f.length === 16 && f[0].ms === 1000 && f.slice(1).every(x => x.ms === 40), 'frames: ' + JSON.stringify(f?.map(x => x.ms)));
      const first = await clPixel(f[1].jpg, 240, 240), last = await clPixel(f[15].jpg, 240, 240);
      ok(first[0] > 160 && last[2] > 160, `the animation: first ${first}, last ${last}`);
    } finally { if (TXB) txbClose(); STATE.ext.devs.pop(); delete STATE.cfg['dev.15']; await fanEmit(); }
  });

  test('Corsair LCD live layouts (Pro): a template edited, undone, saved in the core format, picked for the screen, deleted in two steps; locked without Pro', async () => {
    await fresh();
    const pro0 = { ...STATE.pro }, D = () => $('#lcded'), B = s => $('#lcded-body ' + s), lines = () => (sent.find(o => o.cmd === 'lcd_save') || {}).kv || '';
    const field = (k, v) => { const i = B(`[data-k="${k}"]`); i.value = v; i.dispatchEvent(new Event('input', { bubbles: true })); i.dispatchEvent(new Event('change', { bubbles: true })); };
    STATE.ext.devs.push(clDev('Corsair iCUE LINK LCD · screen · USB')); STATE.cfg['dev.15'] = { kind: 'corsairlcd' }; await fanEmit();
    const card = () => $('#dev-st-15').closest('.card'), pick = () => card().querySelector('.dev-live');
    try {
      ok(pick() && [...pick().options].map(o => o.value).join() === '0' && card().querySelector('.dev-lcd') && card().textContent.includes(t('fans.beta')), 'the card: no layout choice, Layouts button or beta mark');
      card().querySelector('.dev-lcd').click(); await until(() => !D().classList.contains('hidden') && B('[data-act="new"]'), 'the layouts window');
      ok(B('.rules-list').textContent.includes(t('lcd.empty')) && document.activeElement === B('[data-act="new"]'), 'empty list or the focus not on New');
      // a template: its widgets, a 480 px stage, the values asked for while it is open
      field('tpl', 'monitoring'); B('[data-act="new"]').click();
      await until(() => LCD.ed && S.lcd && S.lcd.cpu_t > 0, 'the editor with the values');
      ok(LCD.ed.w.length === 6 && B('.lcd-stage').width === 480 && B('.lcd-stage').height === 480 && sent.some(o => o.cmd === 'lcd_watch'), 'the template or the stage: ' + LCD.ed.w.length);
      // add, undo, redo; Ctrl+Z on the stage is the editor's own
      B('[data-act="add"]').click(); ok(LCD.ed.w.length === 7 && LCD.sel === 6, 'not added');
      B('[data-act="undo"]').click(); ok(LCD.ed.w.length === 6, 'not undone');
      B('[data-act="redo"]').click(); ok(LCD.ed.w.length === 7, 'not redone');
      B('.lcd-stage').focus(); key(B('.lcd-stage'), 'z', true); ok(LCD.ed.w.length === 6 && UNDO.length === 0, 'Ctrl+Z on the stage');
      // picked, moved by the keys on the grid of 10, duplicated, sent to the back; a missing value shows "no data"
      B('[data-act="sel"][data-n="0"]').click(); B('.lcd-stage').focus();
      const x0 = LCD.ed.w[0].x; key(B('.lcd-stage'), 'ArrowRight'); ok(LCD.ed.w[0].x === x0 + 10, 'the arrow on the grid: ' + LCD.ed.w[0].x);
      B('[data-act="dup"]').click(); ok(LCD.ed.w.length === 7 && LCD.sel === 1 && LCD.ed.w[1].src === 'cpu_t', 'not duplicated');
      ok(lcdVal({ src: 'gpu_t', unit: 'c' }).txt === '61°C' && lcdVal({ src: 'cpu_t', unit: 'f' }).txt === '130°F', 'the units: ' + lcdVal({ src: 'cpu_t', unit: 'f' }).txt);
      const L0 = S.lcd; S.lcd = { ...L0, gpu_t: null, music: 0 };
      ok(lcdVal({ src: 'gpu_t', unit: 'c' }).txt === t('lcd.nodata') && lcdVal({ src: 'music', unit: '-' }).txt === t('lcd.nodata'), 'a missing value not said');
      S.lcd = L0;
      // Escape with changes asks first; a failed save keeps the editor and says why
      key(B('.lcd-stage'), 'Escape'); ok(LCD.ed && B('.re-err').textContent === t('lcd.discard'), 'Escape threw the changes away');
      field('name', '<b>Mon</b>'); window.mockLcdFail = 'save'; sent.length = 0; B('[data-act="save"]').click();
      await until(() => LCD.ed && !LCD.wait && B('.re-err').textContent === t('lcd.err.save'), 'the error in the editor');
      window.mockLcdFail = '';
      // saved: the core's lines, the name kept as text, the editor back to the list on its Edit
      sent.length = 0; B('[data-act="save"]').click();
      await until(() => !LCD.ed && cv('lcd.1', 'name', '') === '<b>Mon</b>', 'saved');
      const kv = lines().split('\n');
      ok(kv[0] === 'name=<b>Mon</b>' && kv.includes('v=1') && kv.includes('pages=1') && kv.includes('bg1=000000') && kv.filter(l => /^w\d+=/.test(l)).length === 7
        && kv.every(l => !/^w/.test(l) || /^w\d+=1 (cpu_t|gpu_t|cpu_l|gpu_l|mem) (text|bar|ring|graph) \d+ \d+ \d+ \d+ [0-9A-F]{6} \d+ [cf-]$/.test(l)), 'sent: ' + lines());
      ok(document.activeElement.dataset.act === 'edit' && document.activeElement.dataset.n === '1' && !B('.rule b').innerHTML.includes('<b>'), 'the focus or the name as markup');
      // the screen's choice offers it and saves it with the device
      await until(() => [...pick().options].some(o => o.value === '1'), 'the layout offered on the card');
      pick().value = '1'; pick().dispatchEvent(new Event('change', { bubbles: true })); ok(sets('dev.15', 'live').some(o => o.v === '1'), 'the choice not saved');
      // without Pro: no new ones, no editing, the choice locked, deleting still possible
      Object.assign(STATE.pro, { on: 0, state: 'off' }); emit(STATE); await wait(60);
      ok(B('.rules-lock') && B('[data-act="new"]').disabled && B('[data-act="edit"]').disabled && !B('[data-act="del"]').disabled && pick().disabled, 'not locked without Pro');
      Object.assign(STATE.pro, pro0); emit(STATE); await wait(60);
      ok(!B('.rules-lock') && !B('[data-act="edit"]').disabled && !pick().disabled, 'still locked with Pro back');
      // deleted in two steps; the screen showing it shows none
      B('[data-act="del"][data-n="1"]').click(); ok(LCD.sure === 1 && cv('lcd.1', 'name', ''), 'deleted at the first click');
      B('[data-act="del"][data-n="1"]').click(); await until(() => !cv('lcd.1', 'name', '') && cv('dev.15', 'live', '') === '0', 'deleted');
      ok(B('.rules-list').textContent.includes(t('lcd.empty')), 'the list after deleting');
      key(document.body, 'Escape'); ok(D().classList.contains('hidden'), 'Escape did not close the window');
      // the core refuses what is not its format (the page is not trusted with it)
      sent.length = 0; window.chrome.webview.postMessage(JSON.stringify({ cmd: 'lcd_save', n: '0', req: 'x1', kv: 'name=X\nw1=1 time ring 0 0 50 50 FFFFFF 20 -' }));
      await wait(80); ok(!cv('lcd.1', 'name', ''), 'a ring of the time saved');
    } finally {
      window.mockLcdFail = ''; Object.assign(STATE.pro, pro0);
      for (let i = 1; i <= 6; i++) delete STATE.cfg['lcd.' + i];
      if (!$('#lcded').classList.contains('hidden')) { LCD.leave = 1; lcdClose(); }
      STATE.ext.devs.pop(); delete STATE.cfg['dev.15']; delete STATE.lcd; await fanEmit();
    }
  });

  test('Corsair LCD: an animation\'s pack lets the page run between frames, and Cancel stops it with nothing sent', async () => {
    await fresh();
    STATE.ext.devs.push(clDev('Corsair iCUE LINK LCD · screen · USB')); STATE.cfg['dev.15'] = { kind: 'corsairlcd' }; await fanEmit();
    $('#dev-st-15').closest('.card').querySelector('.dev-build').click();
    const c = document.createElement('canvas'); c.width = c.height = 100; c.getContext('2d').fillStyle = '#c33'; c.getContext('2d').fillRect(0, 0, 100, 100);
    TXB.src = { frames: [{ bmp: await createImageBitmap(c), at: 0, dur: 2 }], w: 100, h: 100, dur: 2 };   // 50 frames
    try {
      sent.length = 0; const p = txbMake();
      await wait(0);   // a timer of the page's: before the fix the whole pack ran first, the page frozen
      ok(TXB.busy && TXB.stage === 'pack' && !$('#txb-cancel').disabled, 'the pack did not let the page run: ' + TXB.stage + ' ' + $('#txb-msg').textContent);
      $('#txb-cancel').click(); await p;
      ok(!sent.some(x => x.cmd === 'tryx_build') && $('#txb-msg').textContent === t('txb.stopped') && !TXB.busy, 'after Cancel: ' + $('#txb-msg').textContent);
    } finally { if (TXB) txbClose(); STATE.ext.devs.pop(); delete STATE.cfg['dev.15']; await fanEmit(); }
  });

  // the builder open on a TRYX, and a stand-in ImageDecoder: a file's text names its plan { n, w, h, fail, hold }, frame i
  // waiting for hold[i]; it counts the decoders and frames it made and closed, and keeps every bitmap made meanwhile
  const txbOn = async () => {
    STATE.ext.devs.push({ id: 14, kind: 'tryx', title: 'TRYX PANORAMA', name: 'TRYX PANORAMA', host: '18D1:2D04', sub: 0, leds: 1, per_led: 0, online: 1, enabled: 1, type: 'screen', info: 'TRYX PANORAMA · COM5 · USB' });
    STATE.cfg['dev.14'] = { kind: 'tryx', media: 'old.jpg' }; await fanEmit();
    $('#dev-st-14').closest('.card').querySelector('.dev-build').click();
  };
  // after a TRYX test, passed or failed: 1. stop a making as Cancel does, and a save the core never answered, 2. let the
  // frames the test held go, 3. wait in bounded real time for the making and the picks (ops) to end, 4. put the stand-ins
  // back, 5. close the builder. One that never ends leaves the page broken: the run stops there (the loop at the bottom)
  const txbOff = async (log, ...ops) => {
    const B = TXB;
    if (B?.rec) txbClose();
    B?.wait?.done({ ok: 0, err: 'wait' });
    log?.release?.();
    let over = 0; Promise.all(ops.map(o => Promise.resolve(o).catch(() => {}))).then(() => { over = 1; });
    for (const end = Date.now() + 5000; (!over || B?.busy) && Date.now() < end;) await wait(10);
    log?.restore();
    if (!over || B?.busy) throw Object.assign(new Error('the clean-up: ' + (B?.busy ? 'the making never ended, at ' + B.stage : 'a pick never ended')), { broken: 1 });
    if (TXB) txbClose(); STATE.ext.devs.pop(); delete STATE.cfg['dev.14']; await fanEmit();
  };
  const fakeDecoder = plans => {
    const real = { D: window.ImageDecoder, cib: window.createImageBitmap }, log = { dec: 0, decClosed: 0, imgs: 0, imgClosed: 0, bmps: [] };
    window.ImageDecoder = class {
      static isTypeSupported() { return Promise.resolve(true); }
      constructor({ data }) { this.p = plans[new TextDecoder().decode(data)]; log.dec++; this.tracks = { ready: Promise.resolve(), selectedTrack: { frameCount: this.p.n } }; }
      async decode({ frameIndex: i }) {
        await this.p.hold?.[i];
        if (i === this.p.fail) throw new Error('a broken frame');
        const c = document.createElement('canvas'); c.width = this.p.w; c.height = this.p.h; log.imgs++;
        return { image: Object.assign(c, { duration: 1e5, displayWidth: c.width, displayHeight: c.height, close() { log.imgClosed++; } }) };
      }
      close() { log.decClosed++; }
    };
    window.createImageBitmap = async (...a) => { const b = await real.cib.call(window, ...a); log.bmps.push(b); return b; };
    log.restore = () => { window.ImageDecoder = real.D; window.createImageBitmap = real.cib; };
    log.release = () => Object.values(plans).forEach(p => Object.values(p.hold || {}).forEach(g => g.go()));
    log.tidy = () => log.dec === log.decClosed && log.imgs === log.imgClosed;
    return log;
  };
  const gif = k => new File([k], k + '.gif', { type: 'image/gif' });
  const gate = () => { let go; const p = new Promise(r => { go = r; }); p.go = go; return p; };
  const shut = b => b.width === 0;   // a closed ImageBitmap has no size

  test('TRYX: a failed save on the PC keeps the old file, the settings and the work, and the same work saves on a retry', async () => {
    await fresh(); await txbOn();
    try {
      $('#txb-text').click();
      const c = document.createElement('canvas'); c.width = 300; c.height = 150;
      await txbLoad(new File([await new Promise(r => c.toBlob(r, 'image/png'))], 'a.png', { type: 'image/png' }));
      const src = TXB.src;
      for (const x of ['open', 'write', 'replace']) {
        window.mockTryxFail = x; sent.length = 0;
        const p = txbMake(); await wait(20); emit({ type: 'tryx_built', req: 'not-this-one', ok: 1, err: '' }); await p;
        ok(sent.some(o => o.cmd === 'tryx_build' && o.req), 'no request id: ' + JSON.stringify(sent.map(o => o.cmd)));
        ok($('#txb-msg').textContent === t('txb.nosave', t('txb.e.' + x)) && $('#txb-msg').classList.contains('warn'), x + ': ' + $('#txb-msg').textContent);
        ok(!$('#txb').classList.contains('hidden') && TXB.src === src && !shut(src.bmp) && TXB.layers.length === 1 && !$('#txb-go').disabled, x + ': the work was lost');
        ok(STATE.cfg['dev.14'].media === 'old.jpg' && STATE.cfg['dev.14'].theme === undefined, x + ': the settings changed: ' + JSON.stringify(STATE.cfg['dev.14']));
      }
      window.mockTryxFail = null; await txbMake();
      ok($('#txb-msg').textContent === t('txb.saved') && !$('#txb-msg').classList.contains('warn') && /tryx-14\.jpg$/.test(STATE.cfg['dev.14'].media) && TXB.src === src, 'the retry: ' + $('#txb-msg').textContent + ' ' + STATE.cfg['dev.14'].media);
    } finally { window.mockTryxFail = null; await txbOff(); }
  });

  test('TRYX: of two picks the newer one wins whichever ends first, the other frees what it made, and nothing saves meanwhile', async () => {
    await fresh(); await txbOn();
    const A = { n: 3, w: 200, h: 100, hold: { 1: gate() } }, B = { n: 2, w: 120, h: 60 }, log = fakeDecoder({ A, B }); let a = null;
    try {
      a = txbLoad(gif('A')); await until(() => log.bmps.length, 'the first frame of A');
      ok($('#txb-go').disabled && $('#txb-msg').textContent === t('txb.loading'), 'no loading state');
      sent.length = 0; await txbMake(); ok(!sent.some(o => o.cmd === 'tryx_build'), 'it saved while loading');
      await txbLoad(gif('B')); const bBmps = TXB.src.frames.map(f => f.bmp);
      ok(TXB.src.w === 120 && TXB.src.frames.length === 2 && !$('#txb-go').disabled && $('#txb-msg').textContent === t('txb.anim', .2), 'B: ' + $('#txb-msg').textContent);
      A.hold[1].go(); await a;
      ok(TXB.src.w === 120 && bBmps.every(b => !shut(b)) && $('#txb-msg').textContent === t('txb.anim', .2), 'A, ending last, took over: ' + $('#txb-msg').textContent);
      ok(log.bmps.length >= 3 && log.bmps.filter(b => !bBmps.includes(b)).every(shut) && log.tidy(), 'A left something open: ' + JSON.stringify(log));
      ok(!$('#txb-go').disabled, 'saving stayed off');
    } finally { await txbOff(log, a); }
  });

  test('TRYX: a pick that breaks after a newer one loaded leaves the newer one as it is', async () => {
    await fresh(); await txbOn();
    const A = { n: 4, w: 200, h: 100, fail: 2, hold: { 1: gate() } }, B = { n: 2, w: 120, h: 60 }, log = fakeDecoder({ A, B }); let a = null;
    try {
      a = txbLoad(gif('A')); await until(() => log.bmps.length, 'the first frame of A');
      await txbLoad(gif('B')); const src = TXB.src;
      A.hold[1].go(); await a;
      ok(TXB.src === src && src.frames.every(f => !shut(f.bmp)) && $('#txb-msg').textContent === t('txb.anim', .2) && !$('#txb-go').disabled, 'B was touched: ' + $('#txb-msg').textContent);
      ok(log.bmps.filter(b => !src.frames.some(f => f.bmp === b)).every(shut) && log.tidy(), 'A left something open: ' + JSON.stringify(log));
    } finally { await txbOff(log, a); }
  });

  test('TRYX: closing the builder after the first frame stops the decoding, frees it all, and the builder opens again ready', async () => {
    await fresh(); await txbOn();
    const A = { n: 5, w: 200, h: 100, hold: { 1: gate() } }, log = fakeDecoder({ A }); let a = null;
    try {
      // frame 1 is held: once the first bitmap is there, no other can come
      a = txbLoad(gif('A')); await until(() => log.bmps.length, 'the first frame');
      ok(log.bmps.length === 1, 'the first frame: ' + log.bmps.length);
      txbClose(); ok(!TXB && $('#txb').classList.contains('hidden'), 'it did not close while loading');
      A.hold[1].go(); await a;
      ok(log.imgs <= 2 && log.bmps.every(shut) && log.tidy() && !TXB, 'after closing: ' + JSON.stringify(log));
      $('#dev-st-14').closest('.card').querySelector('.dev-build').click();
      ok(TXB && !TXB.src && !$('#txb-go').disabled && $('#txb-msg').textContent === '', 'reopened: ' + $('#txb-msg').textContent);
    } finally { await txbOff(log, a); }
  });

  test('TRYX: a frame breaking halfway frees the frames made, closes the decoder and keeps the picture there before', async () => {
    await fresh(); await txbOn();
    const S = { n: 1, w: 300, h: 150 }, E = { n: 5, w: 200, h: 100, fail: 2 }, log = fakeDecoder({ S, E });
    try {
      await txbLoad(gif('S')); const src = TXB.src;
      ok(src.bmp && src.w === 300 && !src.dur, 'the still: ' + JSON.stringify(src));
      await txbLoad(gif('E'));
      ok(TXB.src === src && !shut(src.bmp) && $('#txb-msg').textContent === t('txb.bad') && $('#txb-msg').classList.contains('warn') && !$('#txb-go').disabled, 'after the broken one: ' + $('#txb-msg').textContent);
      const made = log.bmps.filter(b => b !== src.bmp);
      ok(made.length === 2 && made.every(shut) && log.tidy(), 'left open: ' + JSON.stringify(log));
    } finally { await txbOff(log); }
  });

  test('TRYX: big animation frames come down to the screen size and past the memory cap the animation is cut short, saying so', async () => {
    await fresh(); await txbOn();
    const L = { n: 40, w: 2880, h: 2880 }, log = fakeDecoder({ L });
    try {
      await txbLoad(gif('L')); const s = TXB.src;
      ok(s.w === 1440 && s.h === 1440, 'not scaled down: ' + s.w + 'x' + s.h);
      ok(s.frames.length === 32 && s.frames.length * 1440 * 1440 * 4 <= 256 << 20, 'frames kept: ' + s.frames.length);
      ok($('#txb-msg').textContent === t('txb.cut', 3.2) && $('#txb-msg').classList.contains('warn') && !$('#txb-go').disabled, 'the message: ' + $('#txb-msg').textContent);
      ok(log.bmps.length === 33 && shut(log.bmps[32]) && log.tidy(), 'the frame over the cap: ' + JSON.stringify({ n: log.bmps.length, dec: log.dec, decClosed: log.decClosed }));
      txbClose(); ok(log.bmps.every(shut), 'closing left frames open');
    } finally { await txbOff(log); }
  });

  // a stand-in VideoEncoder and VideoFrame (plan: the encode call that throws, a failing flush), counting what was made
  // and closed; frames come from a timer, as a hidden pane runs none. The work a broken or stopped video must leave as it was
  const fakeEncoder = (plan = {}) => {
    const real = { E: window.VideoEncoder, F: window.VideoFrame, raf: window.requestAnimationFrame, caf: window.cancelAnimationFrame, draw: window.txbDraw };
    const log = { enc: 0, encClosed: 0, frames: 0, framesClosed: 0, encoded: 0, draws: 0, previews: 0 };
    window.VideoEncoder = class {
      static isConfigSupported() { return Promise.resolve({ supported: true }); }
      constructor({ output }) { this.out = output; this.state = 'unconfigured'; this.encodeQueueSize = 0; log.enc++; }
      configure() { this.state = 'configured'; }
      encode(f, o) {
        if (++log.encoded === plan.encode) throw new Error('encode broke');
        this.out({ byteLength: 4, timestamp: f.timestamp, type: o.keyFrame ? 'key' : 'delta', copyTo: b => b.set([0, 0, 0, 1]) }, { decoderConfig: { description: new Uint8Array([1, 66, 0, 40]) } });
      }
      // 'hold': pending until the encoder is closed, then an AbortError, as a real one does
      flush() { return plan.flush === 'hold' ? new Promise((r, no) => { this.held = no; }) : plan.flush ? Promise.reject(new Error('flush broke')) : Promise.resolve(); }
      close() { this.state = 'closed'; log.encClosed++; this.held?.(new DOMException('closed', 'AbortError')); }
    };
    window.VideoFrame = class { constructor(c, { timestamp }) { this.timestamp = timestamp; log.frames++; } close() { log.framesClosed++; } };
    window.requestAnimationFrame = cb => setTimeout(() => cb(performance.now()), 16); window.cancelAnimationFrame = clearTimeout;
    window.txbDraw = (c, tt, sel) => { if (sel) log.previews++; else if (++log.draws === plan.draw) throw new Error('draw broke'); return real.draw(c, tt, sel); };
    log.restore = () => { window.VideoEncoder = real.E; window.VideoFrame = real.F; window.requestAnimationFrame = real.raf; window.cancelAnimationFrame = real.caf; window.txbDraw = real.draw; };
    log.tidy = () => log.enc === log.encClosed && log.frames === log.framesClosed;
    return log;
  };
  const within = (p, ms = 4000) => Promise.race([p, wait(ms).then(() => { throw new Error('it never ended: busy=' + TXB?.busy + ', at ' + TXB?.stage); })]);
  const txbAnim = async dur => { await txbOn(); $('#txb-text').click(); txbZoom(2);
    const frames = [];
    for (let i = 0; i < 3; i++) { const c = document.createElement('canvas'); c.width = 400; c.height = 200; frames.push({ bmp: await createImageBitmap(c), at: i * dur / 3, dur: dur / 3 }); }
    TXB.src = { frames, w: 400, h: 200, dur }; TXB.cx = .4; txbClamp(); return TXB.src; };
  const txbKept = async (src, log, why) => {
    const B = TXB, p = log.previews;
    ok(B && !B.busy && B.src === src && src.frames.every(f => !shut(f.bmp)) && B.layers.length === 1 && B.z === 2 && Math.abs(B.cx - .4) < 1e-9 && B.shape === '2:1', why + ': the work changed');
    ok(['#txb-go', '#txb-src', '#txb-cancel', '#txb-x', '#txb-shape', '#txb-zoom'].every(s => !$(s).disabled) && !$('#txb').classList.contains('hidden'), why + ': the builder is not usable');
    // the preview draws each new frame of the animation (one lasts dur / frames): the loop must run and draw the next one
    ok(B.raf, why + ': the preview loop stopped'); await until(() => log.previews > p, why + ': the next preview frame');
  };

  test('TRYX: a video frame failing to encode, the first or the second, ends the making, frees the encoder and every frame, keeps the work, and a retry saves', async () => {
    await fresh(); let log = null;
    try {
      const src = await txbAnim(1.5);   // long enough for a second frame on a slow PC
      for (const n of [1, 2]) {
        log = fakeEncoder({ encode: n }); sent.length = 0;
        await within(txbMake());
        ok($('#txb-msg').textContent === t('txb.fail', 'encode broke') && $('#txb-msg').classList.contains('warn'), n + ': ' + $('#txb-msg').textContent);
        ok(log.tidy() && log.encoded === n && !sent.some(o => o.cmd === 'tryx_build'), n + ': left open or sent: ' + JSON.stringify(log));
        await txbKept(src, log, 'frame ' + n); log.restore(); log = null;
      }
      log = fakeEncoder(); sent.length = 0; await within(txbMake());
      const o = sent.find(x => x.cmd === 'tryx_build');
      ok(o && o.ext === 'mp4' && $('#txb-msg').textContent === t('txb.saved') && !$('#txb-msg').classList.contains('warn') && log.tidy() && log.frames > 2, 'the retry: ' + $('#txb-msg').textContent + ' ' + JSON.stringify(log));
    } finally { await txbOff(log); }
  });

  test('TRYX: drawing a frame or the flush failing ends the making with the reason and frees it all', async () => {
    await fresh(); let log = null;
    try {
      const src = await txbAnim(1.5);   // long enough for a second frame on a slow PC
      for (const [plan, e] of [[{ draw: 1 }, 'draw broke'], [{ draw: 2 }, 'draw broke'], [{ flush: 1 }, 'flush broke']]) {
        log = fakeEncoder(plan); sent.length = 0;
        await within(txbMake());
        ok($('#txb-msg').textContent === t('txb.fail', e) && log.tidy() && !sent.some(o => o.cmd === 'tryx_build'), JSON.stringify(plan) + ': ' + $('#txb-msg').textContent + ' ' + JSON.stringify(log));
        await txbKept(src, log, JSON.stringify(plan)); log.restore(); log = null;
      }
    } finally { await txbOff(log); }
  });

  test('TRYX: Cancel or Escape while the video is made stops it, frees it, saves nothing, keeps the work; one making at a time; a retry saves', async () => {
    await fresh(); let log = null; const now = performance.now;
    try {
      const src = await txbAnim(1.5);
      for (const how of ['cancel', 'escape', 'cross']) {
        log = fakeEncoder(); sent.length = 0;
        // the making's clock 10x slower until the click: a slow PC stalling before it must not let the video end first
        const s0 = now.call(performance); performance.now = () => s0 + (now.call(performance) - s0) / 10;
        const p = txbMake(); await until(() => log.frames > 0, how + ': the first video frame');
        ok(TXB.busy && TXB.stage === 'frames' && !$('#txb-cancel').disabled && !$('#txb-x').disabled && $('#txb-go').disabled && $('#txb-src').disabled, how + ': while making: ' + JSON.stringify(log));
        await txbMake(); ok(log.enc === 1, how + ': a second making started');
        $('#txb').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); ok(!TXB.stop, how + ': a click beside the builder stopped it');
        if (how === 'cancel') $('#txb-cancel').click(); else if (how === 'cross') $('#txb-x').click(); else key(document.body, 'Escape');
        performance.now = now;
        await within(p);
        ok($('#txb-msg').textContent === t('txb.stopped') && !$('#txb-msg').classList.contains('warn'), how + ': ' + $('#txb-msg').textContent);
        ok(log.tidy() && !sent.some(o => o.cmd === 'tryx_build') && log.draws < 60, how + ': left open, sent or ran on: ' + JSON.stringify(log));
        await txbKept(src, log, how); log.restore(); log = null;
      }
      log = fakeEncoder(); sent.length = 0; await within(txbMake(), 6000);
      ok(sent.some(o => o.cmd === 'tryx_build') && $('#txb-msg').textContent === t('txb.saved') && log.tidy(), 'the retry: ' + $('#txb-msg').textContent);
    } finally { performance.now = now; await txbOff(log); }
  });

  test('TRYX: once the video is handed to the core, Cancel is off and never says it stopped what the core may have saved', async () => {
    await fresh(); const log = fakeEncoder();
    try {
      const src = await txbAnim(.3); sent.length = 0; const p = txbMake();
      await until(() => sent.some(o => o.cmd === 'tryx_build'), 'the video handed to the core');
      ok(TXB.busy && $('#txb-cancel').disabled && $('#txb-x').disabled && $('#txb-msg').textContent === t('txb.saving'), 'while saving: ' + $('#txb-msg').textContent);
      txbClose(); key(document.body, 'Escape');
      await within(p);
      ok($('#txb-msg').textContent === t('txb.saved') && !$('#txb').classList.contains('hidden') && log.tidy(), 'after: ' + $('#txb-msg').textContent);
      await txbKept(src, log, 'saved');
    } finally { await txbOff(log); }
  });

  test('TRYX: Cancel while the encoder flushes closes it and ends at once, nothing left unhandled or sent, the work kept; a retry saves', async () => {
    await fresh(); let log = fakeEncoder({ flush: 'hold' }), loose = [];
    const seen = e => loose.push(String(e.reason)); window.addEventListener('unhandledrejection', seen);
    try {
      const src = await txbAnim(.3); sent.length = 0; const p = txbMake();
      await until(() => TXB.stage === 'flush', 'the flush');
      ok(!log.encClosed && !$('#txb-cancel').disabled, 'before Cancel: ' + JSON.stringify(log));
      $('#txb-cancel').click(); await within(p, 1000);
      ok($('#txb-msg').textContent === t('txb.stopped') && !$('#txb-msg').classList.contains('warn') && log.tidy() && !sent.some(o => o.cmd === 'tryx_build'), 'after Cancel: ' + $('#txb-msg').textContent + ' ' + JSON.stringify(log));
      await txbKept(src, log, 'flush'); log.restore();
      ok(!loose.length, 'unhandled: ' + loose);
      log = fakeEncoder(); await within(txbMake());
      ok(sent.some(o => o.cmd === 'tryx_build') && $('#txb-msg').textContent === t('txb.saved') && log.tidy(), 'the retry: ' + $('#txb-msg').textContent);
    } finally { window.removeEventListener('unhandledrejection', seen); await txbOff(log); }
  });

  test('TRYX: Cancel while the video is read for sending stops the read, and the read ending after it sends nothing', async () => {
    await fresh(); const log = fakeEncoder(), real = window.FileReader, go = gate(), rd = { reads: 0, aborts: 0, late: 0 };
    // a read held until go, that ends even after abort(): only the builder may ignore it
    window.FileReader = class { readAsDataURL() { rd.reads++; go.then(() => { this.result = 'data:video/mp4;base64,AAAA'; rd.late++; this.onload?.(); }); } abort() { rd.aborts++; } };
    try {
      const src = await txbAnim(.3); sent.length = 0; const p = txbMake();
      await until(() => rd.reads, 'the read');
      ok(TXB.stage === 'read' && !$('#txb-cancel').disabled, 'while reading: ' + TXB.stage);
      $('#txb-cancel').click(); await within(p, 1000);
      go.go(); await until(() => rd.late, 'the read ending');
      ok(rd.aborts === 1 && $('#txb-msg').textContent === t('txb.stopped') && !sent.some(o => o.cmd === 'tryx_build') && log.tidy(), 'after: ' + $('#txb-msg').textContent + ' ' + JSON.stringify(rd));
      await txbKept(src, log, 'read');
    } finally { window.FileReader = real; go.go(); await txbOff(log); }
  });

  test('OpenRGB: a board whose connectors have 0 LEDs says it needs setup, even switched off, and opens its LED counts', async () => {
    await fresh();
    STATE.ext.devs.push({ id: 15, kind: 'openrgb', title: 'OpenRGB', name: 'X870E', host: '127.0.0.1', sub: 5, leds: 0, per_led: 1, online: 0, enabled: 0, type: 'board', info: 'OpenRGB · set the LEDs on its connectors', zones: 'Addressable RGB Header 1:0:0:120|Addressable RGB Header 2:0:0:120' });
    STATE.cfg['dev.15'] = { kind: 'openrgb', enabled: '0' }; await fanEmit();
    ok($('#dev-st-15').textContent === t('zones.need'), 'the status: ' + $('#dev-st-15').textContent);
    ok($('#dev-st-15').closest('.card').querySelector('details.dev-adv').open, 'the LED counts are not open');
    STATE.ext.devs.pop(); delete STATE.cfg['dev.15']; await fanEmit();
  });

  test('keyboard: 60% / TKL / full size picked by its key count, the keys lit in reading order from a thinned-out frame', async () => {
    ok(KB[60].keys.length === 61 && KB.tkl.keys.length === 87 && KB.full.keys.length === 104, 'the key counts: ' + [KB[60], KB.tkl, KB.full].map(l => l.keys.length));
    const pick = n => Object.keys(KB).find(k => KB[k] === kbLayout(n));
    ok([1, 24, 25, 61, 68, 69, 70, 84, 87, 95, 96, 104, 160].map(pick).join() === 'full,full,60,60,60,60,tkl,tkl,tkl,tkl,full,full,full', 'the thresholds: ' + [1, 24, 25, 61, 68, 69, 70, 84, 87, 95, 96, 104, 160].map(pick));
    ok(KB.full.keys.every(([x, y, w, h]) => x + 14 + w <= KB.full.w - 10 && y + 14 + h <= KB.full.h - 10), 'a key off the plate');
    // 104 LEDs come thinned out to 52 colours: the first key from the first, the last key from the last
    const cv_ = Object.assign(document.createElement('canvas'), { width: 868, height: 345 }), c = cv_.getContext('2d');
    const cols = [...Array(52)].map((_, i) => i === 0 ? '#ff0000' : i === 51 ? '#00ff00' : '#000000');
    drawFixture(c, 0, 0, 868, 345, 'keyboard', cols, true, 104);
    const L = KB.full, s = Math.min(868 * .95 / L.w, 345 * .8 / L.h), ox = 434 - L.w * s / 2, oy = 172.5 - L.h * s / 2;
    const px = ([x, y, w, h]) => [...c.getImageData(Math.round(ox + (14 + x + w / 2) * s), Math.round(oy + (14 + y + h / 2) * s), 1, 1).data];
    const [first, last, mid] = [px(L.keys[0]), px(L.keys[103]), px(L.keys[50])];
    ok(first[0] > 100 && first[1] < 40, 'Esc not red: ' + first);
    ok(last[1] > 100 && last[0] < 40, 'Num . not green: ' + last);
    ok(mid[0] < 80 && mid[1] < 80, 'an unlit key lit: ' + mid);
    // the tile is as wide as the layout
    await fresh();
    const it = () => heroItems(true).find(i => i.key === 'ext2').w, dv = STATE.ext.devs.find(d => d.id === 2), keep = dv.leds, full = it();
    dv.leds = 61; await fanEmit(); const small = it();
    dv.leds = keep; await fanEmit();
    ok(full > small && Math.abs(full - KB.full.w / KB.full.h * .85) < 1e-9, 'the tile widths: ' + full + ' / ' + small);
  });

  test('calibrate: each ARGB connector of a board gets its own step, its ends counted from where it starts', async () => {
    await fresh();
    STATE.ext.devs.push({ id: 16, kind: 'openrgb', title: 'OpenRGB', name: 'X870E', host: '127.0.0.1', sub: 6, leds: 88, per_led: 1, online: 1, enabled: 1, type: 'board', info: 'OpenRGB · X870E · motherboard', zones: 'Header 1:40:0:120:8|Header 2:40:0:120:48' });
    STATE.cfg['dev.16'] = { kind: 'openrgb' }; await fanEmit();
    calOpen(S.ext.devs.find(x => x.id === 16));
    ok($('#cal-step').textContent === t('cal.step', 1, 4) && $('#cal-text').textContent === t('cal.zone', 'Header 1'), 'the first step: ' + $('#cal-step').textContent + ' / ' + $('#cal-text').textContent);
    const r = $('#cal-z'); r.value = 24; r.dispatchEvent(new Event('input', { bubbles: true }));
    const cal = () => sent.filter(o => o.cmd === 'calib').pop();
    ok(cal().mode === 3 && cal().from === 8 && cal().n === 24, 'connector 1: ' + JSON.stringify(cal()));
    ok(cv('dev.16', 'zones', '') === 'Header 1=24|Header 2=40', 'saved: ' + cv('dev.16', 'zones', ''));
    $('#cal-next').click();
    ok(cal().mode === 3 && cal().from === 32 && cal().n === 40, 'connector 2 starts after the new count of 1: ' + JSON.stringify(cal()));
    $('#cal-x').click();
    ok(cal().mode === 0, 'closing leaves the pattern on');
    STATE.ext.devs.pop(); delete STATE.cfg['dev.16']; await fanEmit();
  });

  test('home: what needs attention, each with its help; the fans as they run; where to start when nothing is found', async () => {
    await fresh(); showTab('home');
    const row = [...$$('#home-attn-list .found-row')].find(r => r.textContent.includes('Bedside'));
    ok(!$('#home-attn').classList.contains('hidden') && row && row.textContent.includes(t('dev.offline')), 'the offline bulb not listed: ' + $('#home-attn-list').textContent);
    row.querySelector('[data-help]').click(); await wait(30);
    ok($('#tab-help').classList.contains('active') && $('#help-offline').open, 'Help does not open its topic');
    $('#help-offline').open = false; showTab('home');
    ok(!$('#home-cool').classList.contains('hidden') && $('#home-cool').textContent.includes(STATE.fans.f[0].rpm + ' ' + t('home.rpm')), 'the fans not shown: ' + $('#home-cool').textContent);
    $('#home-cool').click();
    ok($('#tab-fans').classList.contains('active'), 'the fans card does not open Fans');
    showTab('home');
    ok($('#home-first').classList.contains('hidden'), 'where to start shown with devices found');
    const none = JSON.parse(JSON.stringify(STATE));
    Object.assign(none, { bulbs: [], nano: { ctls: [] }, sticks: 0, msi: null, fans: { on: 0 }, ll: null }); none.ext.devs = [];
    emit(none); await wait(80);
    ok(!$('#home-first').classList.contains('hidden') && $('#home-attn').classList.contains('hidden') && $('#home-cool').classList.contains('hidden'), 'nothing found: where to start not shown alone: ' + [$('#home-first').className, $('#home-attn').className, $('#home-attn-list').textContent.replace(/\s+/g, ' '), $('#home-cool').className, gdOn()].join(' / '));
    emit(STATE); await wait(80);
    ok(['en', 'ru', 'fr'].every(l => ['home.first', 'home.attn', 'help.title', 'help.start.text', 'help.terms', 'help.terms.text', 'help.offline.text', 'help.orgb.text', 'help.conflict.text', 'help.fans.text', 'help.diag.text', 'help.diag.open'].every(k => STR[l][k])), 'a language misses the help texts');
  });

  test('home: changes refused by a full settings file are said once, with how many; Got it hides them until the next', async () => {
    await fresh(); showTab('home');
    const row = () => [...$$('#home-attn-list .found-row')].find(r => r.textContent.includes(t('home.cfgfull'))), n0 = presets().length;
    try {
      ok(!row(), 'a full settings file said before anything was refused');
      window.mockCfgFull = 1;
      send({ cmd: 'preset_save', id: '0', name: 'cap test', effect: 'fire' }); await wait(120);
      ok(presets().length === n0 && !presets().some(p => p.name === 'cap test'), 'a refused preset still came in');
      let r = row();
      ok(r && r.textContent.includes(t('home.cfgfull.why', 1)) && r.querySelector('[data-a="cfgok"]'), 'no row for the refused change: ' + $('#home-attn-list').textContent);
      r.querySelector('[data-a="cfgok"]').click(); await wait(60);
      ok(!row(), 'Got it did not hide the row');
      send({ cmd: 'preset_copy', id: String((presets()[0] || {}).id || 1), name: 'x' }); await wait(120);
      r = row(); ok(r && r.textContent.includes(t('home.cfgfull.why', 1)), 'a new refusal after Got it is not counted from there: ' + (r && r.textContent));
      ok(['en', 'ru', 'fr'].every(l => ['home.cfgfull', 'home.cfgfull.why', 'home.cfgfull.ok', 'cmp.st.err.cap', 'cmp.draft.cap', 'prof.err.room', 'bk.full', 'bk.bad_prof'].every(k => STR[l][k])), 'a language misses a full-settings text');
    } finally { window.mockCfgFull = 0; HOME.cfgOk = STATE.cfg_full; updateHome(); }
  });

  test('presets: made or copied while the disk refuses, the card says so; Retry writes that same one again, never a second; a full file stays its own', async () => {
    await fresh(); showTab('effects'); fxTab('presets'); await wait(40);
    const card = id => $(`#fx-grid [data-preset="${id}"]`), n0 = presets().length, keep = JSON.parse(JSON.stringify(STATE.cfg)), U = STATE.unsaved;
    const named = n => presets().filter(p => p.name === n), cname = t('preset.copy.name', 'Disk test');
    try {
      window.mockSaveFail = 1;
      presetDialog(0); await wait(40); $('#pdlg-name').value = 'Disk test'; $('#pdlg-form').requestSubmit(); await wait(150);
      const A = named('Disk test')[0];
      ok(A && presets().length === n0 + 1 && S.unsaved === 1, 'not made in memory: ' + JSON.stringify(A) + ' ' + S.unsaved);
      let f = card(A.id).querySelector('.pfail');
      ok(f && f.textContent.includes(t('preset.unsaved')) && f.querySelector('.pretry').textContent === t('preset.retry') && f.getAttribute('role') === 'status', 'no disk state on the new card: ' + card(A.id).innerHTML);
      presetDialog(A.id); await wait(40); $('#pdlg-copy').click(); await wait(150);
      const B = named(cname)[0];
      ok(B && B.id !== A.id && presets().length === n0 + 2 && card(B.id).querySelector('.pfail'), 'the copy not marked: ' + JSON.stringify(B));
      ok($$('#fx-grid .pfail').length === 2, 'only the two not written are marked: ' + $$('#fx-grid .pfail').length);
      sent.length = 0; card(A.id).querySelector('.pretry').click(); await wait(5);
      ok(card(A.id).querySelector('.pretry').textContent === t('preset.retrying'), 'Retry gives no sign it is trying');
      card(A.id).querySelector('.pretry').click(); await wait(150);
      ok(sent.filter(o => o.cmd === 'save_retry').length === 1 && !sent.some(o => /^preset/.test(o.cmd)), 'Retry sent: ' + JSON.stringify(sent));
      ok(card(A.id).querySelector('.pfail') && card(A.id).querySelector('.pretry').textContent === t('preset.retry') && card(B.id).querySelector('.pfail'), 'a Retry that failed again: the state must stay, offered again');
      window.mockSaveFail = 0; sent.length = 0;
      card(B.id).querySelector('.pretry').click(); await wait(150);
      ok(!$('#fx-grid .pfail') && S.unsaved === 0, 'written, still marked: ' + $$('#fx-grid .pfail').length);
      ok(presets().length === n0 + 2 && named('Disk test').length === 1 && named(cname).length === 1 && named('Disk test')[0].id === A.id && named(cname)[0].id === B.id, 'Retry made another: ' + JSON.stringify(presets().map(p => [p.id, p.name])));
      ok(sent.filter(o => o.cmd === 'save_retry').length === 1 && !sent.some(o => /^preset/.test(o.cmd)), 'second Retry sent: ' + JSON.stringify(sent));
      window.mockCfgFull = 1; presetDialog(0); await wait(40); $('#pdlg-name').value = 'Full test'; $('#pdlg-form').requestSubmit(); await wait(150);
      ok(!named('Full test').length && !$('#fx-grid .pfail'), 'a full settings file shown as a failed write');
      ok(['en', 'ru', 'fr'].every(l => ['preset.unsaved', 'preset.retry', 'preset.retrying'].every(k => STR[l][k])), 'a language misses the preset write texts');
    } finally { window.mockSaveFail = 0; window.mockCfgFull = 0; HOME.cfgOk = STATE.cfg_full; STATE.cfg = keep; STATE.unsaved = U; PSAVE.clear(); emit(STATE); await wait(80); }
  });

  test('home: a failed save, a failed profile and fans not given back are listed with their own action; one cause is one row; fixed ones go', async () => {
    await fresh(); showTab('home');
    const rows = () => [...$$('#home-attn-list .found-row')], find = s => rows().find(r => r.textContent.includes(s));
    const keep = JSON.parse(JSON.stringify(STATE));
    try {
      STATE.unsaved = 1; emit(STATE); await wait(80);
      let r = find(t('home.unsaved'));
      ok(r && r.textContent.includes(t('home.unsaved.why')) && r.querySelector('[data-a="save"]').textContent === t('home.save.again') && !r.querySelector('[data-help]'), 'the unsaved row: ' + (r && r.innerHTML));
      window.mockSaveFail = 1; sent.length = 0;
      r.querySelector('[data-a="save"]').click(); await wait(120);
      ok(sent.some(o => o.cmd === 'save_retry') && find(t('home.unsaved')), 'a save that fails again: the row must stay');
      ok(find(t('home.unsaved')).querySelector('[data-a="save"]').disabled, 'Save again can be pressed again at once');
      window.mockSaveFail = 0; await wait(3000);
      find(t('home.unsaved')).querySelector('[data-a="save"]').click(); await wait(120);
      ok(!find(t('home.unsaved')), 'the row stays after the save went through');

      STATE.prof = { err: 1, id: 0, n: 1 }; emit(STATE); await wait(80);
      r = find(t('prof.label'));
      ok(r && r.querySelector('[data-a="prof"]'), 'no row for a profile that failed: ' + $('#home-attn-list').textContent);
      STATE.prof = { err: 5, id: 0, n: 2 }; emit(STATE); await wait(80);
      ok(!rows().some(x => x.querySelector('[data-a="prof"]')), 'a full profile list is not a problem to fix here');
      STATE.prof = { err: 0, id: 0, n: 2 };

      STATE.fans.wd = [3, 0]; STATE.fans.rfail = 2; emit(STATE); await wait(80);
      r = find(t('fans.wd.fail', 'QUADRO', 2));
      ok(r && r.querySelector('[data-a="open"]') && r.querySelector('[data-help="fans"]'), 'the fans not given back: ' + $('#home-attn-list').textContent);
      r.querySelector('[data-a="open"]').click(); await wait(30);
      ok($('#tab-fans').classList.contains('active'), 'Open does not go to Fans');
      showTab('home'); STATE.fans.wd = [0, 0]; STATE.fans.rfail = 0;

      const off = STATE.ext.devs.filter(d => !d.online && d.enabled && !d.own), base = STATE.ext.devs.length;
      ok(off.length, 'the mock has no device waiting');
      const twin = (n, id) => Object.assign(JSON.parse(JSON.stringify(off[0])), { id, name: n });
      STATE.ext.devs.push(twin('Twin A', 901), twin('Twin B', 902), twin('Twin C', 903));
      emit(STATE); await wait(80);
      const same = rows().filter(x => x.textContent.includes('Twin'));
      ok(same.length === 1 && same[0].textContent.includes(t('home.more', 2)), 'one cause, several rows: ' + same.map(x => x.textContent).join(' | '));
      same[0].querySelector('[data-a="open"]').click(); await wait(30);
      ok($('#tab-devices').classList.contains('active'), 'Open on a merged row does not go to Devices');
      showTab('home');
      STATE.ext.devs.length = base; emit(STATE); await wait(80);
      ok(!rows().some(x => x.textContent.includes('Twin')), 'removed devices still listed');
      ok(['en', 'ru', 'fr'].every(l => ['home.unsaved', 'home.unsaved.why', 'home.save.again', 'home.why', 'home.more'].every(k => STR[l][k])), 'a language misses the new Home texts');
    } finally { window.mockSaveFail = 0; Object.assign(STATE, keep); emit(STATE); await wait(80); }
  });

  test('home cooling: old readings not shown as now, a lost QUADRO is one row while the board reads on; problems first, worst first, each opens its fan and goes once fixed', async () => {
    await fresh(); await fanReset(); showTab('home');
    const F = STATE.fans, q = F.f.slice(), rpm = n => n + ' ' + t('home.rpm'), cool = () => $('#home-cool').textContent;
    const rows = () => HOME.attn.filter(x => x.fan), up = async () => { await fanEmit(); showTab('home'); updateHome(); };
    F.chip = 'NCT6799D'; F.f.push({ b: 1, rpm: 900, pct: 40, own: 0, want: -1, out: -1, ok: 1, em: '', err: '' }); await up();
    ok(cool().includes(rpm(q[0].rpm)) && cool().includes(rpm(900)) && !rows().length, 'fresh: ' + cool());
    F.age = 9000; await up();
    ok(!cool().includes(rpm(q[0].rpm)) && !cool().includes(rpm(q[1].rpm)) && cool().includes(t('fans.tile.old')) && cool().includes(rpm(900)), 'old readings shown as now, or the board lost with them: ' + cool());
    ok(rows().length === 1 && rows()[0].n === 'QUADRO' && rows()[0].why === t('fans.st.old'), 'old readings: ' + JSON.stringify(rows()));
    F.link = 0; await up();
    ok(rows().length === 1 && rows()[0].why === t('fans.st.stale') && HOME.attn[0] === rows()[0] && cool().includes(t('fans.tile.nolink')) && cool().includes(rpm(900)), 'a lost link: ' + JSON.stringify(rows()) + cool());
    $('#home-attn-list .found-row [data-a="open"]').click(); await wait(120);
    ok(SHEET.kind === 'fan' && tab === 'home', 'the row does not open its fan');
    closeSheet();
    Object.assign(F, { link: 1, age: 400 }); await up();
    ok(cool().includes(rpm(q[0].rpm)) && !rows().length, 'back: ' + cool());
    // control asked and taken, or not confirmed: the line under the rpm tells which
    setCfg('fans', 'fan2', 'curve'); Object.assign(F.f[1], { own: 1, want: 50, ok: 1 }); await up();
    const line = () => $('#home-cool [data-hf="1"] small').textContent;
    ok(line() === fanMode(1) + ' · ' + t('fans.st.ok'), 'applied: ' + line());
    F.f[1].ok = 0; await up();
    ok(line() === fanMode(1) + ' · ' + t('fans.st.unconf') && !rows().length, 'not confirmed: ' + line());
    F.f[1].ok = -1; F.f[0].em = 'nosensor'; await up();
    ok(rows().map(x => x.k).join() === '2,3' && rows()[0].n === fanName(0) && rows()[1].n === fanName(1), 'the worst first: ' + JSON.stringify(rows()));
    F.f[0].em = ''; F.f[1].ok = 1; await up();
    ok(!rows().length, 'still listed once fixed: ' + JSON.stringify(rows()));
    F.f.splice(0, F.f.length, ...q); delete F.chip; setCfg('fans', 'fan2', '');
    await fanReset(); showTab('home');
    $('#home-cool').nextElementSibling.querySelector('[data-help=""]').click(); await wait(30);
    ok($('#tab-help').classList.contains('active'), 'Help and diagnostics on Home opens nothing');
    showTab('home');
  });

  test('a device card keeps its last events: newest first, the same one counted not repeated, none shown without any', async () => {
    await fresh(); showTab('devices');
    const ev = id => $('#dev-ev-' + id), lines = id => ev(id).querySelector('pre').textContent.split('\n');
    ok(ev(3) && !ev(3).classList.contains('hidden') && lines(3).length === 3, 'the events: ' + ev(3)?.textContent);
    ok(lines(3)[0].endsWith(t('dev.ev.3') + ' ×4') && lines(3)[2].endsWith(t('dev.ev.1')), 'not newest first, or the repeat not counted: ' + lines(3));
    ok(ev(1).classList.contains('hidden'), 'an empty history shown');
    const d = devById(1), now = Date.now() / 1e3 | 0;
    d.ev = [[now, 5, 3, 1], [now, 6, 2, 1]]; updateDevices();
    ok(lines(1)[0].endsWith(t('dev.ev.6.2')) && lines(1)[1].endsWith(t('dev.ev.5', t('drive.3'))), 'mode or let go: ' + lines(1));
    delete d.ev; updateDevices();
    ok(['en', 'ru', 'fr'].every(l => ['dev.ev', 'dev.ev.1', 'dev.ev.2', 'dev.ev.3', 'dev.ev.4', 'dev.ev.5', 'dev.ev.6.0', 'dev.ev.6.1', 'dev.ev.6.2'].every(k => STR[l][k])), 'a language misses the event texts');
  });

  test('help: the diagnostics file saved on a click, sends nothing else, then offered to open and check', async () => {
    await fresh(); showTab('settings'); sent.length = 0;   // leaving Home tells the core to slow its frames (frameNeed)
    ok($('#help-diag-open').classList.contains('hidden'), 'Open to check shown before a file is saved');
    $('#help-diag-save').click();
    ok(sent.length === 1 && sent[0].cmd === 'diag', 'Save sent: ' + JSON.stringify(sent));
    await wait(400);
    ok(!$('#help-diag-open').classList.contains('hidden') && $('#help-diag-st').textContent.includes(STATE.diag.file), 'the saved file not shown: ' + $('#help-diag-st').textContent);
    sent.length = 0; $('#help-diag-open').click();
    ok(sent.length === 1 && sent[0].cmd === 'open' && sent[0].what === 'diag', 'Open to check sent: ' + JSON.stringify(sent));
    delete STATE.diag; emit(STATE); await wait(80); showTab('home');
  });

  test('a report answered on the site: shown once with what it said, Answer opens a new report about it; a done one as before', async () => {
    await fresh();
    STATE.diag = { fixed: { id: 'aaaaaaaaaa,bbbbbbbbbb', rid: 'bbbbbbbbbb', text: 'line1\nline2', report: 'the lights blink' } };
    emit(STATE); await wait(80);
    ok(!$('#fixed').classList.contains('hidden'), 'the answer not shown');
    ok($('#fixed-title').textContent === t('fixed.r.title') && $('#fixed-hint').textContent === t('fixed.r.done'), 'not the answer texts: ' + $('#fixed-title').textContent + ' / ' + $('#fixed-hint').textContent);
    ok($('#fixed-text').textContent === 'line1\nline2' && !$('#fixed-was').classList.contains('hidden') && $('#fixed-report').textContent === 'the lights blink', 'the answer or the report not shown');
    STATE.diag = {}; $('#fixed-answer').click(); await wait(80);
    ok(sent.some(m => m.cmd === 'report_seen' && m.id === 'aaaaaaaaaa,bbbbbbbbbb'), 'not marked as seen: ' + JSON.stringify(sent));
    ok($('#fixed').classList.contains('hidden') && !$('#report-dlg').classList.contains('hidden'), 'the report window not opened');
    ok($('#report-text').value.startsWith('Re #bbbbbbbbbb: '), 'the new report does not name the answered one: ' + $('#report-text').value);
    $('#report-text').value = ''; key(document.body, 'Escape'); await wait(60);
    STATE.diag = { fixed: { id: 'cccccccccc', text: 'fixed in 0.4.52' } }; emit(STATE); await wait(80);
    ok($('#fixed-title').textContent === t('fixed.title') && $('#fixed-was').classList.contains('hidden') && $('#fixed-answer').classList.contains('hidden'), 'a done report shown as an answer');
    STATE.diag = {}; $('#fixed-ok').click(); await wait(60);
    ok(sent.some(m => m.cmd === 'report_seen' && m.id === 'cccccccccc'), 'done not marked as seen');
    delete STATE.diag; emit(STATE); await wait(80);
  });

  test('the bell: counts the notices not looked at, opening it clears the count; an answer closed by Escape waits there until Got it', async () => {
    await fresh();
    const upd = STATE.update, pro = STATE.pro, n = () => $('#notes-n').textContent, heads = () => $$('#notes-list h4').map(h => h.textContent).join('|');
    const shut = id => $(id).classList.contains('hidden');
    STATE.update = { ...upd, latest: '' }; setCfg('general', 'notes_seen', ''); emit(STATE); await wait(80);
    ok(n() === '', 'a count with nothing to tell: ' + n());
    $('#notes-btn').click(); await wait(40);
    ok(!shut('#notes') && !$('#notes-list h4') && $('#notes-list').textContent === t('notes.empty'), 'not the empty list: ' + $('#notes-list').textContent);
    key(document.body, 'Escape'); await wait(40);
    ok(shut('#notes') && !$('#notes-btn').classList.contains('active') && !sent.some(m => m.cmd === 'set' && m.k !== 'notes_seen'), 'the bell did not close, or it acts as a page');
    // an answer and a new version: both counted, the answer opens by itself; Escape leaves it under the bell
    STATE.update = upd; STATE.diag = { fixed: { id: 'dddddddddd', rid: 'dddddddddd', text: 'try 0.4.70', report: 'the fan stops' } }; emit(STATE); await wait(80);
    ok(n() === '2' && !shut('#fixed'), 'two notices, the answer open: ' + n() + ' / ' + !shut('#fixed'));
    sent.length = 0; key(document.body, 'Escape'); await wait(60); emit(STATE); await wait(80);
    ok(shut('#fixed') && !sent.some(m => m.cmd === 'report_seen'), 'Escape counted as read, or the answer came back');
    ok(n() === '2', 'the answer closed unread is not counted: ' + n());
    $('#notes-btn').click(); await wait(40);
    ok(heads() === t('fixed.r.title') + '|' + t('notes.upd', upd.latest), 'the list: ' + heads());
    ok(n() === '' && cv('general', 'notes_seen', '') === 'rdddddddddd u' + upd.latest, 'looked at, still counted: ' + n() + ' / ' + cv('general', 'notes_seen', ''));
    ok(!UNDO.length, 'looking at the notices can be undone: ' + JSON.stringify(UNDO));
    $('#notes-list [data-n="0"]').click(); await wait(40);
    ok(shut('#notes') && !shut('#fixed') && $('#fixed-text').textContent === 'try 0.4.70', 'Read did not open the answer');
    STATE.diag = {}; $('#fixed-ok').click(); await wait(60); emit(STATE); await wait(80);
    ok(sent.some(m => m.cmd === 'report_seen' && m.id === 'dddddddddd'), 'Got it not sent: ' + JSON.stringify(sent));
    ok(n() === '', 'a count after the answer was read: ' + n());
    // Pro off: one more, with the way to the key
    STATE.pro = { ...pro, on: 0, state: 'free', days: 0 }; emit(STATE); await wait(80);
    ok(n() === '1', 'Pro going off not counted: ' + n());
    $('#notes-btn').click(); await wait(40);
    ok(heads() === t('notes.upd', upd.latest) + '|' + t('notes.pro.trial'), 'the list with Pro off: ' + heads());
    $('#notes-list [data-n="1"][data-a="1"]').click(); await wait(120);
    ok(shut('#notes') && $('#nav button[data-tab="settings"]').classList.contains('active'), 'Enter a key did not go to Settings');
    STATE.pro = pro; delete STATE.diag; emit(STATE); await wait(80); showTab('home');
  });

  test('Invite friends: the link from the site, the friends who came, the code they earned and its notice under the bell', async () => {
    await fresh();
    const ref = STATE.ref, pro = STATE.pro, upd = STATE.update, shut = id => $(id).classList.contains('hidden'), st = () => $('#ref-state').textContent;
    STATE.update = { ...upd, latest: '' }; setCfg('general', 'notes_seen', ''); showTab('settings'); setCat('about');
    STATE.ref = null; emit(STATE); await wait(80);
    ok(shut('#ref-card'), 'the card shows in a build without invitations');
    STATE.ref = { ...ref }; emit(STATE); await wait(80);
    ok(!shut('#ref-card') && !shut('#ref-join-row') && shut('#ref-link-row') && shut('#ref-state') && shut('#ref-code-row') && shut('#ref-n') && shut('#ref-err'), 'before a link more than its button shows');
    // the site refuses: said under the button, which works again
    window.mockRefFail = 'busy'; sent.length = 0; $('#ref-join').click(); await wait(40);
    ok(sent.filter(m => m.cmd === 'ref_join').length === 1 && $('#ref-join').disabled && $('#ref-join').textContent.trim() === t('ref.busy'), 'the link not asked for, or the button stays live: ' + JSON.stringify(sent));
    await wait(420);
    ok(!$('#ref-join').disabled && !shut('#ref-err') && $('#ref-err').textContent === t('ref.err.busy') && shut('#ref-link-row'), 'a refusal not told: ' + $('#ref-err').textContent);
    window.mockRefFail = 'net'; $('#ref-join').click(); await wait(460);
    ok($('#ref-err').textContent === t('ref.err.net'), 'no answer not told: ' + $('#ref-err').textContent);
    window.mockRefFail = ''; $('#ref-join').click(); await wait(460);
    ok($('#ref-link').value === 'https://hakune.blog/haku-control.html?ref=RV24MGS7' && !shut('#ref-link-row') && shut('#ref-join-row') && shut('#ref-err'), 'the link: ' + $('#ref-link').value);
    ok(st() === t('ref.next', 0, 5, 5) && $('#ref-n').textContent === t('ref.n', 0) && !shut('#ref-n'), 'no friends yet: ' + st());
    // Copy: the link goes to the clipboard (the browser's own is not touched by the test), the button says so
    let copied = ''; navigator.clipboard.writeText = async s => { copied = s; };
    $('#ref-link-copy').click(); await wait(60); delete navigator.clipboard.writeText;
    ok(copied === $('#ref-link').value && $('#ref-link-copy').textContent === '✓', 'Copy: ' + copied + ' / ' + $('#ref-link-copy').textContent);
    // seven friends: 5 % earned, the next step is ten; the code is not made yet and nothing waits under the bell
    STATE.ref = { ...STATE.ref, points: 7, pct: 5 }; emit(STATE); await wait(80);
    ok(st() === t('ref.next', 7, 3, 10) + ' ' + t('ref.wait', 5) && shut('#ref-code-row') && $('#notes-n').textContent === '', 'seven friends: ' + st() + ' / ' + $('#notes-n').textContent);
    STATE.ref = { ...STATE.ref, discount: 'HAKU5ABCDEFGHJK' }; emit(STATE); await wait(80);
    ok(st() === t('ref.next', 7, 3, 10) + ' ' + t('ref.have', 5) && !shut('#ref-code-row') && $('#ref-code').value === 'HAKU5ABCDEFGHJK' && !shut('#ref-use'), 'the code: ' + st() + ' / ' + $('#ref-code').value);
    sent.length = 0; $('#ref-use').click();
    ok(sent.some(m => m.cmd === 'open' && m.what === 'pro'), 'Use it does not open the shop: ' + JSON.stringify(sent));
    // its notice: counted once, leads back to the card
    ok($('#notes-n').textContent === '1', 'the code not counted under the bell: ' + $('#notes-n').textContent);
    showTab('home'); $('#notes-btn').click(); await wait(40);
    ok($$('#notes-list h4').map(h => h.textContent).join('|') === t('ref.note', 5) && $('#notes-list p').textContent === t('ref.note.p', 'HAKU5ABCDEFGHJK'), 'the notice: ' + $('#notes-list').textContent);
    ok(cv('general', 'notes_seen', '') === 'ref-HAKU5ABCDEFGHJK', 'looked at, not kept: ' + cv('general', 'notes_seen', ''));
    $('#notes-list [data-n="0"]').click(); await wait(140);
    ok(shut('#notes') && $('#nav button[data-tab="settings"]').classList.contains('active') && $('#ref-card').offsetParent, 'Show did not go to the card');
    // a running subscription has nowhere to take the code; fifteen and more friends: the last step
    STATE.pro = { ...pro, on: 1, state: 'key', kind: 'sub' }; STATE.ref = { ...STATE.ref, points: 20, pct: 15, discount: 'HAKU15ABCDEFGHJK' }; emit(STATE); await wait(80);
    ok(shut('#ref-use') && st() === t('ref.max', 20) + ' ' + t('ref.have', 15) && $('#ref-n').textContent === t('ref.n', 15), 'fifteen friends with a subscription: ' + st() + ' / ' + $('#ref-n').textContent);
    // a key paid once is not called a subscription
    const ps = () => $('#pro-state').textContent + ' / ' + $('#pro-buy span').textContent;
    ok(ps().startsWith(t('pro.on.sub')) && ps().endsWith(' / ' + t('pro.manage')), 'a subscription key reads: ' + ps());
    ok(!shut('#pro-plans'), 'a subscriber is not offered a longer plan or lifetime');
    STATE.pro = { ...STATE.pro, life: 1 }; emit(STATE); await wait(80);
    ok(ps().startsWith(t('pro.on.life')) && ps().endsWith(' / ' + t('pro.orders')), 'a key paid once reads: ' + ps());
    ok(shut('#pro-plans'), 'the plans are offered to a key that never runs out');
    STATE.pro = { ...STATE.pro, life: 0, kind: 'gift', until: '' }; emit(STATE); await wait(80);
    ok(shut('#pro-plans'), 'the plans are offered over a gift key without an end date');
    STATE.pro = { ...STATE.pro, until: '2027-12-31' }; emit(STATE); await wait(80);
    ok(!shut('#pro-plans'), 'a gift key that ends is not offered the plans');
    // signing in on another PC: the e-mail paid with, then the code mailed to it
    const key = $('#pro-key'), btn = () => $('#pro-form button span').textContent, err = () => shut('#pro-err') ? '' : $('#pro-err').textContent;
    STATE.pro = { ...pro, on: 0, state: 'free', kind: '', step: 1, mail: 'a@example.com' }; emit(STATE); await wait(80);
    ok(key.placeholder === t('pro.code.ph', 'a@example.com') && btn() === t('pro.signin') && shut('#pro-remove') && !err(), 'a code was mailed: ' + key.placeholder + ' / ' + btn());
    STATE.pro = { ...STATE.pro, ecode: 'code' }; emit(STATE); await wait(80);
    ok(err() === t('pro.e.code'), 'a wrong code says: ' + err());
    STATE.pro = { ...STATE.pro, step: 0, mail: '', ecode: 'signed_out' }; emit(STATE); await wait(80);
    ok(err() === t('pro.e.signed_out') && key.placeholder === t('pro.key.ph') && btn() === t('pro.activate'), 'a PC whose place was taken: ' + err());
    // a subscription this PC signed in to: checked, managed on the site, signed out here, no code to take
    STATE.pro = { ...pro, on: 1, state: 'key', kind: 'acct', plan: 'y', checked: '2026-12-02', ecode: '' }; emit(STATE); await wait(80);
    ok(ps().startsWith(t('pro.on.sub')) && ps().includes(t('pro.checked', '2026-12-02')) && ps().endsWith(' / ' + t('pro.manage')), 'a signed-in subscription reads: ' + ps());
    ok(key.placeholder === t('pro.acct.have') && !shut('#pro-remove') && $('#pro-remove span').textContent === t('pro.signout') && shut('#ref-use') && !err(), 'signed in: ' + key.placeholder + ' / ' + $('#pro-remove span').textContent);
    STATE.pro = { ...STATE.pro, wait: 1 }; emit(STATE); await wait(80);
    ok($('#pro-state').textContent.endsWith(' ' + t('pro.wait')), 'a checkout open in the browser: ' + $('#pro-state').textContent);
    // paid once: nothing to buy or manage
    STATE.pro = { ...STATE.pro, wait: 0, plan: 'l', life: 1 }; emit(STATE); await wait(80);
    ok(ps().startsWith(t('pro.on.life')) && shut('#pro-buy') && shut('#pro-plans') && !shut('#pro-remove'), 'a signed-in lifetime: ' + ps());
    STATE.ref = ref; STATE.pro = pro; STATE.update = upd; setCfg('general', 'notes_seen', ''); emit(STATE); await wait(80);
    // without a paid key: four plans by their price per month, the two longer ones say what they save
    const plans = $$('#pro-plans li').map(li => li.textContent);
    ok(!shut('#pro-plans') && plans.length === 4 && plans[1].includes(t('pro.save', 25)) && plans[2].includes(t('pro.save', 37)) && !/%/.test(plans[0] + plans[3]), 'the plans: ' + plans.join(' | '));
    // each plan's button opens its own checkout
    sent.length = 0; $$('#pro-plans [data-plan]').forEach(b => b.click());
    ok(sent.filter(m => m.cmd === 'open').map(m => m.what).join() === 'pro-m,pro-h,pro-y,pro-l', 'the plan buttons: ' + JSON.stringify(sent));
    $('main').scrollTop = 0; showTab('home');   // Settings is left at its top, as the tests after this one found it before
  });

  test("help: the tray's Help opens the Help card, sends nothing", async () => {
    await fresh(); showTab('home'); sent.length = 0;
    emit({ type: 'go', to: 'help' }); await wait(80);
    ok(tab === 'help' && $('#tab-help').classList.contains('active') && $('#help').offsetParent, 'not on the Help card: ' + tab);
    // the one message: no picture to draw on Help, so the core is told to slow its frames (frameNeed); nothing else
    ok(sent.length === 1 && sent[0].cmd === 'frames' && sent[0].live === 0, 'sent: ' + JSON.stringify(sent));
    showTab('home');
  });

  test("the tray's Settings opens the Settings page, not Help", async () => {
    await fresh(); showTab('home');
    emit({ type: 'go', to: 'settings' }); await wait(80);
    ok(tab === 'settings' && $('#tab-settings').classList.contains('active'), 'not on Settings: ' + tab);
    ok($('#nav button[data-tab="settings"]').getAttribute('aria-current') === 'page', 'the nav does not say so');
    showTab('home');
  });

  test('each page comes back where it was left this session; a jump to a card wins; nothing is stored', async () => {
    await fresh(); const m = $('main'), max = () => m.scrollHeight - m.clientHeight;   // Cooling is the long page
    showTab('fans'); ok(max() > 200, 'Cooling too short to scroll here: ' + max());
    m.scrollTop = 150; showTab('settings'); ok(m.scrollTop === 0, 'a page never seen does not start at the top: ' + m.scrollTop);
    m.scrollTop = 40; showTab('fans'); ok(m.scrollTop === 150, 'Cooling not back where it was: ' + m.scrollTop);
    showTab('settings'); ok(m.scrollTop === Math.min(40, max()), 'Settings not back where it was: ' + m.scrollTop);
    showTab('fans'); showTab('fans'); ok(m.scrollTop === 150, 'the same page again moved: ' + m.scrollTop);
    showTab('settings'); tabScroll.fans = 1e6; showTab('fans'); ok(m.scrollTop === max(), 'not clamped to the page: ' + m.scrollTop);
    // the Programs in the way jump scrolls to its card after the page is shown
    m.scrollTop = 0; showTab('home'); const c = $('#cf-card'), hid = c.classList.contains('hidden'), wh = CAT.where; c.classList.remove('hidden');
    CAT.where = 'room';   // the Room filter hides this PC's cards: the jump brings them back
    go('cf');
    ok(tab === 'devices' && CAT.where === 'pc' && c.closest('#pc-tools') && !$('#pc-tools').classList.contains('hidden'), 'the jump did not open Devices on this PC: ' + tab + ' / ' + CAT.where);
    await until(() => { const r = c.getBoundingClientRect(), mr = m.getBoundingClientRect(); return r.bottom > mr.top && r.top < mr.bottom; }, 'the jump reaching its card');
    c.classList.toggle('hidden', hid); CAT.where = wh; saveCat(); buildCatalog();
    ok(!Object.keys(localStorage).some(k => /scroll/i.test(k)), 'a scroll place was stored');
    showTab('home');
  });

  test('a steady-colour-only controller: no effect to pick, the colour it holds told, one chosen in place', async () => {
    await fresh();
    const d = S.ext.devs.find(x => x.id === 10), sec = 'zone.dev10', was = { mode: cv(sec, 'mode', ''), palette: cv(sec, 'palette', '') };
    const el = document.createElement('div'); el.className = 'zone'; el.dataset.zone = sec; document.body.appendChild(el);
    try {
      setCfg(sec, 'mode', 'effect'); setCfg(sec, 'palette', '');
      d.cap = 3; renderZone(el);
      ok(!el.querySelector('.zfx') && el.querySelector('.zsteady'), 'the effect choice shown: ' + el.innerHTML.slice(0, 200));
      const ms = [...el.querySelectorAll('.seg button')].map(b => b.dataset.m).join();
      ok(ms === 'static,white' && !el.querySelector('.seg button.on'), 'modes: ' + ms);
      ok(el.querySelector('.zfb').textContent.includes(fxName(S.effect)), 'the colour it holds: ' + el.querySelector('.zfb').textContent);
      el.querySelector('.seg button[data-m="static"]').click();
      ok(cv(sec, 'mode') === 'static' && parsePal(cv(sec, 'palette'))[0] === effPal(S.effect)[0], 'Colour did not keep the one it held: ' + cv(sec, 'palette'));
      ok(el.querySelector('.swatches') && el.querySelector('.seg button.on').dataset.m === 'static', 'no colour to pick');
      delete d.cap; renderZone(el);
      ok(el.querySelector('.zfx') && el.querySelectorAll('.seg button').length === MODES.length, 'a full controller lost its choices');
    } finally { delete d.cap; el.remove(); setCfg(sec, 'palette', was.palette); setCfg(sec, 'mode', was.mode); }
  });

  // ---- animations: one setting, nothing left running, scenes that end cleanly (the preview's page counts as hidden,
  // so these say it is in front while they run)
  const shown = v => Object.defineProperty(document, 'hidden', { value: !v, configurable: true });
  const motionWas = () => ({ theme: cv('general', 'theme', 'dark'), unlocked: cv('general', 'unlocked', ''), mo: cv('general', 'ui_motion', 'sys') });
  const motionBack = w => {
    delete document.hidden; delete RM.matches; sceneStop(false); document.body.classList.remove('idle');
    $$('.ky-fly, .vchat').forEach(x => x.remove());
    setCfg('general', 'unlocked', w.unlocked); setCfg('general', 'ui_motion', w.mo); applyMotion(); setTheme(w.theme);
  };
  const motion = v => { setCfg('general', 'ui_motion', v); applyMotion(); };

  test('animations: Off and On apply at once, As in Windows follows the system, a choice made stays', async () => {
    await fresh();
    const w = motionWas(), calm = () => document.body.classList.contains('calm'), seg = v => $(`#ui-motion button[data-v="${v}"]`);
    const sys = m => { Object.defineProperty(RM, 'matches', { value: m, configurable: true }); RM.dispatchEvent(new Event('change')); };
    try {
      showTab('settings');
      seg('0').click(); ok(calm() && sets('general', 'ui_motion').pop().v === '0' && seg('0').classList.contains('on'), 'Off: ' + document.body.className);
      seg('1').click(); ok(!calm(), 'On left it still');
      sys(true); ok(!calm(), 'an On chosen gave way to the system');
      seg('sys').click(); ok(calm() && seg('sys').classList.contains('on'), 'As in Windows did not follow "reduce"');
      sys(false); ok(!calm(), 'As in Windows did not follow the system turning motion back on');
      delete S.cfg.general.ui_motion; updateSettings();
      ok($('#ui-motion button.on').dataset.v === 'sys', 'never chosen is not As in Windows: ' + $('#ui-motion button.on').dataset.v);
    } finally { motionBack(w); showTab('home'); }
  });

  test('effect previews: one loop, only on Effects in front; the preset window opened twice runs one, none once closed', async () => {
    await fresh();
    const raf = window.requestAnimationFrame, caf = window.cancelAnimationFrame, Q = new Map();
    let id = 1e6, now = performance.now();
    caf(ANIM.raf); caf(PDLG.raf); ANIM.raf = PDLG.raf = 0;
    window.requestAnimationFrame = cb => (Q.set(++id, cb), id);
    window.cancelAnimationFrame = i => Q.delete(i);
    const n = f => [...Q.values()].filter(c => c === f).length;
    const tick = () => { const q = [...Q.values()]; Q.clear(); now += 34; q.forEach(c => c(now)); };
    try {
      showTab('effects'); previewWake(); previewWake();
      ok(n(animate) === 1, 'loops on Effects: ' + n(animate));
      tick(); tick(); ok(n(animate) === 1, 'loops after two frames: ' + n(animate));
      document.body.classList.add('idle'); await wait(0); tick();
      ok(n(animate) === 0 && !ANIM.raf, 'still running in the background');
      document.body.classList.remove('idle'); await wait(0);
      ok(n(animate) === 1, 'loops back in front: ' + n(animate));
      showTab('home'); tick(); ok(n(animate) === 0, 'running off Effects');
      presetDialog(0, 'x'); presetDialog(0, 'x');
      ok(n(pdlgPreview) === 1, 'preset window loops: ' + n(pdlgPreview));
      tick(); ok(n(pdlgPreview) === 1, 'preset window loops after a frame: ' + n(pdlgPreview));
      closePresetDialog(); tick(); ok(n(pdlgPreview) === 0 && !PDLG.raf, 'the closed preset window still draws');
    } finally {
      window.requestAnimationFrame = raf; window.cancelAnimationFrame = caf; Q.clear();
      closePresetDialog(); ANIM.raf = PDLG.raf = 0; previewWake(); showTab('home');
    }
  });

  test('effect previews with animations off: one pass draws the cards, then the loop sleeps until a scroll or a state', async () => {
    await fresh();
    const w = motionWas(), raf = window.requestAnimationFrame, caf = window.cancelAnimationFrame, Q = new Map();
    let id = 2e6, now = performance.now();
    const n = () => [...Q.values()].filter(c => c === animate).length;
    const tick = () => { const q = [...Q.values()]; Q.clear(); now += 34; q.forEach(c => c(now)); };
    try {
      showTab('effects'); motion('0'); await wait(80);
      caf(ANIM.raf); ANIM.raf = 0;
      window.requestAnimationFrame = cb => (Q.set(++id, cb), id);
      window.cancelAnimationFrame = i => Q.delete(i);
      document.body.classList.remove('idle');
      const cvs = $('#fx-grid .fx canvas'); ok(cvs, 'no effect card');
      cvs.scrollIntoView({ block: 'center' }); await wait(0); Q.clear(); ANIM.raf = PDLG.raf = CMP.raf = 0;   // the scroll woke it into the fake queue
      cvs._sig = ''; ANIM.last = 0; previewWake(); tick();
      ok(cvs._sig, 'the card was not drawn in the one pass: ' + JSON.stringify([tab, ANIM.raf, n(), cvs.getBoundingClientRect().top, innerHeight]));
      ok(n() === 0 && !ANIM.raf, 'the loop still runs with animations off: ' + n());
      $('main').dispatchEvent(new Event('scroll'));
      ok(n() === 1, 'a scroll did not wake the loop: ' + n());
      tick(); ok(n() === 0, 'the loop runs on after the scroll: ' + n());
      motion('1'); previewWake(); tick(); tick();
      ok(n() === 1, 'animations back on, the loop did not run on: ' + n());
    } finally {
      window.requestAnimationFrame = raf; window.cancelAnimationFrame = caf; Q.clear();
      motionBack(w); ANIM.raf = 0; previewWake(); showTab('home');
    }
  });

  test('a code scene: a theme picked during it stays, it ends on its own timers, the background or Off ends it with its theme', async () => {
    await fresh();
    const w = motionWas(), th = () => document.documentElement.dataset.theme;
    try {
      shown(true); setCfg('general', 'unlocked', 'verity,kyoka,akapzz'); motion('1'); setTheme('dark');
      kyokaArrives(); ok($('.kyoka-ov') && SCENE, 'no kyoka scene');
      $('#theme button[data-v="grey"]').click();
      ok(!$('.kyoka-ov') && !SCENE && !document.body.classList.contains('ky-pressing'), 'the scene stayed after a theme was picked');
      await wait(2100);
      ok(th() === 'grey' && cv('general', 'theme') === 'grey', 'the stopped scene brought its theme back: ' + th());
      kyokaArrives(); await wait(4200);   // no animationend or transitionend needed: its own timers end it
      ok(!$('.kyoka-ov') && !SCENE && th() === 'kyoka' && !document.body.classList.contains('ky-pressing'), 'did not end on its own: ' + th());
      $$('.ky-fly').forEach(x => x.remove()); setTheme('dark');
      akapzzArrives(); ok($('.akz-ov') && SCENE, 'no akapzz scene');
      shown(false); document.dispatchEvent(new Event('visibilitychange'));
      ok(!$('.akz-ov') && !SCENE && th() === 'akapzz', 'the background did not end it with its theme: ' + th());
      shown(true); setTheme('dark');
      kyokaArrives(); motion('0');
      ok(!$('.kyoka-ov') && !SCENE && th() === 'kyoka', 'Off did not end it with its theme: ' + th());
      setTheme('dark'); akapzzArrives();
      ok(!$('.akz-ov') && !SCENE && th() === 'akapzz', 'with Off a scene still played: ' + th());
    } finally { motionBack(w); }
  });

  test("verity's scene is only looks: the tab, title, a typed field and its focus stay", async () => {
    await fresh();
    const w = motionWas(), inp = $('#code-in'), body = document.body;
    try {
      shown(true); setCfg('general', 'unlocked', 'verity'); motion('1'); setTheme('dark');
      showTab('settings'); setCat('app'); codeShow(true); inp.value = 'abc'; inp.focus();
      const title = $('#title').textContent, dt = document.title;
      const same = () => tab === 'settings' && $('#title').textContent === title && document.title === dt && inp.value === 'abc' && document.activeElement === inp;
      verityArrives(); await wait(400);
      ok($('.vglitch') && same(), 'moved during the scene: ' + tab + ' / ' + $('#title').textContent + ' / ' + inp.value + ' / ' + (document.activeElement || {}).id);
      ok(!document.documentElement.dataset.theme, 'the theme changed before the scene ended');
      sceneStop(true);
      ok(!$('.vglitch') && !body.classList.contains('glitching') && !['--gx', '--gy', '--sk', '--hue', '--v-rgb2', '--look'].some(p => body.style.getPropertyValue(p)), 'the scene left something: ' + body.getAttribute('style'));
      ok(document.documentElement.dataset.theme === 'verity' && same(), 'after the scene: ' + document.documentElement.dataset.theme + ' / ' + tab);
    } finally { inp.value = ''; codeShow(false); motionBack(w); showTab('home'); }
  });

  test('butterflies: paused in the background, none sent then, gone with Off; lights and fans not touched', async () => {
    await fresh();
    const w = motionWas(), body = document.body, paused = f => f.every(x => x.getAnimations().every(a => a.playState === 'paused'));
    try {
      shown(true); motion('1'); await wait(0); sent.length = 0;
      hellButterflies(2); const f = $$('.ky-fly'); ok(f.length === 2, 'flying: ' + f.length);
      body.classList.add('idle'); await wait(0);
      ok(paused(f), 'still flying in the background');
      hellButterflies(1); ok($$('.ky-fly').length === 2, 'a new one in the background');
      body.classList.remove('idle'); await wait(0);
      ok(!f.some(x => x.getAnimations().some(a => a.playState === 'paused')), 'not flying again in front');
      motion('0'); await wait(0);
      ok(!$$('.ky-fly').length, 'left flying with Off');
      ok(!sent.some(o => o.cmd !== 'set' || o.s !== 'general'), 'the decorations sent: ' + JSON.stringify(sent));
    } finally { motionBack(w); }
  });

  test('the window behind others: no endless animation runs on (the nav dot repainted the nav each frame, half a core)', async () => {
    await fresh();
    const w = motionWas(), body = document.body;
    const run = () => document.getAnimations().filter(a => a.playState === 'running' && a.effect?.getTiming().iterations === Infinity)
      .map(a => (a.animationName || 'animation') + ' on ' + (a.effect.target?.tagName || '?').toLowerCase());
    try {
      shown(true); motion('1'); showTab('home'); await wait(300);
      ok(run().length, 'nothing endless running in front, so this checks nothing');
      body.classList.add('idle'); await wait(0);
      ok(!run().length, 'still running behind other windows: ' + run().join(', '));
    } finally { body.classList.remove('idle'); motionBack(w); }
  });

  test('the intro: a key before it has loaded opens the page at once, the background ends it, stalled frames end it in bounded time', async () => {
    const open = async () => {
      const fr = document.createElement('iframe');
      fr.style.cssText = 'position:fixed;left:0;top:0;width:800px;height:600px;opacity:0;pointer-events:none';
      const t0 = performance.now(); fr.src = '?mock#intro'; document.body.appendChild(fr);
      // until its app.js has run: a slow PC may still be loading it after 1.5 s; a frame that never gets there is said with
      // where it stopped, and removed
      try { await until(() => fr.contentDocument && fr.contentDocument.URL.includes('mock') && fr.contentDocument.readyState !== 'loading' && fr.contentWindow.setCfg && fr.contentWindow.applyMotion, 'the intro page in its frame', 15000); }
      catch (e) {
        const d = fr.contentDocument, P = fr.contentWindow && fr.contentWindow.performance, nm = s => s.replace(/^.*\//, '');
        const n = P && P.getEntriesByType('navigation')[0], res = P ? P.getEntriesByType('resource').map(r => nm(r.name) + ':' + (r.responseStatus || '-') + '/' + r.decodedBodySize) : [];
        const info = d ? [nm(d.URL), d.readyState, 'scripts ' + [...d.scripts].map(s => s.src ? nm(s.src) : 'inline').join(' '),
          n ? 'page ' + (n.responseStatus || '-') + '/' + n.decodedBodySize + ' bytes' : 'no navigation entry', 'loaded ' + res.join(' '),
          'ends ' + JSON.stringify(d.documentElement ? d.documentElement.outerHTML.slice(-160) : '')].join('; ') : 'no document';
        // does the server answer the outer page right now (a stuck server, or only this frame's requests stuck)
        const c = new AbortController(), t1 = performance.now(), tm = setTimeout(() => c.abort(), 5000);
        const probe = await fetch('theme.css?probe', { cache: 'no-store', signal: c.signal }).then(r => r.status + ' in ' + Math.round(performance.now() - t1) + ' ms', x => 'failed: ' + x.name);
        clearTimeout(tm);
        fr.remove(); throw new Error(e.message + ' (' + info + '; theme.css from the outer page: ' + probe + ')');
      }
      fr.contentWindow.setCfg('general', 'ui_motion', '1'); fr.contentWindow.applyMotion();   // whatever this Windows says
      fr.ms = Math.round(performance.now() - t0);
      return fr;
    };
    const seen = [], saw = fr => { const ov = fr.contentDocument.getElementById('intro'); seen.push(fr.ms + ' ms ' + (!ov ? 'gone' : ov.classList.contains('run') ? 'running' : 'off')); };
    const gone = fr => !fr.contentDocument.documentElement.classList.contains('intro') && !fr.contentDocument.getElementById('intro');
    // the moment before it starts is short (the mock's first state comes 30 ms after hello): a frame that got past it is opened again
    const before = fr => { const ov = fr.contentDocument.getElementById('intro'); return ov && !ov.classList.contains('run') && fr.contentDocument.documentElement.classList.contains('intro'); };
    // The page gives the intro up 3 s after its head (index.html), and a 2-core CI runner takes 5-10 s to load the frame:
    // such a frame says nothing about the intro, however often it is opened. In a frame that took over a second the
    // intro is armed again as index.html does it, the page now loaded; a frame that came fast must show it by itself
    const SLOW = 1000;
    const again = async fr => {
      const d = fr.contentDocument, w = fr.contentWindow;
      await until(() => d.readyState === 'complete' && w.performance.now() > 3200, 'the intro frame, loaded and past the 3 s fallback of the page', 15000);
      w.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape' }));   // the first one, if it still waits or plays
      await until(() => !d.querySelector('#intro.run'), 'the first intro to end');
      if (d.getElementById('intro')) d.getElementById('intro').remove();   // left by the fallback when intro.js came after it
      d.documentElement.classList.remove('intro-out');
      d.body.prepend(Object.assign(d.createElement('div'), { className: 'intro-ov', id: 'intro' }));
      d.documentElement.classList.add('intro');
      await new Promise((res, rej) => { const sc = d.createElement('script'); sc.src = 'intro.js'; sc.onload = res; sc.onerror = () => rej(new Error('intro.js did not load again')); d.body.appendChild(sc); });
    };
    let fr = await open();
    try {
      for (let n = 1; n < 5 && !before(fr) && fr.ms < SLOW; n++) { saw(fr); fr.remove(); fr = await open(); }
      if (!before(fr)) { saw(fr); if (fr.ms >= SLOW) await again(fr); }
      ok(before(fr), 'the intro had already started or was gone, 5 times: ' + seen.join(', '));
      fr.contentWindow.dispatchEvent(new fr.contentWindow.KeyboardEvent('keydown', { key: 'Escape' }));
      ok(gone(fr), 'a key before it loaded did not open the page');
      // a frame whose intro was over before this test could switch motion on (a slow load, or a Windows that asks for
      // less motion) says nothing about the intro: it is opened again, as above
      const run = fr => fr.contentDocument.querySelector('#intro.run');
      let i = 0; seen.length = 0;
      for (let n = 0; n < 5; n++) {
        fr.remove(); fr = await open();
        for (i = 0; i++ < 60 && !run(fr) && !gone(fr);) await wait(50);
        if (run(fr)) break;
        saw(fr);
        // armed again it starts after intro.js's 800 ms and its first draws, seconds on a busy 2-core runner: until it
        // runs or ends, and which of them is said
        if (fr.ms >= SLOW) {
          await again(fr); const t1 = performance.now();
          try { await until(() => run(fr) || gone(fr), 'the intro armed again', 15000); } catch { }
          if (!run(fr)) seen.push('armed again: ' + (gone(fr) ? 'gone' : 'not started') + ' after ' + Math.round(performance.now() - t1) + ' ms');
          break;
        }
      }
      ok(run(fr), 'the intro did not start, 5 times: ' + seen.join(', '));
      Object.defineProperty(fr.contentDocument, 'hidden', { value: true, configurable: true }); fr.contentDocument.dispatchEvent(new Event('visibilitychange'));
      ok(gone(fr) && !fr.contentDocument.documentElement.classList.contains('intro-out'), 'the background did not end it, or ended it with the coming in');
      fr.remove(); fr = await open();
      if (fr.ms >= SLOW && !run(fr)) await again(fr);   // the fallback's open page is not the intro ending
      // the bound is the intro's own, from when it starts: before that come intro.js's 800 ms and its first draws, which
      // took over 1 s on the 2-core runner (CI saw it still on 7 s after the frame opened, its film not yet over)
      await until(() => run(fr) || gone(fr), 'the last intro to start or end', 15000);
      i = 0; while (i++ < 140 && !gone(fr)) await wait(50);   // the preview's page is hidden: its frames hardly come, the worst slow case
      ok(gone(fr), 'still on 7 s after it started');
    } finally { fr.remove(); }
  });

  // the first-run guide: each test sets its own devices and puts the sample ones back
  const gdKeep = () => JSON.stringify({ devs: STATE.ext.devs, found: STATE.ext.found, bulbs: STATE.bulbs, ctls: STATE.nano.ctls, prof: STATE.cfg.general.profile, sticks: STATE.sticks, msi: STATE.msi, msi_own: STATE.msi_own, ram_src: STATE.ram_src });
  const gdBack = async k => { const o = JSON.parse(k); Object.assign(STATE.ext, { devs: o.devs, found: o.found, scanning: 0 }); STATE.bulbs = o.bulbs; STATE.nano.ctls = o.ctls; Object.assign(STATE, { sticks: o.sticks, msi: o.msi, msi_own: o.msi_own, ram_src: o.ram_src });
    STATE.test = ''; STATE.cfg.general.profile = o.prof; window.mockScanStuck = window.mockSaveFail = 0; GUIDE.tips = null; GUIDE.saving = null; GUIDE.adding.clear(); GUIDE.test = '';
    STATE.preview = ''; window.mockKeepFail = 0; GUIDE.okIds.clear(); GUIDE.nm = ''; GUIDE.nmv = null; GUIDE.pv = ''; GUIDE.prob = ''; GUIDE.said = '';
    setCfg('general', 'guide', ''); emit(STATE); await wait(120); };
  // direct: haku's own memory and MSI drivers, off unless a test is about them
  const gdSet = async (devs, step, direct) => { Object.assign(STATE.ext, { devs, found: [], scanning: 0 }); STATE.bulbs = []; STATE.nano.ctls = [];
    Object.assign(STATE, { sticks: 0, msi: 0, msi_own: 0, ram_src: [] }, direct); emit(STATE); await wait(80);
    showTab('home'); setCfg('general', 'guide', step); updateGuide(); await wait(60); };
  const gd = g => $(`#guide [data-g="${g}"]`), gdSt = () => $('#guide .gd-st').textContent, gdH = () => $('#gd-h').textContent;
  const noHw = () => ok(!sent.some(o => /^fans|^cf_|^orgb_stop|^pc_own|^profile$/.test(o.cmd) || o.cmd === 'set' && o.s === 'fans'), 'fans, programs or the own lighting touched: ' + JSON.stringify(sent));

  test('guide: offered after the welcome of a new install, never after an update; skip, resume, reopen', async () => {
    const k = gdKeep();
    try {
      await fresh(); delete S.cfg.general.guide; delete STATE.cfg.general.guide; showTab('home'); updateGuide();
      ok($('#guide').classList.contains('hidden'), 'an install from before the guide (no key) gets it');
      wizard(true); $('#wz-next').click(); $('#wz-next').click(); $('#wz-next').click(); await wait(60);
      ok(cv('general', 'guide') === 'dev' && !$('#guide').classList.contains('hidden'), 'the welcome did not hand over: ' + cv('general', 'guide'));
      ok($('#home-first').classList.contains('hidden'), 'the empty Home card shows beside the guide');
      ok(gdH() === t('gd.dev.h') && $('#guide .gd-prog').textContent === t('gd.prog', 1, gdSteps().length), 'step 1: ' + gdH());
      gd('skip').click(); await wait(40);
      ok(cv('general', 'guide') === 'skip' && $('#guide').classList.contains('hidden'), 'Skip did not hide it');
      ok(document.activeElement === $('.home-help button'), 'Skip left the focus nowhere');
      setCfg('general', 'guide', 'test'); updateGuide();   // as read back after a restart
      ok(gdH() === t('gd.test.h'), 'not resumed where it was left: ' + gdH());
      setCfg('general', 'guide', 'done'); updateGuide();
      ok($('#guide').classList.contains('hidden'), 'shown again once done');
      sent.length = 0; showTab('settings'); $('#guide-open').click(); await wait(60);
      ok(cv('general', 'guide') === 'dev' && $('#tab-home').classList.contains('active') && !$('#guide').classList.contains('hidden'), 'Getting started did not open it on Home');
      ok(!sent.some(o => /^dev_|^profile/.test(o.cmd) || o.cmd === 'set' && !(o.s === 'general' && /^(guide|tab)$/.test(o.k))), 'reopening changed something: ' + JSON.stringify(sent));
      ok(document.activeElement === $('#gd-h'), 'the focus is not on the guide');
    } finally { await gdBack(k); }
  });

  test('guide device step: scanning, nothing, an error, rescan; Add once; a device added elsewhere; the real support level', async () => {
    const k = gdKeep();
    try {
      await fresh(); await gdSet([], 'dev');
      ok(gd('scan') && gd('scan').textContent === t('dev.scan') && gd('manual'), 'no Find devices or manual add');
      gd('scan').click(); await wait(20);
      ok(sent.filter(o => o.cmd === 'scan').length === 1 && gdSt() === t('dev.scanning.note') && gd('scan').disabled, 'scanning not shown: ' + gdSt());
      await wait(400);
      ok(gdSt() === t('gd.d.none') && $('#guide .gd-st.bad') && gd('scan').textContent === t('gd.d.rescan') && gd('help-start'), 'nothing found not told: ' + gdSt());
      window.mockScanStuck = 1; gd('scan').click(); await wait(30); GUIDE.scanAt -= 31000; updateGuide();
      ok(gdSt() === t('gd.d.err') && !gd('scan').disabled, 'a search that does not end is not an error: ' + gdSt());
      window.mockScanStuck = 0; STATE.ext.scanning = 0;
      STATE.ext.found = [{ kind: 'wled', title: 'WLED', host: '192.168.1.99', sub: -1, name: 'Shelf', leds: 30, info: '', added: 0 }];
      gd('scan').click(); await wait(400);
      ok(gdSt() === t('dev.found', 1) && gd('add'), 'the find not listed: ' + gdSt());
      sent.length = 0; gd('add').click(); gd('add')?.click(); await wait(150);
      ok(sent.filter(o => o.cmd === 'dev_add').length === 1, 'added ' + sent.filter(o => o.cmd === 'dev_add').length + ' times');
      ok(!gd('add') && $('#guide').textContent.includes('Shelf') && $('#guide').textContent.includes(t('gd.lv.fx')), 'the added device not in the list with its level');
      ok(gd('next') && gd('next').classList.contains('primary'), 'no Next once a device is in');
      STATE.ext.devs.push({ id: 41, kind: 'openrgb', title: 'OpenRGB', name: 'Board', host: '127.0.0.1', sub: 4, leds: 8, per_led: 1, online: 1, enabled: 1, cap: 3, info: '' },
        { id: 42, kind: 'openrgb', title: 'OpenRGB', name: 'Odd', host: '127.0.0.1', sub: 5, leds: 8, per_led: 1, online: 1, enabled: 1, cap: 2, info: '' },
        { id: 43, kind: 'openrgb', title: 'OpenRGB', name: 'Dead', host: '127.0.0.1', sub: 6, leds: 8, per_led: 1, online: 1, enabled: 1, cap: 4, info: '' });
      emit(STATE); await wait(80);   // as if added on the Devices page
      const txt = $('#guide').textContent;
      ok(txt.includes(t('gd.lv.static')) && txt.includes(t('gd.lv.exp')) && txt.includes(devStatus(devById(43))), 'static-only, experimental, unsupported not told apart');
      noHw();
    } finally { await gdBack(k); }
  });

  test('guide path step: only for a possible pair, one way chosen, a hint only from what OpenRGB can do', async () => {
    const k = gdKeep();
    try {
      await fresh();
      const dev = (id, kind, name, cap) => ({ id, kind, title: kind, name, host: '127.0.0.1', sub: id, leds: 8, per_led: 1, online: 1, enabled: 1, cap, info: '' });
      await gdSet([dev(61, 'razer', 'BlackWidow'), dev(62, 'openrgb', 'Razer BlackWidow V3', 3), dev(63, 'openrgb', 'ENE DRAM', 1)], 'dev');
      ok(gdSteps().join() === 'dev,path,test,try,save', 'no path step for a pair: ' + gdSteps());
      gd('next').click(); await wait(40);
      ok(gdH() === t('gd.path.h') && $$('#guide [data-gp]').length === 1, 'not one pair offered');
      ok($('#guide .gd-pair .hint')?.textContent === t('gd.p.rec', 'BlackWidow', t('drive.3')), 'no hint for a static-only OpenRGB device');
      sent.length = 0; const s = $('#guide [data-gp="62"]'); s.value = 'direct:61'; s.dispatchEvent(new Event('change', { bubbles: true })); await wait(80);
      ok(sets('dev.62', 'path').map(o => o.v).join() === 'direct' && sets('dev.62', 'same').map(o => o.v).join() === '61', 'the pair not set once: ' + JSON.stringify(sent));
      ok(!sets('dev.61', 'path').length && !sets('dev.62', 'own').length && !sets('dev.61', 'own').length, 'more than the pair changed');
      ok(devById(61).held + devById(62).held === 1, 'both paths drive it');
      STATE.ext.devs[1].cap = 1; STATE.ext.devs[1].same = 0; setCfg('dev.62', 'same', ''); emit(STATE); await wait(80);
      ok(!$('#guide .gd-pair .hint'), 'a hint from the name alone');
      await gdSet([dev(63, 'openrgb', 'ENE DRAM', 1)], 'dev');
      ok(gdSteps().join() === 'dev,test,try,save', 'a path step with no pair');
      noHw();
    } finally { await gdBack(k); }
  });

  test('device history and owner: a refusal by another program is its own event; haku owns it only while it reaches it, else the program or unknown', async () => {
    await fresh();
    const base = JSON.parse(JSON.stringify(STATE.ext.devs.find(d => d.online && d.enabled && !d.own && !d.held && !d.covered && !d.pro)));
    const who = x => { const m = devWhy(Object.assign({}, base, x)).match(/<dt>([^<]*)<\/dt><dd>([^<]*)<\/dd>/g).find(r => r.startsWith('<dt>' + t('why.who') + '<'));
      return m && m.replace(/^.*<dd>|<\/dd>$/g, ''); };
    ok(who({}) === 'haku', 'reached: ' + who({}));
    ok(who({ online: 0, fails: 2, info: 'no answer' }) === t('why.who.unk'), 'not reached, no reason: ' + who({ online: 0, fails: 2, info: 'no answer' }));
    ok(who({ online: 0, fails: 1, kind: 'corsairlcd', info: 'iCUE.exe busy' }) === t('why.who.app', 'iCUE'), 'the program the driver names: ' + who({ online: 0, fails: 1, kind: 'corsairlcd', info: 'iCUE.exe busy' }));
    const tx = who({ online: 0, fails: 1, kind: 'tryx', info: 'COM5 busy' });
    ok(tx === (cfRun('tryx') ? t('why.who.app', cfApp('tryx').name) : t('why.who.busy')), 'a port refused, the program not named: ' + tx);
    const ev = devEvText(Object.assign({}, base, { ev: [[1700000000, 1, 0, 1], [1700000060, 7, 0, 3], [1700000120, 2, 0, 1]] })).split('\n');
    ok(ev.length === 3 && ev[0].endsWith(t('dev.ev.2')) && ev[1].endsWith(t('dev.ev.7') + ' ×3') && ev[2].endsWith(t('dev.ev.1')), 'the history: ' + ev.join(' | '));
    ok(['en', 'ru', 'fr'].every(l => ['dev.ev.7', 'why.who.app', 'why.who.busy', 'why.who.unk'].every(k => STR[l][k])), 'a language misses the owner or history texts');
  });

  test('guide test step: Show with light on that device only, one at a time; Yes or No on its row; ended by Back, leaving, the window, the core; a lost one named; never saved', async () => {
    const k = gdKeep();
    try {
      await fresh();
      const dev = (id, kind, name, x) => Object.assign({ id, kind, title: kind, name, host: '10.0.0.' + id, sub: -1, leds: 8, per_led: 1, online: 1, enabled: 1, info: '' }, x);
      await gdSet([dev(1, 'wled', 'Strip'), dev(2, 'openrgb', 'Board', { cap: 3 }), dev(3, 'openrgb', 'Dead', { cap: 4 }), dev(4, 'tryx', 'Cooler'), dev(11, 'elgato', 'Key Light')], 'test');
      const shows = () => [...$$('#guide [data-g="show"]')].map(b => b.dataset.id), show = id => $(`#guide [data-g="show"][data-id="${id}"]`);
      // a white light takes the test too (a soft brightness step, preview.h pv_test_level); a screen and an unsupported one go to their card
      ok(shows().join() === '1,2,11', 'the test offered for ' + shows());
      ok($('#guide').textContent.includes(t('gd.t.screen')) && $$('#guide [data-g="card"]').length === 2, 'the screen and the unsupported one not sent to their card');
      const tests = () => sent.filter(o => o.cmd === 'dev_test').map(o => o.zone);
      sent.length = 0; show(1).click(); await wait(80);
      ok(tests().join() === 'zone.dev1' && gdSt() === t('gd.t.on', 'Strip'), 'Show: ' + tests() + ' / ' + gdSt());
      ok(gd('yes')?.dataset.id === '1' && gd('no')?.dataset.id === '1' && !show(1) && document.activeElement === gd('yes'), 'no Yes / No on its row, or the focus not on Yes');
      ok(!gd('next'), 'Next offered while the test light is on');
      // a second device: the first one's test ends before the second one starts (the core keeps one test zone)
      sent.length = 0; show(2).click(); await wait(80);
      ok(tests().join() === ',zone.dev2' && gdSt() === t('gd.t.on', 'Board') && gd('yes').dataset.id === '2' && show(1), 'the second Show: ' + tests() + ' / ' + gdSt());
      sent.length = 0; gd('no').click(); await wait(40);
      ok(tests().join() === '' && $$('#guide .gd-probs button').length === 4 && document.activeElement === gd('pr-dark'), 'I don\'t see it: ' + tests());
      ok(sent.every(o => o.cmd === 'dev_test'), 'No (the user\'s word) sent more than the end of the test: ' + JSON.stringify(sent));
      gd('pr-blink').click(); await wait(20);
      ok($('#guide').textContent.includes(t('gd.pr.blink.t')) && gd('help-conflict') && $$('#guide [data-g="show"][data-id="2"]').length === 2 &&
        [...$$('#guide [data-g="show"][data-id="2"]')].some(b => b.textContent === t('gd.t.again')), 'Blinks has no help or Show again');
      sent.length = 0; show(2).click(); await wait(60); gd('back').click(); await wait(20);
      ok(tests().join() === 'zone.dev2,' && cv('general', 'guide') === 'dev', 'Back left it on: ' + tests());
      setCfg('general', 'guide', 'test'); updateGuide();
      sent.length = 0; show(2).click(); await wait(60); showTab('devices'); await wait(20);
      ok(tests().join() === 'zone.dev2,', 'leaving Home left it on: ' + tests());
      showTab('home'); await wait(20);
      ok(gdSt() === t('gd.t.back'), 'not told the lights are back: ' + gdSt());
      sent.length = 0; show(2).click(); await wait(60); dispatchEvent(new Event('pagehide')); await wait(20);
      ok(tests().join() === 'zone.dev2,', 'closing the window left it on: ' + tests());
      updateGuide(); sent.length = 0; show(2).click(); await wait(1100);   // the status ticks
      STATE.test = ''; emit(STATE); await wait(60);   // the core's minute, or a layout change
      ok(gdSt() === t('gd.t.ended') && show(2), 'the core ending it not shown: ' + gdSt());
      // an error: the device drops while its test light is on, nobody clicks anything; said by its name
      sent.length = 0; show(2).click(); await wait(1100);
      ok(tests().join() === 'zone.dev2' && gdSt() === t('gd.t.on', 'Board'), 'the test did not start again: ' + tests() + ' / ' + gdSt());
      STATE.ext.devs[1].online = 0; emit(STATE); await wait(60);
      ok(tests().join() === 'zone.dev2,' && !GUIDE.test && gdSt() === t('gd.t.lost', 'Board'), 'a device lost during its test: ' + tests() + ' / ' + gdSt());
      ok(!show(2) && shows().join() === '1,11', 'a lost device still offered: ' + shows());
      ok(!sent.some(o => o.cmd === 'set' && /^zone\.|^profile\./.test(o.s) || /^profile/.test(o.cmd)), 'the test light went into the settings: ' + JSON.stringify(sent));
      noHw();
    } finally { await gdBack(k); }
  });

  test('guide naming: two identical lamps, the list reordered before Yes, the name goes to the one shown; kept on a rescan; a new device does not take the focus', async () => {
    const k = gdKeep();
    try {
      await fresh();
      const lamp = (id, x) => Object.assign({ id, kind: 'wled', title: 'WLED', name: 'Lamp', host: '192.168.1.' + id, sub: -1, leds: 30, per_led: 1, online: 1, enabled: 1, info: '' }, x);
      await gdSet([lamp(7), lamp(8)], 'test');
      const show = id => $(`#guide [data-g="show"][data-id="${id}"]`), name = 'Лампа у монитора';
      ok(gdCan().map(x => x.id).join() === '7,8', 'the keys: ' + gdCan().map(x => x.id));
      sent.length = 0; show(8).click(); await wait(80);
      ok(sent.filter(o => o.cmd === 'dev_test').map(o => o.zone).join() === 'zone.dev8', 'not the second lamp lit');
      STATE.ext.devs.reverse(); emit(STATE); await wait(80);   // a rescan lists them the other way round
      ok(gd('yes')?.dataset.id === '8' && $('#guide .found-row:first-child').textContent.includes('192.168.1.8'), 'the live row is not the lamp that was lit');
      gd('yes').click(); await wait(40);
      const box = $('#gd-nm');
      ok(box && document.activeElement === box && box.value === 'Lamp' && box.selectionStart === 0 && box.selectionEnd === 4, 'the name field not focused with the old name selected');
      ok($('#guide .gd-nm').previousElementSibling.textContent.includes('192.168.1.8'), 'the name field is not under the lamp shown');
      ok(gd('nm-ok').classList.contains('primary') && !gd('next').classList.contains('primary'), 'not one main action while naming');
      box.value = name.slice(0, 5); box.setSelectionRange(5, 5);
      STATE.ext.devs.push(lamp(9)); emit(STATE); await wait(80);   // found while the user types
      ok(document.activeElement === $('#gd-nm') && $('#gd-nm').value === name.slice(0, 5) && $('#gd-nm').selectionStart === 5, 'a new device took the focus or the text');
      ok(show(9), 'the new device not listed');
      $('#gd-nm').value = name; sent.length = 0; key($('#gd-nm'), 'Enter'); await wait(60);
      const names = sent.filter(o => o.cmd === 'set' && o.k === 'name');
      ok(names.length === 1 && names[0].s === 'dev.8' && names[0].v === name, 'the name written: ' + JSON.stringify(names));
      ok(devById(8).name === name && devById(7).name === 'Lamp' && gdSt() === t('gd.n.done', name), 'named: ' + gdSt());
      ok(document.activeElement === gd('next') && gd('next').classList.contains('primary'), 'Next not the way on');
      ok($('#guide').textContent.includes(t('gd.t.seen')), 'the lamp not marked as recognised');
      STATE.ext.devs.reverse(); emit(STATE); await wait(80);   // another rescan: the name is the device's, by its id
      ok(devById(8).name === name && gdCan().find(x => x.id === '8').name === name && gdCan().map(x => x.id).sort().join() === '7,8,9', 'the name or the keys lost on a rescan');
      // Skip and Esc write nothing
      sent.length = 0; show(7).click(); await wait(60); gd('yes').click(); await wait(30); gd('nm-skip').click(); await wait(20);
      show(9).click(); await wait(60); gd('yes').click(); await wait(30); key($('#gd-nm'), 'Escape'); await wait(20);
      ok(!$('#gd-nm') && !sent.some(o => o.cmd === 'set'), 'Skip or Esc wrote something: ' + JSON.stringify(sent));
      noHw();
    } finally { await gdBack(k); }
  });

  test('guide naming an AiDot bulb: two identical ones, the name kept by MAC when the list is reordered; no MAC, no name box', async () => {
    const k = gdKeep();
    try {
      await fresh();
      await gdSet([], 'test');
      const B = 'Matter Smart Light Bulb B38 RGBTW', bulb = (m, ip) => ({ name: B, aname: B, nk: 'bulb.a4c1380000' + m, online: 1, ip });
      STATE.bulbs = [bulb('04', '192.168.1.143'), bulb('06', '192.168.1.182')]; emit(STATE); await wait(80);
      const show = id => $(`#guide [data-g="show"][data-id="${id}"]`), name = 'Лампа у монитора';
      ok(gdCan().map(x => x.id).join() === 'bulb.a4c138000004,bulb.a4c138000006', 'the keys: ' + gdCan().map(x => x.id));
      sent.length = 0; show('bulb.a4c138000006').click(); await wait(80);
      ok(sent.filter(o => o.cmd === 'dev_test').map(o => o.zone).join() === 'zone.light2', 'not the second bulb lit: ' + JSON.stringify(sent));
      gd('yes').click(); await wait(40);
      const box = $('#gd-nm');
      ok(box && document.activeElement === box && box.value === B, 'no name box with the AiDot name');
      ok($('#guide .gd-nm').previousElementSibling.textContent.includes('192.168.1.182'), 'the name field is not under the bulb shown');
      box.value = name; sent.length = 0; key(box, 'Enter'); await wait(80);
      const names = sent.filter(o => o.cmd === 'set' && o.k === 'name');
      ok(names.length === 1 && names[0].s === 'bulb.a4c138000006' && names[0].v === name, 'the name written: ' + JSON.stringify(names));
      ok(gdSt() === t('gd.n.done.b', name) && bulbName(1) === name && bulbName(0) === B, 'named: ' + gdSt() + ' / ' + bulbName(0) + ' / ' + bulbName(1));
      STATE.bulbs.reverse(); emit(STATE); await wait(80);   // a new AiDot sign-in gives them the other way round
      ok(bulbName(0) === name && gdCan().find(x => x.id === 'bulb.a4c138000006').name === name && gdCan().find(x => x.id === 'bulb.a4c138000004').name === B, 'the name did not follow the bulb: ' + S.bulbs.map(b => b.name));
      // an old key file without the MAC: noted, and the AiDot app is the way to rename it
      STATE.bulbs = [{ name: B, aname: B, nk: '', online: 1, ip: '192.168.1.9' }]; emit(STATE); await wait(80);
      sent.length = 0; show('light:0').click(); await wait(60); gd('yes').click(); await wait(30);
      ok(!$('#gd-nm') && gdSt() === t('gd.n.aidot') && !sent.some(o => o.cmd === 'set'), 'a bulb without a MAC: ' + gdSt());
      noHw();
    } finally { await gdBack(k); }
  });

  test('guide try step: the devices taking part, Put back with the effect off, Keep once, a full settings file, a change by hand, a late Put back, leaving and closing', async () => {
    const k = gdKeep(), fx0 = [STATE.effect, STATE.cfg.general.effect];
    try {
      await fresh();
      const dev = (id, kind, name, x) => Object.assign({ id, kind, title: kind, name, host: '10.0.0.' + id, sub: -1, leds: 8, per_led: 1, online: 1, enabled: 1, info: '' }, x);
      await gdSet([dev(1, 'wled', 'Strip'), dev(2, 'openrgb', 'Board', { cap: 3 })], 'try');
      ok(gdSteps().join() === 'dev,test,try,save' && gdH() === t('gd.try.h'), 'no try step: ' + gdSteps());
      const pv = () => sent.filter(o => o.cmd === 'preview').map(o => o.zones), txt = () => $('#guide').textContent;
      ok(txt().includes(t('gd.y.in')) && txt().includes('Strip') && txt().includes('Board') && gd('try').classList.contains('primary'), 'the devices taking part not listed');
      // the effect off: Put back leaves it off (the core drops the overlay, preview.h)
      STATE.effect = 'off'; emit(STATE); await wait(60);
      sent.length = 0; gd('try').click(); await wait(80);
      ok(pv().join('|') === 'zone.dev1,zone.dev2' && gdSt() === t('gd.y.on') && document.activeElement === gd('keep'), 'Try: ' + pv() + ' / ' + gdSt());
      ok(gd('keep').classList.contains('primary') && gd('revert') && !gd('next'), 'not Keep / Put back while it is on');
      gd('revert').click(); await wait(80);
      ok(pv().join('|') === 'zone.dev1,zone.dev2|' && STATE.preview === '' && STATE.effect === 'off' && gdSt() === t('gd.y.back'), 'Put back: ' + pv() + ' / ' + STATE.effect);
      ok(!sent.some(o => /^effect$|^power$|^brightness$|^preview_keep$/.test(o.cmd) || o.cmd === 'set' && /^zone\./.test(o.s)), 'Put back wrote something: ' + JSON.stringify(sent));
      ok(document.activeElement === gd('next') && gd('next').classList.contains('primary'), 'Next not the way on');
      // a change by hand (the tray, the phone, a scenario) ends it in the core: told, and a late Put back changes nothing
      sent.length = 0; gd('try').click(); await wait(80);
      send({ cmd: 'effect', id: 'flow' }); emit(STATE); await wait(60);
      ok(gdSt() === t('gd.y.ended') && !gd('revert') && !gd('keep'), 'a change by hand not told: ' + gdSt());
      const n = sent.length; gdPvEnd(); await wait(40);
      ok(sent.length === n && STATE.effect === 'flow', 'a late Put back sent ' + JSON.stringify(sent.slice(n)));
      // Keep: once, whatever the clicks; told only on the core's answer
      sent.length = 0; gd('try').click(); await wait(80); gd('keep').click(); gd('keep').click(); await wait(10);
      ok(sent.filter(o => o.cmd === 'preview_keep').length === 1 && gdSt() === t('gd.y.keeping') && gd('keep').disabled, 'Keep: ' + JSON.stringify(sent));
      await wait(100);
      ok(gdSt() === t('gd.y.kept') && S.cfg['zone.dev1']?.mode === 'white' && S.cfg['zone.dev2']?.mode === 'white', 'kept: ' + gdSt());
      // the settings file full: said, nothing kept
      window.mockKeepFail = 1; delete STATE.cfg['zone.dev1']; delete STATE.cfg['zone.dev2']; emit(STATE); await wait(40);
      gd('try').click(); await wait(80); gd('keep').click(); await wait(120);
      ok(gdSt() === t('gd.y.full') && $('#guide .gd-st.bad') && !S.cfg['zone.dev1'] && gd('try'), 'a full settings file: ' + gdSt());
      window.mockKeepFail = 0;
      // no answer from the core: not shown as on
      sent.length = 0; gd('try').click(); await wait(80); STATE.preview = S.preview = ''; GUIDE.pvSeen = 0; GUIDE.pvAt -= 7000; updateGuide();
      ok(gdSt() === t('gd.y.noans') && $('#guide .gd-st.bad'), 'no answer: ' + gdSt());
      // a device lost during it: named, the others go on
      gd('try').click(); await wait(80); STATE.ext.devs[1].online = 0; emit(STATE); await wait(60);
      ok(gdSt().includes(t('gd.y.lost', 'Board')) && gd('keep') && $('#guide .gd-st.bad'), 'a lost device not named: ' + gdSt());
      STATE.ext.devs[1].online = 1; emit(STATE); await wait(40);
      // leaving Home, Back and closing the window put it back
      sent.length = 0; showTab('devices'); await wait(20);
      ok(pv().join('|') === '', 'leaving Home left it on: ' + pv());
      showTab('home'); sent.length = 0; gd('try').click(); await wait(80); gd('back').click(); await wait(20);
      ok(pv().join('|') === 'zone.dev1,zone.dev2|' && cv('general', 'guide') === 'test', 'Back left it on: ' + pv());
      setCfg('general', 'guide', 'try'); updateGuide();
      sent.length = 0; gd('try').click(); await wait(80); dispatchEvent(new Event('pagehide')); await wait(20);
      ok(pv().join('|') === 'zone.dev1,zone.dev2|', 'closing the window left it on: ' + pv());
      noHw();
    } finally { window.mockKeepFail = 0; [STATE.effect, STATE.cfg.general.effect] = fx0; delete STATE.cfg['zone.dev1']; delete STATE.cfg['zone.dev2']; await gdBack(k); }
  });

  test('guide with only haku\'s own memory and MSI: found, testable, continue; an unclear or given-back one is explained; none goes on without lights', async () => {
    const k = gdKeep();
    try {
      await fresh(); await gdSet([], 'dev', { sticks: 2, msi: 1, ram_src: [0, 0] });
      ok(gdAny() && gd('next') && gd('next').classList.contains('primary'), 'direct devices not counted as found');
      const txt = $('#guide').textContent;
      ok(txt.includes(t('pc.memory')) && txt.includes(stripName()) && txt.includes(t('ram.src.haku')), 'memory and MSI not listed: ' + txt.slice(0, 200));
      gd('next').click(); await wait(40);
      const shows = () => [...$$('#guide [data-g="show"]')].map(b => b.dataset.id), show = id => $(`#guide [data-g="show"][data-id="${id}"]`);
      ok(gdH() === t('gd.test.h') && shows().join() === 'ram,gpu', 'the test not offered for them: ' + shows());
      const tests = () => sent.filter(o => o.cmd === 'dev_test').map(o => o.zone);
      sent.length = 0; show('ram').click(); await wait(80);
      ok(tests().join() === 'zone.ram' && gdSt() === t('gd.t.on', `ENE · 2 ${t('chip.pcs')}`), 'Show on memory: ' + tests() + ' / ' + gdSt());
      gd('no').click(); await wait(20);
      ok(tests().join() === 'zone.ram,' && gd('pr-dark'), 'I don\'t see it on memory: ' + tests());
      sent.length = 0; show('gpu').click(); await wait(80); gd('yes').click(); await wait(40);
      // haku's own drivers have no name of their own to give: no name field, a plain note
      ok(tests().join() === 'zone.gpu,' && gdSt() === t('gd.t.ok') && !$('#gd-nm') && document.activeElement === gd('next'), 'Yes on MSI: ' + tests() + ' / ' + gdSt());
      // OpenRGB might own both sticks, and another program has the MSI: not tested, each with its reason and card
      // (one stick haku's own is still tested: the colour goes to that one only, main.c build_scene)
      await gdSet([], 'test', { sticks: 2, msi: 1, msi_own: 1, ram_src: [2, 2] });
      ok(!gd('show') && $('#guide').textContent.includes(t('gd.t.none')), 'an unclear device offered for the test');
      const g = $('#guide').textContent;
      ok(g.includes(ramSrcText()) && g.includes(t('ram.src.other')) && $$('#guide [data-g="card"]').length === 2, 'the reasons or cards missing');
      // nothing at all: the search ends empty, and the guide still goes on
      await gdSet([], 'dev'); gd('scan').click(); await wait(400);
      ok(gdSt() === t('gd.d.none') && gd('next') && gd('next').textContent === t('gd.d.go'), 'no way on without lights: ' + gdSt());
      gd('next').click(); await wait(40);
      ok(gdH() === t('gd.test.h') && $('#guide').textContent.includes(t('gd.t.none')) && gd('next'), 'continue without lights did not reach the next step');
      window.mockScanStuck = 1; await gdSet([], 'dev'); gd('scan').click(); await wait(30); GUIDE.scanAt -= 31000; updateGuide();
      ok(gdSt() === t('gd.d.err') && gd('next') && gd('next').textContent === t('gd.d.go'), 'a search error leaves no way on');
      ok(!sent.some(o => o.cmd === 'set' && /^zone\.|^layout$/.test(o.s)), 'the guide changed the lighting settings: ' + JSON.stringify(sent));
      noHw();
    } finally { await gdBack(k); }
  });

  test('guide save step: a new profile only, sent once, the name kept on an error, done only when the core has it; tips', async () => {
    const k = gdKeep(), before = profiles().map(p => p.id + p.name);
    let made = 0;
    try {
      await fresh(); await gdSet(STATE.ext.devs, 'save', { sticks: 2, ram_src: [0, 0] });
      ok($('#gd-name').value === gdName() && !profiles().some(p => p.name === $('#gd-name').value), 'the suggested name is taken: ' + $('#gd-name').value);
      window.mockSaveFail = 1; $('#gd-name').value = 'My setup'; $('#gd-name').focus();
      key($('#gd-name'), 'Enter'); gd('save').click(); gd('save').click(); await wait(20);
      const saves = sent.filter(o => o.cmd === 'profile_save');
      ok(saves.length === 1 && saves[0].id === '0' && saves[0].name === 'My setup', 'saves sent: ' + JSON.stringify(saves));
      ok(gdSt() === t('gd.s.saving') && gd('save').disabled && !$('#guide').textContent.includes(t('gd.done.h')), 'shown done before the core has it');
      await wait(100);   // the core's refusal (prof.err 1): said at once, not after the wait
      ok(gdSt() === t('prof.err.write') && $('#guide .gd-st.bad') && $('#gd-name').value === 'My setup' && gd('save').textContent === t('gd.s.retry'), 'the refusal: ' + gdSt());
      ok(profiles().length === before.length, 'a profile shows that the core did not save');
      // a core that says nothing: after the wait the same retry
      window.mockSaveFail = 'silent'; gd('save').click(); await wait(100);
      ok(gdSt() === t('gd.s.saving'), 'no answer yet, not saving: ' + gdSt());
      GUIDE.saving.at -= 7000; updateGuide();
      ok(gdSt() === t('gd.s.fail', PROFILE_MAX) && $('#gd-name').value === 'My setup' && gd('save').textContent === t('gd.s.retry'), 'the error: ' + gdSt());
      window.mockSaveFail = 0; gd('save').click(); await wait(200); made = 1;
      ok(gdH() === t('gd.done.h') && $('#guide').textContent.includes(t('gd.done.t', 'My setup') + ' ' + t('gd.done.devs', gdCan().map(x => x.name).join(', '))) && cv('general', 'guide') === 'done', 'not done: ' + gdH());
      ok(before.every(x => profiles().some(p => p.id + p.name === x)) && profiles().length === before.length + 1, 'the profiles there were changed');
      ok(document.activeElement === $('#gd-h'), 'the focus is not on the confirmation');
      // the names are the page's language now, not the one they were saved in ("ENE · 2 pcs" stayed English)
      $('#lang button[data-v="ru"]').click(); await wait(100);
      ok(gdCan().some(x => x.id === 'ram') && $('#guide').textContent.includes(t('gd.done.devs', gdCan().map(x => x.name).join(', '))) && $('#guide').textContent.includes(t('chip.pcs')) && t('chip.pcs') !== 'pcs', 'the devices not in the new language');
      $('#lang button[data-v="en"]').click(); await wait(100);
      gd('tip-prof').click(); await wait(20);
      ok(!gd('tip-prof') && document.activeElement === gd('tip-tray'), 'the first tip not gone or the focus lost');
      gd('tip-tray').click(); await wait(20);
      ok($('#guide').classList.contains('hidden') && document.activeElement === $('#prof-btn'), 'the tips did not end it');
      // all profiles taken: nothing is written, only a way to them
      const add = []; for (let n = 1; profiles().length < PROFILE_MAX; n++) if (!S.cfg['profile.' + n]?.name) { STATE.cfg['profile.' + n] = { name: 'P' + n }; add.push(n); emit(STATE); await wait(30); }
      setCfg('general', 'guide', 'save'); updateGuide();
      ok(!$('#gd-name') && gd('prof') && gd('finish') && !gd('save'), 'a save offered with every profile taken');
      add.forEach(n => delete STATE.cfg['profile.' + n]);
    } finally {
      if (made) Object.keys(STATE.cfg).forEach(s => { if (STATE.cfg[s].name === 'My setup' && /^profile\./.test(s)) delete STATE.cfg[s]; });
      await gdBack(k);
    }
  });

  test('guide: every string in every language, the remote window never shows it', async () => {
    const used = new Set((await (await fetch('app.js')).text()).match(/'gd\.[a-z.]*[a-z]'/g).map(s => s.slice(1, -1)));
    for (const s of ['dev', 'path', 'test', 'try', 'save', 'done']) { used.add('gd.' + s + '.h'); if (s !== 'done') used.add('gd.' + s + '.t'); }
    ['dark', 'blink', 'other', 'colour'].forEach(p => { used.add('gd.pr.' + p); used.add('gd.pr.' + p + '.t'); });
    const miss = ['en', 'ru', 'fr'].flatMap(l => [...used].filter(x => !STR[l][x]).map(x => l + ':' + x));
    ok(!miss.length, 'missing: ' + miss.join(' '));
    try {
      setCfg('general', 'guide', 'dev'); document.documentElement.classList.add('remote'); updateGuide();
      ok($('#guide').classList.contains('hidden'), 'shown in the remote window');
    } finally { document.documentElement.classList.remove('remote'); setCfg('general', 'guide', ''); updateGuide(); }
  });
  test('home: the scenarios line counts the ones on, names the one in charge, says when they are paused, opens their list', async () => {
    const H = $('#home-rules'), st = () => $('#home-rules-st').textContent, pro0 = { ...STATE.pro };
    try {
      showTab('home'); emit(STATE); await wait(60);
      ok(H.classList.contains('hidden'), 'shown with no scenario');
      // as the core keeps them (rule_save only; a plain set of [rule.N] is refused)
      STATE.cfg['rule.1'] = { name: 'Evening', c1: 'idle 5', a1: 'bright 20' }; STATE.cfg['rule.2'] = { name: 'Night', on: '0', c1: 'idle 9', a1: 'bright 10' };
      emit(STATE); await wait(60);
      ok(H.offsetParent && st() === t('home.rules.n', 1, 2) + ' · ' + t('home.rules.none'), 'the line: ' + st());
      STATE.rules.win = 1; emit(STATE); await wait(60);
      ok(st().endsWith(t('home.rules.win', 'Evening')), 'the one in charge: ' + st());
      STATE.rules.on = 0; emit(STATE); await wait(60);
      ok(st().endsWith(t('home.rules.paused')), 'paused: ' + st());
      Object.assign(STATE.pro, { on: 0, state: 'off' }); emit(STATE); await wait(60);
      ok(st().endsWith(t('rules.st.pro')), 'without Pro: ' + st());
      Object.assign(STATE.pro, pro0); STATE.rules.on = 1; STATE.rules.win = 0; emit(STATE); await wait(60);
      ok(['en', 'ru', 'fr'].every(l => ['home.rules.n', 'home.rules.win', 'home.rules.none', 'home.rules.paused', 'home.rules.go'].every(k => STR[l][k])), 'a text is missing in a language');
      $('#home-rules-go').click(); await until(() => SHEET.kind === 'rules' && $('#rules-panel').offsetParent, 'the scenarios window');
      ok($('#rules-panel .rule[data-n="1"]') && $('#rules-panel').textContent.includes('Night'), 'not the list of scenarios');
      ok($('#rules-panel').contains(document.activeElement), 'the focus is not in the window');
      closeSheet();
      const R0 = STATE.rules; STATE.rules = { none: 1 }; emit(STATE); await wait(60); STATE.rules = R0;
      ok(H.classList.contains('hidden'), 'shown by the open build');
    } finally {
      Object.assign(STATE.pro, pro0); Object.assign(STATE.rules, { on: 1, win: 0 });
      for (let i = 1; i <= 16; i++) delete STATE.cfg['rule.' + i];
      emit(STATE); if (SHEET.kind === 'rules') closeSheet(); await wait(60);
    }
  });

  test('phone: a firewall rule that blocks haku is shown with a button to the firewall, never changed by haku', async () => {
    const en0 = cv('remote', 'enabled', '0'), cat0 = $('#set-cats .on')?.dataset.v || 'app';
    try {
      showTab('settings'); setCat('integr'); setCfg('remote', 'enabled', '1'); STATE.remote.fw_blocks = 1; emit(STATE); await wait(60); await fresh();
      const m = $('#remote-fw'), b = m.querySelector('[data-open="firewall"]');
      ok(!m.classList.contains('hidden') && m.offsetParent && m.textContent.includes(t('phone.fw')), 'the conflict line is not shown');
      ok(b && b.offsetParent && b.textContent === t('phone.fw.open'), 'no firewall button');
      b.click(); await wait(0);
      ok(sent.length === 1 && sent[0].cmd === 'open' && sent[0].what === 'firewall', 'the button sent ' + JSON.stringify(sent));
      ok(['en', 'ru', 'fr'].every(l => STR[l]['phone.fw.open']), 'the button text is missing in a language');
      STATE.remote.fw_blocks = 0; emit(STATE); await wait(60);
      ok(m.classList.contains('hidden'), 'shown with no blocking rule');
    } finally { STATE.remote.fw_blocks = 0; setCfg('remote', 'enabled', en0); emit(STATE); await wait(30); setCat(cat0); showTab('home'); }
  });

  test('devices: one catalogue, each device once in a steady order; search by name or model; no results told from no devices; the filter kept', async () => {
    await fresh(); showTab('devices'); $('#cat-reset').click();
    const all = CATV.length, tiles = () => $$('#cat-grid .cat-tile').length, q = $('#cat-q'), keys = () => CATV.map(x => x.key).join();
    ok(all > 5 && tiles() === all && $('#cat-none').classList.contains('hidden') && $('#cat-nores').classList.contains('hidden'), 'not every device listed: ' + all);
    ok(new Set(CATV.map(x => x.key)).size === all, 'a device listed twice');
    const order = keys(); emit(STATE); await wait(80);
    ok(keys() === order, 'the order moved on an update');
    ok(['Times Gate', 'TimesFrame'].every(n => CATV.some(x => x.name === n && x.brand === 'Divoom')), 'two of one brand merged');
    const bed = CATV.find(x => x.name === 'Bedside');
    ok(bed && bed.state === 'offline' && $(`.cat-tile[data-key="${bed.key}"]`).dataset.st === 'offline', 'a bulb that does not answer left the catalogue');
    ok(CATV.find(x => x.k === 'ram').where === 'pc' && CATV.filter(x => x.k === 'bulb').every(x => x.where === 'room'), 'PC or room wrong');
    q.focus(); q.value = '300183039'; q.dispatchEvent(new Event('input'));
    ok(CATV.length === 1 && CATV[0].name === 'Times Gate' && tiles() === 1 && $('#cat-count').textContent === t('cat.count', 1, all), 'search by model: ' + CATV.map(x => x.name));
    q.value = 'timesframe'; q.dispatchEvent(new Event('input'));
    ok(CATV.length === 1 && CATV[0].name === 'TimesFrame', 'search by name: ' + CATV.map(x => x.name));
    emit(STATE); await wait(80);
    ok(q.value === 'timesframe' && document.activeElement === q && CATV.length === 1, 'an update wiped the search or took the focus');
    showTab('home'); showTab('devices');
    ok(q.value === 'timesframe' && CATV.length === 1 && JSON.parse(localStorage.getItem('cat')).q === 'timesframe', 'the search lost on the way back');
    q.value = 'zzzz'; q.dispatchEvent(new Event('input'));
    ok(!tiles() && !$('#cat-nores').classList.contains('hidden') && $('#cat-none').classList.contains('hidden') && $('#cat-nores-t').textContent === t('cat.nores.t', all), 'no results not told apart from no devices');
    $('#cat-reset').click();
    ok(!q.value && CATV.length === all && document.activeElement === q && $('#cat-nores').classList.contains('hidden'), 'reset did not clear the filters');
    $('#cat-where [data-v="room"]').click();
    ok(CATV.length && CATV.every(x => x.where === 'room') && $('#pc-tools').classList.contains('hidden') && $('#cat-where [data-v="room"]').getAttribute('aria-pressed') === 'true', 'the Room filter');
    $('#cat-where [data-v="pc"]').click();
    ok(CATV.length && CATV.every(x => x.where === 'pc') && !$('#pc-tools').classList.contains('hidden'), 'the PC filter');
    $('#cat-brand').value = 'Divoom'; $('#cat-brand').dispatchEvent(new Event('change'));
    ok(!CATV.length && !$('#cat-nores').classList.contains('hidden'), 'PC and Divoom: ' + CATV.map(x => x.name));
    $('#cat-reset').click();
  });

  test('devices: the list view, kept; a row has the switch and a brightness that an update does not pull from under the hand; on/off lights have none', async () => {
    await fresh(); showTab('devices'); $('#cat-reset').click();
    const g = $('#cat-grid'), lst = $('#cat-view [data-v="list"]'), h = CATV.find(x => x.k === 'gpu'), z = h.zone, was = cv(z, 'brightness', '');
    try {
      ok(!g.classList.contains('list') && !$$('.cat-br', g).length, 'the cards have a brightness, or start as a list');
      lst.click();
      ok(g.classList.contains('list') && lst.getAttribute('aria-pressed') === 'true' && JSON.parse(localStorage.getItem('cat')).view === 'list', 'the list not on or not kept');
      ok($$('.cat-tile', g).length === CATV.length && $$('.cat-tile .cat-pw', g).length === CATV.filter(x => devicePower(x)).length, 'a row or a switch missing');
      ok(CATV.every(x => !!$(`.cat-tile[data-key="${x.key}"] .cat-br`) === !!(x.zone && zoneCaps(x.zone).kind !== 'onoff')), 'a brightness on an on/off light or missing on a dimmable one');
      ok($(`.cat-tile[data-key="${h.key}"]`).offsetHeight < 90, 'a row is not compact: ' + $(`.cat-tile[data-key="${h.key}"]`).offsetHeight);
      const r = $(`.cat-tile[data-key="${h.key}"] .cat-br`);
      ok(+r.value === +cv(z, 'brightness', 100), 'the row does not show the brightness: ' + r.value);
      sent.length = 0; r.focus(); r.value = 37; r.dispatchEvent(new Event('input', { bubbles: true })); await wait(80);
      ok(+cv(z, 'brightness') === 37 && sets(z, 'brightness').length === 1, 'brightness not set once: ' + cv(z, 'brightness'));
      r.value = 52; emit(STATE); await wait(80);
      ok(document.activeElement === r && r.value === '52', 'an update reset the dragged brightness or took the focus');
      showTab('home'); showTab('devices');
      ok(g.classList.contains('list'), 'the list not kept on the way back');
      $('#cat-reset').click();
      ok(g.classList.contains('list'), 'reset of the filters dropped the view');
      $('#cat-view [data-v=""]').click();
      ok(!g.classList.contains('list') && !$$('.cat-br', g).length && JSON.parse(localStorage.getItem('cat')).view === '', 'back to cards');
    } finally { CAT.view = ''; saveCat(); if (was !== '') setCfg(z, 'brightness', was); buildCatalog(); }
  });

  test('mood: folded to one line by default, opens to the box and back, kept', async () => {
    await fresh(); showTab('effects');
    const m = $('#mood'), tg = $('#mood-tg'), was = MOOD.open;
    try {
      MOOD.open = false; updateMood();
      ok(m.classList.contains('shut') && tg.getAttribute('aria-expanded') === 'false' && !$('#mood-form').getClientRects().length && m.offsetHeight < 60, 'not folded: ' + m.offsetHeight);
      tg.click();
      ok(!m.classList.contains('shut') && tg.getAttribute('aria-expanded') === 'true' && document.activeElement === $('#mood-in') && localStorage.getItem('mood') === '1', 'did not open, focus the box or keep it');
      updateMood();
      ok(!m.classList.contains('shut'), 'an update folded it');
      tg.click();
      ok(m.classList.contains('shut') && localStorage.getItem('mood') === '0', 'did not fold back');
    } finally { MOOD.open = was; try { localStorage.setItem('mood', was ? '1' : '0'); } catch (e) { } updateMood(); }
  });

  test('ctrl+k: the command box opens on the key (any layout), filters, moves with the arrows, runs a page or a switch, closes back where it was; not over a sheet', async () => {
    await fresh(); showTab('home');
    const box = $('#cmdk'), q = $('#cmdk-q'), from = $('#nav button[data-tab="home"]'), open = () => !box.classList.contains('hidden');
    const key = (k, o = {}) => (o.target || document).dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...o }));
    const ctrlK = () => key('л', { code: 'KeyK', ctrlKey: true });
    const type = v => { q.value = v; q.dispatchEvent(new Event('input', { bubbles: true })); };
    const h = heroItems(true).find(x => devicePower(x)?.dev), on0 = devicePower(h).on;
    try {
      from.focus(); ctrlK();
      ok(open() && document.activeElement === q, 'Ctrl+K on a Russian layout did not open it or focus the box');
      ok(q.getAttribute('role') === 'combobox' && q.getAttribute('aria-controls') === 'cmdk-list' && q.getAttribute('aria-expanded') === 'true', 'the box is not a combobox');
      const n = $$('#cmdk-list [role="option"]').length;
      ok(n === CMDK.shown.length && n > 8 && q.getAttribute('aria-activedescendant') === 'cmdk-o-0' && $('#cmdk-o-0').getAttribute('aria-selected') === 'true', 'the list or its first choice: ' + n);
      key('ArrowUp', { target: q });
      ok(q.getAttribute('aria-activedescendant') === 'cmdk-o-' + (n - 1) && $$('#cmdk-list [aria-selected="true"]').length === 1, 'up from the first does not wrap to the last');
      key('Escape', { target: q });
      ok(!open() && document.activeElement === from, 'Escape did not close it or give the focus back');
      ctrlK(); type('zzqqxx');
      ok(!$$('#cmdk-list li').length && !$('#cmdk-none').classList.contains('hidden') && q.getAttribute('aria-expanded') === 'false' && !q.hasAttribute('aria-activedescendant'), 'nothing found is not said');
      type(t('nav.settings').toUpperCase());
      ok(CMDK.shown[0]?.id === 'p-settings', 'the settings page not found first: ' + CMDK.shown.map(x => x.id));
      key('Enter', { target: q });
      ok(!open() && $('#nav button[data-tab="settings"]').classList.contains('active'), 'Enter did not open the page');
      ctrlK(); type(h.name);
      const w = CMDK.shown.findIndex(x => x.id === 'w-' + h.key);
      ok(w >= 0 && CMDK.shown[w].label === t(on0 ? 'cmd.off' : 'cmd.on', h.name), 'the switch of ' + h.name + ' not offered');
      sent.length = 0; $(`#cmdk-list li[data-i="${w}"]`).click();
      ok(!open() && devicePower(h).on === !on0 && sent.length > 0, 'the switch did not switch or did not send');
      ctrlK();
      ok(CMDK.items.find(x => x.id === 'w-' + h.key).label === t(on0 ? 'cmd.on' : 'cmd.off', h.name), 'the label did not follow the new state');
      ctrlK();
      ok(!open(), 'Ctrl+K again does not close it');
      openSheet(h, 100, 100); ctrlK();
      ok(!open(), 'it opened over the device sheet');
      closeSheet();
      $('#cmdk-btn').click();
      ok(open() && document.activeElement === q, 'the header button does not open it');
      box.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
      ok(!open(), 'a click outside does not close it');
    } finally { if (open()) cmdkClose(); if (SHEET.kind) closeSheet(); if (devicePower(h).on !== on0) togglePower(h); showTab('home'); }
  });

  test('devices: nothing found at all is its own empty state, with Add and Help', async () => {
    await fresh(); showTab('devices'); $('#cat-reset').click();
    const none = JSON.parse(JSON.stringify(STATE));
    Object.assign(none, { bulbs: [], nano: { ctls: [] }, sticks: 0, msi: null }); none.ext.devs = [];
    emit(none); await wait(80);
    ok(!$('#cat-none').classList.contains('hidden') && $('#cat-nores').classList.contains('hidden') && !$$('#cat-grid .cat-tile').length && !$('#cat-count').textContent && $('#cat-none [data-help="start"]'), 'no devices: ' + $('#cat-count').textContent);
    emit(STATE); await wait(80);
    ok($('#cat-none').classList.contains('hidden') && $$('#cat-grid .cat-tile').length, 'the devices not back');
  });

  test('devices: a tile with its own look goes back to the common lighting, the inheritance only: its own colours stay', async () => {
    await fresh(); showTab('devices'); $('#cat-reset').click();
    const z = 'zone.gpu', keep = { effect: cv(z, 'effect', ''), mode: cv(z, 'mode', ''), palette: cv(z, 'palette', '') }, tile = () => $('.cat-tile[data-key="gpu"]');
    try {
      ok(keep.effect && tile().querySelector('.cat-own.on') && tile().querySelector('.cat-revert'), 'its own effect not shown');
      tile().querySelector('.cat-revert').click();
      ok(cv(z, 'effect', '') === '' && cv(z, 'mode', '') === 'effect' && cv(z, 'palette', '') === keep.palette, 'more than the inheritance changed: ' + cv(z, 'palette', ''));
      ok(!tile().querySelector('.cat-own.on') && !tile().querySelector('.cat-revert') && tile().querySelector('.cat-own').textContent === t('cat.global'), 'the tile still says its own');
    } finally { setCfg(z, 'effect', keep.effect); setCfg(z, 'mode', keep.mode); }
  });

  test('devices: a tile opens its own card in the sheet; on close the card goes home and the focus back to the tile', async () => {
    await fresh(); showTab('devices'); $('#cat-reset').click();
    const b = $('.cat-tile[data-key="ram"] .cat-open'); b.focus(); b.click(); await wait(80);
    ok(!$('#sheet').classList.contains('hidden') && SHEET.kind === 'ram' && $('#sheet-body #ram-card'), 'the tile did not open its card');
    emit(STATE); await wait(80);
    closeSheet(); await wait(20);
    // a card in the sheet is flat: no picture behind its text (a lead card's corner lines tiled into a hatch there)
    for (const h of [{ k: 'nano' }, { k: 'bulb', i: 0 }]) {
      openSheet(h, 0, 0);
      const bad = $$('#sheet-body > .card').filter(c => getComputedStyle(c).backgroundImage !== 'none');
      ok($('#sheet-body > .card.lead') && !bad.length, 'a picture behind a card of the ' + h.k + ' sheet: ' + bad.map(c => c.className));
      closeSheet();
    }
    ok(document.activeElement === $('.cat-tile[data-key="ram"] .cat-open'), 'focus not back on the tile: ' + (document.activeElement || {}).className);
    ok($('#ram-card').closest('#dev-store'), 'the card did not go back to its place');
  });

  test('the live colours: asked for only where they are drawn (Home, Devices, a device sheet), a frame at once on return', async () => {
    const live = () => sent.filter(o => o.cmd === 'frames').map(o => o.live).join('');
    try {
      showTab('home'); await fresh();
      for (const p of ['effects', 'settings', 'help', 'fans']) { showTab(p); ok(FRAMES.live === false, p + ': still asks for 20 a second'); }
      ok(live() === '0', 'one message for four pages: ' + live());
      F = { ram: [[], []], gpu: [], board: null, bulbs: [], nano: {}, ext: {} };
      const n = FRAMES.sent; showTab('home');
      ok(FRAMES.live && FRAMES.sent === n + 1 && F.ram[0].length === 8, `Home: no frame at once (${FRAMES.sent - n}, ${F.ram[0].length} RAM LEDs)`);
      showTab('devices'); ok(live() === '01', 'Devices is live too: ' + live());
      // a device sheet over a page that draws nothing has its own live view
      showTab('settings'); openSheet({ k: 'ram' }, 0, 0);
      ok(SHEET.kind === 'ram' && FRAMES.live, 'a RAM sheet over Settings gets no live colours');
      openSheet({ k: 'fx' }, 0, 0); ok(SHEET.kind === 'fx' && !FRAMES.live, 'the effect sheet draws none, yet asks');
      closeSheet(); ok(!FRAMES.live && live() === '01010', 'closed: ' + live());
    } finally { closeSheet(); showTab('home'); }
  });

  test('the nav: six pages, a new brand adds none; its one mark sits on the open page; tiles move only with motion on', async () => {
    await fresh();
    const pages = () => $$('#nav button[data-tab]').map(b => b.dataset.tab).join(), w = motionWas();
    const moving = () => document.getAnimations().some(a => a.effect && a.effect.target && a.effect.target !== $('#cat-grid') && $('#cat-grid').contains(a.effect.target));
    const navPages = PAGES.filter(p => p !== 'help').join();   // Help is the header's ? button
    ok(pages() === navPages, 'nav: ' + pages());
    STATE.ext.devs.push({ id: 77, kind: 'lifx', title: 'LIFX', name: 'Desk LIFX', host: '192.168.1.77', sub: -1, leds: 1, per_led: 0, online: 1, enabled: 1 });
    try {
      emit(STATE); await wait(80);
      ok(pages() === navPages, 'a brand got a button: ' + pages());
      for (const p of ['effects', 'devices', 'settings', 'home']) {
        showTab(p); const b = $(`#nav [data-tab="${p}"]`), n = $('#nav').style;
        ok(n.getPropertyValue('--ny') === b.offsetTop + 'px' && n.getPropertyValue('--nh') === b.offsetHeight + 'px', 'the mark not on ' + p);
      }
      shown(true); motion('0'); showTab('devices'); $('#cat-reset').click();
      $('#cat-where [data-v="room"]').click(); $('#cat-reset').click();
      ok(!moving(), 'tiles move with motion off');
      // at rest the mark is a dot at the middle of the open page: both its ends are there
      const at = $('#nav [data-tab="devices"]'), mid = at.offsetTop + at.offsetHeight / 2, ends = ['--nl', '--nt'].map(v => parseFloat(getComputedStyle($('#nav')).getPropertyValue(v)));
      ok(ends.every(v => Math.abs(v - mid) < .01), 'the dot not at the middle of devices: ' + ends + ' vs ' + mid);
      // the dot breathes only with motion on
      const pulse = () => $('#nav').getAnimations().some(a => a.animationName === 'nav-pulse');
      ok(!pulse(), 'the dot pulses with motion off');
      motion('1'); ok(pulse(), 'the dot does not pulse with motion on'); motion('0');
      // neither spring gives the nav a scroll bar: a released button a little past its size, the mark past the last page
      const n = $('#nav'), last = $('#nav [data-tab="settings"]'), box = () => [n.clientWidth, n.clientHeight, n.scrollHeight].join(), was = box();
      last.style.scale = 1.02; n.style.setProperty('--ny', n.scrollHeight + 'px');
      const sprung = box(); last.style.scale = ''; navMark();
      ok(sprung === was, 'the nav scrolls under its own motion: ' + was + ' -> ' + sprung);
      motion('1'); $('#cat-where [data-v="room"]').click(); $('#cat-reset').click();
      ok(moving(), 'no tile moved with motion on');
    } finally { motionBack(w); STATE.ext.devs.pop(); emit(STATE); await wait(80); }
  });

  test('motion: pages, settings cards, dialogs, the sheet and pressed buttons move with a direction, and not at all with animations off', async () => {
    await fresh();
    const w = motionWas(), an = q => getComputedStyle($(q)).animationName, from = k => $('main').style.getPropertyValue(k);
    const ptr = (el, k) => el.dispatchEvent(new PointerEvent(k, { bubbles: true })), b = $('#nav [data-tab="home"]');
    const look = () => [an('#tab-settings .card:not(.cat-off)'), an('#pdlg-form'), an('#sheet .sheet')].join();
    try {
      shown(true); motion('1'); showTab('home');
      ok(an('#tab-home > .card') === 'tab-in', 'a page block does not come in: ' + an('#tab-home > .card'));
      showTab('fans'); ok(from('--inx') === '0' && from('--iny') === '1', 'a page further down does not come from below: ' + from('--inx') + ' ' + from('--iny'));
      showTab('home'); ok(from('--iny') === '-1', 'a page further up does not come from above: ' + from('--iny'));
      showTab('settings'); setCat('app'); setCat('control');
      const cards = $$('#tab-settings [data-cat="control"]');
      ok(from('--inx') === '1' && from('--iny') === '0', 'the next category does not come from the right: ' + from('--inx') + ' ' + from('--iny'));
      ok(cards.length > 1 && cards.every((c, i) => c.style.getPropertyValue('--mi') === String(i) && getComputedStyle(c).animationName === 'tab-in'), 'its cards do not come in one after another');
      setCat('app'); ok(from('--inx') === '-1', 'the category before does not come from the left: ' + from('--inx'));
      document.body.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 40, clientY: 50, detail: 1 }));
      ok($('#pdlg-form').style.getPropertyValue('--px') === '40px' && $('#pdlg-form').style.getPropertyValue('--py') === '50px', 'a dialog does not know where the click was');
      $('#pdlg').classList.remove('hidden'); openSheet({ k: 'fx' }, 0, 0);
      ok(an('#pdlg-form') === 'dlg-in' && an('#sheet .sheet') !== 'none', 'a dialog or the sheet opens still: ' + look());
      ptr(b, 'pointerdown'); ok(b.getAnimations().length === 1 && parseFloat(b.getAnimations()[0].effect.getKeyframes()[1].scale) < 1 && b.getAnimations()[0].effect.getTiming().fill === 'forwards', 'a pressed button does not sink and stay down');
      ptr(b, 'pointerup'); ok(b.getAnimations().length === 1 && b.getAnimations()[0].effect.getTiming().fill !== 'forwards', 'a released button does not spring back');
      b.getAnimations().forEach(a => a.cancel());
      motion('0'); openSheet({ k: 'fx' }, 0, 0);
      ok(look() === 'none,none,none', 'something still comes in with animations off: ' + look());
      showTab('home'); ok(an('#tab-home > .card') === 'none', 'a page block moves with animations off');
      ptr(b, 'pointerdown'); ptr(b, 'pointerup'); ok(!b.getAnimations().length, 'a button springs with animations off');
    } finally { $('#pdlg').classList.add('hidden'); closeSheet(); setCat('app'); motionBack(w); }
  });

  test('settings: one category at a time, picked by its tab and kept', async () => {
    await fresh(); showTab('settings');
    for (const v of ['app', 'control', 'integr', 'about']) {
      $(`#set-cats button[data-v="${v}"]`).click();
      const on = $$('#tab-settings [data-cat]').filter(c => !c.classList.contains('cat-off'));
      ok(on.length && on.every(c => c.dataset.cat === v) && $(`#set-cats [data-v="${v}"]`).getAttribute('aria-selected') === 'true' && localStorage.getItem('setcat') === v, 'category ' + v);
    }
    setCat('nosuch'); ok($('#set-cats [data-v="app"]').classList.contains('on'), 'an unknown category');
    // what the lights do sits with the hotkeys; the log opens from Help only
    const cat = q => $(q).closest('[data-cat]').dataset.cat;
    ok(cat('#on-exit') === 'control' && cat('#fps') === 'control' && cat('#hotkeys') === 'control' && cat('#quit') === 'app', 'the light settings are not under Control');
    ok(!$('#tab-settings [data-open="log"]') && $('#help-tools [data-open="log"]'), 'the log button: one, in Help');
  });

  test('home: Alt+arrows swap a tile with its neighbour, the focus stays on it; an end does not wrap', async () => {
    await fresh(); showTab('home'); await wait(60);
    const was = cv('ui', 'hero_order', ''), keys = () => heroItems('any').map(it => it.key);
    const btn = k => [...$('#hero-keys').children].find(x => x.dataset.k === k && !x.hasAttribute('data-pw'));
    const alt = (el, k) => { const e = new KeyboardEvent('keydown', { key: k, altKey: true, bubbles: true, cancelable: true }); el.dispatchEvent(e); return e; };
    try {
      const k0 = keys(), first = HERO.hits.find(x => k0.includes(x.key)).key;
      btn(first).focus();
      ok(alt(btn(first), 'ArrowLeft').defaultPrevented && keys().join() === k0.join(), 'the first tile moved left');
      alt(btn(first), 'ArrowRight'); await wait(60);
      const k1 = keys();
      ok(k1.join() !== k0.join() && k1.indexOf(first) > k0.indexOf(first) && cv('ui', 'hero_order', '') === k1.join(), 'not swapped: ' + k1);
      ok(document.activeElement === btn(first), 'the focus left the tile: ' + (document.activeElement || {}).dataset?.k);
      alt(btn(first), 'ArrowLeft'); await wait(60);
      ok(keys().join() === k0.join(), 'back: ' + keys());
      ok(!key(btn(first), 'ArrowRight').defaultPrevented && keys().join() === k0.join(), 'an arrow alone moved it');
    } finally { setCfg('ui', 'hero_order', was); showTab('home'); }
  });

  test('home quick menu: the menu key on a tile; power, brightness, a colour that keeps the rest of the palette, Effect; Escape back to the tile; groups spread; fans have none', async () => {
    await fresh(); showTab('home'); await wait(60);
    const btn = k => [...$('#hero-keys').children].find(x => x.dataset.k === k && !x.hasAttribute('data-pw'));
    const menu = el => { const e = new MouseEvent('contextmenu', { bubbles: true, cancelable: true }); el.dispatchEvent(e); return e; };
    const qm = $('#qmenu'), h = HERO.hits.find(x => x.k === 'gpu'), z = h.zone;
    const was = ['palette', 'mode', 'brightness'].map(k => [k, cv(z, k, '')]), was1 = ['palette', 'mode'].map(k => [k, cv('zone.dev1', k, '')]), pw = cv('layout', 'gpu_enabled', '1');
    let n = 0;
    try {
      setCfg(z, 'palette', '#111111,#222222,#333333'); setCfg(z, 'mode', 'effect'); sent.length = 0;
      const b = btn(h.key); b.focus();
      ok(menu(b).defaultPrevented && !qm.classList.contains('hidden'), 'no menu on the tile');
      ok(qm.contains(document.activeElement) && $('#qm-name').textContent === h.name, 'the focus or the name: ' + $('#qm-name').textContent);
      $('#qmenu [data-c="#FF0000"]').click();
      ok(parsePal(cv(z, 'palette')).join() === '#FF0000,#222222,#333333' && cv(z, 'mode') === 'static', 'colour: ' + cv(z, 'palette') + ' ' + cv(z, 'mode'));
      ok(sets(z, 'palette').length === 1 && sets(z, 'mode').length === 1, 'not sent once');
      ok($('#qmenu [data-c="#FF0000"]').getAttribute('aria-pressed') === 'true' && document.activeElement === $('#qmenu [data-c="#FF0000"]'), 'the colour is not shown as on, or the focus left it');
      const r = $('#qmenu .qm-br'); r.value = 40; r.dispatchEvent(new Event('input', { bubbles: true })); await wait(80);
      ok(cv(z, 'brightness') === '40' && sets(z, 'brightness').some(o => o.v === '40'), 'brightness: ' + cv(z, 'brightness'));
      $('#qmenu [data-m="effect"]').click();
      ok(cv(z, 'mode') === 'effect' && parsePal(cv(z, 'palette')).join() === '#FF0000,#222222,#333333', 'Effect: ' + cv(z, 'mode'));
      const p = $('#qmenu .qm-pw'); p.click(); await wait(20);
      ok(cv('layout', 'gpu_enabled', '1') !== pw && p.checked === (cv('layout', 'gpu_enabled', '1') !== '0'), 'power: ' + cv('layout', 'gpu_enabled', '1'));
      p.click(); await wait(20);
      ok(cv('layout', 'gpu_enabled', '1') === pw, 'power not back');
      key(document.activeElement, 'Escape');
      ok(qm.classList.contains('hidden') && document.activeElement === btn(h.key), 'Escape: not closed, or the focus is not on the tile');
      // All settings: the device's sheet
      menu(btn(h.key)); $('#qmenu .qm-all').click(); await wait(60);
      ok(qm.classList.contains('hidden') && SHEET.kind, 'All settings did not open the sheet');
      closeSheet(); await wait(60);
      // a group: its colour goes to its devices
      n = groupNew(); groupAdd(n, 'zone.gpu'); groupAdd(n, 'zone.dev1'); drawHero(); await wait(60);
      const g = HERO.hits.find(x => x.k === 'group' && x.g === n);
      ok(g && qmOpen(g, 100, 100), 'no menu for the group');
      $('#qmenu [data-c="#00FF6A"]').click();
      ok(['zone.gpu', 'zone.dev1'].every(x => parsePal(cv(x, 'palette'))[0] === '#00FF6A' && cv(x, 'mode') === 'static'), 'the group did not spread');
      qmClose();
      const f = HERO.hits.find(x => x.k === 'fan' || x.k === 'add');
      if (f) ok(!qmOpen(f, 100, 100) && qm.classList.contains('hidden'), 'a ' + f.k + ' tile got a menu');
    } finally {
      qmClose(); if (n) setMembers(n, []);
      was.forEach(([k, v]) => setCfg(z, k, v)); was1.forEach(([k, v]) => setCfg('zone.dev1', k, v)); if (cv('layout', 'gpu_enabled', '1') !== pw) togglePower(h);
      showTab('home');
    }
  });

  test('a profile picked shows as asked until the core has it on, then as on', async () => {
    await fresh();
    const was = +cv('general', 'profile', 0), to = was === 2 ? 3 : 2; sent.length = 0;
    try {
      profGo(to);
      ok(sent.some(m => m.cmd === 'profile' && m.id === String(to)) && $('#prof-btn').classList.contains('busy') && $('#prof-btn').getAttribute('aria-busy') === 'true', 'not shown as asked');
      await wait(250);
      ok(!$('#prof-btn').classList.contains('busy') && $('#prof-btn').getAttribute('aria-busy') === 'false' && $('#prof-cur').textContent === profCur().name && profCur().id === to, 'not shown as on: ' + $('#prof-cur').textContent);
    } finally { profGo(was); await wait(250); }
  });

  // ---- the effects library: catalogue, search, settings, ready-made looks, the input's state
  const fxOpen = () => { showTab('effects'); FX_TAB = 'fx'; FXQ = ''; buildEffects(); };
  test('effects: each one once in a named group, no empty group, every card with its name, line, preview and needs', async () => {
    await fresh(); fxOpen();
    const cards = $$('#fx-grid .fx[data-id]'), ids = cards.map(b => b.dataset.id);
    ok(new Set(ids).size === ids.length && S.effects.every(e => ids.includes(e.id)), 'cards: ' + ids.join(','));
    for (const id of ['pendulum', 'interference', 'steps', 'twinkle', 'meteor']) ok(ids.includes(id), id + ' missing');
    for (const h of $$('#fx-grid .fx-head')) {
      const n = cards.filter(b => h.dataset.g === 'fav' ? favs().includes(b.dataset.id) : !favs().includes(b.dataset.id) && (FX_GROUP[b.dataset.id] || 'waves') === h.dataset.g).length;
      ok(n > 0 && +h.querySelector('i').textContent === n && !/fx\.g\./.test(h.textContent), 'group ' + h.dataset.g + ': ' + h.textContent + ', ' + n + ' cards');
    }
    for (const b of cards) {
      const id = b.dataset.id, txt = b.querySelector('b').textContent + ' ' + b.querySelector('small').textContent;
      ok(!/(^|\s)(fx|short)\./.test(txt) && b.querySelector('canvas') && !/^desc\./.test(t('desc.' + id)), 'card ' + id + ': ' + txt);
      ok(!!b.querySelector('.tag:not(.demo)') === !!FX_NEEDS[id] && !!b.querySelector('.tag.demo') === !!FX_DEMO[id], 'badges of ' + id);
    }
    ok(fxName('twinkle') === t('fx.twinkle') && fxName('meteor') === t('fx.meteor'), 'names');
  });

  test('effect search: by name or description, empty groups hidden, a line when nothing matches', async () => {
    await fresh(); fxOpen();
    try {
      const q = $('#fx-q'), shown = () => $$('#fx-grid .fx[data-id]:not(.hidden)').map(b => b.dataset.id);
      q.value = fxName('meteor'); q.dispatchEvent(new Event('input', { bubbles: true }));
      ok(shown().includes('meteor') && shown().length < S.effects.length, 'shown: ' + shown());
      ok($$('#fx-grid .fx-head:not(.hidden)').every(h => +h.querySelector('i').textContent > 0), 'an empty group shows');
      ok($('#fx-grid .fx-none').classList.contains('hidden'), 'the nothing-found line shows with results');
      q.value = 'zzqqxx'; q.dispatchEvent(new Event('input', { bubbles: true }));
      ok(!shown().length && !$$('#fx-grid .fx-head:not(.hidden)').length && !$('#fx-grid .fx-none').classList.contains('hidden'), 'nothing found is not said');
    } finally { FXQ = ''; buildEffects(); }
  });

  test('effect settings: the usual ones, rare ones under More, units, choices that show others, a reset', async () => {
    await fresh(); showTab('effects');
    const was = S.effect, box = $('#fx-params');
    try {
      S.effect = 'pendulum'; renderEffectSide();
      const top = [...box.children].filter(e => e.matches('.field, .set-row')).map(e => e.querySelector('[data-k]').dataset.k);
      const adv = [...box.querySelectorAll('details.fx-adv [data-k]')].map(e => e.dataset.k);
      ok(top.join() === 'motion,width,tail,mirror' && [...new Set(adv)].join() === 'axis,soft,bg', 'shown: ' + top + ' | ' + adv);
      ok(/%$/.test(box.querySelector('b[data-k="width"]').textContent) && !/fxp\./.test(box.textContent), 'units or labels: ' + box.textContent);
      ok(box.querySelector('.fx-reset').disabled, 'reset on with nothing set');
      const r = box.querySelector('input[data-k="width"]'); r.value = 40; r.dispatchEvent(new Event('input')); r.dispatchEvent(new Event('change')); flushSets();
      ok(cv('pendulum', 'width', '') === '40' && $('#fx-params b[data-k="width"]').textContent === '40%', 'width not set: ' + cv('pendulum', 'width', ''));
      S.effect = 'meteor'; renderEffectSide(); S.effect = 'pendulum'; renderEffectSide();
      ok(cv('pendulum', 'width', '') === '40' && +$('#fx-params input[data-k="width"]').value === 40, 'lost on an effect switch');
      sent.length = 0; $('#fx-params .fx-reset').click();
      ok(sets('pendulum', 'width').some(o => o.v === '') && cv('pendulum', 'width', '') === '' && $('#fx-params .fx-reset').disabled, 'reset: ' + JSON.stringify(sent));
      // audio: the level's settings, then the beat's
      S.effect = 'audio'; renderEffectSide();
      const ks = () => [...box.querySelectorAll('[data-k]')].map(e => e.dataset.k);
      ok(ks().includes('dir') && ks().includes('peak') && !ks().includes('gap'), 'level: ' + ks());
      box.querySelector('.seg[data-k="mode"] [data-v="1"]').click();
      ok(!ks().includes('peak') && ks().includes('gap') && ks().includes('decay'), 'beat: ' + ks());
      ok(/ms$/.test(box.querySelector('b[data-k="gap"]').textContent), 'gap without ms: ' + box.querySelector('b[data-k="gap"]').textContent);
      box.querySelector('.fx-reset').click();
      // breathe: a cycle in seconds hides the speed
      S.effect = 'breathe'; renderEffectSide();
      ok(!$('#fx-speed-field').classList.contains('hidden') && box.querySelector('b[data-k="cycle"]').textContent === t('fxp.byspeed'), 'cycle 0');
      setCfg('breathe', 'cycle', '8'); renderEffectSide();
      ok($('#fx-speed-field').classList.contains('hidden') && box.querySelector('b[data-k="cycle"]').textContent === '8 ' + t('u.s'), 'cycle 8 s');
      setCfg('breathe', 'cycle', '');
    } finally { S.effect = was; renderEffectSide(); }
  });

  test('ready-made looks: one click puts it on and lights it, an edit makes it the effect again, + saves a new copy', async () => {
    await fresh(); showTab('effects');
    const was = S.effect, br = STATE.brightness, keep = JSON.stringify(S.cfg), before = presets().map(p => p.id);
    try {
      FX_TAB = 'presets'; buildEffects();
      ok($$('#fx-grid .fx[data-builtin]').length === 8 && !/bp\./.test($('#fx-grid').textContent), 'cards: ' + $$('#fx-grid .fx[data-builtin]').length);
      $('#fx-grid .fx[data-builtin="neon"]').click(); await wait(60);
      ok(S.effect === 'pendulum' && cv('pendulum', 'width', '') === '24' && cv('pendulum', 'mirror', '') === '1' && sent.some(o => o.cmd === 'effect' && o.id === 'pendulum'), 'not applied');
      ok(builtinActive() && builtinActive().id === 'neon' && $('#fx-grid .fx[data-builtin="neon"]').classList.contains('on') && $('#fx-name').textContent === t('bp.neon'), 'not lit');
      setCfg('pendulum', 'tail', '70'); renderEffectSide();
      ok(!builtinActive() && !$('#fx-grid .fx[data-builtin="neon"]').classList.contains('on') && $('#fx-name').textContent === fxName('pendulum'), 'still lit after an edit');
      sent.length = 0;
      $('#fx-grid .fx[data-builtin="embers"] .pmenu').click(); await wait(80);
      const ps = sent.filter(o => o.cmd === 'preset_save');
      ok(ps.length === 1 && ps[0].id === '0' && ps[0].effect === 'twinkle', 'save: ' + JSON.stringify(ps));
      const added = presets().filter(p => !before.includes(p.id));
      ok(added.length === 1 && S.cfg['preset.' + added[0].id]['fx.density'] === '30' && before.every(id => S.cfg['preset.' + id].name), 'copy: ' + JSON.stringify(added));
    } finally { STATE.cfg = JSON.parse(keep); STATE.brightness = br; S.effect = was; bridge.postMessage(JSON.stringify({ cmd: 'get' })); await wait(120); FX_TAB = 'fx'; buildEffects(); }
  });

  test('an effect that follows a reading says when there is none: no sound device, silence, the sensor lost', async () => {
    await fresh(); showTab('effects');
    const was = S.effect, st = () => $('#fx-state').classList.contains('hidden') ? '' : $('#fx-state').textContent;
    try {
      S.effect = 'audio'; S.fx_audio = -1; renderEffectSide(); ok(st() === t('fxs.nocap'), 'no capture: ' + st());
      S.fx_audio = 0; updateFxState(); ok(st() === t('fxs.silent'), 'silence: ' + st());
      S.fx_audio = 1; updateFxState(); ok(!st(), 'sound: ' + st());
      S.effect = 'temperature'; S.fx_temp = 0; renderEffectSide(); ok(st() === t('fxs.notemp'), 'lost: ' + st());
      S.fx_temp = 1; updateFxState(); ok(!st(), 'reading: ' + st());
      S.effect = 'flow'; S.fx_temp = 0; renderEffectSide(); ok(!st(), 'shown for another effect');
    } finally { S.fx_audio = S.fx_temp = -2; S.effect = was; renderEffectSide(); }
  });

  // the constructor: [custom] l1..l8 and k1..k3 as effects.c comp_load reads them
  const cmpLines = () => [1, 2, 3, 4, 5, 6, 7, 8].map(i => cv('custom', 'l' + i, '')).filter(Boolean);
  // what is lit: [custom], or the reactor when it is empty (effects.c comp_load)
  const litLines = () => cmpLines().length ? cmpLines() : fxPreview.comp.DEFAULT.map(s => fxPreview.comp.line(fxPreview.comp.parse(s)));
  const cmpKeep = async fn => {
    const was = S.effect, keep = JSON.stringify(S.cfg);
    try { await fn(); } finally {
      if (!$('#cdlg').classList.contains('hidden')) cmpClose(); if (!$('#share-dlg').classList.contains('hidden')) closeShare();
      flushSets(); STATE.cfg = JSON.parse(keep); STATE.effect = S.effect = was; bridge.postMessage(JSON.stringify({ cmd: 'get' })); await wait(120); renderEffectSide();
    }
  };
  // the editor's draft as [lines, knobs]
  const dl = () => JSON.parse(CMP.cur)[0], dk = () => JSON.parse(CMP.cur)[1];
  const tutPick = v => { const s = $('#cdlg-tut'); s.value = v; s.dispatchEvent(new Event('change', { bubbles: true })); };
  const cmpSets = () => sent.filter(o => o.cmd === 'set' && o.s === 'custom' || o.cmd === 'comp_apply');
  test('constructor: add, hide, move and delete layers; its own undo and redo; a draft until Apply, then [custom] at once', async () => {
    await fresh(); showTab('effects');
    await cmpKeep(async () => {
      for (let i = 1; i <= 8; i++) setCfg('custom', 'l' + i, ''); for (let i = 1; i <= 3; i++) setCfg('custom', 'k' + i, '');
      STATE.effect = S.effect = 'custom'; renderEffectSide(); flushSets();
      ok($$('#fx-params input[data-kn]').length === 2 && $('#fx-params button[data-kn]'), 'side panel: the reactor knobs');
      $('#cmp-open').click(); await wait(80); sent.length = 0;
      const li = () => $$('#cdlg-list li');
      ok(li().length === 3 && $('#cdlg-undo').disabled && $('#cdlg-redo').disabled && $('#cdlg-apply').disabled && $('#cdlg-revert').disabled, 'opens on the reactor, nothing to undo or apply');
      $('#cdlg-add').click(); await wait(20);
      ok(li().length === 4 && li()[3].classList.contains('on') && dl().length === 4 && dl()[3].startsWith('s:grad'), 'add: ' + dl().join(' | '));
      ok(dl()[0] === fxPreview.comp.DEFAULT[0] && dk()[2].startsWith('3 n '), 'the reactor whole with its knobs');
      ok(!cmpLines().length && !$('#cdlg-apply').disabled && $('#cdlg-st').classList.contains('draft') && $('#cdlg-st').textContent === t('cmp.st.draft'), 'a draft: the lighting untouched, Apply offered');
      li()[3].querySelector('[data-a="up"]').click(); await wait(20);
      ok(dl()[2].startsWith('s:grad') && dl()[3].startsWith('s:spark') && li()[2].classList.contains('on'), 'up: ' + dl().join(' | '));
      ok(dk()[2].startsWith('4 n '), 'a knob follows its layer when the order changes: ' + dk()[2]);
      li()[0].querySelector('[data-a="eye"]').click(); await wait(20);
      ok(/hide:1/.test(dl()[0]) && li()[0].classList.contains('off'), 'hide: ' + dl()[0]);
      // a setting dragged is one step however many inputs it sends
      li()[2].querySelector('[data-a="pick"]').click(); await wait(20);
      const r = $('#cdlg-edit input[data-p="v"]'); ok(r, 'no speed slider on the gradient');
      for (const v of [30, 45, 60]) { r.value = v; r.dispatchEvent(new Event('input', { bubbles: true })); }
      await wait(300); flushSets();
      ok(/ v:60/.test(dl()[2]), 'drag: ' + dl()[2]);
      li()[3].querySelector('[data-a="del"]').click(); await wait(20);
      ok(dl().length === 3 && !dk()[2], 'delete takes its knob too: ' + dk()[2]);
      const steps = [dl().join('|')], top = UNDO[UNDO.length - 1];
      key(document.body, 'z', true); await wait(20); steps.push(dl().join('|'));
      ok(dl().length === 4 && dk()[2].startsWith('4 n ') && / v:60/.test(dl()[2]), 'undo the delete');
      key(document.body, 'z', true); await wait(20);
      ok(!/ v:60/.test(dl()[2]), 'undo the drag in one step: ' + dl()[2]);
      key(document.body, 'y', true); key(document.body, 'y', true); await wait(20);
      ok(dl().join('|') === steps[0] && $('#cdlg-redo').disabled, 'redo back to the last');
      ok(top && UNDO.includes(top), 'Ctrl+Z in the constructor is its own: the window undo did not run');
      // the shape and the colour: own colour shows a swatch; time and sound open their parts with a visible amount
      const sel = (f, v) => { const s = $(`#cdlg-edit select[data-f="${f}"]`); s.value = v; s.dispatchEvent(new Event('change', { bubbles: true })); };
      sel('shape', 3); await wait(20); ok($('#cdlg-edit input[data-p="dur"]') && $('#cdlg-edit input[type=checkbox][data-p="fade"]'), 'ring settings');
      sel('col', -2); await wait(20); ok($('#cdlg-sw'), 'own colour swatch');
      sel('ap', fxPreview.comp.LPD.findIndex(d => d[0] === 'sz')); await wait(20); ok(/ap:sz/.test(dl()[2]) && /aa:\d/.test(dl()[2]) && $('#cdlg-edit details[data-d="anim"]').open, 'animate: ' + dl()[2]);
      sel('mp', 0); await wait(20); ok(/mp:o/.test(dl()[2]) && /ma:\d/.test(dl()[2]) && $('#cdlg-edit select[data-f="ms"]'), 'sound: ' + dl()[2]);
      ok(!cmpLines().length && !cmpSets().length, 'nothing written while editing: ' + JSON.stringify(cmpSets()));
      // Apply: one comp_apply with all 20 lines for the profile in use; then [custom] is the draft
      $('#cdlg-apply').click(); await wait(10);
      ok($('#cdlg-apply').disabled && $('#cdlg-st').textContent === t('cmp.st.sent'), 'applying: ' + $('#cdlg-st').textContent);
      await wait(120);
      const ca = sent.filter(o => o.cmd === 'comp_apply');
      ok(ca.length === 1 && ca[0].p === cv('general', 'profile', '') && ca[0].kv.split('\n').length === 20 && !sent.some(o => o.cmd === 'set' && o.s === 'custom'), 'one comp_apply: ' + JSON.stringify(cmpSets()));
      ok(cmpLines().join('|') === dl().join('|') && cv('custom', 'k3', '') === '' && $('#cdlg-st').classList.contains('ok') && $('#cdlg-apply').disabled, 'applied: ' + cmpLines().join(' | '));
      // Esc with nothing new closes at once
      key(document.body, 'Escape'); await wait(20);
      ok($('#cdlg').classList.contains('hidden'), 'Esc closes');
    });
  });

  test('constructor: closing with changes asks; Save the draft keeps it in Drafts; Undo the changes is one undo step; errors of Apply', async () => {
    await fresh(); showTab('effects');
    await cmpKeep(async () => {
      try {
        STATE.effect = S.effect = 'custom'; renderEffectSide(); $('#cmp-open').click(); await wait(60);
        const live = cmpLines().join('|'), drafts = () => Object.keys(S.cfg).filter(s => /^cdraft\.\d+$/.test(s) && S.cfg[s].at);
        const n0 = drafts().length;
        tutPick('lights'); await wait(20);
        ok(dl().length === 2 && cmpLines().join('|') === live, 'the tutorial is in the draft only');
        // Esc asks; Esc again goes back to editing; the close button asks again
        key(document.body, 'Escape'); await wait(20);
        ok(!$('#cdlg').classList.contains('hidden') && !$('#cdlg-ask').classList.contains('hidden') && $('#cdlg-row').classList.contains('hidden') && document.activeElement === $('#cdlg-ask-keep'), 'Esc asks first');
        key(document.body, 'Escape'); await wait(20);
        ok($('#cdlg-ask').classList.contains('hidden') && !$('#cdlg-row').classList.contains('hidden') && dl().length === 2, 'Esc again: back to editing');
        $('#cdlg-close').click(); await wait(20); $('#cdlg-ask-back').click(); await wait(20);
        ok(!$('#cdlg').classList.contains('hidden') && $('#cdlg-ask').classList.contains('hidden'), 'Keep editing');
        $('#cdlg-close').click(); await wait(20); $('#cdlg-ask-drop').click(); await wait(40);
        ok($('#cdlg').classList.contains('hidden') && drafts().length === n0 && cmpLines().join('|') === live, 'Don\'t save: closed, no draft, the lighting as it was');
        // Save the draft: kept with the profile it was for, offered in the menu, loads back as a step
        $('#cmp-open').click(); await wait(60); tutPick('lights'); await wait(20);
        $('#cdlg-close').click(); await wait(20); $('#cdlg-ask-keep').click(); await wait(60);
        const D = drafts();
        ok($('#cdlg').classList.contains('hidden') && D.length === n0 + 1 && cmpLines().join('|') === live, 'Save the draft: ' + JSON.stringify(D));
        const sec = D.find(s => /s:dots/.test(S.cfg[s].l2 || ''));
        ok(sec && S.cfg[sec].prof === cv('general', 'profile', '') && S.cfg[sec].name.startsWith(t('cmp.draft.name', '').trim()), 'the draft section: ' + JSON.stringify(S.cfg[sec]));
        $('#cmp-open').click(); await wait(60);
        ok($$('#cdlg-tut optgroup option').some(o => o.value === 'd' + sec.split('.')[1]), 'the draft is in the menu');
        tutPick('d' + sec.split('.')[1]); await wait(20);
        ok(dl().length === 2 && /s:dots/.test(dl()[1]) && !$('#cdlg-undo').disabled && cmpLines().join('|') === live, 'the draft loads into the editor, not the lighting');
        $('#cdlg-revert').click(); await wait(20);
        ok(JSON.stringify(dl()) === JSON.stringify(litLines()) && $('#cdlg-revert').disabled && $('#cdlg-apply').disabled, 'Undo the changes: back to the lighting');
        key(document.body, 'z', true); await wait(20);
        ok(dl().length === 2 && /s:dots/.test(dl()[1]), 'Undo the changes is itself one step');
        // Apply refused: nothing taken, the draft still to apply
        window.mockCompFail = 'bad'; $('#cdlg-apply').click(); await wait(120);
        ok($('#cdlg-st').classList.contains('bad') && $('#cdlg-st').textContent === t('cmp.st.err.bad') && !$('#cdlg-apply').disabled && cmpLines().join('|') === live, 'refused: ' + $('#cdlg-st').textContent);
        // in use but not on disk: said so, not shown as plainly applied
        window.mockCompFail = 'save'; $('#cdlg-apply').click(); await wait(120);
        ok($('#cdlg-st').textContent === t('cmp.st.err.save') && $('#cdlg-st').classList.contains('bad') && cmpLines().length === 2 && $('#cdlg-apply').disabled, 'not saved: ' + $('#cdlg-st').textContent);
        // no answer: said after a while, the draft kept
        tutPick('reactor'); await wait(20);
        window.mockCompFail = 'silent'; $('#cdlg-apply').click(); await wait(4200);
        ok($('#cdlg-st').textContent === t('cmp.st.err.noreply') && !$('#cdlg-apply').disabled && cmpLines().length === 2, 'no answer: ' + $('#cdlg-st').textContent);
        // a reply that comes after the window was closed and opened again is not taken for the new one
        const req = CMP.req || String(cmpReq); cmpClose(); $('#cmp-open').click(); await wait(60);
        emit({ type: 'comp_done', req, err: '' }); await wait(20);
        ok($('#cdlg-st').textContent === '' && $('#cdlg-apply').disabled, 'a late reply did nothing: ' + $('#cdlg-st').textContent);
      } finally { window.mockCompFail = undefined; }
    });
  });

  test('constructor: a profile switch under the editor keeps the draft in Drafts, never applies it; the slider still on its way is dropped', async () => {
    await fresh(); showTab('effects');
    const was = cv('general', 'profile', ''), other = profiles().find(p => String(p.id) !== was);
    await cmpKeep(async () => {
      try {
        STATE.effect = S.effect = 'custom'; renderEffectSide(); $('#cmp-open').click(); await wait(60);
        const live = cmpLines().join('|'), k1 = cv('custom', 'k1', '');
        tutPick('lights'); await wait(20);
        window.mockCompFail = 'silent'; $('#cdlg-apply').click(); await wait(20);
        const req = CMP.req;
        setCfgSoon('custom', 'k1', '9 x 0 1 late');   // a panel knob still waiting to go when the profile changes
        sent.length = 0; window.mockCompFail = undefined;
        bridge.postMessage(JSON.stringify({ cmd: 'profile', id: String(other.id) })); await wait(250);
        ok(cv('general', 'profile', '') === String(other.id) && CMP.prof === String(other.id), 'the editor follows the profile: ' + CMP.prof);
        ok(!$('#cdlg-moved').classList.contains('hidden') && $('#cdlg-moved-text').textContent === t('cmp.moved'), 'said: ' + $('#cdlg-moved-text').textContent);
        const sec = Object.keys(S.cfg).find(s => /^cdraft\.\d+$/.test(s) && S.cfg[s].prof === was && /s:dots/.test(S.cfg[s].l2 || ''));
        ok(sec, 'the draft kept for the old profile: ' + JSON.stringify(Object.keys(S.cfg).filter(s => s.startsWith('cdraft'))));
        ok(!sent.some(o => o.cmd === 'comp_apply' || o.cmd === 'set' && o.s === 'custom' && o.p !== was), 'nothing sent for the new profile\'s [custom]: ' + JSON.stringify(sent.filter(o => o.cmd !== 'get')));
        await wait(100); flushSets();
        ok(cv('custom', 'k1', '') === k1 && cmpLines().join('|') === live, 'the slider and the draft did not reach the new profile');
        ok($('#cdlg-undo').disabled && $('#cdlg-redo').disabled && CMP.req === '', 'no undo, no pending Apply across profiles');
        emit({ type: 'comp_done', req, err: '' }); await wait(20);
        ok(!$('#cdlg-st').classList.contains('ok'), 'the old Apply\'s answer is not taken');
        // the old profile's setting sent late is dropped by the core (ui_web.cpp other_profile) and the page catches up
        bridge.postMessage(JSON.stringify({ cmd: 'set', s: 'custom', k: 'k1', v: 'stale', p: was })); await wait(80);
        ok(cv('custom', 'k1', '') === k1, 'a set for the old profile was taken');
        // the draft stays in the editor until asked: as a preset (nothing applied), or the current profile's composition
        ok(dl().length === 2 && /s:dots/.test(dl()[1]), 'the draft still shown');
        $('#cdlg-moved-preset').click(); await wait(60);
        ok(!$('#pdlg').classList.contains('hidden') && $('#cdlg').classList.contains('hidden'), 'the preset window');
        sent.length = 0; $('#pdlg-form').requestSubmit(); await wait(120);
        const ps = sent.find(o => o.cmd === 'preset_save');
        ok(ps && ps.apply === '0' && /l2=s:dots/.test(ps.fxkv) && cmpLines().join('|') === live, 'saved as a preset, not applied: ' + JSON.stringify(ps));
        ok(!$('#cdlg').classList.contains('hidden') && $('#cdlg-st').textContent.includes(ps.name), 'back in the editor, said: ' + $('#cdlg-st').textContent);
        $('#cdlg-moved-open').click(); await wait(20);
        ok($('#cdlg-moved').classList.contains('hidden') && dl().join('|') === litLines().join('|') && $('#cdlg-apply').disabled, 'the current profile\'s composition');
      } finally { window.mockCompFail = undefined; }
    });
  });

  const draftSecs = () => Object.keys(S.cfg).filter(s => /^cdraft\.\d+$/.test(s) && S.cfg[s].at);
  const dsaves = slot => sent.filter(o => o.cmd === 'draft_save' && o.slot === slot);
  test('constructor drafts: Save the draft closes only once the core wrote it; a failed write keeps the work with Try again and Export; drafts full; no answer; a late answer', async () => {
    await fresh(); showTab('effects');
    await cmpKeep(async () => {
      try {
        STATE.effect = S.effect = 'custom'; renderEffectSide(); $('#cmp-open').click(); await wait(60);
        const live = cmpLines().join('|'), n0 = draftSecs().length;
        tutPick('lights'); await wait(20);
        // the disk refuses: the window stays with the work, the button says Try again, Export is offered
        window.mockDraftFail = 'save'; sent.length = 0;
        $('#cdlg-close').click(); await wait(20); $('#cdlg-ask-keep').click(); await wait(5);
        ok($('#cdlg-ask-keep').disabled && $('#cdlg-ask-text').textContent === t('cmp.draft.saving'), 'saving said: ' + $('#cdlg-ask-text').textContent);
        await wait(80);
        const d0 = dsaves('');
        ok(d0.length === 1 && d0[0].kv.split('\n').length === 22 && !sent.some(o => o.cmd === 'set' && /^cdraft/.test(o.s)), 'one draft_save, no loose sets: ' + JSON.stringify(sent.map(o => o.cmd)));
        ok(!$('#cdlg').classList.contains('hidden') && !$('#cdlg-ask').classList.contains('hidden') && $('#cdlg-ask-text').textContent === t('cmp.draft.fail'), 'not written, the window stays: ' + $('#cdlg-ask-text').textContent);
        ok(!$('#cdlg-ask-keep').disabled && $('#cdlg-ask-keep').textContent === t('cmp.draft.retry') && !$('#cdlg-ask-export').classList.contains('hidden'), 'Try again and Export offered');
        ok(draftSecs().length === n0 && dl().length === 2 && /s:dots/.test(dl()[1]) && cmpLines().join('|') === live, 'no draft, the work still in the editor, nothing lit');
        // Export: the share window with the work in it; back to the editor when it closes
        $('#cdlg-ask-export').click(); await wait(40);
        ok(!$('#share-dlg').classList.contains('hidden') && $('#cdlg').classList.contains('hidden'), 'the share window');
        closeShare(); await wait(40);
        ok(!$('#cdlg').classList.contains('hidden') && dl().length === 2 && $('#cdlg-ask').classList.contains('hidden'), 'back in the editor with the work');
        // Try again with the disk back: written, then closed
        window.mockDraftFail = undefined;
        $('#cdlg-close').click(); await wait(20);
        ok($('#cdlg-ask-keep').textContent === t('cmp.ask.keep') && $('#cdlg-ask-export').classList.contains('hidden'), 'the question asked afresh');
        $('#cdlg-ask-keep').click(); await wait(80);
        ok($('#cdlg').classList.contains('hidden') && draftSecs().length === n0 + 1, 'written, then closed: ' + JSON.stringify(draftSecs()));
        // it is in the settings the core keeps: a page loaded again still offers it
        const sec = draftSecs().find(s => /s:dots/.test(S.cfg[s].l2 || ''));
        bridge.postMessage(JSON.stringify({ cmd: 'hello' })); await wait(80);
        $('#cmp-open').click(); await wait(60);
        ok(sec && $$('#cdlg-tut optgroup option').some(o => o.value === 'd' + sec.split('.')[1]), 'offered after a reload: ' + sec);
        // drafts full: never one overwritten, the window stays
        for (let n = 1; n <= 16; n++) if (!(STATE.cfg['cdraft.' + n] || {}).at) STATE.cfg['cdraft.' + n] = { name: 'mine ' + n, at: String(1000 + n), prof: '' };
        const before = JSON.stringify(Object.keys(STATE.cfg).filter(s => /^cdraft/.test(s)).map(s => STATE.cfg[s]));
        bridge.postMessage(JSON.stringify({ cmd: 'get' })); await wait(80);
        tutPick('lights'); await wait(20);
        $('#cdlg-close').click(); await wait(20); $('#cdlg-ask-keep').click(); await wait(80);
        ok(!$('#cdlg').classList.contains('hidden') && $('#cdlg-ask-text').textContent === t('cmp.draft.full') && $('#cdlg-ask-export').classList.contains('hidden'), 'full: ' + $('#cdlg-ask-text').textContent);
        ok(JSON.stringify(Object.keys(STATE.cfg).filter(s => /^cdraft/.test(s)).map(s => STATE.cfg[s])) === before, 'none overwritten');
        // no answer: said after 4 s, the work kept; the answer that comes after is not taken for a new try
        $('#cdlg-ask-back').click(); await wait(20);
        for (let n = 1; n <= 16; n++) if (/^mine /.test((STATE.cfg['cdraft.' + n] || {}).name || '')) delete STATE.cfg['cdraft.' + n];
        bridge.postMessage(JSON.stringify({ cmd: 'get' })); await wait(80);
        window.mockDraftFail = 'silent'; sent.length = 0;
        $('#cdlg-close').click(); await wait(20); $('#cdlg-ask-keep').click(); await wait(4200);
        ok(!$('#cdlg').classList.contains('hidden') && $('#cdlg-ask-text').textContent === t('cmp.draft.fail') && !$('#cdlg-ask-keep').disabled, 'no answer: ' + $('#cdlg-ask-text').textContent);
        const late = dsaves('')[0].req;
        emit({ type: 'draft_done', req: late, err: '', n: 3 }); await wait(20);
        ok(!$('#cdlg').classList.contains('hidden') && $('#cdlg-ask-text').textContent === t('cmp.draft.fail'), 'the late answer changed nothing');
        // a refused document is a failure too
        $('#cdlg-ask-keep').click(); await wait(20);
        emit({ type: 'draft_done', req: dsaves('')[1].req, err: 'bad', n: 0 }); await wait(20);
        ok(!$('#cdlg').classList.contains('hidden') && $('#cdlg-ask-text').textContent === t('cmp.draft.fail'), 'refused: ' + $('#cdlg-ask-text').textContent);
      } finally { window.mockDraftFail = undefined; }
    });
  });

  test('constructor drafts: a profile switch during Save the draft keeps it once; a failed write there offers Try again', async () => {
    await fresh(); showTab('effects');
    const was = cv('general', 'profile', ''), other = profiles().find(p => String(p.id) !== was);
    await cmpKeep(async () => {
      try {
        STATE.effect = S.effect = 'custom'; renderEffectSide(); $('#cmp-open').click(); await wait(60);
        tutPick('lights'); await wait(20);
        window.mockDraftFail = 'silent'; sent.length = 0;
        $('#cdlg-close').click(); await wait(20); $('#cdlg-ask-keep').click(); await wait(20);
        bridge.postMessage(JSON.stringify({ cmd: 'profile', id: String(other.id) })); await wait(250);
        ok(dsaves('').length === 1, 'one save for both: ' + dsaves('').length);
        ok($('#cdlg-ask').classList.contains('hidden') || $('#cdlg-ask-keep').disabled, 'the question waits for the save');
        ok(!$('#cdlg-moved').classList.contains('hidden') && $('#cdlg-moved-text').textContent === t('cmp.moved.saving'), 'saving said: ' + $('#cdlg-moved-text').textContent);
        // the answer comes: kept once, both told
        const o = dsaves('')[0], L = o.kv.split('\n').map(l => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]);
        STATE.cfg['cdraft.9'] = Object.fromEntries(L); emit(STATE); emit({ type: 'draft_done', req: o.req, err: '', n: 9 }); await wait(40);
        ok($('#cdlg-moved-text').textContent === t('cmp.moved') && $('#cdlg-ask').classList.contains('hidden') && !$('#cdlg').classList.contains('hidden'), 'kept, the editor stays on the new profile: ' + $('#cdlg-moved-text').textContent);
        ok(S.cfg['cdraft.9'].prof === was && /s:dots/.test(S.cfg['cdraft.9'].l2) && !sent.some(x => x.cmd === 'comp_apply'), 'marked with the old profile, never applied');
        // back to the first profile with the work still unapplied: the disk refuses, Try again writes it
        window.mockDraftFail = 'save';
        bridge.postMessage(JSON.stringify({ cmd: 'profile', id: was })); await wait(250);
        ok($('#cdlg-moved-text').textContent === t('cmp.moved.fail') && !$('#cdlg-moved-retry').classList.contains('hidden') && /s:dots/.test(dl()[1] || ''), 'not written, said, the work kept: ' + $('#cdlg-moved-text').textContent);
        window.mockDraftFail = undefined; $('#cdlg-moved-retry').click(); await wait(80);
        ok($('#cdlg-moved-text').textContent === t('cmp.moved') && $('#cdlg-moved-retry').classList.contains('hidden'), 'Try again: kept');
      } finally { window.mockDraftFail = undefined; }
    });
  });

  test('constructor recovery: the unapplied work is copied 3 s after a change; offered after an unexpected end, restored as a step, never applied; Delete; a write error said', async () => {
    await fresh(); showTab('effects');
    await cmpKeep(async () => {
      try {
        STATE.effect = S.effect = 'custom'; renderEffectSide(); $('#cmp-open').click(); await wait(60);
        const live = cmpLines().join('|');
        ok($('#cdlg-rec').classList.contains('hidden'), 'nothing to offer');
        sent.length = 0; tutPick('lights'); await wait(1000);
        ok(!dsaves('r').length, 'not at once');
        await wait(2300);
        const r = dsaves('r');
        ok(r.length === 1 && /l2=s:dots/.test(r[0].kv) && S.cfg.crecover && /s:dots/.test(S.cfg.crecover.l2), 'the copy written: ' + JSON.stringify(r));
        ok(!sent.some(o => o.cmd === 'comp_apply' || o.cmd === 'set' && o.s === 'custom') && cmpLines().join('|') === live, 'nothing applied');
        await wait(3200); ok(dsaves('r').length === 1, 'not written again while unchanged');
        // the window goes without a close (the app ended): the next editor offers it
        CMP.tok++; clearTimeout(CMP.rt); $('#cdlg').classList.add('hidden');
        $('#cmp-open').click(); await wait(60);
        ok(!$('#cdlg-rec').classList.contains('hidden') && $('#cdlg-rec-text').textContent.length > 10 && dl().join('|') === litLines().join('|'), 'offered, not loaded by itself: ' + $('#cdlg-rec-text').textContent);
        // while it is not answered, its copy stays as it was
        sent.length = 0; tutPick('reactor'); await wait(3300);
        ok(!dsaves('r').length && /s:dots/.test(S.cfg.crecover.l2), 'the copy kept while asked');
        $('#cdlg-rec-open').click(); await wait(20);
        ok($('#cdlg-rec').classList.contains('hidden') && dl().length === 2 && /s:dots/.test(dl()[1]) && !$('#cdlg-undo').disabled, 'restored as a step: ' + dl().join(' | '));
        ok(!sent.some(o => o.cmd === 'comp_apply' || o.cmd === 'set' && o.s === 'custom') && cmpLines().join('|') === live, 'restored, not applied');
        // a close the user chose clears it
        sent.length = 0; $('#cdlg-close').click(); await wait(20); $('#cdlg-ask-drop').click(); await wait(80);
        ok(dsaves('r').some(o => o.kv === '') && !S.cfg.crecover, 'cleared on a close: ' + JSON.stringify(S.cfg.crecover));
        // Delete
        STATE.cfg.crecover = { name: 'x', at: String(Date.now()), prof: '', l1: 's:dots c:p' }; bridge.postMessage(JSON.stringify({ cmd: 'get' })); await wait(80);
        $('#cmp-open').click(); await wait(60);
        ok(!$('#cdlg-rec').classList.contains('hidden'), 'offered again');
        $('#cdlg-rec-drop').click(); await wait(80);
        ok($('#cdlg-rec').classList.contains('hidden') && !S.cfg.crecover && dl().join('|') === litLines().join('|'), 'deleted');
        // the copy cannot be written: said in the status, the work stays
        window.mockDraftFail = 'save'; tutPick('lights'); await wait(3300);
        ok($('#cdlg-st').textContent.includes(t('cmp.rec.fail')) && dl().length === 2, 'said: ' + $('#cdlg-st').textContent);
      } finally { window.mockDraftFail = undefined; }
    });
  });

  test('constructor: the tutorials are plain layers; a panel knob moves its layer\'s setting; Save as preset sends the layers', async () => {
    await fresh(); showTab('effects');
    await cmpKeep(async () => {
      STATE.effect = S.effect = 'custom'; renderEffectSide(); $('#cmp-open').click(); await wait(60);
      tutPick('lights'); await wait(20);
      ok(dl().length === 2 && dl()[0].startsWith('s:grad') && /s:dots.*b:mask/.test(dl()[1]), 'lights: ' + dl().join(' | '));
      ok(dk()[1] === '2 n 4 30 ' + t('cmp.k.lights'), 'knob: ' + dk()[1]);
      tutPick('reactor'); await wait(20);
      $('#cdlg-apply').click(); await wait(120);
      ok(JSON.stringify(litLines()) === JSON.stringify(fxPreview.comp.DEFAULT.map(s => fxPreview.comp.line(fxPreview.comp.parse(s)))), 'reactor: ' + litLines().join(' | '));
      $('#cdlg-close').click(); await wait(20);
      ok($('#cdlg').classList.contains('hidden'), 'applied: Close closes without asking');
      // Sparks 1..30: the slider at 100 is 30 sparks
      const r = $('#fx-params input[data-kn="2"]'); r.value = 100; r.dispatchEvent(new Event('input', { bubbles: true })); await wait(300); flushSets();
      ok(/ n:30/.test(cv('custom', 'l3', '')) && $('#fx-params b[data-kn="2"]').textContent === '30', 'knob: ' + cv('custom', 'l3', ''));
      sent.length = 0; $('#cmp-open').click(); await wait(40); $('#cdlg-save').click(); await wait(60);
      ok($('#cdlg').classList.contains('hidden') && !$('#pdlg').classList.contains('hidden'), 'the preset window');
      $('#pdlg-form').requestSubmit(); await wait(80);
      const ps = sent.filter(o => o.cmd === 'preset_save');
      ok(ps.length === 1 && ps[0].effect === 'custom' && ps[0].id === '0' && ps[0].fx === '' && ps[0].apply === '1' && ps[0].fxkv.split('\n').length === 19, 'save (nothing unapplied: the preset in use): ' + JSON.stringify(ps));
      const P = presets().filter(p => p.effect === 'custom').pop();
      ok(P && / n:30/.test(cv('preset.' + P.id, 'fx.l3', '')), 'the preset keeps the layers');
      ok(!$('#cdlg').classList.contains('hidden') && $('#cdlg-st').textContent.includes(P.name), 'back in the constructor: ' + $('#cdlg-st').textContent);
      // a draft saved as a preset: the preset has the draft, the lighting does not
      const live = cmpLines().join('|'); tutPick('lights'); await wait(20);
      sent.length = 0; $('#cdlg-save').click(); await wait(60); $('#pdlg-form').requestSubmit(); await wait(120);
      ok(sent.filter(o => o.cmd === 'preset_save').map(o => o.apply).join() === '0', 'a draft saved as a preset was applied');
      const Q =presets().filter(p => p.effect === 'custom').pop();
      ok(Q && Q.id !== P.id && /s:dots/.test(cv('preset.' + Q.id, 'fx.l2', '')) && !cv('preset.' + Q.id, 'fx.l3', '') && cmpLines().join('|') === live && dl().length === 2, 'the draft as a preset, the lighting kept');
      cmpClose();
      // the preset showing, saved again: the core is told to take the layers as they are now
      sent.length = 0; presetDialog(P.id, P.name); await wait(40); $('#pdlg-form').requestSubmit(); await wait(60);
      ok(sent.some(o => o.cmd === 'preset_save' && o.id === String(P.id) && o.fx === 'cur'), 'resave: ' + JSON.stringify(sent.filter(o => o.cmd === 'preset_save')));
    });
  });

  test('constructor codes: the layers travel in haku:, a bad layer refuses the code, the community is not offered', async () => {
    await fresh(); showTab('effects');
    await cmpKeep(async () => {
      for (let i = 1; i <= 8; i++) setCfg('custom', 'l' + i, ''); for (let i = 1; i <= 3; i++) setCfg('custom', 'k' + i, '');
      STATE.effect = S.effect = 'custom'; renderEffectSide(); $('#cmp-open').click(); await wait(60);
      tutPick('lights'); await wait(20);
      $('#cdlg-export').click(); await wait(60);
      const code = $('#share-code').value;
      ok(!$('#share-dlg').classList.contains('hidden') && $('#pub-row').classList.contains('hidden') && $('#share-note').textContent.includes(t('cmp.comm')), 'share window, no Publish');
      const p = presetFromCode(code);
      ok(p && p.effect === 'custom' && p.comp.l.length === 2 && /s:dots/.test(p.comp.l[1]) && p.comp.k[1].startsWith('2 n 4 30'), 'round trip: ' + JSON.stringify(p));
      const raw = o => 'haku:' + b64u(JSON.stringify(o)), base = { v: 1, n: 'x', e: 'custom', p: ['#FF0000'] };
      ok(!presetFromCode(raw({ ...base, c: { l: ['s:grad', 'x:5'], k: [] } })), 'a layer with no shape is refused');
      ok(!presetFromCode(raw({ ...base, c: { l: ['s:grad; s:fill'], k: [] } })), 'a ; in a line is refused');
      ok(!presetFromCode(raw({ ...base, c: { l: Array(9).fill('s:fill'), k: [] } })), 'nine layers are refused');
      ok(!presetFromCode(raw({ ...base, c: { l: ['s:fill'], k: ['2 o 0 100'] } })), 'a knob on a missing layer is refused');
      ok(!presetFromCode(raw(base)), 'a constructor code without layers is refused');
      // strict: what is not known or out of range refuses the whole code, a newer version is said so
      const why = o => codeRead(typeof o === 'string' ? o : raw(o)).err;
      ok(why('haku:' + 'A'.repeat(20000)) === 'bad', 'an oversized code is not decoded');
      ok(why({ ...base, v: 2, c: { l: ['s:fill'], k: [] } }) === 'new', 'a newer version is said as one');
      ok(why({ ...base, c: { l: ['s:ring x:900'], k: [] } }) === 'bad', 'a number out of range');
      ok(why({ ...base, c: { l: ['s:ring zz:1'], k: [] } }) === 'bad', 'an unknown layer word');
      ok(why({ ...base, c: { l: ['s:ring x:1e3'], k: [] } }) === 'bad' && why({ ...base, c: { l: ['s:ring x:NaN'], k: [] } }) === 'bad', 'not a plain number');
      ok(why({ ...base, c: { l: ['s:ring s:fill'], k: [] } }) === 'bad', 'two shapes in a layer');
      ok(why({ ...base, s: '5', c: { l: ['s:fill'], k: [] } }) === 'bad' && why({ ...base, s: 99, c: { l: ['s:fill'], k: [] } }) === 'bad', 'a speed as text or out of range');
      ok(why({ v: 1, n: 'x', e: 'rainbow', c: { l: ['s:fill'], k: [] } }) === 'bad', 'layers on an effect that has none');
      ok(why({ v: 1, n: 'x', e: 'rainbow', p: ['red'] }) === 'bad' && why([1, 2]) === 'bad' && why('haku:%%') === 'bad', 'a bad colour, an array, not base64');
      ok(!why({ v: 1, n: 'old', e: 'rainbow', p: ['#FF0000', '#00FF00'], s: 7 }) && !why(code), 'an old plain code and this one still read');
      closeShare(); await wait(60);
      ok(!$('#cdlg').classList.contains('hidden') && dl().length === 2, 'the constructor back with its draft');
      cmpClose();
      // importing: a new preset with the layers in it, not applied: the lit composition and the effect stay
      for (let i = 1; i <= 8; i++) setCfg('custom', 'l' + i, ''); flushSets();
      const fx0 = STATE.effect;
      sent.length = 0; shareDialog(null); $('#share-code').value = code; $('#share-form').requestSubmit(); await wait(80);
      const ps = sent.filter(o => o.cmd === 'preset_save');
      ok(ps.length === 1 && ps[0].effect === 'custom' && ps[0].apply === '0' && /l2=s:dots/.test(ps[0].fxkv) && !sent.some(o => o.cmd === 'set' && o.s === 'custom'), 'import: ' + JSON.stringify(sent));
      ok(!cmpLines().length && STATE.effect === fx0, 'the lighting untouched');
      ok($('#share-msg').textContent === t('import.done', p.name) && !$('#share-code').value, 'said: ' + $('#share-msg').textContent);
      const P = presets().filter(x => x.effect === 'custom').pop();
      ok(P && /s:dots/.test(cv('preset.' + P.id, 'fx.l2', '')), 'the imported preset has the layers');
      sent.length = 0; $('#share-code').value = raw({ ...base, v: 3, c: { l: ['s:fill'], k: [] } }); $('#share-form').requestSubmit(); await wait(40);
      ok(!sent.length && $('#share-msg').textContent === t('import.new'), 'a newer code: nothing saved, said why');
      closeShare(); await wait(40);
    });
  });

  test('constructor layers: names travel and are escaped, duplicate, solo only in the preview, dead bindings said, undo by gesture, the preview clock', async () => {
    await fresh(); showTab('effects');
    await cmpKeep(async () => {
      for (let i = 1; i <= 8; i++) setCfg('custom', 'l' + i, ''); for (let i = 1; i <= 3; i++) setCfg('custom', 'k' + i, '');
      STATE.effect = S.effect = 'custom'; renderEffectSide(); flushSets();
      $('#cmp-open').click(); await wait(80); sent.length = 0;
      const fxc = fxPreview.comp, li = () => $$('#cdlg-list li');
      const nm = $('#cdlg-edit input[data-f="name"]'); ok(nm && nm.placeholder === t('cmp.s.' + fxc.SHAPES[CMP.L[0].shape]), 'a name field, the shape as its placeholder');
      nm.value = '<b>Ring;#[x]=1</b>'; nm.dispatchEvent(new Event('change', { bubbles: true })); await wait(20);
      ok(!/[;#\[\]=]/.test(CMP.L[0].name) && / nm:\S+$/.test(dl()[0]) && !li()[0].querySelector('b'), 'cleaned and escaped: ' + dl()[0]);
      const back = fxc.parse(dl()[0]); ok(back.name === CMP.L[0].name && fxc.line(back) === dl()[0], 'the name reads back from the line');
      ok(fxc.parse('s:ring c:p1 x:20').name === '' && !/nm:/.test(fxc.line(fxc.parse('s:ring c:p1 x:20'))), 'an old line without a name stays without');
      const long = fxc.parse(fxc.line(CMP.L[0])); long.name = 'x'.repeat(40); ok(fxc.line(long).length <= 240 && fxc.parse(fxc.line(long)).name.length === 24, 'a name is cut to 24');
      // duplicate: a copy under it with the same name, one undo step
      const n0 = dl().length; li()[0].querySelector('[data-a="dup"]').click(); await wait(20);
      ok(dl().length === n0 + 1 && dl()[1] === dl()[0] && li()[1].classList.contains('on'), 'duplicate: ' + dl().slice(0, 2).join(' | '));
      key(document.body, 'z', true); await wait(20); ok(dl().length === n0, 'undo the duplicate');
      key(document.body, 'y', true); await wait(20);
      // the name in a draft and in a code
      $('#cdlg-export').click(); await wait(60); const code = $('#share-code').value; closeShare(); await wait(60);
      const pc = presetFromCode(code); ok(pc && fxc.parse(pc.comp.l[0]).name === CMP.L[0].name, 'the name in a haku: code');
      // solo: the preview only, no undo step, never sent
      const cur = CMP.cur, h = CMP.hist.length; li()[2].querySelector('[data-a="solo"]').click(); await wait(20);
      ok(CMP.solo === CMP.L[2] && li()[2].querySelector('[data-a="solo"]').getAttribute('aria-pressed') === 'true' && CMP.cur === cur && CMP.hist.length === h, 'solo is not an edit');
      ok($('#cdlg-cap').textContent.includes(t('cmp.solo.on', 3)) && $('#cdlg-cap').textContent.includes(t('cmp.view.model')), 'said: ' + $('#cdlg-cap').textContent);
      const [shown] = cmpShow(); ok(shown.length === CMP.L.length && shown.filter(L => L.p[CMP_LP.hide] < 0.5).length === 1 && shown[2].p[CMP_LP.hide] < 0.5, 'the others hidden in the preview');
      li()[2].querySelector('[data-a="solo"]').click(); await wait(20); ok(!CMP.solo, 'solo off');
      ok(!cmpSets().length, 'nothing sent by names, duplicate or solo: ' + JSON.stringify(cmpSets()));
      // a mask in black and white
      tutPick('lights'); await wait(20); li()[1].querySelector('[data-a="pick"]').click(); await wait(20);
      $('#cdlg-edit [data-a="maskview"]').click(); await wait(20);
      ok(CMP.solo === CMP.L[1] && cmpShow()[0].length === 3 && $('#cdlg-cap').textContent.includes(t('cmp.mask.bw')), 'mask view: ' + $('#cdlg-cap').textContent);
      // only the settings the shape reads; one chosen before a shape change is said to do nothing
      const sel = (f, v) => { const x = $(`#cdlg-edit select[data-f="${f}"]`); x.value = v; x.dispatchEvent(new Event('change', { bubbles: true })); };
      sel('shape', fxc.SHAPES.indexOf('ring')); await wait(20);
      const dur = fxc.LPD.findIndex(d => d[0] === 'dur'), opts = () => [...$('#cdlg-edit select[data-f="ap"]').options].map(o => +o.value);
      ok(opts().includes(dur), 'a ring offers its duration'); sel('ap', dur); await wait(20);
      sel('shape', fxc.SHAPES.indexOf('fill')); await wait(20);
      ok(opts().includes(dur) && $('#cdlg-edit .cdlg-dead') && $('#cdlg-edit .cdlg-dead').textContent.includes(t('cmp.dead.note')), 'the dead binding stays and is said');
      ok(!opts().includes(fxc.LPD.findIndex(d => d[0] === 'w')) || CMP_P.fill.includes('w'), 'a setting the fill does not read is not offered');
      // undo by gesture: a pointer drag is one step, two key presses are two, a new change clears redo
      li()[0].querySelector('[data-a="pick"]').click(); await wait(20);
      const r = $('#cdlg-edit input[data-p="o"]'), inp = v => { r.value = v; r.dispatchEvent(new Event('input', { bubbles: true })); };
      const h0 = CMP.hist.length;
      r.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); inp(20); inp(40); inp(60); r.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
      ok(CMP.hist.length === h0 + 1, 'one drag, one step: ' + (CMP.hist.length - h0));
      for (const v of [61, 62]) { r.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })); inp(v); r.dispatchEvent(new KeyboardEvent('keyup', { key: 'ArrowRight', bubbles: true })); }
      ok(CMP.hist.length === h0 + 3, 'two key presses, two steps: ' + (CMP.hist.length - h0));
      r.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); inp(70); window.dispatchEvent(new Event('blur')); inp(80);
      ok(CMP.hist.length === h0 + 5, 'leaving the window ends a gesture: ' + (CMP.hist.length - h0));
      key(document.body, 'z', true); await wait(20); ok(!$('#cdlg-redo').disabled, 'redo offered');
      const r2 = $('#cdlg-edit input[data-p="o"]');   // the undo drew the box again
      r2.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); r2.value = 10; r2.dispatchEvent(new Event('input', { bubbles: true })); ok($('#cdlg-redo').disabled && !CMP.fut.length, 'a new change clears redo');
      // the text field keeps its own undo
      const nm2 = $('#cdlg-edit input[data-f="name"]'), hh = CMP.hist.length; key(nm2, 'z', true); await wait(20); ok(CMP.hist.length === hh, 'Ctrl+Z in the name field is the field\'s');
      // the preview: paused and scrubbed, the same picture twice; the speed is not saved
      const pix = () => { cmpDraw(); return Array.from($('#cdlg-view').getContext('2d').getImageData(0, 0, $('#cdlg-view').width, $('#cdlg-view').height).data).join(); };
      if (CMP.play) $('#cdlg-pp').click(); ok(!CMP.play && $('#cdlg-pp').getAttribute('aria-pressed') === 'false' && $('#cdlg-pp').title === t('cmp.play'), 'paused');
      const tr = $('#cdlg-t'); tr.value = 5; tr.dispatchEvent(new Event('input', { bubbles: true })); await wait(80);
      const a = pix(); await wait(120); const b = pix(); ok(a === b && CMP.t === 5 && $('#cdlg-tv').textContent === '5.0', 'scrubbed to 5: the same frame');
      $('#cdlg-rs').click(); ok(CMP.t === 0 && $('#cdlg-tv').textContent === '0.0', 'from the start');
      tr.value = 5; tr.dispatchEvent(new Event('input', { bubbles: true })); ok(pix() === a, 'back at 5: the same frame again');
      // paused: no frames until what they show changes, then one. The loop is driven by hand on one clock: frames asked
      // for wait in a queue that never runs (a real frame's time could pass the hand clock and stop the preview's)
      const raf = window.requestAnimationFrame, caf = window.cancelAnimationFrame, Q = new Map(); let qid = 1e6;
      caf(CMP.raf); caf(ANIM.raf); caf(PDLG.raf); CMP.raf = ANIM.raf = PDLG.raf = 0;
      window.requestAnimationFrame = cb => (Q.set(++qid, cb), qid); window.cancelAnimationFrame = i => Q.delete(i);
      let T = Math.max(performance.now(), CMP.last || 0); const tick = () => { cancelAnimationFrame(CMP.raf); cmpPreview(T += 40); };
      try {
      tick(); let d0 = CMP.draws; tick(); tick(); tick(); ok(CMP.draws === d0, 'paused and unchanged: not drawn again: ' + (CMP.draws - d0));
      const r3 = $('#cdlg-edit input[data-p="o"]'); r3.value = 20; r3.dispatchEvent(new Event('input', { bubbles: true })); tick(); tick();
      ok(CMP.draws === d0 + 1, 'an edit on a pause: drawn once: ' + (CMP.draws - d0));
      // paused, the loop itself stops (no frame asked for) and an edit or a resize asks for exactly one
      tick(); ok(!CMP.raf, 'paused and unchanged: the loop still runs');
      r3.value = 25; r3.dispatchEvent(new Event('input', { bubbles: true })); const w1 = CMP.raf; cmpWake(); cmpWake();
      ok(w1 && CMP.raf === w1, 'an edit on a pause did not ask for one frame, or asked for several');
      cancelAnimationFrame(CMP.raf); CMP.raf = 0; dispatchEvent(new Event('resize')); ok(CMP.raf, 'a resize on a pause asks for no frame');
      tick(); ok(!CMP.raf, 'after that one frame the loop did not stop');
      $('#cdlg-big').click(); ok(CMP.raf && $('#cdlg-view').width === 96, 'the enlarged view asks for no frame'); tick(); $('#cdlg-big').click(); tick();
      $('#cdlg-ab').click(); ok(CMP.raf || !cmpDirty(), 'Before asks for no frame'); tick(); if (CMP.ab) $('#cdlg-ab').click(); tick();
      ok(!CMP.raf, 'paused: a loop left running');
      d0 = CMP.draws; $('#cdlg-pp').click(); tick(); tick(); tick(); ok(CMP.draws - d0 === 3, 'playing: drawn each frame: ' + (CMP.draws - d0)); $('#cdlg-pp').click();
      const rt = $('#cdlg-rate'); rt.value = '2'; rt.dispatchEvent(new Event('change', { bubbles: true }));
      ok(CMP.rate === 2 && !JSON.stringify(S.cfg).includes('rate') && !sent.some(o => JSON.stringify(o).includes('rate')), 'the preview speed is not saved');
      $('#cdlg-pp').click(); tick(); tick(); ok(CMP.play && CMP.t > 0, 'playing again: ' + CMP.t);
      rt.value = '1'; rt.dispatchEvent(new Event('change', { bubbles: true }));
      // the clock runs on past a minute (no jump back to 0); the slider shows the minute it is in
      if (CMP.play) $('#cdlg-pp').click();
      CMP.t = 59.95; $('#cdlg-pp').click(); for (let i = 0; i < 10; i++) tick(); $('#cdlg-pp').click();
      ok(CMP.t > 60 && CMP.t < 70 && +tr.min === 60 && +tr.max === 120 && $('#cdlg-tv').textContent === CMP.t.toFixed(1), 'past a minute, the time goes on: ' + CMP.t + ' in ' + tr.min + '..' + tr.max);
      tr.value = 70; tr.dispatchEvent(new Event('input', { bubbles: true })); ok(CMP.t === 70, 'scrubbed in the second minute: ' + CMP.t);
      $('#cdlg-rs').click(); ok(CMP.t === 0 && +tr.min === 0 && +tr.max === 60, 'from the start: the first minute again');
      } finally { window.requestAnimationFrame = raf; window.cancelAnimationFrame = caf; Q.clear(); CMP.raf = ANIM.raf = PDLG.raf = 0; previewWake(); cmpWake(); }
      // Before: the applied composition at the same moment, size and colours; nothing sent; an edit shows the draft again
      tr.value = 5; tr.dispatchEvent(new Event('input', { bubbles: true }));
      const v = $('#cdlg-view'), draftPix = pix(), s0 = sent.length;
      const want = (() => { const c = document.createElement('canvas'); c.width = v.width; c.height = v.height; const g = c.getContext('2d');
        g.putImageData(new ImageData(fxPreview.comp.frame(JSON.parse(CMP.base)[0].map(fxPreview.comp.parse), effPal('custom').map(hex2rgb), v.width, v.height, 5), v.width, v.height), 0, 0);
        return Array.from(g.getImageData(0, 0, v.width, v.height).data).join(); })();
      ok(cmpDirty() && !$('#cdlg-ab').disabled, 'a draft: Before offered');
      $('#cdlg-ab').click();
      ok(CMP.ab && $('#cdlg-ab').getAttribute('aria-pressed') === 'true' && $('#cdlg-cap').textContent.startsWith(t('cmp.ab.on')), 'Before on, and said');
      ok(pix() === want && want !== draftPix, 'Before draws the applied composition at the same moment');
      ok(sent.length === s0 && cmpDirty(), 'Before sends nothing and keeps the draft');
      const r4 = $('#cdlg-edit input[data-p="o"]'); r4.value = 30; r4.dispatchEvent(new Event('input', { bubbles: true }));
      ok(!CMP.ab && $('#cdlg-ab').getAttribute('aria-pressed') === 'false', 'an edit shows the draft again');
      // enlarged: a wider window, the picture computed at 96 x 54 at most; Esc goes back first, the editor stays
      $('#cdlg-big').click();
      ok(v.width === 96 && v.height === 54 && $('#cdlg .cdlg').classList.contains('big') && $('#cdlg-big').getAttribute('aria-pressed') === 'true', 'enlarged: ' + v.width + 'x' + v.height);
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      ok(v.width === 64 && v.height === 36 && !cmpIsBig() && !$('#cdlg').classList.contains('hidden') && $('#cdlg-ask').classList.contains('hidden'), 'Esc: back to the normal size, the editor still open');
    });
  });

  test('constructor workshop: blocks added by a click or dropped in the layers or on the stage, rows dragged, handles and the wheel on the picture, panel widths kept; nothing sent', async () => {
    await fresh(); showTab('effects');
    let keptW = null; try { keptW = localStorage.getItem('cmpW'); } catch (e) { }
    await cmpKeep(async () => {
      for (let i = 1; i <= 8; i++) setCfg('custom', 'l' + i, ''); for (let i = 1; i <= 3; i++) setCfg('custom', 'k' + i, '');
      STATE.effect = S.effect = 'custom'; renderEffectSide(); flushSets();
      $('#cmp-open').click(); await wait(80); sent.length = 0;
      const fxc = fxPreview.comp, li = () => $$('#cdlg-list li'), blk = i => $(`#cdlg-blocks button[data-shape="${i}"]`), fr = $('#cdlg-frame');
      const at = (x, y) => { const r = fr.getBoundingClientRect(); return { clientX: r.left + r.width * x / 100, clientY: r.top + r.height * y / 100 }; };
      const drag = (el, type, data, o) => { const dt = new DataTransfer(); if (data) dt.setData(data[0], data[1]);
        const e = new DragEvent(type, Object.assign({ bubbles: true, cancelable: true, dataTransfer: dt }, o)); el.dispatchEvent(e); return e; };
      const half = (el, top) => { const r = el.getBoundingClientRect(); return { clientX: r.left + 20, clientY: top ? r.top + 2 : r.bottom - 2 }; };
      ok($$('#cdlg-blocks button').length === fxc.SHAPES.length && $$('#cdlg-blocks canvas').length === fxc.SHAPES.length, 'a block per shape, each with its picture');
      ok(li().length === 3 && li().every(x => x.draggable && x.querySelector('.cdlg-grip') && x.querySelector('.cdlg-chip')), 'rows: dragged, with a grip and the colour');
      // a click adds the block over the chosen layer, chosen, one undo step
      li()[0].querySelector('[data-a="pick"]').click(); await wait(20);
      const h0 = CMP.hist.length; blk(fxc.SHAPES.indexOf('ring')).click(); await wait(20);
      ok(dl().length === 4 && dl()[1].startsWith('s:ring') && CMP.sel === 1 && li()[1].classList.contains('on') && CMP.hist.length === h0 + 1, 'a click: ' + dl().join(' | '));
      key(document.body, 'z', true); await wait(20); ok(dl().length === 3, 'undo the block');
      // dropped on the list: before or after the row under the pointer; the line says where
      const d0 = drag(li()[0], 'dragover', ['application/x-haku-block', '1'], half(li()[0], 1));
      ok(d0.defaultPrevented && li()[0].classList.contains('drop-a'), 'a block over the first row shows a line above it');
      drag(li()[0], 'drop', ['application/x-haku-block', '1'], half(li()[0], 1)); await wait(20);
      ok(dl().length === 4 && dl()[0].startsWith('s:grad') && CMP.sel === 0 && !$('#cdlg .drop-a, #cdlg .drop-b'), 'dropped above the first: ' + dl().join(' | '));
      // a row dragged: the layer moves, its knob with it; dropped where it was, nothing changes
      const x = CMP.L[3], k = CMP.K.find(K => K.L === x); ok(k && dk()[2].startsWith('4 n '), 'the reactor knob on layer 4: ' + dk()[2]);
      drag(li()[0], 'drop', ['application/x-haku-layer', '3'], half(li()[0], 1)); await wait(20);
      ok(CMP.L[0] === x && k.L === x && CMP.sel === 0 && dk()[2].startsWith('1 n '), 'moved to the top with its knob: ' + dk()[2]);
      const same = CMP.cur, hs = CMP.hist.length; drag(li()[1], 'drop', ['application/x-haku-layer', '1'], half(li()[1], 0)); await wait(20);
      ok(CMP.cur === same && CMP.hist.length === hs, 'dropped in its own place: no step');
      ok(!drag($('#cdlg-stage'), 'dragover', ['application/x-haku-layer', '1'], at(50, 50)).defaultPrevented, 'the stage takes blocks only');
      // dropped on the stage: over the chosen layer; a ring lands where it fell
      ok(drag($('#cdlg-stage'), 'dragover', ['application/x-haku-block', '3'], at(25, 75)).defaultPrevented && $('#cdlg-stage').classList.contains('drop'), 'a block over the stage');
      drag($('#cdlg-stage'), 'drop', ['application/x-haku-block', '3'], at(25, 75)); await wait(20);
      const R = () => CMP.L[CMP.sel], P = n => R().p[CMP_LP[n]];
      ok(CMP.sel === 1 && fxc.SHAPES[R().shape] === 'ring' && Math.abs(P('x') - 25) <= 1 && Math.abs(P('y') - 75) <= 1 && !$('#cdlg-stage').classList.contains('drop'), 'the ring where it fell: ' + dl()[1]);
      // the ring's handle: dragged on the picture, one undo step; the slider shows it; the wheel sizes it
      ok(fr.classList.contains('grab') && $$('#cdlg-hand ellipse').length >= 2 && $('#cdlg-stage-hint').textContent === t('cmp.ws.do.xy'), 'a ring has a handle and says so');
      const h1 = CMP.hist.length, pe = (ty, o) => fr.dispatchEvent(new PointerEvent(ty, Object.assign({ bubbles: true, cancelable: true, pointerId: 1, button: 0 }, o)));
      pe('pointerdown', at(60, 40)); pe('pointermove', at(65, 35)); pe('pointermove', at(70, 30)); pe('pointerup', at(70, 30));
      ok(Math.abs(P('x') - 70) <= 1 && Math.abs(P('y') - 30) <= 1 && CMP.hist.length === h1 + 1 && !fr.classList.contains('drag'), 'dragged to 70,30 in one step: ' + dl()[1]);
      const xr = $('#cdlg-edit input[type=range][data-p="x"]'); ok(!xr || +xr.value === P('x'), 'the x slider follows');
      key(document.body, 'z', true); await wait(20); ok(Math.abs(P('x') - 25) <= 1, 'undo the drag: ' + P('x'));
      const sz = P('sz'); fr.dispatchEvent(new WheelEvent('wheel', Object.assign({ bubbles: true, cancelable: true, deltaY: -100 }, at(50, 50))));
      ok(P('sz') === Math.min(fxc.LPD[CMP_LP.sz][3], sz + 5), 'the wheel: size ' + sz + ' -> ' + P('sz'));
      // a gradient turns towards the pointer
      li()[2].querySelector('[data-a="pick"]').click(); await wait(20);   // the undo made the layers anew: by place
      ok(dl()[2].startsWith('s:grad') && $('#cdlg-stage-hint').textContent === t('cmp.ws.do.a') && $('#cdlg-hand line'), 'a gradient: an angle handle');
      pe('pointerdown', at(60, 60)); pe('pointerup', at(60, 60)); ok(P('a') === 45, 'turned to 45: ' + P('a'));
      // a fill has nothing to drag; Before hides the handles
      const fi = CMP.L.findIndex(L => fxc.SHAPES[L.shape] === 'fill');
      if (fi >= 0) { li()[fi].querySelector('[data-a="pick"]').click(); await wait(20);
        const cur = CMP.cur; pe('pointerdown', at(30, 30)); pe('pointerup', at(30, 30));
        ok(!fr.classList.contains('grab') && CMP.cur === cur && !$('#cdlg-hand').innerHTML, 'a fill: nothing to drag'); }
      // full: the blocks are off with the add button
      let n = 0; while (CMP.L.length < fxc.MAX && n < 9) { $('#cdlg-add').click(); n++; } await wait(20);
      ok($$('#cdlg-blocks button').every(b => b.disabled), 'eight layers: the blocks are off');
      blk(0).click(); drag($('#cdlg-stage'), 'drop', ['application/x-haku-block', '0'], at(50, 50)); ok(CMP.L.length === fxc.MAX, 'nothing past eight');
      // the panels: arrows widen and keep it, a double-click puts it back; never past the room the stage needs
      const sp = $('.cdlg-split[data-side="l"]'), w0 = CMPW_NOW.l;
      sp.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
      ok(CMPW_NOW.l === w0 + 16 && JSON.parse(localStorage.getItem('cmpW')).l === w0 + 16 && $('#cdlg-ws').style.getPropertyValue('--cl') === (w0 + 16) + 'px' && +sp.getAttribute('aria-valuenow') === w0 + 16, 'wider by the arrow and kept: ' + CMPW_NOW.l);
      const sr = $('.cdlg-split[data-side="r"]'); for (let i = 0; i < 40; i++) sr.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
      ok(CMPW_NOW.r <= 520 && $('.cdlg-mid').getBoundingClientRect().width >= 290, 'the stage keeps its room: ' + CMPW_NOW.r);
      sp.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); sr.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
      ok(CMPW_NOW.l === 240 && CMPW_NOW.r === 320, 'a double-click: back to the defaults');
      const st = $('#cdlg-strip'); ok(st.width === Math.round(st.clientWidth * devicePixelRatio), 'the strip follows its width: ' + st.width + ' / ' + st.clientWidth);
      ok(!cmpSets().length && !sent.some(o => o.cmd === 'comp_apply'), 'nothing sent: ' + JSON.stringify(cmpSets()));
    });
    try { if (keptW === null) localStorage.removeItem('cmpW'); else localStorage.setItem('cmpW', keptW); } catch (e) { }
  });

  test('constructor keyframes, scenes and layer groups: made with Pro and applied with the layers; without Pro they play, open, insert and go, new ones refused here and by the core', async () => {
    await fresh(); showTab('effects');
    const pro0 = { ...STATE.pro };
    await cmpKeep(async () => { try {
      for (let i = 1; i <= 8; i++) { setCfg('custom', 'l' + i, ''); setCfg('custom', 't' + i, ''); } for (let i = 1; i <= 3; i++) setCfg('custom', 'k' + i, '');
      setCfg('custom', 'sc', ''); STATE.effect = S.effect = 'custom'; renderEffectSide(); flushSets();
      $('#cmp-open').click(); await wait(80); sent.length = 0;
      const E = s => $('#cdlg-edit ' + s), B = s => $('#cdlg-scenes ' + s), tr = () => JSON.parse(CMP.cur)[2] || [];
      const val = (x, v) => { x.value = v; x.dispatchEvent(new Event('change', { bubbles: true })); };
      const done = what => until(() => !Object.keys(SC_W).length, what);
      // a track: from the value now to the far end and back over 4 s; the focus on its setting
      E('[data-ta="tadd"]').click(); await wait(20);
      ok(CMP.T.length === 1 && E('details[data-d="keys"]').open && $$('#cdlg-edit .cdlg-key').length === 2 && document.activeElement === E('.cdlg-track [data-tk="p"]'), 'a track with two keys, the focus on its setting');
      ok(/^1 \w+ 4 bounce 0:\S+ 4:\S+$/.test(tr()[0]), 'its words: ' + tr()[0]);
      const w0 = tr()[0]; val(E('[data-tk="kv"][data-j="1"]'), ''); await wait(20); ok(tr()[0] === w0, 'not a number: as it was');
      val(E('[data-tk="dur"]'), '2'); await wait(20); ok(/^1 \w+ 2 bounce 0:\S+ 2:\S+$/.test(tr()[0]), 'shorter: the keys come in: ' + tr()[0]);
      val(E('[data-tk="ke"][data-j="0"]'), 's'); await wait(20); ok(/ 0:[^ :]+:s /.test(tr()[0]), 'smooth: ' + tr()[0]);
      E('[data-ta="kadd"]').click(); await wait(20); ok(CMP.T[0].keys.length === 3 && CMP.T[0].keys[1][0] === 1, 'a key half way: ' + tr()[0]);
      val(E('[data-tk="kt"][data-j="0"]'), '1.5'); await wait(20); ok(CMP.T[0].keys.map(k => k[0]).join() === '1,1.5,2', 'keys kept in time order: ' + tr()[0]);
      val(E('[data-tk="rep"]'), 'n'); await wait(20); val(E('[data-tk="n"]'), '3'); await wait(20); ok(/^1 \w+ 2 3 /.test(tr()[0]), 'three times: ' + tr()[0]);
      key(document.body, 'z', true); await wait(20); ok(!/^1 \w+ 2 3 /.test(tr()[0]), 'undo: ' + tr()[0]);
      key(document.body, 'y', true); await wait(20); ok(/^1 \w+ 2 3 /.test(tr()[0]), 'redo: ' + tr()[0]);
      ok(!sent.some(o => o.cmd === 'set' && o.s === 'custom' || o.cmd === 'comp_apply'), 'nothing written while editing');
      $('#cdlg-apply').click(); await wait(150);
      ok(cv('custom', 't1', '') === tr()[0] && sent.filter(o => o.cmd === 'comp_apply').length === 1 && $('#cdlg-st').classList.contains('ok'), 'applied with Pro: ' + cv('custom', 't1', ''));
      // scenes and groups, saved at once and whole; the focus comes back to the row
      $('#cdlg-scenes-box').open = true;   // opens in .2 s: a button is pressed once shown, as by a person (else its focus does nothing)
      await until(() => $('#cdlg-scenes').checkVisibility(), 'the scenes shown');
      const press = s => { const b = B(s); b.focus(); b.click(); };   // a real click focuses the button first
      $('#cdlg-sc-name').value = 'Calm'; press('[data-sa="sadd"]'); ok(B('[data-sa="sadd"]').disabled, 'busy while the core writes'); await done('scene saved');
      const sv = sent.filter(o => o.cmd === 'scene_save');
      ok(sv.length === 1 && sv[0].n === 0 && sv[0].kv.split('\n').length === 19 && cv('cscene.1', 'nm', '') === 'Calm' && cv('cscene.1', 't1', '') === tr()[0] && cv('cscene.1', 'dur', '') === '10', 'a scene: ' + JSON.stringify(sv));
      ok($$('#cdlg-scenes ol.cdlg-store')[0].children.length === 1 && document.activeElement === B('[data-sa="sload"][data-n="1"]'), 'listed, the focus on it: ' + document.activeElement.outerHTML.slice(0, 80));
      cmpScenes(); ok(document.activeElement === B('[data-sa="sload"][data-n="1"]'), 'a rebuild keeps the focus: ' + document.activeElement.outerHTML.slice(0, 80));
      E('[data-ta="tdel"]').click(); await wait(20); ok(!CMP.T.length && !E('.cdlg-track'), 'track removed');
      $('#cdlg-sc-name').value = 'Bare'; B('[data-sa="sadd"]').click(); await done('second scene');
      ok(cv('cscene.2', 'nm', '') === 'Bare' && !cv('cscene.2', 't1', ''), 'a second scene without tracks');
      val(B('[data-sf="dur"][data-n="2"]'), '3'); await done('length'); val(B('[data-sf="fade"][data-n="2"]'), '9'); await done('crossfade');
      ok(cv('cscene.2', 'dur', '') === '3' && cv('cscene.2', 'fade', '') === '3' && cv('cscene.2', 'nm', '') === 'Bare', 'the crossfade never longer than the scene: ' + cv('cscene.2', 'fade', ''));
      press('[data-sa="sup"][data-n="2"]'); await done('moved');
      ok(cv('cscene.1', 'nm', '') === 'Bare' && cv('cscene.2', 'nm', '') === 'Calm' && document.activeElement === B('[data-sa="sload"][data-n="1"]'), 'moved up, the focus follows');
      $('#cdlg-sc-name').value = 'Ring'; press('[data-sa="gadd"]'); await done('group');
      ok(cv('cgroup.1', 'nm', '') === 'Ring' && !cv('cgroup.1', 'dur', '') && document.activeElement === B('[data-sa="gdel"][data-n="1"]'), 'a group, no timing');
      B('[data-sa="on"]').click(); await wait(80); flushSets(); await wait(80);
      ok(cv('custom', 'sc', '') === '1' && $$('.note').some(p => p.textContent === t('cmp.sc.side')), 'scenes play, the side panel says so');
      // Pro gone while the editor is open: locked at once, what is stored still opens, inserts, plays and goes
      Object.assign(STATE.pro, { on: 0, state: 'off' }); emit(STATE); await wait(80);
      ok(B('.rules-lock') && B('[data-sa="sadd"]').disabled && B('[data-sa="gadd"]').disabled && B('[data-sa="sput"][data-n="1"]').disabled && B('[data-sf="dur"][data-n="1"]').disabled && B('[data-sa="sdown"][data-n="1"]').disabled, 'saving locked without Pro');
      ok(E('.rules-lock') && E('[data-ta="tadd"]').disabled, 'keyframes locked without Pro');
      ok(!B('[data-sa="sload"][data-n="2"]').disabled && !B('[data-sa="gins"][data-n="1"]').disabled && !B('[data-sa="sdel"][data-n="1"]').disabled && !B('[data-sa="on"]').disabled, 'open, insert, delete and play stay free');
      $('#cdlg-apply').click(); await wait(150);
      ok($('#cdlg-st').classList.contains('ok') && !cv('custom', 't1', ''), 'removing a track applies without Pro: ' + $('#cdlg-st').textContent);
      B('[data-sa="sload"][data-n="2"]').click(); await wait(20);
      ok(CMP.T.length === 1 && tr()[0] === cv('cscene.2', 't1', ''), 'scene opened: ' + tr()[0]);
      ok(E('[data-tk="kv"][data-j="0"]').disabled && !E('[data-ta="tdel"]').disabled, 'its keys read-only, the track removable');
      $('#cdlg-apply').click(); await wait(150);
      ok($('#cdlg-st').classList.contains('ok') && cv('custom', 't1', '') === cv('cscene.2', 't1', ''), 'a stored track applies without Pro: ' + $('#cdlg-st').textContent);
      const nL = CMP.L.length, gL = cmpStore('cgroup.')[0].L.length; B('[data-sa="gins"][data-n="1"]').click(); await wait(20);
      ok(CMP.L.length === nL + gL && CMP.sel === nL, 'group inserted at the end, its first layer chosen');
      setCfg('custom', 't2', '1 o 3 loop 0:10 3:90'); flushSets(); await wait(100);
      ok(!cv('custom', 't2', ''), 'a new track refused by the core without Pro');
      scSend('scene_save', { n: 0, kv: cmpScKv({ nm: 'x', dur: 10, fade: 1 }) }); await done('refused');
      ok(B('.cdlg-st').textContent === t('cmp.sc.err.pro') && !cv('cscene.3', 'nm', ''), 'a scene refused by the core without Pro, said');
      B('[data-sa="gdel"][data-n="1"]').click(); await done('group deleted'); ok(!cv('cgroup.1', 'nm', ''), 'group deleted without Pro');
      B('[data-sa="sdel"][data-n="1"]').click(); await done('scene deleted');
      ok(cv('cscene.1', 'nm', '') === 'Calm' && !cv('cscene.2', 'nm', ''), 'deleted without Pro, the next moved up');
      Object.assign(STATE.pro, pro0); emit(STATE); await wait(80);
      ok(!B('.rules-lock') && !E('.rules-lock') && !E('[data-ta="tadd"]').disabled && !B('[data-sa="sadd"]').disabled, 'unlocked with Pro back');
    } finally { Object.assign(STATE.pro, pro0); } });
  });

  test('library: Built-in, My effects, Drafts; a draft opens without lighting, is renamed, kept as a preset, shared and deleted; a preset copy', async () => {
    await fresh(); showTab('effects');
    await cmpKeep(async () => {
      const fxc = fxPreview.comp, L = ['s:dots c:p1 nm:Base', 's:ring c:p2'].map(x => fxc.line(fxc.parse(x)));
      for (let n = 1; n <= 16; n++) delete STATE.cfg['cdraft.' + n];
      STATE.cfg['cdraft.3'] = { name: 'Old one', at: String(Date.now() - 1000), prof: '', l1: L[0], l2: L[1], k1: '' };
      bridge.postMessage(JSON.stringify({ cmd: 'get' })); await wait(150);
      fxTab('presets'); await wait(30);
      const heads = $$('#fx-grid .fx-head').map(h => h.firstChild.textContent);
      ok([t('bp.head'), t('bp.own'), t('bp.drafts')].every(x => heads.includes(x)), 'the three groups: ' + heads.join(' | '));
      const tile = () => $('#fx-grid [data-draft="3"]');
      ok(tile() && tile().querySelector('small').textContent.includes(t('draft.layers', 2)), 'the draft tile says its layers');
      // a click opens it in the constructor; nothing is lit or written
      const fx0 = STATE.effect, lit0 = cmpLines().join('|'); sent.length = 0;
      tile().click(); await wait(80);
      ok(!$('#cdlg').classList.contains('hidden') && dl().join('|') === L.join('|'), 'opened in the constructor: ' + dl().join(' | '));
      ok(!sent.some(o => o.cmd === 'comp_apply' || o.cmd === 'set' || /^preset_/.test(o.cmd)) && STATE.effect === fx0 && cmpLines().join('|') === lit0, 'nothing lit: ' + JSON.stringify(sent));
      cmpClose(); await wait(40); fxTab('presets'); await wait(30);
      // rename: [cdraft.3] name, cleaned, no profile
      tile().querySelector('.pmenu').click(); await wait(40);
      ok(!$('#ddlg').classList.contains('hidden') && $('#ddlg-name').value === 'Old one' && $('#ddlg-note').textContent.includes(t('draft.note')), 'the draft window');
      sent.length = 0; $('#ddlg-name').value = 'New;[x]'; $('#ddlg-save').click(); await wait(60);
      const rn = sets('cdraft.3', 'name');
      ok(rn.length === 1 && !rn[0].p && !/[;\[\]]/.test(rn[0].v) && rn[0].v.startsWith('New') && $('#ddlg').classList.contains('hidden'), 'renamed: ' + JSON.stringify(rn));
      ok(tile() && tile().querySelector('b').textContent === rn[0].v, 'the tile has the new name');
      // kept as a preset: its own layers, not applied; the draft stays
      tile().querySelector('.pmenu').click(); await wait(40); sent.length = 0;
      $('#ddlg-preset').click(); await wait(40);
      ok(!$('#pdlg').classList.contains('hidden') && $('#pdlg-name').value === rn[0].v, 'the preset window, with the draft name');
      $('#pdlg-save').click(); await wait(80);
      const ps = sent.find(o => o.cmd === 'preset_save');
      ok(ps && ps.effect === 'custom' && ps.apply === '0' && ps.fxkv.includes('l1=' + L[0]) && ps.fxkv.includes('l2=' + L[1]), 'saved, not applied: ' + JSON.stringify(ps));
      ok(!sent.some(o => o.cmd === 'comp_apply' || o.cmd === 'set' && o.s === 'custom') && cv('cdraft.3', 'at', ''), 'nothing lit, the draft stays');
      // shared: a code with the draft's layers
      fxTab('presets'); await wait(30); tile().querySelector('.pmenu').click(); await wait(40);
      $('#ddlg-share').click(); await wait(80);
      const pc = presetFromCode($('#share-code').value);
      ok(!$('#share-dlg').classList.contains('hidden') && pc && pc.effect === 'custom' && pc.comp.l.join('|') === L.join('|'), 'the code: ' + JSON.stringify(pc && pc.comp));
      closeShare(); await wait(40);
      // delete: asked twice, every key emptied, no profile, the tile gone
      fxTab('presets'); await wait(30); tile().querySelector('.pmenu').click(); await wait(40); sent.length = 0;
      $('#ddlg-del').click(); await wait(20);
      ok(!sent.length && $('#ddlg-del').textContent === t('preset.delete.sure') && !$('#ddlg').classList.contains('hidden'), 'asks first');
      $('#ddlg-del').click(); await wait(60);
      const dd = sent.filter(o => o.cmd === 'set' && o.s === 'cdraft.3');
      ok(dd.length === 22 && dd.every(o => o.v === '' && !o.p) && !tile() && $('#ddlg').classList.contains('hidden'), 'deleted: ' + dd.length);
      ok(!$$('#fx-grid [data-draft]').length && $('#fx-grid .comm-note') && $('#fx-grid').textContent.includes(t('draft.none')), 'no drafts said');
      // copy of a preset of one's own: preset_copy, every key kept under the new name, nothing applied
      const P = presets()[0], src = Object.assign({}, STATE.cfg['preset.' + P.id], { 'fx.x': '1', 'z.1': '#123456' });
      STATE.cfg['preset.' + P.id] = src; bridge.postMessage(JSON.stringify({ cmd: 'get' })); await wait(150);
      const g0 = cv('general', 'preset', ''), n0 = presets().length;
      presetDialog(P.id); await wait(40);
      ok(!$('#pdlg-copy').classList.contains('hidden'), 'Copy offered for a preset of one\'s own');
      sent.length = 0; $('#pdlg-copy').click(); await wait(150);
      const cp = sent.find(o => o.cmd === 'preset_copy'), Q = presets().find(q => q.name === t('preset.copy.name', P.name));
      ok(cp && cp.id === String(P.id) && $('#pdlg').classList.contains('hidden'), 'sent: ' + JSON.stringify(cp));
      ok(Q && presets().length === n0 + 1 && cv('preset.' + Q.id, 'fx.x', '') === '1' && cv('preset.' + Q.id, 'z.1', '') === '#123456', 'the copy keeps its keys');
      ok(cv('general', 'preset', '') === g0 && !sent.some(o => o.cmd === 'preset' || o.cmd === 'effect'), 'nothing applied');
      presetDialog(0); ok($('#pdlg-copy').classList.contains('hidden'), 'no Copy for a new preset'); closePresetDialog();
    });
  });

  test('device card: What controls its lighting, folded, from real data; sent is never called confirmed', async () => {
    await fresh(); showTab('devices'); await wait(30);
    const d = S.ext.devs.find(x => x.id === 1), det = id => $('#dev-st-' + id).closest('.card').querySelector('.dev-why');
    const body = id => $('#dev-why-' + id).textContent, open = async id => { det(id).open = true; await wait(40); };
    ok(det(1) && !det(1).open && !$('#dev-why-1').textContent, 'folded and empty until asked');
    ok(!$$('.why-list').some(x => !x.closest('#dev-grid')), 'shown on the device cards only');
    await open(1);
    ok(body(1).includes(t('why.prof')) && body(1).includes(fxName(S.effect)) && body(1).includes(t('why.own.none')) && body(1).includes(t('why.simple.none')), 'the rows: ' + body(1));
    ok(d.sent >= 0 && body(1).includes(t('why.st.sent', '<1')) && body(1).includes(t('why.noack')), 'sent, and said not to be a confirmation');
    ok(!/confirmed|подтвержден|confirmé/i.test(body(1).replace(t('why.noack'), '')), 'nothing called confirmed');
    // its own brightness: the share of the overall one
    setCfgLocal('zone.dev1', 'brightness', '50'); updateDevices();
    ok(body(1).includes(t('why.bri.of', Math.round(S.brightness / 2), S.brightness, 50)), 'own brightness: ' + body(1));
    setCfgLocal('zone.dev1', 'effect', 'rainbow'); updateDevices();
    ok(body(1).includes(fxName('rainbow')), 'own effect shown');
    setCfgLocal('zone.dev1', 'brightness', '100'); setCfgLocal('zone.dev1', 'effect', '');
    // unreachable, nothing sent yet, given back to its own lighting
    d.online = 0; d.fails = 2; updateDevices();
    ok(body(1).includes(t('why.st.off')) && body(1).includes(t('dev.offline')), 'unreachable: ' + body(1));
    Object.assign(d, { online: 1, fails: 0, sent: -1 }); updateDevices();
    ok(body(1).includes(t('why.st.wait')), 'no frame yet: ' + body(1));
    d.own = 1; updateDevices();
    ok(body(1).includes(t('why.st.not')) && body(1).includes(t('own.status')), 'its own lighting: ' + body(1));
    d.own = 0; d.sent = 120;
    // a profile being switched to: chosen, not yet on
    const P0 = profiles()[0];
    if (P0) { PROF.go = P0.id; updateDevices(); ok(body(1).includes(t('why.st.asked', P0.name)), 'switching said: ' + body(1)); PROF.go = 0; }
    // simplified: a bulb takes one colour per light, an OpenRGB controller with no Direct one steady colour
    await open(4);
    ok(body(4).includes(t('why.bulb')) && body(4).includes(t('why.st.simple')), 'a bulb: ' + body(4));
    const o = S.ext.devs.find(x => x.id === 2); o.cap = 3; await open(2); updateDevices();
    ok(body(2).includes(t('why.steady')) && body(2).includes(t('why.st.simple')), 'steady colour only: ' + body(2));
    o.cap = 1; updateDevices();
    ok(!body(2).includes(t('why.st.simple')), 'Direct: not simplified');
    // kept open when the cards are built again, closed again on request
    buildDevices(); updateDevices();
    ok(det(1).open && body(1).includes(t('why.prof')), 'stays open across a rebuild');
    det(1).open = false; await wait(40); buildDevices();
    ok(!det(1).open, 'closed stays closed');
  });

  test('home summary: the effect, how many devices haku lights of those on; its buttons go where they say; hidden with nothing found', async () => {
    await fresh(); showTab('home'); await wait(30);
    const st = () => $('#home-sum-st').textContent;
    ok(!$('#home-sum').classList.contains('hidden') && $('#home-sum-fx').textContent.startsWith(fxName(S.effect)), 'the effect: ' + $('#home-sum-fx').textContent);
    ok(!$('#home-sum').textContent.includes(t('prof.none')) && !$('#home-sum').querySelector('[id*=prof]'), 'the profile not repeated: it is the picker above');
    // count it here the same way: on and not given away, lit when haku drives it and it answers
    const ext = S.ext.devs.filter(d => d.enabled && !d.held), n = st().match(/\d+/g).map(Number);
    const total = ext.length + S.bulbs.length + nanoCtls().length + (S.sticks ? 1 : 0) + (S.msi ? 1 : 0);
    ok(n.includes(total), 'of all on: ' + st() + ' / ' + total);
    const before = ext.filter(d => !d.own && (d.online || d.covered)).length, d = ext.find(x => !x.own && x.online);
    const lit0 = +st().match(/(\d+)/g).slice(-2)[0];
    d.own = 1; updateHome();
    ok(st() !== '' && !st().includes(t('home.sum.lit', lit0, total)) && st().includes(t('home.sum.lit', lit0 - 1, total)), 'its own lighting is not haku\'s: ' + st());
    d.own = 0; updateHome(); ok(before >= 1, 'a lit device in the mock');
    $('#home-go-fx').click(); ok($('#tab-effects').classList.contains('active'), 'Lighting opens Lighting');
    showTab('home'); $('#home-go-dev').click(); ok($('#tab-devices').classList.contains('active'), 'Devices opens Devices');
    showTab('home');
    ok(['en', 'ru', 'fr'].every(l => STR[l]['home.sum.lit']), 'a language misses the summary');
    const none = JSON.parse(JSON.stringify(STATE));
    Object.assign(none, { bulbs: [], nano: { ctls: [] }, sticks: 0, msi: null, fans: { on: 0 }, ll: null }); none.ext.devs = [];
    emit(none); await wait(80);
    ok($('#home-sum').classList.contains('hidden'), 'hidden with nothing found');
    emit(STATE); await wait(80);
  });

  test('a modal window: focus goes in on open, Tab stays inside both ways, Escape or Cancel gives it back to the opener', async () => {
    await fresh(); showTab('help'); await wait(30);
    const op = $('#report-open'), w = $('#report-dlg'), tab = shift => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: shift, bubbles: true, cancelable: true }));
    op.focus(); op.click(); await wait(80);
    ok(w.contains(document.activeElement), 'focus inside on open: ' + document.activeElement.id);
    const f = [...w.querySelectorAll('button, input, textarea')].filter(e => !e.disabled && e.getClientRects().length);
    f[f.length - 1].focus(); tab(false);
    ok(document.activeElement === f[0], 'Tab from the last goes to the first: ' + document.activeElement.id);
    tab(true); ok(document.activeElement === f[f.length - 1], 'Shift+Tab from the first goes to the last: ' + document.activeElement.id);
    op.blur(); document.body.focus(); tab(false); ok(w.contains(document.activeElement), 'focus outside is pulled back in');
    $('#report-close').click(); await wait(30);
    ok(document.activeElement === op, 'Cancel gives focus back to the opener: ' + (document.activeElement.id || document.activeElement.tagName));
    // Escape on another one, opened from the keyboard: the preset dialog
    showTab('effects'); fxTab('presets'); await wait(30);
    const save = $('#fx-grid .fx.add') || $('.fx.add'); ok(save, 'the new preset tile'); save.focus(); save.click(); await wait(80);
    ok(!$('#pdlg').classList.contains('hidden') && $('#pdlg').contains(document.activeElement), 'the preset dialog takes focus');
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); await wait(30);
    ok($('#pdlg').classList.contains('hidden') && document.activeElement === save, 'Escape gives it back: ' + (document.activeElement.id || document.activeElement.tagName));
    tab(false); ok(true, 'no modal: Tab left alone');
  });

  test('voice control: hidden without it, set up with progress, the last command shown as text, wake and language saved, locked without Pro', async () => {
    await fresh();
    const was = S.voice, wasPro = S.pro, st = () => $('#voice-status');
    const hid = id => $(id).classList.contains('hidden');
    try {
      S.voice = null; updateVoice();
      const rows = () => $$('[data-hk^="voice"]').map(b => b.parentElement.classList.contains('hidden'));
      ok(hid('#voice-card') && rows().length === 2 && rows().every(h => h), 'the open build shows voice control');
      ok(!$('#brand').classList.contains('talk') && !$('#logo').hasAttribute('role'), 'the open build: the logo is a button');
      S.voice = { pro: 1, ready: 0, wake: 0, lang: '', setup: 0, pct: 0, serr: '', mic: 0, state: 0, err: '', heard: '', did: '', arg: '', seq: 0 };
      updateVoice();
      ok(!hid('#voice-card') && rows().every(h => !h), 'not shown with it');
      ok(!hid('#voice-setup') && hid('#voice-listen') && $('#voice-wake').disabled && st().textContent === t('voice.none'), 'before the setup: ' + st().textContent);
      $('#voice-setup').click();
      ok(sent.some(o => o.cmd === 'voice_setup') && $('#voice-setup').disabled && !hid('#voice-bar'), 'the setup did not start');
      S.voice = { ...S.voice, setup: 4, pct: 37 }; updateVoice();
      ok(st().textContent === t('voice.st.4', 37) && $('#voice-bar i').style.width === '37%', 'the model download: ' + st().textContent);
      S.voice = { ...S.voice, setup: 6, serr: 'verify' }; updateVoice();
      ok(st().textContent === t('voice.serr.verify') && st().classList.contains('bad') && $('#voice-setup span').textContent === t('ai.retry') && !$('#voice-setup').disabled, 'a failed setup: ' + st().textContent);
      S.voice = { ...S.voice, ready: 1, setup: 5, serr: '', heard: 'Haku, <b>gaming</b>', did: 'profile', arg: 'Gaming' }; updateVoice();
      ok(hid('#voice-setup') && !hid('#voice-listen') && hid('#voice-bar') && !$('#voice-wake').disabled, 'set up: the buttons are wrong');
      ok($('#voice-said').textContent === t('voice.heard', 'Haku, <b>gaming</b>') + ' → ' + t('voice.did.profile', 'Gaming') && !$('#voice-said b'), 'what was heard: ' + $('#voice-said').innerHTML);
      $('#voice-listen').click(); ok(sent.some(o => o.cmd === 'voice_listen'), 'Listen sent nothing');
      // the logo held down: push to talk, with the waves while it listens; Space or Enter from the keyboard
      const lg = $('#logo'), br = $('#brand'), pe = n => lg.dispatchEvent(new PointerEvent(n, { bubbles: true, button: 0, pointerId: 1 }));
      ok(br.classList.contains('talk') && lg.getAttribute('role') === 'button' && lg.tabIndex === 0 && lg.getAttribute('aria-label') === t('voice.hold') && !lg.hasAttribute('aria-hidden'), 'the logo is not a button');
      sent.length = 0; pe('pointerdown');
      ok(sent.some(o => o.cmd === 'voice_hold' && o.on === 1) && br.classList.contains('listen'), 'holding the logo does not listen');
      wavesLevel(80); ok(WV.lvl === .8 && WV.on, 'the level is not kept for the waves');
      pe('pointerup');
      ok(sent.some(o => o.cmd === 'voice_hold' && o.on === 0) && !br.classList.contains('listen'), 'letting go: ' + JSON.stringify(sent));
      S.voice = { ...S.voice, state: 1 }; updateVoice(); ok(br.classList.contains('listen'), 'the hotkey listening shows no waves');
      S.voice = { ...S.voice, state: 2 }; updateVoice();
      sent.length = 0; pe('pointerdown'); ok(!sent.length && br.classList.contains('think'), 'held while it thinks: ' + JSON.stringify(sent));
      S.voice = { ...S.voice, state: 0 }; updateVoice();
      sent.length = 0; lg.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true })); lg.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, repeat: true }));
      lg.dispatchEvent(new KeyboardEvent('keyup', { key: ' ', bubbles: true }));
      ok(sent.filter(o => o.cmd === 'voice_hold').map(o => o.on).join() === '1,0', 'Space on the logo: ' + JSON.stringify(sent));
      sent.length = 0; pe('pointerdown'); S.voice = { ...S.voice, setup: 4 }; updateVoice();
      ok(sent.filter(o => o.cmd === 'voice_hold').map(o => o.on).join() === '1,0' && !WV.held && !br.classList.contains('listen'), 'held when voice went: ' + JSON.stringify(sent));
      pe('pointerup'); S.voice = { ...S.voice, setup: 5 }; updateVoice();
      ok(sent.filter(o => o.cmd === 'voice_hold').length === 2, 'let go after: ' + JSON.stringify(sent));
      S.voice = { ...S.voice, state: 2 }; updateVoice();
      ok($('#voice-listen').disabled && st().textContent === t('voice.thinking'), 'while it thinks: ' + st().textContent);
      S.voice = { ...S.voice, state: 0, err: 'nomic' }; updateVoice();
      ok(st().textContent === t('voice.err.nomic') && st().classList.contains('bad') && !$('#voice-listen').disabled, 'no microphone: ' + st().textContent);
      S.voice = { ...S.voice, err: 'unknown', did: 'unknown', arg: '' }; updateVoice();
      ok(!st().classList.contains('bad') && $('#voice-said').textContent.endsWith(' → ' + t('voice.did.unknown')), 'not understood: ' + $('#voice-said').textContent);
      const w = $('#voice-wake'); w.checked = true; w.dispatchEvent(new Event('change'));
      ok(sets('voice', 'wake').some(o => o.v === '1') && w.checked, 'answering to Haku is not saved');
      const l = $('#voice-lang');
      ok(l.options.length === 4 && l.options[0].text === t('voice.lang.auto') && l.value === '', 'the languages: ' + [...l.options].map(o => o.value));
      l.value = 'ru'; l.dispatchEvent(new Event('change'));
      ok(sets('voice', 'lang').some(o => o.v === 'ru'), 'the language is not saved');
      S.pro = { ...(S.pro || {}), on: 0 }; updateVoice();
      ok(st().textContent === t('ha.pro') && hid('#voice-listen') && hid('#voice-setup') && w.disabled && l.disabled && !$('#voice-badge').classList.contains('on') && !$('#voice-said').textContent,
        'without Pro: ' + st().textContent);
      sent.length = 0; pe('pointerdown');
      ok(!br.classList.contains('talk') && !lg.hasAttribute('role') && lg.getAttribute('aria-hidden') === 'true' && !sent.length, 'without Pro the logo listens');
    } finally { S.voice = was; S.pro = wasPro; setCfg('voice', 'wake', '0'); setCfg('voice', 'lang', ''); updateVoice(); }
  });

  test('wallpapers: hidden in the open build, found pictures as buttons, one set, the old one put back, locked without Pro', async () => {
    await fresh();
    const was = S.walls, st = () => $('#walls-status'), hid = id => $(id).classList.contains('hidden'), tiles = () => $$('#walls-grid .wall');
    try {
      S.walls = null; updateWalls();
      ok(hid('#walls-card') && hid('#walls-nav'), 'the open build shows the wallpapers');
      const it = k => ({ src: k ? 'wh' : 'pc', name: k ? 'wallhaven-x' : '<b>me</b>.jpg', w: 2560, h: 1440, thumb: 'data:image/gif;base64,R0lGODlhAQABAAAAACw=' });
      S.walls = { pro: 1, busy: 0, seq: 0, err: '', cur: -1, setting: -1, saved: 0, web: 1, dir: '', items: [] }; updateWalls();
      ok(!hid('#walls-card') && !hid('#walls-nav') && !hid('#walls-find') && hid('#walls-more') && hid('#walls-restore') && !tiles().length && st().textContent === t('walls.idle'), 'before a search: ' + st().textContent);
      ok($('#walls-web').checked && $('#walls-dir').textContent === t('walls.dir.none') && hid('#walls-dir-clear'), 'the switch or the folder');
      $('#walls-find').click();
      ok(sent.some(o => o.cmd === 'wall_find') && $('#walls-find').disabled && !hid('#walls-bar') && st().textContent === t('walls.looking'), 'Find: ' + st().textContent);
      S.walls = { ...S.walls, busy: 0, seq: 1, items: [0, 1, 2, 3, 4, 5].map(it) }; updateWalls();
      ok(tiles().length === 6 && !hid('#walls-more') && !$('#walls-find').disabled && hid('#walls-bar') && st().textContent === t('walls.pick'), 'found: ' + tiles().length);
      ok(tiles()[0].title === '<b>me</b>.jpg' && !$('#walls-grid b') && tiles()[1].textContent.startsWith('wallhaven') && tiles()[0].textContent.startsWith(t('walls.pc')), 'a tile: ' + tiles()[0].outerHTML);
      const first = tiles()[2]; updateWalls();
      ok(tiles()[2] === first, 'a refresh with the same set rebuilt the tiles');
      first.click();
      ok(sent.some(o => o.cmd === 'wall_set' && o.k === 2) && tiles().every(b => b.disabled) && first.classList.contains('busy') && st().textContent === t('walls.setting'), 'a click: ' + st().textContent);
      S.walls = { ...S.walls, busy: 0, cur: 2, setting: -1, saved: 1 }; updateWalls();
      ok(first.classList.contains('on') && first.getAttribute('aria-pressed') === 'true' && !hid('#walls-restore'), 'the one set is not marked, or no way back');
      $('#walls-more').click(); ok(sent.some(o => o.cmd === 'wall_more'), 'More sent nothing');
      S.walls = { ...S.walls, busy: 0, err: 'offline' }; updateWalls();
      ok(st().textContent === t('walls.err.offline') && st().classList.contains('bad'), 'offline: ' + st().textContent);
      S.walls = { ...S.walls, items: [] }; updateWalls();
      ok(st().textContent === t('walls.err.offline.0') && st().classList.contains('bad'), 'offline, nothing shown: ' + st().textContent);
      S.walls = { ...S.walls, err: 'none', items: [] }; updateWalls();
      ok(st().textContent === t('walls.err.none') && !st().classList.contains('bad') && !tiles().length, 'none found: ' + st().textContent);
      const w = $('#walls-web'); w.checked = false; w.dispatchEvent(new Event('change'));
      ok(sets('wall', 'web').some(o => o.v === '0') && !w.checked, 'wallhaven is not turned off');
      $('#walls-dir-pick').click(); ok(sent.some(o => o.cmd === 'wall_dir'), 'Choose sent nothing');
      S.walls = { ...S.walls, dir: 'D:\\Pics' }; updateWalls();
      ok($('#walls-dir').textContent === 'D:\\Pics' && !hid('#walls-dir-clear'), 'the folder: ' + $('#walls-dir').textContent);
      $('#walls-dir-clear').click(); ok(sent.some(o => o.cmd === 'wall_dir_clear'), 'Clear sent nothing');
      S.walls = { ...S.walls, pro: 0, err: '', items: [0, 1].map(it), seq: 2 }; updateWalls();
      ok(st().textContent === t('ha.pro') && hid('#walls-find') && hid('#walls-more') && !tiles().length && w.disabled && $('#walls-dir-pick').disabled && !$('#walls-badge').classList.contains('on'), 'without Pro: ' + st().textContent);
      ok(!hid('#walls-restore') && !$('#walls-restore').disabled, 'putting the old one back needs Pro');
      $('#walls-restore').click(); ok(sent.some(o => o.cmd === 'wall_restore'), 'Put back sent nothing');
    } finally { S.walls = was; setCfg('wall', 'web', '1'); updateWalls(); }
  });

  test('Discord status: off until switched on, and it says what Discord shows', () => {
    const was = S.discord, st = () => $('#dc-state').textContent;
    try {
      updateDiscord(); ok(!$('#dc-on').checked && !st(), 'on by itself: ' + st());
      const c = $('#dc-on'); c.checked = true; c.dispatchEvent(new Event('change'));
      ok(sent.some(o => o.cmd === 'set' && o.s === 'discord' && o.k === 'on' && o.v === '1'), 'the switch sent nothing');
      for (const [v, k] of [[0, 'dc.wait'], [1, 'dc.wait'], [2, 'dc.shown'], [3, 'dc.full']]) { S.discord = v; updateDiscord(); ok(st() === t(k) && st() !== k, 'state ' + v + ': ' + st()); }
      c.checked = false; c.dispatchEvent(new Event('change')); ok(!st(), 'still says it is shown: ' + st());
    } finally { S.discord = was; setCfg('discord', 'on', '0'); updateDiscord(); }
  });

  const only =decodeURIComponent(location.hash.slice(1));   // ?mock&test#TRYX: only the tests whose name has it
  setCfg('general', 'ui_motion', '1'); applyMotion();   // the tests move whatever this Windows says about motion
  for (const [name, fn] of tests) {
    if (only && !name.includes(only)) continue;
    document.title = 'running: ' + name;   // what a run that never ends was on (tools/sim/ui-tests.ps1 prints it)
    try { await fn(); log.push('ok   ' + name); }
    catch (e) { R.failed++; log.push('FAIL ' + name + ': ' + e.message); if (e.broken) { log.push('FAIL the run stopped: the page is left broken'); break; } }
  }
  R.done = true;
  const box = document.createElement('pre');
  box.style.cssText = 'position:fixed;z-index:99999;top:0;left:0;right:0;margin:0;padding:8px;font:12px monospace;background:' + (R.failed ? '#400' : '#032') + ';color:#fff;white-space:pre-wrap';
  box.textContent = log.join('\n'); document.body.appendChild(box);
  console.log('TEST:\n' + log.join('\n'));
})();

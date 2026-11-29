// Dev only: drive the running settings window over the WebView2 DevTools port, so a check can be run without a person at the PC.
// The port is off unless turned on by hand, for haku-control.exe only, in an admin PowerShell, then restart haku:
//   reg add HKCU\Software\Policies\Microsoft\Edge\WebView2\AdditionalBrowserArguments /v haku-control.exe /d --remote-debugging-port=9229 /f
// Off: reg delete HKCU\Software\Policies\Microsoft\Edge\WebView2\AdditionalBrowserArguments /v haku-control.exe /f
// While on, any local program can drive the window (and so the app's settings), so turn it off after the checks.
//   node tools/cdp.mjs list
//   node tools/cdp.mjs eval "document.title"          (the value comes back as JSON; promises are awaited)
//   node tools/cdp.mjs shot out.png
// Options: --port N (default 9229), --page <part of the URL> (default the settings window, index.html)
import { writeFileSync } from 'node:fs';

const args = process.argv.slice(2);
const opt = (name, def) => { const i = args.indexOf(name); return i < 0 ? def : args.splice(i, 2)[1]; };
const port = opt('--port', '9229'), want = opt('--page', 'index.html');
const [cmd, arg] = args;

const die = (m) => { console.error('cdp: ' + m); process.exit(1); };
let targets;
try { targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json(); }
catch { die(`nothing on 127.0.0.1:${port}: is haku running with the DevTools port on?`); }
const pages = targets.filter((t) => t.type === 'page');

if (cmd === 'list') { for (const t of pages) console.log(t.url); process.exit(0); }
if (cmd !== 'eval' && cmd !== 'shot' || !arg) die('usage: list | eval "<js>" | shot <file.png>');

const page = pages.find((t) => t.url.includes(want)) || die(`no page with "${want}" in its URL (try list)`);
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((ok, bad) => { ws.onopen = ok; ws.onerror = () => bad(die('could not connect to the page')); });
let id = 0;
const call = (method, params = {}) => new Promise((ok) => {
    const n = ++id;
    ws.addEventListener('message', function on(e) {
        const m = JSON.parse(e.data);
        if (m.id !== n) return;
        ws.removeEventListener('message', on);
        if (m.error) die(`${method}: ${m.error.message}`);
        ok(m.result);
    });
    ws.send(JSON.stringify({ id: n, method, params }));
});

if (cmd === 'eval') {
    const r = await call('Runtime.evaluate', { expression: arg, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) die(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    console.log(JSON.stringify(r.result.value, null, 1) ?? String(r.result.description ?? r.result.type));
} else {
    const r = await call('Page.captureScreenshot', { format: 'png' });
    writeFileSync(arg, Buffer.from(r.data, 'base64'));
    console.log(arg);
}
ws.close();

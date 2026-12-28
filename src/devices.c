// SPDX-License-Identifier: GPL-3.0-only
// LAN / bridge light devices ("ext devices"), see devices.h.
// Threads: the render thread hands frames over with ext_submit(); one worker thread owns the devices
// (connects with backoff, sends at most drv->rate frames/s, skips unchanged frames apart from a 1 s keep-alive,
// and lets go of them on exit / sleep / disable); discovery runs in short-lived threads per driver.
#include "devices.h"
#include <process.h>
#include <stdlib.h>

static const ext_driver *drivers[] = {
#ifdef HAKU_PRO   // the lights on the network (pro\)
    &drv_wled, &drv_govee, &drv_lifx, &drv_yeelight, &drv_hue, &drv_wiz, &drv_tuya, &drv_goveecloud, &drv_elgato, &drv_divoom, &drv_magichome, &drv_shelly, &drv_kasa,
#endif
    &drv_openrgb, &drv_nlusb, &drv_wooting, &drv_razer, &drv_steelseries, &drv_logitech, &drv_tryx, &drv_aura, &drv_lianli, &drv_corsairlcd, &drv_icuelink, &drv_hyperx };
#define NDRV (int)(sizeof(drivers) / sizeof(drivers[0]))

const ext_driver *ext_driver_by_kind(const char *kind) {
    for (int i = 0; i < NDRV; i++) if (!_stricmp(drivers[i]->kind, kind)) return drivers[i];
    return NULL;
}

// ---- worker-owned
static ext_dev devs[EXT_MAX];
static int     ndevs;

// ---- shared (lock)
static SRWLOCK lk = SRWLOCK_INIT;
typedef struct { int id, nleds, per_led, online, fails, enabled, own, same, held, covered, cap; volatile LONG sent; char name[64], host[64], info[96], kind[16], type[12]; int sub, nev; LONG up; ext_ev ev[EXT_EV]; volatile LONG nsent; LONG nfail; } slot_t;
static slot_t  slots[EXT_MAX];
static int     nslots;
static rgbf    frame[EXT_MAX][EXT_MAX_LEDS];
static int     frame_n[EXT_MAX];
static LONG    frame_seq[EXT_MAX];
static struct { int id, set, n, nf; float secs; rgbf *c; } loops[EXT_MAX];   // a loop on its way to its device (set)
static volatile LONG layout_new, reload_req, retry_req, run, suspend_req;
static HANDLE  th, wake, suspend_done;

// discovery
static disc_t  found[DISC_MAX];
static int     nfound;
static volatile LONG scanning;

// The kinds that run without Pro: the PC's own hardware, USB devices and the makers' apps on this PC
int pro_kind(const char *kind) {
    static const char *const FREE[] = { "openrgb", "wooting", "nlusb", "razer", "steelseries", "logitech", "tryx", "aura", "lianli", "corsairlcd", "icuelink", "hyperx" };
    for (int i = 0; i < (int)(sizeof(FREE) / sizeof(FREE[0])); i++) if (!_stricmp(kind, FREE[i])) return 0;
    return 1;
}

static int leave_mode(void) {
    const char *m = cfg_get("general", "on_exit", "off");
    return !_stricmp(m, "keep") ? LEAVE_KEEP : !_stricmp(m, "restore") ? LEAVE_RESTORE : LEAVE_OFF;
}

// What the device is, for the preview icon and how effects lay out on it: [dev.N] type, or a guess from the name /
// model ("Govee H6076" is a floor lamp). strip, tv (screen backlight), bars (light bars), floor (floor lamp),
// lamp (table lamp), panels (hexagons...), bulb, screen (a display, the TRYX cooler).
static const char *const TYPES[] = { "strip", "tv", "bars", "floor", "lamp", "panels", "bulb", "gpu", "ram", "board", "fan", "keyboard", "mouse", "keylight", "gate", "frame", "screen" };
static void device_type(const ext_dev *d, char *out, int cap) {
    char sec[24]; snprintf(sec, sizeof(sec), "dev.%d", d->id);
    const char *t = cfg_get(sec, "type", "auto");
    for (int i = 0; i < (int)(sizeof(TYPES) / sizeof(TYPES[0])); i++) if (!_stricmp(t, TYPES[i])) { snprintf(out, cap, "%s", TYPES[i]); return; }
    static const char *const GUESS[][2] = {
        { "floor", "floor" }, { "h6072", "floor" }, { "h6076", "floor" }, { "h607c", "floor" }, { "h6078", "floor" },
        { "light bar", "bars" }, { "lightbar", "bars" }, { "h6046", "bars" }, { "h6047", "bars" }, { "h6056", "bars" }, { "h6057", "bars" },
        { "sync box", "tv" }, { "backlight", "tv" }, { "dreamview", "tv" }, { "screen mirror", "tv" }, { "h6199", "tv" }, { "h6198", "tv" },
        { "h605b", "tv" }, { "h605c", "tv" }, { "h6603", "tv" }, { "h6604", "tv" }, { "h6168", "tv" },
        { "hexa", "panels" }, { "glide", "panels" }, { "h6061", "panels" }, { "h6065", "panels" }, { "h6066", "panels" }, { "h6067", "panels" }, { "h6069", "panels" },
        { "table lamp", "lamp" }, { "h6022", "lamp" }, { "h6020", "lamp" },
        { "tryx", "screen" }, { "link lcd", "screen" }, { "elite lcd", "screen" }, { "times gate", "gate" }, { "times frame", "frame" }, { "timesframe", "frame" }, { "divoom", "gate" }, { "light strip", "strip" }, { "key light", "keylight" }, { "ring light", "keylight" }, { "elgato", "keylight" },
        // PC hardware through OpenRGB ("OpenRGB · <name> · <type>")
        { "· graphics card", "gpu" }, { "· memory", "ram" }, { "· motherboard", "board" }, { "· cooler", "fan" },
        { "· keyboard", "keyboard" }, { "· keypad", "keyboard" }, { "· mouse", "mouse" },
    };
    char s[256]; snprintf(s, sizeof(s), "%s %s", d->name, d->info);
    _strlwr_s(s, sizeof(s));
    for (int i = 0; i < (int)(sizeof(GUESS) / sizeof(GUESS[0])); i++) if (strstr(s, GUESS[i][0])) { snprintf(out, cap, "%s", GUESS[i][1]); return; }
    snprintf(out, cap, "%s", d->drv->per_led ? "strip" : "bulb");
}

static void publish_slots(void) {
    AcquireSRWLockExclusive(&lk);
    nslots = ndevs;
    for (int k = 0; k < ndevs; k++) {
        ext_dev *d = &devs[k]; slot_t *s = &slots[k];
        int n = d->nleds > 0 ? d->nleds : d->cfg_leds;
        if (n > EXT_MAX_LEDS) n = EXT_MAX_LEDS;
        if (!d->drv->per_led && n < 1) n = 1;
        char ty[12]; device_type(d, ty, sizeof(ty));
        if (s->id != d->id || s->nleds != n || strcmp(s->type, ty)) InterlockedExchange(&layout_new, 1);
        strcpy_s(s->type, sizeof(s->type), ty);
        s->id = d->id; s->nleds = n; s->per_led = d->drv->per_led; s->online = d->online; s->fails = d->fails; s->enabled = d->enabled; s->own = d->own; s->same = d->same; s->held = d->held;
        s->covered = d->covered; s->cap = d->cap; InterlockedExchange(&s->sent, (LONG)d->sent_at); InterlockedExchange(&s->nsent, (LONG)d->nsent); s->nfail = (LONG)d->nfail;
        s->up = d->drv->loop && d->online && d->enabled && !d->own && !d->held && !d->covered ? (LONG)(d->up_at ^ (DWORD)d->id << 24) | 1 : 0;
        s->sub = d->sub; s->nev = d->nev; memcpy(s->ev, d->ev, sizeof(s->ev));
        strcpy_s(s->name, sizeof(s->name), d->name); strcpy_s(s->host, sizeof(s->host), d->host);
        strcpy_s(s->info, sizeof(s->info), d->info); strcpy_s(s->kind, sizeof(s->kind), d->drv->kind);
    }
    ReleaseSRWLockExclusive(&lk);
}

// ---- connecting happens on short-lived threads, on a copy of the device, so one light that is off or unplugged
// (connect timeouts of a second or more) never holds up the frames of the others. The worker takes the result
// over on its next round, if the device is still there and unchanged; otherwise the connection is closed.
typedef struct { ext_dev d; int ok; volatile LONG done; } opener_t;
static opener_t *openers[EXT_MAX];
static volatile LONG openers_running;

static unsigned __stdcall opener_fn(void *p) {
    opener_t *o = p;
    net_init();
    o->ok = o->d.drv->open(&o->d);
    InterlockedExchange(&o->done, 1);
    InterlockedDecrement(&openers_running);
    return 0;
}

static int opening(int id) {
    for (int i = 0; i < EXT_MAX; i++) if (openers[i] && openers[i]->d.id == id) return 1;
    return 0;
}

static void start_open(ext_dev *d) {
    for (int i = 0; i < EXT_MAX; i++) {
        if (openers[i]) continue;
        opener_t *o = calloc(1, sizeof(opener_t));
        if (!o) return;
        o->d = *d;
        o->d.sock = INVALID_SOCKET; o->d.priv = NULL;
        InterlockedIncrement(&openers_running);
        HANDLE t = (HANDLE)_beginthreadex(NULL, 0, opener_fn, o, 0, NULL);
        if (!t) { InterlockedDecrement(&openers_running); free(o); return; }
        CloseHandle(t);
        openers[i] = o;
        return;
    }
}

static void let_go(ext_dev *d, int how) {
    if (!d->online) return;
    if (d->drv->leave) d->drv->leave(d, how);
    d->drv->close(d);
    d->online = 0;
    ext_event(d, EV_LET, how);
    logf_("dev.%d (%s %s): released", d->id, d->drv->kind, d->host);
}

// Re-reads [dev.N] sections: unchanged devices stay connected, others are (re)created.
static unsigned gens;
static void load_config(void) {
    ext_dev nd[EXT_MAX]; int nn = 0;
    for (int id = 1; id <= 64 && nn < EXT_MAX; id++) {
        char sec[16]; snprintf(sec, sizeof(sec), "dev.%d", id);
        const char *kind = cfg_get(sec, "kind", NULL);
        const ext_driver *drv = kind ? ext_driver_by_kind(kind) : NULL;
        if (!drv) continue;
        ext_dev *d = &nd[nn++]; memset(d, 0, sizeof(*d));
        d->id = id; d->drv = drv; d->sock = INVALID_SOCKET; d->gen = ++gens;
        strcpy_s(d->host, sizeof(d->host), cfg_get(sec, "host", ""));
        strcpy_s(d->name, sizeof(d->name), cfg_get(sec, "name", drv->title));
        d->sub = cfg_geti(sec, "sub", -1);
        d->cfg_leds = cfg_geti(sec, "leds", 0);
        d->reverse = cfg_geti(sec, "reverse", 0);
        warmth_gain(cfg_getf(sec, "warmth", 0), d->gain);
        d->enabled = cfg_geti(sec, "enabled", 1);
        d->own = cfg_geti(sec, "own", 0);
        d->cfg_rate = (float)cfg_geti(sec, "rate", 0);
        d->cfg_static = cfg_geti(sec, "static", 0);
        strcpy_s(d->zones, sizeof(d->zones), cfg_get(sec, "zones", ""));
        strcpy_s(d->key, sizeof(d->key), cfg_get(sec, "key", ""));
    }
    // One write path per device: an OpenRGB device marked in the window as the same hardware as one haku drives
    // directly ([dev.M] same=N) and that one take turns, [dev.M] path saying which (direct unless it says openrgb)
    for (int i = 0; i < nn; i++) {
        if (strcmp(nd[i].drv->kind, "openrgb")) continue;
        char sec[16]; snprintf(sec, sizeof(sec), "dev.%d", nd[i].id);
        int n = cfg_geti(sec, "same", 0), orgb = !_stricmp(cfg_get(sec, "path", ""), "openrgb");
        for (int j = 0; j < nn && n; j++)
            if (nd[j].id == n && strcmp(nd[j].drv->kind, "openrgb") && !nd[j].same) {
                nd[i].same = n; nd[j].same = nd[i].id;
                if (nd[orgb ? i : j].enabled) nd[orgb ? j : i].held = 1;   // the chosen one switched off: the other may light it
            }
    }
    // A board added whole and one of its connectors too: two streams to one controller flash it. The whole one lights
    // it while it is on; the connector is not opened (covered: by which)
    for (int i = 0; i < nn; i++) {
        if (strcmp(nd[i].drv->kind, "openrgb") || nd[i].sub < ORGB_PART_STEP) continue;
        for (int j = 0; j < nn; j++)
            if (j != i && !strcmp(nd[j].drv->kind, "openrgb") && nd[j].enabled && !nd[j].own && nd[j].sub >= 0 && nd[j].sub < ORGB_PART_STEP &&
                nd[j].sub == nd[i].sub % ORGB_PART_STEP && !strcmp(nd[j].host, nd[i].host)) { nd[i].covered = nd[j].id; break; }
    }
    // keep connections of devices whose address (and key) did not change
    for (int i = 0; i < nn; i++) {
        for (int k = 0; k < ndevs; k++) {
            ext_dev *o = &devs[k];
            if (o->id != nd[i].id) continue;
            memcpy(nd[i].ev, o->ev, sizeof(o->ev)); nd[i].nev = o->nev;   // its history goes on under new settings
            if (o->drv == nd[i].drv && !strcmp(o->host, nd[i].host) && o->sub == nd[i].sub && o->cfg_leds == nd[i].cfg_leds &&
                !strcmp(o->key, nd[i].key) && !strcmp(o->zones, nd[i].zones) && o->cfg_static == nd[i].cfg_static) {
                ext_dev keep = *o;
                keep.reverse = nd[i].reverse; keep.enabled = nd[i].enabled; keep.own = nd[i].own; keep.cfg_rate = nd[i].cfg_rate;
                keep.same = nd[i].same; keep.held = nd[i].held; keep.covered = nd[i].covered;
                memcpy(keep.gain, nd[i].gain, sizeof(keep.gain));
                strcpy_s(keep.name, sizeof(keep.name), nd[i].name);
                nd[i] = keep;
                o->id = -1;   // taken over
                break;
            }
        }
    }
    for (int k = 0; k < ndevs; k++) if (devs[k].id >= 0) let_go(&devs[k], LEAVE_RESTORE);   // removed / changed
    memcpy(devs, nd, sizeof(ext_dev) * nn);
    ndevs = nn;
    AcquireSRWLockExclusive(&lk);
    memset(frame_n, 0, sizeof(frame_n));
    ReleaseSRWLockExclusive(&lk);
    publish_slots();
    InterlockedExchange(&layout_new, 1);
}

// the same hardware on the other path still connected or connecting
static int other_path_busy(const ext_dev *d) {
    for (int k = 0; k < ndevs && d->same; k++) if (devs[k].id == d->same) return devs[k].online || opening(devs[k].id);
    return 0;
}

// Wait before the next attempt after `fails` failed ones: 3 s, then 10 s, 30 s, at most a minute (a light switched
// on at the wall still comes back within it). Retry now (ext_retry) starts over.
static DWORD retry_wait(int fails) { return fails < 1 ? 0 : fails < 3 ? 3000 : fails < 6 ? 10000 : fails < 12 ? 30000 : 60000; }

static unsigned __stdcall worker(void *p) {
    (void)p;
    net_init();
    static rgbf  cur[EXT_MAX_LEDS];
    static BYTE  last8[EXT_MAX][EXT_MAX_LEDS * 3];
    DWORD last_send[EXT_MAX] = { 0 }, due[EXT_MAX] = { 0 };
    LONG  seen[EXT_MAX] = { 0 };
    int   orgb_look = 1;
    load_config();
    while (run) {
        WaitForSingleObject(wake, 20);
        if (!run) break;
        if (InterlockedExchange(&retry_req, 0)) for (int k = 0; k < ndevs; k++) { devs[k].next_try = GetTickCount(); devs[k].fails = 0; }
        if (InterlockedExchange(&reload_req, 0)) { load_config(); memset(seen, 0, sizeof(seen)); memset(last8, 0, sizeof(last8)); orgb_look = 1; }
        if (suspend_req) {
            int how = leave_mode();
            for (int k = 0; k < ndevs; k++) let_go(&devs[k], how);
            publish_slots();
            SetEvent(suspend_done);
            while (run && suspend_req) Sleep(100);
            for (int k = 0; k < ndevs; k++) devs[k].next_try = 0;
            continue;
        }
        DWORD now = GetTickCount();
        int changed_state = 0;
        // finished connection attempts
        for (int i = 0; i < EXT_MAX; i++) {
            opener_t *o = openers[i];
            if (!o || !o->done) continue;
            openers[i] = NULL;
            int how, k = ext_open_fate(devs, ndevs, &o->d, &how);
            ext_dev *d = k >= 0 ? &devs[k] : NULL;
            if (d && d->cap != o->d.cap && o->d.cap) ext_event(d, EV_CAP, o->d.cap);   // the mode it takes, when it changes
            if (d) d->cap = o->d.cap;
            if (o->ok && d && how < 0) {
                d->sock = o->d.sock; d->priv = o->d.priv; d->nleds = o->d.nleds; d->rate = o->d.rate;
                strcpy_s(d->info, sizeof(d->info), o->d.info); strcpy_s(d->key, sizeof(d->key), o->d.key);
                d->online = 1; d->up_at = now; seen[k] = 0;   // fails stays until it has held a while (connection lost, below)
                due[k] = now; last_send[k] = now - 1000;
                memset(last8[k], 0, sizeof(last8[k]));
                if (d->cfg_leds > 0 && d->drv->per_led) d->nleds = min(d->cfg_leds, d->nleds > 0 ? d->nleds : d->cfg_leds);
                if (d->nleds > EXT_MAX_LEDS) d->nleds = EXT_MAX_LEDS;
                int lc = d->nev ? d->ev[d->nev - 1].code : 0, back = lc == EV_LOST || lc == EV_FAIL || lc == EV_BUSY;
                ext_event(d, back ? EV_BACK : EV_ONLINE, 0);
                logf_("dev.%d (%s %s): online, %d LEDs %s%s", d->id, d->drv->kind, d->host, d->nleds, d->info, d->fails ? " (after failed attempts)" : "");
            } else if (o->ok) {   // removed, changed or switched off meanwhile: let go as it would have been, had it been taken
                if (how != LEAVE_KEEP && o->d.drv->leave) o->d.drv->leave(&o->d, how);
                o->d.drv->close(&o->d);
                logf_("dev.%d (%s %s): connected under settings no longer current, let go", o->d.id, o->d.drv->kind, o->d.host);
            } else if (d) {
                if (o->d.info[0]) strcpy_s(d->info, sizeof(d->info), o->d.info);   // why, if the driver says (e.g. a missing key)
                d->fails++;
                DWORD wait = retry_wait(d->fails);
                d->next_try = now + wait;
                ext_event(d, ext_fail_ev(o->d.info), 0);   // this attempt's reason, not one left from before
                if (wait != retry_wait(d->fails - 1))   // the first failure and each longer wait, not every attempt
                    logf_("dev.%d (%s %s): not reachable (%d attempts, %s): next try in %lu s", d->id, d->drv->kind, d->host,
                          d->fails, d->info[0] ? d->info : "no answer", wait / 1000);
            }
            free(o);
            changed_state = 1;   // online state / info text for the UI
        }
        int pro = pro_active();
        for (int k = 0; k < ndevs; k++) {
            ext_dev *d = &devs[k];
            if (!d->enabled) {
                if (d->online) { let_go(d, LEAVE_OFF); changed_state = 1; }
                continue;
            }
            if (d->own) {   // given back to its own lighting: the mode / effect it had, its maker's app can change it
                if (d->online) { let_go(d, LEAVE_RESTORE); changed_state = 1; }
                continue;
            }
            if (!pro && pro_kind(d->drv->kind)) {   // without Pro: let go of it as on quit
                if (d->online) { let_go(d, leave_mode()); changed_state = 1; }
                continue;
            }
            if (d->held || d->covered) {   // the same hardware on the other path, or its whole board, drives it: stop here, as it was
                if (d->online) { let_go(d, LEAVE_KEEP); changed_state = 1; }
                continue;
            }
            if (!d->online) {
                // the other path is let go first (above, this pass or the next) and only then is this one opened
                if ((int)(now - d->next_try) >= 0 && !opening(d->id) && !other_path_busy(d)) start_open(d);
                continue;
            }
            if (d->drv->loop) {
                AcquireSRWLockExclusive(&lk);
                int set = loops[k].set && loops[k].id == d->id, ln = loops[k].n, nf = loops[k].nf; float secs = loops[k].secs; rgbf *lc = loops[k].c;
                if (set) { loops[k].set = 0; loops[k].c = NULL; }
                ReleaseSRWLockExclusive(&lk);
                if (set) {
                    BYTE *b = lc ? malloc((size_t)nf * ln * 3) : NULL;
                    for (int i = 0; b && i < nf * ln; i++) {   // warmth and direction, as on the frames below
                        rgbf c = lc[d->reverse ? i / ln * ln + ln - 1 - i % ln : i];
                        b[i * 3] = to8(c.r * d->gain[0]); b[i * 3 + 1] = to8(c.g * d->gain[1]); b[i * 3 + 2] = to8(c.b * d->gain[2]);
                    }
                    free(lc);
                    d->drv->loop(d, b, ln, nf, secs);
                }
            }
            // frame from the render thread
            int n = 0; LONG seq;
            AcquireSRWLockShared(&lk);
            seq = frame_seq[k]; n = frame_n[k];
            if (n > d->nleds) n = d->nleds;
            if (n) memcpy(cur, frame[k], n * sizeof(rgbf));
            ReleaseSRWLockShared(&lk);
            if (!n) continue;
            // frames/s: chosen in the window, else the driver's; never past what the device takes (set by the driver on open)
            float fps = d->cfg_rate > 0 ? d->cfg_rate : d->drv->rate > 0 ? d->drv->rate : 10;
            if (d->rate > 0 && fps > d->rate) fps = d->rate;
            int interval = (int)(1000 / fps + .999f), hard = d->rate > 0 ? (int)(1000 / d->rate + .999f) : 0;
            if (!ext_pace_due(now, due[k], last_send[k], hard)) continue;
            BYTE q[EXT_MAX_LEDS * 3];
            for (int i = 0; i < n; i++) { cur[i].r *= d->gain[0]; cur[i].g *= d->gain[1]; cur[i].b *= d->gain[2]; }   // [dev.N] warmth
            for (int i = 0; i < n; i++) { q[i * 3] = to8(cur[i].r); q[i * 3 + 1] = to8(cur[i].g); q[i * 3 + 2] = to8(cur[i].b); }
            int same = seq == seen[k] || !memcmp(q, last8[k], n * 3);
            if (same && now - last_send[k] < 1000) continue;   // unchanged: keep-alive only
            if (d->reverse) for (int i = 0; i < n / 2; i++) { rgbf t = cur[i]; cur[i] = cur[n - 1 - i]; cur[n - 1 - i] = t; }
            char was[sizeof(d->info)]; strcpy_s(was, sizeof(was), d->info);
            int sent = d->drv->send(d, cur, n);
            if (sent == SEND_BUSY) continue;
            seen[k] = seq;
            if (sent) {
                memcpy(last8[k], q, n * 3);
                due[k] = ext_pace_next(now, due[k], interval);
                last_send[k] = now;
                d->sent_at = now ? now : 1; InterlockedExchange(&slots[k].sent, (LONG)d->sent_at);   // slots[k] is devs[k] since the last publish
                d->nsent++; InterlockedExchange(&slots[k].nsent, (LONG)d->nsent);
                if (strcmp(was, d->info)) changed_state = 1;   // the driver's own news (TRYX: the upload's %)
            } else {
                // lost soon after connecting (another program takes it back, a device that drops each frame):
                // a failed attempt, so the waits grow instead of a reconnect every 2 s fighting over it
                if (now - d->up_at >= 60000) d->fails = 0;
                d->fails++; d->nfail++;
                DWORD wait = d->fails == 1 ? 2000 : retry_wait(d->fails);
                ext_event(d, EV_LOST, 0);
                logf_("dev.%d (%s %s): connection lost after %lu s: next try in %lu s", d->id, d->drv->kind, d->host, (now - d->up_at) / 1000, wait / 1000);
                d->drv->close(d);
                d->online = 0; d->next_try = now + wait;
                changed_state = 1;
            }
        }
        if (changed_state) publish_slots();
        // all of OpenRGB's devices given back (after their modes went back, above): the OpenRGB started here is
        // closed, so it holds nothing their makers' apps want
        if (orgb_look) { orgb_look = 0; if (ext_orgb_given_back()) { Sleep(300); orgbapp_stop(); } }
    }
    int how = leave_mode();
    for (int k = 0; k < ndevs; k++) let_go(&devs[k], how);
    // connection attempts still running: wait a little, close what connected, leave the rest to the process exit
    for (int w = 0; w < 30 && openers_running > 0; w++) Sleep(100);
    for (int i = 0; i < EXT_MAX; i++) if (openers[i] && openers[i]->done) {
        if (openers[i]->ok) openers[i]->d.drv->close(&openers[i]->d);
        free(openers[i]); openers[i] = NULL;
    }
    return 0;
}

// ---------------------------------------------------------------- API (render / UI threads)
void ext_start(void) {
    if (th) return;
    wake = CreateEventW(NULL, FALSE, FALSE, NULL);
    suspend_done = CreateEventW(NULL, FALSE, FALSE, NULL);
    run = 1;
    th = (HANDLE)_beginthreadex(NULL, 0, worker, NULL, 0, NULL);
}

void ext_stop(void) {
    if (!th) return;
    run = 0; SetEvent(wake);
    WaitForSingleObject(th, 4000);
    CloseHandle(th); th = NULL;
}

void ext_reload(void) { InterlockedExchange(&reload_req, 1); if (wake) SetEvent(wake); }
void ext_retry(void) { InterlockedExchange(&retry_req, 1); if (wake) SetEvent(wake); }

void ext_suspend(int sleeping) {
    if (!th) return;
    if (sleeping) {
        ResetEvent(suspend_done);
        InterlockedExchange(&suspend_req, 1); SetEvent(wake);
        WaitForSingleObject(suspend_done, 2500);
    } else InterlockedExchange(&suspend_req, 0);
}

// 1: there are OpenRGB devices and every one that is on is given back to its own lighting ([dev.N] own)
int ext_orgb_given_back(void) {
    int own = 0, ours = 0;
    for (int id = 1; id <= 64; id++) {
        char sec[16]; snprintf(sec, sizeof(sec), "dev.%d", id);
        const char *kind = cfg_get(sec, "kind", NULL);
        if (!kind || _stricmp(kind, "openrgb") || !cfg_geti(sec, "enabled", 1)) continue;
        if (cfg_geti(sec, "own", 0)) own++; else ours++;
    }
    return own > 0 && !ours;
}

int ext_layout_changed(void) { return InterlockedExchange(&layout_new, 0); }

int ext_count(void) { AcquireSRWLockShared(&lk); int n = nslots; ReleaseSRWLockShared(&lk); return n; }

int ext_slot_leds(int k) {
    AcquireSRWLockShared(&lk);
    int n = k < nslots && slots[k].enabled && !slots[k].own ? slots[k].nleds : 0;
    ReleaseSRWLockShared(&lk);
    return n;
}

int ext_slot_strip(int k) {
    AcquireSRWLockShared(&lk);
    int s = k < nslots ? slots[k].per_led : 0;
    ReleaseSRWLockShared(&lk);
    return s;
}

void ext_slot_type(int k, char *out, int cap) {
    AcquireSRWLockShared(&lk);
    snprintf(out, cap, "%s", k < nslots ? slots[k].type : "strip");
    ReleaseSRWLockShared(&lk);
}

int ext_slot_steady(int k) {
    AcquireSRWLockShared(&lk);
    int s = k < nslots && slots[k].cap == CAP_STEADY;
    ReleaseSRWLockShared(&lk);
    return s;
}

// For the tray: its name (the driver's title if it has none) and 1 on, 2 reached, 4 left to its own lighting, 8 a try failed,
// 16 held or covered by another app or device, 32 needs Pro, 64 haku cannot light it (CAP_UNSUPPORTED and up); -1 none
int ext_slot_menu(int k, char *name, int cap) {
    AcquireSRWLockShared(&lk);
    int r = -1;
    if (k < nslots) {
        slot_t *s = &slots[k]; const ext_driver *drv = ext_driver_by_kind(s->kind);
        snprintf(name, cap, "%s", *s->name ? s->name : drv ? drv->title : s->kind);
        r = (s->enabled ? 1 : 0) | (s->online ? 2 : 0) | (s->own ? 4 : 0) | (s->fails ? 8 : 0) | (s->held || s->covered ? 16 : 0) | (pro_kind(s->kind) ? 32 : 0)
          | (!s->online && s->cap >= CAP_UNSUPPORTED ? 64 : 0);
    }
    ReleaseSRWLockShared(&lk);
    return r;
}

int ext_slot_id(int k) {
    AcquireSRWLockShared(&lk);
    int id = k < nslots ? slots[k].id : 0;
    ReleaseSRWLockShared(&lk);
    return id;
}

void ext_submit(int k, const rgbf *c, int n) {
    if (k < 0 || k >= EXT_MAX) return;
    if (n > EXT_MAX_LEDS) n = EXT_MAX_LEDS;
    AcquireSRWLockExclusive(&lk);
    memcpy(frame[k], c, n * sizeof(rgbf));
    frame_n[k] = n; frame_seq[k]++;
    ReleaseSRWLockExclusive(&lk);
    if (wake) SetEvent(wake);
}

LONG ext_loop_slot(int k) {
    AcquireSRWLockShared(&lk);
    LONG r = k >= 0 && k < nslots ? slots[k].up : 0;
    ReleaseSRWLockShared(&lk);
    return r;
}
void ext_loop(int k, const rgbf *c, int n, int nf, float secs) {
    if (k < 0 || k >= EXT_MAX) return;
    rgbf *b = nf > 1 && n > 0 ? malloc((size_t)nf * n * sizeof(rgbf)) : NULL;
    if (b) memcpy(b, c, (size_t)nf * n * sizeof(rgbf));
    AcquireSRWLockExclusive(&lk);
    free(loops[k].c);
    loops[k].c = b; loops[k].n = n; loops[k].nf = nf; loops[k].secs = secs; loops[k].set = 1; loops[k].id = k < nslots ? slots[k].id : -1;
    ReleaseSRWLockExclusive(&lk);
    if (wake) SetEvent(wake);
}

// ---------------------------------------------------------------- discovery
static void on_found(const disc_t *x) {
    AcquireSRWLockExclusive(&lk);
    int dup = 0;
    for (int i = 0; i < nfound; i++)
        if (!strcmp(found[i].kind, x->kind) && !strcmp(found[i].host, x->host) && found[i].sub == x->sub) { found[i] = *x; dup = 1; break; }
    if (!dup && nfound < DISC_MAX) found[nfound++] = *x;
    ReleaseSRWLockExclusive(&lk);
    if (!dup) logf_("devices: found %s %s sub=%d '%s' %d LEDs (%s)", x->kind, x->host, x->sub, x->name, x->nleds, x->info);
}

static unsigned __stdcall disc_one(void *p) {
    const ext_driver *drv = (const ext_driver *)p;
    drv->discover(2500, on_found);
    return 0;
}

static unsigned __stdcall disc_all(void *p) {
    (void)p;
    net_init();
    HANDLE h[32]; int nh = 0;
    for (int i = 0; i < NDRV; i++)
        if (drivers[i]->discover) h[nh++] = (HANDLE)_beginthreadex(NULL, 0, disc_one, (void *)drivers[i], 0, NULL);
    WaitForMultipleObjects(nh, h, TRUE, 8000);
    for (int i = 0; i < nh; i++) CloseHandle(h[i]);
    AcquireSRWLockShared(&lk); int n = nfound; ReleaseSRWLockShared(&lk);
    logf_("devices: scan finished, %d found", n);
    InterlockedExchange(&scanning, 0);
    return 0;
}

void ext_scan(void) {
    if (InterlockedCompareExchange(&scanning, 1, 0) != 0) return;
    AcquireSRWLockExclusive(&lk); nfound = 0; ReleaseSRWLockExclusive(&lk);
    HANDLE h = (HANDLE)_beginthreadex(NULL, 0, disc_all, NULL, 0, NULL);
    if (h) CloseHandle(h); else InterlockedExchange(&scanning, 0);
}

// ---------------------------------------------------------------- settings
int ext_add(const char *kind, const char *host, int sub, const char *name, int leds) {
    if (!ext_driver_by_kind(kind) || !host[0]) return 0;
    int id = 0;
    for (int i = 1; i <= 64; i++) {
        char sec[16]; snprintf(sec, sizeof(sec), "dev.%d", i);
        const char *k = cfg_get(sec, "kind", NULL);
        // already there: the same address and number; for OpenRGB also the same controller name (two sticks of a kit
        // share one name, so the name alone is not enough; callers check by name and rank first, as numbers change);
        // a connector's name starts with its controller's
        const char *m = k ? cfg_get(sec, "match", cfg_get(sec, "name", "")) : "";
        if (k && !_stricmp(k, kind) && !strcmp(cfg_get(sec, "host", ""), host) && cfg_geti(sec, "sub", -1) == sub &&
            (_stricmp(kind, "openrgb") || !name || !*name || !strncmp(name, m, strlen(m)))) return i;
        if (!k && !id) id = i;
    }
    if (!id) return 0;
    char sec[16], v[16]; snprintf(sec, sizeof(sec), "dev.%d", id);
    cfg_group_begin();   // a device half written would come back as one with no address or kind
    cfg_set(sec, "kind", kind);
    cfg_set(sec, "host", host);
    snprintf(v, sizeof(v), "%d", sub); cfg_set(sec, "sub", v);
    cfg_set(sec, "name", name && name[0] ? name : ext_driver_by_kind(kind)->title);
    snprintf(v, sizeof(v), "%d", leds > 0 ? leds : 0); cfg_set(sec, "leds", v);
    cfg_set(sec, "enabled", "1");
    if (!cfg_group_end()) { logf_("devices: %s %s not added, the settings file is full", kind, host); return 0; }
    cfg_save_if_dirty();
    ext_reload();
    logf_("devices: added dev.%d %s %s", id, kind, host);
    return id;
}

// A board's ARGB connectors lit each on its own (on) or by the whole board again (off). A connector is a device of its own,
// sub = board + ORGB_PART_STEP x (zone + 1), added when missing with the LED count the board had for it; the board is
// switched off while they light (both on would be two streams to one controller: covered). Their settings stay for next time.
// Returns how many connectors light now (on) or 1 (off), 0 when id is not a whole OpenRGB board with known connectors.
int ext_orgb_split(int id, int on) {
    char bsec[16], host[64], ctl[64], zf[320], v[64];
    snprintf(bsec, sizeof(bsec), "dev.%d", id);
    int base = cfg_geti(bsec, "sub", -1), n = 0;
    if (_stricmp(cfg_get(bsec, "kind", ""), "openrgb") || base < 0 || base >= ORGB_PART_STEP) return 0;
    snprintf(host, sizeof(host), "%s", cfg_get(bsec, "host", ""));
    snprintf(ctl, sizeof(ctl), "%s", cfg_get(bsec, "match", cfg_get(bsec, "name", "")));
    snprintf(zf, sizeof(zf), "%s", cfg_get(bsec, "zones_found", ""));
    if (!on) {
        for (int i = 1; i <= 64; i++) {
            char sec[16]; snprintf(sec, sizeof(sec), "dev.%d", i);
            int sub = cfg_geti(sec, "sub", -1);
            if (!_stricmp(cfg_get(sec, "kind", ""), "openrgb") && !strcmp(cfg_get(sec, "host", ""), host) && sub >= ORGB_PART_STEP && sub % ORGB_PART_STEP == base)
                cfg_set(sec, "enabled", "0");
        }
        cfg_set(bsec, "enabled", "1");
        n = 1;
    } else {
        char *ctx = NULL;
        // "name:count:min:max:first LED:zone number|...", drv_openrgb.c apply_zones; the name has no ':'
        for (char *z = strtok_s(zf, "|", &ctx); z; z = strtok_s(NULL, "|", &ctx)) {
            char *c = strchr(z, ':'); int cnt, mn, mx, at, zi;
            if (!c) continue;
            *c = 0;
            if (sscanf_s(c + 1, "%d:%d:%d:%d:%d", &cnt, &mn, &mx, &at, &zi) != 5 || zi < 0) continue;
            char nm[128]; snprintf(nm, sizeof(nm), "%s · %s", ctl, z);
            int cid = ext_add("openrgb", host, base + ORGB_PART_STEP * (zi + 1), nm, 0);
            if (!cid) continue;
            char csec[16]; snprintf(csec, sizeof(csec), "dev.%d", cid);
            if (!cfg_get(csec, "zones", "")[0]) { snprintf(v, sizeof(v), "%s=%d", z, cnt); cfg_set(csec, "zones", v); }   // a count calibrated on it before stays
            cfg_set(csec, "enabled", "1");
            n++;
        }
        if (n) cfg_set(bsec, "enabled", "0");
    }
    if (n) logf_("devices: dev.%d (%s) %s", id, ctl, on ? "lit connector by connector" : "lit whole again");
    cfg_save_if_dirty();
    ext_reload();
    return n;
}

void ext_save_key(ext_dev *d, const char *key) {
    char sec[16]; snprintf(sec, sizeof(sec), "dev.%d", d->id);
    strcpy_s(d->key, sizeof(d->key), key);
    cfg_set(sec, "key", key);
    cfg_save_if_dirty();
}

void ext_set_caps(ext_dev *d, const char *caps, int kmin, int kmax) {
    char sec[16], a[12], b[12]; snprintf(sec, sizeof(sec), "dev.%d", d->id);
    snprintf(a, sizeof(a), "%d", kmin); snprintf(b, sizeof(b), "%d", kmax);
    if (!strcmp(cfg_get(sec, "caps", ""), caps) && !strcmp(cfg_get(sec, "kmin", ""), kmin ? a : "") && !strcmp(cfg_get(sec, "kmax", ""), kmax ? b : "")) return;
    cfg_set(sec, "caps", caps); cfg_set(sec, "kmin", kmin ? a : ""); cfg_set(sec, "kmax", kmax ? b : "");
    cfg_save_if_dirty();
    ui_refresh_state();
}

void ext_remove(int id) {
    char sec[16]; snprintf(sec, sizeof(sec), "dev.%d", id);
    if (!_stricmp(cfg_get(sec, "kind", ""), "openrgb"))   // not added by itself again
        orgbapp_removed(cfg_get(sec, "match", cfg_get(sec, "name", "")));
    else if (!_stricmp(cfg_get(sec, "kind", ""), "lianli")) lianli_removed(cfg_get(sec, "host", ""));
    cfg_remove_section(sec);
    snprintf(sec, sizeof(sec), "zone.dev%d", id);
    cfg_remove_section(sec);
    cfg_save_if_dirty();
    ext_reload();
}

// {"devs":[...],"found":[...],"scanning":0,"kinds":[...]}
int ext_json(char *out, int cap) {
    int n = jcat(out, cap, 0, "{\"devs\":[");
    AcquireSRWLockShared(&lk);
    for (int k = 0; k < nslots && n < cap - 800; k++) {
        slot_t *s = &slots[k];
        char nm[140], inf[200], host[140], zs[300], sec[16], ev[EXT_EV * 28 + 4]; int m = 0;
        for (int e = 0; e < s->nev; e++)   // [time, what, its detail, times in a row]
            m += snprintf(ev + m, sizeof(ev) - m, "%s[%u,%d,%d,%d]", e ? "," : "", s->ev[e].t, s->ev[e].code, s->ev[e].a, s->ev[e].n);
        ev[m] = 0;
        json_escape_to(nm, sizeof(nm), s->name); json_escape_to(inf, sizeof(inf), s->info); json_escape_to(host, sizeof(host), s->host);
        snprintf(sec, sizeof(sec), "dev.%d", s->id);
        json_escape_to(zs, sizeof(zs), cfg_get(sec, "zones_found", ""));   // resizable zones (OpenRGB), "name:count:min:max:first:zone|..."
        // a screen's [dev.N] media file is gone (moved, deleted): it is read again at each start (Help, Diagnostics: Check)
        // shortcut: one file lookup per screen per status; a path on a slow network share would hold the reply up
        const char *md = cfg_get(sec, "media", ""); wchar_t mw[MAX_PATH]; int mx = 0;
        if (*md && MultiByteToWideChar(CP_UTF8, 0, md, -1, mw, MAX_PATH)) mx = GetFileAttributesW(mw) == INVALID_FILE_ATTRIBUTES;
        const ext_driver *drv = ext_driver_by_kind(s->kind);
        n = jcat(out, cap, n, "%s{\"id\":%d,\"kind\":\"%s\",\"title\":\"%s\",\"name\":\"%s\",\"host\":\"%s\",\"sub\":%d,"
                      "\"leds\":%d,\"per_led\":%d,\"online\":%d,\"fails\":%d,\"enabled\":%d,\"own\":%d,\"same\":%d,\"held\":%d,\"covered\":%d,\"cap\":%d,\"type\":\"%s\",\"info\":\"%s\",\"pro\":%d,\"zones\":\"%s\",\"sent\":%ld,\"ns\":%ld,\"nf\":%ld,\"mx\":%d,\"ev\":[%s]}",
                      k ? "," : "", s->id, s->kind, drv ? drv->title : s->kind, nm, host, s->sub, s->nleds, s->per_led, s->online, s->fails, s->enabled, s->own, s->same, s->held, s->covered, s->cap, s->type, inf, pro_kind(s->kind), zs, s->sent ? (long)(GetTickCount() - (DWORD)s->sent) : -1L, (long)s->nsent, (long)s->nfail, mx, ev);
    }
    n = jcat(out, cap, n, "],\"found\":[");
    for (int i = 0; i < nfound && n < cap - 600; i++) {
        disc_t *f = &found[i];
        char nm[140], inf[200], host[140];
        json_escape_to(nm, sizeof(nm), f->name); json_escape_to(inf, sizeof(inf), f->info); json_escape_to(host, sizeof(host), f->host);
        int added = 0, clash = 0;
        for (int k = 0; k < nslots; k++) if (!strcmp(slots[k].kind, f->kind) && !strcmp(slots[k].host, f->host) && slots[k].sub == f->sub) added = 1;
        // an OpenRGB controller lit whole and by its connectors at once: two streams fight on it and its LEDs flash,
        // so one that is added hides the other (sub = controller + 1000 x (connector + 1), PART_STEP in drv_openrgb.c)
        for (int k = 0; k < nslots && !strcmp(f->kind, "openrgb"); k++)
            if (!strcmp(slots[k].kind, f->kind) && !strcmp(slots[k].host, f->host) && slots[k].sub >= 0 &&
                slots[k].sub % 1000 == f->sub % 1000 && (slots[k].sub >= 1000) != (f->sub >= 1000)) clash = 1;
        const ext_driver *drv = ext_driver_by_kind(f->kind);
        n = jcat(out, cap, n, "%s{\"kind\":\"%s\",\"title\":\"%s\",\"host\":\"%s\",\"sub\":%d,\"name\":\"%s\",\"leds\":%d,\"info\":\"%s\",\"added\":%d,\"clash\":%d}",
                      i ? "," : "", f->kind, drv ? drv->title : f->kind, host, f->sub, nm, f->nleds, inf, added, clash);
    }
    ReleaseSRWLockShared(&lk);
    n = jcat(out, cap, n, "],\"scanning\":%d,\"kinds\":[", (int)scanning);
    for (int i = 0; i < NDRV; i++)
        n = jcat(out, cap, n, "%s{\"kind\":\"%s\",\"title\":\"%s\",\"per_led\":%d,\"pro\":%d}", i ? "," : "", drivers[i]->kind, drivers[i]->title, drivers[i]->per_led, pro_kind(drivers[i]->kind));
    n = jcat(out, cap, n, "]}");
    return n;
}

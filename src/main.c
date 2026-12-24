// SPDX-License-Identifier: GPL-3.0-only
// haku control: RGB effects for PC lighting (MSI Mystic Light ARGB header, ENE DRAM) and room lights
// (Nanoleaf, AiDot), all in one scene.
// One render thread computes frames; a second thread feeds the (slower) SMBus RAM sticks.
// Unchanged frames are not sent, and the loop slows down to 5 Hz while nothing changes.
#include "devices.h"   // common.h, and https_download / sha256_hex
#include "xfade.h"
#include "preview.h"
#include "safetmp.h"
#include <shellapi.h>
#include <stdarg.h>
#include <stdlib.h>
#include <process.h>
#include <ctype.h>
#include <timeapi.h>
#include <share.h>
#include <tlhelp32.h>
#include <signal.h>
#include <commctrl.h>
#include "trayev.h"
#include "../res/version.h"

// visual styles for the settings window controls
#pragma comment(linker, "/manifestdependency:\"type='win32' name='Microsoft.Windows.Common-Controls' version='6.0.0.0' processorArchitecture='*' publicKeyToken='6595b64144ccf1df' language='*'\"")

#define WM_TRAY      (WM_APP + 1)
#define ID_FX_BASE   1000
#define ID_BRIGHT    1100
#define ID_SETTINGS  1200
#define ID_RELOAD    1201
#define ID_LOG       1202
#define ID_EXIT      1203
#define ID_WINDOW    1204
#define ID_RAM_ON    1205
#define ID_GPU_ON    1206
#define ID_LIGHTS_ON 1207
#define ID_PC_OWN    1208   // the PC's lighting given back to its own programs
#define ID_POWER     1209
#define ID_PC_HAKU   1210   // ... and taken again
#define ID_HELP      1211
#define ID_DIAG      1212
#define ID_NANO_ON   1300   // + controller 0..NANO_MAX-1
#define ID_PRESET    1400   // + preset number 1..PRESET_MAX
#define ID_PROFILE   1500   // + profile number 1..PROFILE_MAX
#define ID_DEV_ON    1600   // + N of a [dev.N] device, 1..99
#define WM_REHOTKEY  (WM_APP + 2)
#define WM_REMOTE_CMD (WM_APP + 3)
#define WM_BLOCKED   (WM_APP + 4)
#define WM_PRO       (WM_APP + 5)   // haku Pro came or went
#define WM_TIMED_OFF (WM_APP + 6)   // the "off in N minutes" timer ran out
static int sleeping, pro_off;   // the Wi-Fi lights are let go of: PC asleep / no Pro (main thread)
#define SAVE_TIMER   1
#define AUTO_TIMER   2   // profiles switched by the programs running and by the clock (every 3 s)
#define RULES_TIMER  3   // a scenario's steps: its waits and fades (5 a second, only while some are left)
enum { HK_NEXT = 1, HK_PREV, HK_OFF, HK_BUP, HK_BDOWN, HK_PROFILE_NEXT, HK_VOICE, HK_VOICE_WAKE, HK_PROFILE = 100 /* + profile number */ };

static const char default_ini[] =
"; haku control settings. The file is re-read automatically after it is saved.\r\n"
"; Colours: hex (#RRGGBB), comma separated. Speed: 1..10. Brightness: 0..100.\r\n"
"\r\n"
"[general]\r\n"
"effect=flow\r\n"
"palette=#00C8FF, #7A3CFF, #FF2D95\r\n"
"speed=5\r\n"
"brightness=100\r\n"
"fps=30\r\n"
"lang=en\r\n"
"; 1 = show the first-start guide in the window\r\n"
"welcome=1\r\n"
"\r\n"
"; Each effect can have its own palette and speed, otherwise [general] is used.\r\n"
"[flow]\r\n"
"[caustic]\r\n"
"palette=#00E5FF, #0060FF, #00FFB0\r\n"
"[bubbles]\r\n"
"palette=#001830, #00E5FF, #FFFFFF\r\n"
"[comet]\r\n"
"palette=#FFFFFF, #00C8FF, #7A3CFF\r\n"
"[lava]\r\n"
"palette=#FF2D00, #FF9000, #B0006A\r\n"
"speed=3\r\n"
"[breathe]\r\n"
"; smooth colour -> colour fade, never through black\r\n"
"palette=#00C8FF, #FF2D95\r\n"
"speed=3\r\n"
"[temperature]\r\n"
"source=gpu\r\n"
"cold=35\r\n"
"hot=75\r\n"
"palette=#0050FF, #00FF80, #FFB000, #FF0020\r\n"
"[pump]\r\n"
"[audio]\r\n"
"palette=#00C8FF, #7A3CFF, #FF2D95\r\n"
"[static]\r\n"
"palette=#7A3CFF\r\n"
"\r\n"
"[hotkeys]\r\n"
"next=Ctrl+Alt+Right\r\n"
"prev=Ctrl+Alt+Left\r\n"
"off=Ctrl+Alt+Down\r\n"
"brighter=Ctrl+Alt+PageUp\r\n"
"dimmer=Ctrl+Alt+PageDown\r\n"
"; the next profile (each profile can have its own hotkey too, [profile.N] hotkey)\r\n"
"profile=\r\n"
"\r\n"
"[layout]\r\n"
"; LEDs on the ARGB header (JRAINBOW1) and a name for it, e.g. Water block\r\n"
"gpu_leds=8\r\n"
"strip_name=\r\n"
"; 1 = reverse the direction\r\n"
"gpu_reverse=0\r\n"
"ram_reverse=0\r\n"
"; 1 = swap the memory sticks\r\n"
"ram_swap=0\r\n"
"; LED on the motherboard itself: 1 = on, 0 = off\r\n"
"board_led=1\r\n"
"\r\n"
"[hotspot]\r\n"
"; 1 = keep the Windows Mobile Hotspot on (for lights that join the PC's own Wi-Fi)\r\n"
"auto=0\r\n";

// ---- shared state
static CRITICAL_SECTION cs;
static volatile LONG running = 1, need_reinit, need_reload;
static int cfg_start_unread;   // settings.ini was there but could not be read at start
static int      cur_effect;
static float    brightness = 1.0f;
static volatile LONG cfg_gen;         // bumps on every settings change (the Nanoleaf loop is baked again)
static int      prev_effect = 0;
static scene_t  scene;
static int      scene_unit[MAX_ZONES];   // with the scene: what each zone is (a LAN device's [dev.N] id), for the blend
static int      gpu_leds = 8, gpu_rev, ram_rev, ram_swap, board_led = 1, ram_on = 1, gpu_on = 1, lights_on = 1, nano_on[NANO_MAX], light_on[8];
// Colour correction for the PWM-driven LEDs (RAM, GPU block, board): colours are sRGB-like, the LEDs are linear,
// so they get a gamma curve; plus a per-device white balance ([calibration] ram_warmth / gpu_warmth, -100..100).
enum { FIX_RAM, FIX_GPU };
static float    fix_gamma = 2.2f, fix_gain[2][3] = { { 1, 1, 1 }, { 1, 1, 1 } };

static void load_calibration(void) {
    fix_gamma = cfg_geti("calibration", "gamma", 1) ? 2.2f : 1.0f;
    for (int d = 0; d < 2; d++) warmth_gain(cfg_getf("calibration", d ? "gpu_warmth" : "ram_warmth", 0), fix_gain[d]);
}

void warmth_gain(float warmth, float g[3]) {
    float w = clampf(warmth / 100.0f, -1, 1);
    // warmer: less blue and a bit less green; cooler: less red
    g[0] = w < 0 ? 1 + 0.5f * w : 1;
    g[1] = w > 0 ? 1 - 0.3f * w : 1 + 0.1f * w;
    g[2] = w > 0 ? 1 - 0.65f * w : 1;
}

static rgbf led_fix(rgbf c, int d) {
    rgbf r = { powf(clampf(c.r, 0, 1), fix_gamma) * fix_gain[d][0],
               powf(clampf(c.g, 0, 1), fix_gamma) * fix_gain[d][1],
               powf(clampf(c.b, 0, 1), fix_gamma) * fix_gain[d][2] };
    return r;
}
static rgbf     ram_buf[2][8];
static int      ram_n[2];
static HANDLE   ram_event, th_render, th_ram;
static HWND     hwnd;
static NOTIFYICONDATAW nid;
static wchar_t  exe_dir[MAX_PATH], data_dir[MAX_PATH];
static FILE    *logfile;
static int      have_msi, have_ene, fps = 30;
// the board's / memory's lighting given back to their own programs ([devices] msi_own / ene_own): their own effect
// again (the one they keep), nothing sent to them, their makers' apps can change it
static volatile LONG msi_own, ram_own, need_own;
// bit k: an OpenRGB device that is on sits at stick k's address and lights it, so the stick is left to it here
static volatile LONG ram_yield;
static volatile LONG ram_src;   // per stick, 2 bits: 0 lit here, 1 through OpenRGB (the same stick), 2 OpenRGB has one that may be it
// "off in N minutes" and "which one is it": both only shade what the render thread sends, nothing is saved
static volatile LONG off_at;              // GetTickCount() when the lights go off (0: no timer); the last minute fades
static volatile LONG ident_zone = -1, ident_at;   // that zone blinks white for a few seconds
static volatile LONG cal_zone = -1, cal_mode, cal_at;   // the calibration guide's pattern: 1 the zone's ends (first red, last blue), 2 all white
static volatile LONG cal_from, cal_n, cal_rev;          // 3: the ends of one connector, LEDs cal_from.. as they sit on the cable
#define CAL_MS       300000   // left on by a window that went away: it stops by itself
#define OFF_FADE_MS  60000
#define IDENT_MS     3000
static volatile LONG test_zone = -1, test_at;   // the first-run guide's test: that zone shows one steady colour
#define TEST_MS      60000    // ended by the window, or by itself when the window is gone
static volatile LONG test_white;   // the tested zone is a white-only light: a gentle level step instead of green
static preview_t pv;               // the guide's "Evening light" (preview.h)
// ends it; the log says how, since what the lights show is not logged (checks on real lights go by the log)
static unsigned long long pv_stop(const char *how) {
    int had = pv.zones != 0;
    unsigned long long m = pv_end(&pv, GetTickCount());
    if (m && how) logf_("preview ended: %s", how);
    else if (!m && had) logf_("preview had ended by itself (%d s)", PV_MS / 1000);
    return m;
}
static volatile LONG xfade_req;          // a profile switch: the next frames blend over from the last one
#define XFADE_MS     800
static HINSTANCE app_inst;
static sensors_t last_sensors = { NAN, NAN, NAN, NAN, NAN };
float app_gpu_temp(void) { return last_sensors.gpu_temp; }   // NAN when unknown (the Times Frame's screen)
static scene_t  frame_sc;              // last rendered frame, for the live preview in the window
static rgbf     frame_c[MAX_LEDS];
static HICON    tray_icon;

void app_data_path(const wchar_t *name, wchar_t *out) { swprintf(out, MAX_PATH, L"%s%s", data_dir, name); }

// The log: this run in haku-control.log, the run before in haku-control.prev.log (so a crash and restart does not
// wipe what led to it); past 4 MB the current one moves over too and starts again.
static SRWLOCK log_lk = SRWLOCK_INIT;
static void log_rotate(void) {
    wchar_t cur[MAX_PATH], prev[MAX_PATH];
    app_data_path(L"haku-control.log", cur); app_data_path(L"haku-control.prev.log", prev);
    if (logfile) { fclose(logfile); logfile = NULL; }
    MoveFileExW(cur, prev, MOVEFILE_REPLACE_EXISTING);
    logfile = _wfsopen(cur, L"w", _SH_DENYNO);
}

static volatile LONG crashing;   // the crash handler runs: the thread that crashed may be holding log_lk
void logf_(const char *fmt, ...) {
    if (crashing) { if (!TryAcquireSRWLockExclusive(&log_lk)) return; } else AcquireSRWLockExclusive(&log_lk);
    if (logfile && ftell(logfile) > 4 * 1024 * 1024) { log_rotate(); if (logfile) fprintf(logfile, "(log continued, earlier lines in haku-control.prev.log)\n"); }
    if (logfile) {
        SYSTEMTIME t; GetLocalTime(&t);
        fprintf(logfile, "%02d:%02d:%02d ", t.wHour, t.wMinute, t.wSecond);
        va_list ap; va_start(ap, fmt); vfprintf(logfile, fmt, ap); va_end(ap);
        fputc('\n', logfile); fflush(logfile);
    }
    ReleaseSRWLockExclusive(&log_lk);
}

// [layout] switch of Nanoleaf controller k: nanoleaf_enabled, nanoleaf2_enabled...
static void nano_key(int k, char *out, int cap) { if (k) snprintf(out, cap, "nanoleaf%d_enabled", k + 1); else snprintf(out, cap, "nanoleaf_enabled"); }

// LEDs on memory stick st as it sits on the bus: 8, or what an older ENE controller has (5); 8 with no sticks found
static int stick_leds(int st) { return have_ene && st < ene_count() ? ene_leds(st) : 8; }

// ---- scene layout: RAM0 bottom->top, RAM1 bottom->top, then GPU left->right
static void build_scene(void) {
    gpu_leds  = cfg_geti("layout", "gpu_leds", 8);
    if (gpu_leds < 1) gpu_leds = 1; if (gpu_leds > 40) gpu_leds = 40;
    gpu_rev   = cfg_geti("layout", "gpu_reverse", 0);
    ram_rev   = cfg_geti("layout", "ram_reverse", 0);
    ram_swap  = cfg_geti("layout", "ram_swap", 0);
    board_led = cfg_geti("layout", "board_led", 1);
    ram_on    = cfg_geti("layout", "ram_enabled", 1);
    gpu_on    = cfg_geti("layout", "gpu_enabled", 1);
    lights_on = cfg_geti("layout", "lights_enabled", 1);
    for (int k = 0; k < NANO_MAX; k++) { char key[32]; nano_key(k, key, sizeof(key)); nano_on[k] = cfg_geti("layout", key, 1); }
    for (int i = 0; i < 8; i++) { char key[32]; snprintf(key, sizeof(key), "light%d_enabled", i + 1); light_on[i] = cfg_geti("layout", key, 1); }
    load_calibration();
    // disabled devices are left out of the scene, so effects span only what is lit
    int sticks = !ram_on || ram_own ? 0 : have_ene ? ene_count() : 2;
    // two writers on one stick fight (and memory switched off here would keep writing black over OpenRGB's colours)
    // a stick is the same one only on this PC, its bus and address (orgb_ram_match); one that may be is yielded too, and said
    LONG yield = 0, src = 0;
    for (int k = 0; have_ene && k < ene_count() && k < 2; k++) {
        int how = 0;
        for (int id = 1; id <= 64 && how != 1; id++) {
            char sec[16]; snprintf(sec, sizeof(sec), "dev.%d", id);
            if (_stricmp(cfg_get(sec, "kind", ""), "openrgb") || !cfg_geti(sec, "enabled", 1) || cfg_geti(sec, "own", 0)) continue;
            int m = orgb_ram_match(cfg_get(sec, "host", ""), cfg_get(sec, "loc", ""), ene_addr(k));
            if (m == 1 || (m == 2 && !how)) how = m;   // a sure match wins over a maybe
        }
        if (how) yield |= 1 << k;
        src |= (LONG)how << (k * 2);
    }
    InterlockedExchange(&ram_yield, yield);
    InterlockedExchange(&ram_src, src);
    if (sticks > 2) sticks = 2;
    int glit = gpu_on && !msi_own ? gpu_leds : 0;

    static scene_t s;   // big: not on the stack
    memset(&s, 0, sizeof(s));
    int unit[MAX_ZONES];
    for (int z = 0; z < MAX_ZONES; z++) unit[z] = z;
    int sl[2] = { 0, 0 }, ram_total = 0;
    for (int st = 0; st < sticks; st++) ram_total += sl[st] = stick_leds(st ^ ram_swap);
    int total = ram_total + glit;
    if (total == 0) total = 1;
    int k = 0;
    for (int st = 0, z = 0; st < sticks; st++)
        for (int i = 0; i < sl[st]; i++, k++, z++) {
            led_t *l = &s.leds[s.count++];
            float f = sl[st] > 1 ? (float)i / (sl[st] - 1) : 0;
            l->dev = st ? DEV_RAM1 : DEV_RAM0; l->index = i; l->zone = ZONE_RAM;
            l->x = 0.06f + st * 0.08f; l->y = 0.9f - f * 0.8f; l->fill = f;
            l->path = (float)k / total; l->zpath = (float)z / ram_total;
        }
    for (int i = 0; i < glit; i++, k++) {
        led_t *l = &s.leds[s.count++];
        l->dev = DEV_GPU; l->index = i; l->zone = ZONE_GPU;
        l->x = 0.3f + i * 0.65f / (gpu_leds > 1 ? gpu_leds - 1 : 1); l->y = 0.15f;
        l->fill = gpu_leds > 1 ? (float)i / (gpu_leds - 1) : 0; l->path = (float)k / total; l->zpath = (float)i / glit;
    }
    // room bulbs: extra "LEDs" with their own path positions, spread across the palette
    int nl = lights_on ? lights_count() : 0;
    for (int i = 0; i < nl; i++) {
        if (i < 8 && !light_on[i]) continue;   // switched off on its own: left out, gets black (off)
        led_t *l = &s.leds[s.count++];
        l->dev = DEV_LIGHT; l->index = i; l->zone = ZONE_LIGHT0 + i;
        l->x = nl > 1 ? 0.1f + 0.8f * i / (nl - 1) : 0.5f; l->y = 0.5f;
        l->fill = nl > 1 ? (float)i / (nl - 1) : 0.5f; l->path = (float)i / nl; l->zpath = 0;
    }
    // Nanoleaf panels: real wall positions (from each controller's layout), several controllers side by side
    int nctl = 0, ci = 0;
    for (int k = 0; k < NANO_MAX; k++) if (nano_on[k] && nano_count(k)) nctl++;
    for (int k = 0; k < NANO_MAX; k++) {
        int nn = nano_on[k] ? nano_count(k) : 0;
        if (!nn) continue;
        float x0 = 0.1f + 0.8f * ci / nctl, w = 0.8f / nctl;
        for (int i = 0; i < nn && s.count < MAX_LEDS - 1; i++) {
            led_t *l = &s.leds[s.count++];
            float x = 0.5f, y = 0.5f, path = 0; nano_panel(k, i, &x, &y, &path);
            l->dev = DEV_NANO; l->index = i; l->zone = ZONE_NANO0 + k;
            l->x = x0 + w * x; l->y = 0.1f + 0.8f * y; l->fill = path; l->path = (ci + path) / nctl; l->zpath = path;
        }
        ci++;
    }
    // LAN / bridge devices: strips as rows across the scene, separate lights spread like bulbs
    int ne = ext_count(), rows = 0;
    for (int k = 0; k < ne; k++) if (ext_slot_leds(k)) rows++;
    // by type: floor lamps and light bars stand upright (bars: two of them, the LEDs split), a screen backlight runs
    // around the screen (from the bottom left, clockwise)
    for (int k = 0, row = 0; k < ne; k++) {
        int n = ext_slot_leds(k), strip = ext_slot_strip(k);
        if (!n) continue;
        char ty[12]; ext_slot_type(k, ty, sizeof(ty));
        float ry = rows > 1 ? 0.3f + 0.6f * row / (rows - 1) : 0.6f, rx = rows > 1 ? 0.15f + 0.7f * row / (rows - 1) : 0.5f;
        row++;
        unit[ZONE_EXT0 + k] = ext_slot_id(k);
        for (int i = 0; i < n && s.count < MAX_LEDS - 1; i++) {
            led_t *l = &s.leds[s.count++];
            float f = n > 1 ? (float)i / (n - 1) : 0.5f;
            l->dev = DEV_EXT; l->index = i; l->zone = ZONE_EXT0 + k;
            l->x = 0.1f + 0.8f * f; l->y = strip ? ry : 0.5f + 0.3f * sinf(f * 6.283f + k);
            l->fill = f; l->path = strip ? f : (float)i / n; l->zpath = f;
            if (!strcmp(ty, "floor")) { l->x = rx; l->y = 0.9f - 0.8f * f; }
            else if (!strcmp(ty, "bars")) {
                int half = (n + 1) / 2, side = i >= half; float g = half > 1 ? (float)(side ? i - half : i) / (half - 1) : 0.5f;
                l->x = rx + (side ? 0.08f : -0.08f); l->y = 0.9f - 0.8f * g; l->fill = g; l->zpath = g;
            } else if (!strcmp(ty, "tv") && n >= 4) {
                float p = f * 4, q = p - (int)p;   // 0..1 left edge up, 1..2 top, 2..3 right edge down, 3..4 bottom
                int e = (int)p; if (e > 3) { e = 3; q = 1; }
                l->x = e == 0 ? 0.1f : e == 1 ? 0.1f + 0.8f * q : e == 2 ? 0.9f : 0.9f - 0.8f * q;
                l->y = e == 0 ? 0.9f - 0.8f * q : e == 1 ? 0.1f : e == 2 ? 0.1f + 0.8f * q : 0.9f;
            }
        }
    }
    if (board_led && !msi_own) {
        led_t *l = &s.leds[s.count++];
        l->dev = DEV_BOARD; l->index = 0; l->zone = ZONE_GPU; l->x = 0.2f; l->y = 0.5f; l->fill = 0.5f; l->path = 0.5f; l->zpath = 0.5f;
    }
    EnterCriticalSection(&cs); scene = s; memcpy(scene_unit, unit, sizeof(unit)); LeaveCriticalSection(&cs);
}

// 0: the file was not read; the settings in memory (and what the lights run) stay as they were
static int load_config(void) {
    if (!cfg_load(NULL)) return 0;
    EnterCriticalSection(&cs);
    cur_effect = effect_index(cfg_get("general", "effect", "flow"));
    prev_effect = effect_index(cfg_get("general", "prev", "flow"));   // what turning on brings back, also after a restart
    if (prev_effect == effect_index("off")) prev_effect = 0;
    brightness = clampf(cfg_getf("general", "brightness", 100) / 100.0f, 0, 1);
    fps = cfg_geti("general", "fps", 30);
    if (fps < 5) fps = 5;
    if (fps > 60) fps = 60;
    effects_reset();
    LeaveCriticalSection(&cs);
    build_scene();
    return 1;
}

// ---- threads
static unsigned __stdcall ram_thread(void *p) {
    (void)p;
    while (running) {
        WaitForSingleObject(ram_event, 1000);
        if (!running) break;
        static int given;
        if (ram_own) { if (!given) { ene_restore(); given = 1; } continue; }   // its own effect again
        given = 0;
        rgbf c[2][8]; int n[2];
        EnterCriticalSection(&cs); memcpy(c, ram_buf, sizeof(c)); memcpy(n, ram_n, sizeof(n)); LeaveCriticalSection(&cs);
        for (int st = 0; st < 2; st++) if (n[st] && !(ram_yield >> st & 1)) ene_send(st, c[st], n[st]);
    }
    return 0;
}

static void open_devices(void) {
    msi_own = cfg_geti("devices", "msi_own", 0); ram_own = cfg_geti("devices", "ene_own", 0);
#ifdef HAKU_DEV
    return;   // the test build never touches the board or the memory
#endif
    // [devices] msi / ene = 0 leaves that hardware to other software (e.g. OpenRGB); given back, the board is only
    // looked for, not opened
    have_msi = cfg_geti("devices", "msi", 1) ? msi_own ? msi_probe() : msi_open() : 0;
    have_ene = cfg_geti("devices", "ene", 1) ? ene_open() > 0 : 0;
}

// [devices] msi_own / ene_own changed (render thread): the board gets its own configuration back and is let go of,
// or is taken again (its configuration as it is now, perhaps changed meanwhile in MSI Center, is what goes back
// next time); the memory thread does the sticks
static void own_apply(void) {
    int m = cfg_geti("devices", "msi_own", 0), r = cfg_geti("devices", "ene_own", 0);
    if (r != ram_own) { ram_own = r; SetEvent(ram_event); logf_("memory: %s", r ? "given back to its own lighting" : "lit by haku"); }
    if (m != msi_own) {
        msi_own = m;
#ifndef HAKU_DEV
        if (have_msi) {
            if (m) { msi_restore(); msi_close(); }
            else if (!msi_open()) have_msi = 0;
        }
#endif
        logf_("board: %s", m ? "given back to its own lighting" : "lit by haku");
    }
}

static void close_devices(int restore) {
    if (restore) { msi_restore(); ene_restore(); }
    msi_close(); ene_close();
    have_msi = have_ene = 0;
}

// the render loop measured over ~2 s windows (Help, Diagnostics): frames per second x10, frames that changed a LED
// per second x10, the frame's work in us (from the frame's start to its wait: effects, scene, the PC hardware's own
// writes), average and worst. A few integers per frame, nothing logged.
static volatile LONG perf_fps10, perf_chg10, perf_avg_us, perf_max_us;

static unsigned __stdcall render_thread(void *p) {
    (void)p;
    HANDLE timer = CreateWaitableTimerExW(NULL, NULL, CREATE_WAITABLE_TIMER_HIGH_RESOLUTION, TIMER_ALL_ACCESS);
    LARGE_INTEGER fq, prev, now; QueryPerformanceFrequency(&fq); QueryPerformanceCounter(&prev);
    DWORD last_cfg_check = GetTickCount();
    rgbf out[MAX_LEDS];
    int idle_frames = 0;

    while (running) {
        if (InterlockedExchange(&need_reinit, 0)) {
            // after resume from sleep: controllers were power-cycled
            close_devices(0); Sleep(1500); open_devices(); test_zone = -1; pv_stop("devices changed"); build_scene();
        }
        if (InterlockedExchange(&need_own, 0)) { own_apply(); build_scene(); ui_refresh(); }
        // the zones may be numbered anew: the test must not land on another device
        if (nano_layout_changed() | lights_changed() | ext_layout_changed()) { test_zone = -1; pv_stop("devices changed"); build_scene(); ui_refresh(); }
        if (InterlockedExchange(&need_reload, 0) ||
            (GetTickCount() - last_cfg_check > 1000 && (last_cfg_check = GetTickCount(), cfg_changed_on_disk()))) {
            static int unread;   // a load failed: the next one that goes through brings back all the rest too
            own_apply();
            if (load_config()) {
                InterlockedIncrement(&cfg_gen);
                logf_("config reloaded, effect=%s", g_effects[cur_effect].id);
                PostMessageW(hwnd, WM_REHOTKEY, 0, 0);
                if (unread || cfg_start_unread) { unread = cfg_start_unread = 0; app_reload_all(); }
            } else unread = 1;
        }

        QueryPerformanceCounter(&now);
        double dt = (double)(now.QuadPart - prev.QuadPart) / fq.QuadPart;
        prev = now;
        if (dt > 0.25) dt = 0.25;

        sensors_t sn; sensors_poll(&sn, effects_need_gpu_temp() || cur_effect == effect_index("temperature") || fans_need_gpu(), effects_need_audio() || cur_effect == effect_index("audio"));
        sn.water_temp = fans_water(); fans_feed(sn.gpu_temp, sn.gpu_at);
        last_sensors = sn;
        static scene_t sc; static int sc_unit[MAX_ZONES];
        static xfade_t xf; static DWORD xf_at;
        if (InterlockedExchange(&xfade_req, 0)) {   // the frame just sent (the old profile) is where the blend starts
            xf_take(&xf, &sc, sc_unit, out); xf_at = GetTickCount() | 1;
        }
        EnterCriticalSection(&cs);
        sc.count = scene.count; memcpy(sc.leds, scene.leds, scene.count * sizeof(led_t)); memcpy(sc_unit, scene_unit, sizeof(sc_unit));
        int fx = cur_effect; float br = brightness;
        DWORD tk = GetTickCount();
        if (off_at) {
            int left = (int)((DWORD)off_at - tk);
            if (left <= 0) { br = 0; PostMessageW(hwnd, WM_TIMED_OFF, 0, 0); }   // held dark until the main thread switches off
            else if (left < OFF_FADE_MS) br *= left / (float)OFF_FADE_MS;
        }
        int tz = tk - (DWORD)test_at < TEST_MS ? test_zone : -1;
        unsigned long long pvm = pv_active(&pv, tk);
        rgbf pvc = scalec(effects_kelvin(PV_KELVIN), PV_LEVEL * br);
        static int tz_was = -1; static float tz_lv;   // a white light's test level, taken once when its test starts
        if (tz != tz_was) { tz_was = tz; tz_lv = -1; }
        int iz = tk - (DWORD)ident_at < IDENT_MS ? ident_zone : -1, iblink = (tk - (DWORD)ident_at) / 250 % 2 == 0,
            iblink_slow = (tk - (DWORD)ident_at) / 1000 % 2 == 0;   // Wi-Fi bulbs fade ([lights] smooth): 1 s steps, or a 250 ms blink averages out to nothing
        int cm = tk - (DWORD)cal_at < CAL_MS ? cal_mode : 0, cz = cal_zone, cn = 0;
        if (cm == 1 || cm == 3) for (int i = 0; i < sc.count; i++) if (sc.leds[i].zone == cz && sc.leds[i].index >= cn) cn = sc.leds[i].index + 1;
        effects_render(fx, &sc, &sn, dt, out);
        int bulb_k[8] = { 0 };
        for (int i = 0; i < sc.count; i++)
            if (sc.leds[i].dev == DEV_LIGHT && sc.leds[i].index < 8) {
                effects_zone_white(sc.leds[i].zone, &bulb_k[sc.leds[i].index]);
                if (pv_has(pvm, sc.leds[i].zone)) bulb_k[sc.leds[i].index] = PV_KELVIN;   // the bulb's own white LEDs
            }
        LeaveCriticalSection(&cs);

        rgbf gpu[40] = { 0 }, board = { 0, 0, 0 }, ram[2][8] = { 0 }, bulb[8] = { 0 }; int rn[2] = { 0, 0 }, gn = 0, bn = 0;
        static rgbf nano[NANO_MAX][NANO_MAX_PANELS]; int nn[NANO_MAX] = { 0 };
        static rgbf ext[EXT_SLOTS][512]; int en[EXT_SLOTS] = { 0 };
        float xk = xf_at ? max(0, (int)(tk - xf_at)) / (float)XFADE_MS : 1;
        if (xk >= 1) xf_at = 0; else xk = xk * xk * (3 - 2 * xk);
        for (int i = 0; i < sc.count; i++) {
            rgbf c = scalec(out[i], br);
            const rgbf *was = xk < 1 ? xf_from(&xf, &sc.leds[i], sc_unit) : NULL;
            if (was) c = mixc(*was, c, xk);   // (an LED new to this profile just starts)
            if (pv_has(pvm, sc.leds[i].zone)) c = pvc;   // over the effect, also when it is off (not saved anywhere)
            if (sc.leds[i].zone == tz) {
                int white = test_white || (sc.leds[i].dev == DEV_LIGHT && sc.leds[i].index < 8 && bulb_k[sc.leds[i].index]);
                if (!white) { c.r = 0; c.g = .6f; c.b = .24f; }   // steady green, as the guide shows it (not saved anywhere)
                else {   // white only: green would be a jump to some level; a steady, gentle step from the one it shows
                    if (tz_lv < 0) tz_lv = pv_test_level(max(c.r, max(c.g, c.b)));
                    c.r = c.g = c.b = tz_lv;
                }
            }
            if (sc.leds[i].zone == iz) c.r = c.g = c.b = (sc.leds[i].dev == DEV_LIGHT ? iblink_slow : iblink) ? 1.0f : 0.0f;
            if (cm == 2) c.r = c.g = c.b = 0.8f;
            else if ((cm == 1 || cm == 3) && sc.leds[i].zone == cz) {
                // 3: counted on the cable, so [dev.N] reverse (applied after this) does not move it to another connector
                int x = cm == 3 ? (cal_rev ? cn - 1 - sc.leds[i].index : sc.leds[i].index) - cal_from : sc.leds[i].index, m = cm == 3 ? cal_n : cn;
                if (x < 0 || x >= m) c.r = c.g = c.b = 0;
                else { c.r = x == 0 ? 1.0f : x == m - 1 ? 0 : 0.05f; c.g = x == 0 || x == m - 1 ? 0 : 0.05f; c.b = x == m - 1 ? 1.0f : x == 0 ? 0 : 0.05f; }
            }
            out[i] = c;   // kept for the preview (before the white-bulb conversion below)
            const led_t *l = &sc.leds[i];
            switch (l->dev) {
            case DEV_GPU: gpu[gpu_rev ? gpu_leds - 1 - l->index : l->index] = led_fix(c, FIX_GPU); gn++; break;
            case DEV_BOARD: board = led_fix(c, FIX_GPU); break;
            case DEV_LIGHT:
                if (l->index < 8) {
                    // white mode: the bulb's white LEDs take the level, the RGB approximation is not used
                    if (bulb_k[l->index]) { float lv = max(c.r, max(c.g, c.b)); c.r = c.g = c.b = lv; }
                    bulb[l->index] = c;
                    if (l->index >= bn) bn = l->index + 1;
                }
                break;
            case DEV_NANO: {
                int k = l->zone - ZONE_NANO0;
                if (k >= 0 && k < NANO_MAX && l->index < NANO_MAX_PANELS) { nano[k][l->index] = c; if (l->index >= nn[k]) nn[k] = l->index + 1; }
                break;
            }
            case DEV_EXT: {
                int k = l->zone - ZONE_EXT0;
                if (k >= 0 && k < EXT_SLOTS && l->index < 512) { ext[k][l->index] = c; if (l->index >= en[k]) en[k] = l->index + 1; }
                break;
            }
            case DEV_RAM0: case DEV_RAM1: {
                int st = (l->dev == DEV_RAM1) ^ ram_swap;
                ram[st][ram_rev ? stick_leds(st) - 1 - l->index : l->index] = led_fix(c, FIX_RAM); rn[st] = 8;
                break;
            }
            default: break;
            }
        }

        EnterCriticalSection(&cs);
        frame_sc.count = sc.count; memcpy(frame_sc.leds, sc.leds, sc.count * sizeof(led_t)); memcpy(frame_c, out, sc.count * sizeof(rgbf));
        LeaveCriticalSection(&cs);

        // switched-off devices get black (sent once, then skipped as unchanged)
        if (!gpu_on) gn = gpu_leds;
        if (!ram_on) for (int st = 0; st < 2 && st < ene_count(); st++) rn[st] = 8;

        // without Pro the Wi-Fi lights are let go of (main thread, WM_PRO); nothing is sent to them meanwhile
        static int pro_was = -1; static DWORD pro_at;
        if (GetTickCount() - pro_at >= 1000 || pro_was < 0) {
            pro_at = GetTickCount();
            int p = pro_active();
            if (p != pro_was && hwnd) { pro_was = p; PostMessageW(hwnd, WM_PRO, p, 0); }   // (once the window is there)
        }
        int pro_on = pro_was > 0;
        if (lights_count() && pro_on) { if (lights_on) bn = min(lights_count(), 8); lights_submit(bulb, bulb_k, bn, lights_on); }
        for (int k = 0; k < NANO_MAX && pro_on; k++) {
            if (!nano_present(k)) continue;
            nano_submit(k, nano[k], nn[k], nano_on[k]);
            // the panels play the effect themselves: bake a new loop when what they show changed (debounced, so a
            // dragged slider sends one animation, not dozens), or when the driver asks after (re)connecting
            static int b_fx[NANO_MAX], b_on[NANO_MAX], b_pv[NANO_MAX], b_init; static float b_br[NANO_MAX]; static LONG b_gen[NANO_MAX]; static DWORD b_due[NANO_MAX];
            if (!b_init) { for (int j = 0; j < NANO_MAX; j++) { b_fx[j] = -2; b_on[j] = -1; b_br[j] = -1; b_gen[j] = -1; } b_init = 1; }
            DWORD tnow = GetTickCount();
            // the guide's test (2) or preview (1): the panels play one still frame instead of their loop
            int pk = tz == ZONE_NANO0 + k ? 2 : pv_has(pvm, ZONE_NANO0 + k);
            if (fx != b_fx[k] || br != b_br[k] || nano_on[k] != b_on[k] || cfg_gen != b_gen[k] || pk != b_pv[k]) {
                // a new effect goes out at once; sliders (brightness, speed, colours) wait until they rest
                b_due[k] = fx != b_fx[k] || nano_on[k] != b_on[k] || pk != b_pv[k] ? tnow | 1 : (tnow + 300) | 1;
                b_fx[k] = fx; b_br[k] = br; b_on[k] = nano_on[k]; b_gen[k] = cfg_gen; b_pv[k] = pk;
            }
            if (nano_bake_wanted(k)) b_due[k] = tnow | 1;
            if (b_due[k] && nano_on[k] && (int)(tnow - b_due[k]) >= 0) {   // switched off: the driver turns the panels off
                static rgbf frames[NANO_MAX_FRAMES * NANO_MAX_PANELS];
                float step = 1; int nf = 0;
                b_due[k] = 0;
                if (nano_on_device(k) && nn[k] > 0 && pk) {
                    rgbf g = { 0, .6f, .24f };   // the same steady green as everywhere else
                    nf = 1; for (int i = 0; i < NANO_MAX_PANELS; i++) frames[i] = pk == 2 ? g : pvc;
                }
                else if (nano_on_device(k) && nn[k] > 0) {
                    int maxf = 720 / nn[k]; if (maxf > NANO_MAX_FRAMES) maxf = NANO_MAX_FRAMES; if (maxf < 4) maxf = 4;
                    EnterCriticalSection(&cs); nf = effects_bake(fx, &sc, DEV_NANO, ZONE_NANO0 + k, maxf, NANO_MAX_PANELS, frames, &step); LeaveCriticalSection(&cs);
                    for (int i = 0; i < nf * NANO_MAX_PANELS; i++) frames[i] = scalec(frames[i], br);
                }
                nano_upload(k, frames, nf, nn[k], step);
            }
        }
        for (int k = 0; k < EXT_SLOTS; k++) if (en[k]) ext_submit(k, ext[k], en[k]);
        // Lian Li wireless fans take some 2 frames a second over the air: they get the effect as a loop and play it
        // themselves, baked anew when what they show changed (as the panels above). A test, a preview, a calibration, a
        // fade and what follows something live go frame by frame
        for (int k = 0; k < EXT_SLOTS; k++) {
            static struct { LONG key, gen; int fx, n, live; float br; DWORD due; } lp[EXT_SLOTS];
            LONG key = en[k] > 0 && en[k] <= LOOP_LEDS ? ext_loop_slot(k) : 0;
            if (!key) { lp[k].key = 0; continue; }
            int z = ZONE_EXT0 + k, live = tz == z || iz == z || pv_has(pvm, z) || cm == 2 || (cm && cz == z) || xk < 1 || (off_at && (int)((DWORD)off_at - tk) < OFF_FADE_MS);
            DWORD tnow = GetTickCount();
            if (key != lp[k].key || live != lp[k].live || fx != lp[k].fx || en[k] != lp[k].n || br != lp[k].br || cfg_gen != lp[k].gen) {
                int now_ = key != lp[k].key || live != lp[k].live || fx != lp[k].fx;   // sliders wait until they rest
                lp[k].key = key; lp[k].live = live; lp[k].fx = fx; lp[k].n = en[k]; lp[k].br = br; lp[k].gen = cfg_gen;
                lp[k].due = live ? 0 : (now_ ? tnow : tnow + 300) | 1;
                if (now_) ext_loop(k, NULL, 0, 0, 0);
            }
            if (!lp[k].due || (int)(tnow - lp[k].due) < 0) continue;
            static rgbf frames[LOOP_MAX * LOOP_LEDS]; float secs = 0;
            lp[k].due = 0;
            EnterCriticalSection(&cs); int nf = effects_loop(fx, &sc, DEV_EXT, z, LOOP_MAX, en[k], frames, &secs); LeaveCriticalSection(&cs);
            for (int i = 0; i < nf * en[k]; i++) frames[i] = scalec(frames[i], br);
            ext_loop(k, frames, en[k], nf, secs);
        }

        // "animating" = any LED of the scene changed (not only the PC hardware: a setup may be LAN lights only)
        // (compared at 8 bits: slow fades that don't move a single LED step still let the loop idle)
        static BYTE prev8[MAX_LEDS * 3]; static int prev_count;
        int changed = sc.count != prev_count;
        for (int i = 0; i < sc.count; i++) {
            BYTE q[3] = { (BYTE)(clampf(out[i].r, 0, 1) * 255 + .5f), (BYTE)(clampf(out[i].g, 0, 1) * 255 + .5f), (BYTE)(clampf(out[i].b, 0, 1) * 255 + .5f) };
            if (memcmp(prev8 + i * 3, q, 3)) { memcpy(prev8 + i * 3, q, 3); changed = 1; }
        }
        prev_count = sc.count;
        if (have_msi && !msi_own) changed |= msi_send(gpu, gn, &board) == 1;
        if (have_ene) {
            EnterCriticalSection(&cs);
            if (memcmp(ram_buf, ram, sizeof(ram)) != 0) { memcpy(ram_buf, ram, sizeof(ram)); changed = 1; }
            memcpy(ram_n, rn, sizeof(rn));
            LeaveCriticalSection(&cs);
            SetEvent(ram_event);
        }

        {
            static LONGLONG w0, wsum, wmax; static int wf, wc;
            LARGE_INTEGER e; QueryPerformanceCounter(&e);
            LONGLONG us = (e.QuadPart - now.QuadPart) * 1000000 / fq.QuadPart;
            if (!wf) w0 = now.QuadPart;
            wf++; wc += changed != 0; wsum += us; if (us > wmax) wmax = us;
            LONGLONG span = e.QuadPart - w0;
            if (span >= 2 * fq.QuadPart) {
                InterlockedExchange(&perf_fps10, (LONG)(wf * 10LL * fq.QuadPart / span)); InterlockedExchange(&perf_chg10, (LONG)(wc * 10LL * fq.QuadPart / span));
                InterlockedExchange(&perf_avg_us, (LONG)(wsum / wf)); InterlockedExchange(&perf_max_us, (LONG)wmax);
                wf = wc = 0; wsum = wmax = 0;
            }
        }
        // adaptive pacing: full fps while animating, 5 Hz while the picture is static
        idle_frames = changed || xf_at ? 0 : idle_frames + 1;   // (a profile blend runs at full fps)
        LONGLONG ms = idle_frames > 10 ? 200 : 1000 / fps;
        LARGE_INTEGER due; due.QuadPart = -ms * 10000;
        SetWaitableTimer(timer, &due, 0, NULL, NULL, FALSE);
        WaitForSingleObject(timer, INFINITE);
    }
    CloseHandle(timer);
    return 0;
}

// ---- tray / UI
static int profile_exists(int id);

// a user's name for the tray: at most 40 characters and "…" (a surrogate pair kept whole); in a menu & is shown as &
static void short_name(const char *s, wchar_t *out, int cap, int menu) {
    wchar_t w[256];
    if (!MultiByteToWideChar(CP_UTF8, 0, s, -1, w, 256)) w[0] = 0;
    int n = (int)wcslen(w), o = 0;
    if (n > 40) { n = IS_HIGH_SURROGATE(w[38]) ? 38 : 39; w[n++] = 0x2026; }
    for (int i = 0; i < n && o < cap - 2; i++) { if (menu && w[i] == L'&') out[o++] = L'&'; out[o++] = w[i]; }
    out[o] = 0;
}

// a device on and meant to be lit that does not answer (not while it waits for its app, Pro or the PC's sleep)
static int dev_unreachable(int f) { return f >= 0 && (f & 1) && !(f & 2) && (f & 8) && !(f & (4 | 16 | 64)) && !((f & 32) && pro_off) && !sleeping; }

// the tray tip: the profile, the brightness, what shows, and a problem once confirmed; Windows keeps 127 characters
static void update_tip(void) {
    wchar_t t[512], nm[96] = L"", prof[160] = L"", bad[160] = L"";
    int pid = cfg_geti("general", "profile", 0), ft = fans_trouble(), down = 0;
    char sec[24], one[64] = "";
    snprintf(sec, sizeof(sec), "profile.%d", pid);
    if (pid && profile_exists(pid)) { short_name(cfg_get(sec, "name", ""), nm, 96, 0); swprintf(prof, 160, L"%s: %s · ", TR(L"Profile", L"Профиль", L"Profil"), nm); }
    for (int k = 0; !ft && k < ext_count(); k++) { char d[64]; if (dev_unreachable(ext_slot_menu(k, d, sizeof(d))) && !down++) strcpy_s(one, sizeof(one), d); }
    if (ft == 2) wcscpy_s(bad, 160, TR(L"Cooling: a fan on its emergency speed", L"Охлаждение: вентилятор на аварийной скорости", L"Refroidissement : un ventilateur en vitesse de secours"));
    else if (ft == 1) wcscpy_s(bad, 160, TR(L"Cooling: no word from the QUADRO", L"Охлаждение: нет связи с QUADRO", L"Refroidissement : le QUADRO ne répond pas"));
    else if (down == 1) { short_name(one, nm, 96, 0); swprintf(bad, 160, TR(L"Not reachable: %s", L"Нет связи: %s", L"Injoignable : %s"), nm); }
    else if (down) swprintf(bad, 160, TR(L"%d devices not reachable", L"Нет связи с устройствами: %d", L"%d appareils injoignables"), down);
    swprintf(t, 512, L"haku control\n%s%s: %d%%\n%s%s%s", prof, TR(L"Brightness", L"Яркость", L"Luminosité"), (int)(brightness * 100 + 0.5f),
             cur_effect == effect_index("off") ? TR(L"Lighting off", L"Подсветка выключена", L"Éclairage éteint") : effect_title(cur_effect), *bad ? L"\n" : L"", bad);
    int n = (int)wcslen(t);
    if (n > 127) { n = IS_HIGH_SURROGATE(t[126]) ? 126 : 127; t[n] = 0; }
    if (!wcscmp(t, nid.szTip)) return;   // (refreshed every 3 s: only a change reaches the shell)
    wcscpy_s(nid.szTip, 128, t);
    nid.uFlags = NIF_TIP;
    Shell_NotifyIconW(NIM_MODIFY, &nid);
}

static void set_effect(int fx) {
    pv_stop("effect changed");   // changed by hand (or by a profile): a late "back" or "keep" then changes nothing
    EnterCriticalSection(&cs);
    int went_off = fx != cur_effect && fx == effect_index("off");
    if (went_off) prev_effect = cur_effect;
    cur_effect = fx; effects_reset();
    LeaveCriticalSection(&cs);
    if (went_off) { cfg_set("general", "prev", g_effects[prev_effect].id); cfg_set("general", "prev_preset", cfg_get("general", "preset", "")); }
    if (cfg_get("general", "preset", NULL)) cfg_set("general", "preset", "");   // a preset is no longer what shows
    cfg_set_and_save("general", "effect", g_effects[fx].id);
    update_tip();
    ui_refresh();
}

static void set_brightness_ex(float b, int save_now) {
    pv_stop("brightness changed");
    b = clampf(b, 0.05f, 1);
    EnterCriticalSection(&cs); brightness = b; LeaveCriticalSection(&cs);
    char v[16]; snprintf(v, sizeof(v), "%d", (int)(b * 100 + 0.5f));
    cfg_set("general", "brightness", v);
    if (save_now) cfg_save_if_dirty();
    update_tip();
}

static void set_brightness(float b) { rules_manual(); set_brightness_ex(b, 1); ui_refresh(); }

// ---- presets: the whole look saved under a name, [preset.N] (N = 1..PRESET_MAX):
//   name, effect, palette, speed        the effect and its colours / speed
//   brightness                          optional: the overall brightness
//   zones=1, sync, z.<zone>.<key>       optional: every device's own colours (mode, palette, kelvin, brightness,
//                                       effect of each [zone.*]); applying clears what other zones had
// [general] preset=N marks the one showing; changing the effect or its colours clears it.
static const char *const ZONE_KEYS[] = { "mode", "palette", "kelvin", "brightness", "effect" };

// Values the settings window hands over: text only when it looks like one (a "#RRGGBB, ..." list, a number)
static int palette_ok(const char *s) {
    if (!s || !*s) return 0;
    for (const char *p = s; *p; p++) if (!strchr("#0123456789abcdefABCDEF, ", *p)) return 0;
    return strchr(s, '#') != NULL;
}

// effect / palette / speed: the preset's look, "" = the current one; brightness: "" = none kept, "cur" = the
// current one, else 5..100. zones: "1" takes every device's own colours as they are now, "keep" leaves the ones
// saved before, anything else drops them. fx_cur: the effect's settings as they are now even over an edited preset of
// the same effect (the constructor saves what is on screen). fxkv (nfx key, value pairs, nfx -1: none): the effect's
// settings given, a constructor's draft not applied. Returns the preset's number (0: all PRESET_MAX are taken,
// -1: the settings file is full, nothing changed). *written: 1 on disk, 0 only in memory (the write failed: it goes with
// the next write that goes through, Retry is save_retry; the number stays the same).
int app_preset_save(int id, const char *name, const char *effect, const char *palette, const char *speed,
                    const char *bri, const char *zones, int fx_cur, const char *const *fxkv, int nfx, int *written) {
    char sec[24];
    if (id <= 0 || id > PRESET_MAX) {   // a new one: the first free number
        id = 0;
        for (int i = 1; i <= PRESET_MAX && !id; i++) { snprintf(sec, sizeof(sec), "preset.%d", i); if (!cfg_get(sec, "effect", NULL)) id = i; }
        if (!id) return 0;
    }
    snprintf(sec, sizeof(sec), "preset.%d", id);
    char nm[80]; snprintf(nm, sizeof(nm), "%s", name && *name ? name : cfg_get(sec, "name", ""));
    cfg_clean_name(nm);
    if (!nm[0]) snprintf(nm, sizeof(nm), "Preset %d", id);
    int keep = zones && !_stricmp(zones, "keep") && cfg_geti(sec, "zones", 0), take = zones && !strcmp(zones, "1");
    static cfg_item kept[512];
    int nkept = cfg_items(sec, kept, 512);
    const char *eff = effect && *effect ? g_effects[effect_index(effect)].id : g_effects[cur_effect].id;
    // the effect's own settings: an edited preset of the same effect keeps its own, anything else takes the current ones
    int fx_kept = nfx < 0 && !fx_cur && !_stricmp(cfg_get(sec, "effect", ""), eff) && cfg_geti(sec, "fx", 0);
    cfg_group_begin();   // the old preset goes only when the new one fits whole
    cfg_remove_section(sec);
    cfg_set(sec, "name", nm);
    cfg_set(sec, "effect", eff);
    const char *pal = palette_ok(palette) ? palette : cfg_get(eff, "palette", cfg_get("general", "palette", ""));
    if (*pal) cfg_set(sec, "palette", pal);
    char sp[8];
    if (speed && atoi(speed) >= 1 && atoi(speed) <= 10) snprintf(sp, sizeof(sp), "%d", atoi(speed));
    else snprintf(sp, sizeof(sp), "%s", cfg_get(eff, "speed", cfg_get("general", "speed", "5")));
    cfg_set(sec, "speed", sp);
    int with_bri = bri && *bri;
    if (with_bri) {
        char b[8]; int v = atoi(bri);
        if (!_stricmp(bri, "cur") || v < 5 || v > 100) snprintf(b, sizeof(b), "%s", cfg_get("general", "brightness", "100"));
        else snprintf(b, sizeof(b), "%d", v);
        cfg_set(sec, "brightness", b);
    }
    cfg_set(sec, "fx", "1");   // marks a preset that carries the effect's settings (older ones leave them alone)
    if (fx_kept) {
        for (int i = 0; i < nkept; i++) if (!_strnicmp(kept[i].key, "fx.", 3)) cfg_set(sec, kept[i].key, kept[i].val);
    } else if (nfx >= 0) {
        for (int i = 0; i < nfx; i++) {
            if (!fxkv[2 * i + 1][0]) continue;
            char key[80]; snprintf(key, sizeof(key), "fx.%s", fxkv[2 * i]);
            cfg_set(sec, key, fxkv[2 * i + 1]);
        }
    } else {
        static cfg_item cur[128];
        int nc = cfg_items(eff, cur, 128);
        for (int i = 0; i < nc; i++) {
            if (!cur[i].val[0] || !_stricmp(cur[i].key, "palette") || !_stricmp(cur[i].key, "speed")) continue;
            char key[80]; snprintf(key, sizeof(key), "fx.%s", cur[i].key);
            cfg_set(sec, key, cur[i].val);
        }
    }
    int with_zones = take || keep;
    if (keep) {
        for (int i = 0; i < nkept; i++)
            if (!_strnicmp(kept[i].key, "z.", 2) || !_stricmp(kept[i].key, "zones") || !_stricmp(kept[i].key, "sync")) cfg_set(sec, kept[i].key, kept[i].val);
    } else if (take) {
        cfg_set(sec, "zones", "1");
        cfg_set(sec, "sync", cfg_get("general", "sync", "1"));
        char zs[64][64]; int nz = cfg_sections("zone.", zs, 64);
        for (int z = 0; z < nz; z++)
            for (int k = 0; k < (int)(sizeof(ZONE_KEYS) / sizeof(ZONE_KEYS[0])); k++) {
                const char *v = cfg_get(zs[z], ZONE_KEYS[k], "");
                if (!*v) continue;
                char key[96]; snprintf(key, sizeof(key), "z.%s.%s", zs[z], ZONE_KEYS[k]);
                cfg_set(sec, key, v);
            }
    }
    if (!cfg_group_end()) { logf_("preset %d not saved: the settings file is full, nothing changed", id); return -1; }
    int w = cfg_save_if_dirty();
    if (written) *written = w;
    logf_("preset %d %s: %s (%s)%s%s", id, w ? "saved" : "made, but NOT written to disk (kept in memory until a write goes through)",
          nm, eff, with_bri ? ", brightness" : "", with_zones ? ", device colours" : "");
    return id;
}

void app_preset_apply(int id) {
    pv_stop("preset applied");
    char sec[24]; snprintf(sec, sizeof(sec), "preset.%d", id);
    const char *eff = cfg_get(sec, "effect", NULL);
    if (!eff) return;
    int fx = effect_index(eff);
    char e[32]; snprintf(e, sizeof(e), "%s", g_effects[fx].id);
    cfg_group_begin();   // the preset goes on whole or not at all: never half its settings over the current ones
    const char *pal = cfg_get(sec, "palette", "");
    if (*pal) cfg_set(e, "palette", pal);
    const char *sp = cfg_get(sec, "speed", "");
    if (*sp) cfg_set(e, "speed", sp);
    static cfg_item it[512];
    int n = cfg_items(sec, it, 512);
    if (cfg_geti(sec, "fx", 0)) {   // the effect's settings as saved: the others back to their defaults
        static cfg_item cur[128];
        int nc = cfg_items(e, cur, 128);
        for (int i = 0; i < nc; i++) if (_stricmp(cur[i].key, "palette") && _stricmp(cur[i].key, "speed")) cfg_set(e, cur[i].key, "");
        for (int i = 0; i < n; i++) if (!_strnicmp(it[i].key, "fx.", 3)) cfg_set(e, it[i].key + 3, it[i].val);
    }
    if (cfg_geti(sec, "zones", 0)) {
        char zs[64][64]; int nz = cfg_sections("zone.", zs, 64);
        for (int z = 0; z < nz; z++)
            for (int k = 0; k < (int)(sizeof(ZONE_KEYS) / sizeof(ZONE_KEYS[0])); k++)
                if (cfg_get(zs[z], ZONE_KEYS[k], NULL)) cfg_set(zs[z], ZONE_KEYS[k], "");
        for (int i = 0; i < n; i++) {
            if (_strnicmp(it[i].key, "z.", 2)) continue;
            char zone[64]; snprintf(zone, sizeof(zone), "%s", it[i].key + 2);
            char *dot = strrchr(zone, '.');
            if (!dot) continue;
            *dot = 0;
            cfg_set(zone, dot + 1, it[i].val);
        }
        cfg_set("general", "sync", cfg_get(sec, "sync", "1"));
    }
    if (!cfg_group_end()) { logf_("preset %d not applied: the settings file is full, nothing changed", id); ui_refresh_state(); return; }
    const char *br = cfg_get(sec, "brightness", "");
    if (*br) set_brightness_ex((float)atof(br) / 100.0f, 0);
    app_config_changed(0);
    set_effect(fx);
    char v[8]; snprintf(v, sizeof(v), "%d", id);
    cfg_set_and_save("general", "preset", v);
    ui_refresh_state();
    logf_("preset %d: %s", id, cfg_get(sec, "name", ""));
}

// a copy of a preset under the first free number: every key as it is (the effect's settings, a constructor's layers,
// the devices' own colours), a new name; not applied. Returns the new number (0: no such preset, or all are taken;
// -1: the settings file is full, nothing changed). *written as in app_preset_save
int app_preset_copy(int src, const char *name, int *written) {
    char from[24], sec[24];
    snprintf(from, sizeof(from), "preset.%d", src);
    if (src <= 0 || src > PRESET_MAX || !cfg_get(from, "effect", NULL)) return 0;
    int id = 0;
    for (int i = 1; i <= PRESET_MAX && !id; i++) { snprintf(sec, sizeof(sec), "preset.%d", i); if (!cfg_get(sec, "effect", NULL)) id = i; }
    if (!id) return 0;
    static cfg_item it[512];
    int n = cfg_items(from, it, 512);
    char nm[80]; snprintf(nm, sizeof(nm), "%s", name && *name ? name : cfg_get(from, "name", ""));
    cfg_clean_name(nm);
    if (!nm[0]) snprintf(nm, sizeof(nm), "Preset %d", id);
    cfg_group_begin();   // a copy cut short would be a preset missing some of its settings
    for (int i = 0; i < n; i++) cfg_set(sec, it[i].key, it[i].val);
    cfg_set(sec, "name", nm);
    if (!cfg_group_end()) { logf_("preset %d not copied: the settings file is full, nothing changed", src); return -1; }
    int w = cfg_save_if_dirty();
    if (written) *written = w;
    logf_(w ? "preset %d copied to %d" : "preset %d copied to %d, but NOT written to disk (kept in memory until a write goes through)", src, id);
    return id;
}

void app_preset_delete(int id) {
    char sec[24]; snprintf(sec, sizeof(sec), "preset.%d", id);
    cfg_remove_section(sec);
    if (cfg_geti("general", "preset", 0) == id) cfg_set("general", "preset", "");
    cfg_save_if_dirty();
}

// ---- profiles: a whole setup kept for one scenario (a game, work, a film, the night): the effect and its colours,
// every device's own colours, which devices are on, the brightness, and the preview's layout (its groups, what it
// hides). [profile.N] (N = 1..PROFILE_MAX) holds its name and hotkey, the setup itself is in profiles\N.ini
// (sections and keys as in settings.ini). [general] profile=N is the one in use: its setup IS the live settings,
// written to its file when another profile takes over; a new profile takes them as they are.
static int is_effect_section(const char *s) {
    for (int i = 0; i < g_effect_count; i++) if (!_stricmp(s, g_effects[i].id)) return 1;
    return 0;
}

// does [sec] key belong to a profile's setup
static int profile_key(const char *sec, const char *key) {
    if (!_stricmp(sec, "general")) return !_stricmp(key, "effect") || !_stricmp(key, "brightness") || !_stricmp(key, "sync") || !_stricmp(key, "preset");
    if (!_stricmp(sec, "layout")) { size_t n = strlen(key); return n > 8 && !_stricmp(key + n - 8, "_enabled"); }
    if (!_stricmp(sec, "ui")) return !_stricmp(key, "hero_hide");
    if (!_strnicmp(sec, "dev.", 4)) return !_stricmp(key, "enabled") || !_stricmp(key, "screen") || !_stricmp(key, "clock") || !_stricmp(key, "live");
    if (!_strnicmp(sec, "group.", 6)) return 1;
    if (!_strnicmp(sec, "zone.", 5)) {
        for (int k = 0; k < (int)(sizeof(ZONE_KEYS) / sizeof(ZONE_KEYS[0])); k++) if (!_stricmp(key, ZONE_KEYS[k])) return 1;
        return 0;
    }
    return is_effect_section(sec);
}

static int profile_exists(int id) { return prof_exists(id); }

// why the profile in use came on: 1 chosen by hand, 2 its time, 3 its program runs (0: not known, e.g. since the app started)
static int prof_why;

static void profile_apply(int id, int why) {
    if (!profile_exists(id)) return;
    pv_stop("profile applied");
    InterlockedExchange(&xfade_req, 1);   // before the new setup reaches the render thread, so it blends from the old one
    if (!prof_switch(id)) { ui_refresh_state(); return; }   // nothing changed: the one in use keeps its setup (why: prof_json)
    prof_why = why;
    char pre[16]; snprintf(pre, sizeof(pre), "%s", cfg_get("general", "preset", ""));
    int fx = effect_index(cfg_get("general", "effect", "flow"));
    set_brightness_ex(clampf(cfg_getf("general", "brightness", 100) / 100.0f, 0.05f, 1), 0);
    app_config_changed(1);
    ext_reload();
    set_effect(fx);
    cfg_set("general", "preset", pre);   // (set_effect clears it)
    prof_saved(id);
    ui_refresh_state();
    char sec[24]; snprintf(sec, sizeof(sec), "profile.%d", id);
    logf_("profile %d: %s", id, cfg_get(sec, "name", ""));
}

// ---- profiles switched by programs: [profile.N] apps = exe names, comma-separated. While one of them runs, its
// profile is in use (the lowest number wins); once none runs, the profile used before comes back. A profile chosen by
// hand while that program runs is kept until the program has closed (auto_skip).
static int auto_on, auto_prev, auto_prev_why, auto_skip;

static int auto_match(void) {
    char apps[PROFILE_MAX + 1][256]; int any = 0;
    for (int id = 1; id <= PROFILE_MAX; id++) {
        char sec[24]; snprintf(sec, sizeof(sec), "profile.%d", id);
        snprintf(apps[id], sizeof(apps[id]), "%s", profile_exists(id) ? cfg_get(sec, "apps", "") : "");
        any |= apps[id][0] != 0;
    }
    if (!any) return 0;
    HANDLE snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
    if (snap == INVALID_HANDLE_VALUE) return 0;
    int best = 0;
    PROCESSENTRY32W pe = { sizeof(pe) };
    for (BOOL ok = Process32FirstW(snap, &pe); ok; ok = Process32NextW(snap, &pe)) {
        char exe[MAX_PATH * 3];
        if (!WideCharToMultiByte(CP_UTF8, 0, pe.szExeFile, -1, exe, sizeof(exe), NULL, NULL)) continue;
        for (int id = 1; id <= PROFILE_MAX && (!best || id < best); id++) {
            for (const char *p = apps[id]; *p; ) {
                while (*p == ',' || *p == ' ') p++;
                const char *e = p; while (*e && *e != ',') e++;
                const char *t = e; while (t > p && t[-1] == ' ') t--;
                if (t > p && (size_t)(t - p) == strlen(exe) && !_strnicmp(p, exe, t - p)) { best = id; break; }
                p = e;
            }
        }
    }
    CloseHandle(snap);
    return best;
}

static void auto_tick(void) {
    int m = auto_match(), cur = cfg_geti("general", "profile", 0);
    if (!m) {
        if (auto_on && cur == auto_on && auto_prev != auto_on && profile_exists(auto_prev)) {
            logf_("auto profile: its program closed, back to %d", auto_prev);
            profile_apply(auto_prev, auto_prev_why);
        }
        auto_on = auto_skip = 0;
        return;
    }
    if (m == auto_on || m == auto_skip) return;
    if (!auto_on) { auto_prev = cur; auto_prev_why = prof_why; }
    auto_on = m;
    if (m != cur) { logf_("auto profile: %d, its program runs", m); profile_apply(m, 3); }
}

// chosen by hand (window, tray, hotkey, phone) or by the clock: wins over a program's profile until that program closes
static void profile_pick(int id, int why) {
    rules_manual();
    if (auto_on) { auto_skip = auto_on; auto_on = 0; }
    profile_apply(id, why);
}
void app_profile_apply(int id) { profile_pick(id, 1); }
// a scenario's steps (pro\rules.c): not a choice by hand, so the scenarios holding are not told to wait
void app_rule_profile(int id, int why) { profile_apply(id, why); }
void app_rule_bright(float b, int save) { set_brightness_ex(b, save); ui_refresh(); }
int  app_prof_why(void) { return prof_why; }
void app_rules_now(void) { if (rules_tick(1)) SetTimer(hwnd, RULES_TIMER, 200, NULL); }

// [general] auto_pause = 1: no profile comes on by itself (programs, clock) until it is cleared
static int auto_paused(void) { return cfg_geti("general", "auto_pause", 0) != 0; }

// ---- profiles by the clock: [profile.N] at = HH:MM, on the days in days= (1 Monday .. 7 Sunday; none: every day),
// unless at_off = 1. At that minute it comes on as if chosen by hand; two at the same minute: the lowest number wins.
// (a minute the PC slept through or the app wasn't running is skipped, not caught up)
static void sched_tick(void) {
    static int last = -1;
    SYSTEMTIME t; GetLocalTime(&t);
    int now = t.wHour * 60 + t.wMinute, was = last;
    if (now == last) return;
    last = now;
    if (was < 0 || auto_paused()) return;   // the minute the app starts in doesn't count: it would undo the profile it starts with
    char day = (char)('0' + (t.wDayOfWeek ? t.wDayOfWeek : 7));
    for (int id = 1; id <= PROFILE_MAX; id++) {
        char sec[24]; snprintf(sec, sizeof(sec), "profile.%d", id);
        int h, m; const char *days = cfg_get(sec, "days", "");
        if (profile_exists(id) && !cfg_geti(sec, "at_off", 0) && (!*days || strchr(days, day)) &&
            sscanf(cfg_get(sec, "at", ""), "%d:%d", &h, &m) == 2 && h * 60 + m == now) {
            if (cfg_geti("general", "profile", 0) != id) { logf_("profile %d: its time, %02d:%02d", id, h, m); profile_pick(id, 2); }
            return;
        }
    }
}
// a profile's programs changed: one already running switches to its profile now, even after a choice by hand
void app_auto_recheck(void) {
    if (auto_on && auto_on != cfg_geti("general", "profile", 0)) auto_on = 0;
    auto_skip = 0;
    auto_tick();
}

// see prof_save, prof_dup and prof_delete in profile.c (the file first, the name after; errors in prof_json)
int app_profile_save(int id, const char *name) {
    int r = prof_save(id, name);
    if (r) { prof_why = 1; PostMessageW(hwnd, WM_REHOTKEY, 0, 0); }
    return r;
}
int app_profile_dup(int src, const char *name) { return prof_dup(src, name); }
void app_profile_delete(int id) {
    if (cfg_geti("general", "profile", 0) == id) prof_why = 0;
    rules_profile_gone(id);   // first: prof_delete saves, and a scenario must not keep the number a new profile gets
    prof_delete(id);
    PostMessageW(hwnd, WM_REHOTKEY, 0, 0);
}

int app_profiles_flush(void) {
    int cur = cfg_geti("general", "profile", 0);
    if (profile_exists(cur) && !prof_write(cur)) { logf_("profile %d: its file can't be written", cur); return 0; }
    return 1;
}

void app_reload_all(void) {
    InterlockedExchange(&need_reload, 1);   // the render thread: effect, brightness, layout
    app_config_changed(1);
    ext_reload();
    remote_apply();
    mqtt_apply();
    voice_apply();
    PostMessageW(hwnd, WM_REHOTKEY, 0, 0);
    ui_refresh_state();
}

// the next profile after the one in use (hotkey)
static void profile_next(void) {
    int cur = cfg_geti("general", "profile", 0);
    for (int k = 1; k <= PROFILE_MAX; k++) {
        int id = (cur + k - 1) % PROFILE_MAX + 1;
        if (profile_exists(id)) { if (id != cur) app_profile_apply(id); return; }
    }
}

// ---- interface for the settings window (ui_web.cpp); all called on the UI thread
void  app_set_effect(int fx) { set_effect(fx); }
// a pick from the page or the tray goes first in [general] fx_recent (the tray lists those first); "off" and unknown ids are not kept
void  app_fx_recent(const char *id) {
    int fx = effect_index(id);
    if (fx != effect_index("off") && !_stricmp(g_effects[fx].id, id)) cfg_list_front("general", "fx_recent", g_effects[fx].id, 5);
}
void  app_set_brightness(float b, int save_now) { rules_manual(); set_brightness_ex(b, save_now); }
void  app_config_changed(int layout) {
    InterlockedIncrement(&cfg_gen);
    EnterCriticalSection(&cs); effects_reset(); LeaveCriticalSection(&cs);
    if (layout) build_scene();
}

static int effect_off_index(void) { return effect_index("off"); }

// OpenRGB's memory (1) while the ENE sticks are driven here, an MSI board (0) while Mystic Light is
int app_hw_own(int orgb_type, const char *name) {
    char n[96]; snprintf(n, sizeof(n), "%s", name ? name : ""); _strlwr_s(n, sizeof(n));
    return (orgb_type == 1 && have_ene && ene_count() > 0) || (orgb_type == 0 && have_msi && (strstr(n, "msi") || strstr(n, "mystic")));
}

// All of the PC's lighting given back to its own programs (own = 1), or taken again (0): the board, the memory and
// the PC's devices (OpenRGB, USB, the makers' apps); the lights on the network are not the PC's
void app_pc_own(int own) {
    const char *v = own ? "1" : "0";
    cfg_set("devices", "msi_own", v); cfg_set("devices", "ene_own", v);
    for (int k = 0; k < ext_count(); k++) {
        char sec[16]; snprintf(sec, sizeof(sec), "dev.%d", ext_slot_id(k));
        const char *kind = cfg_get(sec, "kind", "");
        if (*kind && !pro_kind(kind)) cfg_set(sec, "own", v);
    }
    cfg_save_if_dirty();
    InterlockedExchange(&need_own, 1);
    ext_reload();
    logf_("the PC's lighting: %s", own ? "given back to its own programs" : "lit by haku");
    ui_refresh();
}

// what of the PC haku could light (n), and how much of it has its own lighting (own)
static void pc_own_count(int *n, int *own) {
    *n = *own = 0;
    if (have_msi) { (*n)++; *own += msi_own != 0; }
    if (have_ene && ene_count() > 0) { (*n)++; *own += ram_own != 0; }
    for (int k = 0; k < ext_count(); k++) {
        char sec[16]; snprintf(sec, sizeof(sec), "dev.%d", ext_slot_id(k));
        const char *kind = cfg_get(sec, "kind", "");
        if (!*kind || pro_kind(kind)) continue;
        (*n)++; *own += cfg_geti(sec, "own", 0) != 0;
    }
}

// for the Discord status: how many devices haku is lighting now
static void discord_now(void) {
    int n = have_ene && ene_count() > 0 && ram_on && !ram_own;
    n += have_msi && gpu_on && !msi_own;
    if (!pro_off) {
        if (lights_on) for (int i = 0; i < lights_count(); i++) n += lights_is_online(i) != 0;
        for (int k = 0; k < NANO_MAX; k++) n += nano_present(k) && nano_on[k];
    }
    for (int k = 0; k < ext_count(); k++) {
        char nm[64]; int f = ext_slot_menu(k, nm, sizeof(nm));
        n += f >= 0 && (f & 3) == 3 && !(f & (4 | 16 | 64)) && !((f & 32) && pro_off);
    }
    char fx[128]; WideCharToMultiByte(CP_UTF8, 0, effect_title(cur_effect), -1, fx, sizeof(fx), NULL, NULL);
    discord_tick(cur_effect == effect_off_index() ? NULL : fx, n);
}

// 1: everything of the PC that haku could light has its own lighting
int app_pc_own_now(void) { int n, own; pc_own_count(&n, &own); return n && own == n; }

void app_toggle_device(const char *key) {
    cfg_set_and_save("layout", key, cfg_geti("layout", key, 1) ? "0" : "1");
    build_scene();
    EnterCriticalSection(&cs); effects_reset(); LeaveCriticalSection(&cs);
    ui_refresh();
}

// ---- window API (ui_web.cpp)
static void open_in_editor(const wchar_t *file);
static HICON make_icon(void);
static int jesc(char *out, int cap, const char *s) {
    int n = 0;
    for (; *s && n < cap - 8; s++) {
        unsigned char c = (unsigned char)*s;
        if (c == '"' || c == '\\') { out[n++] = '\\'; out[n++] = (char)c; }
        else if (c < 0x20) n = jcat(out, cap, n, "\\u%04x", c);
        else out[n++] = (char)c;
    }
    out[n] = 0;
    return n;
}

static int pawnio_installed(void) {
    wchar_t p[MAX_PATH]; ExpandEnvironmentStringsW(L"%ProgramFiles%\\PawnIO\\PawnIOLib.dll", p, MAX_PATH);
    return GetFileAttributesW(p) != INVALID_FILE_ATTRIBUTES;
}

// PawnIO installed from the PC page (haku's setup does it too): its official setup from its GitHub release, checked
// against the SHA-256 below, run silently; then the memory is looked for again. Failing that, its site opens.
#define PAWNIO_URL  L"https://github.com/namazso/PawnIO.Setup/releases/download/2.2.0/PawnIO_setup.exe"
#define PAWNIO_SIZE 3410960LL
#define PAWNIO_SHA  "1f519a22e47187f70a1379a48ca604981c4fcf694f4e65b734aaa74a9fba3032"
static volatile LONG pawnio_busy;

static unsigned __stdcall pawnio_run(void *arg) {
    (void)arg;
    CoInitializeEx(NULL, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE);
    wchar_t d[MAX_PATH] = L"", f[MAX_PATH] = L"";
    char hex[65] = ""; DWORD code = 1;
    if (admin_tmp(L"haku-control-pawnio", d)) swprintf(f, MAX_PATH, L"%s\\PawnIO_setup.exe", d);   // checked, then run with admin rights
    if (f[0] && https_download(PAWNIO_URL, f, PAWNIO_SIZE, NULL) && sha256_hex(f, hex) && !strcmp(hex, PAWNIO_SHA)) {
        SHELLEXECUTEINFOW si = { sizeof(si) };   // "runas": no prompt when this app is elevated, as it usually is
        si.fMask = SEE_MASK_NOCLOSEPROCESS; si.lpVerb = L"runas"; si.lpFile = f; si.lpParameters = L"-install -silent"; si.nShow = SW_HIDE;
        if (ShellExecuteExW(&si) && si.hProcess) {
            WaitForSingleObject(si.hProcess, 120000); GetExitCodeProcess(si.hProcess, &code); CloseHandle(si.hProcess);
        }
    } else logf_("pawnio: the download failed or is not PawnIO 2.2.0's setup (sha256 %s)", hex);
    DeleteFileW(f); RemoveDirectoryW(d);
    int ok = pawnio_installed();
    logf_("pawnio: %s (setup ended with %lu)", ok ? "installed" : "not installed", code);
    if (ok) InterlockedExchange(&need_reinit, 1);   // the memory is looked for again
    else ShellExecuteW(NULL, L"open", L"https://pawnio.eu", NULL, NULL, SW_SHOWNORMAL);
    InterlockedExchange(&pawnio_busy, 0);
    ui_refresh();
    CoUninitialize();
    return 0;
}

static void pawnio_setup(void) {
    if (pawnio_installed() || InterlockedCompareExchange(&pawnio_busy, 1, 0)) return;
    HANDLE h = (HANDLE)_beginthreadex(NULL, 0, pawnio_run, NULL, 0, NULL);
    if (h) CloseHandle(h); else InterlockedExchange(&pawnio_busy, 0);
    ui_refresh();
}

volatile LONG g_state_rev;
static int status_body(char *out, int cap) {
    char gt[16] = "null", tz[32] = "";
    if (test_zone >= 0 && GetTickCount() - (DWORD)test_at < TEST_MS) zone_section(test_zone, tz, sizeof(tz));
    char pz[400] = ""; unsigned long long pm = pv_active(&pv, GetTickCount());
    for (int k = 0, m = 0; k < MAX_ZONES && m < (int)sizeof(pz) - 24; k++)
        if (pv_has(pm, k)) { if (m) pz[m++] = ','; zone_section(k, pz + m, (int)sizeof(pz) - m); m += (int)strlen(pz + m); }
    if (!isnan(last_sensors.gpu_temp)) snprintf(gt, sizeof(gt), "%d", (int)last_sensors.gpu_temp);
    int n = jcat(out, cap, 0, "\"effect\":\"%s\",\"brightness\":%d,\"msi\":%d,\"sticks\":%d,\"gpu_temp\":%s,\"hotspot\":%d,\"pawnio\":%d,\"msi_own\":%ld,\"ram_own\":%ld,\"ram_src\":[%ld,%ld],\"pc_own\":%d,\"off_in\":%d,\"prof_why\":%d,\"unsaved\":%d,\"rev\":%ld,\"test\":\"%s\",\"preview\":\"%s\",\"fx_audio\":%d,\"fx_temp\":%d,\"bulbs\":[",
                     g_effects[cur_effect].id, (int)(brightness * 100 + 0.5f), have_msi, have_ene ? ene_count() : 0, gt, hotspot_active(), pawnio_busy ? 2 : pawnio_installed(), msi_own, ram_own, ram_src & 3, ram_src >> 2 & 3, app_pc_own_now(),
                     off_at ? max(1, (int)((DWORD)off_at - GetTickCount()) / 1000) : 0, prof_why, cfg_unsaved(), g_state_rev, tz, pz, effects_audio_state(), effects_temp_state());
    for (int i = 0; i < lights_count() && n < cap - 700; i++) {
        // [bulb.<mac>] name: the user's own name, kept by MAC so two identical bulbs stay apart after a re-login reorders them
        char nk[40] = "", nm[200], an[200]; int q = 0;
        for (const char *m = lights_mac(i); *m && q < 30; m++) if (isalnum((unsigned char)*m)) { if (!q) q = snprintf(nk, sizeof(nk), "bulb."); nk[q++] = (char)tolower((unsigned char)*m); }
        nk[q] = 0;
        const char *own = nk[0] ? cfg_get(nk, "name", "") : "";
        jesc(nm, sizeof(nm), own[0] ? own : lights_name(i)); jesc(an, sizeof(an), lights_name(i));
        n = jcat(out, cap, n, "%s{\"name\":\"%s\",\"aname\":\"%s\",\"nk\":\"%s\",\"online\":%d,\"ip\":\"%s\"}", i ? "," : "", nm, an, nk, lights_is_online(i), lights_ip(i));
    }
    n = jcat(out, cap, n, "],\"nano\":");
    n += nano_json(out + n, cap - n);
    n = jcat(out, cap, n, ",\"ext\":");
    n += ext_json(out + n, cap - n);
    n = jcat(out, cap, n, ",\"pro\":");
    n += pro_json(out + n, cap - n);
    n = jcat(out, cap, n, ",\"ref\":");
    n += pro_ref_json(out + n, cap - n);
    n = jcat(out, cap, n, ",\"rules\":");
    n += rules_json(out + n, cap - n);
    n = jcat(out, cap, n, ",\"lcd\":");   // the live LCD values while a layout is drawn or its editor is open, else null
    n += lcd_json(out + n, cap - n);
    n = jcat(out, cap, n, ",\"prof\":");
    n += prof_json(out + n, cap - n);
    n = jcat(out, cap, n, ",\"cfg_full\":%d", cfg_dropped());   // changes refused since start: the settings file was full
    n = jcat(out, cap, n, ",\"backup\":");
    n += backup_json(out + n, cap - n);
    n = jcat(out, cap, n, ",\"fans\":");
    n += fans_json(out + n, cap - n);
    n = jcat(out, cap, n, ",\"ll\":");
    n += ll_json(out + n, cap - n);
    n = jcat(out, cap, n, ",\"link\":");
    n += link_json(out + n, cap - n);
    n = jcat(out, cap, n, ",\"cf\":");
    n += conflicts_json(out + n, cap - n);
    n = jcat(out, cap, n, ",\"mqtt\":");
    n += mqtt_json(out + n, cap - n);
    n = jcat(out, cap, n, ",\"discord\":%d", discord_state());
    n = jcat(out, cap, n, ",\"remote\":");
    n += remote_json(out + n, cap - n);
    n = jcat(out, cap, n, ",\"update\":");
    n += update_json(out + n, cap - n);
    n = jcat(out, cap, n, ",\"accounts\":");
    n += accounts_json(out + n, cap - n);
    n = jcat(out, cap, n, ",\"mood\":");
    n += mood_json(out + n, cap - n);
    n = jcat(out, cap, n, ",\"ollama\":");
    n += ollama_json(out + n, cap - n);
    n = jcat(out, cap, n, ",\"voice\":");
    n += voice_json(out + n, cap - n);
    n = jcat(out, cap, n, ",\"walls\":");
    n += walls_json(out + n, cap - n);
    n = jcat(out, cap, n, ",\"netchk\":");
    n += net_check_json(out + n, cap - n);
    n = jcat(out, cap, n, ",\"perf\":{\"fps10\":%ld,\"chg10\":%ld,\"avg_us\":%ld,\"max_us\":%ld,\"want\":%d}", perf_fps10, perf_chg10, perf_avg_us, perf_max_us, fps);
    n = jcat(out, cap, n, ",\"diag\":");
    n += diag_json(out + n, cap - n);
    n = jcat(out, cap, n, ",");
    n += orgb_json(out + n, cap - n);
    n = jcat(out, cap, n, ",");
    n += hw_scan_json(out + n, cap - n);
    n = jcat(out, cap, n, ",");
    n += screen_json(out + n, cap - n);
    return n;
}

int app_status_json(char *out, int cap) {
    int n = jcat(out, cap, 0, "{\"type\":\"status\",");
    n += status_body(out + n, cap - n);
    n = jcat(out, cap, n, "}");
    return n;
}

int app_state_json(char *out, int cap) {
    int n = jcat(out, cap, 0, "{\"type\":\"state\",\"autostart\":%d,\"effects\":[", app_autostart(-1));
    for (int i = 0; i < g_effect_count; i++) {
        char t[128]; WideCharToMultiByte(CP_UTF8, 0, effect_title(i), -1, t, sizeof(t), NULL, NULL);
        n = jcat(out, cap, n, "%s{\"id\":\"%s\",\"title\":\"%s\"}", i ? "," : "", g_effects[i].id, t);
    }
    n = jcat(out, cap, n, "],");
    n += status_body(out + n, cap - n);
    n = jcat(out, cap, n, ",\"cfg\":");
    n += cfg_json(out + n, cap - n);
    n = jcat(out, cap, n, "}");
    return n;
}

// The tray panel's view (ui_tray.cpp): what the tray menu shows, as one small JSON. Its commands go through ui_dispatch.
// Device states: on, off (the user's switch), own (given back to its own app), busy (held by another app or device),
// pro (needs Pro), nosup (haku cannot light it), offline (a try failed), connecting.
static int jesc_w(char *out, int cap, const wchar_t *w) {
    char u[512]; WideCharToMultiByte(CP_UTF8, 0, w, -1, u, sizeof(u), NULL, NULL);
    return jesc(out, cap, u);
}
int app_tray_json(char *out, int cap) {
    char a[512], b[256], sec[24];
    int off = effect_off_index(), n, lang = app_lang();
    const char *mo = cfg_get("general", "ui_motion", "sys");
    jesc(a, sizeof(a), cfg_get("general", "theme", "dark")); jesc(b, sizeof(b), cfg_get("general", "unlocked", ""));
    n = jcat(out, cap, 0, "{\"type\":\"tray\",\"lang\":\"%s\",\"theme\":\"%s\",\"unlocked\":\"%s\",\"motion\":\"%s\",\"pro_off\":%d,"
                 "\"fx\":\"%s\",\"off\":\"%s\",\"bri\":%d,", lang == 1 ? "ru" : lang == 2 ? "fr" : "en", a, b,
                 !strcmp(mo, "1") || !strcmp(mo, "0") ? mo : "sys", pro_off, g_effects[cur_effect].id, g_effects[off].id, (int)(brightness * 100 + 0.5f));
    // the tray's own lists: favourite and recent effects first in its picker, pinned devices first on its main view
    static const char *const lists[][2] = {{"fav", "fav"}, {"recent", "fx_recent"}, {"dpin", "tray_pin"}};
    for (int i = 0; i < 3; i++) { jesc(a, sizeof(a), cfg_get("general", lists[i][1], "")); n = jcat(out, cap, n, "\"%s\":\"%s\",", lists[i][0], a); }
    // the window's recent palettes (app.js rememberPal: ';' between them, at most 8 of 8 colours): the tray's quick colours
    { char r[8 * 8 * 9 + 16]; jesc(r, sizeof(r), cfg_get("general", "recent", "")); n = jcat(out, cap, n, "\"pals\":\"%s\",", r); }
    n = jcat(out, cap, n, "\"pal\":[");
    rgbf pal[MAX_PALETTE];
    EnterCriticalSection(&cs); int np = effects_palette(cur_effect, pal, MAX_PALETTE); LeaveCriticalSection(&cs);
    for (int i = 0; i < np; i++)
        n = jcat(out, cap, n, "%s\"#%02x%02x%02x\"", i ? "," : "", (int)(clampf(pal[i].r, 0, 1) * 255 + .5f),
                      (int)(clampf(pal[i].g, 0, 1) * 255 + .5f), (int)(clampf(pal[i].b, 0, 1) * 255 + .5f));
    n = jcat(out, cap, n, "],\"fxs\":[");
    for (int i = 0, first = 1; i < g_effect_count && n < cap - 1200; i++) {
        if (i == off) continue;
        jesc_w(a, sizeof(a), effect_title(i));
        n = jcat(out, cap, n, "%s{\"id\":\"%s\",\"t\":\"%s\"}", first ? "" : ",", g_effects[i].id, a); first = 0;
    }
    n = jcat(out, cap, n, "],\"profile\":%d,\"profiles\":[", cfg_geti("general", "profile", 0));
    for (int i = 1, first = 1; i <= PROFILE_MAX && n < cap - 1200; i++) {
        snprintf(sec, sizeof(sec), "profile.%d", i);
        if (!profile_exists(i)) continue;
        jesc(a, sizeof(a), cfg_get(sec, "name", ""));
        n = jcat(out, cap, n, "%s{\"id\":%d,\"n\":\"%s\",\"pin\":%d}", first ? "" : ",", i, a, cfg_geti(sec, "pin", 0) != 0); first = 0;
    }
    n = jcat(out, cap, n, "],\"prof\":");
    n += prof_json(out + n, cap - n);
    n = jcat(out, cap, n, ",\"preset\":%d,\"presets\":[", cfg_geti("general", "preset", 0));
    for (int i = 1, first = 1; i <= PRESET_MAX && n < cap - 1200; i++) {
        snprintf(sec, sizeof(sec), "preset.%d", i);
        const char *fx = cfg_get(sec, "effect", NULL);
        if (!fx) continue;
        jesc(a, sizeof(a), cfg_get(sec, "name", "")); jesc(b, sizeof(b), cfg_get(sec, "palette", ""));
        char f[64]; jesc(f, sizeof(f), fx);
        n = jcat(out, cap, n, "%s{\"id\":%d,\"n\":\"%s\",\"fx\":\"%s\",\"pal\":\"%s\"}", first ? "" : ",", i, a, f, b); first = 0;
    }
    // devices as the tray menu lists them; a toggled one is a [layout] key ("k"), a [dev.N] one its number ("id")
    n = jcat(out, cap, n, "],\"devs\":[");
    int nd = 0;
#define TRAY_DEV(key, name, st) do { jesc_w(a, sizeof(a), name); \
        n = jcat(out, cap, n, "%s{\"k\":\"%s\",\"n\":\"%s\",\"s\":\"%s\"}", nd++ ? "," : "", key, a, st); } while (0)
    if (have_ene && ene_count() > 0) TRAY_DEV("ram_enabled", TR(L"Memory lighting", L"Подсветка памяти", L"Éclairage de la mémoire"), !ram_on ? "off" : ram_own ? "own" : "on");
    if (have_msi) TRAY_DEV("gpu_enabled", TR(L"ARGB strip lighting", L"Подсветка ARGB-ленты", L"Éclairage du ruban ARGB"), !gpu_on ? "off" : msi_own ? "own" : "on");
    if (lights_count()) TRAY_DEV("lights_enabled", TR(L"AiDot bulbs", L"Лампочки AiDot", L"Ampoules AiDot"), !lights_on ? "off" : pro_off ? "pro" : "on");
    for (int k = 0; k < NANO_MAX && n < cap - 1200; k++) if (nano_present(k)) {
        char t[64], key[32]; wchar_t w[96];
        nano_title(k, t, sizeof(t)); MultiByteToWideChar(CP_UTF8, 0, t, -1, w, 96); nano_key(k, key, sizeof(key));
        TRAY_DEV(key, w, !nano_on[k] ? "off" : pro_off ? "pro" : "on");
    }
#undef TRAY_DEV
    for (int k = 0; k < ext_count() && n < cap - 1200; k++) {
        char nm[64]; int f = ext_slot_menu(k, nm, sizeof(nm)), id = ext_slot_id(k);
        if (f < 0 || id < 1 || id > 99) continue;
        jesc(a, sizeof(a), nm);
        // the order the window's device list says it in (app.js catInfo)
        const char *st = !(f & 1) ? "off" : (f & 4) ? "own" : (f & 16) ? "busy" : (f & 32) && pro_off ? "pro" : (f & 64) ? "nosup"
                       : (f & 2) ? "on" : (f & 8) ? "offline" : "connecting";
        n = jcat(out, cap, n, "%s{\"id\":%d,\"n\":\"%s\",\"s\":\"%s\"}", nd++ ? "," : "", id, a, st);
    }
    int pn, po; pc_own_count(&pn, &po);
    n = jcat(out, cap, n, "],\"pc\":[%d,%d]}", pn, po);
    return n < cap ? n : cap - 1;
}

// Live colours for the window: [dev, index, "rrggbb"]; LAN devices come as dev 100 + slot and are
// thinned out to at most 60 samples each (index = sample number).
int app_frame_json(char *out, int cap) {
    static scene_t sc; static rgbf c[MAX_LEDS];
    EnterCriticalSection(&cs);
    sc.count = frame_sc.count; memcpy(sc.leds, frame_sc.leds, sc.count * sizeof(led_t)); memcpy(c, frame_c, sc.count * sizeof(rgbf));
    LeaveCriticalSection(&cs);
    int per[EXT_SLOTS] = { 0 };
    for (int i = 0; i < sc.count; i++) if (sc.leds[i].dev == DEV_EXT) { int k = sc.leds[i].zone - ZONE_EXT0; if (k >= 0 && k < EXT_SLOTS) per[k]++; }
    int n = jcat(out, cap, 0, "{\"type\":\"frame\",\"l\":[");
    int first = 1;
    for (int i = 0; i < sc.count && n < cap - 32; i++) {
        int dev = sc.leds[i].dev, idx = sc.leds[i].index;
        if (dev == DEV_EXT) {
            int k = sc.leds[i].zone - ZONE_EXT0, total = per[k];
            if (total > 60) {
                int step = (total + 59) / 60;
                if (idx % step) continue;
                idx /= step;
            }
            dev = 100 + k;
        } else if (dev == DEV_NANO) dev = 200 + sc.leds[i].zone - ZONE_NANO0;
        n = jcat(out, cap, n, "%s[%d,%d,\"%02x%02x%02x\"]", first ? "" : ",", dev, idx,
                      (int)(clampf(c[i].r, 0, 1) * 255 + .5f), (int)(clampf(c[i].g, 0, 1) * 255 + .5f), (int)(clampf(c[i].b, 0, 1) * 255 + .5f));
        first = 0;
    }
    n = jcat(out, cap, n, "]}");
    return n;
}

void app_set(const char *s, const char *k, const char *v) {
    if (cfg_set(s, k, v) != CFG_OK) { ui_refresh_state(); return; }   // refused whole (counted for the window): the page gets the old value back
    SetTimer(hwnd, SAVE_TIMER, 500, NULL);
    if (!_stricmp(s, "general") && !_stricmp(k, "fps")) { int f = atoi(v); fps = f < 5 ? 5 : f > 60 ? 60 : f; }
    if (!_stricmp(s, "hotkeys") || !_stricmp(s, "general") || !_strnicmp(s, "profile.", 8)) PostMessageW(hwnd, WM_REHOTKEY, 0, 0);   // also refreshes the tray tip (language)
    if (!_stricmp(s, "general") && !_stricmp(k, "auto_pause") && atoi(v) == 0) app_auto_recheck();   // resumed: a running program's profile comes on now
    if (!_strnicmp(s, "nanoleaf", 8) && (!_stricmp(k, "rotate") || !_stricmp(k, "flip"))) nano_relayout();
    if (cfg_geti("general", "preset", 0) && (!_strnicmp(s, "zone.", 5) && _stricmp(k, "type") ? 1 :
        !_stricmp(s, g_effects[cur_effect].id) && (!_stricmp(k, "palette") || !_stricmp(k, "speed")))) cfg_set("general", "preset", "");
    if (!_strnicmp(s, "dev.", 4)) { cfg_save_if_dirty(); ext_reload(); }
    if (!_stricmp(s, "remote")) { cfg_save_if_dirty(); remote_apply(); }
    if (!_stricmp(s, "mqtt")) { cfg_save_if_dirty(); mqtt_apply(); }
    if (!_stricmp(s, "voice")) { cfg_save_if_dirty(); voice_apply(); }
    if (!_stricmp(s, "devices")) { cfg_save_if_dirty(); InterlockedExchange(&need_own, 1); }
    app_config_changed(!_stricmp(s, "layout") || !_stricmp(s, "calibration"));
}

// the constructor's layers and knobs ([custom] l1..l8, k1..k3, checked by the caller) as one change, written to disk
// now: 1 written, 0 in use but not on disk yet (written with the next change), -1 not taken: the settings file is full
int app_comp_apply(const char *const *kv, int n) {
    if (!comp_tracks_ok(kv, n)) return -3;
    if (cfg_set_many("custom", kv, n) != CFG_OK) return -1;
    app_config_changed(0);
    return cfg_save_if_dirty();
}

// ---- the constructor's keyframes, scenes [cscene.1..8] (played in turn when [custom] sc=1) and layer groups
// [cgroup.1..16]. Writing new ones needs Pro; deleting them and playing them do not. Keys not known here are kept.
static const char *const COMP_KEYS[] = { "dur", "fade", "nm", "l1", "l2", "l3", "l4", "l5", "l6", "l7", "l8",
                                         "t1", "t2", "t3", "t4", "t5", "t6", "t7", "t8" };   // groups: no dur, fade
static int comp_key(const char *k, int scene) {
    for (int i = scene ? 0 : 2; i < (int)(sizeof(COMP_KEYS) / sizeof(COMP_KEYS[0])); i++) if (!_stricmp(k, COMP_KEYS[i])) return 1;
    return 0;
}
static int comp_is_track(const char *k) { return (k[0] == 't' || k[0] == 'T') && k[1] >= '1' && k[1] <= '8' && !k[2]; }
// a track's line after its layer number ("v 4 loop 0:-50 2:80"): the same track on another layer is the same track
static const char *track_body(const char *v) {
    while (*v == ' ' || *v == '\t') v++;
    while (*v && *v != ' ' && *v != '\t') v++;
    while (*v == ' ' || *v == '\t') v++;
    return v;
}
static int track_stored(const char *v) {
    const char *b = track_body(v);
    if (!*b) return 1;   // a cleared track
    for (int s = 0; s <= 24; s++) {
        char sec[24];
        if (!s) strcpy_s(sec, sizeof(sec), "custom"); else snprintf(sec, sizeof(sec), s <= 8 ? "cscene.%d" : "cgroup.%d", s <= 8 ? s : s - 8);
        for (int i = 1; i <= 8; i++) { char k[4]; snprintf(k, sizeof(k), "t%d", i); if (!strcmp(track_body(cfg_get(sec, k, "")), b)) return 1; }
    }
    return 0;
}
// 0: one of these keys is a track Pro is needed for: without Pro only tracks already stored are written (ones that came
// with a preset, a scene or a group play, move to another layer, are cleared), new keyframes are not
int comp_tracks_ok(const char *const *kv, int n) {
    if (pro_active()) return 1;
    for (int i = 0; i < n; i++) if (comp_is_track(kv[2 * i]) && !track_stored(kv[2 * i + 1])) return 0;
    return 1;
}
static int comp_has(const char *pre, int n) { char sec[24]; cfg_item it; snprintf(sec, sizeof(sec), "%s%d", pre, n); return cfg_items(sec, &it, 1) > 0; }
static int comp_count(const char *pre) { int n = 0, max = !strcmp(pre, "cscene.") ? 8 : 16; while (n < max && comp_has(pre, n + 1)) n++; return n; }
static void comp_copy(const char *pre, int to, int from) {   // [pre.to] becomes what [pre.from] is, every key
    static cfg_item it[64]; char a[24], b[24];
    snprintf(a, sizeof(a), "%s%d", pre, to); snprintf(b, sizeof(b), "%s%d", pre, from);
    int k = cfg_items(b, it, 64);
    cfg_remove_section(a);
    for (int i = 0; i < k; i++) cfg_set(a, it[i].key, it[i].val);
}
static int comp_done(int r) { app_config_changed(0); return cfg_save_if_dirty() ? r : -4; }
// pre "cscene." or "cgroup.", n (0: a new one at the end): its keys, at least one layer. n, or -1 not understood, -2 no
// room, -3 Pro, -4 not saved (kept in memory, written with the next change)
int comp_store_save(const char *pre, int n, const char *const *kv, int pairs) {
    int scene = !strcmp(pre, "cscene."), cnt = comp_count(pre), lay = 0;
    if (!scene && strcmp(pre, "cgroup.")) return -1;
    if (n < 0 || n > cnt) return -1;
    for (int i = 0; i < pairs; i++) {
        if (!comp_key(kv[2 * i], scene)) return -1;
        if ((kv[2 * i][0] == 'l' || kv[2 * i][0] == 'L') && kv[2 * i + 1][0]) lay = 1;
    }
    if (!lay) return -1;
    if (!pro_active()) return -3;
    if (!n) { if (cnt >= (scene ? 8 : 16)) return -2; n = cnt + 1; }
    char sec[24]; snprintf(sec, sizeof(sec), "%s%d", pre, n);
    static cfg_item old[64]; int k = cfg_items(sec, old, 64);
    cfg_group_begin();   // the old one goes only when the new one fits whole
    cfg_remove_section(sec);
    for (int i = 0; i < k; i++) if (!comp_key(old[i].key, scene)) cfg_set(sec, old[i].key, old[i].val);   // a newer version's keys
    for (int i = 0; i < pairs; i++) if (kv[2 * i + 1][0]) cfg_set(sec, kv[2 * i], kv[2 * i + 1]);
    if (!cfg_group_end()) return -2;
    return comp_done(n);
}
// the later ones move up a number (free: what is not wanted can always go)
int comp_store_delete(const char *pre, int n) {
    if (strcmp(pre, "cscene.") && strcmp(pre, "cgroup.")) return -1;
    int cnt = comp_count(pre);
    if (n < 1 || n > cnt) return -1;
    char sec[24]; snprintf(sec, sizeof(sec), "%s%d", pre, cnt);
    cfg_group_begin();
    for (int i = n; i < cnt; i++) comp_copy(pre, i, i + 1);
    cfg_remove_section(sec);
    if (!cfg_group_end()) return -2;
    return comp_done(n);
}
// a scene one place earlier (d < 0) or later: its new number
int comp_store_move(int n, int d) {
    int cnt = comp_count("cscene."), m = n + (d < 0 ? -1 : 1);
    if (n < 1 || n > cnt || m < 1 || m > cnt) return -1;
    if (!pro_active()) return -3;
    cfg_group_begin();
    comp_copy("cscene.", 9, n); comp_copy("cscene.", n, m); comp_copy("cscene.", m, 9);   // [cscene.9] is never played
    cfg_remove_section("cscene.9");
    if (!cfg_group_end()) return -2;
    return comp_done(m);
}

// the fan panel's curve, its source and the other sources' curves, as one change (fans.c reads them together)
void app_set_fans(const char *const *kv, int n) {
    if (cfg_set_many("fans", kv, n) != CFG_OK) { ui_refresh_state(); return; }   // none of it taken: the fans keep the curve they run
    SetTimer(hwnd, SAVE_TIMER, 500, NULL);
    app_config_changed(0);
}

int app_lang(void) { const char *l = cfg_get("general", "lang", "en"); return !_stricmp(l, "ru") ? 1 : !_stricmp(l, "fr") ? 2 : 0; }
int app_ru(void) { return app_lang() == 1; }

int app_effect_now(void) { return cur_effect; }
int app_cur_palette(rgbf *out, int max) {
    EnterCriticalSection(&cs); int n = effects_palette(cur_effect, out, max); LeaveCriticalSection(&cs);
    return n;
}
float app_brightness_now(void) { return brightness; }

// the one on / off: off keeps what showed (also over a restart), on brings it back with its preset; the devices
// switched off one by one stay off, and the fans are not touched
void app_power(void) {
    int off = effect_index("off");
    if (cur_effect != off) { set_effect(off); return; }
    char pre[16], sec[24]; snprintf(pre, sizeof(pre), "%s", cfg_get("general", "prev_preset", ""));
    snprintf(sec, sizeof(sec), "preset.%s", pre);
    set_effect(prev_effect);
    if (*pre && !_stricmp(cfg_get(sec, "effect", ""), g_effects[prev_effect].id)) cfg_set_and_save("general", "preset", pre);   // (still that preset's effect)
}

void app_timed_off(int minutes) {
    off_at = minutes > 0 ? (LONG)((GetTickCount() + minutes * 60000u) | 1) : 0;
    logf_("off timer: %d min", minutes);
}

void app_identify(const char *zone) {
    char z[64];
    for (int k = 0; k < MAX_ZONES; k++) {
        zone_section(k, z, sizeof(z));
        if (!_stricmp(z, zone)) { ident_at = (LONG)GetTickCount(); ident_zone = k; logf_("blink: %s", z); return; }
    }
}

// "" (or a zone that is not there) ends it; the render thread draws the normal frame again from the settings as they are now
void app_test(const char *zone) {
    char z[64];
    for (int k = 0; k < MAX_ZONES; k++) {
        zone_section(k, z, sizeof(z));
        if (zone[0] && !_stricmp(z, zone)) {
            char d[24]; snprintf(d, sizeof(d), "dev.%d", k >= ZONE_EXT0 ? ext_slot_id(k - ZONE_EXT0) : 0);
            test_white = k >= ZONE_EXT0 && !_stricmp(cfg_get(d, "caps", ""), "white");
            test_at = (LONG)GetTickCount(); test_zone = k; logf_("show with light: %s", z); return;
        }
    }
    test_zone = -1;
}

// "zone.light1,zone.dev3": those zones show warm white for up to PV_MS (preview.h); "" (or none of them there) ends it
void app_preview(const char *zones) {
    unsigned long long m = 0;
    char z[64];
    for (int k = 0; k < MAX_ZONES && k < 64; k++) {
        zone_section(k, z, sizeof(z));
        size_t n = strlen(z);
        for (const char *p = zones; *p; ) {
            const char *e = strchr(p, ','); size_t len = e ? (size_t)(e - p) : strlen(p);
            if (len == n && !_strnicmp(p, z, n)) m |= 1ull << k;
            p += len + (e != NULL);
        }
    }
    test_zone = -1;
    if (m) { pv_start(&pv, m, GetTickCount()); logf_("preview started: %.200s (ends by itself in %d s)", zones, PV_MS / 1000); }
    else pv_stop("put back");
}

// "Keep": what the preview shows is saved as those zones' white light, and the lights come on if they were off.
// 1 kept, 0 it had already ended (by hand, by its time, by "back": nothing is written over that), -1 not saved
int app_preview_keep(void) {
    unsigned long long m = pv_stop(NULL);   // ("preview kept" below once saved)
    if (!m) return 0;
    char z[64], lv[8], kv[8];
    snprintf(lv, sizeof(lv), "%d", (int)(PV_LEVEL * 100 + .5f)); snprintf(kv, sizeof(kv), "%d", PV_KELVIN);
    cfg_group_begin();
    for (int k = 0; k < MAX_ZONES && k < 64; k++) {
        if (!pv_has(m, k)) continue;
        zone_section(k, z, sizeof(z));
        cfg_set(z, "mode", "white"); cfg_set(z, "kelvin", kv); cfg_set(z, "brightness", lv);
    }
    if (!cfg_group_end()) { logf_("preview not kept: the settings file is full, nothing changed"); return -1; }
    cfg_save_if_dirty();
    app_config_changed(0);
    if (cur_effect == effect_index("off")) app_power();
    logf_("preview kept");
    return 1;
}

void app_calib(const char *zone, int mode, int from, int n) {
    char z[64];
    cal_mode = 0;
    if (mode == 2) { cal_at = (LONG)GetTickCount(); cal_mode = 2; return; }
    if (mode == 3) { snprintf(z, sizeof(z), "dev.%d", _strnicmp(zone, "zone.dev", 8) ? 0 : atoi(zone + 8)); cal_rev = cfg_geti(z, "reverse", 0); cal_from = from; cal_n = n; }
    for (int k = 0; (mode == 1 || mode == 3) && k < MAX_ZONES; k++) {
        zone_section(k, z, sizeof(z));
        if (!_stricmp(z, zone)) { cal_zone = k; cal_at = (LONG)GetTickCount(); cal_mode = mode; return; }
    }
}

void app_open(const char *what) {
    wchar_t p[MAX_PATH];
    if (!strcmp(what, "log")) { app_data_path(L"haku-control.log", p); open_in_editor(p); }
    else if (!strcmp(what, "ini")) open_in_editor(cfg_path());
    else if (!strcmp(what, "folder")) ShellExecuteW(NULL, L"open", data_dir, NULL, NULL, SW_SHOWNORMAL);
    else if (!strcmp(what, "release")) update_open_page();
    else if (!strcmp(what, "openrgb")) ShellExecuteW(NULL, L"open", L"https://openrgb.org", NULL, NULL, SW_SHOWNORMAL);
    else if (!strcmp(what, "pawnio")) pawnio_setup();
    else if (!strcmp(what, "pro")) pro_buy("");
    else if (!strncmp(what, "pro-", 4)) pro_buy(what + 4);   // one plan's checkout: "m", "h", "y", "l"
    else if (!strcmp(what, "diag")) diag_open();
    else if (!strcmp(what, "firewall")) ShellExecuteW(NULL, L"open", L"wf.msc", NULL, NULL, SW_SHOWNORMAL);   // its rules, for the user: haku removes none it did not make
    else if (!strcmp(what, "apps")) ShellExecuteW(NULL, L"open", L"ms-settings:appsfeatures", NULL, NULL, SW_SHOWNORMAL);   // Installed apps
}

void app_reopen_devices(void) { InterlockedExchange(&need_reinit, 1); }

int app_remote_cmd(const char *json) {
    DWORD_PTR r = 0;
    SendMessageTimeoutW(hwnd, WM_REMOTE_CMD, 0, (LPARAM)json, SMTO_BLOCK, 3000, &r);
    return (int)r;
}

void app_save_soon(void) { SetTimer(hwnd, SAVE_TIMER, 500, NULL); }

void app_quit(void) { PostMessageW(hwnd, WM_COMMAND, 1203 /* ID_EXIT */, 0); }

// Window icons: the transparent mark. Small = title bar (always dark) -> white;
// big = taskbar button / Alt+Tab -> white on a dark taskbar, black on a light one.
static int light_taskbar(void);
HICON app_icon(int big) {
    int id = big && light_taskbar() ? 3 : 2;
    return (HICON)LoadImageW(app_inst, MAKEINTRESOURCEW(id), IMAGE_ICON, GetSystemMetrics(big ? SM_CXICON : SM_CXSMICON),
                             GetSystemMetrics(big ? SM_CYICON : SM_CYSMICON), LR_SHARED);
}

// The logon task lives in %windir%\System32\Tasks\haku-control (UTF-16 XML); schtasks switches it.
int app_autostart(int set) {
    wchar_t xml[MAX_PATH];
    ExpandEnvironmentStringsW(L"%windir%\\System32\\Tasks\\" APP_ID, xml, MAX_PATH);
    if (set >= 0) {
        wchar_t cmd[128];
        swprintf(cmd, 128, L"schtasks.exe /Change /TN " APP_ID L" /%s", set ? L"ENABLE" : L"DISABLE");
        STARTUPINFOW si = { sizeof(si) }; PROCESS_INFORMATION pi;
        if (CreateProcessW(NULL, cmd, NULL, NULL, FALSE, CREATE_NO_WINDOW, NULL, NULL, &si, &pi)) {
            WaitForSingleObject(pi.hProcess, 10000);
            CloseHandle(pi.hProcess); CloseHandle(pi.hThread);
        }
    }
    FILE *f = _wfopen(xml, L"rb");
    if (!f) return -1;
    static wchar_t buf[16384];
    size_t n = fread(buf, 2, 16383, f); fclose(f); buf[n] = 0;
    const wchar_t *st = wcsstr(buf, L"<Settings>"), *en = st ? wcsstr(st, L"</Settings>") : NULL;
    const wchar_t *dis = st ? wcsstr(st, L"<Enabled>false</Enabled>") : NULL;
    return !(dis && (!en || dis < en));
}

static void show_menu(void) {
    HMENU m = CreatePopupMenu(), mb = CreatePopupMenu(), mf = CreatePopupMenu(), mx = CreatePopupMenu(), md = CreatePopupMenu(), mc = CreatePopupMenu(), mh = CreatePopupMenu();
    wchar_t w[160]; char sec[24];
    int off = effect_off_index(), pct = (int)(brightness * 100 + 0.5f);
    AppendMenuW(m, MF_STRING, ID_WINDOW, TR(L"Open haku control", L"Открыть haku control", L"Ouvrir haku control"));
    SetMenuDefaultItem(m, ID_WINDOW, FALSE);
    AppendMenuW(m, MF_SEPARATOR, 0, NULL);
    // on / off as the window's power button: back on is the effect shown before, each device as it was
    AppendMenuW(m, MF_STRING, ID_POWER, cur_effect == off ? TR(L"Turn the lighting on", L"Включить подсветку", L"Allumer l'éclairage")
                                                          : TR(L"Turn the lighting off", L"Выключить подсветку", L"Éteindre l'éclairage"));
    static const int levels[] = { 10, 25, 50, 75, 100 };
    for (int i = 0; i < 5; i++) {
        swprintf(w, 16, L"%d%%", levels[i]);
        AppendMenuW(mb, MF_STRING | (pct == levels[i] ? MF_CHECKED : 0), ID_BRIGHT + levels[i], w);
    }
    swprintf(w, 160, L"%s: %d%%", TR(L"Brightness", L"Яркость", L"Luminosité"), pct);
    AppendMenuW(m, MF_POPUP, (UINT_PTR)mb, w);
    // profiles as the window lists them: the pinned ones first, then the rest
    int nf = 0, cur_f = cfg_geti("general", "profile", 0);
    for (int pass = 0, pinned = 0; pass < 2; pass++, pinned = nf)
        for (int i = 1; i <= PROFILE_MAX; i++) {
            snprintf(sec, sizeof(sec), "profile.%d", i);
            if (!profile_exists(i) || !cfg_geti(sec, "pin", 0) != pass) continue;
            if (pass && pinned && nf == pinned) AppendMenuW(mf, MF_SEPARATOR, 0, NULL);
            short_name(cfg_get(sec, "name", "Profile"), w, 160, 1);
            AppendMenuW(mf, MF_STRING | (i == cur_f ? MF_CHECKED : 0), ID_PROFILE + i, w); nf++;
        }
    if (!nf) AppendMenuW(mf, MF_STRING | MF_GRAYED, 0, TR(L"No profiles yet", L"Профилей пока нет", L"Aucun profil pour l'instant"));
    AppendMenuW(m, MF_POPUP, (UINT_PTR)mf, TR(L"Profile", L"Профиль", L"Profil"));
    // every effect ("off" is the item above), then the presets apart from them
    for (int i = 0; i < g_effect_count; i++)
        if (i != off) AppendMenuW(mx, MF_STRING | (i == cur_effect ? MF_CHECKED : 0), ID_FX_BASE + i, effect_title(i));
    int np = 0, cur_p = cfg_geti("general", "preset", 0);
    for (int i = 1; i <= PRESET_MAX; i++) {
        snprintf(sec, sizeof(sec), "preset.%d", i);
        if (!cfg_get(sec, "effect", NULL)) continue;
        if (!np++) { AppendMenuW(mx, MF_SEPARATOR, 0, NULL); AppendMenuW(mx, MF_STRING | MF_GRAYED, 0, TR(L"Presets", L"Пресеты", L"Préréglages")); }
        short_name(cfg_get(sec, "name", "Preset"), w, 160, 1);
        AppendMenuW(mx, MF_STRING | (i == cur_p ? MF_CHECKED : 0), ID_PRESET + i, w);
    }
    AppendMenuW(m, MF_POPUP, (UINT_PTR)mx, TR(L"Effect", L"Эффект", L"Effet"));
    AppendMenuW(m, MF_SEPARATOR, 0, NULL);
    // devices: checked is on (the user's switch); one that does not answer stays as it is, with why beside it
    int nd = 0;
    if (have_ene && ene_count() > 0) { AppendMenuW(md, MF_STRING | (ram_on ? MF_CHECKED : 0), ID_RAM_ON, TR(L"Memory lighting", L"Подсветка памяти", L"Éclairage de la mémoire")); nd++; }
    if (have_msi) { AppendMenuW(md, MF_STRING | (gpu_on ? MF_CHECKED : 0), ID_GPU_ON, TR(L"ARGB strip lighting", L"Подсветка ARGB-ленты", L"Éclairage du ruban ARGB")); nd++; }
    if (lights_count()) { AppendMenuW(md, MF_STRING | (lights_on ? MF_CHECKED : 0), ID_LIGHTS_ON, TR(L"AiDot bulbs", L"Лампочки AiDot", L"Ampoules AiDot")); nd++; }
    for (int k = 0; k < NANO_MAX; k++) if (nano_present(k)) {
        char t[64]; nano_title(k, t, sizeof(t)); short_name(t, w, 160, 1);
        AppendMenuW(md, MF_STRING | (nano_on[k] ? MF_CHECKED : 0), ID_NANO_ON + k, w); nd++;
    }
    for (int k = 0; k < ext_count(); k++) {
        char nm[64]; int f = ext_slot_menu(k, nm, sizeof(nm)), id = ext_slot_id(k);
        if (f < 0 || id < 1 || id > 99) continue;
        short_name(nm, w, 96, 1);
        const wchar_t *why = (f & 4) ? TR(L"its own lighting", L"своя подсветка", L"son propre éclairage")
            : !(f & 1) || (f & 2) ? NULL
            : (f & 32) && pro_off ? TR(L"needs Pro", L"нужен Pro", L"Pro requis")
            : (f & 16) ? TR(L"busy in another app", L"занято другой программой", L"occupé par une autre application")
            : (f & 64) ? TR(L"not supported", L"не поддерживается", L"non pris en charge")
            : (f & 8) ? TR(L"not reachable", L"нет связи", L"injoignable") : TR(L"connecting…", L"подключение…", L"connexion…");
        if (why) { size_t n = wcslen(w); swprintf(w + n, 160 - n, L" — %s", why); }
        AppendMenuW(md, MF_STRING | ((f & 1) ? MF_CHECKED : 0), ID_DEV_ON + id, w); nd++;
    }
    if (!nd) AppendMenuW(md, MF_STRING | MF_GRAYED, 0, TR(L"No devices", L"Устройств нет", L"Aucun appareil"));
    AppendMenuW(m, MF_POPUP, (UINT_PTR)md, TR(L"Devices", L"Устройства", L"Appareils"));
    // the PC's lighting to its own programs (MSI Center, the makers' apps), also when the window is no help;
    // some given back and some not checks neither
    int pn, po; pc_own_count(&pn, &po);
    UINT gray = pn ? 0 : MF_GRAYED;
    AppendMenuW(mc, MF_STRING | gray | (pn && !po ? MF_CHECKED : 0), ID_PC_HAKU, TR(L"Lit by haku", L"Управляет Haku", L"Éclairé par haku"));
    AppendMenuW(mc, MF_STRING | gray | (pn && po == pn ? MF_CHECKED : 0), ID_PC_OWN,
                TR(L"Hand over to the devices' own apps", L"Передать управление приложениям устройств", L"Rendre aux applications des appareils"));
    AppendMenuW(m, MF_POPUP, (UINT_PTR)mc, TR(L"PC lighting control", L"Управление подсветкой ПК", L"Contrôle de l'éclairage du PC"));
    AppendMenuW(m, MF_SEPARATOR, 0, NULL);
    AppendMenuW(mh, MF_STRING, ID_HELP, TR(L"Open help", L"Открыть справку", L"Ouvrir l'aide"));
    AppendMenuW(mh, MF_STRING, ID_LOG, TR(L"Open the log", L"Открыть журнал", L"Ouvrir le journal"));
    // to Downloads, nothing is sent
    AppendMenuW(mh, MF_STRING, ID_DIAG, TR(L"Save diagnostics", L"Сохранить диагностику", L"Enregistrer le diagnostic"));
    AppendMenuW(mh, MF_STRING, ID_SETTINGS, TR(L"Open the settings file", L"Открыть файл настроек", L"Ouvrir le fichier de réglages"));
    AppendMenuW(m, MF_POPUP, (UINT_PTR)mh, TR(L"Help and diagnostics", L"Помощь и диагностика", L"Aide et diagnostic"));
    AppendMenuW(m, MF_STRING, ID_EXIT, TR(L"Quit", L"Выход", L"Quitter"));
    POINT pt; GetCursorPos(&pt);
    SetForegroundWindow(hwnd);
    TrackPopupMenu(m, TPM_RIGHTBUTTON, pt.x, pt.y, 0, hwnd, NULL);
    DestroyMenu(m);
}
void app_tray_menu(void) { show_menu(); }

static int parse_hotkey(const char *s, UINT *mods, UINT *vk) {
    *mods = MOD_NOREPEAT; *vk = 0;
    char buf[64]; strcpy_s(buf, sizeof(buf), s);
    for (char *tok = strtok(buf, "+"); tok; tok = strtok(NULL, "+")) {
        while (*tok == ' ') tok++;
        char *e = tok + strlen(tok); while (e > tok && e[-1] == ' ') *--e = 0;
        if (!_stricmp(tok, "Ctrl")) *mods |= MOD_CONTROL;
        else if (!_stricmp(tok, "Alt")) *mods |= MOD_ALT;
        else if (!_stricmp(tok, "Shift")) *mods |= MOD_SHIFT;
        else if (!_stricmp(tok, "Win")) *mods |= MOD_WIN;
        else if (!_stricmp(tok, "Left")) *vk = VK_LEFT;
        else if (!_stricmp(tok, "Right")) *vk = VK_RIGHT;
        else if (!_stricmp(tok, "Up")) *vk = VK_UP;
        else if (!_stricmp(tok, "Down")) *vk = VK_DOWN;
        else if (!_stricmp(tok, "PageUp")) *vk = VK_PRIOR;
        else if (!_stricmp(tok, "PageDown")) *vk = VK_NEXT;
        else if (!_stricmp(tok, "Home")) *vk = VK_HOME;
        else if (!_stricmp(tok, "End")) *vk = VK_END;
        else if ((tok[0] == 'F' || tok[0] == 'f') && atoi(tok + 1) >= 1 && atoi(tok + 1) <= 24) *vk = VK_F1 + atoi(tok + 1) - 1;
        else if (strlen(tok) == 1 && isalnum((unsigned char)tok[0])) *vk = (UINT)toupper((unsigned char)tok[0]);
    }
    return *vk != 0;
}

static void register_hotkeys(void) {
    static const struct { int id; const char *key; } hk[] = {
        { HK_NEXT, "next" }, { HK_PREV, "prev" }, { HK_OFF, "off" }, { HK_BUP, "brighter" }, { HK_BDOWN, "dimmer" },
        { HK_PROFILE_NEXT, "profile" }, { HK_VOICE, "voice" }, { HK_VOICE_WAKE, "voicewake" } };
    for (int i = 0; i < (int)(sizeof(hk) / sizeof(hk[0])); i++) {
        UnregisterHotKey(hwnd, hk[i].id);
        UINT mods, vk;
        const char *v = cfg_get("hotkeys", hk[i].key, NULL);
        if (v && parse_hotkey(v, &mods, &vk) && !RegisterHotKey(hwnd, hk[i].id, mods, vk))
            logf_("hotkey %s (%s) is taken by another program", hk[i].key, v);
    }
    for (int i = 1; i <= PROFILE_MAX; i++) {   // each profile's own
        UnregisterHotKey(hwnd, HK_PROFILE + i);
        char sec[24]; snprintf(sec, sizeof(sec), "profile.%d", i);
        UINT mods, vk;
        const char *v = profile_exists(i) ? cfg_get(sec, "hotkey", NULL) : NULL;
        if (v && parse_hotkey(v, &mods, &vk) && !RegisterHotKey(hwnd, HK_PROFILE + i, mods, vk))
            logf_("hotkey of profile %d (%s) is taken by another program", i, v);
    }
}

static void open_in_editor(const wchar_t *file) {
    ShellExecuteW(NULL, L"open", L"notepad.exe", file, NULL, SW_SHOWNORMAL);
}

// Exit: what is only in memory (the half-second save not run yet) is written first. ask 0 (an exit from outside: setup,
// stop.ps1, a blocked version) tries once and goes; ask 1 (the person's Exit) says when it fails: Try again, Exit
// without saving, or stay. Cooling is not held up: until the window goes, everything runs as before. 1: exit now
static int save_before_exit(int ask) {
    static int asking;
    if (asking) return 0;   // the question is already up (Exit clicked again meanwhile)
    KillTimer(hwnd, SAVE_TIMER);
    while (!cfg_save_if_dirty()) {
        logf_("exit: the settings could not be written");
        if (!ask) return 1;
        wchar_t text[MAX_PATH + 300];
        swprintf(text, MAX_PATH + 300, L"%s\n%s", TR(L"The latest changes are not on disk yet. The file:", L"Последние изменения ещё не записаны на диск. Файл:", L"Les derniers changements ne sont pas encore sur le disque. Le fichier :"), cfg_path());
        TASKDIALOG_BUTTON b[] = { { 100, TR(L"Try again", L"Повторить", L"Réessayer") },
                                  { 101, TR(L"Exit without saving", L"Выйти без сохранения", L"Quitter sans enregistrer") } };
        TASKDIALOGCONFIG c = { sizeof(c) };
        c.dwFlags = TDF_ALLOW_DIALOG_CANCELLATION | TDF_USE_COMMAND_LINKS;
        c.dwCommonButtons = TDCBF_CANCEL_BUTTON;
        c.pszWindowTitle = L"haku control"; c.pszMainIcon = TD_WARNING_ICON;
        c.pszMainInstruction = TR(L"The settings could not be saved", L"Не удалось сохранить настройки", L"Impossible d'enregistrer les réglages");
        c.pszContent = text; c.cButtons = 2; c.pButtons = b; c.nDefaultButton = 100;
        int btn = IDCANCEL;
        asking = 1;
        if (FAILED(TaskDialogIndirect(&c, &btn, NULL, NULL))) btn = IDCANCEL;
        asking = 0;
        if (btn == 101) { logf_("exit: without saving, as asked"); return 1; }
        if (btn != 100) { SetTimer(hwnd, SAVE_TIMER, 500, NULL); return 0; }   // stays; the save is tried again as usual
    }
    return 1;
}

static LRESULT CALLBACK wndproc(HWND h, UINT msg, WPARAM wp, LPARAM lp) {
    static UINT taskbar_created, quit_msg, show_msg;
    switch (msg) {
    case WM_CREATE:
        taskbar_created = RegisterWindowMessageW(L"TaskbarCreated");
        // lets a non-elevated script stop us cleanly (restoring the hardware effects)
        quit_msg = RegisterWindowMessageW(L"haku_control_quit");
        ChangeWindowMessageFilterEx(h, quit_msg, MSGFLT_ALLOW, NULL);
        show_msg = RegisterWindowMessageW(L"haku_control_show");   // second launch opens the settings window
        ChangeWindowMessageFilterEx(h, show_msg, MSGFLT_ALLOW, NULL);
        SetTimer(h, AUTO_TIMER, 3000, NULL);
        return 0;
    case WM_TIMER:
        if (wp == SAVE_TIMER) { KillTimer(h, SAVE_TIMER); cfg_save_if_dirty(); }
        if (wp == AUTO_TIMER) {
            if (rules_tick(1)) SetTimer(h, RULES_TIMER, 200, NULL);
            if (!auto_paused() && !rules_holding()) auto_tick();   // a scenario in charge goes first; a program's profile waits
            sched_tick(); conflicts_tick(); discord_now(); update_tip(); tray_refresh();
            if (pv.zones && !pv_active(&pv, GetTickCount())) pv_stop(NULL);   // its 45 s are up: logged now, not at the next change
        }
        if (wp == RULES_TIMER && !rules_tick(0)) KillTimer(h, RULES_TIMER);
        return 0;
    case WM_SETTINGCHANGE:
        // light / dark taskbar switched: swap the tray icon
        if (lp && !wcscmp((const wchar_t *)lp, L"ImmersiveColorSet")) {
            HICON old = tray_icon;
            nid.hIcon = tray_icon = make_icon(); nid.uFlags = NIF_ICON;
            Shell_NotifyIconW(NIM_MODIFY, &nid);
            if (old) DestroyIcon(old);
        }
        return 0;
    case WM_REMOTE_CMD:
        return ui_dispatch((const char *)lp);
    case WM_TIMED_OFF:
        if (!off_at) return 0;
        off_at = 0;
        if (cur_effect != effect_index("off")) app_power();
        ui_refresh();
        return 0;
    case WM_PRO:   // haku Pro came or went: the Wi-Fi lights are let go of / taken again, phone control follows
        pro_off = !wp;
        logf_("pro: %s", wp ? "on" : "off (Wi-Fi lights let go of)");
        nano_suspend(sleeping || pro_off); lights_suspend(sleeping || pro_off);
        remote_apply();
        mqtt_apply();
        voice_apply();
        ui_refresh_state();
        return 0;
    case WM_BLOCKED:   // this version was stopped by its author: the lights are let go of as on quit
        save_before_exit(0);
        DestroyWindow(h);
        return 0;
    case WM_REHOTKEY:
        mqtt_refresh();   // (profiles, language: Home Assistant gets the new names)
        register_hotkeys();
        update_tip();
        return 0;
    case WM_TRAY: {
        // a click (either button, or the keyboard): the quick panel, the menu only when it cannot be made; double: the window
        static int dbl;
        int act = tray_event(LOWORD(lp), &dbl);
        if (act == TRAY_WINDOW) { tray_close(); ui_open(app_inst); }
        else if (act == TRAY_PANEL && !tray_toggle(app_inst, hwnd)) show_menu();
        return 0;
    }
    case WM_COMMAND: {
        int id = LOWORD(wp);
        if (id >= ID_FX_BASE && id < ID_FX_BASE + g_effect_count) set_effect(id - ID_FX_BASE);
        else if (id > ID_BRIGHT && id <= ID_BRIGHT + 100) set_brightness((id - ID_BRIGHT) / 100.0f);
        else if (id == ID_WINDOW) ui_open(app_inst);
        else if (id == ID_RAM_ON) app_toggle_device("ram_enabled");
        else if (id == ID_GPU_ON) app_toggle_device("gpu_enabled");
        else if (id == ID_PC_OWN || id == ID_PC_HAKU) app_pc_own(id == ID_PC_OWN);
        else if (id == ID_POWER) app_power();
        else if (id == ID_HELP) ui_open_help(app_inst);
        else if (id == ID_DIAG) diag_save();
        else if (id > ID_DEV_ON && id < ID_DEV_ON + 100) {   // the window's switch: [dev.N] enabled, the device is opened again
            char sec[16]; snprintf(sec, sizeof(sec), "dev.%d", id - ID_DEV_ON);
            app_set(sec, "enabled", cfg_geti(sec, "enabled", 1) ? "0" : "1");
            ui_refresh_state();
        }
        else if (id == ID_LIGHTS_ON) app_toggle_device("lights_enabled");
        else if (id > ID_PRESET && id <= ID_PRESET + PRESET_MAX) app_preset_apply(id - ID_PRESET);
        else if (id > ID_PROFILE && id <= ID_PROFILE + PROFILE_MAX) app_profile_apply(id - ID_PROFILE);
        else if (id >= ID_NANO_ON && id < ID_NANO_ON + NANO_MAX) { char key[32]; nano_key(id - ID_NANO_ON, key, sizeof(key)); app_toggle_device(key); }
        else if (id == ID_SETTINGS) open_in_editor(cfg_path());
        else if (id == ID_LOG) app_open("log");
        else if (id == ID_EXIT) { if (save_before_exit(1)) DestroyWindow(h); }
        return 0;
    }
    case WM_HOTKEY: {
        int n = g_effect_count - 1;   // cycle through everything except "off"
        int off = effect_off_index();
        switch (wp) {
        case HK_NEXT: set_effect(cur_effect >= n - 1 || cur_effect == off ? 0 : cur_effect + 1); break;
        case HK_PREV: set_effect(cur_effect == 0 || cur_effect == off ? n - 1 : cur_effect - 1); break;
        case HK_OFF:  app_power(); break;
        case HK_BUP:  set_brightness(brightness + 0.1f); break;
        case HK_BDOWN: set_brightness(brightness - 0.1f); break;
        case HK_PROFILE_NEXT: profile_next(); break;
        case HK_VOICE: voice_listen(); break;
        case HK_VOICE_WAKE: voice_wake_toggle(); break;
        default: if (wp > HK_PROFILE && wp <= HK_PROFILE + PROFILE_MAX) app_profile_apply((int)wp - HK_PROFILE);
        }
        return 0;
    }
    case WM_POWERBROADCAST:
        if (wp == PBT_APMSUSPEND) { logf_("sleep"); sleeping = 1; nano_suspend(1); lights_suspend(1); ext_suspend(1); fans_suspend(1); link_suspend(1); rules_suspend(1); voice_suspend(1); }
        if (wp == PBT_APMRESUMEAUTOMATIC) { InterlockedExchange(&need_reinit, 1); logf_("resume"); }
        if (wp == PBT_APMRESUMEAUTOMATIC || wp == PBT_APMRESUMESUSPEND) { sleeping = 0; nano_suspend(pro_off); lights_suspend(pro_off); ext_suspend(0); fans_suspend(0); link_suspend(0); rules_suspend(0); voice_suspend(0); }
        return TRUE;
    case WM_QUERYENDSESSION:
        return TRUE;
    case WM_ENDSESSION:
        // shutdown / log off, a few seconds at most: cooling given back first, one try at the settings (no question),
        // then the board, and room lights get their exit action while the network is still up
        if (wp) {
            running = 0; SetEvent(ram_event); WaitForSingleObject(th_render, 2000); WaitForSingleObject(th_ram, 2000);
            link_suspend(1);   // the hub back before the fans' stop, which may take seconds of the few there are
            int fl = fans_stop(); ll_stop(); int ln = link_stop();
            if (fl || ln) logf_("session end: cooling given back not confirmed (fans %d, link %d)", fl, ln);
            KillTimer(h, SAVE_TIMER); if (!cfg_save_if_dirty()) logf_("session end: the settings could not be written");
            close_devices(1); nano_stop(); lights_stop(); ext_stop();
        }
        return 0;
    case WM_DESTROY:
        Shell_NotifyIconW(NIM_DELETE, &nid);
        PostQuitMessage(0);
        return 0;
    }
    if (msg == quit_msg && quit_msg) { save_before_exit(0); DestroyWindow(h); return 0; }   // setup waits: no question
    if (msg == show_msg && show_msg) { ui_open(app_inst); return 0; }
    if (msg == taskbar_created && taskbar_created) {   // explorer restarted: the icon again, the panel placed by the old one closed
        tray_close();
        nid.uFlags = NIF_ICON | NIF_MESSAGE | NIF_TIP;   // (the last change left only one of them set)
        Shell_NotifyIconW(NIM_ADD, &nid);
        return 0;
    }
    return DefWindowProcW(h, msg, wp, lp);
}

// ---- this version stopped by its author (update.c reads the signed list): the message, a download link, quit
static char blocked_msg[1024], blocked_url[256];
static void show_blocked(void) {
    wchar_t m[1400], w[1100], u[256];
    MultiByteToWideChar(CP_UTF8, 0, blocked_msg, -1, w, 1100);
    MultiByteToWideChar(CP_UTF8, 0, blocked_url, -1, u, 256);
    swprintf(m, 1400, L"%s\n\n%s", w, TR(L"Open the download page?", L"Открыть страницу загрузки?", L"Ouvrir la page de téléchargement ?"));
#ifdef HAKU_DEV
    if (cfg_geti("general", "policy_quiet", 0)) { logf_("policy: would show: %ls", m); return; }   // tests: no dialog
#endif
    if (MessageBoxW(NULL, m, L"haku control", MB_YESNO | MB_ICONWARNING | MB_TOPMOST | MB_SETFOREGROUND) == IDYES && !wcsncmp(u, L"https://", 8))
        ShellExecuteW(NULL, L"open", u, NULL, NULL, SW_SHOWNORMAL);
}
// a notice from the tray icon (Windows shows it as a notification); from any thread
void app_notify(const wchar_t *title, const wchar_t *text) {
    NOTIFYICONDATAW n = { sizeof(n) };
    n.hWnd = hwnd; n.uID = 1; n.uFlags = NIF_INFO; n.dwInfoFlags = NIIF_INFO | NIIF_RESPECT_QUIET_TIME;
    wcsncpy_s(n.szInfoTitle, 64, title, _TRUNCATE);
    wcsncpy_s(n.szInfo, 256, text, _TRUNCATE);
    Shell_NotifyIconW(NIM_MODIFY, &n);
}

void app_blocked(const char *msg, const char *url) {
    snprintf(blocked_msg, sizeof(blocked_msg), "%s", msg);
    snprintf(blocked_url, sizeof(blocked_url), "%s", url);
    PostMessageW(hwnd, WM_BLOCKED, 0, 0);
}

// Tray icon: the haku control mark (res/), white on a dark taskbar, black on a light one.
static int light_taskbar(void) {
    DWORD v = 0, n = sizeof(v);
    return RegGetValueW(HKEY_CURRENT_USER, L"Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize",
                        L"SystemUsesLightTheme", RRF_RT_REG_DWORD, NULL, &v, &n) == ERROR_SUCCESS && v;
}

static HICON make_icon(void) {
    return (HICON)LoadImageW(app_inst, MAKEINTRESOURCEW(light_taskbar() ? 3 : 2), IMAGE_ICON,
                             GetSystemMetrics(SM_CXSMICON), GetSystemMetrics(SM_CYSMICON), 0);
}

// a crash: the fans and the iCUE LINK hub get their own settings back before Windows ends the process. End task, a stack overflow and a
// fail-fast end it without this; fans-state.ini gives them back at the next start then.
static LONG WINAPI on_crash(EXCEPTION_POINTERS *e) {
    if (InterlockedExchange(&crashing, 1)) return EXCEPTION_CONTINUE_SEARCH;
    logf_("crash: exception %08lX at %p (exe at %p)", e->ExceptionRecord->ExceptionCode, e->ExceptionRecord->ExceptionAddress, (void *)GetModuleHandleW(NULL));
    fans_crash(); link_crash();
    return EXCEPTION_CONTINUE_SEARCH;
}
static void on_abort(int sig) { (void)sig; if (!InterlockedExchange(&crashing, 1)) { logf_("crash: abort"); fans_crash(); link_crash(); } }

int WINAPI wWinMain(HINSTANCE inst, HINSTANCE prev, PWSTR cmd, int show) {
    (void)prev; (void)cmd; (void)show;
    app_inst = inst;
    SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_SYSTEM_AWARE);
    HANDLE single = CreateMutexW(NULL, TRUE, L"Local\\" APP_ID L"_single_instance");
    if (GetLastError() == ERROR_ALREADY_EXISTS) {
        HWND other = FindWindowW(APP_ID, APP_ID);
        if (other) { AllowSetForegroundWindow(ASFW_ANY); PostMessageW(other, RegisterWindowMessageW(L"haku_control_show"), 0, 0); }
        return 0;
    }

    GetModuleFileNameW(NULL, exe_dir, MAX_PATH);
    wchar_t *s = wcsrchr(exe_dir, L'\\'); if (s) s[1] = 0;
    // settings, keys, log and backups live in %APPDATA%\haku-control (the install folder stays read-only)
    ExpandEnvironmentStringsW(L"%APPDATA%\\" APP_ID L"\\", data_dir, MAX_PATH);
    CreateDirectoryW(data_dir, NULL);
    wchar_t p[MAX_PATH];
    log_rotate();
    { SYSTEMTIME t; GetLocalTime(&t); logf_("haku control %s, started %04d-%02d-%02d", HAKU_VER_STR, t.wYear, t.wMonth, t.wDay); }
    SetUnhandledExceptionFilter(on_crash); signal(SIGABRT, on_abort);
    app_data_path(L"settings.ini", p);
    // only a first start: a settings.ini that is there but can't be read now (another program holds it) is never replaced
    if (GetFileAttributesW(p) == INVALID_FILE_ATTRIBUTES && GetLastError() == ERROR_FILE_NOT_FOUND) {
        FILE *f = _wfopen(p, L"wb"); if (f) { fwrite(default_ini, 1, sizeof(default_ini) - 1, f); fclose(f); }
    }

    InitializeCriticalSection(&cs);
    timeBeginPeriod(1);   // 1 ms timer: SMBus waits and frame pacing
    SetPriorityClass(GetCurrentProcess(), BELOW_NORMAL_PRIORITY_CLASS);

    // a held file is mostly let go in a moment (a virus scan, a sync); after that the app runs on what it has, writes
    // nothing over the file, and the render thread's check reads it as soon as it can
    int cfg_ok = cfg_load(p);
    for (int k = 0; !cfg_ok && k < 20; k++) { Sleep(250); cfg_ok = cfg_load(NULL); }
    cfg_start_unread = !cfg_ok;
    backup_recover();   // a restore cut off part way: finished or taken back before anything reads the settings
    prof_keep = profile_key; prof_check();
    if (policy_blocked(blocked_msg, sizeof(blocked_msg), blocked_url, sizeof(blocked_url))) {   // before any device is touched
        logf_("this version was stopped by its author");
        show_blocked();
        if (logfile) fclose(logfile);
        CloseHandle(single);
        return 0;
    }
    open_devices();
    pro_start();
    lights_start();
    nano_start();
    ext_start();
    remote_apply();
    mqtt_apply();
    update_start();
    hotspot_watch_start();
    sensors_init();
    fans_start();
    ll_start();
    link_start();
    load_config();
    logf_("started: msi=%d ene=%d sticks=%d effect=%s", have_msi, have_ene, ene_count(), g_effects[cur_effect].id);

    WNDCLASSW wc = { 0 };
    wc.lpfnWndProc = wndproc; wc.hInstance = inst; wc.lpszClassName = APP_ID;
    RegisterClassW(&wc);
    hwnd = CreateWindowW(APP_ID, APP_ID, 0, 0, 0, 0, 0, NULL, NULL, inst, NULL);

    nid.cbSize = sizeof(nid); nid.hWnd = hwnd; nid.uID = 1;
    nid.uFlags = NIF_ICON | NIF_MESSAGE | NIF_TIP; nid.uCallbackMessage = WM_TRAY;
    nid.hIcon = tray_icon = make_icon();
    Shell_NotifyIconW(NIM_ADD, &nid);
    update_tip();
    register_hotkeys();
    if (wcsstr(GetCommandLineW(), L"--settings")) ui_open(inst);
    if (wcsstr(GetCommandLineW(), L"--scan")) ext_scan();   // look for LAN lights right away (results in the log)
    orgb_check_start();   // OpenRGB on this PC: the PC page offers what it has
    ollama_init();
    voice_apply();   // the microphone only with [voice] on and Pro
    hw_scan_start();   // the PC's lighting hardware, for the PC tab (in the background)

    ram_event = CreateEventW(NULL, FALSE, FALSE, NULL);
    th_ram = (HANDLE)_beginthreadex(NULL, 0, ram_thread, NULL, 0, NULL);
    th_render = (HANDLE)_beginthreadex(NULL, 0, render_thread, NULL, 0, NULL);

    MSG msg;
    while (GetMessageW(&msg, NULL, 0, 0) > 0) {
        if (ui_is_dialog_message(&msg)) continue;
        TranslateMessage(&msg);
        DispatchMessageW(&msg);
    }

    running = 0;
    SetEvent(ram_event);
    WaitForSingleObject(th_render, 3000);
    WaitForSingleObject(th_ram, 3000);
    // cooling first, before the slow stops on the network (they may wait seconds on a lost light); its answer
    // is the exit code: 3 (setup reads it) when a fan or the iCUE LINK hub was not confirmed back on its own control
    int fl = fans_stop(); ll_stop(); int ln = link_stop();
    if (fl || ln) logf_("exit: cooling given back not confirmed (fans %d, link %d)", fl, ln);
    close_devices(1);
    lights_stop();
    nano_stop();
    ext_stop();
    remote_stop();
    mqtt_stop();
    discord_stop();
    voice_stop();
    update_stop();
    hotspot_watch_stop();
    sensors_close();
    timeEndPeriod(1);
    logf_("exit");
    if (blocked_msg[0]) show_blocked();
    if (logfile) fclose(logfile);
    CloseHandle(single);
    return fl || ln ? 3 : 0;
}

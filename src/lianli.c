// SPDX-License-Identifier: GPL-3.0-only
// Lian Li wireless fans (UNI FAN SL/TL wireless) through their RF dongle pair: transmitter 0416:8040, receiver 0416:8041,
// both on the inbox WinUSB driver. Once a second the receiver is asked which groups it hears, and answers with one
// 42-byte record per device (address, channel, fan count, rpm and duty per fan, model, the effect it shows). Only while
// some group has a speed set (fans/ll_<mac>, 30..100 %) or is lit by haku (a light device of kind lianli, drv_lianli
// below) is the transmitter opened: then at least each second it carries the clock broadcast the fans take as a host being
// there, each such group's duty, and colours as uploads (a one-frame animation, tinyuz-compressed). With none of that
// it stays closed and the fans run on their own, as before. Each group heard is added as a light device by itself,
// as OpenRGB's controllers are ([lianli] auto = 0: not; [lianli] removed: the ones removed by hand, kept out). The
// frame layouts come from
// MarcusSanchez/FanControl.LianLiWireless, Yoinky3000/LL-Connect-Wireless and sgtaziz/lian-li-linux, the stream format
// from sisong/tinyuz (all MIT, see THIRD_PARTY_NOTICES.md). Windows gives each dongle to one program at a time: while
// the L-Connect service holds one, the page says so.
#include "devices.h"
#include <setupapi.h>
#include <winusb.h>
#include <process.h>

#define LL_GROUPS 16
#define REC 42
static const GUID ll_guid = { 0x1D4B2365, 0x4749, 0x48EA, { 0xB3, 0x8A, 0x7C, 0x6F, 0xDD, 0xDD, 0x7E, 0x26 } };

// model: the first fan's type byte (LL_MODELS); sync: it follows the board's ARGB (uploads are ignored then); seq: the
// last command number it took; right: chained from the right; fx: the effect it shows (ll_rgb's id)
typedef struct { BYTE mac[6], master[6]; int ch, rx, type, n; int rpm[4], duty[4]; int model, sync, seq, right; BYTE fx[4]; } ll_dev;
// the receiver's reply: header 10 <count> .. .., then records; marker 0x1C at 41, the dongle's own record has type 0xFF
// returns how many devices went into d (masters into *master), -1 when it is not a discovery reply or ends short
static int ll_parse(const BYTE *r, int len, int pages, ll_dev *d, int cap, BYTE *master, int *reported) {
    static const BYTE zero[6];
    if (len < 4 || r[0] != 0x10) return -1;
    int recs = r[1] < pages * 10 ? r[1] : pages * 10, n = 0;
    *reported = r[1];
    if (len < 4 + recs * REC) return -1;
    for (int i = 0; i < recs; i++) {
        const BYTE *p = r + 4 + i * REC;
        if (p[41] != 0x1C || !memcmp(p, zero, 6)) continue;
        if (p[18] == 0xFF) { memcpy(master, p, 6); continue; }
        if (n >= cap) continue;
        ll_dev *v = &d[n++];
        memcpy(v->mac, p, 6); memcpy(v->master, p + 6, 6);
        v->ch = p[12]; v->rx = p[13]; v->type = p[18];
        v->n = p[19] >= 10 ? p[19] - 10 : p[19]; if (v->n > 4) v->n = 4;   // 10 and up: chained from the right
        v->right = p[19] >= 10;
        for (int f = 0; f < 4; f++) { v->rpm[f] = (p[28 + f * 2] & 0x0F) << 8 | p[29 + f * 2]; v->duty[f] = p[36 + f]; }
        v->model = 0; for (int f = 24; f < 28 && !v->model; f++) v->model = p[f];
        v->sync = p[28] >> 6 & 1; v->seq = p[40]; memcpy(v->fx, p + 20, 4);
    }
    return n;
}

// fan models by type byte: LEDs per fan, name
static const struct { BYTE lo, hi, leds; const char *name; } LL_MODELS[] = {
    { 20, 26, 40, "SL" }, { 27, 35, 26, "TL" }, { 36, 39, 44, "SL-INF" }, { 40, 42, 24, "CL" }, { 43, 50, 44, "SL-INF" },
    { 51, 58, 26, "TL" }, { 59, 62, 52, "SL V4" }, { 63, 63, 9, "P28" }, { 126, 127, 24, "CL" } };
static int ll_model(int m) {
    for (int i = 0; i < (int)(sizeof(LL_MODELS) / sizeof(LL_MODELS[0])); i++) if (m >= LL_MODELS[i].lo && m <= LL_MODELS[i].hi) return i;
    return -1;
}
static int ll_leds(const ll_dev *v) { int k = ll_model(v->model); return k < 0 ? 0 : v->n * LL_MODELS[k].leds; }
#define LL_LEDS (4 * 52)   // the most a group has: 4 SL V4 fans

// tinyuz's stream (sisong/tinyuz 1.1, built with its defaults as lian-li-linux does; the fans' firmware unpacks it):
// the largest match distance as 4 bytes LE, then items. Type bits go LSB first into bytes placed in the stream where
// the next bit is first needed; data bytes go straight in. Literal: bit 1, the byte. Match: bit 0, length-2 (one less
// past distance 2687), then after a literal a bit 1 for "the last distance again", else the distance as a byte below
// 128 or 1xxxxxxx and the rest as a number. Numbers: groups of 1 (lengths) or 2 bits, each with a bit "more", the high
// group first, +1 per extra group. A distance 0 is a control: 1 a run of 15+ literal bytes, 3 the end
typedef struct { BYTE *o; int n, cap, at, bits, lit; unsigned back, maxd; } tz_w;
static void tz_byte(tz_w *w, int b) { if (w->n < w->cap) w->o[w->n] = (BYTE)b; w->n++; }
static void tz_bit(tz_w *w, int b) {
    if (!w->bits) { w->at = w->n; tz_byte(w, 0); }
    if (w->at < w->cap) w->o[w->at] |= (BYTE)(b << w->bits);
    w->bits = (w->bits + 1) & 7;
}
static void tz_num(tz_w *w, unsigned v, int pb) {
    int c = 1;
    for (unsigned m; v >= (m = 1u << c * pb); c++) v -= m;
    while (c--) { for (int i = 0; i < pb; i++) tz_bit(w, v >> (c * pb + i) & 1); tz_bit(w, c > 0); }
}
static void tz_ctrl(tz_w *w, int c) { tz_bit(w, 0); tz_num(w, c, 1); if (w->lit) tz_bit(w, 0); tz_byte(w, 0); }
static void tz_lits(tz_w *w, const BYTE *p, int n) {
    if (n >= 15) { tz_ctrl(w, 1); tz_num(w, n - 15, 2); while (n--) tz_byte(w, *p++); w->lit = 1; }
    else while (n-- > 0) { tz_bit(w, 1); tz_byte(w, *p++); w->lit = 1; }
}
static void tz_match(tz_w *w, int len, unsigned d) {
    int same = w->lit && d == w->back;
    tz_bit(w, 0); tz_num(w, len - 2 - (!same && d > 2687), 1);
    if (w->lit) tz_bit(w, same);
    if (!same) { tz_byte(w, d < 128 ? d : ((d - 128) & 127) | 128); if (d >= 128) tz_num(w, (d - 128) >> 7, 2); }
    w->lit = 0; w->back = d; if (d > w->maxd) w->maxd = d;
}
// greedy, the nearest longest match within 4 KB; returns the size, 0 when it does not fit in cap
static int tuz_pack(const BYTE *in, int n, BYTE *out, int cap) {
    tz_w w = { out, 4, cap, 0, 0, 0, 1, 1 };
    int from = 0;   // literals not yet written
    for (int i = 0; i < n;) {
        int best = 0; unsigned bd = 0;
        for (int d = 1; d <= i && d <= 4096 && best < n - i; d++) {   // shortcut: a plain search, inputs are a few hundred bytes
            int l = 0; while (i + l < n && in[i + l] == in[i + l - d]) l++;
            if (l > best && (l >= 3 || d <= 2687)) { best = l; bd = (unsigned)d; }
        }
        if (best >= 2) { tz_lits(&w, in + from, i - from); tz_match(&w, best, bd); i += best; from = i; }
        else i++;
    }
    tz_lits(&w, in + from, n - from);
    tz_ctrl(&w, 3);
    if (w.n > cap || cap < 4) return 0;
    for (int i = 0; i < 4; i++) out[i] = (BYTE)(w.maxd >> i * 8);
    return w.n;
}

// the same for the many frames of a loop: the matches come from a chain of the places with the same 3 bytes, the nearest
// 64 within 4 KB, so a few dozen KB take milliseconds
static int tuz_pack_long(const BYTE *in, int n, BYTE *out, int cap) {
    static int head[4096];   // one thread packs
    int *prev = malloc((n + 1) * sizeof(int));
    if (!prev || cap < 4) { free(prev); return 0; }
    memset(head, -1, sizeof(head));
    tz_w w = { out, 4, cap, 0, 0, 0, 1, 1 };
    int from = 0, put = 0;
#define H3(p) (((p)[0] * 506832829u ^ (p)[1] * 2654435761u ^ (p)[2] * 2246822519u) >> 20 & 4095)
    for (int i = 0; i < n;) {
        for (; put < i; put++) if (put + 2 < n) { unsigned q = H3(in + put); prev[put] = head[q]; head[q] = put; }
        int best = 0; unsigned bd = 0;
        if (i + 2 < n) for (int c = head[H3(in + i)], k = 0; c >= 0 && i - c <= 4096 && k < 64; c = prev[c], k++) {
            int l = 0; while (i + l < n && in[c + l] == in[i + l]) l++;
            if (l > best) { best = l; bd = (unsigned)(i - c); }
        }
        if (best >= 3) { tz_lits(&w, in + from, i - from); tz_match(&w, best, bd); i += best; from = i; }
        else i++;
        if (w.n > cap) break;
    }
#undef H3
    free(prev);
    tz_lits(&w, in + from, n - from);
    tz_ctrl(&w, 3);
    if (w.n > cap) return 0;
    for (int i = 0; i < 4; i++) out[i] = (BYTE)(w.maxd >> i * 8);
    return w.n;
}

// the effect's id, and packet f of an upload's count. t, its timing: how long a frame shows in ticks of 1/1600 s (2 bytes,
// then hundredths), the frames (2), the LEDs, then a second layer not used here
static void ll_id(const BYTE *z, int zn, const BYTE *t, BYTE *fx) {
    unsigned h = 0x811c9dc5;
    for (int i = 0; i < zn + 11; i++) h = (h ^ (i < zn ? z[i] : t[i - zn])) * 0x01000193;
    fx[0] = (BYTE)(h >> 24 | 0x80); fx[1] = (BYTE)(h >> 16); fx[2] = (BYTE)(h >> 8); fx[3] = (BYTE)h;
}
static void ll_pkt(BYTE *p, const ll_dev *v, const BYTE *master, const BYTE *z, int zn, const BYTE *t, const BYTE *fx, int f, int count) {
    memset(p, 0, 240); p[0] = 0x12; p[1] = 0x20; memcpy(p + 2, v->mac, 6); memcpy(p + 8, master, 6); memcpy(p + 14, fx, 4);
    p[18] = (BYTE)f; p[19] = (BYTE)count;
    if (!f) { p[20] = (BYTE)(zn >> 24); p[21] = (BYTE)(zn >> 16); p[22] = (BYTE)(zn >> 8); p[23] = (BYTE)zn; memcpy(p + 25, t + 3, 3); memcpy(p + 32, t, 3); }
    else memcpy(p + 20, z + (f - 1) * 220, zn - (f - 1) * 220 < 220 ? zn - (f - 1) * 220 : 220);
}
// SL-INF chained from the right: the fans in reverse order
static int ll_swap(const ll_dev *v, int i, int per) {
    int k = ll_model(v->model);
    return k >= 0 && !strcmp(LL_MODELS[k].name, "SL-INF") && v->right ? (v->n - 1 - i / per) * per + i % per : i;
}

// a loop the fans play by themselves: nf frames of n LEDs over secs, each shown as long as the next, with fewer frames
// until the stream fits what the fans hold (LL_ZMAX, as L-Connect keeps to). Returns its size, 0 when it does not fit
// at LL_SLOWEST seconds a frame
#define LL_ZMAX 12288
#define LL_SLOWEST 0.3f
static int ll_fit(BYTE *z, BYTE *t, const ll_dev *v, const BYTE *rgb, int n, int nf, float secs, int leds, int *shown) {
    int per = leds / (v->n ? v->n : 1);
    BYTE *raw = malloc((size_t)nf * leds * 3);
    if (!raw || leds > LL_LEDS || n < 1 || n > leds) { free(raw); return 0; }
    for (int div = 1, zn;; div++) {
        int c = nf / div; double tk = secs * 160000.0 / (c ? c : 1);   // hundredths of a tick
        if (c < 2 || (div > 1 && secs / c > LL_SLOWEST) || tk < 100 || tk > 6553500) { free(raw); return 0; }
        memset(raw, 0, (size_t)c * leds * 3);
        for (int f = 0; f < c; f++) for (int i = 0; i < n; i++) memcpy(raw + (f * leds + ll_swap(v, i, per)) * 3, rgb + (f * nf / c * n + i) * 3, 3);
        if (!(zn = tuz_pack_long(raw, c * leds * 3, z, LL_ZMAX))) continue;
        int h = (int)(tk + 0.5);
        memset(t, 0, 11); t[0] = (BYTE)(h / 100 >> 8); t[1] = (BYTE)(h / 100); t[2] = (BYTE)(h % 100); t[3] = (BYTE)(c >> 8); t[4] = (BYTE)c; t[5] = (BYTE)leds;
        *shown = c; free(raw);
        return zn;
    }
}

// a group's colours as an upload: one frame (3 bytes a LED: R G B, fan by fan) shown for 5 s, which the fans hold.
// Frame 0 is the header, then the stream in 220-byte chunks; each carries the effect's id (FNV-1a over the stream and
// the header's timing, high bit set). Returns the frame count (0: too big), the id in fx
#define LL_UPFRAMES 8
static int ll_rgb(BYTE pl[][240], const ll_dev *v, const BYTE *master, const BYTE *rgb, int leds, BYTE *fx) {
    BYTE raw[LL_LEDS * 3], z[LL_UPFRAMES * 220 - 220];
    int per = leds / (v->n ? v->n : 1);
    if (leds > LL_LEDS) return 0;
    for (int i = 0; i < leds; i++) memcpy(raw + ll_swap(v, i, per) * 3, rgb + i * 3, 3);
    int zn = tuz_pack(raw, leds * 3, z, sizeof(z)), frames = (zn + 219) / 220 + 1;
    if (!zn) return 0;
    // the timing: 5000 ms in 1/160 ms = 8000 ticks, fraction 0; 1 frame; no second layer
    const BYTE t[11] = { 0x1F, 0x40, 0, 0, 1, (BYTE)leds, 0, 0, 0, 0, 0 };
    ll_id(z, zn, t, fx);
    for (int f = 0; f < frames; f++) ll_pkt(pl[f], v, master, z, zn, t, fx, f, frames);
    return frames;
}
// the board's ARGB sync on or off: 12 27 <group> <dongle> <receiver type> <dongle channel> <index: 0-based among the
// groups bound to the dongle> <command number, taken when the group reports it> .. .. <on>
static void ll_sync(BYTE *pl, const ll_dev *v, const BYTE *master, int ch, int idx, int seq, int on) {
    memset(pl, 0, 240); pl[0] = 0x12; pl[1] = 0x27; memcpy(pl + 2, v->mac, 6); memcpy(pl + 8, master, 6);
    pl[14] = (BYTE)v->rx; pl[15] = (BYTE)ch; pl[16] = (BYTE)idx; pl[17] = (BYTE)seq; pl[20] = (BYTE)on;
}

// a radio payload (240 bytes) goes to the transmitter as 4 frames: 10 <chunk> <channel> <receiver type> + 60 bytes
static void ll_frames(BYTE f[4][64], int ch, int rx, const BYTE *pl) {
    for (int i = 0; i < 4; i++) { f[i][0] = 0x10; f[i][1] = (BYTE)i; f[i][2] = (BYTE)ch; f[i][3] = (BYTE)rx; memcpy(f[i] + 4, pl + i * 60, 60); }
}
// a group's duty: 12 10 <group> <dongle> <receiver type> <channel> <slot: 1-based among the groups bound to the dongle,
// in reply order> <duty per fan, 0..255; slots past the fan count 0>
// a receiver number and channel a group can have (the maker's client hands out 1..13 and channels up to 39): the duty
// command writes both back into the group, so one latched wrong is not written again
static int ll_addr_ok(const ll_dev *v) { return v->rx >= 1 && v->rx < 14 && v->ch >= 1 && v->ch <= 39; }
static void ll_speed(BYTE *pl, const ll_dev *v, const BYTE *master, int slot, int duty) {
    memset(pl, 0, 240); pl[0] = 0x12; pl[1] = 0x10; memcpy(pl + 2, v->mac, 6); memcpy(pl + 8, master, 6);
    pl[14] = (BYTE)v->rx; pl[15] = (BYTE)v->ch; pl[16] = (BYTE)slot;
    for (int f = 0; f < v->n; f++) pl[17 + f] = (BYTE)duty;
}
// binding a group to this dongle (lian-li-linux wireless/bind.rs): the duty command with the dongle, a free receiver
// number, the dongle's channel, the next slot and the group's own duties, to receiver 0xFF on the channel the group
// reports. It took when the group reports all three back; then the dongle keeps its list (12 15, SaveConfig). Only a
// group bound to no dongle, or to this one with an address it cannot have (report 3fae97be02: master 0, rx 254)
static int ll_bindable(const ll_dev *v, const BYTE *master) {
    static const BYTE zero[6];
    return memcmp(master, zero, 6) && v->type != 0xFF && (!memcmp(v->master, zero, 6) || (!memcmp(v->master, master, 6) && !ll_addr_ok(v)));
}
// a receiver number no group bound here has, from the highest one up and then from 1 (0: none left, or 10 bound)
static int ll_free_rx(const ll_dev *d, int n, const BYTE *master) {
    int used[14] = { 0 }, start = 1, bound = 0;
    for (int i = 0; i < n; i++) if (!memcmp(d[i].master, master, 6) && ll_addr_ok(&d[i])) { bound++; used[d[i].rx] = 1; if (d[i].rx > start) start = d[i].rx; }
    for (int k = 0; k < 13 && bound < 10; k++) { int rx = (start - 1 + k) % 13 + 1; if (!used[rx]) return rx; }
    return 0;
}
static void ll_bindpkt(BYTE *pl, const ll_dev *v, const BYTE *master, int rx, int ch, int slot) {
    ll_dev t = *v; t.rx = rx; t.ch = ch;
    ll_speed(pl, &t, master, slot, 0);
    for (int f = 0; f < 4; f++) pl[17 + f] = (BYTE)v->duty[f];
}
// a group that lost its pairing is paired back by itself (auto_bind): the first time at once, again only a minute
// after the last ask (it failed, or it lost it again), 3 times a run at most
static int ll_auto_due(int asked, DWORD since_ms) { return !asked || (asked < 3 && since_ms >= 60000); }
static void ll_savepkt(BYTE *pl, const BYTE *master) {
    memset(pl, 0, 240); pl[0] = 0x12; pl[1] = 0x15; memset(pl + 2, 0xFF, 6); memcpy(pl + 8, master, 6); pl[14] = 0xFF;
}

// the clock broadcast, once a second: without it the fans take the host as gone and run on their own. 12 14, the dongle
// at 8, then the head (14..63) marked unset (0x14) in every one, then the tail of a 220-byte block (per-receiver
// settings for fans with screens, left 0). Fans read their receiver number and channel from that head: with the
// sensor block's head there (zeros and the date, as haku sent after the first one up to 0.4.104) a group latched a
// wrong address and dropped off its dongle until rebound (report 99afc49108; lian-li-linux sends 0x14 there always).
// It must not come later than each second: up to 0.4.107 it went a second after the last poll ended, 1.05-1.06 s
// apart by the fans' own clocks, so about every 19 s one second went without it: the likely cause of a tester's TL x3
// speeding up for a moment every 20 s or so (both reference projects name that symptom). Now a cycle is LL_CYCLE from start to start, and the clock and
// the duties go out again once LL_BEAT old
#define LL_CYCLE 900
#define LL_BEAT 450
static DWORD ll_wait(DWORD now, DWORD due, DWORD beat, int open) {   // ms to wait before the cycle's end; 0: the clock is due
    DWORD left = due - now, old = now - beat;
    return !open ? left : old >= LL_BEAT ? 0 : left < LL_BEAT - old ? left : LL_BEAT - old;
}
// A group's record now and then comes with fewer fans than it has, or none, for a reply or two (report 34707b7981:
// each time its speed was left out of that cycle, and the group sped up on its own). What was last read whole counts
// for LL_HOLD more; only the fans the short record has give their rpm and duty. 1: held
#define LL_HOLD 10000
typedef struct { ll_dev v; DWORD at; } ll_kept;
static int ll_steady(ll_kept *k, ll_dev *v, DWORD now) {
    int less = v->n < k->v.n || v->type != k->v.type || (k->v.model && !v->model);
    if (!less || memcmp(v->master, k->v.master, 6) || now - k->at >= LL_HOLD) { k->v = *v; k->at = now; return 0; }
    ll_dev t = k->v;
    for (int f = 0; f < v->n; f++) { t.rpm[f] = v->rpm[f]; t.duty[f] = v->duty[f]; }
    *v = t;
    return 1;
}
// a loop not taken is tried again after a minute, then 2, 4... up to 32: frame by frame is slow and fills the radio
static DWORD ll_loop_wait(int given_up) { return 60000u << (given_up < 6 ? given_up - 1 : 5); }
// a fan that sped up with its speed left alone for 10 s: the group ran on its own for a moment
static int ll_surged(int was, int rpm, DWORD steady_ms) { return steady_ms >= 10000 && was > 0 && rpm > was + was / 4 + 100; }
static void ll_beat(BYTE *pl, const BYTE *master) {
    memset(pl, 0, 240); pl[0] = 0x12; pl[1] = 0x14; memcpy(pl + 8, master, 6); memset(pl + 14, 0x14, 50);
}

// the dongle a reply is from: its own record, else the transmitter's address (open), else the last one known. The
// receiver leaves its own record out at times (TL fans, report 9eca1e542d: 4 records, then 3): taken as no dongle,
// every group looked bound to another one and the lit ones were lost 20 s after they lit. Returns 1 when it was left out
static int dongle_of(BYTE *m, const BYTE *tx, const BYTE *last) {
    static const BYTE none[6];
    if (memcmp(m, none, 6)) return 0;
    memcpy(m, tx && memcmp(tx, none, 6) ? tx : last, 6);
    return 1;
}

// [lianli] removed: the groups removed by hand (their addresses), never added by themselves again
static int removed_by_hand(const char *host) {
    char q[32], all[1100];
    snprintf(q, sizeof(q), "|%s|", host);
    snprintf(all, sizeof(all), "|%s|", cfg_get("lianli", "removed", ""));
    return strstr(all, q) != NULL;
}
void lianli_removed(const char *host) {
    if (!host || !*host || removed_by_hand(host)) return;
    char v[1024]; const char *old = cfg_get("lianli", "removed", "");
    snprintf(v, sizeof(v), "%s%s%s", old, *old ? "|" : "", host);
    cfg_set_and_save("lianli", "removed", v);
}
// a group heard on this PC's dongle is added as a light device by itself, as L-Connect shows it and as OpenRGB's
// controllers are added ([lianli] auto = 0: never); once a run per group, one removed by hand left out
static void auto_add(const ll_dev *d, int n, const BYTE *master) {
    static BYTE seen[LL_GROUPS * 2][6]; static int nseen;
    if (!cfg_geti("lianli", "auto", 1)) return;
    for (int i = 0; i < n; i++) {
        const ll_dev *v = &d[i]; int k = ll_model(v->model), was = 0;
        if (memcmp(v->master, master, 6) || k < 0 || !v->n) continue;   // another PC's group, a model not known
        for (int j = 0; j < nseen && !was; j++) was = !memcmp(seen[j], v->mac, 6);
        if (was) continue;
        if (nseen < LL_GROUPS * 2) memcpy(seen[nseen++], v->mac, 6);
        char host[24], name[64];
        snprintf(host, sizeof(host), "%02x:%02x:%02x:%02x:%02x:%02x", v->mac[0], v->mac[1], v->mac[2], v->mac[3], v->mac[4], v->mac[5]);
        if (removed_by_hand(host)) continue;
        int had = 0;
        for (int id = 1; id <= 64 && !had; id++) {
            char sec[16]; snprintf(sec, sizeof(sec), "dev.%d", id);
            had = !_stricmp(cfg_get(sec, "kind", ""), "lianli") && !_stricmp(cfg_get(sec, "host", ""), host);
        }
        if (had) continue;
        snprintf(name, sizeof(name), "Lian Li %s ×%d", LL_MODELS[k].name, v->n);
        if (ext_add("lianli", host, -1, name, ll_leds(v))) logf_("lianli: added %s (%s) by itself", host, name);
    }
}

#ifndef LL_TEST
static CRITICAL_SECTION cs;
static HANDLE th, stop_ev;
// st: none (no dongle), busy (another program holds it), err (it does not answer), ok; tx: the transmitter, the same
// or off (closed: no speed set)
static struct { const char *st, *tx; int err, txe, reported, n; BYTE master[6]; ll_dev d[LL_GROUPS]; } S = { "none", "off" };

static int dev_path(const wchar_t *pid, wchar_t *out, int cap) {
    HDEVINFO set = SetupDiGetClassDevsW(&ll_guid, NULL, NULL, DIGCF_PRESENT | DIGCF_DEVICEINTERFACE);
    if (set == INVALID_HANDLE_VALUE) return 0;
    int found = 0;
    SP_DEVICE_INTERFACE_DATA id = { sizeof(id) };
    for (DWORD i = 0; !found && SetupDiEnumDeviceInterfaces(set, NULL, &ll_guid, i, &id); i++) {
        BYTE buf[1024]; SP_DEVICE_INTERFACE_DETAIL_DATA_W *dd = (SP_DEVICE_INTERFACE_DETAIL_DATA_W *)buf;
        dd->cbSize = sizeof(*dd);
        if (!SetupDiGetDeviceInterfaceDetailW(set, &id, dd, sizeof(buf), NULL, NULL)) continue;
        wchar_t lo[512]; wcsncpy_s(lo, 512, dd->DevicePath, _TRUNCATE); _wcslwr_s(lo, 512);
        if (wcsstr(lo, pid)) { wcsncpy_s(out, cap, dd->DevicePath, _TRUNCATE); found = 1; }
    }
    SetupDiDestroyDeviceInfoList(set);
    return found;
}

static void timeout_(WINUSB_INTERFACE_HANDLE w, UCHAR pipe, ULONG ms) { WinUsb_SetPipePolicy(w, pipe, PIPE_TRANSFER_TIMEOUT, sizeof(ms), &ms); }
// one read of what is waiting, 0 when nothing came in time, -1 on a failed transfer
static int rd(WINUSB_INTERFACE_HANDLE w, BYTE *b, int n, ULONG ms) {
    ULONG got = 0; timeout_(w, 0x81, ms);
    if (WinUsb_ReadPipe(w, 0x81, b, n, &got, NULL)) return (int)got;
    return GetLastError() == ERROR_SEM_TIMEOUT ? 0 : -1;
}

// the transmitter, open only while some group has a speed set; beat: when the clock last went out, gap: the longest
// time between two of them since the last surge logged
static struct { HANDLE f; WINUSB_INTERFACE_HANDLE w; BYTE master[6]; int ch; DWORD tried, beat, gap; } T = { INVALID_HANDLE_VALUE };
static struct { BYTE pl[240]; int ch, rx; } sent[LL_GROUPS];   // what went out last tick, for the full-speed send when the receiver is lost
static int nsent;
// the groups haku lights (drv_lianli): colours from the devices worker, sent from this thread. todo after close: 1 an
// upload of black still to go, 2 the board's sync to turn back on; fx: the last upload's id, at its time. sfail: the
// board's sync did not go 1 off (asked on), 2 back on (given up), after 10 asks: the window says so
static struct { BYTE mac[6]; int on, todo, tries, synced, stries, sfail; BYTE rgb[LL_LEDS * 3], fx[4]; DWORD at;
    BYTE *raw; int rn, rf; float rs;   // a loop not packed yet (lo_loop)
    int loop, noloop; DWORD noat; } L[LL_GROUPS];   // loop: it plays the loop, not rgb; noloop: times the group did not take one, the last at noat
static struct { BYTE mac[6], t[11], fx[4], z[LL_ZMAX]; int zn; } P[LL_GROUPS];   // each slot's loop packed, this thread's own
static HANDLE rgb_ev;
// a group being bound (ll_bind, from the window; one at a time): st 1 asked, 2 sent (tries rounds so far), 3 bound,
// 4 not (why); rx: the receiver number it is given; at: when it was asked
static struct { BYTE mac[6]; int st, rx, tries; const char *why; DWORD at; } B;
static int bind_ask(const BYTE *m) {   // 0 when one is still going (25 s at most)
    int ok;
    EnterCriticalSection(&cs);
    if ((ok = (B.st != 1 && B.st != 2) || GetTickCount() - B.at > 25000)) { memcpy(B.mac, m, 6); B.st = 1; B.rx = B.tries = 0; B.why = ""; B.at = GetTickCount(); }
    LeaveCriticalSection(&cs);
    return ok;
}
static int lit(const BYTE *mac) {   // under cs: the slot of a group haku lights, or -1
    for (int k = 0; k < LL_GROUPS; k++) if ((L[k].on || L[k].todo) && !memcmp(L[k].mac, mac, 6)) return k;
    return -1;
}

static void tx_state(const char *st, int e) {
    EnterCriticalSection(&cs);
    if (strcmp(S.tx, st) || S.txe != e) logf_("lianli: transmitter %s (%d)", st, e);
    S.tx = st; S.txe = e;
    LeaveCriticalSection(&cs);
}
static void tx_close(const char *st, int e) {
    if (T.w) WinUsb_Free(T.w);
    if (T.f != INVALID_HANDLE_VALUE) CloseHandle(T.f);
    T.w = NULL; T.f = INVALID_HANDLE_VALUE; nsent = 0;
    tx_state(st, e);
}
static int tx_send(int ch, int rx, const BYTE *pl) {
    BYTE f[4][64]; ll_frames(f, ch, rx, pl);
    timeout_(T.w, 0x01, 1000);
    for (int i = 0; i < 4; i++) {
        ULONG put = 0;
        if (!WinUsb_WritePipe(T.w, 0x01, f[i], 64, &put, NULL) || put != 64) { tx_close("err", GetLastError()); return 0; }
        Sleep(1);
    }
    return 1;
}
// the clock broadcast, and (keep_alive) once it is LL_BEAT old again, with the duties last sent
static int clock_out(void) {
    DWORD now = GetTickCount(); BYTE pl[240];
    if (T.beat && now - T.beat > T.gap) T.gap = now - T.beat;
    T.beat = now;
    ll_beat(pl, T.master);
    return tx_send(T.ch, 0xFF, pl);
}
static int keep_alive(void) {
    if (GetTickCount() - T.beat < LL_BEAT) return 1;
    if (!clock_out()) return 0;
    for (int i = 0; i < nsent; i++) if (!tx_send(sent[i].ch, sent[i].rx, sent[i].pl)) return 0;
    return 1;
}
// open the transmitter and ask it which dongle it is: 11 <channel> -> 11 <dongle> <status, above 1 when it is on that
// channel> <firmware>. A failed open is tried again after 10 s
static int tx_open(int ch) {
    if (T.tried && GetTickCount() - T.tried < 10000) return 0;
    T.tried = GetTickCount() | 1;
    wchar_t path[512];
    if (!dev_path(L"vid_0416&pid_8040", path, 512)) { tx_state("none", 0); return 0; }
    T.f = CreateFileW(path, GENERIC_READ | GENERIC_WRITE, FILE_SHARE_READ | FILE_SHARE_WRITE, NULL, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL | FILE_FLAG_OVERLAPPED, NULL);
    if (T.f == INVALID_HANDLE_VALUE || !WinUsb_Initialize(T.f, &T.w)) {
        int e = GetLastError(); T.w = NULL;
        tx_close(e == ERROR_ACCESS_DENIED || e == ERROR_SHARING_VIOLATION ? "busy" : "err", e);
        return 0;
    }
    UCHAR on = 1; WinUsb_SetPipePolicy(T.w, 0x81, AUTO_CLEAR_STALL, 1, &on); WinUsb_SetPipePolicy(T.w, 0x81, ALLOW_PARTIAL_READS, 1, &on);
    BYTE q[64] = { 0x11, (BYTE)ch }, r[64];
    for (int k = 0; k < 3; k++) {
        for (int i = 0; i < 16 && rd(T.w, r, 64, 5) > 0; i++) {}
        ULONG put = 0; timeout_(T.w, 0x01, 1000);
        if (!WinUsb_WritePipe(T.w, 0x01, q, 64, &put, NULL) || put != 64) { tx_close("err", GetLastError()); return 0; }
        int got = rd(T.w, r, 64, 500);
        if (got >= 13 && r[0] == 0x11 && memcmp(r + 1, (BYTE[6]){ 0 }, 6) && (r[7] | r[8] | r[9] || r[10] > 1)) {
            memcpy(T.master, r + 1, 6); T.ch = ch; T.beat = T.gap = 0;
            logf_("lianli: transmitter open, dongle %02x:%02x:%02x:%02x:%02x:%02x on channel %d, firmware %d.%d", r[1], r[2], r[3], r[4], r[5], r[6], ch, r[11], r[12]);
            tx_state("ok", 0);
            return 1;
        }
    }
    tx_close("err", 0);
    return 0;
}

static int ll_want(const ll_dev *v) {
    char k[20]; const BYTE *m = v->mac;
    snprintf(k, sizeof(k), "ll_%02x%02x%02x%02x%02x%02x", m[0], m[1], m[2], m[3], m[4], m[5]);
    int p = v->type || !v->n ? 0 : cfg_geti("fans", k, 0);   // fan groups only, not coolers or light strips
    return p <= 0 ? 0 : p < 30 ? 30 : p > 100 ? 100 : p;     // shortcut: one floor of 30 % for every fan model, above all of their own; per-model floors if one stalls
}

// after each poll: nothing set closes the transmitter (the fans go back to their own speed); otherwise the clock
// broadcast and each set group's duty, every cycle, as the firmware wants them repeated
static void lights(const ll_dev *d, int n, int check);
static void drive(const ll_dev *d, int n) {
    int pct[LL_GROUPS], on[LL_GROUPS], any = 0;
    EnterCriticalSection(&cs);
    int binding = B.st == 1 || B.st == 2;
    for (int i = 0; i < n; i++) any |= ((pct[i] = ll_want(&d[i])) > 0) | (on[i] = lit(d[i].mac) >= 0 || (binding && !memcmp(d[i].mac, B.mac, 6)));
    LeaveCriticalSection(&cs);
    if (!any) { if (T.w) tx_close("off", 0); T.tried = 0; return; }
    int ch = 8;   // shortcut: the first set group's channel for the dongle's own; every receiver seen so far reports one channel
    for (int i = 0; i < n; i++) if ((pct[i] || on[i]) && d[i].ch >= 1 && d[i].ch <= 39) { ch = d[i].ch; break; }
    if (!T.w && !tx_open(ch)) return;
    BYTE pl[240];
    if (!clock_out()) return;
    int k = 0;
    for (int i = 0, slot = 0; i < n; i++) {
        if (memcmp(d[i].master, T.master, 6)) continue;
        slot++;
        if (!pct[i] || k >= LL_GROUPS || !ll_addr_ok(&d[i])) continue;
        ll_speed(pl, &d[i], T.master, slot, (pct[i] * 255 + 50) / 100);
        if (k >= nsent || memcmp(sent[k].pl, pl, 240)) logf_("lianli: %02x:%02x:%02x:%02x:%02x:%02x set to %d %% (slot %d)", d[i].mac[0], d[i].mac[1], d[i].mac[2], d[i].mac[3], d[i].mac[4], d[i].mac[5], pct[i], slot);
        if (!tx_send(d[i].ch, d[i].rx, pl)) return;
        memcpy(sent[k].pl, pl, 240); sent[k].ch = d[i].ch; sent[k].rx = d[i].rx; k++;
    }
    nsent = k;
    lights(d, n, 1);
}

// colours to the lit groups bound to this dongle: an upload when they changed, or (check, after a poll) again when
// the group still shows another effect 2 s on (5 times at most). A group following the board's ARGB ignores uploads:
// its sync goes off first, once a second until it reports so
static void lights(const ll_dev *d, int n, int check) {
    if (!T.w) return;
    DWORD now = GetTickCount();
    for (int i = 0, idx = 0; i < n; i++) {
        if (memcmp(d[i].master, T.master, 6)) continue;
        int slot = idx++, leds = ll_leds(&d[i]);
        EnterCriticalSection(&cs);
        int k = lit(d[i].mac);
        BYTE rgb[LL_LEDS * 3], was[4]; int todo = 0, tries = 0, stries = 0; DWORD at = 0;
        if (k >= 0) { memcpy(rgb, L[k].rgb, sizeof(rgb)); memcpy(was, L[k].fx, 4); todo = L[k].todo; tries = L[k].tries; stries = L[k].stries; at = L[k].at; }
        if (k >= 0 && L[k].sfail == 1 && todo != 2 && !d[i].sync) L[k].sfail = 0;   // its sync went off after all
        LeaveCriticalSection(&cs);
        if (k < 0 || !leds) continue;
        BYTE pl[LL_UPFRAMES][240], fx[4];
        if (todo == 2 || d[i].sync) {   // 2: let go, back to the board's ARGB
            int on = todo == 2, done = on && d[i].sync;
            if (!done && !check) continue;
            if (!done && stries < 10) {   // the command number taken last, plus one; 254 and 255 are not used
                ll_sync(pl[0], &d[i], T.master, T.ch, slot, d[i].seq + 1 >= 254 ? 1 : d[i].seq + 1, on);
                if (!tx_send(d[i].ch, d[i].rx, pl[0])) return;
                Sleep(10);
                if (!stries) logf_("lianli: %02x:%02x:%02x:%02x:%02x:%02x board ARGB sync %s asked (index %d)", d[i].mac[0], d[i].mac[1], d[i].mac[2], d[i].mac[3], d[i].mac[4], d[i].mac[5], on ? "on" : "off", slot);
            }
            EnterCriticalSection(&cs);
            if (!on) L[k].synced = 1;
            if (done || ++L[k].stries > 10) {   // asking off goes on in rounds of 10; asking on gives up after one
                if (!done && !L[k].sfail) logf_("lianli: %02x:%02x:%02x:%02x:%02x:%02x board ARGB sync did not go %s after 10 asks", d[i].mac[0], d[i].mac[1], d[i].mac[2], d[i].mac[3], d[i].mac[4], d[i].mac[5], on ? "on" : "off");
                L[k].sfail = done ? 0 : on ? 2 : 1; L[k].stries = 0; if (on) L[k].todo = 0;
            }
            LeaveCriticalSection(&cs);
            continue;
        }
        EnterCriticalSection(&cs);
        BYTE *raw = L[k].raw; int rn = L[k].rn, rf = L[k].rf; float rs = L[k].rs; L[k].raw = NULL;
        int want = L[k].loop && !todo, loop = want && (!L[k].noloop || now - L[k].noat >= ll_loop_wait(L[k].noloop));
        LeaveCriticalSection(&cs);
        if (raw) {
            int shown = 0; memcpy(P[k].mac, d[i].mac, 6);
            P[k].zn = want ? ll_fit(P[k].z, P[k].t, &d[i], raw, rn, rf, rs, leds, &shown) : 0;
            if (P[k].zn) ll_id(P[k].z, P[k].zn, P[k].t, P[k].fx);
            if (want) logf_(P[k].zn ? "lianli: %02x:%02x:%02x:%02x:%02x:%02x loop of %.1f s, %d of %d frames, %d bytes" : "lianli: %02x:%02x:%02x:%02x:%02x:%02x a loop of %.1f s does not fit (%d of %d frames, %d bytes): frame by frame",
                            d[i].mac[0], d[i].mac[1], d[i].mac[2], d[i].mac[3], d[i].mac[4], d[i].mac[5], rs, shown, rf, P[k].zn);
            free(raw);
        }
        loop = loop && P[k].zn && !memcmp(P[k].mac, d[i].mac, 6) && P[k].t[5] == (BYTE)leds;
        int fr = loop ? (P[k].zn + 219) / 220 + 1 : ll_rgb(pl, &d[i], T.master, rgb, leds, fx);
        if (!fr) continue;
        if (loop) { memcpy(fx, P[k].fx, 4); ll_pkt(pl[0], &d[i], T.master, P[k].z, P[k].zn, P[k].t, fx, 0, fr); }
        int again = !memcmp(fx, was, 4);
        if (again && loop && !memcmp(d[i].fx, fx, 4)) { EnterCriticalSection(&cs); L[k].noloop = 0; LeaveCriticalSection(&cs); }   // it plays
        if (again && !(check && memcmp(d[i].fx, fx, 4) && now - at >= 2000)) continue;
        if (again && tries >= 5) continue;
        if (again && ++tries == 5) {
            logf_("lianli: %02x:%02x:%02x:%02x:%02x:%02x does not take the %s (sent %02x%02x%02x%02x, it shows %02x%02x%02x%02x)", d[i].mac[0], d[i].mac[1], d[i].mac[2], d[i].mac[3], d[i].mac[4], d[i].mac[5],
                  loop ? "loop: frame by frame for now" : "colours", fx[0], fx[1], fx[2], fx[3], d[i].fx[0], d[i].fx[1], d[i].fx[2], d[i].fx[3]);
            if (loop) { EnterCriticalSection(&cs); L[k].noloop++; L[k].noat = now; LeaveCriticalSection(&cs); continue; }
        }
        if (!keep_alive()) return;   // a loop's upload takes over half a second; not in the middle of one
        for (int r = 0; r < 4; r++) { if (!tx_send(d[i].ch, d[i].rx, pl[0])) return; Sleep(20); }   // the header 4 times, as L-Connect does
        for (int f = 1; f < fr; f++) {
            if (loop) ll_pkt(pl[1], &d[i], T.master, P[k].z, P[k].zn, P[k].t, fx, f, fr);
            if (!tx_send(d[i].ch, d[i].rx, pl[loop ? 1 : f])) return;
        }
        Sleep(10);
        EnterCriticalSection(&cs);
        memcpy(L[k].fx, fx, 4); L[k].at = GetTickCount(); L[k].tries = again ? tries : 0;
        if (L[k].todo == 1 && !memcmp(L[k].rgb, rgb, sizeof(rgb))) L[k].todo = 0;
        LeaveCriticalSection(&cs);
    }
}

// the receiver is lost: what was set can no longer be checked, so the set groups go to full speed, then the transmitter
// closes and the fans run on their own
static void drive_lost(void) {
    if (!T.w) return;
    int k = nsent;
    for (int i = 0; i < k; i++) {
        for (int f = 17; f < 21; f++) if (sent[i].pl[f]) sent[i].pl[f] = 255;
        if (!tx_send(sent[i].ch, sent[i].rx, sent[i].pl)) break;
    }
    logf_("lianli: receiver lost, %d set group(s) sent to full speed", k);
    if (T.w) tx_close("off", 0);
}

// after each poll, while a group is being bound: the bind command 6 times (30 ms apart, as lian-li-linux does) each
// second until the group reports this dongle, the receiver number given and the dongle's channel; 5 rounds at most,
// 20 s at most from the ask (no transmitter, the group not heard)
static void bind_step(const ll_dev *d, int n) {
    EnterCriticalSection(&cs);
    int st = B.st, rx = B.rx, tries = B.tries; BYTE m[6]; memcpy(m, B.mac, 6); DWORD at = B.at;
    LeaveCriticalSection(&cs);
    if (st != 1 && st != 2) return;
    const ll_dev *v = NULL; int before = 0, all = 0;
    for (int i = 0; i < n; i++)
        if (!memcmp(d[i].mac, m, 6)) v = &d[i];
        else if (T.w && !memcmp(d[i].master, T.master, 6)) { all++; if (!v) before++; }
    const char *why = NULL; BYTE pl[240];
    if (!T.w) why = GetTickCount() - at > 20000 ? "tx" : NULL;
    else if (st == 2 && v && !memcmp(v->master, T.master, 6) && v->rx == rx && v->ch == T.ch) {
        ll_savepkt(pl, T.master);
        for (int r = 0; r < 3; r++) { if (!tx_send(T.ch, 0xFF, pl)) break; Sleep(200); }
        logf_("lianli: %02x:%02x:%02x:%02x:%02x:%02x bound to this dongle as receiver %d on channel %d", m[0], m[1], m[2], m[3], m[4], m[5], rx, T.ch);
        EnterCriticalSection(&cs); B.st = 3; LeaveCriticalSection(&cs);
        return;
    }
    else if (tries >= 5 || GetTickCount() - at > 20000) why = v ? "no" : "gone";
    else if (st == 1 && v && !ll_bindable(v, T.master)) why = "taken";
    else if (st == 1 && v && !(rx = ll_free_rx(d, n, T.master))) why = "full";
    else {
        if (v) {
            int slot = 1 + (memcmp(v->master, T.master, 6) ? all : before);
            ll_bindpkt(pl, v, T.master, rx, T.ch, slot);
            if (!tries) logf_("lianli: %02x:%02x:%02x:%02x:%02x:%02x binding as receiver %d, channel %d, slot %d (it reported %d on %d)", m[0], m[1], m[2], m[3], m[4], m[5], rx, T.ch, slot, v->rx, v->ch);
            for (int r = 0; r < 6; r++) { if (!tx_send(v->ch >= 1 && v->ch <= 39 ? v->ch : T.ch, 0xFF, pl)) break; Sleep(30); }   // the channel it is on; the payload's address picks it
        }
        if (v || st == 2) tries++;   // not heard before the first round: waits for it (up to the 20 s)
        EnterCriticalSection(&cs); B.st = v || st == 2 ? 2 : 1; B.rx = rx; B.tries = tries; LeaveCriticalSection(&cs);
        return;
    }
    if (!why) return;
    logf_("lianli: %02x:%02x:%02x:%02x:%02x:%02x not bound (%s, %d round(s))", m[0], m[1], m[2], m[3], m[4], m[5], why, tries);
    EnterCriticalSection(&cs); B.st = 4; B.why = why; LeaveCriticalSection(&cs);
}

// a group of haku's (its light device switched on, or a speed set for it) that lost its pairing (to no dongle, or to
// this one with an address it cannot have) is paired back as the Pair button does, at each start and when it loses
// it again (report 3fae97be02: a TL group lost again); [lianli] auto_pair = 0: only by the button. Another program
// holding the dongle keeps the transmitter from opening, so nothing is sent then.
static int ll_mine(const ll_dev *v) {
    if (ll_want(v) > 0) return 1;
    char host[24]; const BYTE *m = v->mac;
    snprintf(host, sizeof(host), "%02x:%02x:%02x:%02x:%02x:%02x", m[0], m[1], m[2], m[3], m[4], m[5]);
    for (int id = 1; id <= 64; id++) {
        char sec[16]; snprintf(sec, sizeof(sec), "dev.%d", id);
        if (!_stricmp(cfg_get(sec, "kind", ""), "lianli") && !_stricmp(cfg_get(sec, "host", ""), host)) return strcmp(cfg_get(sec, "enabled", "1"), "0") != 0;
    }
    return 0;
}
static void auto_bind(const ll_dev *d, int n, const BYTE *master) {
    static struct { BYTE mac[6]; int asked; DWORD at; } A[LL_GROUPS]; static int na;
    EnterCriticalSection(&cs); int busy = B.st == 1 || B.st == 2; LeaveCriticalSection(&cs);
    if (busy || !cfg_geti("lianli", "auto_pair", 1)) return;
    for (int i = 0; i < n; i++) {
        const ll_dev *v = &d[i];
        if (!v->n || !ll_bindable(v, master) || !ll_mine(v)) continue;
        int k = 0;
        while (k < na && memcmp(A[k].mac, v->mac, 6)) k++;
        if (k == na) { if (na == LL_GROUPS) continue; memcpy(A[na].mac, v->mac, 6); A[na].asked = 0; na++; }
        DWORD now = GetTickCount();
        if (!ll_auto_due(A[k].asked, now - A[k].at) || !bind_ask(v->mac)) continue;
        A[k].asked++; A[k].at = now;
        logf_("lianli: %02x:%02x:%02x:%02x:%02x:%02x lost its pairing: pairing it back by itself (%d of 3 this run)", v->mac[0], v->mac[1], v->mac[2], v->mac[3], v->mac[4], v->mac[5], A[k].asked);
        return;   // one at a time
    }
}

// the first replies of a run go to the log as they came, for receivers whose firmware answers otherwise, and then
// (up to 40 more) each reply where a fan's rpm turns 0 or comes back
static int dumps = 6, changes = 40, fail_e;
static unsigned long long zero_was;
static const char *fail_at = "";
static void dump(const BYTE *r, int len, int pages, int n) {
    static char h[(4 + 10 * REC) * 3 + 1]; int k = len < 4 + 10 * REC ? len : 4 + 10 * REC;
    for (int i = 0; i < k; i++) sprintf(h + i * 3, "%02x ", r[i]);
    logf_("lianli: asked %d page(s), %d bytes back, %d device(s) read: %s", pages, len, n, h);
}

// each reply: a set group's fan that sped up by itself goes to the log (20 a run), so a report shows whether it still does
static void surges(const ll_dev *d, int n) {
    static struct { BYTE mac[6]; int want, rpm[4]; DWORD at; } R[LL_GROUPS]; static int nr, told;
    DWORD now = GetTickCount();
    for (int i = 0; i < n; i++) {
        const ll_dev *v = &d[i]; int k = 0;
        while (k < nr && memcmp(R[k].mac, v->mac, 6)) k++;
        if (k == nr) { if (nr == LL_GROUPS) continue; memcpy(R[nr++].mac, v->mac, 6); }
        int want = ll_want(v);   // not the duty it reports: a group on its own reports its own
        if (!T.w || !want || want != R[k].want) { R[k].want = want; R[k].at = now; }
        for (int f = 0; f < v->n; f++) if (told < 20 && ll_surged(R[k].rpm[f], v->rpm[f], now - R[k].at)) {
            told++;
            logf_("lianli: %02x:%02x:%02x:%02x:%02x:%02x fan %d sped up by itself, %d to %d rpm at duty %d (clock at most %lu ms apart)", v->mac[0], v->mac[1], v->mac[2], v->mac[3], v->mac[4], v->mac[5], f + 1, R[k].rpm[f], v->rpm[f], v->duty[f], T.gap);
            T.gap = 0; break;
        }
        memcpy(R[k].rpm, v->rpm, sizeof(v->rpm));
    }
}

// one poll: drop what is stale, ask, gather the reply until it pauses; the device count read decides the next page count
static int poll(WINUSB_INTERFACE_HANDLE w, int *pages) {
    static BYTE r[26 * 512]; BYTE q[64] = { 0x10, (BYTE)*pages }, junk[512];
    int stale = 0;
    for (int i = 0, g; i < 64 && (g = rd(w, junk, sizeof(junk), 5)) > 0; i++) stale += g;
    ULONG put = 0; timeout_(w, 0x01, 1000);
    if (!WinUsb_WritePipe(w, 0x01, q, sizeof(q), &put, NULL) || put != sizeof(q)) { fail_e = GetLastError(); fail_at = "writing the request"; return -1; }
    int len = 0, cap = *pages * 512, got;
    for (ULONG ms = 100; len < cap && (got = rd(w, r + len, cap - len < 64 ? cap - len : 64, ms)) > 0; ms = 10) len += got;
    if (got < 0) { fail_e = GetLastError(); fail_at = "reading the reply"; return -1; }
    ll_dev d[LL_GROUPS]; BYTE m[6] = { 0 }; int rep = 0, n = ll_parse(r, len, *pages, d, LL_GROUPS, m, &rep);
    unsigned long long z = 0;   // one bit per fan reading 0 rpm
    for (int i = 0; i < n; i++) for (int f = 0; f < d[i].n; f++) if (!d[i].rpm[f]) z |= 1ull << (i * 4 + f);
    if (dumps > 0 || (n >= 0 && z != zero_was && changes > 0)) {
        if (dumps > 0) dumps--; else changes--;
        if (stale) logf_("lianli: %d stale bytes dropped first", stale);
        dump(r, len, *pages, n);
    }
    if (n >= 0) zero_was = z;
    if (n < 0) return 0;
    static ll_kept kept[LL_GROUPS]; static int nkept, told;
    for (int i = 0; i < n; i++) {
        int k = 0, had = d[i].n;
        while (k < nkept && memcmp(kept[k].v.mac, d[i].mac, 6)) k++;
        if (k == nkept) { if (nkept < LL_GROUPS) { kept[nkept].v = d[i]; kept[nkept++].at = GetTickCount(); } continue; }
        if (!ll_steady(&kept[k], &d[i], GetTickCount()) || told >= 20) continue;
        logf_("lianli: %02x:%02x:%02x:%02x:%02x:%02x named %d of its %d fans this time: kept as it was", d[i].mac[0], d[i].mac[1], d[i].mac[2], d[i].mac[3], d[i].mac[4], d[i].mac[5], had, d[i].n);
        if (told++ < 5) dump(r, len, *pages, n);
    }
    *pages = rep > 10 ? (rep + 9) / 10 > 26 ? 26 : (rep + 9) / 10 : 1;
    static int left_out;   // logged on each change, not each second
    int lo = dongle_of(m, T.w ? T.master : NULL, S.master);   // S.master: written by this thread only
    if (lo != left_out) { left_out = lo; logf_("lianli: the receiver %s its own record", lo ? "left out" : "named again"); }
    EnterCriticalSection(&cs);
    if (strcmp(S.st, "ok") || S.n != n) logf_("lianli: %d group(s) heard, %d record(s) reported", n, rep);
    S.st = "ok"; S.err = 0; S.reported = rep; S.n = n; memcpy(S.master, m, 6); memcpy(S.d, d, sizeof(ll_dev) * n);
    LeaveCriticalSection(&cs);
    surges(d, n);
    drive(d, n);
    bind_step(d, n);
    auto_bind(d, n, m);
    auto_add(d, n, m);
    return 1;
}

static void set_state(const char *st, int err, const char *at) {
    EnterCriticalSection(&cs);
    if (strcmp(S.st, st) || S.err != err) logf_("lianli: %s (%d)%s%s", st, err, *at ? " " : "", at);
    S.st = st; S.err = err; S.n = 0;
    LeaveCriticalSection(&cs);
}

static void lights_now(void) {
    ll_dev d[LL_GROUPS]; int n;
    EnterCriticalSection(&cs); n = S.n; memcpy(d, S.d, sizeof(ll_dev) * n); LeaveCriticalSection(&cs);
    lights(d, n, 0);
}
// the rest of the cycle that began at `from`; colours that come meanwhile go out at once, the clock when due. 0: stopping
static int tick(DWORD from) {
    for (DWORD due = from + LL_CYCLE, now; (int)(due - (now = GetTickCount())) > 0;) {
        HANDLE h[2] = { stop_ev, rgb_ev };
        DWORD ms = ll_wait(now, due, T.beat, T.w != NULL), w = WaitForMultipleObjects(2, h, FALSE, ms);
        if (w == WAIT_OBJECT_0) return 0;
        if (w == WAIT_OBJECT_0 + 1) lights_now();
        else if (w != WAIT_TIMEOUT) break;
        if (T.w) keep_alive();
    }
    return WaitForSingleObject(stop_ev, 0) == WAIT_TIMEOUT;
}

static unsigned __stdcall ll_thread(void *arg) {
    (void)arg;
    do {
        wchar_t path[512];
        if (!dev_path(L"vid_0416&pid_8041", path, 512)) { set_state("none", 0, ""); continue; }
        HANDLE f = CreateFileW(path, GENERIC_READ | GENERIC_WRITE, FILE_SHARE_READ | FILE_SHARE_WRITE, NULL, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL | FILE_FLAG_OVERLAPPED, NULL);
        WINUSB_INTERFACE_HANDLE w = NULL;
        if (f == INVALID_HANDLE_VALUE || !WinUsb_Initialize(f, &w)) {
            int e = GetLastError(); const char *at = f == INVALID_HANDLE_VALUE ? "opening the device" : "starting WinUSB";
            if (f != INVALID_HANDLE_VALUE) CloseHandle(f);
            set_state(e == ERROR_ACCESS_DENIED || e == ERROR_SHARING_VIOLATION ? "busy" : "err", e, at);
            continue;
        }
        UCHAR on = 1; WinUsb_SetPipePolicy(w, 0x81, AUTO_CLEAR_STALL, 1, &on); WinUsb_SetPipePolicy(w, 0x81, ALLOW_PARTIAL_READS, 1, &on);
        USB_INTERFACE_DESCRIPTOR id = { 0 }; WinUsb_QueryInterfaceSettings(w, 0, &id);
        char pp[160] = ""; int pn = 0;
        for (UCHAR i = 0; i < id.bNumEndpoints && i < 8; i++) {
            WINUSB_PIPE_INFORMATION pi;
            if (WinUsb_QueryPipe(w, 0, i, &pi)) pn += snprintf(pp + pn, sizeof(pp) - pn, " %02x:%s/%d", pi.PipeId, pi.PipeType == UsbdPipeTypeBulk ? "bulk" : pi.PipeType == UsbdPipeTypeInterrupt ? "int" : "other", pi.MaximumPacketSize);
        }
        logf_("lianli: receiver open, pipes%s", pn ? pp : " none");
        int pages = 1, silent = 0, r; DWORD from;
        do {
            from = GetTickCount();
            r = poll(w, &pages);
            if (r > 0) silent = 0;
            else if (r < 0 || ++silent >= 6) { set_state("err", r < 0 ? fail_e : 0, r < 0 ? fail_at : "no reply read in 5 s"); drive_lost(); break; }   // gone, or no answer for 5 s: open again
        } while (tick(from));
        WinUsb_Free(w); CloseHandle(f);
        lights_now();   // what the light devices left on the way out (black on quit)
        if (T.w) tx_close("off", 0);   // stopping: the fans keep their duty until they miss the clock, then run on their own
    } while (WaitForSingleObject(stop_ev, 5000) == WAIT_TIMEOUT);
    return 0;
}

void ll_start(void) {
    InitializeCriticalSection(&cs);
    stop_ev = CreateEventW(NULL, TRUE, FALSE, NULL);
    rgb_ev = CreateEventW(NULL, FALSE, FALSE, NULL);
    th = (HANDLE)_beginthreadex(NULL, 0, ll_thread, NULL, 0, NULL);
}

void ll_stop(void) {
    if (!th) return;
    SetEvent(stop_ev); WaitForSingleObject(th, 3000); CloseHandle(th); th = NULL;
}

static int mac_s(char *o, const BYTE *m) { return sprintf(o, "%02x:%02x:%02x:%02x:%02x:%02x", m[0], m[1], m[2], m[3], m[4], m[5]); }
// {"st":..,"err":..,"rep":..,"g":[{"mac","own":bound to this dongle (or the reply named no dongle: TL receivers leave it out),"ch","type","n","rpm":[],"pct":[],
// "sync":1 its board ARGB sync would not go off for haku's colours, 2 would not go back on when haku let go (only then),
// "free":1 bound to no dongle or lost its address here (it can be bound)}], "bd":{"mac","st": run, ok, or why not: tx no gone taken full}}
int ll_json(char *out, int cap) {
    if (!th) return jcat(out, cap, 0, "{\"st\":\"none\"}");
    EnterCriticalSection(&cs);
    int n = jcat(out, cap, 0, "{\"st\":\"%s\",\"err\":%d,\"tx\":\"%s\",\"txe\":%d,\"rep\":%d,\"g\":[", S.st, S.err, S.tx, S.txe, S.reported);
    for (int i = 0; i < S.n && n < cap - 200; i++) {
        const ll_dev *v = &S.d[i]; char a[18];
        mac_s(a, v->mac);
        n = jcat(out, cap, n, "%s{\"mac\":\"%s\",\"own\":%d,\"ch\":%d,\"type\":%d,\"n\":%d,\"rpm\":[", i ? "," : "", a, !memcmp(S.master, (BYTE[6]){ 0 }, 6) || !memcmp(v->master, S.master, 6), v->ch, v->type, v->n);
        for (int f = 0; f < v->n; f++) n = jcat(out, cap, n, "%s%d", f ? "," : "", v->rpm[f]);
        n = jcat(out, cap, n, "],\"pct\":[");
        for (int f = 0; f < v->n; f++) n = jcat(out, cap, n, "%s%d", f ? "," : "", (v->duty[f] * 100 + 127) / 255);
        n = jcat(out, cap, n, "]");
        if (ll_bindable(v, S.master)) n = jcat(out, cap, n, ",\"free\":1");
        for (int k = 0; k < LL_GROUPS; k++)
            if (!memcmp(L[k].mac, v->mac, 6) && (L[k].sfail == 1 && L[k].on && v->sync || L[k].sfail == 2 && !v->sync)) { n = jcat(out, cap, n, ",\"sync\":%d", L[k].sfail); break; }
        n = jcat(out, cap, n, "}");
    }
    n = jcat(out, cap, n, "]");
    if (B.st) { char a[18]; mac_s(a, B.mac); n = jcat(out, cap, n, ",\"bd\":{\"mac\":\"%s\",\"st\":\"%s\"}", a, B.st < 3 ? "run" : B.st == 3 ? "ok" : B.why); }
    n = jcat(out, cap, n, "}");
    LeaveCriticalSection(&cs);
    return n;
}

// a light device per fan group bound to the dongle (host: its address), its LEDs as the model has them
static int ll_mac(const char *s, BYTE *m) {
    unsigned v[6];
    if (sscanf_s(s, "%x:%x:%x:%x:%x:%x", &v[0], &v[1], &v[2], &v[3], &v[4], &v[5]) != 6) return 0;
    for (int i = 0; i < 6; i++) m[i] = (BYTE)v[i];
    return 1;
}
// the window's Pair button: a group to bind to this dongle (bind_step does it); 0 when one is still going (25 s at most)
int ll_bind(const char *mac) {
    BYTE m[6];
    return th && ll_mac(mac, m) && bind_ask(m);
}
static const ll_dev *heard(const BYTE *mac) {   // under cs: the group as last read, bound to this dongle (any: none known yet)
    int any = !memcmp(S.master, (BYTE[6]){ 0 }, 6);
    for (int i = 0; i < S.n; i++) if (!memcmp(S.d[i].mac, mac, 6) && (any || !memcmp(S.d[i].master, S.master, 6))) return &S.d[i];
    return NULL;
}
static int lo_open(ext_dev *d) {
    BYTE m[6]; int k = -1, leds = 0, fans = 0, model = -1;
    if (!th || !ll_mac(d->host, m)) return 0;
    EnterCriticalSection(&cs);
    const ll_dev *v = heard(m);
    if (v && (leds = ll_leds(v)) > 0) {
        fans = v->n; model = ll_model(v->model);
        if ((k = lit(m)) < 0) for (k = 0; k < LL_GROUPS && (L[k].on || L[k].todo); k++) {}
        for (int j = 0; j < LL_GROUPS; j++) if (!memcmp(L[j].mac, m, 6)) L[j].sfail = 0;   // lit again: an old give-up is past
        if (k < LL_GROUPS) { free(L[k].raw); memset(&L[k], 0, sizeof(L[k])); memcpy(L[k].mac, m, 6); L[k].on = 1; } else k = -1;
    }
    LeaveCriticalSection(&cs);
    if (k < 0) { snprintf(d->info, sizeof(d->info), "Lian Li · %s", v ? "the fan model is not known" : "the group is not heard"); return 0; }
    d->nleds = leds; d->priv = (void *)(INT_PTR)(k + 1);
    snprintf(d->info, sizeof(d->info), "Lian Li · %d × %s · wireless", fans, LL_MODELS[model].name);
    SetEvent(rgb_ev);
    return 1;
}
static int lo_send(ext_dev *d, const rgbf *c, int n) {
    int k = (int)(INT_PTR)d->priv - 1, ok;
    BYTE rgb[LL_LEDS * 3] = { 0 };
    for (int i = 0; i < n && i < LL_LEDS; i++) { rgb[i * 3] = to8(c[i].r); rgb[i * 3 + 1] = to8(c[i].g); rgb[i * 3 + 2] = to8(c[i].b); }
    EnterCriticalSection(&cs);
    if ((ok = heard(L[k].mac) != NULL) && memcmp(L[k].rgb, rgb, sizeof(rgb))) { memcpy(L[k].rgb, rgb, sizeof(rgb)); SetEvent(rgb_ev); }
    LeaveCriticalSection(&cs);
    return ok;
}
static void lo_loop(ext_dev *d, BYTE *rgb, int n, int nf, float secs) {
    int k = (int)(INT_PTR)d->priv - 1;
    if (k < 0) { free(rgb); return; }
    EnterCriticalSection(&cs);
    free(L[k].raw);
    L[k].raw = rgb; L[k].rn = n; L[k].rf = nf; L[k].rs = secs; L[k].loop = rgb != NULL;
    LeaveCriticalSection(&cs);
    SetEvent(rgb_ev);
}
// off: black goes out after close; restore: the board's ARGB sync back on if haku turned it off
static void lo_leave(ext_dev *d, int how) {
    int k = (int)(INT_PTR)d->priv - 1;
    if (k < 0) return;
    EnterCriticalSection(&cs);
    if (how != LEAVE_KEEP) L[k].loop = 0;
    if (how == LEAVE_OFF) { memset(L[k].rgb, 0, sizeof(L[k].rgb)); L[k].todo = 1; }
    else if (how == LEAVE_RESTORE && L[k].synced) L[k].todo = 2;
    LeaveCriticalSection(&cs);
    SetEvent(rgb_ev);
}
static void lo_close(ext_dev *d) {
    int k = (int)(INT_PTR)d->priv - 1;
    if (k < 0) return;
    EnterCriticalSection(&cs); L[k].on = 0; LeaveCriticalSection(&cs);
    d->priv = NULL;
}
static void lo_discover(int ms, void (*found)(const disc_t *)) {
    (void)ms;
    disc_t x[LL_GROUPS]; int n = 0;
    if (!th) return;
    EnterCriticalSection(&cs);
    for (int i = 0; i < S.n; i++) {
        const ll_dev *v = &S.d[i]; int k = ll_model(v->model);
        if (memcmp(v->master, S.master, 6) || k < 0 || !v->n) continue;
        disc_t *o = &x[n++]; memset(o, 0, sizeof(*o)); strcpy_s(o->kind, sizeof(o->kind), "lianli");
        mac_s(o->host, v->mac); o->sub = -1; o->nleds = ll_leds(v);
        snprintf(o->name, sizeof(o->name), "Lian Li %s ×%d", LL_MODELS[k].name, v->n);
        snprintf(o->info, sizeof(o->info), "Lian Li · %d × %s · wireless", v->n, LL_MODELS[k].name);
    }
    LeaveCriticalSection(&cs);
    for (int i = 0; i < n; i++) found(&x[i]);
}
const ext_driver drv_lianli = { "lianli", "Lian Li Wireless", 2, 1, lo_open, lo_send, lo_leave, lo_close, lo_discover, lo_loop };

#else   // cl /DLL_TEST src\lianli.c: the reply parser, on records laid out as in the projects the layout comes from
#include <assert.h>
#include <stdlib.h>
// tinyuz's own memory decoder (tuz_dec.c, tuz_decompress_mem), cut to what the stream uses, to check tuz_pack
typedef struct { const BYTE *p, *end; unsigned bits, n; } tz_r;
// settings and ext_add as auto_add sees them: a few keys in memory
static char K[32][2][1100]; static int nk, adds;
static char *kv(const char *sec, const char *key, int make) {
    char k[64]; snprintf(k, sizeof(k), "%s/%s", sec, key);
    for (int i = 0; i < nk; i++) if (!strcmp(K[i][0], k)) return K[i][1];
    if (!make || nk >= 32) return NULL;
    strcpy_s(K[nk][0], sizeof(K[nk][0]), k); K[nk][1][0] = 0; return K[nk++][1];
}
const char *cfg_get(const char *sec, const char *key, const char *def) { char *v = kv(sec, key, 0); return v ? v : def; }
int cfg_geti(const char *sec, const char *key, int def) { char *v = kv(sec, key, 0); return v ? atoi(v) : def; }
void cfg_set_and_save(const char *sec, const char *key, const char *v) { strcpy_s(kv(sec, key, 1), 1100, v); }
int ext_add(const char *kind, const char *host, int sub, const char *name, int leds) {
    (void)sub; (void)name; (void)leds; char sec[16]; snprintf(sec, sizeof(sec), "dev.%d", ++adds);
    cfg_set_and_save(sec, "kind", kind); cfg_set_and_save(sec, "host", host); return adds;
}
void logf_(const char *f, ...) { (void)f; }
static int tz_get(tz_r *s, int k) {   // k type bits, LSB first
    int v = 0;
    for (int i = 0; i < k; i++) { if (!s->n) { assert(s->p < s->end); s->bits = *s->p++; s->n = 8; } v |= (s->bits & 1) << i; s->bits >>= 1; s->n--; }
    return v;
}
static unsigned tz_len(tz_r *s, int rb) {
    unsigned v = 0;
    for (;;) { int b = tz_get(s, rb); v = (v << (rb - 1)) + (b & ((1 << (rb - 1)) - 1)); if (!(b & 1 << (rb - 1))) return v; v++; }
}
static int tuz_unpack(const BYTE *in, int n, BYTE *out, int cap) {
    tz_r s = { in + 4, in + n }; BYTE *o = out; unsigned back = 1; int lit = 0;
    for (;;) {
        if (!(tz_get(&s, 1) & 1)) {
            unsigned len = tz_len(&s, 2), pos;
            if (lit && tz_get(&s, 1)) pos = back;
            else { assert(s.p < s.end); pos = *s.p++; if (pos >= 128) pos = ((pos & 127) | tz_len(&s, 3) << 7) + 128; len += pos > 2687; }
            lit = 0;
            if (pos) {
                len += 2; back = pos;
                assert(pos <= (unsigned)(o - out) && (int)len <= cap - (int)(o - out));
                while (len--) { *o = o[-(int)pos]; o++; }
            } else if (len == 1) {
                unsigned k = tz_len(&s, 3) + 15;
                assert((int)k <= s.end - s.p && (int)k <= cap - (int)(o - out));
                memcpy(o, s.p, k); o += k; s.p += k; lit = 1;
            } else { assert(len == 3); back = 1; s.n = 0; return (int)(o - out); }
        } else { assert(o < out + cap && s.p < s.end); *o++ = *s.p++; lit = 1; }
    }
}
static void tz_round(const BYTE *in, int n) {
    static BYTE z[8192], back[8192]; int zn = tuz_pack(in, n, z, sizeof(z));
    assert(zn > 4 && tuz_unpack(z, zn, back, sizeof(back)) == n && !memcmp(in, back, n));
    unsigned dmax = z[0] | z[1] << 8 | z[2] << 16 | z[3] << 24; assert(dmax >= 1 && dmax <= 4096);
}
int main(void) {
    static const BYTE dongle[6] = { 0xbf, 0x3d, 0xca, 0xe5, 0x66, 0xe4 }, ga[6] = { 0x7c, 0x9c, 0x06, 0xf5, 0x17, 0xe1 };
    BYTE r[4 + 3 * REC] = { 0x10, 3 }, m[6] = { 0 }; ll_dev d[4]; int rep;
    BYTE *p = r + 4;   // the dongle's own record
    memcpy(p, dongle, 6); p[12] = 8; p[18] = 0xFF; p[41] = 0x1C;
    p += REC;          // a group of 3, chained from the right, rpm with flag bits in the high nibble
    memcpy(p, ga, 6); memcpy(p + 6, dongle, 6); p[12] = 8; p[13] = 2; p[19] = 13; p[41] = 0x1C;
    memcpy(p + 28, (BYTE[]){ 0x66, 0x72, 0x06, 0x80, 0x07, 0x1c, 0, 0 }, 8); memcpy(p + 36, (BYTE[]){ 201, 201, 201, 0 }, 4);
    p += REC;          // a bad marker: skipped
    memcpy(p, ga, 6); p[41] = 0;
    {   // the dongle when the reply leaves its own record out: the transmitter's, else the last known, else none
        BYTE m0[6] = { 0 }, tx[6] = { 1, 2, 3, 4, 5, 6 }, last[6] = { 9, 9, 9, 9, 9, 9 }, z[6] = { 0 };
        assert(dongle_of(m0, tx, last) == 1 && !memcmp(m0, tx, 6));
        memset(m0, 0, 6); assert(dongle_of(m0, NULL, last) == 1 && !memcmp(m0, last, 6));
        memset(m0, 0, 6); assert(dongle_of(m0, z, last) == 1 && !memcmp(m0, last, 6));
        memcpy(m0, dongle, 6); assert(dongle_of(m0, tx, last) == 0 && !memcmp(m0, dongle, 6));
    }
    // groups heard are added by themselves, once; another dongle's, a model not known, one removed by hand, one
    // already there and all of them with [lianli] auto = 0: not
    {
        ll_dev g[3]; memset(g, 0, sizeof(g));
        memcpy(g[0].mac, ga, 6); memcpy(g[0].master, dongle, 6); g[0].model = 21; g[0].n = 3;   // SL x3
        g[1] = g[0]; g[1].mac[5] = 0x01; memset(g[1].master, 0x11, 6);
        g[2] = g[0]; g[2].mac[5] = 0x02; g[2].model = 99;
        auto_add(g, 3, dongle); assert(adds == 1 && !strcmp(cfg_get("dev.1", "host", ""), "7c:9c:06:f5:17:e1"));
        auto_add(g, 3, dongle); assert(adds == 1);
        g[0].mac[5] = 0x03; lianli_removed("7c:9c:06:f5:17:03"); auto_add(g, 1, dongle); assert(adds == 1);
        lianli_removed("7c:9c:06:f5:17:03"); assert(!strcmp(cfg_get("lianli", "removed", ""), "7c:9c:06:f5:17:03"));
        g[0].mac[5] = 0x05; cfg_set_and_save("dev.9", "kind", "lianli"); cfg_set_and_save("dev.9", "host", "7c:9c:06:f5:17:05");
        auto_add(g, 1, dongle); assert(adds == 1);
        g[0].mac[5] = 0x04; cfg_set_and_save("lianli", "auto", "0"); auto_add(g, 1, dongle); assert(adds == 1);
        cfg_set_and_save("lianli", "auto", "1"); auto_add(g, 1, dongle); assert(adds == 2);
    }
    assert(ll_parse(r, sizeof(r), 1, d, 4, m, &rep) == 1 && rep == 3 && !memcmp(m, dongle, 6));
    assert(!memcmp(d[0].mac, ga, 6) && d[0].n == 3 && d[0].ch == 8 && d[0].type == 0);
    assert(d[0].rpm[0] == 0x672 && d[0].rpm[1] == 0x680 && d[0].rpm[2] == 0x71c && d[0].rpm[3] == 0 && d[0].duty[2] == 201);
    assert(ll_parse(r, sizeof(r) - 1, 1, d, 4, m, &rep) == -1);   // short
    r[0] = 0x11; assert(ll_parse(r, sizeof(r), 1, d, 4, m, &rep) == -1);
    assert(d[0].rx == 2);
    // the speed command and its frames, against the layout the reference projects test
    BYTE pl[240], f[4][64]; ll_dev g = { { 1, 1, 1, 1, 1, 1 }, { 0 }, 8, 2, 0, 3 }; static const BYTE nine[6] = { 9, 9, 9, 9, 9, 9 };
    ll_speed(pl, &g, nine, 3, 6);
    assert(!memcmp(pl, (BYTE[]){ 0x12, 0x10, 1, 1, 1, 1, 1, 1, 9, 9, 9, 9, 9, 9, 2, 8, 3, 6, 6, 6, 0 }, 21));
    for (int i = 21; i < 240; i++) assert(!pl[i]);
    for (int i = 0; i < 240; i++) pl[i] = (BYTE)i;
    ll_frames(f, 8, 2, pl);
    for (int i = 0; i < 4; i++) assert(f[i][0] == 0x10 && f[i][1] == i && f[i][2] == 8 && f[i][3] == 2 && !memcmp(f[i] + 4, pl + i * 60, 60));
    assert(f[3][63] == 239);
    // the clock broadcast: the head unset in every one (a receiver number or channel of 0 there loses a group)
    ll_dev a = { { 0 }, { 0 }, 8, 1 }; assert(ll_addr_ok(&a));
    a.rx = 254; assert(!ll_addr_ok(&a)); a.rx = 0; assert(!ll_addr_ok(&a)); a.rx = 13; a.ch = 0; assert(!ll_addr_ok(&a)); a.ch = 39; assert(ll_addr_ok(&a));
    // the clock's pace: 200 cycles of a poll and upload taking 30 to 700 ms, on a virtual clock: never a second without it
    {
        DWORD now = 0xFFFFF000u, beat = now, worst = 0;   // over the tick count's wrap too
        for (int c = 0; c < 200; c++) {
            DWORD from = now, due = from + LL_CYCLE;
            now += 30; if (now - beat > worst) worst = now - beat; beat = now;   // the poll, then drive's own
            if (c % 7 == 0) now += 670;                                          // a loop's upload
            while ((int)(due - now) > 0) {
                DWORD ms = ll_wait(now, due, beat, 1); assert(ms <= due - now); now += ms;
                if (now - beat >= LL_BEAT) { if (now - beat > worst) worst = now - beat; beat = now; }
                else assert(ms);
            }
        }
        assert(worst < 1000 && ll_wait(100, 1000, 0, 0) == 900);
    }
    assert(ll_surged(667, 1500, 10000) && !ll_surged(667, 1500, 9999) && !ll_surged(667, 740, 60000) && !ll_surged(0, 700, 60000));
    // a record that names fewer fans for a moment: the group stays as it was for 10 s, then what it says counts
    {
        ll_dev whole = { { 1, 2, 3, 4, 5, 6 }, { 9 }, 8, 2, 0, 3, { 670, 660, 665 }, { 77, 77, 77 }, 27 }, v = whole;
        ll_kept k = { whole, 0xFFFFFF00u };   // over the tick count's wrap
        v.n = 0; v.model = 0; v.rx = 0; memset(v.rpm, 0, sizeof(v.rpm));
        assert(ll_steady(&k, &v, 700) == 1 && v.n == 3 && v.rx == 2 && v.model == 27 && v.rpm[0] == 670 && ll_addr_ok(&v));
        v = whole; v.n = 1; v.rpm[0] = 900; v.rpm[1] = 0;
        assert(ll_steady(&k, &v, 800) == 1 && v.n == 3 && v.rpm[0] == 900 && v.rpm[1] == 660);
        v = whole; v.type = 5; assert(ll_steady(&k, &v, 900) == 1 && v.type == 0);
        v = whole; memset(v.master, 0, 6); v.n = 0; { ll_kept c = k; assert(!ll_steady(&c, &v, 900) && v.n == 0); }   // lost its pairing: seen at once
        v = whole; v.rpm[0] = 700; assert(!ll_steady(&k, &v, 5000) && k.at == 5000 && k.v.rpm[0] == 700);
        v = whole; v.n = 2; assert(ll_steady(&k, &v, 14999) == 1); v = whole; v.n = 2; assert(!ll_steady(&k, &v, 15000) && v.n == 2);   // a fan taken off
        v = whole; assert(!ll_steady(&k, &v, 15001) && v.n == 3);   // more fans: at once
    }
    assert(ll_loop_wait(1) == 60000 && ll_loop_wait(2) == 120000 && ll_loop_wait(6) == 1920000 && ll_loop_wait(50) == 1920000);
    memset(pl, 0xAA, 240); ll_beat(pl, dongle);
    assert(pl[0] == 0x12 && pl[1] == 0x14 && !memcmp(pl + 8, dongle, 6));
    for (int i = 2; i < 8; i++) assert(!pl[i]);
    for (int i = 14; i < 64; i++) assert(pl[i] == 0x14);
    for (int i = 64; i < 240; i++) assert(!pl[i]);
    // binding (report 3fae97be02): two groups here on receiver 1 (a duplicate), one with master 0 and rx 254, one on another dongle
    {
        static const BYTE other[6] = { 7, 7, 7, 7, 7, 7 };
        ll_dev g[4] = { 0 };
        for (int i = 0; i < 4; i++) { g[i].mac[0] = (BYTE)(i + 1); g[i].ch = 8; g[i].rx = 1; g[i].n = 3; memcpy(g[i].master, i == 3 ? other : dongle, 6); }
        memset(g[2].master, 0, 6); g[2].rx = 254; g[2].duty[0] = 77; g[2].duty[2] = 99;
        assert(!ll_bindable(&g[0], dongle) && ll_bindable(&g[2], dongle) && !ll_bindable(&g[3], dongle) && !ll_bindable(&g[2], (BYTE[6]){ 0 }));
        g[0].rx = 254; assert(ll_bindable(&g[0], dongle)); g[0].rx = 1;   // this dongle's, with an address it cannot have
        g[3].type = 0xFF; memset(g[3].master, 0, 6); assert(!ll_bindable(&g[3], dongle)); memcpy(g[3].master, other, 6); g[3].type = 0;
        assert(ll_free_rx(g, 4, dongle) == 2);
        g[1].rx = 13; assert(ll_free_rx(g, 4, dongle) == 2);    // from 13 up: wraps to 1 (taken), then 2
        g[1].rx = 5; assert(ll_free_rx(g, 4, dongle) == 6);
        ll_dev full[12] = { 0 };
        for (int i = 0; i < 12; i++) { full[i].ch = 8; full[i].rx = i + 1; memcpy(full[i].master, dongle, 6); }
        assert(ll_free_rx(full, 9, dongle) == 10 && ll_free_rx(full, 10, dongle) == 0);   // 10 bound: no more (the maker's limit)
        assert(ll_auto_due(0, 0) && !ll_auto_due(1, 59999) && ll_auto_due(1, 60000) && ll_auto_due(2, 90000) && !ll_auto_due(3, 600000));   // at once, a minute apart, 3 a run
        memset(pl, 0xAA, 240); ll_bindpkt(pl, &g[2], dongle, 2, 8, 3);
        assert(pl[0] == 0x12 && pl[1] == 0x10 && pl[2] == 3 && !memcmp(pl + 8, dongle, 6) && pl[14] == 2 && pl[15] == 8 && pl[16] == 3);
        assert(pl[17] == 77 && !pl[18] && pl[19] == 99 && !pl[20]);   // its own duties, as they were
        for (int i = 21; i < 240; i++) assert(!pl[i]);
        memset(pl, 0xAA, 240); ll_savepkt(pl, dongle);
        assert(pl[0] == 0x12 && pl[1] == 0x15 && !memcmp(pl + 8, dongle, 6) && pl[14] == 0xFF);
        for (int i = 2; i < 8; i++) assert(pl[i] == 0xFF);
        for (int i = 15; i < 240; i++) assert(!pl[i]);
    }
    // model, sync, command number and effect from the record (the parser test's group: sync on, as 0x66 has 0x40)
    memcpy(p - REC + 20, (BYTE[]){ 0x81, 2, 3, 4, 0, 61 }, 6); (p - REC)[40] = 9;
    r[0] = 0x10; assert(ll_parse(r, sizeof(r), 1, d, 4, m, &rep) == 1);
    assert(d[0].model == 61 && d[0].sync && d[0].seq == 9 && d[0].right && !memcmp(d[0].fx, (BYTE[]){ 0x81, 2, 3, 4 }, 4) && ll_leds(&d[0]) == 3 * 52);
    // the stream: tinyuz's own bytes for nothing and for "A", then round trips through its decoder
    BYTE z[64];
    assert(tuz_pack(NULL, 0, z, sizeof(z)) == 6 && !memcmp(z, (BYTE[]){ 1, 0, 0, 0, 0x0C, 0 }, 6));
    assert(tuz_pack((const BYTE *)"A", 1, z, sizeof(z)) == 7 && !memcmp(z, (BYTE[]){ 1, 0, 0, 0, 0x19, 0x41, 0 }, 7));
    assert(!tuz_pack((const BYTE *)"A", 1, z, 6));
    static BYTE in[6000];
    for (int i = 0; i < (int)sizeof(in); i++) in[i] = (BYTE)(i % 3 == 0 ? 255 : i % 3 == 1 ? 40 : 0);
    tz_round(in, LL_LEDS * 3); tz_round(in, 1); tz_round(in, 2); tz_round(in, 3);
    srand(7);
    for (int it = 0; it < 300; it++) {   // random, runs, near repeats, long literal lines, distances past 128 and 2687
        int n = 1 + rand() % (int)sizeof(in), mode = it % 4;
        for (int i = 0; i < n; i++) in[i] = (BYTE)(mode == 0 ? rand() : mode == 1 ? rand() % 3 : mode == 2 ? (i / 7) * 13 : (i > 2800 ? in[i - 2700 - rand() % 2] : rand()));
        tz_round(in, n);
    }
    // an upload: header, chunks, the effect's id; a solid colour of 3 SL V4 fans fits one chunk
    ll_dev u = { { 1, 2, 3, 4, 5, 6 }, { 0 }, 8, 2, 0, 3 }; u.model = 61;
    BYTE ups[LL_UPFRAMES][240], fx[4], col[LL_LEDS * 3];
    for (int i = 0; i < 156; i++) memcpy(col + i * 3, (BYTE[]){ 10, 20, 30 }, 3);
    int fr = ll_rgb(ups, &u, nine, col, 156, fx), zn = ups[0][20] << 24 | ups[0][21] << 16 | ups[0][22] << 8 | ups[0][23];
    assert(fr == 2 && zn > 0 && zn <= 220 && (fx[0] & 0x80));
    assert(!memcmp(ups[0], (BYTE[]){ 0x12, 0x20, 1, 2, 3, 4, 5, 6, 9, 9, 9, 9, 9, 9 }, 14) && !memcmp(ups[0] + 14, fx, 4) && ups[0][18] == 0 && ups[0][19] == 2);
    assert(!memcmp(ups[0] + 25, (BYTE[]){ 0, 1, 156 }, 3) && ups[0][32] == 0x1F && ups[0][33] == 0x40 && ups[0][34] == 0);
    assert(ups[1][18] == 1 && !memcmp(ups[1] + 14, fx, 4));
    BYTE back[LL_LEDS * 3]; assert(tuz_unpack(ups[1] + 20, zn, back, sizeof(back)) == 468 && !memcmp(back, col, 468));
    for (int i = 0; i < 156; i++) memcpy(col + i * 3, (BYTE[]){ (BYTE)(i * 7), (BYTE)(i * 13), (BYTE)(i * 31) }, 3);   // little repetition: several chunks
    fr = ll_rgb(ups, &u, nine, col, 156, fx); zn = ups[0][20] << 24 | ups[0][21] << 16 | ups[0][22] << 8 | ups[0][23];
    assert(fr == (zn + 219) / 220 + 1 && fr > 2);
    static BYTE joined[LL_UPFRAMES * 220];
    for (int c = 1; c < fr; c++) { assert(ups[c][18] == c && ups[c][19] == fr); memcpy(joined + (c - 1) * 220, ups[c] + 20, 220); }
    assert(tuz_unpack(joined, zn, back, sizeof(back)) == 468 && !memcmp(back, col, 468));
    // SL-INF chained from the right: whole fans swap, each fan's own LEDs keep their order
    u.model = 36; u.n = 2; u.right = 1;
    for (int i = 0; i < 88; i++) memcpy(col + i * 3, (BYTE[]){ (BYTE)i, 0, 0 }, 3);
    fr = ll_rgb(ups, &u, nine, col, 88, fx); zn = ups[0][20] << 24 | ups[0][21] << 16 | ups[0][22] << 8 | ups[0][23];
    for (int c = 1; c < fr; c++) memcpy(joined + (c - 1) * 220, ups[c] + 20, 220);
    assert(tuz_unpack(joined, zn, back, sizeof(back)) == 264 && back[0] == 44 && back[43 * 3] == 87 && back[44 * 3] == 0);
    // a loop: every frame in order, whole, timed over the loop's length; 3 TL fans, a colour running round
    {
        ll_dev w = { { 1, 2, 3, 4, 5, 6 }, { 0 }, 8, 2, 0, 3 }; w.model = 27;
        static BYTE fr3[LOOP_MAX * LL_LEDS * 3], lz[LL_ZMAX], lb[LOOP_MAX * LL_LEDS * 3], lj[LL_ZMAX + 220]; BYTE t[11], id[4], id2[4], pk[240]; int shown = 0;
        for (int f = 0; f < 120; f++) for (int i = 0; i < 78; i++) memcpy(fr3 + (f * 78 + i) * 3, (BYTE[]){ (BYTE)((i + f) % 78 * 3), (BYTE)(200 - (i + f) % 78), 7 }, 3);
        int lzn = ll_fit(lz, t, &w, fr3, 78, 120, 6.0f, 78, &shown);
        assert(lzn > 0 && lzn <= LL_ZMAX && shown == 120 && !memcmp(t, (BYTE[]){ 0, 80, 0, 0, 120, 78, 0, 0, 0, 0, 0 }, 11));   // 50 ms: 80 ticks
        assert(tuz_unpack(lz, lzn, lb, sizeof(lb)) == 120 * 78 * 3 && !memcmp(lb, fr3, 120 * 78 * 3));
        // its packets join back into the stream; the id follows the timing too
        ll_id(lz, lzn, t, id); int cnt = (lzn + 219) / 220 + 1; assert(cnt <= 57 && (id[0] & 0x80));
        for (int f = 0; f < cnt; f++) {
            ll_pkt(pk, &w, nine, lz, lzn, t, id, f, cnt); assert(pk[18] == f && pk[19] == cnt && !memcmp(pk + 14, id, 4));
            if (!f) assert(!memcmp(pk + 25, (BYTE[]){ 0, 120, 78 }, 3) && pk[32] == 0 && pk[33] == 80); else memcpy(lj + (f - 1) * 220, pk + 20, 220);
        }
        assert(!memcmp(lj, lz, lzn)); t[1] = 81; ll_id(lz, lzn, t, id2); assert(memcmp(id, id2, 4));
        // what does not compress: fewer frames, evenly picked, the same length; too much even so: none
        for (int i = 0; i < 120 * 78 * 3; i++) fr3[i] = (BYTE)rand();
        lzn = ll_fit(lz, t, &w, fr3, 78, 120, 6.0f, 78, &shown);
        assert(lzn > 0 && lzn <= LL_ZMAX && shown == 40 && t[1] == 240 && t[4] == 40);
        assert(tuz_unpack(lz, lzn, lb, sizeof(lb)) == 40 * 78 * 3 && !memcmp(lb, fr3, 78 * 3) && !memcmp(lb + 78 * 3, fr3 + 3 * 78 * 3, 78 * 3));
        for (int i = 0; i < 120 * 208 * 3; i++) fr3[i] = (BYTE)rand();
        w.model = 61; w.n = 4; assert(!ll_fit(lz, t, &w, fr3, 208, 120, 6.0f, 208, &shown));
        // fewer LEDs set than the fans have: the rest dark; none or too many: refused
        w.model = 27; w.n = 3; memset(fr3, 9, sizeof(fr3)); lzn = ll_fit(lz, t, &w, fr3, 50, 20, 1.0f, 78, &shown);
        assert(tuz_unpack(lz, lzn, lb, sizeof(lb)) == 20 * 78 * 3 && lb[49 * 3] == 9 && lb[50 * 3] == 0 && lb[78 * 3] == 9);
        assert(!ll_fit(lz, t, &w, fr3, 0, 20, 1.0f, 78, &shown) && !ll_fit(lz, t, &w, fr3, 79, 20, 1.0f, 78, &shown));
        // SL-INF from the right: the fans swapped in every frame
        w.model = 36; w.n = 2; w.right = 1;
        for (int i = 0; i < 2 * 88; i++) memcpy(fr3 + i * 3, (BYTE[]){ (BYTE)i, 0, 0 }, 3);
        lzn = ll_fit(lz, t, &w, fr3, 88, 2, 0.2f, 88, &shown); assert(tuz_unpack(lz, lzn, lb, sizeof(lb)) == 2 * 88 * 3 && lb[0] == 44 && lb[88 * 3] == 132);
    }
    // sync off: the slot among the dongle's groups, the next command number
    ll_sync(pl, &g, nine, 8, 1, 10, 0);
    assert(!memcmp(pl, (BYTE[]){ 0x12, 0x27, 1, 1, 1, 1, 1, 1, 9, 9, 9, 9, 9, 9, 2, 8, 1, 10, 0, 0, 0 }, 21));
    puts("lianli: ok");
    return 0;
}
#endif

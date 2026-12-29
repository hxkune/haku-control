// SPDX-License-Identifier: GPL-3.0-only
// OpenRGB SDK client (https://openrgb.org, "SDK Server", TCP 6742). Every OpenRGB controller (a keyboard,
// a GPU, a fan hub...) becomes one haku device: host = the OpenRGB server, sub = controller index.
// The protocol is used at version 3, the first that tells a mode's brightness: OpenRGB 1.0 takes a mode only with the
// brightness limits it has, and refuses any other without a word (report 332279afe5, an RX 9070 XT). A server that
// knows less is talked to at version 0, the simplest layout; "bright" is which of the two.
// OpenRGB is also the way in for PC hardware haku has no driver of its own for (graphics cards, other boards, RAM,
// coolers of any brand): orgb_check_start() looks for the SDK server on this PC and the PC page lists what it has.
// OpenRGB numbers its controllers in the order it finds them, and that order can change (a device unplugged, a
// new one): [dev.N] match keeps the controller's name, and a device is looked up by it when the number no longer fits.
// A board's ARGB connectors can also be devices of their own: sub = controller + PART_STEP x (zone + 1), lit zone by zone.
#include "devices.h"
#include <process.h>
#include <stdlib.h>

#define ORGB_PORT 6742
#define PART_STEP ORGB_PART_STEP
enum {
    PKT_REQUEST_CONTROLLER_COUNT = 0,
    PKT_REQUEST_CONTROLLER_DATA  = 1,
    PKT_REQUEST_PROTOCOL_VERSION = 40,
    PKT_SET_CLIENT_NAME          = 50,
    PKT_DEVICE_LIST_UPDATED      = 100,
    PKT_RESIZEZONE               = 1000,
    PKT_UPDATELEDS               = 1050,
    PKT_UPDATEZONELEDS           = 1051,
    PKT_SETCUSTOMMODE            = 1100,
    PKT_UPDATEMODE               = 1101,
};

// mode: the mode the controller had before haku took it, given back when the last of its devices lets go;
// how / use: the way haku lights it (DRIVE_*) and the description of the mode it is lit in; bright: both with a brightness
enum { DRIVE_DIRECT, DRIVE_STATIC, DRIVE_ONE, DRIVE_NONE };
typedef struct {
    int how, bright, use_idx, use_len, use_cmin, mode_idx, mode_len; unsigned char use[512], mode[512];
} setup_t;

// One controller can be several devices (its ARGB connectors). The mode is the whole controller's: the first device
// sets it, the others take that setup as it is (a second mode command would reset what the first lights), and only
// the last one to let go gives the controller its own mode back. setup: held by an opener while it sets the mode;
// gen: counts those settings, after each the others send their frame again.
// shortcut: keyed by the host as written (127.0.0.1 and localhost are two), fine while haku adds them all as 127.0.0.1
typedef struct { char host[64]; unsigned idx; int users, pending; SRWLOCK setup; setup_t st; volatile LONG gen; } share_t;
static SRWLOCK sh_lk = SRWLOCK_INIT;
static share_t shares[16];

// OpenRGB's location for an SMBus device is "I2C: <bus name>, address 0x70"; haku's own sticks are on PIIX4 port 0
int orgb_ram_match(const char *host, const char *loc, int addr) {
    char l[128]; snprintf(l, sizeof(l), "%s", loc ? loc : ""); _strlwr_s(l, sizeof(l));
    // another PC's OpenRGB server: its memory, never this PC's (a name or an address is no proof)
    if (!host || (_stricmp(host, "127.0.0.1") && _stricmp(host, "localhost") && _stricmp(host, "::1"))) return 0;
    if (!strstr(l, "smbus") && !strstr(l, "i2c") && !strstr(l, "piix4")) return 0;
    const char *a = strstr(l, "address 0x");
    if (!a) return 2;
    char *end; long v = strtol(a + 10, &end, 16);
    if (end == a + 10 || v != addr) return 0;
    if (strstr(l, "port 1") || strstr(l, "port 2") || strstr(l, "0b20") || strstr(l, "aux")) return 0;   // the other PIIX4 port
    return strstr(l, "piix4") && (strstr(l, "port 0") || strstr(l, "0b00")) ? 1 : 2;
}

// orig: the colours its LEDs had before, given back on restore; last / one: what was sent last, not sent again
typedef struct {
    unsigned int orig[EXT_MAX_LEDS]; int norig; unsigned idx; int part; setup_t st; share_t *sh;
    unsigned last[EXT_MAX_LEDS]; int nlast; unsigned one, cand; DWORD cand_at; int sent_one;
    int asked, slow; DWORD asked_at;   // the frame's answer awaited (orgb_send), since when; slow: told in the log
    LONG gen;                          // the setting of the controller's mode (share_t) this device's last frame came after
} orgb_t;

static share_t *share_take(const char *host, unsigned idx) {
    share_t *sh = NULL;
    AcquireSRWLockExclusive(&sh_lk);
    for (int i = 0; i < 16 && !sh; i++) if (shares[i].users + shares[i].pending && shares[i].idx == idx && !strcmp(shares[i].host, host)) sh = &shares[i];
    for (int i = 0; i < 16 && !sh; i++) if (!(shares[i].users + shares[i].pending)) { sh = &shares[i]; strcpy_s(sh->host, sizeof(sh->host), host); sh->idx = idx; }
    if (sh) sh->pending++;
    ReleaseSRWLockExclusive(&sh_lk);
    return sh;   // NULL: more than 16 controllers at once, this one set up on its own
}
static void share_done(share_t *sh, int joined, const setup_t *st) {
    AcquireSRWLockExclusive(&sh_lk);
    if (joined && !sh->users) sh->st = *st;
    sh->pending--; sh->users += joined;
    ReleaseSRWLockExclusive(&sh_lk);
}
static int share_users(share_t *sh) {
    AcquireSRWLockShared(&sh_lk); int n = sh->users; ReleaseSRWLockShared(&sh_lk);
    return n;
}

static int send_pkt(SOCKET s, unsigned dev, unsigned id, const void *data, unsigned len) {
    unsigned char h[16] = { 'O', 'R', 'G', 'B' };
    memcpy(h + 4, &dev, 4); memcpy(h + 8, &id, 4); memcpy(h + 12, &len, 4);
    return tcp_send_all(s, h, 16) && (!len || tcp_send_all(s, data, (int)len));
}

// Reads packets until one with the wanted id arrives (others, like "device list updated", are skipped).
// Returns the data length or -1. *proto: the server's protocol version, when it told it on the way.
static int recv_pkt(SOCKET s, unsigned want, unsigned char *buf, int cap, unsigned *proto) {
    for (int guard = 0; guard < 16; guard++) {
        unsigned char h[16];
        if (!tcp_recv_all(s, h, 16) || memcmp(h, "ORGB", 4)) return -1;
        unsigned id, len; memcpy(&id, h + 8, 4); memcpy(&len, h + 12, 4);
        if (len > (unsigned)cap) {   // too big for us: drain and fail
            unsigned char tmp[512];
            while (len) { int k = len > sizeof(tmp) ? (int)sizeof(tmp) : (int)len; if (!tcp_recv_all(s, tmp, k)) return -1; len -= k; }
            return -1;
        }
        if (len && !tcp_recv_all(s, buf, (int)len)) return -1;
        if (id == PKT_REQUEST_PROTOCOL_VERSION && proto && len == 4) memcpy(proto, buf, 4);
        if (id == want) return (int)len;
    }
    return -1;
}

// ---- controller description, protocol version 0, or 3 (bright)
typedef struct { const unsigned char *p, *e; int bad; } rd_t;
static unsigned rd32(rd_t *r) { if (r->e - r->p < 4) { r->bad = 1; return 0; } unsigned v; memcpy(&v, r->p, 4); r->p += 4; return v; }
static unsigned rd16(rd_t *r) { if (r->e - r->p < 2) { r->bad = 1; return 0; } unsigned v = r->p[0] | r->p[1] << 8; r->p += 2; return v; }
static void rdskip(rd_t *r, unsigned n) { if ((unsigned)(r->e - r->p) < n) { r->bad = 1; r->p = r->e; } else r->p += n; }
static void rdstr(rd_t *r, char *out, int cap) {
    unsigned n = rd16(r);
    if (out) { int k = (int)n < cap ? (int)n : cap - 1; if ((unsigned)(r->e - r->p) >= n) { memcpy(out, r->p, k); out[k] = 0; } else out[0] = 0; }
    rdskip(r, n);
}

// mode: the active mode as the protocol describes it (name, value, flags... colours), to send it back as it was;
// md / mraw: every mode (its name, colour mode, minimum colours and description), to choose the one haku lights it in
enum { COLORS_NONE, COLORS_PER_LED, COLORS_MODE_SPECIFIC, COLORS_RANDOM };   // a mode's colour mode (OpenRGB's MODE_COLORS_*)
typedef struct { char name[32]; int cm, cmin, off, len; } mode_t_;
// zn: the zones (a motherboard's ARGB headers can be resized: leds min < max, and OpenRGB starts them at 0)
typedef struct { char name[32]; int min, max, count; } zone_t_;
typedef struct {
    int type, nleds, ncolors, active, mode_len, nmodes, mraw_len, nzones, bright; char name[64], vendor_desc[64], mode_name[32], location[128];
    unsigned colors[EXT_MAX_LEDS]; unsigned char mode[512]; mode_t_ md[64]; unsigned char mraw[8192]; zone_t_ zn[16];
} ctrl_t;

static int parse_ctrl(const unsigned char *buf, int len, ctrl_t *c, int bright) {
    rd_t r = { buf, buf + len, 0 };
    memset(c, 0, sizeof(*c));
    c->bright = bright;
    rd32(&r);                          // data size
    c->type = (int)rd32(&r);
    rdstr(&r, c->name, sizeof(c->name));
    if (bright) rdstr(&r, NULL, 0);    // vendor
    rdstr(&r, c->vendor_desc, sizeof(c->vendor_desc));   // description
    rdstr(&r, NULL, 0);                // version
    rdstr(&r, NULL, 0);                // serial
    rdstr(&r, c->location, sizeof(c->location));   // where it sits (a USB path, an I2C address): tells same-named sticks apart
    for (char *q = c->location; *q; q++) if (*q == ';') *q = ',';   // kept in settings.ini, where ; starts a comment
    unsigned nmodes = rd16(&r);
    c->active = (int)rd32(&r);         // active mode
    for (unsigned m = 0; m < nmodes && !r.bad; m++) {
        const unsigned char *m0 = r.p;
        char nm[32];
        rdstr(&r, nm, sizeof(nm));     // name
        rdskip(&r, bright ? 4 * 11 : 4 * 8);   // value, flags, speed min/max, [brightness min/max,] colors min/max, speed, [brightness,] direction
        int cm = (int)rd32(&r);        // colour mode
        unsigned nc = rd16(&r);
        rdskip(&r, nc * 4);
        if (r.bad) break;
        int len = (int)(r.p - m0);
        if ((int)m == c->active) {
            strcpy_s(c->mode_name, sizeof(c->mode_name), nm);
            if (len <= (int)sizeof(c->mode)) { c->mode_len = len; memcpy(c->mode, m0, len); }
        }
        if (c->nmodes < 64 && c->mraw_len + len <= (int)sizeof(c->mraw)) {
            mode_t_ *x = &c->md[c->nmodes++];
            strcpy_s(x->name, sizeof(x->name), nm); x->cm = cm; x->off = c->mraw_len; x->len = len;
            unsigned cmin; memcpy(&cmin, m0 + 2 + (m0[0] | m0[1] << 8) + (bright ? 24 : 16), 4); x->cmin = (int)cmin;
            memcpy(c->mraw + c->mraw_len, m0, len); c->mraw_len += len;
        }
    }
    unsigned nzones = rd16(&r);
    for (unsigned z = 0; z < nzones && !r.bad; z++) {
        char zn[32];
        rdstr(&r, zn, sizeof(zn));
        rd32(&r);                      // type
        int lmin = (int)rd32(&r), lmax = (int)rd32(&r), lc = (int)rd32(&r);
        if (c->nzones < 16) { zone_t_ *x = &c->zn[c->nzones++]; strcpy_s(x->name, sizeof(x->name), zn); x->min = lmin; x->max = lmax; x->count = lc; }
        unsigned ml = rd16(&r);
        rdskip(&r, ml);                // matrix map (height, width, cells)
    }
    unsigned nl = rd16(&r);
    for (unsigned i = 0; i < nl && !r.bad; i++) { rdstr(&r, NULL, 0); rdskip(&r, 4); }
    unsigned ncol = rd16(&r);
    c->nleds = (int)nl;
    c->ncolors = 0;
    for (unsigned i = 0; i < ncol && !r.bad; i++) { unsigned v = rd32(&r); if (i < EXT_MAX_LEDS) c->colors[c->ncolors++] = v; }
    // no LEDs yet is fine when a zone can be given some (an ARGB header at 0): the window offers to set them
    int resizable = 0;
    for (int z = 0; z < c->nzones; z++) if (c->zn[z].min < c->zn[z].max) resizable = 1;
    return !r.bad && (nl > 0 || resizable);
}

static const char *type_name(int t) {
    static const char *n[] = { "motherboard", "memory", "graphics card", "cooler", "LED strip", "keyboard", "mouse", "mousemat",
                               "headset", "headset stand", "gamepad", "light", "speaker", "virtual", "storage", "case", "microphone",
                               "accessory", "keypad" };
    return t >= 0 && t < (int)(sizeof(n) / sizeof(n[0])) ? n[t] : "device";
}

// *bright: the server knows protocol 3. One before 0.5 leaves the question unanswered, so it is asked with the count
static SOCKET orgb_connect(const char *host, unsigned *count, int *bright) {
    char ip[64]; int port = host_port(host, ORGB_PORT, ip, sizeof(ip));
    SOCKET s = tcp_connect(ip, port, 1000);
    if (s == INVALID_SOCKET) return s;
    static const char nm[] = "haku control";
    unsigned char buf[16]; unsigned ours = 3, theirs = 0;
    if (!send_pkt(s, 0, PKT_REQUEST_PROTOCOL_VERSION, &ours, 4) || !send_pkt(s, 0, PKT_SET_CLIENT_NAME, nm, sizeof(nm)) ||
        !send_pkt(s, 0, PKT_REQUEST_CONTROLLER_COUNT, NULL, 0) ||
        recv_pkt(s, PKT_REQUEST_CONTROLLER_COUNT, buf, sizeof(buf), &theirs) < 4) { closesocket(s); return INVALID_SOCKET; }
    memcpy(count, buf, 4); *bright = theirs >= 3;
    return s;
}

// the packet buffer is the call's own: connects and scans run on short-lived threads, a thread's own one was never freed
static int read_ctrl(SOCKET s, unsigned idx, ctrl_t *c, int bright) {
    unsigned char *buf = malloc(1 << 20); unsigned v = 3;   // the layout wanted; none given: version 0's
    int n = buf && send_pkt(s, idx, PKT_REQUEST_CONTROLLER_DATA, &v, bright ? 4 : 0) ? recv_pkt(s, PKT_REQUEST_CONTROLLER_DATA, buf, 1 << 20, NULL) : -1;
    int ok = n > 0 && parse_ctrl(buf, n, c, bright);
    free(buf);
    return ok;
}

// The mode to give back when haku lets go (the controller's own effect, as its maker's app or OpenRGB set it). One
// found still in Direct / Custom was left so by haku (a crash) or another app: then the last other mode seen,
// kept in [dev.N] orig_mode as "<index>:<hex of its description>", "<index>/3:..." with a brightness (when it fits a settings line).
static int direct_mode(const char *name) { return !_stricmp(name, "Direct") || !_stricmp(name, "Custom"); }

static void keep_mode(const char *sec, const ctrl_t *c, setup_t *o) {
    char v[256];
    if (c->mode_len && !direct_mode(c->mode_name)) {
        o->mode_idx = c->active; o->mode_len = c->mode_len; memcpy(o->mode, c->mode, c->mode_len);
        int n = snprintf(v, sizeof(v), "%d%s:", c->active, c->bright ? "/3" : "");
        if (n + c->mode_len * 2 < (int)sizeof(v)) {
            for (int i = 0; i < c->mode_len; i++) n += snprintf(v + n, sizeof(v) - n, "%02x", c->mode[i]);
            if (strcmp(cfg_get(sec, "orig_mode", ""), v)) { cfg_set(sec, "orig_mode", v); cfg_save_if_dirty(); }
        }
        return;
    }
    const char *s = cfg_get(sec, "orig_mode", ""), *h = strchr(s, ':');
    if (!h) return;
    int len = (int)strlen(h + 1) / 2;
    if (len < 1 || len > (int)sizeof(o->mode)) return;
    for (int i = 0; i < len; i++) { unsigned b; if (sscanf_s(h + 1 + i * 2, "%2x", &b) != 1) return; o->mode[i] = (unsigned char)b; }
    o->mode_idx = atoi(s);
    if ((strstr(s, "/3:") != NULL) != c->bright) {   // kept in the other layout (by haku before 0.4.119): that mode as it is described now
        const mode_t_ *x = o->mode_idx >= 0 && o->mode_idx < c->nmodes ? &c->md[o->mode_idx] : NULL;
        int nm = 2 + (o->mode[0] | o->mode[1] << 8);   // the same mode by its name
        if (!x || nm > len || nm > x->len || x->len > (int)sizeof(o->mode) || memcmp(c->mraw + x->off, o->mode, nm)) return;
        len = x->len; memcpy(o->mode, c->mraw + x->off, len);
    }
    o->mode_len = len;
}

// How haku lights a controller. OpenRGB's own choice (SETCUSTOMMODE: a mode named Direct, Custom or Static) leaves a
// controller with none of them in its own effect (a flashing one, say) and says nothing: haku's colours then only
// flash over it. So: Direct / Custom with colours per LED, frame by frame; else its Static mode, slower (many such
// controllers fade or blink at every colour), per LED or one colour for all; else not at all.
// only_static: chosen in the window for a controller whose Direct mode flickers (ASRock Polychrome USB on a B550M).
// The mode is set once, as it is described (UPDATEMODE, by its index), and read back; frames never set it again.
static int pick_mode(const ctrl_t *c, setup_t *o, int only_static, float *rate, const char **how) {
    static const char *const NAMES[] = { "Direct", "Custom" };
    for (int k = 0; k < 2 && !only_static; k++)
        for (int m = 0; m < c->nmodes; m++) {
            const mode_t_ *x = &c->md[m];
            if (_stricmp(x->name, NAMES[k]) || x->cm != COLORS_PER_LED || x->len > (int)sizeof(o->use)) continue;
            o->use_idx = m; o->use_len = x->len; o->use_cmin = x->cmin; memcpy(o->use, c->mraw + x->off, x->len);
            *how = x->name; return DRIVE_DIRECT;
        }
    for (int pass = 0; pass < 2; pass++)
        for (int m = 0; m < c->nmodes; m++) {
            const mode_t_ *x = &c->md[m];
            if (_stricmp(x->name, "Static") || x->len > (int)sizeof(o->use)) continue;
            if (pass == 0 ? x->cm != COLORS_PER_LED : x->cm != COLORS_MODE_SPECIFIC) continue;
            o->use_idx = m; o->use_len = x->len; o->use_cmin = x->cmin; memcpy(o->use, c->mraw + x->off, x->len);
            if (pass == 0) { *rate = 5; *how = "Static, slower"; return DRIVE_STATIC; }
            *rate = 4; *how = "Static, one colour"; return DRIVE_ONE;
        }
    *how = "no mode haku can set";
    return DRIVE_NONE;
}
static const int DRIVE_CAP[] = { CAP_EFFECTS, CAP_EXPERIMENTAL, CAP_STEADY, CAP_UNSUPPORTED };

// The resizable zones (ARGB headers): the sizes chosen in the window ([dev.N] zones "name=count|...") given to
// OpenRGB (it starts them at 0 and keeps a size only until it restarts, so this is done at every connect), and the
// zones as they are written to [dev.N] zones_found "name:count:min:max:first LED:zone number|..." for the window (the number
// names a connector's own device, see ext_orgb_split). 1: a size was changed.
// An ARGB header cannot tell how many LEDs hang on it: one never set gets a guess so it lights at once, and the
// calibration guide finds the count by eye (red on its first LED, blue on its last).
// part >= 0: a device of one connector, which sizes only its own zone.
#define ZONE_GUESS 40
static int apply_zones(SOCKET s, unsigned idx, const char *sec, const ctrl_t *c, int part) {
    const char *want = cfg_get(sec, "zones", "");
    char found[256] = ""; int n = 0, changed = 0, at = 0;
    for (int z = 0; z < c->nzones; z++) {
        const zone_t_ *x = &c->zn[z];
        if (part >= 0 && z != part) continue;
        if (x->min >= x->max) { at += x->count; continue; }
        int size = x->count ? x->count : ZONE_GUESS;
        char key[40]; snprintf(key, sizeof(key), "%s=", x->name);
        for (const char *p = want; (p = strstr(p, key)) != NULL; p += strlen(key))
            if (p == want || p[-1] == '|') { size = atoi(p + strlen(key)); break; }
        if (size < x->min) size = x->min;
        if (size > x->max) size = x->max;
        if (size > EXT_MAX_LEDS) size = EXT_MAX_LEDS;
        if (size != x->count) {
            unsigned char b[8]; int zi = z;
            memcpy(b, &zi, 4); memcpy(b + 4, &size, 4);
            if (send_pkt(s, idx, PKT_RESIZEZONE, b, 8)) changed = 1;
        }
        n += snprintf(found + n, sizeof(found) - n, "%s%s:%d:%d:%d:%d:%d", n ? "|" : "", x->name, size, x->min, x->max, at, z);
        at += size;
        if (n >= (int)sizeof(found)) break;
    }
    if (strcmp(cfg_get(sec, "zones_found", ""), found)) { cfg_set(sec, "zones_found", found); cfg_save_if_dirty(); }
    return changed;
}

// a mode as it is described (index, then the description), made the active one
static int send_mode_to(SOCKET s, unsigned ctl, int idx, const unsigned char *desc, int len) {
    unsigned char buf[8 + 1024];
    if (len > 1024) return 0;
    unsigned size = 8 + len;
    memcpy(buf, &size, 4); memcpy(buf + 4, &idx, 4); memcpy(buf + 8, desc, len);
    return send_pkt(s, ctl, PKT_UPDATEMODE, buf, size);
}
static int send_mode(ext_dev *d, int idx, const unsigned char *desc, int len) { return send_mode_to(d->sock, ((orgb_t *)d->priv)->idx, idx, desc, len); }

// The mode set and read back (the protocol answers no command: the controller's active mode is the proof).
// 1 taken, 0 not taken, -1 the connection failed.
static int set_mode(SOCKET s, unsigned ctl, const setup_t *st, ctrl_t *c) {
    if (!send_mode_to(s, ctl, st->use_idx, st->use, st->use_len)) return -1;
    for (int tries = 0; tries < 2; tries++) {
        if (tries) Sleep(200);
        if (!read_ctrl(s, ctl, c, st->bright)) return -1;
        if (c->active == st->use_idx) return 1;
    }
    return 0;
}

static int server_answers(void);

// why a device is not lit: in its info, and in the log once (not at every retry)
static void why_not(ext_dev *d, int cap, const char *msg) {
    if (strcmp(d->info, msg)) logf_("dev.%d (openrgb): %s", d->id, msg);
    snprintf(d->info, sizeof(d->info), "%s", msg);
    d->cap = cap;
}

// another enabled device on the same OpenRGB with controller number sub and c's name and place (when both are
// known): its dev.N, 0: none. below: only devices listed before d (a lower number)
static int same_as(const ext_dev *d, int sub, const ctrl_t *c, int below) {
    for (int i = 1; i <= 64 && (!below || i < d->id); i++) {
        char s[16]; snprintf(s, sizeof(s), "dev.%d", i);
        const char *loc = cfg_get(s, "loc", "");
        if (i != d->id && !_stricmp(cfg_get(s, "kind", ""), "openrgb") && !strcmp(cfg_get(s, "host", ""), d->host) &&
            atoi(cfg_get(s, "sub", "-1")) == sub && strcmp(cfg_get(s, "enabled", "1"), "0") &&
            !strcmp(cfg_get(s, "match", cfg_get(s, "name", "")), c->name) && (!loc[0] || !c->location[0] || !strcmp(loc, c->location))) return i;
    }
    return 0;
}

static int this_pc(const char *host) { return !_strnicmp(host, "127.0.0.1", 9) || !_strnicmp(host, "localhost", 9); }

static int orgb_open(ext_dev *d) {
    d->cap = CAP_NONE;
    unsigned count = 0; int bright = 0;
    SOCKET s = orgb_connect(d->host, &count, &bright);
    // OpenRGB on this PC not running (e.g. closed here when all its devices were given back): started for this one
    if (s == INVALID_SOCKET && this_pc(d->host) && orgbapp_ensure(server_answers)) s = orgb_connect(d->host, &count, &bright);
    if (s == INVALID_SOCKET) return 0;
    ctrl_t *c = malloc(sizeof(ctrl_t));
    orgb_t *o = NULL;
    char sec[16], want[64], wloc[128], msg[96];
    snprintf(sec, sizeof(sec), "dev.%d", d->id);
    snprintf(want, sizeof(want), "%s", cfg_get(sec, "match", ""));
    snprintf(wloc, sizeof(wloc), "%s", cfg_get(sec, "loc", ""));
    // the controller: number sub, unless it has another name (or place) than the one it was added with
    int ci = d->sub >= 0 ? d->sub % PART_STEP : -1, part = d->sub >= PART_STEP ? d->sub / PART_STEP - 1 : -1;
    int idx = ci >= 0 && (unsigned)ci < count && c && read_ctrl(s, (unsigned)ci, c, bright) ? ci : -1;
    if (c && want[0] && (idx < 0 || strcmp(c->name, want) || (wloc[0] && strcmp(c->location, wloc)))) {
        int one = -1, at_loc = -1, same = 0;
        for (unsigned i = 0; i < count && i < 64; i++)
            if (read_ctrl(s, i, c, bright) && !strcmp(c->name, want)) {
                same++; if (one < 0) one = (int)i;
                if (wloc[0] && !strcmp(c->location, wloc)) at_loc = (int)i;
            }
        idx = at_loc >= 0 ? at_loc : same == 1 ? one : -1;
        if (same > 1 && idx < 0) {   // same-named sticks of a kit, none where this one was: not guessed
            snprintf(msg, sizeof(msg), "OpenRGB · %d controllers named '%s', can't tell which", same, want);
            why_not(d, CAP_AMBIGUOUS, msg); goto fail;
        }
        if (idx >= 0 && !read_ctrl(s, (unsigned)idx, c, bright)) idx = -1;
        if (idx >= 0 && idx != ci) {
            char v[16]; snprintf(v, sizeof(v), "%d", idx + (part >= 0 ? (part + 1) * PART_STEP : 0));
            // moved onto the number of another device of this controller: this one is the copy, its number not written
            if (same_as(d, atoi(v), c, 0)) goto twice;
            logf_("dev.%d (openrgb): '%s' is now number %d", d->id, want, idx);
            // the new number kept, so the scan shows it added and it is not added a second time (two streams flash it)
            cfg_set(sec, "sub", v); cfg_save_if_dirty(); ext_reload();   // reopened once under the new number
        }
    }
    if (idx < 0) goto fail;
    // the same controller (and connector) as a device listed before this one: two streams would flash it
    // (report 182018bfd3: one hub twice)
    if (same_as(d, idx + (part >= 0 ? (part + 1) * PART_STEP : 0), c, 1)) {
twice:  why_not(d, CAP_TWICE, "OpenRGB · this controller is in the list twice: remove this one"); goto fail;
    }
    if (!want[0]) { cfg_set(sec, "match", c->name); cfg_save_if_dirty(); }
    if (c->location[0] && strcmp(wloc, c->location)) { cfg_set(sec, "loc", c->location); cfg_save_if_dirty(); }
    // ARGB headers sized as chosen in the window; then read again, with their LEDs
    if (part >= c->nzones) { snprintf(d->info, sizeof(d->info), "OpenRGB · %s · no connector %d", c->name, part + 1); goto fail; }
    int sized = apply_zones(s, (unsigned)idx, sec, c, part);
    if (sized) { Sleep(150); if (!read_ctrl(s, (unsigned)idx, c, bright)) goto fail; }
    int first = 0, nl = c->nleds;   // the LEDs this device lights: the controller's, or its connector's
    if (part >= 0) { for (int z = 0; z < part; z++) first += c->zn[z].count; nl = c->zn[part].count; }
    if (nl < 1) {   // only zones still at 0 LEDs: nothing to light until the window gives them some
        snprintf(d->info, sizeof(d->info), "OpenRGB · %s · set the LEDs on its connectors", c->name);
        goto fail;
    }
    d->nleds = nl > EXT_MAX_LEDS ? EXT_MAX_LEDS : nl;
    o = calloc(1, sizeof(orgb_t));
    if (!o) goto fail;
    o->norig = c->ncolors - first < d->nleds ? c->ncolors - first : d->nleds;
    if (o->norig < 0) o->norig = 0;
    memcpy(o->orig, c->colors + first, sizeof(unsigned) * o->norig); o->idx = (unsigned)idx; o->part = part;
    const char *where = part >= 0 ? c->zn[part].name : type_name(c->type);
    char cname[64]; snprintf(cname, sizeof(cname), "%s", c->name);
    o->st.bright = bright;
    keep_mode(sec, c, &o->st);
    const char *how = ""; float rate = 0;
    o->st.how = pick_mode(c, &o->st, d->cfg_static, &rate, &how);
    if (o->st.how != DRIVE_DIRECT) {   // which modes it has, as names and colour modes, so a report shows why
        char ml[400]; int k = 0;
        for (int m = 0; m < c->nmodes && k < (int)sizeof(ml) - 40; m++) k += snprintf(ml + k, sizeof(ml) - k, "%s%s/%d", m ? ", " : "", c->md[m].name, c->md[m].cm);
        snprintf(msg, sizeof(msg), "OpenRGB · %s · %s · %s", cname, where, how);
        if (strcmp(d->info, msg)) logf_("dev.%d (openrgb): '%s' %s: %s (modes: %s)", d->id, cname, d->cfg_static ? "set to Static in the window" : "has no Direct mode", how, ml);
    }
    if (o->st.how == DRIVE_NONE) { snprintf(msg, sizeof(msg), "OpenRGB · %s · no mode haku can set", cname); why_not(d, CAP_UNSUPPORTED, msg); goto fail; }

    // the mode: set by the controller's first device and read back; its other devices take that setup as it is
    share_t *sh = share_take(d->host, o->idx);
    if (sh) AcquireSRWLockExclusive(&sh->setup);
    int users = sh ? share_users(sh) : 0, r = 1;
    if (users) {
        if (sh->st.how != o->st.how) logf_("dev.%d (openrgb): '%s' takes the setup its controller's other device made", d->id, cname);
        o->st = sh->st;
    }
    if (part >= 0 && o->st.how == DRIVE_ONE) r = 2;   // one colour for the whole board: a connector cannot have its own
    // the first sets it (again after a reconnect); one colour is set by its first frame, and the others only when
    // OpenRGB restarted under them, or their connector got its LEDs just now: a mode is put only on the connectors that
    // have some (OpenRGB's ASUS boards), so this one still runs its own effect and frames would flash over it
    else if (users ? c->active != o->st.use_idx || sized : o->st.how != DRIVE_ONE || c->active != o->st.use_idx) {
        r = set_mode(s, o->idx, &o->st, c);
        if (sh) InterlockedIncrement(&sh->gen);
    }
    if (sh) o->gen = sh->gen;
    if (sh) { share_done(sh, r == 1, &o->st); ReleaseSRWLockExclusive(&sh->setup); }
    if (r != 1) {
        if (r == 2) { snprintf(msg, sizeof(msg), "OpenRGB · %s · steady colour for the whole board only", cname); why_not(d, CAP_UNSUPPORTED, msg); }
        else if (r == 0) { snprintf(msg, sizeof(msg), "OpenRGB · %s · did not switch to %s", cname, c->md[o->st.use_idx].name); why_not(d, CAP_FAILED, msg); }
        goto fail;
    }
    o->sh = sh;
    if (o->st.how == DRIVE_DIRECT && this_pc(d->host)) {   // an ASUS board: OpenRGB can put the wrong channels of it in Direct
        unsigned mask = 0; int hdr = 0;
        for (int z = 0; z < c->nzones; z++) {
            int arg = c->zn[z].min < c->zn[z].max;   // a header; else its own LEDs
            if ((part < 0 || z == part) && c->zn[z].count > 0) mask |= arg ? 1u << (hdr & 15) : AURA_ONBOARD;
            hdr += arg;
        }
        aura_direct(c->location, mask);
    }
    static const float DRIVE_RATE[] = { 0, 5, 4, 0 };
    d->rate = DRIVE_RATE[o->st.how];
    // a graphics card on its own I2C bus is written through its driver (AMD ADL, NVIDIA NvAPI), and OpenRGB writes
    // every zone at every frame (a Gigabyte Fusion 2 card: 8 writes): at 30/s that stutters games. 5/s at most.
    if (c->type == 2 && !_strnicmp(c->location, "I2C:", 4) && (d->rate <= 0 || d->rate > 5)) d->rate = 5;
    d->cap = DRIVE_CAP[o->st.how];
    snprintf(d->info, sizeof(d->info), "OpenRGB · %s · %s · %s", cname, where, how);
    logf_("dev.%d (openrgb): '%s' · %s, mode %s (%s), %s", d->id, cname, where, c->md[o->st.use_idx].name,
          o->st.how == DRIVE_DIRECT ? "frames" : o->st.how == DRIVE_STATIC ? "frames in Static" : "one colour, on change",
          users ? "taken from its controller's other device" : "set and read back");
    free(c);
    d->priv = o; d->sock = s;
    return 1;
fail:
    free(o); free(c); closesocket(s);
    return 0;
}

static int send_colors(ext_dev *d, const unsigned *col, int n) {
    orgb_t *o = d->priv;
    unsigned char buf[10 + EXT_MAX_LEDS * 4];
    int z = o->part >= 0 ? 4 : 0;   // a connector: its zone's number after the size
    unsigned size = 6 + z + n * 4;
    unsigned short nn = (unsigned short)n;
    memcpy(buf, &size, 4); memcpy(buf + 4, &o->part, z); memcpy(buf + 4 + z, &nn, 2); memcpy(buf + 6 + z, col, n * 4);
    return send_pkt(d->sock, o->idx, z ? PKT_UPDATEZONELEDS : PKT_UPDATELEDS, buf, size);
}

// one colour for the whole controller (DRIVE_ONE): its Static mode as it was described, with v as each of its colours
static int send_one(ext_dev *d, unsigned v) {
    orgb_t *o = d->priv;
    // the description up to its colour count, then that many colours (at least its minimum, at least one)
    int head = 2 + (o->st.use[0] | o->st.use[1] << 8) + (o->st.bright ? 48 : 36), nc = o->st.use_cmin > 0 ? o->st.use_cmin : 1;
    unsigned char m[512];
    if (head + 2 + nc * 4 > (int)sizeof(m) || head > o->st.use_len) return 1;
    memcpy(m, o->st.use, head);
    m[head] = (unsigned char)nc; m[head + 1] = (unsigned char)(nc >> 8);
    for (int i = 0; i < nc; i++) memcpy(m + head + 2 + i * 4, &v, 4);
    if (!send_mode(d, o->st.use_idx, m, head + 2 + nc * 4)) return 0;
    o->one = v; o->sent_one = 1; o->cand_at = 0;
    return 1;
}

static int near_rgb(unsigned a, unsigned b) {
    for (int k = 0; k < 24; k += 8) if (abs((int)(a >> k & 255) - (int)(b >> k & 255)) > 6) return 0;
    return 1;
}

// What the server sent meanwhile. Its device list changed: indices can shift, so 0, reconnect. The count it was asked
// for after the last frame: that frame is on the LEDs. 1: all read
static int orgb_read(ext_dev *d) {
    orgb_t *o = d->priv;
    u_long avail = 0;
    while (ioctlsocket(d->sock, FIONREAD, &avail) == 0 && avail >= 16) {
        unsigned char h[16];
        if (!tcp_recv_all(d->sock, h, 16) || memcmp(h, "ORGB", 4)) return 0;
        unsigned id, len; memcpy(&id, h + 8, 4); memcpy(&len, h + 12, 4);
        if (id == PKT_DEVICE_LIST_UPDATED) return 0;
        if (id == PKT_REQUEST_CONTROLLER_COUNT && o->asked) {
            DWORD ms = GetTickCount() - o->asked_at; o->asked = 0;
            if (ms >= 250 && !o->slow) { o->slow = 1; logf_("dev.%d (openrgb): OpenRGB took %lu ms to show a frame", d->id, ms); }
        }
        unsigned char tmp[512];
        while (len) { int k = len > sizeof(tmp) ? (int)sizeof(tmp) : (int)len; if (!tcp_recv_all(d->sock, tmp, k)) return 0; len -= k; }
    }
    return 1;
}

static int orgb_send(ext_dev *d, const rgbf *c, int n) {
    if (!orgb_read(d)) return 0;
    orgb_t *o = d->priv; DWORD now = GetTickCount();
    // OpenRGB gone: readable with nothing to read (unchanged frames are not sent, so a send would not tell)
    u_long avail = 0;
    ioctlsocket(d->sock, FIONREAD, &avail);
    if (!avail) {
        fd_set rs; FD_ZERO(&rs); FD_SET(d->sock, &rs); struct timeval tv = { 0, 0 }; char b;
        if (select(0, &rs, NULL, NULL, &tv) == 1 && recv(d->sock, &b, 1, MSG_PEEK) <= 0) return 0;
    }
    if (o->st.how == DRIVE_ONE) {   // one colour for the whole controller: its Static mode, with the frame's average
        float r = 0, g = 0, b = 0;
        for (int i = 0; i < n; i++) { r += c[i].r; g += c[i].g; b += c[i].b; }
        if (n) { r /= n; g /= n; b /= n; }
        unsigned v = to8(r) | to8(g) << 8 | to8(b) << 16;
        // a mode command can restart the controller's fade: sent only for a new colour that has held for a moment,
        // so an animation is not played on it as a stream of mode changes; going dark and lighting again are not
        // waited out
        if (o->sent_one) {
            if (near_rgb(v, o->one)) { o->cand_at = 0; return 1; }
            if (v && o->one) {
                if (!o->cand_at || !near_rgb(v, o->cand)) { o->cand = v; o->cand_at = now | 1; return 1; }
                if (now - o->cand_at < 600) return 1;
            }
        }
        return send_one(d, v);
    }
    unsigned col[EXT_MAX_LEDS];
    for (int i = 0; i < n; i++) col[i] = to8(c[i].r) | to8(c[i].g) << 8 | to8(c[i].b) << 16;
    if (o->sh && o->gen != o->sh->gen) { o->gen = o->sh->gen; o->nlast = 0; }   // the mode set again since, for another connector
    if (n == o->nlast && !memcmp(col, o->last, n * 4)) return 1;   // the same frame again: nothing to send
    // OpenRGB writes a connector's frame before it reads the next packet. Four of a board's at 30/s were more than an
    // ASUS board takes (report 34707b7981): they queued up, and a new effect showed only once the queue had run out.
    // So each frame is followed by a question, and the next one waits for its answer (3 s at most, if none comes)
    if (o->asked && now - o->asked_at < 3000) return SEND_BUSY;
    if (!send_colors(d, col, n) || !send_pkt(d->sock, 0, PKT_REQUEST_CONTROLLER_COUNT, NULL, 0)) return 0;
    o->asked = 1; o->asked_at = now;
    memcpy(o->last, col, n * 4); o->nlast = n;
    return 1;
}

static void orgb_leave(ext_dev *d, int how) {
    orgb_t *o = d->priv;
    unsigned col[EXT_MAX_LEDS] = { 0 };
    if (how == LEAVE_OFF) o->st.how == DRIVE_ONE ? send_one(d, 0) : send_colors(d, col, d->nleds);   // its colour is the mode's
    else if (how == LEAVE_RESTORE) {
        if (o->norig) send_colors(d, o->orig, o->norig < d->nleds ? o->norig : d->nleds);
        // its own effect again (the mode it had, as it was described), once the last of the controller's devices
        // lets go: earlier it would reset what the others still light
        if (o->st.mode_len && (!o->sh || share_users(o->sh) <= 1)) send_mode(d, o->st.mode_idx, o->st.mode, o->st.mode_len);
    }
}

static void orgb_close(ext_dev *d) {
    orgb_t *o = d->priv;
    // an answer left unread makes the close a reset, and the server drops what it has not read yet (the dark frame of leave)
    for (DWORD t = GetTickCount(); o && o->asked && GetTickCount() - t < 300 && orgb_read(d);) Sleep(2);
    if (o && o->sh) { AcquireSRWLockExclusive(&sh_lk); o->sh->users--; ReleaseSRWLockExclusive(&sh_lk); }
    if (d->sock != INVALID_SOCKET) closesocket(d->sock);
    d->sock = INVALID_SOCKET;
    free(d->priv); d->priv = NULL;
}

// Lists the controllers of an OpenRGB server on this PC.
static void orgb_discover(int ms, void (*found)(const disc_t *)) {
    (void)ms;
    unsigned count = 0; int bright = 0;
    SOCKET s = orgb_connect("127.0.0.1", &count, &bright);
    if (s == INVALID_SOCKET) return;
    ctrl_t *c = malloc(sizeof(ctrl_t));
    static setup_t st; const char *how; float rate;
    for (unsigned i = 0; c && i < count && i < 64; i++) {
        if (!read_ctrl(s, i, c, bright)) continue;
        disc_t x = { "openrgb", "127.0.0.1" };
        x.sub = (int)i; x.nleds = c->nleds;
        strcpy_s(x.name, sizeof(x.name), c->name);
        snprintf(x.info, sizeof(x.info), "OpenRGB · %s", type_name(c->type));
        found(&x);
        int dm = pick_mode(c, &st, 0, &rate, &how);
        if (dm == DRIVE_ONE || dm == DRIVE_NONE) continue;   // one colour for the whole board: no connectors of their own
        for (int z = 0; z < c->nzones; z++) {   // each ARGB connector on its own too
            if (c->zn[z].min >= c->zn[z].max) continue;
            x.sub = (int)i + PART_STEP * (z + 1); x.nleds = c->zn[z].count;
            snprintf(x.name, sizeof(x.name), "%s · %s", c->name, c->zn[z].name);
            snprintf(x.info, sizeof(x.info), "OpenRGB · ARGB connector");
            found(&x);
        }
    }
    free(c);
    closesocket(s);
}

// ---- what OpenRGB on this PC has, for the PC page and the diagnostics
int orgb_list(orgb_ctl *out, int max) {
    unsigned count = 0; int bright = 0;
    SOCKET s = orgb_connect("127.0.0.1", &count, &bright);
    if (s == INVALID_SOCKET) return -1;
    ctrl_t *c = malloc(sizeof(ctrl_t));
    int n = 0;
    for (unsigned i = 0; c && i < count && n < max; i++) {
        if (!read_ctrl(s, i, c, bright)) continue;
        orgb_ctl *o = &out[n++];
        o->idx = (int)i; o->type = c->type; o->leds = c->nleds;
        snprintf(o->name, sizeof(o->name), "%s", c->name);
        snprintf(o->kind, sizeof(o->kind), "%s", type_name(c->type));
    }
    free(c);
    closesocket(s);
    return n;
}

static SRWLOCK chk_lk = SRWLOCK_INIT;
static orgb_ctl chk[48];
static int chk_n, chk_state;   // 0 not looked yet, 1 looking, 2 OpenRGB answers, 3 not running, 4 not installed
static volatile LONG chk_busy;

static int server_answers(void) {
    SOCKET s = tcp_connect("127.0.0.1", ORGB_PORT, 500);
    if (s == INVALID_SOCKET) return 0;
    closesocket(s);
    return 1;
}

// OpenRGB started if needed (openrgb_app.c), its list read once it stops growing (it finds hardware for a few
// seconds after it starts), and what is new added
static unsigned __stdcall check_fn(void *p) {
    (void)p;
    net_init();
    static orgb_ctl tmp[48];
    int n = -1;
    // its devices all given back to their own lighting: not started for them, only asked if it runs anyway
    if (ext_orgb_given_back() ? server_answers() : orgbapp_ensure(server_answers)) {
        for (int i = 0, same = 0, last = -1; i < 20 && same < 2; i++) {
            if (i) Sleep(1500);
            n = orgb_list(tmp, 48);
            same = n > 0 && n == last ? same + 1 : 0;
            last = n;
        }
    }
    wchar_t exe[MAX_PATH];
    AcquireSRWLockExclusive(&chk_lk);
    chk_state = n >= 0 ? 2 : orgbapp_exe(exe, 0) ? 3 : 4; chk_n = n < 0 ? 0 : n;
    memcpy(chk, tmp, sizeof(orgb_ctl) * chk_n);
    ReleaseSRWLockExclusive(&chk_lk);
    logf_("openrgb: %s", n >= 0 ? "SDK server answers" : chk_state == 3 ? "installed, no SDK server" : "not on this PC");
#ifndef HAKU_DEV   // the test build only looks: added, the PC's own lights would be fought over with the real app
    if (n > 0) orgbapp_add_new(tmp, n);
#endif
    InterlockedExchange(&chk_busy, 0);
    ui_refresh();
    return 0;
}

void orgb_check_start(void) {
    if (InterlockedCompareExchange(&chk_busy, 1, 0)) return;
    AcquireSRWLockExclusive(&chk_lk); if (chk_state != 2) chk_state = 1; ReleaseSRWLockExclusive(&chk_lk);
    HANDLE t = (HANDLE)_beginthreadex(NULL, 0, check_fn, NULL, 0, NULL);
    if (t) CloseHandle(t); else InterlockedExchange(&chk_busy, 0);
}

// "orgb":{"state":2,"ctls":[{"i":0,"type":2,"kind":"graphics card","name":"...","leds":8}]}
int orgb_json(char *out, int cap) {
    AcquireSRWLockShared(&chk_lk);
    int n = jcat(out, cap, 0, "\"orgb\":{\"state\":%d,", chk_state);
    n += orgbapp_json(out + n, cap - n);
    n = jcat(out, cap, n, ",\"ctls\":[");
    for (int i = 0; i < chk_n && n < cap - 300; i++) {
        n = jcat(out, cap, n, "%s{\"i\":%d,\"type\":%d,\"kind\":\"%s\",\"leds\":%d,\"name\":\"", i ? "," : "", chk[i].idx, chk[i].type, chk[i].kind, chk[i].leds);
        n += json_escape_to(out + n, cap - n, chk[i].name);
        n = jcat(out, cap, n, "\"}");
    }
    n = jcat(out, cap, n, "]}");
    ReleaseSRWLockShared(&chk_lk);
    return n;
}

const ext_driver drv_openrgb = { "openrgb", "OpenRGB", 30, 1, orgb_open, orgb_send, orgb_leave, orgb_close, orgb_discover };

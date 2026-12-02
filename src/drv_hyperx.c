// SPDX-License-Identifier: GPL-3.0-only
// HyperX mice and keyboards over USB HID, after OpenRGB's HyperX controllers (gitlab.com/CalcProgrammer1/OpenRGB).
// Kingston (VID 0951) and HP (VID 03F0) ids. Every command is a feature report into the device's RAM: nothing is
// written to its memory, so a replug or NGENUITY brings its own lighting back.
//   Pulsefire FPS Pro / Core: one 264-byte report 07 0A R G B .. [8]=A0 sets the logo LED.
//   Pulsefire Haste: 04 F2 .. [8]=02 opens a frame, 81 R G B .. [8]=02 is the colour (65-byte reports, report ID 0).
//   Alloy Origins: 04 F2 .. [9]=09 opens a frame, then 9 reports of up to 16 colours (81 R G B each); the 107 key
//   LEDs are laid out with blanks at fixed places. The haku device is the keyboard's 23 columns, as for Wooting.
// Experimental: checked against OpenRGB's code and the self-test below only, on no real device. Whether a device
// keeps the colours between haku's 1-second keep-alives, and what it shows when haku leaves, is not known.
#include "devices.h"
#include <setupapi.h>
#include <hidsdi.h>
#include <stdlib.h>

enum { T_FPS, T_HASTE, T_ORIGINS };
static const int NEED[] = { 264, 65, 65 };   // the feature report each kind takes
static const char *const WHAT[] = { "mouse", "mouse", "keyboard" };
#define BUF_MAX 1024
#define OCOLS 23

// vid, pid, kind, USB interface, usage page of the lighting collection (0: any vendor page)
typedef struct { USHORT vid, pid; BYTE type, mi; USHORT page; const char *name; } model_t;
static const model_t MODELS[] = {
    { 0x0951, 0x16D7, T_FPS,     1, 0xFF01, "HyperX Pulsefire FPS Pro" },
    { 0x0951, 0x16DE, T_FPS,     1, 0xFF01, "HyperX Pulsefire Core" },
    { 0x03F0, 0x0D8F, T_FPS,     1, 0xFF01, "HyperX Pulsefire Core" },
    { 0x0951, 0x1727, T_HASTE,   3, 0xFF90, "HyperX Pulsefire Haste" },
    { 0x03F0, 0x0F8F, T_HASTE,   3, 0xFF90, "HyperX Pulsefire Haste" },
    { 0x0951, 0x16E5, T_ORIGINS, 3, 0,      "HyperX Alloy Origins" },
    { 0x03F0, 0x0591, T_ORIGINS, 3, 0xFF90, "HyperX Alloy Origins" },
};
#define NMODELS (int)(sizeof(MODELS) / sizeof(MODELS[0]))

// Alloy Origins: key LED of each row and column (0xFF: none), and where the colour stream has blanks
#define NA 0xFF
static const BYTE OMAT[6][OCOLS] = {
    { 0, NA, 12, 18, 23, 28, NA, 34, 39, 44, 50, NA, 55, 61, 65, 71, 77, 81, 86, NA, NA, NA, NA },
    { 1, 7, 13, 19, 24, 29, 35, 40, 45, 51, 56, NA, 62, 66, 71, 72, 78, 82, 87, 90, 95, 99, 104 },
    { 2, NA, 8, 14, 20, 25, NA, 30, 36, 41, 46, 52, 57, 63, 67, 73, 79, 83, 88, 91, 96, 100, 105 },
    { 3, NA, 9, 15, 21, 26, NA, 31, 37, 42, 47, 53, 58, 64, 68, 74, NA, NA, NA, 92, 97, 101, NA },
    { 4, 6, 10, 16, 22, 27, NA, 32, NA, 38, 43, 48, 54, 59, 69, 75, NA, 84, NA, 93, 98, 102, 106 },
    { 5, 11, 17, NA, NA, NA, NA, 33, NA, NA, NA, NA, 49, 60, 70, 76, 80, 85, 89, 94, NA, 103, NA },
};
#define OLEDS 107
static const BYTE OSKIP[] = { 23, 29, 41, 47, 59, 70, 71, 87, 88, 93, 99, 100, 102, 108, 113, 114, 120, 123, 124 };
#define OSTREAM (OLEDS + (int)sizeof(OSKIP))
#define OPACKETS 9

// the model of a lower-case HID path ("...vid_0951&pid_16e5&mi_03&col02..."), or NULL
static const model_t *model_of_path(const wchar_t *low) {
    const wchar_t *v = wcsstr(low, L"vid_"), *p = wcsstr(low, L"&pid_"), *mi = wcsstr(low, L"&mi_");
    unsigned vid, pid, in;
    if (!v || !p || !mi || swscanf(v + 4, L"%4x", &vid) != 1 || swscanf(p + 5, L"%4x", &pid) != 1 || swscanf(mi + 4, L"%2x", &in) != 1) return NULL;
    for (int i = 0; i < NMODELS; i++)
        if (MODELS[i].vid == vid && MODELS[i].pid == pid && MODELS[i].mi == in) return &MODELS[i];
    return NULL;
}

// ---- the reports (no device needed)
static void fps_packet(BYTE *p, BYTE r, BYTE g, BYTE b) {
    memset(p, 0, 264); p[0] = 0x07; p[1] = 0x0A; p[2] = r; p[3] = g; p[4] = b; p[8] = 0xA0;
}
static void haste_packets(BYTE *setup, BYTE *col, BYTE r, BYTE g, BYTE b) {
    memset(setup, 0, 65); setup[1] = 0x04; setup[2] = 0xF2; setup[8] = 0x02;
    memset(col, 0, 65);   col[1] = 0x81; col[2] = r; col[3] = g; col[4] = b; col[8] = 0x02;
}
// pk[0] opens the frame, pk[1..9] carry the stream; cols: n colours (r, g, b), one per keyboard column
static void origins_packets(BYTE pk[1 + OPACKETS][65], const BYTE *cols, int n) {
    BYTE led[OLEDS][3] = { 0 }, done[OLEDS] = { 0 }, stream[OSTREAM][3] = { 0 };
    for (int y = 0; y < 6; y++) for (int x = 0; x < OCOLS; x++) {
        int l = OMAT[y][x];
        if (l == NA || done[l]) continue;   // LED 71 is in the matrix twice: its first place counts
        done[l] = 1;
        if (x < n) memcpy(led[l], cols + x * 3, 3);
    }
    for (int s = 0, k = 0, j = 0; s < OSTREAM; s++) {
        if (k < (int)sizeof(OSKIP) && OSKIP[k] == s) { k++; continue; }
        memcpy(stream[s], led[j++], 3);
    }
    memset(pk, 0, (1 + OPACKETS) * 65);
    pk[0][1] = 0x04; pk[0][2] = 0xF2; pk[0][9] = 0x09;
    for (int i = 0, s = 0; i < OPACKETS; i++) {
        int m = OSTREAM - s > 16 ? 16 : OSTREAM - s;
        if (m <= 0) { pk[1 + i][1] = 0x81; continue; }   // past the stream: one black colour, as OpenRGB sends
        for (int c = 0; c < m; c++, s++) { pk[1 + i][c * 4 + 1] = 0x81; memcpy(&pk[1 + i][c * 4 + 2], stream[s], 3); }
    }
}

// ---- the device
typedef struct { HANDLE h; const model_t *m; int flen; BYTE buf[BUF_MAX]; } hx_t;

// Walks the lighting collections of the models above in a stable order; cb returns 1 to stop and then owns the
// handle. index counts devices of the same model.
typedef int (*hx_cb)(HANDLE h, const model_t *m, int index, int flen, void *ctx);
static int each_device(hx_cb cb, void *ctx) {
    GUID hid; HidD_GetHidGuid(&hid);
    HDEVINFO set = SetupDiGetClassDevsW(&hid, NULL, NULL, DIGCF_PRESENT | DIGCF_DEVICEINTERFACE);
    if (set == INVALID_HANDLE_VALUE) return 0;
    SP_DEVICE_INTERFACE_DATA ifd = { sizeof(ifd) };
    int count[NMODELS] = { 0 }, stop = 0;
    for (DWORD i = 0; !stop && SetupDiEnumDeviceInterfaces(set, NULL, &hid, i, &ifd); i++) {
        BYTE buf[1024]; SP_DEVICE_INTERFACE_DETAIL_DATA_W *det = (void *)buf;
        det->cbSize = sizeof(*det);
        if (!SetupDiGetDeviceInterfaceDetailW(set, &ifd, det, sizeof(buf), NULL, NULL)) continue;
        wchar_t low[512]; wcsncpy_s(low, 512, det->DevicePath, _TRUNCATE); _wcslwr_s(low, 512);
        const model_t *m = model_of_path(low);
        if (!m) continue;
        HANDLE h = CreateFileW(det->DevicePath, GENERIC_READ | GENERIC_WRITE, FILE_SHARE_READ | FILE_SHARE_WRITE, NULL, OPEN_EXISTING, 0, NULL);
        if (h == INVALID_HANDLE_VALUE) continue;
        // identified before anything is sent: the ids again, a vendor collection, a feature report the commands fit
        HIDD_ATTRIBUTES at = { sizeof(at) };
        PHIDP_PREPARSED_DATA pp = NULL; HIDP_CAPS caps = { 0 };
        int ok = HidD_GetAttributes(h, &at) && at.VendorID == m->vid && at.ProductID == m->pid && HidD_GetPreparsedData(h, &pp) &&
                 HidP_GetCaps(pp, &caps) == HIDP_STATUS_SUCCESS && (m->page ? caps.UsagePage == m->page : caps.UsagePage >= 0xFF00) &&
                 caps.FeatureReportByteLength >= NEED[m->type] && caps.FeatureReportByteLength <= BUF_MAX &&
                 // shortcut: with no page known, one keyboard's several vendor collections would list it twice, so only the
                 // first is taken; two such keyboards on one PC show as one until its page is known from a real one
                 (m->page || !count[m - MODELS]);
        if (pp) HidD_FreePreparsedData(pp);
        if (ok && cb(h, m, count[m - MODELS]++, caps.FeatureReportByteLength, ctx)) { stop = 1; continue; }
        CloseHandle(h);
    }
    SetupDiDestroyDeviceInfoList(set);
    return stop;
}

static int feature(hx_t *x, const BYTE *data, int len) {
    memset(x->buf, 0, x->flen); memcpy(x->buf, data, len);
    return HidD_SetFeature(x->h, x->buf, x->flen);
}

static int frame(hx_t *x, const rgbf *c, int n) {
    if (x->m->type == T_ORIGINS) {
        BYTE cols[OCOLS * 3] = { 0 }, pk[1 + OPACKETS][65];
        for (int i = 0; i < n && i < OCOLS; i++) { cols[i * 3] = to8(c[i].r); cols[i * 3 + 1] = to8(c[i].g); cols[i * 3 + 2] = to8(c[i].b); }
        origins_packets(pk, cols, n < OCOLS ? n : OCOLS);
        for (int i = 0; i < 1 + OPACKETS; i++) if (!feature(x, pk[i], 65)) return 0;
        return 1;
    }
    BYTE r = n ? to8(c[0].r) : 0, g = n ? to8(c[0].g) : 0, b = n ? to8(c[0].b) : 0;
    if (x->m->type == T_FPS) { BYTE p[264]; fps_packet(p, r, g, b); return feature(x, p, 264); }
    BYTE s[65], p[65]; haste_packets(s, p, r, g, b);
    return feature(x, s, 65) && feature(x, p, 65);
}

static void product(HANDLE h, const model_t *m, char *out, int cap) {
    wchar_t w[64] = L"";
    if (!HidD_GetProductString(h, w, sizeof(w)) || !w[0]) { snprintf(out, cap, "%s", m->name); return; }
    if (!WideCharToMultiByte(CP_UTF8, 0, w, -1, out, cap, NULL, NULL)) snprintf(out, cap, "%s", m->name);   // too long: unterminated
}

typedef struct { const char *host; int sub; hx_t *x; } find_ctx;
static int take(HANDLE h, const model_t *m, int index, int flen, void *arg) {
    find_ctx *f = arg;
    char host[16]; snprintf(host, sizeof(host), "%04X:%04X", m->vid, m->pid);
    if (_stricmp(host, f->host) || index != (f->sub < 0 ? 0 : f->sub)) return 0;
    f->x->h = h; f->x->m = m; f->x->flen = flen;
    return 1;
}

static int hx_open(ext_dev *d) {
    hx_t *x = calloc(1, sizeof(hx_t));
    if (!x) return 0;
    find_ctx f = { d->host, d->sub, x };
    if (!each_device(take, &f)) { free(x); return 0; }
    d->priv = x;
    char nm[64]; product(x->h, x->m, nm, sizeof(nm));
    snprintf(d->info, sizeof(d->info), "%s · %s · USB · experimental", nm, WHAT[x->m->type]);
    d->nleds = x->m->type == T_ORIGINS ? OCOLS : 1;
    logf_("hyperx: %04X:%04X opened, feature report %d (experimental)", x->m->vid, x->m->pid, x->flen);
    return 1;
}

static int hx_send(ext_dev *d, const rgbf *c, int n) { return frame(d->priv, c, n); }

// No command that hands the lighting back is known: KEEP and RESTORE leave the last colours; NGENUITY or a replug
// brings the device's own
static void hx_leave(ext_dev *d, int how) {
    if (d->priv && how == LEAVE_OFF) { rgbf k[OCOLS] = { 0 }; frame(d->priv, k, OCOLS); }
}

static void hx_close(ext_dev *d) {
    hx_t *x = d->priv;
    if (!x) return;
    if (x->h && x->h != INVALID_HANDLE_VALUE) CloseHandle(x->h);
    free(x); d->priv = NULL;
}

typedef struct { void (*found)(const disc_t *); } disc_ctx;
static int report(HANDLE h, const model_t *m, int index, int flen, void *arg) {
    (void)flen;
    disc_t x = { "hyperx" };
    snprintf(x.host, sizeof(x.host), "%04X:%04X", m->vid, m->pid);
    x.sub = index;
    char nm[64]; product(h, m, nm, sizeof(nm));
    if (index) snprintf(x.name, sizeof(x.name), "%s %d", nm, index + 1); else snprintf(x.name, sizeof(x.name), "%s", nm);
    x.nleds = m->type == T_ORIGINS ? OCOLS : 1;
    snprintf(x.info, sizeof(x.info), "%s · %s · USB · experimental", nm, WHAT[m->type]);
    ((disc_ctx *)arg)->found(&x);
    return 0;
}

static void hx_discover(int ms, void (*found)(const disc_t *)) {
    (void)ms;
    disc_ctx c = { found };
    each_device(report, &c);
}

const ext_driver drv_hyperx = { "hyperx", "HyperX", 30, 1, hx_open, hx_send, hx_leave, hx_close, hx_discover };

#ifdef HYPERX_TEST   // cl /DHYPERX_TEST src\drv_hyperx.c: ids, the Alloy Origins layout and every report, no HID device opened
#include <assert.h>
#include <stdio.h>
void logf_(const char *fmt, ...) { (void)fmt; }

int main(void) {
    for (int i = 0; i < NMODELS; i++) for (int j = i + 1; j < NMODELS; j++)
        assert(MODELS[i].vid != MODELS[j].vid || MODELS[i].pid != MODELS[j].pid);
    assert(model_of_path(L"\\\\?\\hid#vid_0951&pid_16e5&mi_03&col02#8&1&0001#{4d1e55b2}")->type == T_ORIGINS);
    assert(model_of_path(L"\\\\?\\hid#vid_03f0&pid_0d8f&mi_01#7&2&0000#{4d1e55b2}")->type == T_FPS);
    assert(!model_of_path(L"\\\\?\\hid#vid_0951&pid_16e5&mi_00#x"));    // the typing interface, not the lighting one
    assert(!model_of_path(L"\\\\?\\hid#vid_0951&pid_16e5#x"));           // no interface number
    assert(!model_of_path(L"\\\\?\\hid#vid_0951&pid_1723&mi_03#x"));    // a HyperX not in the list
    assert(!model_of_path(L"\\\\?\\hid#vid_1462&pid_16e5&mi_03#x"));

    // every key LED in one column, LED 71 at its first place
    int seen[OLEDS] = { 0 }, n = 0;
    for (int y = 0; y < 6; y++) for (int x = 0; x < OCOLS; x++) if (OMAT[y][x] != NA) { assert(OMAT[y][x] < OLEDS); n += !seen[OMAT[y][x]]++; }
    assert(n == OLEDS && seen[71] == 2);
    for (int i = 1; i < (int)sizeof(OSKIP); i++) assert(OSKIP[i] > OSKIP[i - 1] && OSKIP[i] < OSTREAM);

    BYTE cols[OCOLS * 3], pk[1 + OPACKETS][65];
    for (int x = 0; x < OCOLS; x++) { cols[x * 3] = (BYTE)(x + 1); cols[x * 3 + 1] = 0x40; cols[x * 3 + 2] = (BYTE)(200 - x); }
    origins_packets(pk, cols, OCOLS);
    assert(pk[0][0] == 0 && pk[0][1] == 0x04 && pk[0][2] == 0xF2 && pk[0][9] == 0x09);
    // the stream back from the packets, each colour behind its 0x81
    BYTE st[OPACKETS * 16][3]; int ns = 0;
    for (int i = 0; i < OPACKETS; i++) for (int c = 0; c < 16 && pk[1 + i][c * 4 + 1] == 0x81; c++) memcpy(st[ns++], &pk[1 + i][c * 4 + 2], 3);
    assert(ns == OSTREAM + 1);   // 126 colours (7 full packets and 14), then the 9th carries one black colour
    for (int i = 0; i < (int)sizeof(OSKIP); i++) assert(!st[OSKIP[i]][0] && !st[OSKIP[i]][1] && !st[OSKIP[i]][2]);
    // stream place of LED l: l plus the blanks before it
    for (int l = 0; l < OLEDS; l++) {
        int s = l; for (int i = 0; i < (int)sizeof(OSKIP); i++) if (OSKIP[i] <= s) s++;
        int col = -1; for (int y = 0; y < 6 && col < 0; y++) for (int x = 0; x < OCOLS; x++) if (OMAT[y][x] == l) { col = x; break; }
        assert(!memcmp(st[s], cols + col * 3, 3));
    }
    assert(st[0][0] == 1 && st[71 + 7][0] == 16);   // LED 0: column 0; LED 71 (7 blanks before it): column 15

    // fewer columns than the keyboard: the rest dark
    origins_packets(pk, cols, 1);
    assert(pk[1][2] == 1 && pk[1][1 * 4 + 2] == 1 && pk[1][7 * 4 + 2] == 0);   // LEDs 0 and 1 in column 0, LED 7 in column 1

    BYTE f[264]; fps_packet(f, 1, 2, 3);
    assert(f[0] == 7 && f[1] == 0x0A && f[2] == 1 && f[3] == 2 && f[4] == 3 && f[8] == 0xA0 && !f[5] && !f[263]);
    BYTE s[65], c[65]; haste_packets(s, c, 9, 8, 7);
    assert(!s[0] && s[1] == 4 && s[2] == 0xF2 && s[8] == 2 && !c[0] && c[1] == 0x81 && c[2] == 9 && c[4] == 7 && c[8] == 2);

    printf("hyperx: %d models, Alloy Origins layout and reports ok\n", NMODELS);
    return 0;
}
#endif

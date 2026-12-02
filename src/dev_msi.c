// SPDX-License-Identifier: GPL-3.0-only
// MSI Mystic Light, 185-byte protocol, per-LED "sync" direct mode (protocol as documented by OpenRGB).
// Boards are opened by USB id from BOARDS: MS-7D73 (MPG B650I EDGE WIFI) is verified on hardware, the others
// follow OpenRGB's table for this protocol and are experimental.
// The 0x53 per-LED packet: the board's own LEDs first (onboard, light pipes, one per 12 V JRGB header: all get the
// board colour), then 40 JRAINBOW1 LEDs, then 40 JRAINBOW2 LEDs (the strip again, where the board has that header).
// The board's own configuration is snapshotted on start and written back on exit
// (the save-to-flash flag is never set).
#include "common.h"
#include <setupapi.h>
#include <hidsdi.h>

#define FEAT_LEN 761
#define CFG_LEN  185
#define PL_LEN   (5 + 240 * 3)
#define BUF_MAX  1024

// from OpenRGB's MSIMotherboard185Controller board_configs (per-LED boards, no firmware minimum):
// pid, LEDs in front of JRAINBOW1 (onboard + pipe 1 + pipe 2 + JRGB headers), has JRAINBOW2
typedef struct { WORD pid; BYTE front, jr2; } board_t;
static const board_t BOARDS[] = {
    { 0x7C02,  8, 1 }, // MAG B450 TOMAHAWK MAX
    { 0x7C60,  7, 1 }, // TRX40-A PRO
    { 0x7C67,  7, 0 }, // MAG B365M MORTAR
    { 0x7C71, 13, 1 }, // MEG Z490 ACE
    { 0x7C73, 11, 1 }, // MPG Z490 GAMING CARBON WIFI
    { 0x7C75,  7, 1 }, // MPG Z490 GAMING PLUS
    { 0x7C77,  0, 1 }, // MEG Z490I UNIFY
    { 0x7C79,  8, 1 }, // MPG Z490 GAMING EDGE WIFI
    { 0x7C80,  8, 1 }, // MAG Z490 TOMAHAWK
    { 0x7C81,  8, 1 }, // MAG B460 TOMAHAWK
    { 0x7C82,  7, 0 }, // MAG B460M MORTAR WIFI
    { 0x7C87,  8, 1 }, // B450M BAZOOKA MAX WIFI
    { 0x7C90, 11, 1 }, // MPG B550 GAMING CARBON WIFI
    { 0x7C91,  8, 1 }, // MAG B550 TOMAHAWK
    { 0x7C92,  6, 0 }, // MPG B550I GAMING EDGE WIFI
    { 0x7C94,  7, 1 }, // MAG B550M MORTAR
    { 0x7C95,  8, 1 }, // B550M PRO-VDH WIFI
    { 0x7C98,  7, 0 }, // Z490 PLUS
    { 0x7D03, 34, 1 }, // MPG Z590 GODLIKE
    { 0x7D06,  9, 1 }, // MPG Z590 GAMING FORCE
    { 0x7D07, 11, 1 }, // MPG Z590 GAMING EDGE WIFI
    { 0x7D08,  8, 1 }, // MAG Z590 TOMAHAWK
    { 0x7D09,  8, 1 }, // Z590-A PRO WIFI
    { 0x7D13,  7, 1 }, // MEG B550 UNIFY
    { 0x7D14,  7, 0 }, // A520M PRO
    { 0x7D15,  8, 1 }, // MAG B560 TOMAHAWK WIFI
    { 0x7D17,  8, 1 }, // MAG B560M MORTAR
    { 0x7D18,  8, 0 }, // MAG B560M PRO-VDH
    { 0x7D19,  8, 0 }, // MPG B560I GAMIING EDGE WIFI
    { 0x7D20,  8, 0 }, // MAG B560M PRO
    { 0x7D25,  8, 1 }, // PRO Z690-A WIFI DDR4
    { 0x7D27,  8, 1 }, // MEG Z690 ACE
    { 0x7D28,  7, 1 }, // MEG Z690 UNIFY-X
    { 0x7D29,  6, 0 }, // MEG Z690I UNIFY
    { 0x7D30, 14, 1 }, // MPG Z690 CARBON WIFI
    { 0x7D31, 14, 1 }, // MPG EDGE WIFI DDR4
    { 0x7D32,  2, 1 }, // MAG Z690 TOMAHAWK WIFI DDR4
    { 0x7D33,  8, 0 }, // PRO Z790-VC WIFI
    { 0x7D36,  8, 0 }, // PRO Z690-P DDR4
    { 0x7D37,  8, 1 }, // PRO B760M-VC WIFI (MS-7D37) - fans on JRAINBOW2
    { 0x7D38,  1, 1 }, // MEG Z590 UNIFY-X
    { 0x7D40,  1, 0 }, // MPG B760i EDGE WIFI DDR4
    { 0x7D41,  8, 1 }, // MAG B660M TOMAHAWK WIFI DDR4
    { 0x7D42,  8, 1 }, // MAG B660 MORTAR WIFI DDR4
    { 0x7D43,  2, 1 }, // PRO B660M-A WIFI DDR4
    { 0x7D46,  2, 1 }, // PRO H610M-G DDR4
    { 0x7D50, 19, 1 }, // MEG X570S ACE MAX
    { 0x7D51,  8, 1 }, // MEG X570S UNIFY-X MAX
    { 0x7D52, 21, 1 }, // MPG X570S CARBON EK X
    { 0x7D53,  8, 1 }, // MPG X570S EDGE MAX WIFI
    { 0x7D54,  8, 1 }, // MAG X570S TOMAHAWK MAX WIFI
    { 0x7D59,  2, 1 }, // PRO B660-A DDR4
    { 0x7D67,  1, 1 }, // PRO X670-P WIFI
    { 0x7D69, 16, 1 }, // MEG X670E ACE
    { 0x7D70,  7, 1 }, // MPG X670E Carbon WIFI
    { 0x7D73,  1, 0 }, // MPG B650I EDGE WIFI: verified on hardware
    { 0x7D74,  7, 1 }, // MPG B650 CARBON WIFI
    { 0x7D75,  2, 1 }, // MAG B650 TOMAHAWK WIFI
    { 0x7D76,  2, 1 }, // MAG B650M MORTAR WIFI
    { 0x7D77,  2, 1 }, // PRO B650M-A WIFI
    { 0x7D78,  2, 1 }, // PRO B650-P WIFI
    { 0x7D86, 23, 1 }, // MEG Z790 ACE
    { 0x7D88,  1, 0 }, // MPG Z790-S WIFI
    { 0x7D89,  7, 1 }, // MPG Z790 CARBON WIFI
    { 0x7D90,  1, 1 }, // B760M BOMBER DDR4
    { 0x7D91,  2, 1 }, // MAG Z790 TOMAHAWK WIFI
    { 0x7D93,  7, 1 }, // Z790 GAMING PRO WIFI
    { 0x7D96,  2, 1 }, // MAG B760 TOMAHAWK WIFI DDR5
    { 0x7D97,  8, 1 }, // MAG B660 MORTAR MAX WIFI DDR4
    { 0x7D98,  1, 1 }, // PRO B760-P WIFI DDR4
    { 0x7D99,  7, 1 }, // PRO B760M-A WIFI DDR4
    { 0x7E01,  1, 1 }, // MAG B760M MORTAR MAX
    { 0x7E03,  6, 0 }, // MPG Z790I EDGE WIFI
    { 0x7E06,  2, 1 }, // PRO Z790-P WIFI DDR4
    { 0x7E07,  2, 1 }, // PRO Z790-A WIFI DDR4
    { 0x7E09,  0, 1 }, // B650M PROJECT ZERO
    { 0x7E10,  8, 1 }, // MPG B650 EDGE WIFI
    { 0x7E12,  2, 1 }, // MAG X670E TOMAHAWK WIFI
    { 0x7E16,  2, 1 }, // X670E GAMING PLUS WIFI
    { 0x7E24,  2, 1 }, // B650M GAMING PLUS WIFI
    { 0x7E25,  2, 1 }, // MAG Z790 TOMAHAWK MAX WIFI
    { 0x7E26,  2, 1 }, // B650 GAMING PLUS WIFI
    { 0x7E27,  2, 1 }, // PRO B650M-P
    { 0x7E30,  2, 1 }, // B650M GAMING WIFI (MS-7E30)
};
static const board_t *bd;   // the board found
static int flen = FEAT_LEN; // feature report buffer length for it

static HANDLE dev = INVALID_HANDLE_VALUE;
static BYTE   orig[CFG_LEN];
static BYTE   last[PL_LEN];
static int    have_orig, direct_on;

static const board_t *board_by_pid(WORD pid) {
    for (int i = 0; i < (int)(sizeof(BOARDS) / sizeof(BOARDS[0])); i++) if (BOARDS[i].pid == pid) return &BOARDS[i];
    return NULL;
}

// the board in a lower-case HID device path ("...vid_1462&pid_7d73..."), or NULL
static const board_t *board_of_path(const wchar_t *low) {
    const wchar_t *p = wcsstr(low, L"vid_1462&pid_");
    unsigned pid;
    return p && swscanf(p + 13, L"%4x", &pid) == 1 ? board_by_pid((WORD)pid) : NULL;
}

static HANDLE find_device(void) {
    GUID hid; HidD_GetHidGuid(&hid);
    HDEVINFO set = SetupDiGetClassDevsW(&hid, NULL, NULL, DIGCF_PRESENT | DIGCF_DEVICEINTERFACE);
    SP_DEVICE_INTERFACE_DATA ifd = { sizeof(ifd) };
    HANDLE h = INVALID_HANDLE_VALUE;
    for (DWORD i = 0; h == INVALID_HANDLE_VALUE && SetupDiEnumDeviceInterfaces(set, NULL, &hid, i, &ifd); i++) {
        BYTE buf[1024]; SP_DEVICE_INTERFACE_DETAIL_DATA_W *det = (void *)buf;
        det->cbSize = sizeof(*det);
        if (!SetupDiGetDeviceInterfaceDetailW(set, &ifd, det, sizeof(buf), NULL, NULL)) continue;
        wchar_t low[512]; wcsncpy_s(low, 512, det->DevicePath, _TRUNCATE); _wcslwr_s(low, 512);
        const board_t *b = board_of_path(low);
        if (!b) continue;
        h = CreateFileW(det->DevicePath, GENERIC_READ | GENERIC_WRITE, FILE_SHARE_READ | FILE_SHARE_WRITE,
                        NULL, OPEN_EXISTING, 0, NULL);
        if (h == INVALID_HANDLE_VALUE) continue;
        // the per-LED packet must fit the board's feature reports; never send less than the verified board takes
        PHIDP_PREPARSED_DATA pp; HIDP_CAPS caps = { 0 };
        if (HidD_GetPreparsedData(h, &pp)) { HidP_GetCaps(pp, &caps); HidD_FreePreparsedData(pp); }
        if (caps.FeatureReportByteLength < PL_LEN || caps.FeatureReportByteLength > BUF_MAX) {
            logf_("msi: %04X feature length %u, not the 185-byte protocol", b->pid, caps.FeatureReportByteLength);
            CloseHandle(h); h = INVALID_HANDLE_VALUE; continue;
        }
        bd = b; flen = max(caps.FeatureReportByteLength, FEAT_LEN);
    }
    SetupDiDestroyDeviceInfoList(set);
    return h;
}

static BOOL set_feature(const BYTE *data, int len) {
    BYTE buf[BUF_MAX] = { 0 };
    memcpy(buf, data, len);
    return HidD_SetFeature(dev, buf, flen);
}

static void backup_path(wchar_t *p) { app_data_path(L"msi_backup.bin", p); }

static void build_enable(BYTE *en) {
    memset(en, 0, CFG_LEN);
    en[0] = 0x52;
    static const int zones10[] = { 1, 11, 21, 64, 74, 84, 94, 104, 114, 124, 134, 144, 154, 164, 174 };
    for (int i = 0; i < 15; i++) en[zones10[i]] = 1;               // effect = static
    en[31] = 1; en[42] = 1; en[53] = 1;
    en[1 + 4] = 0x08;  en[1 + 8] = 0x80;                           // j_rgb_1
    en[11 + 4] = 0x2A; en[11 + 8] = 0x80;                          // j_pipe_1
    en[21 + 4] = 0x2A; en[21 + 8] = 0x80;                          // j_pipe_2
    en[31 + 4] = 0x29; en[31 + 8] = 0x80; en[31 + 10] = 40;        // j_rainbow_1, 40 LEDs (sync mode)
    en[42 + 4] = 0x29; en[42 + 8] = 0x80; en[42 + 10] = 40;        // j_rainbow_2
    en[53 + 4] = 0x29; en[53 + 8] = 0x82; en[53 + 10] = 120;       // j_corsair
    en[64 + 4] = 0x28; en[64 + 8] = 0x80;                          // j_corsair_outerll120
    en[74] = 0x25; en[74 + 4] = 0xA9; en[74 + 8] = 0xBF;           // on_board_led: direct, full sync
    for (int z = 84; z <= 164; z += 10) { en[z + 4] = 0x28; en[z + 8] = 0x80; }
    en[174 + 4] = 0x2A; en[174 + 8] = 0x80;                        // j_rgb_2
}

// 1: the board is there (nothing is sent to it: its lighting is given back to Mystic Light / MSI Center)
int msi_probe(void) {
    HANDLE h = find_device();
    if (h == INVALID_HANDLE_VALUE) return 0;
    CloseHandle(h);
    return 1;
}

int msi_open(void) {
    dev = find_device();
    if (dev == INVALID_HANDLE_VALUE) { logf_("msi: device not found"); return 0; }

    wchar_t bp[MAX_PATH]; backup_path(bp);
    logf_("msi: board %04X%s", bd->pid, bd->pid == 0x7D73 ? "" : " (experimental: per OpenRGB, untested here)");
    BYTE cur[BUF_MAX] = { 0x52 };
    BOOL got = HidD_GetFeature(dev, cur, flen) && cur[0] == 0x52;
    if (!got && bd->pid != 0x7D73) {
        // an unverified board must answer with its configuration before anything is written to it
        logf_("msi: no configuration read (%lu), board left alone", GetLastError());
        CloseHandle(dev); dev = INVALID_HANDLE_VALUE; return 0;
    }
    if (got && cur[74] != 0x25) {
        // Board is in its own mode: this is the config to restore on exit. Keep a copy on disk
        // in case we crash and the next start finds the board still in direct mode.
        memcpy(orig, cur, CFG_LEN); orig[184] = 0; have_orig = 1;
        FILE *f = _wfopen(bp, L"wb"); if (f) { fwrite(orig, 1, CFG_LEN, f); fclose(f); }
    } else {
        FILE *f = _wfopen(bp, L"rb");
        if (f) { have_orig = fread(orig, 1, CFG_LEN, f) == CFG_LEN; fclose(f); orig[184] = 0; }
    }
    logf_("msi: opened, restore snapshot %s", have_orig ? "ok" : "missing");

    BYTE en[CFG_LEN]; build_enable(en);
    if (!set_feature(en, CFG_LEN)) { logf_("msi: enable direct failed %lu", GetLastError()); CloseHandle(dev); dev = INVALID_HANDLE_VALUE; return 0; }
    direct_on = 1;
    memset(last, 0xFF, sizeof(last));
    return 1;
}

static BYTE to8(float v) { return (BYTE)(clampf(v, 0, 1) * 255.0f + 0.5f); }
static void put(BYTE *pl, int led, const rgbf *c) { BYTE *p = &pl[5 + led * 3]; p[0] = to8(c->r); p[1] = to8(c->g); p[2] = to8(c->b); }

// the 0x53 per-LED packet for board b: its own LEDs in the board colour, the strip on JRAINBOW1 (and JRAINBOW2)
static void build_frame(BYTE *pl, const board_t *b, const rgbf *gpu, int n, const rgbf *board) {
    static const BYTE hdr[5] = { 0x53, 0x25, 0x06, 0x00, 0x00 };
    memset(pl, 0, PL_LEN); memcpy(pl, hdr, 5);
    if (board) for (int i = 0; i < b->front; i++) put(pl, i, board);
    for (int i = 0; i < n && i < 40; i++) {
        put(pl, b->front + i, &gpu[i]);
        if (b->jr2) put(pl, b->front + 40 + i, &gpu[i]);
    }
}

// Returns 1 if a packet was sent, 0 if unchanged, -1 on error.
int msi_send(const rgbf *gpu, int n, const rgbf *board) {
    if (dev == INVALID_HANDLE_VALUE) return -1;
    BYTE pl[PL_LEN];
    build_frame(pl, bd, gpu, n, board);
    if (memcmp(pl, last, PL_LEN) == 0) return 0;
    if (!set_feature(pl, PL_LEN)) {
        DWORD e = GetLastError();
        logf_("msi: frame failed %lu, reopening", e);
        CloseHandle(dev);
        dev = INVALID_HANDLE_VALUE;
        if (!msi_open()) return -1;   // e.g. after resume from sleep
        return set_feature(pl, PL_LEN) ? 1 : -1;
    }
    memcpy(last, pl, PL_LEN);
    return 1;
}

void msi_restore(void) {
    if (dev == INVALID_HANDLE_VALUE || !direct_on || !have_orig) return;
    // The Mystic Light app sends the configuration twice.
    set_feature(orig, CFG_LEN); Sleep(20); set_feature(orig, CFG_LEN);
    direct_on = 0;
    logf_("msi: restored board effect");
}

void msi_close(void) {
    if (dev != INVALID_HANDLE_VALUE) CloseHandle(dev);
    dev = INVALID_HANDLE_VALUE;
}

#ifdef MSI_TEST   // cl /DMSI_TEST src\dev_msi.c: the board table and the packet layout, no HID device opened
#include <assert.h>
#include <stdio.h>
void logf_(const char *fmt, ...) { (void)fmt; }
void app_data_path(const wchar_t *name, wchar_t *out) { (void)name; out[0] = 0; }

// the packet as it was built before the board table (0.4.97), for the verified board
static void frame_with_old_formula(BYTE *pl, const rgbf *gpu, int n, const rgbf *board) {
    BYTE p[PL_LEN] = { 0x53, 0x25, 0x06, 0x00, 0x00 };
    if (board) { p[5] = to8(board->r); p[6] = to8(board->g); p[7] = to8(board->b); }
    for (int i = 0; i < n && i < 40; i++) { BYTE *c = &p[5 + (1 + i) * 3]; c[0] = to8(gpu[i].r); c[1] = to8(gpu[i].g); c[2] = to8(gpu[i].b); }
    memcpy(pl, p, PL_LEN);
}

int main(void) {
    int nb = (int)(sizeof(BOARDS) / sizeof(BOARDS[0]));
    for (int i = 0; i < nb; i++) {
        assert(BOARDS[i].front + 80 <= 240);                 // both JRAINBOW blocks fit the packet
        for (int j = i + 1; j < nb; j++) assert(BOARDS[i].pid != BOARDS[j].pid);
    }
    assert(board_of_path(L"\\\\?\\hid#vid_1462&pid_7d73&col01#7&1&0000#{4d1e55b2}")->pid == 0x7D73);
    assert(board_of_path(L"\\\\?\\hid#vid_1462&pid_7c92#6&2&0000#{4d1e55b2}")->front == 6);
    assert(!board_of_path(L"\\\\?\\hid#vid_1462&pid_7c56#x"));   // OpenRGB needs firmware 6 on it: not listed
    assert(!board_of_path(L"\\\\?\\hid#vid_1462&pid_0076#x"));   // one id shared by several boards
    assert(!board_of_path(L"\\\\?\\hid#vid_1044&pid_7d73#x"));
    assert(!board_of_path(L"\\\\?\\hid#vid_1462&pid_"));

    rgbf gpu[48], board = { 0.2f, 0.5f, 1.0f };
    for (int i = 0; i < 48; i++) { gpu[i].r = i / 47.0f; gpu[i].g = 1 - i / 47.0f; gpu[i].b = (i % 3) / 2.0f; }
    BYTE a[PL_LEN], b[PL_LEN];

    // the verified board: byte for byte what was sent before, with and without a board colour
    const board_t *b7 = board_by_pid(0x7D73);
    for (int n = 0; n <= 48; n += 12) {
        build_frame(a, b7, gpu, n, &board); frame_with_old_formula(b, gpu, n, &board); assert(!memcmp(a, b, PL_LEN));
        build_frame(a, b7, gpu, n, NULL);   frame_with_old_formula(b, gpu, n, NULL);   assert(!memcmp(a, b, PL_LEN));
    }

    // MEG Z590 GODLIKE: 0 onboard + 15 + 18 pipe LEDs + 1 JRGB in front, then JRAINBOW1, then JRAINBOW2
    const board_t *g = board_by_pid(0x7D03);
    assert(g && g->front == 34 && g->jr2);
    build_frame(a, g, gpu, 40, &board);
    for (int i = 0; i < 34; i++) assert(a[5 + i * 3] == to8(board.r) && a[5 + i * 3 + 2] == to8(board.b));
    for (int i = 0; i < 40; i++) {
        assert(!memcmp(&a[5 + (34 + i) * 3], &a[5 + (74 + i) * 3], 3));
        assert(a[5 + (34 + i) * 3] == to8(gpu[i].r) && a[5 + (34 + i) * 3 + 1] == to8(gpu[i].g));
    }
    for (int i = 114 * 3 + 5; i < PL_LEN; i++) assert(a[i] == 0);   // nothing past JRAINBOW2 (JCORSAIR stays dark)

    // MPG B550I GAMING EDGE WIFI: 6 onboard LEDs, JRAINBOW1 only
    const board_t *e = board_by_pid(0x7C92);
    build_frame(a, e, gpu, 40, &board);
    assert(a[5 + 5 * 3 + 1] == to8(board.g) && a[5 + 6 * 3] == to8(gpu[0].r));
    for (int i = (6 + 40) * 3 + 5; i < PL_LEN; i++) assert(a[i] == 0);

    printf("msi: %d boards, packet layout ok\n", nb);
    return 0;
}
#endif

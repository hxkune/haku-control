// SPDX-License-Identifier: GPL-3.0-only
// Checks for the ASUS board driver (src/drv_aura.c) against a made-up controller: which effect channels it puts in the
// PC's hands, on a controller that tells them (AULA3-AR..: the headers after the onboard ones), and on one that does not.
// No HID device is opened.
#include "../../src/devices.h"
#include <setupapi.h>
#include <hidsdi.h>
static BOOL t_write(HANDLE h, const void *b, DWORD n, DWORD *got, OVERLAPPED *o);
static BOOL t_read(HANDLE h, void *b, DWORD n, DWORD *got, OVERLAPPED *o);
static HANDLE t_open(const wchar_t *path, DWORD a, DWORD s, void *sec, DWORD c, DWORD f, HANDLE t);
#define CreateFileW t_open
#define WriteFile t_write
#define ReadFile  t_read
#include "../../src/drv_aura.c"

const char *cfg_get(const char *section, const char *key, const char *def) { (void)section; (void)key; return def; }
int cfg_set(const char *section, const char *key, const char *value) { (void)section; (void)key; (void)value; return 1; }
int cfg_save_if_dirty(void) { return 1; }
void logf_(const char *fmt, ...) { va_list a; va_start(a, fmt); printf("     log: "); vprintf(fmt, a); printf("\n"); va_end(a); }

// the controller: what its channels drive (0 ends them; none: it does not answer that question), the mode each is in,
// its answers not read yet
static unsigned char chan[MAX_CH + 1], mode[MAX_CH], q[8][REP]; static int nq, picked;
static void answer(const unsigned char *b, int n) { memset(q[nq], 0, REP); memcpy(q[nq++], b, n); }
static BOOL t_write(HANDLE h, const void *p, DWORD n, DWORD *got, OVERLAPPED *o) {
    const unsigned char *b = p; (void)h; (void)o; *got = n;
    if (b[1] == 0x31) picked = b[2];
    if (b[1] == 0xB1 && chan[0]) { unsigned char r[] = { 0xEC, 0x31, (unsigned char)picked, chan[picked], 0, 120 }; answer(r, 6); }
    if (b[1] == 0x35) mode[b[2]] = b[5];
    return TRUE;
}
static BOOL t_read(HANDLE h, void *b, DWORD n, DWORD *got, OVERLAPPED *o) {
    (void)h; (void)o; *got = n;
    if (!nq) { SetLastError(ERROR_GEN_FAILURE); return FALSE; }
    memcpy(b, q[0], REP); memmove(q[0], q[1], sizeof(q) - REP); nq--;
    return TRUE;
}

static int opened; static wchar_t at[200];   // devices asked for, the last one's path
static HANDLE t_open(const wchar_t *path, DWORD a, DWORD s, void *sec, DWORD c, DWORD f, HANDLE t) {
    (void)a; (void)s; (void)sec; (void)c; (void)f; (void)t;
    opened++; wcscpy_s(at, 200, path);
    return INVALID_HANDLE_VALUE;
}

static int fails;
#define CHECK(c, what) do { if (!(c)) { printf("FAIL %s\n", what); fails++; } else printf("ok   %s\n", what); } while (0)

// a controller with these channels, asked for mask; the channels that then show the PC's colours, as bits
static unsigned direct(const char *channels, unsigned mask, int *told) {
    memset(chan, 0, sizeof(chan)); memset(mode, 5, sizeof(mode)); memcpy(chan, channels, strlen(channels)); nq = 0;
    au_t a = { 0 }; unsigned char type[MAX_CH]; unsigned bits = 0;
    *told = read_channels(&a, type);
    CHECK(set_direct(&a, type, *told, mask), "channels: sent");
    for (int i = 0; i < MAX_CH; i++) if (mode[i] == 0xFF) bits |= 1u << i;
    return bits;
}

int main(void) {
    int n;
    // the firmware OpenRGB describes: 0-2 onboard and 12 V, 3-5 ARGB headers 1-3
    const char *AR = "\x10\x11\x12\x20\x21\x22";
    CHECK(direct(AR, 1 << 0, &n) == 1 << 3 && n == 6, "header 1 is effect channel 3");
    CHECK(direct(AR, 1 << 1 | 1 << 2, &n) == (1 << 4 | 1 << 5), "headers 2 and 3 are 4 and 5, the others left alone");
    CHECK(direct(AR, AURA_ONBOARD, &n) == 7, "its own LEDs: every onboard channel, no header");
    CHECK(direct(AR, 1 << 3, &n) == 0, "a header it does not have: nothing sent");
    CHECK(direct("\x20\x21\x10", 1 << 1 | AURA_ONBOARD, &n) == (1 << 1 | 1 << 2), "headers first: found by their kind, not by a guess");
    CHECK(direct("\x20\x21\x22\x23\x24\x25\x26\x27\x28\x29\x2A\x2B\x2C\x2D\x2E\x2F", 1 << 15, &n) == 1 << 15 && n == 16, "sixteen channels: all read, no further");
    CHECK(direct("", 0xFFFFFFFF, &n) == 0 && n == 0, "a controller that does not tell: nothing sent");
    // the answer to another program's question comes first
    memcpy(chan, AR, 6); nq = 0;
    unsigned char other[] = { 0xEC, 0x31, 5, 0x22 }, b[REP]; au_t a = { 0 };
    answer(other, 4); picked = 0;
    CHECK(ask(&a, 0xB1, 0x31, 0, b) && b[2] == 0 && b[3] == 0x10, "another program's answer skipped");
    // never for anything but an ASUS controller's own path
    aura_direct("HID: \\\\?\\HID#VID_1B1C&PID_0C1C#x", 1); aura_direct("I2C: AMD ADL, address 0x75", 1); aura_direct("", 1);
    CHECK(!opened, "other devices: not even opened");
    aura_direct("HID: \\\\?\\HID#VID_0B05&PID_1AA6&MI_02#a&e347d46&0&0000#{4d1e55b2-f16f-11cf-88cb-001111000030}", 0);
    CHECK(!opened, "no header asked for: not opened");
    aura_direct("HID: \\\\?\\HID#VID_0B05&PID_1AA6&MI_02#a&e347d46&0&0000#{4d1e55b2-f16f-11cf-88cb-001111000030}", 1);
    CHECK(opened == 1 && !wcscmp(at, L"\\\\?\\HID#VID_0B05&PID_1AA6&MI_02#a&e347d46&0&0000#{4d1e55b2-f16f-11cf-88cb-001111000030}"),
          "an ASUS board: the very device OpenRGB names");
    printf(fails ? "%d FAILED\n" : "all ok\n", fails);
    return fails != 0;
}

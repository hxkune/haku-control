// SPDX-License-Identifier: GPL-3.0-only
// ENE DRAM RGB over PawnIO + SmbusPIIX4.bin (AMD chipsets). Only the DRAM controller versions in VERSIONS are
// driven; anything else (a board's or a card's ENE chip, Micron's) is left alone. "AUDA0-E6K5-0101" (e.g. G.Skill
// Trident Z5 RGB) is verified on hardware; the first-generation "DIMM_LED-0102/0103" follow OpenRGB's
// ENESMBusController and are untested here.
// Only already-mapped controllers are used (no address remapping), and the save register
// is never written: leaving direct mode returns the stick to its own stored effect.
#include "common.h"

typedef HRESULT (WINAPI *pfn_open)(PHANDLE);
typedef HRESULT (WINAPI *pfn_load)(HANDLE, const UCHAR *, SIZE_T);
typedef HRESULT (WINAPI *pfn_exec)(HANDLE, PCSTR, const ULONG64 *, SIZE_T, PULONG64, SIZE_T, PSIZE_T);
typedef HRESULT (WINAPI *pfn_close)(HANDLE);
static pfn_open p_open; static pfn_load p_load; static pfn_exec p_exec; static pfn_close p_close;

static HANDLE bus, mtx;

#define MAX_STICKS 4
static int  addr[MAX_STICKS], nleds[MAX_STICKS], dreg[MAX_STICKS], nsticks;

// the DRAM versions and where their direct colours are: 0x8000 holds 15 bytes (5 LEDs, the effect colours follow
// at 0x8010), 0x8100 holds 30. A stick whose table names more LEDs than its version holds is not driven.
static const struct { const char *name; int reg, max; } VERSIONS[] = {
    { "AUDA0-E6K5-0101", 0x8100, 8 },   // second generation (Trident Z5 RGB, GeIL Super Luce): verified
    { "DIMM_LED-0102",   0x8000, 5 },   // first generation (Trident Z RGB): OpenRGB, untested
    { "DIMM_LED-0103",   0x8000, 5 },   // first generation (T-Force Delta RGB): OpenRGB, untested
};
static int  direct[MAX_STICKS];
static BYTE last[MAX_STICKS][8 * 3];
static DWORD sent_at[MAX_STICKS];

enum { SMB_WRITE = 0, SMB_READ = 1, SZ_BYTE = 1, SZ_BYTE_DATA = 2, SZ_WORD_DATA = 3, SZ_BLOCK_DATA = 5 };

static int xfer(int a, int rw, int cmd, int size, BYTE *data) {
    ULONG64 in[9] = { (ULONG64)a, (ULONG64)rw, (ULONG64)cmd, (ULONG64)size };
    ULONG64 out[5] = { 0 }; SIZE_T rs = 0;
    if (data) memcpy(&in[4], data, 34);
    HRESULT st = p_exec(bus, "ioctl_smbus_xfer", in, 9, out, 5, &rs);
    if (data) memcpy(data, &out[0], 34);
    return st ? -1 : 0;
}

static void set_reg(int a, int reg) {
    BYTE d[34] = { (BYTE)(reg >> 8), (BYTE)(reg & 0xFF) };   // word, byte-swapped as ENE expects
    xfer(a, SMB_WRITE, 0x00, SZ_WORD_DATA, d);
}

static int reg_read(int a, int reg) {
    BYTE d[34] = { 0 };
    set_reg(a, reg);
    return xfer(a, SMB_READ, 0x81, SZ_BYTE_DATA, d) < 0 ? -1 : d[0];
}

static void reg_write(int a, int reg, BYTE v) {
    BYTE d[34] = { v };
    set_reg(a, reg);
    xfer(a, SMB_WRITE, 0x01, SZ_BYTE_DATA, d);
}

static int probe(int a, int *reg) {
    BYTE d[34] = { 0 };
    if (xfer(a, SMB_READ, 0, SZ_BYTE, d) < 0) return 0;
    for (int r = 0xA0; r < 0xB0; r++) {
        BYTE v[34] = { 0 };
        if (xfer(a, SMB_READ, r, SZ_BYTE_DATA, v) < 0 || v[0] != r - 0xA0) return 0;
    }
    char name[16];
    for (int i = 0; i < 16; i++) name[i] = (char)reg_read(a, 0x1030 + i);   // Micron's sticks answer like ENE: not theirs
    name[15] = 0;
    if (!strcmp(name, "Micron")) { logf_("ene: 0x%02X is Micron's, skipped", a); return 0; }
    for (int i = 0; i < 16; i++) name[i] = (char)reg_read(a, 0x1000 + i);
    name[15] = 0;
    int v = -1;
    for (int i = 0; i < (int)(sizeof(VERSIONS) / sizeof(VERSIONS[0])); i++) if (!strcmp(name, VERSIONS[i].name)) v = i;
    if (v < 0) { logf_("ene: 0x%02X unknown controller '%s', skipped", a, name); return 0; }
    int n = reg_read(a, 0x1C00 + 2);
    if (n <= 0 || n > VERSIONS[v].max) { logf_("ene: 0x%02X '%s' names %d LEDs, skipped", a, name, n); return 0; }
    *reg = VERSIONS[v].reg;
    return n;
}

static void scan(void) {   // only sticks already at 0x70-0x77: none is moved there
    WaitForSingleObject(mtx, INFINITE);
    for (int a = 0x70; a <= 0x77 && nsticks < MAX_STICKS; a++) {
        int reg = 0, leds = probe(a, &reg);
        if (leds) { addr[nsticks] = a; nleds[nsticks] = leds; dreg[nsticks] = reg; nsticks++; logf_("ene: stick at 0x%02X, %d LEDs", a, leds); }
    }
    ReleaseMutex(mtx);
    memset(last, 0xFF, sizeof(last));
}

int ene_open(void) {
    HMODULE lib = LoadLibraryW(L"C:\\Program Files\\PawnIO\\PawnIOLib.dll");
    if (!lib) { logf_("ene: PawnIO not installed"); return 0; }
    p_open = (pfn_open)GetProcAddress(lib, "pawnio_open");
    p_load = (pfn_load)GetProcAddress(lib, "pawnio_load");
    p_exec = (pfn_exec)GetProcAddress(lib, "pawnio_execute");
    p_close = (pfn_close)GetProcAddress(lib, "pawnio_close");

    wchar_t mp[MAX_PATH]; GetModuleFileNameW(NULL, mp, MAX_PATH);
    wchar_t *s = wcsrchr(mp, L'\\'); if (s) s[1] = 0;
    wcscat_s(mp, MAX_PATH, L"SmbusPIIX4.bin");
    FILE *f = _wfopen(mp, L"rb");
    if (!f) { logf_("ene: SmbusPIIX4.bin missing next to exe"); return 0; }
    static BYTE blob[256 * 1024]; SIZE_T n = fread(blob, 1, sizeof(blob), f); fclose(f);

    if (p_open(&bus)) { logf_("ene: pawnio_open failed (not elevated?)"); return 0; }
    if (p_load(bus, blob, n)) { logf_("ene: module load failed"); p_close(bus); bus = NULL; return 0; }
    // PawnIO wait mode while the SMBus transfer completes: 0 = spin, 1 = spin briefly then sleep, 2 = sleep.
    // With the 1 ms timer set in main, 2 still gives ~24 RAM frames/s.
    ULONG64 in[1] = { (ULONG64)cfg_geti("advanced", "smbus_wait", 2) }, o[1]; SIZE_T rs;
    p_exec(bus, "ioctl_set_sleep_mode", in, 1, NULL, 0, &rs);
    in[0] = 0; p_exec(bus, "ioctl_piix4_port_sel", in, 1, o, 1, &rs);
    mtx = CreateMutexA(NULL, FALSE, "Global\\Access_SMBUS.HTP.Method");

    scan();
    return nsticks;
}

int ene_count(void) { return nsticks; }
int ene_addr(int k) { return k < nsticks ? addr[k] : 0; }
int ene_leds(int k) { return k < nsticks ? nleds[k] : 0; }

static BYTE to8(float v) { return (BYTE)(clampf(v, 0, 1) * 255.0f + 0.5f); }

// Sends the whole stick in one SMBus block write (the controller auto-increments the
// register pointer, verified by read-back), and nothing if the colours are unchanged - except every 2 s,
// when direct mode and the colours are written again: another program on the bus (OpenRGB loading a profile)
// may have taken a stick over, and a static colour would otherwise never put it back. Returns 1 if written.
int ene_send(int k, const rgbf *c, int n) {
    if (k >= nsticks) return 0;
    int a = addr[k];
    if (n > nleds[k]) n = nleds[k];
    BYTE d[34] = { (BYTE)(n * 3) };
    for (int i = 0; i < n; i++) {           // ENE order R,B,G
        d[1 + i * 3] = to8(c[i].r); d[2 + i * 3] = to8(c[i].b); d[3 + i * 3] = to8(c[i].g);
    }
    int again = GetTickCount() - sent_at[k] >= 2000;
    if (direct[k] && !again && memcmp(last[k], d + 1, n * 3) == 0) return 0;
    WaitForSingleObject(mtx, INFINITE);
    if (!direct[k] || again) { reg_write(a, 0x8020, 1); reg_write(a, 0x80A0, 1); direct[k] = 1; sent_at[k] = GetTickCount(); }
    memcpy(last[k], d + 1, n * 3);   // before the write: xfer puts the driver's reply into d
    set_reg(a, dreg[k]);
    xfer(a, SMB_WRITE, 0x03, SZ_BLOCK_DATA, d);
    ReleaseMutex(mtx);
    return 1;
}

void ene_restore(void) {
    if (!bus) return;
    WaitForSingleObject(mtx, INFINITE);
    for (int k = 0; k < nsticks; k++)
        if (direct[k]) { reg_write(addr[k], 0x8020, 0); reg_write(addr[k], 0x80A0, 1); direct[k] = 0; }
    ReleaseMutex(mtx);
    memset(last, 0xFF, sizeof(last));
    logf_("ene: restored stick effects");
}

void ene_close(void) {
    if (bus) p_close(bus);
    bus = NULL; nsticks = 0;
    if (mtx) CloseHandle(mtx);
    mtx = NULL;
}

#ifdef ENE_TEST   // cl /DENE_TEST src\dev_ene.c: the scan and the writes on a simulated SMBus, no PawnIO or memory touched
#include <assert.h>
#include <stdio.h>
void logf_(const char *fmt, ...) { va_list ap; va_start(ap, fmt); vprintf(fmt, ap); va_end(ap); printf("\n"); }
int cfg_geti(const char *sec, const char *key, int def) { (void)sec; (void)key; return def; }

static BYTE mem[8][0x10000];   // the register files of fake controllers at 0x70..0x77
static int ptr[8], present[8], bad_write;
static HRESULT WINAPI fake_exec(HANDLE h, PCSTR fn, const ULONG64 *in, SIZE_T ni, PULONG64 out, SIZE_T no, PSIZE_T rs) {
    (void)h; (void)ni; (void)no; (void)rs;
    assert(!strcmp(fn, "ioctl_smbus_xfer"));
    int a = (int)in[0] - 0x70, rw = (int)in[1], cmd = (int)in[2], size = (int)in[3];
    const BYTE *d = (const BYTE *)&in[4]; BYTE *o = (BYTE *)out;
    if (a < 0 || a > 7 || !present[a]) return 1;   // nobody answers
    BYTE *m = mem[a];
    if (rw == SMB_READ && size == SZ_BYTE) { o[0] = 0; return 0; }
    if (rw == SMB_READ && size == SZ_BYTE_DATA && cmd >= 0xA0 && cmd < 0xB0) { o[0] = (BYTE)(cmd - 0xA0); return 0; }
    if (rw == SMB_WRITE && cmd == 0x00 && size == SZ_WORD_DATA) { ptr[a] = d[0] << 8 | d[1]; return 0; }
    if (rw == SMB_READ && cmd == 0x81 && size == SZ_BYTE_DATA) { o[0] = m[ptr[a]]; return 0; }
    if (rw == SMB_WRITE && cmd == 0x01 && size == SZ_BYTE_DATA) {
        if (ptr[a] < 0x8000 || (ptr[a] == 0x80A0 && d[0] != 1)) bad_write++;   // only colours, direct and apply; never save (0xAA)
        m[ptr[a]] = d[0]; return 0;
    }
    if (rw == SMB_WRITE && cmd == 0x03 && size == SZ_BLOCK_DATA) {
        if (ptr[a] < 0x8000) bad_write++;
        memcpy(m + ptr[a], d + 1, d[0]); return 0;
    }
    return 1;
}
static void stick(int a, const char *name, int leds, int micron) {
    BYTE *m = mem[a - 0x70]; present[a - 0x70] = 1;
    memset(m, 0, 0x10000); memset(m + 0x8000, 0x5A, 0x200);   // the effect colours, which must stay as they are
    strcpy((char *)m + 0x1000, name); m[0x1C02] = (BYTE)leds;
    if (micron) strcpy((char *)m + 0x1030, "Micron");
}

int main(void) {
    p_exec = fake_exec; bus = (HANDLE)1; mtx = CreateMutexA(NULL, FALSE, NULL);
    stick(0x70, "DIMM_LED-0102", 5, 0);     // first generation: driven at 0x8000
    stick(0x71, "AUDA0-E6K5-0101", 8, 0);   // second generation: at 0x8100
    stick(0x72, "AUDA0-E6K5-0101", 8, 1);   // Micron's: skipped
    stick(0x73, "AUMA0-E6K5-0104", 5, 0);   // a board's controller: skipped
    stick(0x74, "DIMM_LED-0103", 8, 0);     // more LEDs than 0x8000 holds: skipped
    stick(0x75, "DIMM_LED-0103", 0, 0);     // no LEDs: skipped
    scan();
    assert(nsticks == 2 && addr[0] == 0x70 && addr[1] == 0x71 && nleds[0] == 5 && nleds[1] == 8);
    assert(dreg[0] == 0x8000 && dreg[1] == 0x8100);

    rgbf c[8]; for (int i = 0; i < 8; i++) { c[i].r = 1; c[i].g = 0.5f; c[i].b = 0; }
    assert(ene_send(0, c, 8) == 1);   // 8 asked, the first generation takes its 5
    BYTE *m = mem[0];
    assert(m[0x8020] == 1 && m[0x80A0] == 1);
    for (int i = 0; i < 5; i++) assert(m[0x8000 + i * 3] == 255 && m[0x8001 + i * 3] == 0 && m[0x8002 + i * 3] == 128);   // R,B,G
    assert(m[0x800F] == 0x5A && m[0x8010] == 0x5A);   // nothing past its 15 bytes: the effect colours untouched
    assert(m[0x8100] == 0x5A);                        // and nothing where the second generation keeps them
    assert(ene_send(0, c, 8) == 0);                   // unchanged: not sent again
    assert(ene_send(1, c, 8) == 1);
    m = mem[1];
    for (int i = 0; i < 8; i++) assert(m[0x8100 + i * 3] == 255 && m[0x8102 + i * 3] == 128);
    assert(m[0x8000] == 0x5A);
    ene_restore();
    assert(mem[0][0x8020] == 0 && mem[1][0x8020] == 0 && mem[0][0x80A0] == 1);
    for (int a = 2; a < 6; a++) for (int r = 0x8000; r < 0x8200; r++) assert(mem[a][r] == 0x5A);   // the skipped ones never written
    assert(!bad_write);
    printf("ene: all ok\n");
    return 0;
}
#endif

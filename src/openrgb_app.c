// SPDX-License-Identifier: GPL-3.0-only
// OpenRGB on this PC, looked after, so its hardware (boards, graphics cards, RAM of other brands...) just works:
//  - found: [openrgb] path, where haku's setup put it, the usual install folders, or a copy that runs (kept);
//  - started when its SDK server does not answer: "OpenRGB.exe --server" (no window), in a job object, so it
//    closes with this app. A copy that is starting by itself (at sign-in) is waited for instead;
//  - what it finds is added by itself: not what this app drives itself, not a device removed by hand
//    ([openrgb] removed), not twice. [openrgb] auto=0 turns starting and adding off;
//  - set up from the PC page: OpenRGB's portable zip from its official release on Codeberg, checked against the
//    size and SHA-256 below (OpenRGB.exe is not signed), unpacked with Windows' own tar.exe into
//    %ProgramFiles%\haku-control-openrgb (%LOCALAPPDATA%\haku-control\OpenRGB when this app has no admin rights),
//    a folder per version: haku's copy of another version is replaced while it runs, a user's own never;
//  - with admin rights only from a folder that needs them to change (Program Files): a copy anywhere else could be
//    swapped by any program, so it is started without them and drives what needs none.
#include "devices.h"
#include "safetmp.h"
#include <process.h>
#include <tlhelp32.h>
#include <shlobj.h>
#include <stdlib.h>

// the version haku sets up (tools\release.ps1 says when OpenRGB has a newer one; the 'orgb.none' texts name it too)
#define ORGB_VER      "1.1"
#ifndef ORGB_ZIP_SHA   // (the test has a zip of its own)
#define ORGB_ZIP_URL  L"https://codeberg.org/OpenRGB/OpenRGB/releases/download/release_1.1/OpenRGB_1.1_Windows_64_8e16de2.zip"
#define ORGB_ZIP_SIZE 22019605LL
#define ORGB_ZIP_SHA  "63291726c6fc84eb479ef2ee752e97e1187f6ce9c49fd27eee40ded588a8172a"
#endif

enum { SU_IDLE, SU_DOWNLOAD, SU_VERIFY, SU_UNPACK, SU_DONE, SU_ERROR };
static SRWLOCK lk = SRWLOCK_INIT;
static HANDLE job;                 // OpenRGB started here
static volatile LONG su_stage, su_pct, su_busy;
static volatile LONG starting;     // one start at a time (the PC page's check, devices connecting, a copy replaced)
static char su_err[16];

static int exists(const wchar_t *p) { return GetFileAttributesW(p) != INVALID_FILE_ATTRIBUTES; }

#define OLD_DIR L"%LOCALAPPDATA%\\" APP_ID L"\\OpenRGB"   // where haku's setup put it up to 0.4.63
#define NEW_DIR L"%ProgramFiles%\\" APP_ID L"-openrgb"
#define IN_ZIP  L"\\OpenRGB Windows 64-bit"
#define OWN_EXE L"\\" ORGB_VER IN_ZIP L"\\OpenRGB.exe"     // in own_dir
static void own_dir(wchar_t *out) { ExpandEnvironmentStringsW(tmp_elevated() ? NEW_DIR : OLD_DIR, out, MAX_PATH); }

// p (a full path) is inside the folder env names
static int under(const wchar_t *p, const wchar_t *env) {
    wchar_t d[MAX_PATH]; DWORD n = ExpandEnvironmentStringsW(env, d, MAX_PATH);
    if (!n || n > MAX_PATH || d[0] == L'%') return 0;   // (a variable that is not set stays as written)
    size_t l = wcslen(d);
    return !_wcsnicmp(p, d, l) && p[l] == L'\\';
}

// a running OpenRGB.exe (not one started here): its path
static int running_copy(wchar_t *out) {
    HANDLE snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
    if (snap == INVALID_HANDLE_VALUE) return 0;
    PROCESSENTRY32W pe = { sizeof(pe) }; int found = 0;
    for (BOOL ok = Process32FirstW(snap, &pe); ok && !found; ok = Process32NextW(snap, &pe)) {
        if (_wcsicmp(pe.szExeFile, L"OpenRGB.exe")) continue;
        HANDLE p = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pe.th32ProcessID);
        if (!p) continue;
        BOOL mine = FALSE; if (job) IsProcessInJob(p, job, &mine);
        DWORD n = MAX_PATH;
        if (!mine && QueryFullProcessImageNameW(p, 0, out, &n)) found = 1;
        CloseHandle(p);
    }
    CloseHandle(snap);
    return found;
}

// OpenRGB.exe on this PC; running: also a copy that runs (its path is kept)
int orgbapp_exe(wchar_t *out, int running) {
    const char *p = cfg_get("openrgb", "path", "");
    if (*p) { MultiByteToWideChar(CP_UTF8, 0, p, -1, out, MAX_PATH); if (exists(out)) return 1; }
    wchar_t d[MAX_PATH]; own_dir(d);
    static const wchar_t *const OWN[] = { OWN_EXE, IN_ZIP L"\\OpenRGB.exe" };   // the second: 1.0, up to haku 0.4.118
    for (int i = 0; i < 2; i++) { swprintf(out, MAX_PATH, L"%s%s", d, OWN[i]); if (exists(out)) return 1; }
    static const wchar_t *const USUAL[] = { L"%ProgramFiles%\\OpenRGB\\OpenRGB.exe", L"%LOCALAPPDATA%\\Programs\\OpenRGB\\OpenRGB.exe",
                                             L"%ProgramFiles(x86)%\\OpenRGB\\OpenRGB.exe" };
    for (int i = 0; i < 3; i++) { ExpandEnvironmentStringsW(USUAL[i], out, MAX_PATH); if (exists(out)) return 1; }
    if (running && running_copy(out)) {   // kept, so it can be started next time too
        char u[MAX_PATH * 3]; WideCharToMultiByte(CP_UTF8, 0, out, -1, u, sizeof(u), NULL, NULL);
        cfg_set_and_save("openrgb", "path", u);
        return 1;
    }
    return 0;
}

int orgbapp_auto(void) { return cfg_geti("openrgb", "auto", 1); }
int orgbapp_ours(void) { AcquireSRWLockShared(&lk); int o = job != NULL; ReleaseSRWLockShared(&lk); return o; }

// All of OpenRGB's devices given back to their own lighting: the copy started here is closed (the job ends it),
// so it holds nothing their makers' apps want. A copy the user runs is left alone.
void orgbapp_stop(void) {
    AcquireSRWLockExclusive(&lk);
    if (job) { CloseHandle(job); job = NULL; logf_("openrgb: closed, its devices have their own lighting"); }
    ReleaseSRWLockExclusive(&lk);
}

static int ensure_run(int (*answers)(void));

// Makes sure the SDK server answers: waits for a copy that is starting, or starts one. 1: it answers.
int orgbapp_ensure(int (*answers)(void)) {
    if (answers()) return 1;
    if (!orgbapp_auto()) return 0;
    if (InterlockedCompareExchange(&starting, 1, 0)) {   // the others wait for it
        for (int i = 0; i < 40 && starting; i++) Sleep(1000);
        return answers();
    }
    int r = ensure_run(answers);
    InterlockedExchange(&starting, 0);
    return r;
}

// exe has to run without this app's admin rights: any program could have changed it
static int limited(const wchar_t *exe) {
    return tmp_elevated() && !under(exe, L"%ProgramFiles%") && !under(exe, L"%ProgramFiles(x86)%") && !under(exe, L"%ProgramW6432%");
}

static unsigned __stdcall renew(void *old);
static int (*renew_answers)(void);

static int ensure_run(int (*answers)(void)) {
    wchar_t exe[MAX_PATH], run[MAX_PATH];
    if (running_copy(run)) {   // e.g. OpenRGB's own autostart, still finding the hardware
        for (int i = 0; i < 20; i++) { Sleep(1000); if (answers()) return 1; }
        logf_("openrgb: runs but its SDK server is off (Settings → SDK Server in OpenRGB)");
        return 0;
    }
    if (!orgbapp_exe(exe, 1)) return 0;
    wcscpy_s(run, MAX_PATH, exe);
    if (!GetFullPathNameW(run, MAX_PATH, exe, NULL)) return 0;   // no ".." past the checks below
    int lim = limited(exe);
    // haku's own copy of another version, or where any program can change it: it lights now, a new one takes its place
    // once downloaded. Asked for once a run (one thread at a time is here)
    static wchar_t old[MAX_PATH]; size_t n = wcslen(exe), t = wcslen(OWN_EXE);
    if (!*old && (under(exe, OLD_DIR) || under(exe, NEW_DIR)) && (n <= t || _wcsicmp(exe + n - t, OWN_EXE) || lim)) {
        wcscpy_s(old, MAX_PATH, exe); renew_answers = answers;
        HANDLE h = (HANDLE)_beginthreadex(NULL, 0, renew, old, 0, NULL);
        if (h) CloseHandle(h);
    }
    AcquireSRWLockExclusive(&lk);
    if (!job) {
        job = CreateJobObjectW(NULL, NULL);
        JOBOBJECT_EXTENDED_LIMIT_INFORMATION li = { 0 };
        li.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;   // closes with this app
        if (job) SetInformationJobObject(job, JobObjectExtendedLimitInformation, &li, sizeof(li));
    }
    wchar_t cmd[MAX_PATH + 32], dir[MAX_PATH];
    swprintf(cmd, MAX_PATH + 32, L"\"%s\" --server", exe);
    wcscpy_s(dir, MAX_PATH, exe); wchar_t *s = wcsrchr(dir, L'\\'); if (s) *s = 0;
    STARTUPINFOW si = { sizeof(si) }; PROCESS_INFORMATION pi;
    int ok = lim ? run_as_user(cmd, dir, CREATE_NO_WINDOW | CREATE_SUSPENDED, &pi)
                 : CreateProcessW(NULL, cmd, NULL, NULL, FALSE, CREATE_NO_WINDOW | CREATE_SUSPENDED, NULL, dir, &si, &pi);
    if (ok) {
        if (job) AssignProcessToJobObject(job, pi.hProcess);
        ResumeThread(pi.hThread); CloseHandle(pi.hThread); CloseHandle(pi.hProcess);
        logf_("openrgb: started %ls --server%s", exe, lim ? " without admin rights (any program can change its folder): memory and board"
              " lights that need them stay out. A copy in Program Files, or the one haku sets up, runs with them" : "");
    } else logf_("openrgb: could not start %ls (%lu)", exe, GetLastError());
    ReleaseSRWLockExclusive(&lk);
    if (!ok) return 0;
    for (int i = 0; i < 30; i++) { Sleep(1000); if (answers()) return 1; }
    logf_("openrgb: started, but its SDK server does not answer");
    return 0;
}

// ---- adding what it finds
static int removed_by_hand(const char *name) {
    char q[80]; snprintf(q, sizeof(q), "|%s|", name);
    char all[1100]; snprintf(all, sizeof(all), "|%s|", cfg_get("openrgb", "removed", ""));
    return strstr(all, q) != NULL;
}

// a device removed by hand is remembered, so it is not added by itself again
void orgbapp_removed(const char *name) {
    if (!name || !*name || removed_by_hand(name)) return;
    char v[1024]; const char *old = cfg_get("openrgb", "removed", "");
    snprintf(v, sizeof(v), "%s%s%s", old, *old ? "|" : "", name);
    cfg_clean_name(v);
    cfg_set_and_save("openrgb", "removed", v);
}

// nth: 1 for the first controller of that name, 2 for the second (a RAM kit gives both sticks one name)
static int added_already(const orgb_ctl *c, int nth) {
    int have = 0;
    for (int id = 1; id <= 64; id++) {
        char sec[16]; snprintf(sec, sizeof(sec), "dev.%d", id);
        const char *k = cfg_get(sec, "kind", NULL);
        if (!k || _stricmp(k, "openrgb")) continue;
        const char *h = cfg_get(sec, "host", "");
        if (strncmp(h, "127.0.0.1", 9) && strncmp(h, "localhost", 9)) continue;
        const char *m = cfg_get(sec, "match", "");
        if (!*m && cfg_geti(sec, "sub", -1) == c->idx) return 1;
        if (*m && !strcmp(m, c->name) && ++have >= nth) return 1;
    }
    return 0;
}

// a controller of a device this app already drives directly (a Wooting, an Elgato light, a Nanoleaf...): its brand
// in the controller's name
static int driven_directly(const char *name) {
    char n[96]; snprintf(n, sizeof(n), "%s", name); _strlwr_s(n, sizeof(n));
    for (int id = 1; id <= 64; id++) {
        char sec[16]; snprintf(sec, sizeof(sec), "dev.%d", id);
        const char *k = cfg_get(sec, "kind", NULL);
        const ext_driver *d = k && _stricmp(k, "openrgb") ? ext_driver_by_kind(k) : NULL;
        if (!d) continue;
        if (!_stricmp(k, "hyperx")) {   // a few HyperX models only: that one by its name, the brand's memory and headsets stay OpenRGB's
            char nm[96]; snprintf(nm, sizeof(nm), "%s", cfg_get(sec, "name", "")); _strlwr_s(nm, sizeof(nm));
            if (strlen(nm) >= 8 && (strstr(n, nm) || (strlen(n) >= 8 && strstr(nm, n)))) return 1;
            continue;
        }
        char brand[32]; snprintf(brand, sizeof(brand), "%s", d->title); _strlwr_s(brand, sizeof(brand));
        char *sp = strchr(brand, ' '); if (sp) *sp = 0;   // "Philips Hue" -> philips, "Nanoleaf USB" -> nanoleaf
        if (strlen(brand) >= 3 && strstr(n, brand)) return 1;
    }
    for (int k = 0; k < NANO_MAX; k++) if (nano_present(k) && strstr(n, "nanoleaf")) return 1;
    return 0;
}

void orgbapp_add_new(const orgb_ctl *c, int n) {
    if (!orgbapp_auto()) return;
    for (int i = 0; i < n; i++) {
        int nth = 1;
        for (int j = 0; j < i; j++) nth += !strcmp(c[j].name, c[i].name);
        if (app_hw_own(c[i].type, c[i].name) || driven_directly(c[i].name) || added_already(&c[i], nth) || removed_by_hand(c[i].name)) continue;
        int id = ext_add("openrgb", "127.0.0.1", c[i].idx, c[i].name, 0);
        if (!id) continue;
        char sec[16]; snprintf(sec, sizeof(sec), "dev.%d", id);
        cfg_set_and_save(sec, "match", c[i].name);
        logf_("openrgb: added %s (%s) by itself", c[i].name, c[i].kind);
    }
}

// ---- setup
// quiet: a copy that works is still there, so the page has nothing to ask of the user
static int su_fail(const char *why, int quiet) {
    AcquireSRWLockExclusive(&lk); snprintf(su_err, sizeof(su_err), "%s", why); ReleaseSRWLockExclusive(&lk);
    InterlockedExchange(&su_stage, quiet ? SU_IDLE : SU_ERROR);
    logf_("openrgb setup: %s", why);
    ui_refresh();
    return 0;
}
static void su_set(int s) { InterlockedExchange(&su_stage, s); InterlockedExchange(&su_pct, 0); ui_refresh(); }

// The copy at old, now replaced: its folder goes, when it is in the folder of the new one (the other, %LOCALAPPDATA%, is
// not for a program with admin rights to delete in: what is there may be a link to somewhere else)
static void drop_old(const wchar_t *old) {
    wchar_t root[MAX_PATH], d[MAX_PATH + 1] = L""; own_dir(root);   // d: ended by two zeros
    size_t r = wcslen(root), l = wcslen(old), e = wcslen(IN_ZIP L"\\OpenRGB.exe");
    if (l < r + e || _wcsnicmp(old, root, r) || old[r] != L'\\' || _wcsicmp(old + l - e, IN_ZIP L"\\OpenRGB.exe")) return;
    memcpy(d, old, (l - wcslen(L"\\OpenRGB.exe")) * sizeof(wchar_t));
    SHFILEOPSTRUCTW op = { 0 }; op.wFunc = FO_DELETE; op.pFrom = d; op.fFlags = FOF_NO_UI;
    for (int i = 0; i < 5 && exists(d); i++) { Sleep(1000); SHFileOperationW(&op); }   // just closed: its files are held a moment longer
    logf_("openrgb setup: the copy before it %s", exists(d) ? "could not be deleted" : "is deleted");
    if (l > r + e) { d[l - e] = 0; RemoveDirectoryW(d); }   // its version's folder, when that is empty now
}

// Downloads, checks and unpacks ORGB_VER. quiet: see su_fail. 1: it is there, 0: it cannot be, -1: the download failed
static int setup_do(int quiet) {
    wchar_t dir[MAX_PATH], zip[MAX_PATH], exe[MAX_PATH];
    own_dir(dir); wcscat_s(dir, MAX_PATH, L"\\" ORGB_VER);
    SHCreateDirectoryExW(NULL, dir, NULL);
    swprintf(zip, MAX_PATH, L"%s\\OpenRGB.zip", dir);
    su_set(SU_DOWNLOAD);
    logf_("openrgb setup: downloading OpenRGB " ORGB_VER);
    if (!https_download(ORGB_ZIP_URL, zip, ORGB_ZIP_SIZE, &su_pct)) { DeleteFileW(zip); su_fail("download", quiet); return -1; }
    su_set(SU_VERIFY);
    WIN32_FILE_ATTRIBUTE_DATA fa; char hex[65] = "";
    long long size = GetFileAttributesExW(zip, GetFileExInfoStandard, &fa) ? ((long long)fa.nFileSizeHigh << 32 | fa.nFileSizeLow) : -1;
    if (size != ORGB_ZIP_SIZE || !sha256_hex(zip, hex) || strcmp(hex, ORGB_ZIP_SHA)) {
        logf_("openrgb setup: the download is not OpenRGB " ORGB_VER "'s zip (%lld bytes, sha256 %s)", size, hex);
        DeleteFileW(zip); return su_fail("verify", quiet);
    }
    su_set(SU_UNPACK);
    wchar_t tar[MAX_PATH], cmd[MAX_PATH * 3];
    ExpandEnvironmentStringsW(L"%SystemRoot%\\System32\\tar.exe", tar, MAX_PATH);
    swprintf(cmd, MAX_PATH * 3, L"\"%s\" -xf \"%s\" -C \"%s\"", tar, zip, dir);
    STARTUPINFOW si = { sizeof(si) }; PROCESS_INFORMATION pi; DWORD code = 1;
    if (CreateProcessW(NULL, cmd, NULL, NULL, FALSE, CREATE_NO_WINDOW, NULL, NULL, &si, &pi)) {
        if (WaitForSingleObject(pi.hProcess, 120000) == WAIT_OBJECT_0) GetExitCodeProcess(pi.hProcess, &code);
        CloseHandle(pi.hProcess); CloseHandle(pi.hThread);
    }
    DeleteFileW(zip);
    swprintf(exe, MAX_PATH, L"%s" IN_ZIP L"\\OpenRGB.exe", dir);
    if (code || !exists(exe)) { logf_("openrgb setup: unpacking ended with %lu", code); return su_fail("unpack", quiet); }
    char u[MAX_PATH * 3]; WideCharToMultiByte(CP_UTF8, 0, exe, -1, u, sizeof(u), NULL, NULL);
    cfg_set_and_save("openrgb", "path", u);
    if (!cfg_get("openrgb", "auto", NULL)) cfg_set_and_save("openrgb", "auto", "1");
    logf_("openrgb setup: OpenRGB " ORGB_VER " is in %ls", dir);
    su_set(SU_DONE);
    return 1;
}
static int setup_run(int quiet) {
    if (InterlockedCompareExchange(&su_busy, 1, 0)) return 0;
    int r = setup_do(quiet);
    InterlockedExchange(&su_busy, 0);
    return r;
}

// haku's copy at old replaced by ORGB_VER, once that is on this PC: no internet yet (Wi-Fi joins after the sign-in) is
// asked again for half an hour, then at the next start. Its devices blink once, as after OpenRGB's own restart
static unsigned __stdcall renew(void *old) {
    logf_("openrgb: haku's own copy (%ls) will be replaced by OpenRGB " ORGB_VER, (wchar_t *)old);
    int r;
    for (DWORD wait = 60000; (r = setup_run(1)) < 0 && wait < 32 * 60000; wait *= 2) Sleep(wait);
    if (r <= 0) return 0;
    while (InterlockedCompareExchange(&starting, 1, 0)) Sleep(200);
    AcquireSRWLockExclusive(&lk);
    int ran = job != NULL;
    if (job) { CloseHandle(job); job = NULL; }
    ReleaseSRWLockExclusive(&lk);
    if (ran) Sleep(1000);
    drop_old(old);
    InterlockedExchange(&starting, 0);
    if (ran) orgbapp_ensure(renew_answers);
    orgb_check_start();
    return 0;
}

static unsigned __stdcall setup_thread(void *arg) {
    (void)arg;
    if (setup_run(0) > 0) orgb_check_start();   // start it, see what it finds, add it
    return 0;
}

void orgbapp_setup(void) {
    if (su_busy) return;
    su_set(SU_DOWNLOAD);
    HANDLE h = (HANDLE)_beginthreadex(NULL, 0, setup_thread, NULL, 0, NULL);
    if (h) CloseHandle(h); else su_fail("thread", 0);
}

// "exe":1,"auto":1,"ours":0,"setup":0,"pct":0,"err":""
int orgbapp_json(char *out, int cap) {
    wchar_t exe[MAX_PATH];
    AcquireSRWLockShared(&lk); char e[16]; snprintf(e, sizeof(e), "%s", su_err); int ours = job != NULL; ReleaseSRWLockShared(&lk);
    return jcat(out, cap, 0, "\"exe\":%d,\"auto\":%d,\"ours\":%d,\"setup\":%ld,\"pct\":%ld,\"err\":\"%s\"",
                    orgbapp_exe(exe, 0), orgbapp_auto(), ours, su_stage, su_pct, e);
}

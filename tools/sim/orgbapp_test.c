// SPDX-License-Identifier: GPL-3.0-only
// Checks for src/openrgb_app.c: haku's copy of OpenRGB replaced by a newer one, in made-up %LOCALAPPDATA% and
// %ProgramFiles% folders under %TEMP%\haku-tests. Nothing is downloaded; "OpenRGB.exe" is this program itself, which
// only waits when started with --server.
#include "../../src/devices.h"
#include "../../src/safetmp.h"
#include <tlhelp32.h>
#include <shlobj.h>
static int T_elev, T_down, T_fail, T_ran_limited; static const char *T_sha = "good"; static long long T_size;
static wchar_t T_zip[MAX_PATH];
#define tmp_elevated() T_elev
#define run_as_user(cmd, dir, flags, pi) (T_ran_limited++, 0)
#define CreateToolhelp32Snapshot(f, p) INVALID_HANDLE_VALUE   // the real OpenRGB of this PC is not looked for
#define Sleep(ms) (Sleep)((ms) / 50 + 1)
#define ORGB_ZIP_SHA  "good"
#define ORGB_ZIP_SIZE T_size
#define ORGB_ZIP_URL  L"https://example.invalid/OpenRGB.zip"
#include "../../src/openrgb_app.c"

static char T_path[MAX_PATH * 3]; static volatile LONG T_checks;
const char *cfg_get(const char *s, const char *k, const char *def) { (void)s; return !strcmp(k, "path") && *T_path ? T_path : def; }
int cfg_geti(const char *s, const char *k, int def) { (void)s; (void)k; return def; }
void cfg_set_and_save(const char *s, const char *k, const char *v) { (void)s; if (!strcmp(k, "path")) snprintf(T_path, sizeof(T_path), "%s", v); }
void ui_refresh(void) {}
void orgb_check_start(void) { InterlockedIncrement(&T_checks); }
int nano_present(int k) { (void)k; return 0; }
int app_hw_own(int type, const char *name) { (void)type; (void)name; return 0; }
int ext_add(const char *k, const char *h, int sub, const char *n, int l) { (void)k; (void)h; (void)sub; (void)n; (void)l; return 0; }
const ext_driver *ext_driver_by_kind(const char *k) { (void)k; return NULL; }
void logf_(const char *fmt, ...) { va_list a; va_start(a, fmt); printf("     log: "); vprintf(fmt, a); printf("\n"); fflush(stdout); va_end(a); }
int https_download(const wchar_t *url, const wchar_t *to, long long max, volatile LONG *pct) {
    (void)url; (void)max; (void)pct; T_down++;
    return T_fail-- > 0 ? 0 : CopyFileW(T_zip, to, FALSE);
}
int sha256_hex(const wchar_t *f, char *hex) { (void)f; strcpy(hex, T_sha); return 1; }

static int fails;
#define CHECK(c, what) do { if (!(c)) { printf("FAIL %s\n", what); fails++; } else printf("ok   %s\n", what); fflush(stdout); } while (0)

static wchar_t root[MAX_PATH], me[MAX_PATH];
static wchar_t *at(const wchar_t *rel) { static wchar_t p[32][MAX_PATH]; static int i; i = (i + 1) & 31; swprintf(p[i], MAX_PATH, L"%s\\%s", root, rel); return p[i]; }
static void put(const wchar_t *dir) { wchar_t f[MAX_PATH]; SHCreateDirectoryExW(NULL, dir, NULL); swprintf(f, MAX_PATH, L"%s\\OpenRGB.exe", dir); CopyFileW(me, f, FALSE); }
static void set_path(const wchar_t *p) { WideCharToMultiByte(CP_UTF8, 0, p, -1, T_path, sizeof(T_path), NULL, NULL); }
static int path_is(const wchar_t *p) { char u[MAX_PATH * 3]; WideCharToMultiByte(CP_UTF8, 0, p, -1, u, sizeof(u), NULL, NULL); return !_stricmp(u, T_path); }
// the OpenRGB.exe in haku's job now is exe, and no other (a console program has its conhost.exe there too)
static int runs(const wchar_t *exe) {
    struct { JOBOBJECT_BASIC_PROCESS_ID_LIST l; ULONG_PTR more[8]; } b = { 0 }; wchar_t p[MAX_PATH] = L""; DWORD n = MAX_PATH;
    AcquireSRWLockShared(&lk);
    int got = job && QueryInformationJobObject(job, JobObjectBasicProcessIdList, &b, sizeof(b), NULL);
    ReleaseSRWLockShared(&lk);
    int same = 0, other = 0;
    for (DWORD i = 0; got && i < b.l.NumberOfProcessIdsInList; i++) {
        HANDLE h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, (DWORD)b.l.ProcessIdList[i]);
        n = MAX_PATH; p[0] = 0; if (h) { QueryFullProcessImageNameW(h, 0, p, &n); CloseHandle(h); }
        if (!_wcsicmp(p, exe)) same++; else if (wcsstr(p, L"\\OpenRGB.exe")) other++;
    }
    return same == 1 && !other;
}
static int answers(void) { AcquireSRWLockShared(&lk); int a = job != NULL; ReleaseSRWLockShared(&lk); return a; }
static int waits(volatile LONG *v, LONG want) { for (DWORD t = GetTickCount(); *v < want && GetTickCount() - t < 20000;) (Sleep)(10); return *v >= want; }

int wmain(int argc, wchar_t **argv) {
    if (argc > 1 && !wcscmp(argv[1], L"--server")) { (Sleep)(60000); return 0; }
    // every folder the code may write or delete in, before it is asked anything
    wchar_t tmp[MAX_PATH], d[MAX_PATH]; GetTempPathW(MAX_PATH, tmp); GetModuleFileNameW(NULL, me, MAX_PATH);
    swprintf(root, MAX_PATH, L"%shaku-tests\\orgbapp-%lu-%lu", tmp, GetCurrentProcessId(), GetTickCount());
    SetEnvironmentVariableW(L"LOCALAPPDATA", at(L"local")); SetEnvironmentVariableW(L"ProgramFiles", at(L"pf"));
    SetEnvironmentVariableW(L"ProgramFiles(x86)", at(L"pf86")); SetEnvironmentVariableW(L"ProgramW6432", at(L"pf"));
    for (T_elev = 0; T_elev < 2; T_elev++) { own_dir(d); if (_wcsnicmp(d, root, wcslen(root))) { printf("FAIL the folders are not the test's\n"); return 1; } }
    // its zip, made with the same tar the code unpacks with
    put(at(L"zip\\OpenRGB Windows 64-bit"));
    wchar_t cmd[MAX_PATH * 4], sys[MAX_PATH]; GetSystemDirectoryW(sys, MAX_PATH); wcscpy_s(T_zip, MAX_PATH, at(L"z.zip"));
    swprintf(cmd, MAX_PATH * 4, L"\"%s\\tar.exe\" -a -cf \"%s\" -C \"%s\" \"OpenRGB Windows 64-bit\"", sys, T_zip, at(L"zip"));
    STARTUPINFOW si = { sizeof(si) }; PROCESS_INFORMATION pi;
    if (CreateProcessW(NULL, cmd, NULL, NULL, FALSE, CREATE_NO_WINDOW, NULL, NULL, &si, &pi)) { WaitForSingleObject(pi.hProcess, 60000); CloseHandle(pi.hProcess); CloseHandle(pi.hThread); }
    WIN32_FILE_ATTRIBUTE_DATA fa; if (GetFileAttributesExW(T_zip, GetFileExInfoStandard, &fa)) T_size = fa.nFileSizeLow;
    CHECK(T_size > 0, "the test's zip is made");

    const wchar_t *mode = argc > 1 ? argv[1] : L"";
    if (!*mode) {   // each part in a process of its own: the code does this once a run
        static const wchar_t *const PART[] = { L"old", L"user", L"now", L"bad", L"moved" };
        for (int i = 0; i < 5; i++) {
            DWORD code = 1; printf("--- %ls\n", PART[i]); fflush(stdout);
            swprintf(cmd, MAX_PATH * 4, L"\"%s\" %s", me, PART[i]);
            if (CreateProcessW(NULL, cmd, NULL, NULL, TRUE, 0, NULL, NULL, &si, &pi)) { WaitForSingleObject(pi.hProcess, 60000); GetExitCodeProcess(pi.hProcess, &code); CloseHandle(pi.hProcess); CloseHandle(pi.hThread); }
            fails += code != 0;
        }
        // up to haku 0.4.118: no such setup yet
        T_elev = 1; T_path[0] = 0; wchar_t exe[MAX_PATH];
        CHECK(!orgbapp_exe(exe, 0), "nothing set up: none found");
        CHECK(setup_run(0) == 1 && orgbapp_exe(exe, 0) && !_wcsicmp(exe, at(L"pf\\haku-control-openrgb\\1.1\\OpenRGB Windows 64-bit\\OpenRGB.exe")) && su_stage == SU_DONE, "set up by the button");
        T_path[0] = 0; CHECK(orgbapp_exe(exe, 0) && wcsstr(exe, L"\\1.1\\"), "found again with the settings lost");
        T_fail = 1; CHECK(setup_run(0) == -1 && su_stage == SU_ERROR, "by the button: a failed download is said");
    } else if (!wcscmp(mode, L"old") || !wcscmp(mode, L"bad")) {
        int bad = *mode == 'b'; T_elev = 1; T_fail = bad ? 0 : 2; if (bad) T_sha = "other";
        const wchar_t *o = at(L"pf\\haku-control-openrgb\\OpenRGB Windows 64-bit"), *n = at(L"pf\\haku-control-openrgb\\1.1\\OpenRGB Windows 64-bit\\OpenRGB.exe");
        put(o); put(at(L"pf\\haku-control-openrgb\\beside")); put(at(L"pf\\Other")); set_path(at(L"pf\\haku-control-openrgb\\OpenRGB Windows 64-bit\\OpenRGB.exe"));
        CHECK(orgbapp_ensure(answers) == 1, "haku's 1.0: lights at once, no waiting for the download");
        if (bad) {
            for (int i = 0; i < 300 && !(T_down && !su_busy); i++) (Sleep)(10);
            (Sleep)(200);
            CHECK(T_down == 1 && runs(at(L"pf\\haku-control-openrgb\\OpenRGB Windows 64-bit\\OpenRGB.exe")) && !T_checks, "a wrong download: the old copy goes on, not asked again");
            CHECK(su_stage == SU_IDLE && !exists(n) && !exists(at(L"pf\\haku-control-openrgb\\1.1\\OpenRGB.zip")), "a wrong download: deleted, nothing asked of the user");
        } else {
            CHECK(waits(&T_checks, 1) && T_down == 3, "no internet at first: asked again until it is there");
            CHECK(path_is(n) && runs(n), "1.1 runs in its place");
            CHECK(!exists(o), "1.0's folder is gone");
            CHECK(exists(at(L"pf\\haku-control-openrgb\\beside\\OpenRGB.exe")) && exists(at(L"pf\\Other\\OpenRGB.exe")), "what is beside it is not touched");
        }
    } else if (!wcscmp(mode, L"moved")) {   // haku with admin rights, its copy where any program can change it
        T_elev = 1; put(at(L"local\\haku-control\\OpenRGB\\1.1\\OpenRGB Windows 64-bit")); set_path(at(L"local\\haku-control\\OpenRGB\\1.1\\OpenRGB Windows 64-bit\\OpenRGB.exe"));
        orgbapp_ensure(answers);
        CHECK(T_ran_limited == 1, "a copy any program can change: never started with admin rights");
        CHECK(waits(&T_checks, 1) && runs(at(L"pf\\haku-control-openrgb\\1.1\\OpenRGB Windows 64-bit\\OpenRGB.exe")), "set up again in Program Files and started there");
        CHECK(exists(at(L"local\\haku-control\\OpenRGB\\1.1\\OpenRGB Windows 64-bit\\OpenRGB.exe")), "nothing deleted with admin rights in the user's folder");
    } else {   // the user's own OpenRGB; haku's, as new as it gets
        int user = *mode == 'u'; T_elev = !user;
        const wchar_t *f = at(user ? L"pf\\OpenRGB" : L"pf\\haku-control-openrgb\\1.1\\OpenRGB Windows 64-bit"); put(f);
        if (!user) set_path(at(L"pf\\haku-control-openrgb\\1.1\\OpenRGB Windows 64-bit\\OpenRGB.exe"));
        CHECK(orgbapp_ensure(answers) == 1, "started");
        (Sleep)(300);
        CHECK(!T_down && exists(f), user ? "the user's own OpenRGB: left as it is" : "1.1 already: nothing downloaded");
    }
    orgbapp_stop(); (Sleep)(200);
    // the test's own folder, named after this process
    wchar_t del[MAX_PATH + 1] = L""; wcscpy_s(del, MAX_PATH, root);
    SHFILEOPSTRUCTW op = { 0 }; op.wFunc = FO_DELETE; op.pFrom = del; op.fFlags = FOF_NO_UI; SHFileOperationW(&op);
    if (!*mode) printf(fails ? "%d FAILED\n" : "all ok\n", fails);
    return fails != 0;
}

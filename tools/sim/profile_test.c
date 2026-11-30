// SPDX-License-Identifier: GPL-3.0-only
// Checks for profiles' files (src/profile.c over src/config.c) in a folder of its own, no app, no devices. Failures of
// the disk are made with config.c's fault points (file_fail), not by changing a folder's rights.
//   build.cmd's environment, then: cl /nologo /utf-8 /D_CRT_SECURE_NO_WARNINGS /DUNICODE /D_UNICODE
//   tools\sim\profile_test.c src\profile.c src\config.c /Fe:%TEMP%\profile_test.exe && %TEMP%\profile_test.exe
#include "../../src/common.h"
#include <stdarg.h>
#include <stdlib.h>

static wchar_t dir[MAX_PATH];
void app_data_path(const wchar_t *name, wchar_t *out) { swprintf(out, MAX_PATH, L"%s%s", dir, name); }
void logf_(const char *fmt, ...) { (void)fmt; }

static int fails;
#define CHECK(c, what) do { if (!(c)) { printf("FAIL %s\n", what); fails++; } else printf("ok   %s\n", what); } while (0)

// as main.c's profile_key, cut down: the effect, brightness, a device's on/off and [flow]
static int keep(const char *sec, const char *key) {
    if (!_stricmp(sec, "general")) return !_stricmp(key, "effect") || !_stricmp(key, "brightness");
    if (!_strnicmp(sec, "dev.", 4)) return !_stricmp(key, "enabled") || !_stricmp(key, "live");
    if (!_strnicmp(sec, "group.", 6)) return 1;
    return !_stricmp(sec, "flow");
}

static void put(const wchar_t *name, const char *text) {
    wchar_t p[MAX_PATH]; app_data_path(name, p);
    FILE *f = _wfopen(p, L"wb"); fputs(text, f); fclose(f);
}
static char *get(const wchar_t *name) {
    static char b[8192]; wchar_t p[MAX_PATH]; app_data_path(name, p);
    FILE *f = _wfopen(p, L"rb"); if (!f) return "";
    size_t n = fread(b, 1, sizeof(b) - 1, f); b[n] = 0; fclose(f); return b;
}
static int there(const wchar_t *name) { wchar_t p[MAX_PATH]; app_data_path(name, p); return GetFileAttributesW(p) != INVALID_FILE_ATTRIBUTES; }
static int err(void) { char b[64]; prof_json(b, sizeof(b)); return atoi(strstr(b, "\"err\":") + 6); }
static void start(const char *ini) {
    put(L"settings.ini", ini);
    wchar_t p[MAX_PATH]; app_data_path(L"settings.ini", p); cfg_load(p);
}
static void reload(void) { cfg_load(NULL); }

// a section's lines as one string, to compare it whole (layers, knobs, tracks), not just its name
static const char *section(const char *sec) {
    static char b[4096]; cfg_item it[48]; int n = cfg_items(sec, it, 48);
    b[0] = 0;
    for (int i = 0; i < n; i++) { strcat_s(b, sizeof(b), it[i].key); strcat_s(b, sizeof(b), "="); strcat_s(b, sizeof(b), it[i].val); strcat_s(b, sizeof(b), "\n"); }
    return b;
}

static const char *BASE =
    "[general]\r\neffect=flow\r\nbrightness=80\r\nprofile=1\r\n[profile.1]\r\nname=Day\r\n[profile.2]\r\nname=Night\r\n"
    "[dev.1]\r\nkind=wled\r\nenabled=1\r\n[flow]\r\nspeed=5\r\n";
static const char *NIGHT = "; haku control profile 2 v2: its setup\r\n[general]\r\neffect=static\r\nbrightness=20\r\n[dev.1]\r\nenabled=0\r\n; end\r\n";

int main(void) {
    GetTempPathW(MAX_PATH, dir); wcscat_s(dir, MAX_PATH, L"haku-profile-test\\");
    CreateDirectoryW(dir, NULL);
    wchar_t pd[MAX_PATH]; app_data_path(L"profiles", pd); CreateDirectoryW(pd, NULL);
    prof_keep = keep;
    for (int i = 1; i <= 5; i++) { wchar_t p[MAX_PATH], n[40]; swprintf(n, 40, L"profiles\\%d.ini", i); app_data_path(n, p); DeleteFileW(p); }

    // ---- writing: whole or not at all
    start(BASE); put(L"profiles\\1.ini", "; haku control profile 1 v2: old\r\n[general]\r\neffect=old\r\n; end\r\n");
    CHECK(prof_write(1) && strstr(get(L"profiles\\1.ini"), "effect=flow") && strstr(get(L"profiles\\1.ini"), "; end"), "a profile is written with its end mark");
    put(L"profiles\\1.ini", "; haku control profile 1 v2: old\r\n[general]\r\neffect=old\r\n; end\r\n");
    for (int k = 1; k <= 3; k++) {
        char what[96]; file_fail = k;
        snprintf(what, sizeof(what), "fault %d (%s): not written, the old file whole, no .new left", k, k == 1 ? "create" : k == 2 ? "write" : "replace");
        CHECK(!prof_write(1) && strstr(get(L"profiles\\1.ini"), "effect=old") && !there(L"profiles\\1.ini.new"), what);
    }
    file_fail = 0;

    // ---- a new profile: no name without its file
    start(BASE);
    file_fail = 1;
    CHECK(prof_save(0, "Film") == 0 && err() == PE_WRITE, "save fails when its file can't be written");
    CHECK(!prof_exists(3) && cfg_geti("general", "profile", 0) == 1, "no profile 3 shows, the one in use stays");
    file_fail = 0;
    CHECK(prof_save(0, "Film") == 3 && prof_exists(3) && there(L"profiles\\3.ini") && cfg_geti("general", "profile", 0) == 3, "retried, it is saved");
    CHECK(err() == 0, "a save that went through clears the last error");
    reload();
    CHECK(prof_exists(3) && cfg_geti("general", "profile", 0) == 3, "after a restart it is there");
    // the settings can't be written after the profile's file: kept in memory, said, written with the next change
    start(BASE);
    {
        CHECK(prof_write(3), "profile 3's file made");
        cfg_set("profile.3", "name", "Film"); file_fail = 3; prof_saved(3); file_fail = 0;
        CHECK(err() == PE_CFG, "settings that can't be written are reported, not shown as saved");
    }

    // ---- switching
    start(BASE); put(L"profiles\\2.ini", NIGHT);
    cfg_set("flow", "speed", "9");   // a change in the one in use, not yet in its file
    file_fail = 2;
    CHECK(!prof_switch(2) && err() == PE_LEAVE, "switch refused when the one in use can't keep its changes");
    CHECK(cfg_geti("general", "profile", 0) == 1 && cfg_geti("flow", "speed", 0) == 9 && !strcmp(cfg_get("general", "effect", ""), "flow"), "the live setup and its change are kept");
    file_fail = 0;
    CHECK(prof_switch(2) && cfg_geti("general", "profile", 0) == 2 && !strcmp(cfg_get("general", "effect", ""), "static") && cfg_geti("dev.1", "enabled", 1) == 0, "retried, the switch is done");
    CHECK(strstr(get(L"profiles\\1.ini"), "speed=9") != NULL, "the one left has its change in its file");
    CHECK(cfg_geti("flow", "speed", 0) == 0 && !strcmp(cfg_get("dev.1", "kind", ""), "wled"), "what profile 2 lacks is back to default, other keys untouched");

    // ---- damaged files: read whole, refused before anything changes
    const char *bad[] = { "", "\r\n\r\n", "garbage\r\n[general]\r\neffect=x\r\n",
                          "; haku control profile 2 v2: cut\r\n[general]\r\neffect=static\r\n",        // no end: cut short
                          "; haku control profile 2 v2: x\r\n[general]\r\nnot a key\r\n; end\r\n",
                          "; haku control profile 2 v2: x\r\n; end\r\n[general]\r\neffect=static\r\n" };
    for (int i = 0; i < (int)(sizeof(bad) / sizeof(bad[0])); i++) {
        start(BASE); put(L"profiles\\2.ini", bad[i]);
        char what[64]; snprintf(what, sizeof(what), "damaged file %d refused, live setup untouched", i);
        CHECK(!prof_switch(2) && err() == PE_BAD && cfg_geti("general", "profile", 0) == 1 && !strcmp(cfg_get("general", "effect", ""), "flow") && cfg_geti("flow", "speed", 0) == 5, what);
    }
    start(BASE); { wchar_t p2[MAX_PATH]; app_data_path(L"profiles\\2.ini", p2); DeleteFileW(p2); }
    CHECK(!prof_switch(2) && err() == PE_MISSING && cfg_geti("general", "profile", 0) == 1, "missing file refused");
    // a file from before v2 (no end mark, an unknown key, a line of junk): read as it always was
    start(BASE); put(L"profiles\\2.ini", "; haku control profile 2: its setup, written when another profile takes over\r\n[general]\r\neffect=static\r\nfuture=1\r\njunk\r\n[flow]\r\nspeed=3\r\n");
    CHECK(prof_switch(2) && !strcmp(cfg_get("general", "effect", ""), "static") && cfg_geti("flow", "speed", 0) == 3, "an old profile file still loads");

    // ---- a copy: never a stale one
    start(BASE); put(L"profiles\\1.ini", "; haku control profile 1 v2: stale\r\n[general]\r\neffect=stale\r\n; end\r\n");
    cfg_set("flow", "speed", "7");
    file_fail = 3;
    CHECK(prof_dup(1, "Copy") == 0 && err() == PE_WRITE && !prof_exists(3), "copy of the one in use refused when it can't be written first");
    file_fail = 0;
    CHECK(prof_dup(1, "Copy") == 3 && strstr(get(L"profiles\\3.ini"), "speed=7") && !strstr(get(L"profiles\\3.ini"), "stale"), "the copy has the live setup");
    start(BASE); put(L"profiles\\2.ini", "; haku control profile 2 v2: cut\r\n[general]\r\n");
    CHECK(prof_dup(2, "Copy") == 0 && err() == PE_BAD && !prof_exists(3), "a damaged profile is not copied");

    // ---- the settings file full: a switch, a new profile and a copy are refused whole, nothing of them half in
    start(BASE); put(L"profiles\\2.ini", "; haku control profile 2 v2: big\r\n[general]\r\neffect=static\r\n[flow]\r\na1=1\r\na2=2\r\n; end\r\n");
    { wchar_t p3[MAX_PATH]; app_data_path(L"profiles\\3.ini", p3); DeleteFileW(p3); }
    { char k[16]; for (int i = 0; i < 5000; i++) { snprintf(k, sizeof(k), "k%d", i); if (cfg_set("pad", k, "1") != CFG_OK) break; } }
    CHECK(!prof_switch(2) && err() == PE_ROOM && cfg_geti("general", "profile", 0) == 1 && !strcmp(cfg_get("general", "effect", ""), "flow") &&
          cfg_geti("flow", "speed", 0) == 5 && !cfg_get("flow", "a1", NULL), "settings full: switch refused whole, the live setup as it was");
    CHECK(prof_save(0, "Film") == 0 && err() == PE_ROOM && !prof_exists(3) && cfg_geti("general", "profile", 0) == 1, "settings full: no new profile");
    CHECK(prof_dup(1, "Copy") == 0 && err() == PE_ROOM && !prof_exists(3) && !there(L"profiles\\3.ini"), "settings full: no copy, its file gone");
    cfg_remove_section("pad");
    CHECK(prof_switch(2) && cfg_geti("flow", "a1", 0) == 1, "room again: the switch goes through");

    // ---- delete and the start
    start(BASE); put(L"profiles\\2.ini", NIGHT);
    file_fail = 1; prof_delete(2); file_fail = 0;
    CHECK(err() == PE_CFG && there(L"profiles\\2.ini"), "delete whose settings can't be written keeps the file");
    reload();
    CHECK(prof_exists(2), "after a restart it is still whole (name and file)");
    prof_delete(2);
    CHECK(!prof_exists(2) && !there(L"profiles\\2.ini"), "delete: name and file gone");
    start("[general]\r\nprofile=5\r\n[profile.1]\r\nname=Day\r\n");
    prof_check();
    CHECK(cfg_geti("general", "profile", 0) == 0, "at start a profile in use that is gone is cleared");

    // ---- a deleted live LCD layout: every profile's screens follow the renumbering, a damaged file is left alone
    start(BASE);
    put(L"profiles\\1.ini", "; haku control profile 1 v2: x\r\n[general]\r\neffect=flow\r\n[dev.1]\r\nlive=3\r\n[dev.2]\r\nlive=1\r\n; end\r\n");
    put(L"profiles\\2.ini", "; haku control profile 2 v2: x\r\n[dev.1]\r\nlive=2\r\nenabled=1\r\n; end\r\n");
    CHECK(prof_renumber("dev.", "live", 2) == 0, "renumber: every file written");
    CHECK(strstr(get(L"profiles\\1.ini"), "[dev.1]\r\nlive=2\r\n[dev.2]\r\nlive=1") && strstr(get(L"profiles\\1.ini"), "effect=flow"),
          "renumber: a later one moves up, an earlier one stays, the rest of the file too");
    CHECK(strstr(get(L"profiles\\2.ini"), "live=0\r\nenabled=1") && strstr(get(L"profiles\\2.ini"), "; end"), "renumber: the deleted one is none");
    CHECK(prof_switch(2) && cfg_geti("dev.1", "live", -1) == 0, "renumber: the rewritten file loads");
    put(L"profiles\\1.ini", "; haku control profile 1 v2: cut\r\n[dev.1]\r\nlive=3\r\n");
    CHECK(prof_renumber("dev.", "live", 1) == 0 && strstr(get(L"profiles\\1.ini"), "live=3"), "renumber: a damaged file is left as it is");
    put(L"profiles\\1.ini", "; haku control profile 1 v2: x\r\n[dev.1]\r\nlive=3\r\n; end\r\n");
    file_fail = 2;
    CHECK(prof_renumber("dev.", "live", 1) == 1 && err() == PE_WRITE && strstr(get(L"profiles\\1.ini"), "live=3"), "renumber: a failed write is counted, the old file whole");
    file_fail = 0;

    // ---- the settings' own save goes through the same fault points
    start(BASE);
    cfg_set("flow", "speed", "1"); file_fail = 2;
    CHECK(!cfg_unsaved(), "nothing reported unsaved before a write fails");
    CHECK(!cfg_save_if_dirty() && strstr(get(L"settings.ini"), "speed=5"), "settings not saved on a fault, the old file whole");
    CHECK(cfg_unsaved(), "a failed write is reported as unsaved");
    file_fail = 0;
    CHECK(cfg_save_if_dirty() && strstr(get(L"settings.ini"), "speed=1") && !cfg_unsaved(), "and saved on the next try, no longer reported");

    // ---- a load that fails (the file held, a read error part way) keeps the settings in memory and the file whole
    static const char *TWO = "[general]\r\neffect=flow\r\nbrightness=80\r\nprofile=2\r\n[profile.1]\r\nname=Day\r\n[profile.2]\r\nname=Night\r\n"
                             "[dev.1]\r\nkind=wled\r\nenabled=1\r\n[dev.2]\r\nkind=nanoleaf\r\nenabled=1\r\n";
    // a settings file as the next start finds it
    #define WHOLE(what) CHECK(cfg_load(NULL) && !strcmp(cfg_get("dev.1", "kind", ""), "wled") && !strcmp(cfg_get("dev.2", "kind", ""), "nanoleaf") \
        && cfg_geti("general", "profile", 0) == 2 && !strcmp(cfg_get("profile.2", "name", ""), "Night") && cfg_geti("general", "brightness", 0) == 55, what)
    for (int k = 1; k <= 2; k++) {
        char what[128]; const char *how = k == 1 ? "can't be opened" : "a read error after 3 lines";
        start(TWO); cfg_load_fail = k;
        snprintf(what, sizeof(what), "load (%s): reported as failed, memory as it was", how);
        CHECK(!cfg_load(NULL) && !strcmp(cfg_get("dev.2", "kind", ""), "nanoleaf") && cfg_geti("general", "profile", 0) == 2, what);
        cfg_set("general", "brightness", "55");
        if (k == 1) {   // held: the write fails too, the change waits in memory
            file_fail = 2;
            snprintf(what, sizeof(what), "load (%s): the brightness not written while it is held, the file whole", how);
            CHECK(!cfg_save_if_dirty() && cfg_unsaved() && strstr(get(L"settings.ini"), "nanoleaf"), what);
            file_fail = 0;
        }
        cfg_load_fail = 0;
        snprintf(what, sizeof(what), "load (%s): once it reads again the change is saved", how);
        CHECK(cfg_save_if_dirty() && !cfg_unsaved(), what);
        snprintf(what, sizeof(what), "load (%s): the next start has both devices, the profiles and the new brightness", how);
        WHOLE(what);
    }
    // the start: settings.ini there but held; nothing in memory yet must never be written over it
    start(TWO); cfg_set("general", "brightness", "55"); cfg_save_if_dirty();
    { wchar_t none[MAX_PATH]; app_data_path(L"no-such.ini", none); DeleteFileW(none); CHECK(cfg_load(none) && !cfg_geti("general", "profile", 0), "no settings file: a first start, empty settings"); }
    { wchar_t p[MAX_PATH]; app_data_path(L"settings.ini", p); cfg_load_fail = 1; CHECK(!cfg_load(p), "start, the file held: reported as not read"); }
    cfg_set("general", "brightness", "100");
    CHECK(!cfg_save_if_dirty() && strstr(get(L"settings.ini"), "nanoleaf") && strstr(get(L"settings.ini"), "brightness=55"), "start, the file held: the first write does not put empty settings over it");
    { wchar_t o[MAX_PATH]; app_data_path(L"staged.ini", o); DeleteFileW(o); CHECK(!cfg_write_to(o), "start, the file held: no copy of the empty settings is staged either"); }
    cfg_load_fail = 0;
    CHECK(cfg_changed_on_disk(), "start, the file held: the app's check sees a file still to read");
    WHOLE("start, the file let go: read whole, devices, profiles and brightness as they were");
    cfg_load_fail = 2; CHECK(!cfg_load(NULL), "a read error part way is not taken for the end of the file"); cfg_load_fail = 0;
    #undef WHOLE

    // ---- a draft written over (the recovery copy, a draft cleared) whose write fails: the old one stays, on disk and
    // in memory, and a later save of something else does not drop it
    {
        static const char *A[] = { "name", "Draft A", "at", "1000", "prof", "1", "l1", "s:dots c:p", "l2", "s:wave sp:3", "l3", "",
            "l4", "", "l5", "", "l6", "", "l7", "", "l8", "", "k1", "40", "k2", "", "k3", "", "t1", "1 loop 0:-50 2:80",
            "t2", "", "t3", "", "t4", "", "t5", "", "t6", "", "t7", "", "t8", "" };
        static const char *B[] = { "name", "Draft B", "at", "2000", "prof", "2", "l1", "s:fire", "l2", "", "l3", "s:rain sp:9",
            "l4", "", "l5", "", "l6", "", "l7", "", "l8", "", "k1", "", "k2", "70", "k3", "", "t1", "", "t2", "", "t3", "3 once 0:10",
            "t4", "", "t5", "", "t6", "", "t7", "", "t8", "" };
        start(BASE);
        CHECK(cfg_replace_section("crecover", A, 22) == 1, "draft A written");
        char a[4096]; strcpy_s(a, sizeof(a), section("crecover"));
        CHECK(strstr(a, "l1=s:dots c:p\n") && strstr(a, "k1=40\n") && strstr(a, "t1=1 loop 0:-50 2:80\n") && strstr(a, "l3=\n"), "draft A read back whole");
        for (int run = 1; run <= 2; run++) {
            char what[128];
            start(BASE); cfg_replace_section("crecover", A, 22);
            file_fail = run == 1 ? 2 : 3;
            snprintf(what, sizeof(what), "draft B over A, the %s fails: reported, A as it was in memory", run == 1 ? "write" : "replace");
            CHECK(cfg_replace_section("crecover", B, 22) == 0 && !strcmp(section("crecover"), a), what);
            file_fail = 0;
            if (run == 1) {
                cfg_set("general", "brightness", "33");
                CHECK(cfg_save_if_dirty(), "draft B not written: another setting is saved after it");
                reload();
                CHECK(!strcmp(section("crecover"), a) && cfg_geti("general", "brightness", 0) == 33, "the next start: draft A whole (layers, knobs, tracks), the other setting too");
            } else {
                CHECK(cfg_replace_section("crecover", B, 22) == 1, "Retry: draft B written");
                reload();
                CHECK(!strcmp(cfg_get("crecover", "name", ""), "Draft B") && !strcmp(cfg_get("crecover", "l3", ""), "s:rain sp:9") && !strcmp(cfg_get("crecover", "k2", ""), "70")
                      && !strcmp(cfg_get("crecover", "t3", ""), "3 once 0:10") && strstr(section("crecover"), "\nl2=\n") && strstr(section("crecover"), "\nk1=\n") && !strstr(section("crecover"), "dots"), "the next start: draft B whole");
            }
        }
        start(BASE); cfg_replace_section("crecover", A, 22); file_fail = 2;
        CHECK(cfg_replace_section("crecover", NULL, 0) == 0 && !strcmp(section("crecover"), a), "a draft cleared, the write fails: still there in memory");
        file_fail = 0; cfg_set("general", "brightness", "34"); cfg_save_if_dirty(); reload();
        CHECK(!strcmp(section("crecover"), a), "and on disk after the next save of something else");
        CHECK(cfg_replace_section("crecover", NULL, 0) == 1 && (reload(), !cfg_get("crecover", "at", NULL)), "cleared once the write goes through");
        file_fail = 2;
        CHECK(cfg_replace_section("cdraft.3", B, 22) == 0 && !cfg_get("cdraft.3", "at", NULL), "a new draft not written: not left in memory either");
        file_fail = 0;
    }

    // ---- a preset made, then copied, while the disk refuses (main.c's app_preset_save / app_preset_copy over config.c):
    // kept in memory under its number, reported unsaved, written whole by the next try, never a second one
    {
        start(BASE); file_fail = 2;
        cfg_group_begin(); cfg_set("preset.1", "name", "Disk test"); cfg_set("preset.1", "effect", "wave"); cfg_set("preset.1", "fx.hue", "40");
        CHECK(cfg_group_end() && !cfg_save_if_dirty() && cfg_unsaved(), "a preset made while the disk refuses: in memory, the write reported failed");
        cfg_group_begin(); cfg_set("preset.2", "effect", "wave"); cfg_set("preset.2", "fx.hue", "40"); cfg_set("preset.2", "name", "Disk copy");
        CHECK(cfg_group_end() && !cfg_save_if_dirty() && cfg_unsaved(), "its copy: in memory, not written either");
        CHECK(!strstr(get(L"settings.ini"), "preset."), "nothing of either on disk yet");
        CHECK(!cfg_save_if_dirty() && cfg_unsaved(), "Retry while it still refuses: still unsaved, still in memory");
        file_fail = 0;
        CHECK(cfg_save_if_dirty() && !cfg_unsaved(), "Retry once the disk takes it: written");
        reload();
        char ps[8][64]; int np = cfg_sections("preset.", ps, 8);
        CHECK(np == 2 && !strcmp(cfg_get("preset.1", "name", ""), "Disk test") && !strcmp(cfg_get("preset.2", "name", ""), "Disk copy")
              && !strcmp(cfg_get("preset.2", "fx.hue", ""), "40"), "after a restart: exactly the two, under the same numbers, whole");
    }

    // ---- a recent-first list ([general] fx_recent): newest first, no repeats in any case, at most max, bad items left out
    start(BASE);
    cfg_list_front("general", "fx_recent", "wave", 3); cfg_list_front("general", "fx_recent", "fire", 3);
    cfg_list_front("general", "fx_recent", "aurora", 3); cfg_list_front("general", "fx_recent", "WAVE", 3);
    CHECK(!strcmp(cfg_get("general", "fx_recent", ""), "WAVE,aurora,fire"), "recent list: newest first, no repeat, at most 3");
    cfg_list_front("general", "fx_recent", "a,b", 3); cfg_list_front("general", "fx_recent", "", 3);
    CHECK(!strcmp(cfg_get("general", "fx_recent", ""), "WAVE,aurora,fire"), "recent list: an item with a comma or empty is not taken");
    cfg_set("general", "fx_recent", ",,x,,"); cfg_list_front("general", "fx_recent", "y", 3);
    CHECK(!strcmp(cfg_get("general", "fx_recent", ""), "y,x"), "recent list: empty parts of a hand-edited value dropped");

    printf(fails ? "\n%d FAILED\n" : "\nall passed\n", fails);
    return fails != 0;
}

// SPDX-License-Identifier: GPL-3.0-only
// Settings window: a WebView2 page (ui\index.html next to the exe, served as https://haku-control.ui/).
// Created on demand and fully torn down on close, so the browser processes exist only while it is open.
// Page -> core: JSON strings {"cmd":...}; core -> page: {"type":"state"|"status"|"frame"|...}.
extern "C" {
#include "common.h"
}
#include <dwmapi.h>
#include <shlobj.h>
#include <commdlg.h>
#include <wincrypt.h>
#include <wrl.h>
#include <string>
#include <vector>
#include <algorithm>
#include "../third_party/webview2/WebView2.h"

#pragma comment(lib, "dwmapi.lib")
#pragma comment(lib, "ole32.lib")
#pragma comment(lib, "oleaut32.lib")
#pragma comment(lib, "shlwapi.lib")
#pragma comment(lib, "version.lib")
#pragma comment(lib, "advapi32.lib")

using Microsoft::WRL::Callback;
using Microsoft::WRL::ComPtr;

#define FRAME_TIMER  1
#define STATUS_TIMER 2
#define SHOW_TIMER   3
#define WM_UI_REFRESH (WM_APP + 10)

static HWND wnd;
static ComPtr<ICoreWebView2Environment> env;
static ComPtr<ICoreWebView2Controller> ctrl;
static ComPtr<ICoreWebView2> web;
static const char *go_to;                // the tray's Help or Settings: the page goes there once it has said hello
static bool page_ready;                  // the page has said hello; messages can be posted
static const COLORREF BG = RGB(10, 10, 10);

static std::wstring widen(const char *s) {
    int n = MultiByteToWideChar(CP_UTF8, 0, s, -1, NULL, 0);
    std::wstring w(n > 0 ? n - 1 : 0, L'\0');
    if (n > 1) MultiByteToWideChar(CP_UTF8, 0, s, -1, &w[0], n);
    return w;
}

static std::string narrow(const wchar_t *s) {
    int n = WideCharToMultiByte(CP_UTF8, 0, s, -1, NULL, 0, NULL, NULL);
    std::string r(n > 0 ? n - 1 : 0, '\0');
    if (n > 1) WideCharToMultiByte(CP_UTF8, 0, s, -1, &r[0], n, NULL, NULL);
    return r;
}

static void post(const char *json) {
    if (web && page_ready) web->PostWebMessageAsJson(widen(json).c_str());
}
static void post_go(void) {   // go_to is one of the fixed names below, never the page's text
    if (!go_to) return;
    char m[64]; snprintf(m, sizeof(m), "{\"type\":\"go\",\"to\":\"%s\"}", go_to);
    go_to = NULL; post(m);
}

static char *big_buf(void) {
    static char *b = (char *)malloc(512 * 1024);
    return b;
}

static void send_state(void) { char *b = big_buf(); app_state_json(b, 512 * 1024); post(b); }
// the whole state changed (profile, preset, devices...): also tells a phone, which sees the new number in /api/status
static void post_state(void) { InterlockedIncrement(&g_state_rev); send_state(); }
// the window minimised or wholly behind others: the page stops its animations (ui/app.js); in sight it never does, in front or not
static void post_focus(bool on) { post(on ? "{\"type\":\"focus\",\"on\":1}" : "{\"type\":\"focus\",\"on\":0}"); }
static bool seen = true;
static void set_seen(bool on) { if (on != seen) { seen = on; post_focus(on); } }
// some of the window is in sight: its middle or a place near a corner is not under another window
static bool in_sight(HWND h) {
    RECT r; if (IsIconic(h) || !GetWindowRect(h, &r)) return false;
    if (GetForegroundWindow() == h) return true;
    int x = (r.right - r.left) / 12, y = (r.bottom - r.top) / 12;
    POINT p[] = { { (r.left + r.right) / 2, (r.top + r.bottom) / 2 }, { r.left + x, r.top + y }, { r.right - x, r.top + y }, { r.left + x, r.bottom - y }, { r.right - x, r.bottom - y } };
    for (POINT q : p) if (GetAncestor(WindowFromPoint(q), GA_ROOT) == h) return true;
    return false;
}
static void post_status(void) { static char b[512 * 1024];   // many devices pass 64 KB
    app_status_json(b, sizeof(b)); post(b); }
// the live colours: 20 a second while the page draws them (Home, Devices, a device's sheet: {"cmd":"frames","live":1}),
// else one in 400 ms for the background glow alone, which takes no more (ui/app.js frameNeed, ambient)
static bool live_view = true;
static void post_frame(void) { static char b[64 * 1024]; app_frame_json(b, sizeof(b)); post(b); }

// Value of a string (or number) field in a flat JSON object.
static std::string field(const std::string &js, const char *key) {
    std::string pat = std::string("\"") + key + "\":";
    size_t p = js.find(pat);
    if (p == std::string::npos) return "";
    p += pat.size();
    while (p < js.size() && js[p] == ' ') p++;
    std::string out;
    if (p < js.size() && js[p] == '"') {
        for (p++; p < js.size() && js[p] != '"'; p++) {
            if (js[p] == '\\' && p + 1 < js.size()) {
                char c = js[++p];
                if (c == 'n') out += '\n';
                else if (c == 'r') out += '\r';
                else if (c == 't') out += '\t';
                else if (c == 'u' && p + 4 < js.size()) {
                    wchar_t w[3] = { (wchar_t)strtol(js.substr(p + 1, 4).c_str(), NULL, 16), 0, 0 };
                    p += 4;
                    // a character beyond the BMP (an emoji) comes as two: 😀
                    if (w[0] >= 0xD800 && w[0] <= 0xDBFF && p + 6 < js.size() && js[p + 1] == '\\' && js[p + 2] == 'u') {
                        wchar_t lo = (wchar_t)strtol(js.substr(p + 3, 4).c_str(), NULL, 16);
                        if (lo >= 0xDC00 && lo <= 0xDFFF) { w[1] = lo; p += 6; }
                    }
                    out += narrow(w);
                } else out += c;
            } else out += js[p];
        }
    } else {
        while (p < js.size() && js[p] != ',' && js[p] != '}') out += js[p++];
    }
    return out;
}

// a window just opened stays unseen (cloaked: it draws all the same) until its page has drawn itself, then is there at
// once: no empty dark window first, no opening animation. A page that does not come: shown anyway (SHOW_TIMER)
static void unseen(BOOL on) {
    if (!wnd) return;
    DwmSetWindowAttribute(wnd, 13 /* DWMWA_CLOAK */, &on, sizeof(on));
    DwmSetWindowAttribute(wnd, 3 /* DWMWA_TRANSITIONS_FORCEDISABLED */, &on, sizeof(on));
}
// the title bar blends into the page: its theme's background ([general] theme = dark / grey / light)
static void title_bar(const char *theme) {
    if (!wnd) return;
    int light = !_stricmp(theme, "light"), grey = !_stricmp(theme, "grey");
    BOOL dark = !light;
    DwmSetWindowAttribute(wnd, 20 /* DWMWA_USE_IMMERSIVE_DARK_MODE */, &dark, sizeof(dark));
    COLORREF cap = light ? RGB(0xef, 0xef, 0xed) : grey ? RGB(0x25, 0x26, 0x2a) : BG;
    COLORREF txt = light ? RGB(90, 90, 90) : RGB(170, 170, 170);
    DwmSetWindowAttribute(wnd, 35 /* DWMWA_CAPTION_COLOR */, &cap, sizeof(cap));
    DwmSetWindowAttribute(wnd, 34 /* DWMWA_BORDER_COLOR */, &cap, sizeof(cap));
    DwmSetWindowAttribute(wnd, 36 /* DWMWA_TEXT_COLOR */, &txt, sizeof(txt));
}

// a profile's programs: one picked from those open on screen, or any .exe through Browse; added to [profile.N] apps
static BOOL CALLBACK app_win(HWND w, LPARAM lp) {
    auto *names = (std::vector<std::wstring> *)lp;
    DWORD pid = 0;
    if (!IsWindowVisible(w) || GetWindow(w, GW_OWNER) || (GetWindowLongW(w, GWL_EXSTYLE) & WS_EX_TOOLWINDOW) || !GetWindowTextLengthW(w)) return TRUE;
    GetWindowThreadProcessId(w, &pid);
    if (pid == GetCurrentProcessId()) return TRUE;
    HANDLE p = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pid);
    if (!p) return TRUE;
    wchar_t path[MAX_PATH]; DWORD n = MAX_PATH;
    if (QueryFullProcessImageNameW(p, 0, path, &n)) {
        const wchar_t *b = wcsrchr(path, L'\\'); b = b ? b + 1 : path;
        static const wchar_t *skip[] = { L"explorer.exe", L"ApplicationFrameHost.exe", L"TextInputHost.exe", L"SystemSettings.exe", L"ShellExperienceHost.exe" };
        bool dup = false;
        for (auto *s : skip) dup |= !_wcsicmp(b, s);
        for (auto &x : *names) dup |= !_wcsicmp(b, x.c_str());
        if (!dup) names->push_back(b);
    }
    CloseHandle(p);
    return TRUE;
}
static void profile_app_pick(int id) {
    char sec[24]; snprintf(sec, sizeof(sec), "profile.%d", id);
    if (id < 1 || id > PROFILE_MAX || !cfg_get(sec, "name", NULL)) return;
    std::vector<std::wstring> names;
    EnumWindows(app_win, (LPARAM)&names);
    std::sort(names.begin(), names.end(), [](const std::wstring &a, const std::wstring &b) { return _wcsicmp(a.c_str(), b.c_str()) < 0; });
    HMENU m = CreatePopupMenu();
    for (size_t i = 0; i < names.size() && i < 40; i++) AppendMenuW(m, MF_STRING, i + 1, names[i].c_str());
    if (!names.empty()) AppendMenuW(m, MF_SEPARATOR, 0, NULL);
    AppendMenuW(m, MF_STRING, 1000, TR(L"Browse…", L"Обзор…", L"Parcourir…"));
    POINT pt; GetCursorPos(&pt);
    SetForegroundWindow(wnd);
    int c = TrackPopupMenu(m, TPM_RETURNCMD | TPM_NONOTIFY, pt.x, pt.y, 0, wnd, NULL);
    DestroyMenu(m);
    std::wstring pick;
    if (c == 1000) {
        wchar_t file[MAX_PATH] = L"";
        OPENFILENAMEW of = { sizeof(of) };
        of.hwndOwner = wnd; of.lpstrFilter = L"*.exe\0*.exe\0"; of.lpstrFile = file; of.nMaxFile = MAX_PATH;
        of.Flags = OFN_FILEMUSTEXIST | OFN_PATHMUSTEXIST | OFN_NOCHANGEDIR;
        const wchar_t *b;
        if (GetOpenFileNameW(&of) && (b = wcsrchr(file, L'\\'))) pick = b + 1;
    }
    else if (c > 0) pick = names[c - 1];
    if (pick.empty() || wcschr(pick.c_str(), L',')) return;
    std::string cur = cfg_get(sec, "apps", ""), add = narrow(pick.c_str()), low = "," + cur + ",", key = "," + add + ",";
    for (auto *s : { &low, &key }) for (auto &ch : *s) ch = (char)tolower((unsigned char)ch);
    for (size_t i; (i = low.find(", ")) != std::string::npos; ) low.erase(i + 1, 1);
    if (low.find(key) != std::string::npos) return;
    cfg_set_and_save(sec, "apps", (cur.empty() ? add : cur + ", " + add).c_str());
    app_auto_recheck();
}

// "key=value" lines -> key, value pairs; false on a key that isn't alnum/_, a value with control characters or
// longer than a setting holds, or more than max lines
static bool kv_lines(const std::string &kv, size_t max, std::vector<std::string> &part) {
    for (size_t a = 0, b; a < kv.size(); a = b + 1) {
        b = kv.find('\n', a); if (b == std::string::npos) b = kv.size();
        std::string l = kv.substr(a, b - a); size_t eq = l.find('=');
        if (eq == std::string::npos || eq == 0 || part.size() >= 2 * max || l.size() - eq > 256) return false;
        for (size_t i = 0; i < l.size(); i++) {
            unsigned char c = (unsigned char)l[i];
            if (i < eq ? !(isalnum(c) || c == '_') : c < 0x20) return false;
        }
        part.push_back(l.substr(0, eq)); part.push_back(l.substr(eq + 1));
    }
    return true;
}

// the page says which profile a change was made in ("p"); one of a profile's own keys that arrives after another
// profile took over belongs to the one left, not to this one
static bool other_profile(const std::string &p, const char *sec, const char *key) {
    return !p.empty() && atoi(p.c_str()) != cfg_geti("general", "profile", 0) && (!sec || (prof_keep && prof_keep(sec, key)));
}

// preset_save / preset_copy answered: id its number (0 none), err '' on disk | 'save' made, only in memory (the page
// offers Retry, save_retry: the same number, never a second one) | 'cap' the settings file is full | 'full' no number free
static void post_preset_done(const std::string &js, const char *op, int id, int written) {
    std::string req = field(js, "req");
    for (char &c : req) if (!isdigit((unsigned char)c)) c = '0';
    if (req.size() > 12) req.resize(12);
    const char *err = id < 0 ? "cap" : !id ? "full" : written ? "" : "save";
    char b[128]; snprintf(b, sizeof(b), "{\"type\":\"preset_done\",\"op\":\"%s\",\"req\":\"%s\",\"id\":%d,\"err\":\"%s\"}", op, req.c_str(), id > 0 ? id : 0, err);
    post(b);
}

// A file picked in haku's own file window and handed to the page: "" done or cancelled, else why not. WebView2 159
// opens no window for <input type="file"> in a program run as admin, which haku is (WebView2Feedback #5848).
// The file goes over in shared memory, so a long video does not pass as text.
#define PICK_MAX (256ll << 20)
static const char *pick_file(const std::string &req, bool pictures) {
    wchar_t file[4096] = L"";
    OPENFILENAMEW of = { sizeof(of) };
    of.hwndOwner = wnd; of.lpstrFile = file; of.nMaxFile = 4096;
    of.lpstrFilter = pictures ? L"*.png; *.jpg; *.gif; *.webp; *.bmp\0*.png;*.jpg;*.jpeg;*.gif;*.webp;*.bmp;*.apng;*.avif\0"
                              : L"*.png; *.jpg; *.gif; *.webp; *.bmp; *.mp4; *.webm\0*.png;*.jpg;*.jpeg;*.gif;*.webp;*.bmp;*.apng;*.avif;*.mp4;*.webm\0";
    of.Flags = OFN_FILEMUSTEXIST | OFN_PATHMUSTEXIST | OFN_NOCHANGEDIR;
    if (!GetOpenFileNameW(&of)) return "";
    ComPtr<ICoreWebView2Environment12> e12; ComPtr<ICoreWebView2_17> w17; ComPtr<ICoreWebView2SharedBuffer> sb;
    if (!web || !env || FAILED(env.As(&e12)) || FAILED(web.As(&w17))) return "read";
    HANDLE h = CreateFileW(file, GENERIC_READ, FILE_SHARE_READ, NULL, OPEN_EXISTING, 0, NULL);
    if (h == INVALID_HANDLE_VALUE) return "read";
    LARGE_INTEGER size = {}; BYTE *p = NULL; DWORD got = 0; const char *err = "read";
    if (GetFileSizeEx(h, &size) && size.QuadPart > PICK_MAX) err = "big";
    else if (size.QuadPart > 0 && SUCCEEDED(e12->CreateSharedBuffer((UINT64)size.QuadPart, &sb)) && SUCCEEDED(sb->get_Buffer(&p)) &&
             ReadFile(h, p, (DWORD)size.QuadPart, &got, NULL) && got == (DWORD)size.QuadPart) {
        const wchar_t *b = wcsrchr(file, L'\\');   // (a file's name has no quotes, backslashes or control characters)
        std::wstring m = L"{\"type\":\"file_picked\",\"req\":\"" + widen(req.c_str()) + L"\",\"name\":\"" + (b ? b + 1 : L"") + L"\"}";
        if (SUCCEEDED(w17->PostSharedBufferToScript(sb.Get(), COREWEBVIEW2_SHARED_BUFFER_ACCESS_READ_ONLY, m.c_str()))) err = NULL;
    }
    CloseHandle(h);
    if (sb) sb->Close();   // the page keeps its own view until it lets go of it
    if (err) logf_("ui: the picked file was not opened (%s, %lld bytes)", err, size.QuadPart);
    return err;
}

static void on_message(const std::string &js) {
    std::string cmd = field(js, "cmd");
    if (cmd == "hello") { page_ready = true; send_state(); post_focus(seen); post_go(); }
    else if (cmd == "shown") unseen(FALSE);
    else if (cmd == "get") send_state();
    else if (cmd == "frames") { bool was = live_view; live_view = field(js, "live") == "1"; if (live_view && !was && !IsIconic(wnd)) post_frame(); }   // the picture at once, not at the next tick
    else if (cmd == "effect") { std::string id = field(js, "id"); app_fx_recent(id.c_str()); app_set_effect(effect_index(id.c_str())); post_status(); }
    else if (cmd == "brightness") { app_set_brightness(atoi(field(js, "v").c_str()) / 100.0f, 0); app_save_soon(); }
    else if (cmd == "set") {
        std::string s = field(js, "s"), k = field(js, "k");
        if (other_profile(field(js, "p"), s.c_str(), k.c_str())) post_state();   // dropped: the page catches up with the profile in use
        else if (!_strnicmp(s.c_str(), "rule.", 5) || !_strnicmp(s.c_str(), "lcd.", 4) || !_strnicmp(s.c_str(), "cscene.", 7) || !_strnicmp(s.c_str(), "cgroup.", 7))
            post_state();   // scenarios, LCD layouts, scenes and layer groups change only through their own commands (checked, Pro)
        else {
            std::string v = field(js, "v"); const char *kv[2] = { k.c_str(), v.c_str() };
            if (!_stricmp(s.c_str(), "custom") && !comp_tracks_ok(kv, 1)) post_state();   // a new keyframe track: Pro
            else app_set(s.c_str(), k.c_str(), v.c_str());
        }
    }
    else if (cmd == "fans_set") {   // "key=value" lines, all written as one change; not in remote_allowed: the fans stay with this PC
        std::string kv = field(js, "kv"); std::vector<std::string> part; std::vector<const char *> p;
        bool ok = kv_lines(kv, 128, part);   // a group of every channel with every source's curve fits
        if (ok && !part.empty()) { for (const std::string &x : part) p.push_back(x.c_str()); app_set_fans(p.data(), (int)p.size() / 2); }
    }
    else if (cmd == "comp_apply") {   // the constructor's Apply: its 8 layers, 3 knobs, 8 tracks and scenes on / off as one change. Not in remote_allowed
        std::string req = field(js, "req"), err; std::vector<std::string> part; std::vector<const char *> p;
        for (char &c : req) if (!isdigit((unsigned char)c)) c = '0';   // goes back into JSON as is
        if (req.size() > 12) req.resize(12);
        static const char *keys[] = { "l1", "l2", "l3", "l4", "l5", "l6", "l7", "l8", "k1", "k2", "k3", "t1", "t2", "t3", "t4", "t5", "t6", "t7", "t8", "sc" };
        bool ok = kv_lines(field(js, "kv"), 20, part) && part.size() == 40;
        for (int i = 0; ok && i < 20; i++) ok = part[2 * i] == keys[i];   // all of them, in order: an empty one is a cleared layer
        if (!ok) err = "bad";
        else if (other_profile(field(js, "p"), NULL, NULL)) err = "prof";
        else { for (const std::string &x : part) p.push_back(x.c_str()); int r = app_comp_apply(p.data(), 20); if (r == -3) err = "pro"; else if (r < 0) err = "cap"; else if (!r) err = "save"; }
        post_state();
        char b[96]; snprintf(b, sizeof(b), "{\"type\":\"comp_done\",\"req\":\"%s\",\"err\":\"%s\"}", req.c_str(), err.c_str());
        post(b);
    }
    else if (cmd == "draft_save") {   // a constructor draft, whole, on disk before the page calls it kept. Not in remote_allowed
        // slot "": the first free [cdraft.1..16], never one overwritten; "r": the recovery copy [crecover], an empty kv clears it
        std::string req = field(js, "req"), slot = field(js, "slot"), err; std::vector<std::string> part; std::vector<const char *> p;
        for (char &c : req) if (!isdigit((unsigned char)c)) c = '0';
        if (req.size() > 12) req.resize(12);
        static const char *keys[] = { "name", "at", "prof", "l1", "l2", "l3", "l4", "l5", "l6", "l7", "l8", "k1", "k2", "k3",
                                      "t1", "t2", "t3", "t4", "t5", "t6", "t7", "t8" };
        bool ok = (slot.empty() || slot == "r") && kv_lines(field(js, "kv"), 22, part) && (part.size() == 44 || (part.empty() && slot == "r"));
        for (size_t i = 0; ok && i < part.size() / 2; i++) ok = part[2 * i] == keys[i];
        if (ok && !part.empty()) ok = !part[3].empty();   // the time is what marks a slot as taken
        char sec[16] = "crecover"; int n = 0;
        if (!ok) err = "bad";
        else {
            if (slot.empty()) while (++n <= 16) { snprintf(sec, sizeof(sec), "cdraft.%d", n); if (!cfg_get(sec, "at", "")[0]) break; }
            for (const std::string &x : part) p.push_back(x.c_str());
            if (n > 16) err = "full";
            else if (int r = cfg_replace_section(sec, p.data(), (int)p.size() / 2); r <= 0) err = r < 0 ? "cap" : "save";
            if (!err.empty()) n = 0;
        }
        post_state();
        char b[112]; snprintf(b, sizeof(b), "{\"type\":\"draft_done\",\"req\":\"%s\",\"err\":\"%s\",\"n\":%d}", req.c_str(), err.c_str(), n);
        post(b);
    }
    else if (cmd.compare(0, 5, "rule_") == 0) {   // scenarios (pro\rules.c checks the format and Pro). Not in remote_allowed
        // rule_save {n (0: new), kv: "key=value" lines}, rule_on {n, on}, rule_delete {n}, rule_move {n, d: -1 / 1}
        std::string req = field(js, "req"); std::vector<std::string> part; std::vector<const char *> p;
        for (char &c : req) if (!isdigit((unsigned char)c)) c = '0';
        if (req.size() > 12) req.resize(12);
        int n = atoi(field(js, "n").c_str()), r = -1;
        if (cmd == "rule_save") { if (kv_lines(field(js, "kv"), 18, part)) { for (const std::string &x : part) p.push_back(x.c_str()); r = rules_save(n, p.data(), (int)p.size() / 2); } }
        else if (cmd == "rule_on") r = rules_on(n, field(js, "on") == "1");
        else if (cmd == "rule_delete") r = rules_delete(n);
        else if (cmd == "rule_move") r = rules_move(n, atoi(field(js, "d").c_str()));
        if (r > 0) { cfg_save_if_dirty(); app_rules_now(); }   // what it changes shows now, not in up to 3 s
        static const char *const errs[] = { "", "bad", "full", "pro", "save" };
        post_state();
        char b[112]; snprintf(b, sizeof(b), "{\"type\":\"rule_done\",\"req\":\"%s\",\"err\":\"%s\",\"n\":%d}", req.c_str(), errs[r > 0 ? 0 : -r], r > 0 ? r : 0);
        post(b);
    }
    else if (cmd == "lcd_save" || cmd == "lcd_delete") {   // live LCD layouts (pro\lcdlive.cpp checks the format and Pro). Not in remote_allowed
        // lcd_save {n (0: new), kv: "key=value" lines}, lcd_delete {n}: lcd_done {req, err, n}
        std::string req = field(js, "req"); std::vector<std::string> part; std::vector<const char *> p;
        for (char &c : req) if (!isdigit((unsigned char)c)) c = '0';
        if (req.size() > 12) req.resize(12);
        int n = atoi(field(js, "n").c_str()), r = -1;
        if (cmd == "lcd_save") { if (kv_lines(field(js, "kv"), 40, part)) { for (const std::string &x : part) p.push_back(x.c_str()); r = lcd_save(n, p.data(), (int)p.size() / 2); } }
        else r = lcd_delete(n);
        if (r > 0) cfg_save_if_dirty();
        static const char *const errs[] = { "", "bad", "full", "pro", "save" };
        post_state();
        char b[112]; snprintf(b, sizeof(b), "{\"type\":\"lcd_done\",\"req\":\"%s\",\"err\":\"%s\",\"n\":%d}", req.c_str(), errs[r > 0 ? 0 : -r], r > 0 ? r : 0);
        post(b);
    }
    else if (cmd.compare(0, 6, "scene_") == 0 || cmd.compare(0, 6, "group_") == 0) {   // the constructor's scenes and layer groups (main.c checks them and Pro). Not in remote_allowed
        // scene_save / group_save {n (0: new), kv}, scene_delete / group_delete {n}, scene_move {n, d}: scene_done / group_done {req, err, n}
        std::string req = field(js, "req"); std::vector<std::string> part; std::vector<const char *> p;
        for (char &c : req) if (!isdigit((unsigned char)c)) c = '0';
        if (req.size() > 12) req.resize(12);
        bool scene = cmd[0] == 's'; const char *pre = scene ? "cscene." : "cgroup.";
        int n = atoi(field(js, "n").c_str()), r = -1;
        if (cmd == "scene_save" || cmd == "group_save") { if (kv_lines(field(js, "kv"), 19, part)) { for (const std::string &x : part) p.push_back(x.c_str()); r = comp_store_save(pre, n, p.data(), (int)p.size() / 2); } }
        else if (cmd == "scene_delete" || cmd == "group_delete") r = comp_store_delete(pre, n);
        else if (cmd == "scene_move") r = comp_store_move(n, atoi(field(js, "d").c_str()));
        static const char *const errs[] = { "", "bad", "full", "pro", "save" };
        post_state();
        char b[112]; snprintf(b, sizeof(b), "{\"type\":\"%s_done\",\"req\":\"%s\",\"err\":\"%s\",\"n\":%d}", scene ? "scene" : "group", req.c_str(), errs[r > 0 ? 0 : -r], r > 0 ? r : 0);
        post(b);
    }
    else if (cmd == "lcd_watch") lcd_watch();   // the layout editor is open: the values and the music for its preview (stops by itself)
    else if (cmd == "toggle") { app_toggle_device(field(js, "k").c_str()); post_status(); }
    else if (cmd == "power") { app_power(); post_status(); }
    else if (cmd == "timed_off") { app_timed_off(atoi(field(js, "min").c_str())); post_status(); }
    else if (cmd == "identify") app_identify(field(js, "zone").c_str());
    else if (cmd == "dev_test") { app_test(field(js, "zone").c_str()); post_status(); }
    else if (cmd == "calib") app_calib(field(js, "zone").c_str(), atoi(field(js, "mode").c_str()), atoi(field(js, "from").c_str()), atoi(field(js, "n").c_str()));
    else if (cmd == "ll_bind") { ll_bind(field(js, "mac").c_str()); post_status(); }   // not in remote_allowed: writes the pairing into the fans
    else if (cmd == "dev_retry") { ext_retry(); post_status(); }   // Retry now: every device not connected, the waits start over
    else if (cmd == "dev_check") { std::string id = field(js, "id"); ext_retry(); net_check_start(atoi(id.c_str()), cfg_get(("dev." + id).c_str(), "host", "")); post_status(); }
    else if (cmd == "pair") { std::string ip = field(js, "ip"); nano_pair_start_ip(ip.c_str()); post_status(); }
    else if (cmd == "preset") { app_preset_apply(atoi(field(js, "id").c_str())); post_state(); }
    else if (cmd == "preset_save") {
        // the preset window's values; "bri":"1" (older pages) keeps the current brightness
        std::string bri = field(js, "brightness");
        if (bri.empty() && field(js, "bri") == "1") bri = "cur";
        // "fxkv": the effect's settings as "key=value" lines, for a constructor's draft that isn't the live one
        std::string fxkv = field(js, "fxkv"); std::vector<std::string> part; std::vector<const char *> p;
        bool has = js.find("\"fxkv\":") != std::string::npos;
        if (has && !kv_lines(fxkv, 64, part)) { post_state(); return; }
        for (const std::string &x : part) p.push_back(x.c_str());
        if (has && !comp_tracks_ok(p.data(), (int)p.size() / 2)) { post_state(); return; }   // a draft's new keyframes: Pro
        int w = 0, id = app_preset_save(atoi(field(js, "id").c_str()), field(js, "name").c_str(), field(js, "effect").c_str(),
                                        field(js, "palette").c_str(), field(js, "speed").c_str(), bri.c_str(), field(js, "zones").c_str(),
                                        field(js, "fx") == "cur", p.data(), has ? (int)p.size() / 2 : -1, &w);
        if (id > 0 && field(js, "apply") == "1") app_preset_apply(id);   // shows what was just made
        post_state();
        post_preset_done(js, "save", id, w);
    }
    else if (cmd == "preset_delete") { app_preset_delete(atoi(field(js, "id").c_str())); post_state(); }
    else if (cmd == "preset_copy") {
        int w = 0, id = app_preset_copy(atoi(field(js, "id").c_str()), field(js, "name").c_str(), &w);
        post_state();
        post_preset_done(js, "copy", id, w);
    }
    else if (cmd == "profile") { app_profile_apply(atoi(field(js, "id").c_str())); post_state(); }
    else if (cmd == "profile_save") { app_profile_save(atoi(field(js, "id").c_str()), field(js, "name").c_str()); post_state(); }
    else if (cmd == "profile_app") { profile_app_pick(atoi(field(js, "id").c_str())); post_state(); }
    else if (cmd == "profile_delete") { app_profile_delete(atoi(field(js, "id").c_str())); post_state(); }
    else if (cmd == "profile_dup") { app_profile_dup(atoi(field(js, "id").c_str()), field(js, "name").c_str()); post_state(); }
    else if (cmd == "nano_forget") { nano_forget(atoi(field(js, "slot").c_str())); post_state(); }
    else if (cmd == "scan") { ext_scan(); orgb_check_start(); post_status(); }
    else if (cmd == "orgb_check") { orgb_check_start(); post_status(); }
    else if (cmd == "hw_scan") { hw_scan_start(); orgb_check_start(); post_status(); }
    else if (cmd == "cf_close") { conflicts_close(field(js, "id").c_str()); post_status(); }   // cf_close, cf_end: not in remote_allowed, they end programs on this PC
    else if (cmd == "cf_end") { conflicts_end(field(js, "id").c_str()); post_status(); }
    else if (cmd == "ai_setup") { ollama_setup(); post_status(); }
    // wallpapers: not in remote_allowed, this PC's desktop and folders
    else if (cmd == "wall_find" || cmd == "wall_more") { wall_find(js.c_str(), cmd == "wall_more"); post_status(); }
    else if (cmd == "wall_set") { wall_set(atoi(field(js, "k").c_str())); post_status(); }
    else if (cmd == "wall_restore") { wall_restore(); post_status(); }
    else if (cmd == "wall_dir") { wall_pick_dir(wnd); post_status(); }
    else if (cmd == "wall_dir_clear") { cfg_set_and_save("wall", "dir", ""); post_status(); }
    else if (cmd == "theme") title_bar(field(js, "v").c_str());
    else if (cmd == "orgb_setup") { orgbapp_setup(); post_status(); }
    else if (cmd == "pc_own") { app_pc_own(field(js, "v") == "1"); post_state(); }
    else if (cmd == "orgb_auto") { cfg_set_and_save("openrgb", "auto", field(js, "v") == "1" ? "1" : "0"); if (field(js, "v") == "1") orgb_check_start(); post_state(); }
    else if (cmd == "orgb_locate") {   // OpenRGB.exe somewhere else: picked once
        wchar_t file[MAX_PATH] = L"OpenRGB.exe";
        OPENFILENAMEW of = { sizeof(of) };
        of.hwndOwner = wnd; of.lpstrFilter = L"OpenRGB.exe\0OpenRGB.exe\0"; of.lpstrFile = file; of.nMaxFile = MAX_PATH;
        of.Flags = OFN_FILEMUSTEXIST | OFN_PATHMUSTEXIST | OFN_NOCHANGEDIR;
        const wchar_t *base = NULL;
        if (GetOpenFileNameW(&of) && (base = wcsrchr(file, L'\\')) && !_wcsicmp(base + 1, L"OpenRGB.exe")) {
            cfg_set_and_save("openrgb", "path", narrow(file).c_str());
            orgb_check_start();
        }
        post_state();
    }
    else if (cmd == "tryx_media") {   // the TRYX screen's own picture / GIF / video: a file on this PC, picked here only
        std::string sec = "dev." + field(js, "id");
        wchar_t file[MAX_PATH] = L"";
        OPENFILENAMEW of = { sizeof(of) };
        of.hwndOwner = wnd; of.lpstrFilter = L"*.png; *.jpg; *.gif; *.webp; *.bmp; *.mp4\0*.png;*.jpg;*.jpeg;*.gif;*.webp;*.bmp;*.mp4\0"; of.lpstrFile = file; of.nMaxFile = MAX_PATH;
        of.Flags = OFN_FILEMUSTEXIST | OFN_PATHMUSTEXIST | OFN_NOCHANGEDIR;
        if (!_stricmp(cfg_get(sec.c_str(), "kind", ""), "tryx") && GetOpenFileNameW(&of)) {
            cfg_set(sec.c_str(), "media", narrow(file).c_str());
            cfg_set(sec.c_str(), "media_at", std::to_string(GetTickCount()).c_str());   // the same file picked again is sent again
            app_set(sec.c_str(), "theme", "-1");
        }
        post_state();
    }
    else if (cmd == "file_pick") {   // the screen builder's picture or video; not in remote_allowed: this PC's files
        std::string req = field(js, "req");
        req.erase(std::remove_if(req.begin(), req.end(), [](char c) { return !isalnum((unsigned char)c); }), req.end());
        const char *err = pick_file(req, field(js, "kind") == "picture");
        if (err) post(("{\"type\":\"file_picked\",\"req\":\"" + req + "\",\"err\":\"" + err + "\"}").c_str());   // NULL: the file itself went
    }
    else if (cmd == "tryx_build") {   // the screen builder's result: a jpg or mp4 made on the page, kept as %APPDATA%\haku-control\tryx-<N>.<ext>;
        // for a Corsair LCD an hlcd pack (drv_corsairlcd.c), kept as corsairlcd-<N>.hlcd
        std::string id = field(js, "id"), ext = field(js, "ext"), sec = "dev." + id, data = field(js, "data"), req = field(js, "req");
        const char *kind = cfg_get(sec.c_str(), "kind", "");
        bool lcd = !_stricmp(kind, "corsairlcd");
        DWORD n = 0; std::vector<BYTE> buf; int err = TS_OPEN; const char *why = "bad";
        req.erase(std::remove_if(req.begin(), req.end(), [](char c) { return !isalnum((unsigned char)c); }), req.end());
        if (req.size() > 16) req.resize(16);
        if (!id.empty() && id.size() < 6 && id.find_first_not_of("0123456789") == std::string::npos && (lcd ? ext == "hlcd" : (ext == "jpg" || ext == "mp4") && !_stricmp(kind, "tryx")) && data.size() <= (16u << 20) / 3 * 4 + 4 &&
            CryptStringToBinaryA(data.c_str(), (DWORD)data.size(), CRYPT_STRING_BASE64, NULL, &n, NULL, NULL) && n >= 12 && n <= 16u << 20) {
            buf.resize(n);
            wchar_t path[MAX_PATH];
            ExpandEnvironmentStringsW((L"%APPDATA%\\" APP_ID L"\\" + std::wstring(lcd ? L"corsairlcd-" : L"tryx-") + widen(id.c_str()) + L"." + widen(ext.c_str())).c_str(), path, MAX_PATH);
            // what it says it is: a JPEG starts FF D8 FF, an mp4 has "ftyp" at 4, a pack "HKLCD1" (the driver checks it whole)
            if (CryptStringToBinaryA(data.c_str(), (DWORD)data.size(), CRYPT_STRING_BASE64, buf.data(), &n, NULL, NULL) &&
                (lcd ? !memcmp(buf.data(), "HKLCD1\0\0", 8) : ext == "jpg" ? buf[0] == 0xFF && buf[1] == 0xD8 && buf[2] == 0xFF : !memcmp(buf.data() + 4, "ftyp", 4))) {
                err = tryx_save(path, buf.data(), n);   // a failed save keeps the old file, and the settings still point at it
                why = err == TS_OPEN ? "open" : err == TS_WRITE ? "write" : "replace";
            }
            if (!err) {
                cfg_set(sec.c_str(), "media", narrow(path).c_str());
                cfg_set(sec.c_str(), "media_at", std::to_string(GetTickCount()).c_str());
                if (!lcd) app_set(sec.c_str(), "theme", "-1");
            }
        }
        if (err) logf_("%s: the builder's file was not saved (%s, %s, %u bytes)", lcd ? "corsairlcd" : "tryx", why, ext.c_str(), (unsigned)n);
        post_state();
        // the answer to this one request: saved on this PC (the screen's upload then shows on the device card), or why not
        post(("{\"type\":\"tryx_built\",\"req\":\"" + req + "\",\"ok\":" + (err ? "0" : "1") + ",\"err\":\"" + (err ? why : "") + "\"}").c_str());
    }
    else if (cmd == "ai_on_demand") { ollama_set_on_demand(field(js, "v") == "1"); post_state(); }
    else if (cmd == "dev_add") {
        ext_add(field(js, "kind").c_str(), field(js, "host").c_str(), atoi(field(js, "sub").c_str()),
                field(js, "name").c_str(), atoi(field(js, "leds").c_str()));
        post_state();
    }
    else if (cmd == "dev_remove") { ext_remove(atoi(field(js, "id").c_str())); post_state(); }
    else if (cmd == "orgb_split") { ext_orgb_split(atoi(field(js, "id").c_str()), field(js, "on") == "1"); post_state(); }
    else if (cmd == "remote_pin") { remote_new_pin(); post_status(); }
    else if (cmd == "remote_forget") { remote_forget(); post_status(); }
    else if (cmd == "autostart") { app_autostart(atoi(field(js, "v").c_str())); post_state(); }
    else if (cmd == "open") app_open(field(js, "what").c_str());
    else if (cmd == "update_check") update_check_now();
    else if (cmd == "backup_save") { backup_save(wnd); post_status(); }
    else if (cmd == "backup_load") { backup_load(wnd); post_state(); }
    else if (cmd == "pro_key") { pro_set_key(field(js, "key").c_str()); post_status(); }
    else if (cmd == "ref_join") { pro_ref_join(); post_status(); }   // "Get my invite link": this window only, not the phone
    else if (cmd == "diag") { diag_save(); post_status(); }
    else if (cmd == "save_retry") {   // Home's "Save again" and a preset's Retry after a failed write: the same settings, nothing made again
        if (cfg_unsaved()) logf_(cfg_save_if_dirty() ? "settings: written on Retry" : "settings: Retry failed, the changes are still only in memory");
        post_status();
    }
    else if (cmd == "report_seen") diag_fixed_seen(field(js, "id").c_str());
    else if (cmd == "report") { diag_report(field(js, "text").c_str(), field(js, "contact").c_str(), field(js, "install").c_str(), field(js, "attach") != "0"); post_status(); }
    else if (cmd == "update_install") { update_install(); post_status(); }
    else if (cmd == "govee_login") {   // PC window only, like aidot_login
        std::string key = field(js, "key");
        accounts_govee_login(key.c_str());
        SecureZeroMemory(&key[0], key.size());
        post_status();
    }
    else if (cmd == "tuya_login") {   // PC window only, like aidot_login
        std::string sec = field(js, "secret");
        accounts_tuya_login(field(js, "region").c_str(), field(js, "id").c_str(), sec.c_str());
        SecureZeroMemory(&sec[0], sec.size());
        post_status();
    }
    else if (cmd == "aidot_login") {   // PC window only (not in the phone's list): the password stays on this PC
        std::string pw = field(js, "password");
        accounts_aidot_login(field(js, "country").c_str(), field(js, "email").c_str(), pw.c_str());
        SecureZeroMemory(&pw[0], pw.size());
        post_status();
    }
    else if (cmd == "mood") { mood_request(field(js, "text").c_str(), field(js, "again") == "1"); post_status(); }
    else if (cmd == "quit") app_quit();
    else if (cmd == "close") DestroyWindow(wnd);
}

static void fit(void) {
    if (!ctrl) return;
    RECT r; GetClientRect(wnd, &r);
    ctrl->put_Bounds(r);
}

static void create_webview(void) {
    wchar_t data[MAX_PATH];
    ExpandEnvironmentStringsW(L"%LOCALAPPDATA%\\" APP_ID L"\\WebView2", data, MAX_PATH);
    SHCreateDirectoryExW(NULL, data, NULL);

    HRESULT hr = CreateCoreWebView2EnvironmentWithOptions(NULL, data, NULL,
        Callback<ICoreWebView2CreateCoreWebView2EnvironmentCompletedHandler>([](HRESULT res, ICoreWebView2Environment *e) -> HRESULT {
            if (FAILED(res) || !e || !wnd) { logf_("ui: WebView2 environment failed 0x%08lx", res); return S_OK; }
            env = e;
            return env->CreateCoreWebView2Controller(wnd, Callback<ICoreWebView2CreateCoreWebView2ControllerCompletedHandler>(
                [](HRESULT res, ICoreWebView2Controller *c) -> HRESULT {
                    if (FAILED(res) || !c || !wnd) { logf_("ui: WebView2 controller failed 0x%08lx", res); return S_OK; }
                    ctrl = c;
                    ctrl->get_CoreWebView2(&web);

                    ComPtr<ICoreWebView2Controller2> c2;
                    if (SUCCEEDED(ctrl.As(&c2))) {
                        COREWEBVIEW2_COLOR bg = { 255, GetRValue(BG), GetGValue(BG), GetBValue(BG) };
                        c2->put_DefaultBackgroundColor(bg);
                    }
                    ComPtr<ICoreWebView2Settings> s;
                    web->get_Settings(&s);
                    int dev = cfg_geti("ui", "devtools", 0);
                    s->put_AreDevToolsEnabled(dev);
                    s->put_AreDefaultContextMenusEnabled(dev);
                    s->put_IsStatusBarEnabled(FALSE);
                    s->put_IsZoomControlEnabled(FALSE);
                    ComPtr<ICoreWebView2Settings3> s3;
                    if (SUCCEEDED(s.As(&s3))) s3->put_AreBrowserAcceleratorKeysEnabled(dev);

                    wchar_t dir[MAX_PATH];
                    GetModuleFileNameW(NULL, dir, MAX_PATH);
                    wchar_t *sl = wcsrchr(dir, L'\\'); if (sl) sl[1] = 0;
                    wcscat_s(dir, MAX_PATH, L"ui");
                    ComPtr<ICoreWebView2_3> w3;
                    if (SUCCEEDED(web.As(&w3)))
                        w3->SetVirtualHostNameToFolderMapping(L"haku-control.ui", dir, COREWEBVIEW2_HOST_RESOURCE_ACCESS_KIND_DENY_CORS);
                    wchar_t walls[MAX_PATH];   // the wallpaper finder's thumbnails (pro/wallpaper.cpp)
                    app_data_path(L"walls", walls); CreateDirectoryW(walls, NULL);
                    if (w3) w3->SetVirtualHostNameToFolderMapping(L"haku-walls.ui", walls, COREWEBVIEW2_HOST_RESOURCE_ACCESS_KIND_DENY_CORS);

                    EventRegistrationToken tok;
                    web->add_WebMessageReceived(Callback<ICoreWebView2WebMessageReceivedEventHandler>(
                        [](ICoreWebView2 *, ICoreWebView2WebMessageReceivedEventArgs *a) -> HRESULT {
                            LPWSTR m = NULL;
                            if (SUCCEEDED(a->TryGetWebMessageAsString(&m)) && m) { on_message(narrow(m)); CoTaskMemFree(m); }
                            return S_OK;
                        }).Get(), &tok);
                    // links open in the normal browser, never inside the window
                    web->add_NewWindowRequested(Callback<ICoreWebView2NewWindowRequestedEventHandler>(
                        [](ICoreWebView2 *, ICoreWebView2NewWindowRequestedEventArgs *a) -> HRESULT {
                            a->put_Handled(TRUE);
                            return S_OK;
                        }).Get(), &tok);

                    fit();
                    web->Navigate(L"https://haku-control.ui/index.html");
                    return S_OK;
                }).Get());
        }).Get());
    if (FAILED(hr)) {
        logf_("ui: WebView2 runtime not available 0x%08lx", hr);
        MessageBoxW(wnd, TR(L"Microsoft Edge WebView2 Runtime is missing, so the window cannot open.", L"Не найден Microsoft Edge WebView2 Runtime — окно не может открыться.", L"Microsoft Edge WebView2 Runtime est absent, la fenêtre ne peut pas s'ouvrir."), L"haku control", MB_ICONERROR);
        DestroyWindow(wnd);
    }
}

static LRESULT CALLBACK proc(HWND h, UINT msg, WPARAM wp, LPARAM lp) {
    switch (msg) {
    case WM_SIZE:
        // minimised, the page is hidden: WebView2 stops drawing and throttles its timers
        if (ctrl) ctrl->put_IsVisible(wp != SIZE_MINIMIZED);
        if (page_ready && seen == (wp == SIZE_MINIMIZED)) { set_seen(!seen); if (seen) post_status(); }
        fit(); return 0;
    case WM_ACTIVATE: if (LOWORD(wp) != WA_INACTIVE && !IsIconic(h)) set_seen(true); break;
    case WM_GETMINMAXINFO: {
        MINMAXINFO *mm = (MINMAXINFO *)lp;
        UINT dpi = GetDpiForWindow(h);
        mm->ptMinTrackSize.x = MulDiv(980, dpi, 96);
        mm->ptMinTrackSize.y = MulDiv(660, dpi, 96);
        return 0;
    }
    case WM_SETFOCUS: if (ctrl) ctrl->MoveFocus(COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC); return 0;
    case WM_TIMER:
        if (wp == SHOW_TIMER) { KillTimer(h, SHOW_TIMER); unseen(FALSE); return 0; }
        if (!page_ready) return 0;
        if (wp == FRAME_TIMER) {   // 20 a second, 2.5 for the glow alone, none out of sight
            static unsigned n;
            if (!seen || ++n % (live_view ? 1 : 8)) return 0;
            post_frame();
        }
        if (wp == STATUS_TIMER && !IsIconic(h)) {
            static int hid;   // covered for 3 s: not for a window dragged across, nor while it is still unseen
            hid = in_sight(h) ? 0 : hid + 1;
            if (!hid || hid >= 3) set_seen(!hid);
            post_status();
        }
        return 0;
    case WM_UI_REFRESH: if (wp) send_state(); else post_status(); return 0;
    case WM_SETTINGCHANGE:
        // light / dark taskbar switched: the taskbar button gets the matching mark
        if (lp && !wcscmp((const wchar_t *)lp, L"ImmersiveColorSet")) SendMessageW(h, WM_SETICON, ICON_BIG, (LPARAM)app_icon(1));
        return 0;
    case WM_ERASEBKGND: {
        RECT r; GetClientRect(h, &r);
        HBRUSH b = CreateSolidBrush(BG); FillRect((HDC)wp, &r, b); DeleteObject(b);
        return 1;
    }
    case WM_CLOSE: DestroyWindow(h); return 0;
    case WM_DESTROY:
        KillTimer(h, FRAME_TIMER); KillTimer(h, STATUS_TIMER); KillTimer(h, SHOW_TIMER);
        cfg_save_if_dirty();
        page_ready = false;
        if (ctrl) ctrl->Close();
        web.Reset(); ctrl.Reset(); env.Reset();
        wnd = NULL;
        return 0;
    }
    return DefWindowProcW(h, msg, wp, lp);
}

static void bring_to_front(void) {
    if (IsIconic(wnd)) ShowWindow(wnd, SW_RESTORE);
    SetWindowPos(wnd, HWND_TOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE);
    SetWindowPos(wnd, HWND_NOTOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE);
    SetForegroundWindow(wnd);
}

// Commands from a phone (remote.c) or Home Assistant (mqtt.c), marshalled to this thread: same handling as the
// page's, then the open window (if any) is brought up to date. Checked here, with on_message's own reader, so a
// body that reads one way to the sender's parser and another way here cannot slip past.
static bool remote_allowed(const std::string &js) {
    static const char *const ok[] = { "effect", "brightness", "set", "toggle", "power", "timed_off", "identify", "pair", "scan", "dev_add", "dev_remove", "mood", "preset",
                                      "preset_save", "preset_delete", "orgb_check", "hw_scan", "profile", "profile_save", "profile_delete", "profile_dup", "pc_own", "calib", "dev_check",
#ifdef HAKU_DEV   // test builds (loopback only by default): the rest can be driven from a browser for tests
                                      "aidot_login", "tuya_login", "govee_login", "diag", "update_check", "update_install", "ai_setup", "ai_on_demand",
                                      "orgb_setup", "orgb_auto", "pro_key", "backup_save", "backup_load", "report",
#endif
    };
    std::string cmd = field(js, "cmd");
    bool found = false;
    for (const char *c : ok) if (cmd == c) found = true;
    if (!found) return false;
    // calibration lights one known zone for a short while; the check reaches only a device already saved here
    if (cmd == "dev_check") { std::string id = field(js, "id"); return !id.empty() && id.size() < 6 && id.find_first_not_of("0123456789") == std::string::npos; }
    // a copy of a saved profile: a number in range and a short name of printable text (the page sends 40 letters at most)
    if (cmd == "profile_dup") {
        std::string id = field(js, "id"), nm = field(js, "name");
        if (id.empty() || id.size() > 2 || id.find_first_not_of("0123456789") != std::string::npos) return false;
        int n = atoi(id.c_str());
        if (n < 1 || n > PROFILE_MAX || nm.empty() || nm.size() > 160) return false;
        for (char c : nm) if ((unsigned char)c < 0x20 || c == 0x7f) return false;
        return true;
    }
    if (cmd == "calib") {
        std::string m = field(js, "mode"), z = field(js, "zone");
        if (m.size() != 1 || m[0] < '0' || m[0] > '3' || z.size() > 60) return false;
        for (const char *k : { "from", "n" }) { std::string v = field(js, k); if (v.size() > 3) return false; for (char c : v) if (!isdigit((unsigned char)c)) return false; }
        for (char c : z) if (!isalnum((unsigned char)c) && c != '.' && c != '_' && c != '-') return false;
        return true;
    }
    if (cmd != "set") return true;
    // settings that start programs, hold this PC's own access or drive its fans stay with the PC window
    std::string s = field(js, "s"), k = field(js, "k");
    // plain names only: a space, "=" or "]" would write a different ini line than the one checked
    for (char c : s + k) if (!isalnum((unsigned char)c) && c != '.' && c != '_' && c != '-') return false;
    for (char &c : s) c = (char)tolower((unsigned char)c);
    for (char &c : k) c = (char)tolower((unsigned char)c);
    return !s.empty() && !k.empty() && s != "remote" && s != "mqtt" && s != "discord" && s != "fans" && s != "link" && s != "conflicts" && s != "pro" &&   // pro: the licence
           !cfg_pc_only(s.c_str(), k.c_str()) &&
           !(!_strnicmp(s.c_str(), "dev.", 4) && !_strnicmp(k.c_str(), "media", 5));   // a file on this PC for the TRYX screen
}

extern "C" int ui_dispatch(const char *json) {
    if (!remote_allowed(json)) { logf_("remote: command refused"); return 0; }
    on_message(json);
    send_state();
    return 1;
}

extern "C" void ui_open(HINSTANCE inst) {
    if (wnd) { bring_to_front(); return; }
    static bool registered;
    if (!registered) {
        CoInitializeEx(NULL, COINIT_APARTMENTTHREADED);
        WNDCLASSW wc = {};
        wc.lpfnWndProc = proc; wc.hInstance = inst; wc.lpszClassName = L"haku_control_ui";
        wc.hCursor = LoadCursorW(NULL, IDC_ARROW);
        wc.hIcon = app_icon(1);
        RegisterClassW(&wc);
        registered = true;
    }
    UINT dpi = GetDpiForSystem();
    int w = MulDiv(1200, dpi, 96), hgt = MulDiv(790, dpi, 96);
    RECT wa; SystemParametersInfoW(SPI_GETWORKAREA, 0, &wa, 0);
    if (w > wa.right - wa.left) w = wa.right - wa.left;
    if (hgt > wa.bottom - wa.top) hgt = wa.bottom - wa.top;
    wnd = CreateWindowExW(0, L"haku_control_ui", L"haku control", WS_OVERLAPPEDWINDOW,
                          wa.left + (wa.right - wa.left - w) / 2, wa.top + (wa.bottom - wa.top - hgt) / 2, w, hgt,
                          NULL, NULL, inst, NULL);
    title_bar(cfg_get("general", "theme", "dark"));
    SendMessageW(wnd, WM_SETICON, ICON_SMALL, (LPARAM)app_icon(0));
    SendMessageW(wnd, WM_SETICON, ICON_BIG, (LPARAM)app_icon(1));
    unseen(TRUE);
    ShowWindow(wnd, SW_SHOW);
    bring_to_front();
    create_webview();
    SetTimer(wnd, FRAME_TIMER, 50, NULL);
    SetTimer(wnd, STATUS_TIMER, 1000, NULL);
    SetTimer(wnd, SHOW_TIMER, 2500, NULL);
}

extern "C" void ui_open_at(HINSTANCE inst, const char *to) {
    go_to = to;
    ui_open(inst);
    if (page_ready) post_go();
}
extern "C" void ui_open_help(HINSTANCE inst) { ui_open_at(inst, "help"); }

extern "C" void ui_refresh(void) { if (wnd) PostMessageW(wnd, WM_UI_REFRESH, 0, 0); tray_refresh(); }
extern "C" void ui_refresh_state(void) { InterlockedIncrement(&g_state_rev); if (wnd) PostMessageW(wnd, WM_UI_REFRESH, 1, 0); tray_refresh(); }

extern "C" int ui_is_dialog_message(MSG *m) { (void)m; return 0; }

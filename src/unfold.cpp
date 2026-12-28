// SPDX-License-Identifier: GPL-3.0-only
// The settings window's first opening after haku starts: a thin line in the effect's colours grows from the middle of
// where the window will be, waits there until the page has drawn itself, then parts up and down with the window between.
// Only the line is on the desktop until then. The real window is cloaked (it draws, unseen) and Windows shows its live
// picture (a DWM thumbnail) in a see-through window of the same size; whatever fails, the real one is just shown.
extern "C" {
#include "common.h"
}
#include <dwmapi.h>
#include <process.h>
#include <math.h>

#define LINE_MS  380.0    // the line, from the middle to the sides
#define FROM_MS  300.0    // it parts at the earliest
#define OPEN_MS  940.0    // from the line to the whole window
#define WAIT_MS 3000.0    // a page that does not come: open anyway

static HWND win;
static rgbf col[3];
static volatile LONG page_shown, running, clicked;

static void cloak(HWND w, BOOL on) {
    DwmSetWindowAttribute(w, 3 /* DWMWA_TRANSITIONS_FORCEDISABLED */, &on, sizeof(on));
    DwmSetWindowAttribute(w, 13 /* DWMWA_CLOAK */, &on, sizeof(on));
}

static LRESULT CALLBACK proc(HWND h, UINT msg, WPARAM wp, LPARAM lp) {
    if (msg == WM_LBUTTONDOWN) InterlockedExchange(&clicked, 1);   // a click opens it at once
    if (msg == WM_MOUSEACTIVATE) return MA_NOACTIVATE;
    return DefWindowProcW(h, msg, wp, lp);
}

// the line's picture, w x h, its three colours from left to right
static HBITMAP line_bmp(HDC dc, int w, int h) {
    BITMAPINFO bi = {}; bi.bmiHeader = { sizeof(BITMAPINFOHEADER), w, -h, 1, 32, BI_RGB };
    DWORD *px = NULL;
    HBITMAP b = CreateDIBSection(dc, &bi, DIB_RGB_COLORS, (void **)&px, NULL, 0);
    if (!b) return NULL;
    for (int x = 0; x < w; x++) {
        float p = w > 1 ? 2.0f * x / (w - 1) : 0; int i = p < 1 ? 0 : 1; p -= i;
        const rgbf &a = col[i], &c = col[i + 1];
        DWORD v = 0xFF000000u | (DWORD)((a.r + (c.r - a.r) * p) * 255) << 16 | (DWORD)((a.g + (c.g - a.g) * p) * 255) << 8 | (DWORD)((a.b + (c.b - a.b) * p) * 255);
        for (int y = 0; y < h; y++) px[y * w + x] = v;
    }
    return b;
}

// the effect's colours made bright, the dark ones left out: the first, the middle and the last
static void colours(void) {
    rgbf p[MAX_PALETTE]; int n = 0, k = 0;
    for (int i = 0; i < 20 && !(n = app_cur_palette(p, MAX_PALETTE)); i++) Sleep(10);   // haku itself may still be starting
    for (int i = 0; i < n; i++) {
        float m = p[i].r > p[i].g ? p[i].r : p[i].g; if (p[i].b > m) m = p[i].b;
        if (m > .35f) { p[k] = p[i]; p[k].r /= m; p[k].g /= m; p[k].b /= m; k++; }
    }
    if (!k) { p[0].r = p[0].g = p[0].b = 1; k = 1; }
    col[0] = p[0]; col[1] = p[k / 2]; col[2] = p[k - 1];
}

static double clamp01(double x) { return x < 0 ? 0 : x > 1 ? 1 : x; }

static unsigned __stdcall run(void *) {
    HWND w = win, host = NULL, ln[2] = {};
    HTHUMBNAIL th = NULL; HDC dc = NULL; HBITMAP bmp = NULL; HGDIOBJ old = NULL;
    HINSTANCE inst = GetModuleHandleW(NULL);
    RECT r = {}, wr = {}; SIZE sz = {};
    WNDCLASSW wc = {}; wc.lpfnWndProc = proc; wc.hInstance = inst; wc.lpszClassName = L"haku_control_unfold"; wc.hCursor = LoadCursorW(NULL, IDC_ARROW);
    RegisterClassW(&wc);
    const DWORD ex = WS_EX_TOPMOST | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE;
    LARGE_INTEGER hz, t0, now; QueryPerformanceFrequency(&hz);
    int W, H, thick, ox, oy; double open = -1; const char *why = NULL;

    // what is seen of the window, without its invisible resize borders; not inside the window's own rectangle: the
    // two are in different scales (Windows' scaling changed since sign-in), leave it
    if (FAILED(DwmGetWindowAttribute(w, DWMWA_EXTENDED_FRAME_BOUNDS, &r, sizeof(r))) || !GetWindowRect(w, &wr) ||
        r.left < wr.left || r.top < wr.top || r.right > wr.right || r.bottom > wr.bottom || r.right <= r.left || r.bottom <= r.top) { why = "bounds"; goto done; }
    W = r.right - r.left; H = r.bottom - r.top; thick = MulDiv(2, GetDpiForWindow(w), 96);
    host = CreateWindowExW(ex | WS_EX_NOREDIRECTIONBITMAP, wc.lpszClassName, L"", WS_POPUP, r.left, r.top, W, H, NULL, NULL, inst, NULL);
    for (HWND &l : ln) l = CreateWindowExW(ex | WS_EX_LAYERED | WS_EX_TRANSPARENT, wc.lpszClassName, L"", WS_POPUP, r.left, r.top, 1, 1, NULL, NULL, inst, NULL);
    colours();
    dc = CreateCompatibleDC(NULL); bmp = dc ? line_bmp(dc, W, thick) : NULL;
    if (!host || !ln[0] || !ln[1] || !bmp) { why = "windows"; goto done; }
    old = SelectObject(dc, bmp);
    if (FAILED(DwmRegisterThumbnail(host, w, &th)) || FAILED(DwmQueryThumbnailSourceSize(th, &sz)) || sz.cx < W || sz.cy < H) { why = "picture"; goto done; }
    ox = r.left - wr.left; oy = r.top - wr.top;   // the picture is counted from the invisible border, though its size leaves it out
    ShowWindow(host, SW_SHOWNOACTIVATE);
    for (HWND l : ln) ShowWindow(l, SW_SHOWNOACTIVATE);

    QueryPerformanceCounter(&t0);
    for (;;) {
        MSG m; while (PeekMessageW(&m, NULL, 0, 0, PM_REMOVE)) DispatchMessageW(&m);
        if (!IsWindow(w)) goto done;
        QueryPerformanceCounter(&now);
        double ms = (now.QuadPart - t0.QuadPart) * 1000.0 / hz.QuadPart, g = 1 - pow(1 - clamp01(ms / LINE_MS), 3);
        if (open < 0 && ((page_shown && ms >= FROM_MS) || ms > WAIT_MS)) open = ms;
        double x = open < 0 ? 0 : clamp01((ms - open) / OPEN_MS), o = x < .5 ? 8 * x * x * x * x : 1 - pow(2 - 2 * x, 4) / 2;
        if (o >= 1 || (clicked && open >= 0)) break;
        int mid = H / 2, y = (int)(o * mid + .5), lw = (int)(g * W + .5);
        if (y > 0) {
            DWM_THUMBNAIL_PROPERTIES p = {};
            p.dwFlags = DWM_TNP_RECTDESTINATION | DWM_TNP_RECTSOURCE | DWM_TNP_VISIBLE; p.fVisible = TRUE;
            p.rcDestination = { 0, mid - y, W, mid + y }; p.rcSource = { ox, oy + mid - y, ox + W, oy + mid + y };
            if (FAILED(DwmUpdateThumbnailProperties(th, &p))) { why = "picture"; goto done; }
        }
        for (int i = 0; i < 2; i++) {
            POINT at = { r.left + (W - lw) / 2, r.top + mid + (i ? y : -y) - thick / 2 }, from = { (W - lw) / 2, 0 };
            SIZE s = { lw > 0 ? lw : 1, thick };
            BLENDFUNCTION bf = { AC_SRC_OVER, 0, (BYTE)(255 * (1 - clamp01((o - .35) / .65))), AC_SRC_ALPHA };
            UpdateLayeredWindow(ln[i], NULL, &at, &s, dc, &from, 0, &bf, ULW_ALPHA);
        }
        if (FAILED(DwmFlush())) Sleep(15);
    }
done:
    if (why) logf_("ui: opened without its animation (%s)", why);
    if (IsWindow(w)) { cloak(w, FALSE); DwmFlush(); DwmFlush(); }   // the real one is there before its picture goes
    if (th) DwmUnregisterThumbnail(th);
    for (HWND l : ln) if (l) DestroyWindow(l);
    if (host) DestroyWindow(host);
    if (old) SelectObject(dc, old);
    if (bmp) DeleteObject(bmp);
    if (dc) DeleteDC(dc);
    InterlockedExchange(&running, 0);
    return 0;
}

// Before the window is first shown. Only the first time, and not with animations off
extern "C" void unfold_begin(HWND w) {
    static bool done;
    if (done) return;
    done = true;
    const char *mo = cfg_get("general", "ui_motion", "sys");
    BOOL on = TRUE; SystemParametersInfoW(SPI_GETCLIENTAREAANIMATION, 0, &on, 0);
    if (!strcmp(mo, "0") || (strcmp(mo, "1") && !on)) return;
    win = w; running = 1;
    cloak(w, TRUE);
    HANDLE h = (HANDLE)_beginthreadex(NULL, 0, run, NULL, 0, NULL);
    if (h) CloseHandle(h); else { running = 0; cloak(w, FALSE); }
}

extern "C" void unfold_page(void) { InterlockedExchange(&page_shown, 1); }   // the page has drawn itself

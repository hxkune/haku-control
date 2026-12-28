// SPDX-License-Identifier: GPL-3.0-only
// haku-control-open.exe: what the Start menu shortcut runs. It needs no admin rights, so opening the window
// never shows a UAC prompt (openapp.h).
#define WIN32_LEAN_AND_MEAN
#include "openapp.h"

int WINAPI wWinMain(HINSTANCE inst, HINSTANCE prev, PWSTR cmd, int show) {
    (void)inst; (void)prev; (void)cmd; (void)show;
    wchar_t exe[MAX_PATH]; GetModuleFileNameW(NULL, exe, MAX_PATH);
    wchar_t *s = wcsrchr(exe, L'\\'); if (s) wcscpy_s(s + 1, MAX_PATH - (s + 1 - exe), L"haku-control.exe");
    if (!open_app(exe))
        MessageBoxW(NULL, L"haku control could not be started. Reinstall it, or start it from the install folder.",
                    L"haku control", MB_ICONWARNING);
    return 0;
}

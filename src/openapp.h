// SPDX-License-Identifier: GPL-3.0-only
// Opens haku control from a process without admin rights, with no UAC prompt where that is possible: a running one is
// asked to show its window; else the installer's task haku-control-open starts it (a task may start with admin rights
// without a prompt). For the Start menu's haku-control-open.exe and for haku-control.exe itself, which is what a
// taskbar pin or a shortcut made by hand starts. exe: the full path of haku-control.exe next to the caller.
#pragma once
#include <windows.h>
#include <shellapi.h>
#include <wchar.h>

static inline int open_app(const wchar_t *exe) {
    HWND h = FindWindowW(L"haku-control", L"haku-control");
    if (!h) {
        wchar_t inst[MAX_PATH]; ExpandEnvironmentStringsW(L"%ProgramFiles%\\haku-control\\haku-control.exe", inst, MAX_PATH);
        SHELLEXECUTEINFOW si = { sizeof(si) }; DWORD code = 1;
        si.fMask = SEE_MASK_NOCLOSEPROCESS; si.nShow = SW_HIDE;
        si.lpFile = L"schtasks.exe"; si.lpParameters = L"/Run /TN haku-control-open";
        // the task starts the installed one: a copy unpacked elsewhere starts itself
        if (!_wcsicmp(exe, inst) && ShellExecuteExW(&si) && si.hProcess) {
            if (!WaitForSingleObject(si.hProcess, 5000)) GetExitCodeProcess(si.hProcess, &code);
            CloseHandle(si.hProcess);
        }
        for (int i = 0; !code && i < 40 && !(h = FindWindowW(L"haku-control", L"haku-control")); i++) Sleep(100);
        // no such task, or it gave no admin rights: Windows asks for them. It opens its window itself
        if (!h) return (INT_PTR)ShellExecuteW(NULL, L"runas", exe, L"--settings", NULL, SW_SHOWNORMAL) > 32 || GetLastError() == ERROR_CANCELLED;
        Sleep(300);   // let it finish starting
    }
    AllowSetForegroundWindow(ASFW_ANY);
    PostMessageW(h, RegisterWindowMessageW(L"haku_control_show"), 0, 0);
    return 1;
}

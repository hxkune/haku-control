@echo off
rem Builds haku control with MSVC (Visual Studio 2019 or newer, "Desktop development with C++").
rem   build.cmd       release build into .\bin
rem   build.cmd dev   test build into .\bin-dev: own settings folder (%APPDATA%\haku-control-dev), runs without
rem                   admin rights and never touches the motherboard / memory, so it can run next to the real app.
rem Run from a plain cmd; the VS environment is found with vswhere.
setlocal
cd /d "%~dp0"
set "OUT=bin" & set "OBJ=obj" & set "DEFS=" & set "UAC=requireAdministrator"
if /i "%~1"=="dev" set "OUT=bin-dev" & set "OBJ=obj-dev" & set "DEFS=/DHAKU_DEV" & set "UAC=asInvoker"
rem release builds from CI know their GitHub repo ("owner/name") and check it for new versions
if defined HAKU_REPO if not defined DEFS set "DEFS=/DHAKU_REPO=\"%HAKU_REPO%\""
if defined VCINSTALLDIR goto have_vs
rem on PATH: a quoted path with "(x86)" breaks for /f, and vcvars64.bat of VS 2019 calls vswhere.exe by name
set "PATH=%PATH%;%ProgramFiles(x86)%\Microsoft Visual Studio\Installer"
for /f "delims=" %%i in ('vswhere.exe -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath 2^>nul') do set "VSDIR=%%i"
rem fallback: standard install folders (vswhere does not list every Build Tools install)
if not defined VSDIR for %%y in (2022 2019) do for %%e in (BuildTools Community Professional Enterprise) do (
  if not defined VSDIR if exist "%ProgramFiles%\Microsoft Visual Studio\%%y\%%e\VC\Auxiliary\Build\vcvars64.bat" set "VSDIR=%ProgramFiles%\Microsoft Visual Studio\%%y\%%e"
  if not defined VSDIR if exist "%ProgramFiles(x86)%\Microsoft Visual Studio\%%y\%%e\VC\Auxiliary\Build\vcvars64.bat" set "VSDIR=%ProgramFiles(x86)%\Microsoft Visual Studio\%%y\%%e"
)
if not defined VSDIR echo Visual Studio with the C++ tools not found& exit /b 1
call "%VSDIR%\VC\Auxiliary\Build\vcvars64.bat" >nul || exit /b 1
:have_vs
rem C++/WinRT (hotspot helper): C++20 coroutines; the old Windows SDK next to VS 2019 only has the pre-C++20 ones
set "WINRT_STD=/std:c++20"
if "%VisualStudioVersion%"=="16.0" set "WINRT_STD=/std:c++17"
if /i "%~1"=="setup" goto setup
rem haku Pro: with pro\ (the private repository) next to src\ the paid build is made, with the lights on the network,
rem phone control and the licence; else (or with HAKU_FREE=1) the open one, src\pro_free.c in their place
set "PRO_SRC=src\pro_free.c" & set "PRO_DEF="
if not defined HAKU_FREE if exist pro\license.c set "PRO_SRC=pro\license.c pro\referral.c pro\rules.c pro\lcdlive.cpp pro\mqtt.c pro\dev_nanoleaf.c pro\dev_aidot.c pro\accounts.c pro\remote.c pro\voice.c pro\wallpaper.cpp pro\drv_wled.c pro\drv_govee.c pro\drv_goveecloud.c pro\drv_lifx.c pro\drv_yeelight.c pro\drv_hue.c pro\drv_wiz.c pro\drv_tuya.c pro\drv_elgato.c pro\drv_divoom.c pro\drv_magichome.c pro\drv_shelly.c pro\drv_kasa.c" & set "PRO_DEF=/DHAKU_PRO /Isrc"
if not exist %OUT% mkdir %OUT%
if not exist %OBJ% mkdir %OBJ%
rem icons + version info
rc /nologo /c65001 /fo %OBJ%\haku-control.res res\haku-control.rc || exit /b 1
cl /nologo /utf-8 /O2 /GS /W3 /MT /D_CRT_SECURE_NO_WARNINGS /DUNICODE /D_UNICODE %DEFS% %PRO_DEF% /std:c++17 /EHsc /Fo%OBJ%\ ^
   src\main.c src\config.c src\profile.c src\effects.c src\dev_msi.c src\dev_ene.c src\sensors.c src\net.c ^
   src\netutil.c src\devices.c src\drv_openrgb.c src\drv_nlusb.c src\drv_wooting.c src\drv_hyperx.c src\drv_razer.c src\drv_steelseries.c src\drv_logitech.c src\drv_tryx.c src\drv_corsairlcd.c src\drv_aura.c src\openrgb_app.c src\update.c src\mood.c src\ollama.c src\diag.c src\hwinfo.c src\backup.c src\fans.c src\sio.c src\cputemp.c src\lianli.c src\link.c src\conflicts.c src\discord.c src\firewall.c %PRO_SRC% ^
   src\ui_web.cpp src\ui_tray.cpp src\audio.cpp src\screen.cpp ^
   /Fe:%OUT%\haku-control.exe ^
   /link /SUBSYSTEM:WINDOWS /MANIFEST:EMBED /MANIFESTUAC:"level='%UAC%' uiAccess='false'" ^
   user32.lib shell32.lib gdi32.lib setupapi.lib winusb.lib hid.lib winmm.lib comctl32.lib comdlg32.lib ws2_32.lib bcrypt.lib iphlpapi.lib winhttp.lib crypt32.lib wintrust.lib wtsapi32.lib ^
   advapi32.lib ole32.lib d3d11.lib dxgi.lib gdiplus.lib runtimeobject.lib windowscodecs.lib third_party\webview2\WebView2LoaderStatic.lib %OBJ%\haku-control.res || exit /b 1
rem helper that switches the Windows Mobile Hotspot on (WinRT), started only when needed
cl /nologo /utf-8 /O2 /GS /W3 /MT %WINRT_STD% /EHsc /Fo%OBJ%\ src\hotspot.cpp /Fe:%OUT%\haku-control-hotspot.exe ^
   /link /SUBSYSTEM:CONSOLE %OBJ%\haku-control.res || exit /b 1
rem the settings page (HTML/CSS/JS), loaded by the window from .\ui
if exist %OUT%\ui rmdir /s /q %OUT%\ui
xcopy /e /i /y /q ui %OUT%\ui >nul
del /q %OUT%\ui\mock.* 2>nul
rem PawnIO SMBus module (LGPL-2.1, see third_party\pawnio)
copy /y third_party\pawnio\SmbusPIIX4.bin %OUT%\ >nul
rem PawnIO LPC module for the board's fan controls (sio.c, LGPL-2.1)
copy /y third_party\pawnio\LpcIO.bin %OUT%\ >nul
rem PawnIO CPU modules for the CPU temperature fan curves follow (cputemp.c, LGPL-2.1)
copy /y third_party\pawnio\AMDFamily17.bin %OUT%\ >nul
copy /y third_party\pawnio\IntelMSR.bin %OUT%\ >nul
rem Start menu launcher: shows the window without a UAC prompt
cl /nologo /utf-8 /O2 /GS /W3 /MT /DUNICODE /D_UNICODE /Fo%OBJ%\ src\launcher.c /Fe:%OUT%\haku-control-open.exe ^
   /link /SUBSYSTEM:WINDOWS user32.lib shell32.lib %OBJ%\haku-control.res || exit /b 1
if "%OUT%"=="bin-dev" goto done
:setup
rem the installer: the whole program packed into one exe (build.cmd setup: only this, from the files already in
rem bin, e.g. after CI replaced them with signed ones)
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\pack.ps1 || exit /b 1
rc /nologo /c65001 /i res /fo %OBJ%\setup.res res\setup.rc || exit /b 1
if not exist dist mkdir dist
cl /nologo /utf-8 /O2 /GS /W3 /MT /D_CRT_SECURE_NO_WARNINGS /DUNICODE /D_UNICODE /Fo%OBJ%\ src\setup.c src\firewall.c /Fe:dist\haku-control-setup.exe ^
   /link /SUBSYSTEM:WINDOWS /MANIFEST:EMBED /MANIFESTUAC:"level='asInvoker' uiAccess='false'" ^
   user32.lib shell32.lib ole32.lib comctl32.lib advapi32.lib secur32.lib %OBJ%\setup.res || exit /b 1
:done
echo OK

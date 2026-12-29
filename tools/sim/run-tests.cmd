@echo off
rem The checks that need no hardware: the C tests in tools\sim against simulators and fake servers, and the phone
rem page's test in node. Nothing here opens a real device, the motherboard, the memory or a fan.
rem   tools\sim\run-tests.cmd        from a plain cmd (the VS environment is found as build.cmd finds it)
rem Exits with 1 when any check fails; the UI tests in the browser (ui\index.html?mock^&test) are run apart.
setlocal
cd /d "%~dp0\..\.."
if defined VCINSTALLDIR goto have_vs
set "PATH=%PATH%;%ProgramFiles(x86)%\Microsoft Visual Studio\Installer"
for /f "delims=" %%i in ('vswhere.exe -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath 2^>nul') do set "VSDIR=%%i"
if not defined VSDIR for %%y in (2022 2019) do for %%e in (BuildTools Community Professional Enterprise) do (
  if not defined VSDIR if exist "%ProgramFiles%\Microsoft Visual Studio\%%y\%%e\VC\Auxiliary\Build\vcvars64.bat" set "VSDIR=%ProgramFiles%\Microsoft Visual Studio\%%y\%%e"
  if not defined VSDIR if exist "%ProgramFiles(x86)%\Microsoft Visual Studio\%%y\%%e\VC\Auxiliary\Build\vcvars64.bat" set "VSDIR=%ProgramFiles(x86)%\Microsoft Visual Studio\%%y\%%e"
)
if not defined VSDIR echo Visual Studio with the C++ tools not found& exit /b 1
call "%VSDIR%\VC\Auxiliary\Build\vcvars64.bat" >nul || exit /b 1
:have_vs
set "T=%TEMP%\haku-tests" & set "BAD="
if not exist "%T%" mkdir "%T%"
set "CF=/nologo /utf-8 /D_CRT_SECURE_NO_WARNINGS /DUNICODE /D_UNICODE /Fo:%T%\ /Isrc"

call :one xfade    tools\sim\xfade_test.c
call :one testlight tools\sim\testlight_test.c
call :one tryx     tools\sim\tryx_test.c
call :one effects  /O2 tools\sim\effects_test.c
rem the window's previews (ui\fxpreview.js) against the engine just built: a fresh dump each run, under a new name
echo === previews against the engine (node)
set "D=%T%\fxdump-%RANDOM%%RANDOM%.json"
del /q "%D%" 2>nul
if not exist "%T%\effects_test.exe" (set "BAD=1") else (
  "%T%\effects_test.exe" dump "%D%" >"%T%\fxdump.log" || (type "%T%\fxdump.log" & set "BAD=1")
  node tools\sim\preview_check.js "%D%" || set "BAD=1"
)
del /q "%D%" 2>nul
call :one config   /DCFG_TEST src\config.c
call :one profile  /W3 tools\sim\profile_test.c src\profile.c src\config.c
call :one backup   /DHAKU_DEV tools\sim\backup_test.c src\backup.c src\config.c comdlg32.lib
rem the installer's file part on folders under %TEMP%: never Program Files, never the running app
call :one firewall /DFW_TEST src\firewall.c
call :one setup    /DSETUP_TEST src\setup.c src\firewall.c user32.lib shell32.lib ole32.lib comctl32.lib advapi32.lib secur32.lib
rem the remote check takes only the allowlist from ui_web.cpp; the rest of the program is left unlinked on purpose
call :one remote   /std:c++17 /EHsc tools\sim\remote_test.cpp /link /FORCE:UNRESOLVED
rem the fan, iCUE LINK and Lian Li parts test themselves against simulated devices (no USB or Super I/O is opened)
call :one fans     /DFANS_TEST src\fans.c setupapi.lib hid.lib
call :one link     /DLINK_TEST src\link.c
call :one lianli   /DLL_TEST src\lianli.c
call :one sio      /DSIO_TEST src\sio.c
call :one corsairlcd /DCORSAIR_LCD_TEST src\drv_corsairlcd.c
rem the Discord status against a made-up Discord on a pipe of its own (the real one is not called)
call :one discord  /DDISCORD_TEST src\discord.c shell32.lib
rem the memory sticks' ENE controllers on a simulated SMBus (PawnIO is not loaded)
call :one ene      /DENE_TEST src\dev_ene.c
rem the Mystic Light board table and its per-LED packet (no HID device is opened)
call :one msi      /DMSI_TEST src\dev_msi.c setupapi.lib hid.lib
rem an ASUS board's effect channels against a made-up controller (no HID device is opened)
call :one aura     tools\sim\aura_test.c setupapi.lib hid.lib
rem the HyperX ids, the Alloy Origins key layout and every report (no HID device is opened)
call :one hyperx   /DHYPERX_TEST src\drv_hyperx.c setupapi.lib hid.lib
rem the tray icon's clicks: which goes to the panel, the window, nothing (the shell and the panel itself are not run)
call :one tray     tools\sim\tray_test.c
rem haku's copy of OpenRGB replaced by a newer one, in folders under %TEMP%: nothing is downloaded, no real OpenRGB is run
call :one orgbapp  tools\sim\orgbapp_test.c user32.lib shell32.lib advapi32.lib
rem the folder for files run with admin rights, and a program started without them
call :one safetmp  tools\sim\safetmp_test.c advapi32.lib
rem "Invite friends" (the paid build only) against a scripted site: nothing leaves the PC
if exist pro\referral.c call :one referral /DREF_TEST pro\referral.c src\netutil.c ws2_32.lib winhttp.lib bcrypt.lib wintrust.lib crypt32.lib advapi32.lib
rem Pro without keys (the paid build only): sign-in by e-mail, Stripe checkout, old keys moved, against a scripted site
if exist pro\license.c call :one license /DLIC_TEST pro\license.c src\netutil.c ws2_32.lib winhttp.lib bcrypt.lib wintrust.lib crypt32.lib advapi32.lib shell32.lib ole32.lib
rem the phone page's server (the paid build only): one deadline per request, Content-Length, cut-short bodies; then the server on 127.0.0.1
if exist pro\remote.c call :one remotehttp /DREMOTE_TEST pro\remote.c src\netutil.c src\firewall.c ws2_32.lib winhttp.lib bcrypt.lib wintrust.lib crypt32.lib advapi32.lib
rem scenarios (the paid build only) against a scripted PC: no program, window or profile of this PC is touched
if exist pro\rules.c call :one rules /DRULES_TEST pro\rules.c src\config.c
rem live LCD layouts: the format, saving, deleting, a frame drawn with GDI+ (no screen is touched)
if exist pro\lcdlive.cpp call :one lcdlive /std:c++17 /EHsc /DLCD_TEST pro\lcdlive.cpp src\config.c gdiplus.lib ole32.lib runtimeobject.lib
rem wallpapers to match the lights: hues, the score, wallhaven's answer checked, a thumbnail made with WIC (no wallpaper set, nothing downloaded)
if exist pro\wallpaper.cpp call :one wall /std:c++17 /EHsc /DWALL_TEST pro\wallpaper.cpp src\netutil.c ws2_32.lib winhttp.lib bcrypt.lib wintrust.lib crypt32.lib advapi32.lib windowscodecs.lib ole32.lib shell32.lib

echo === orgb (against the fake OpenRGB server)
del /q "%T%\orgb_test.exe" 2>nul
cl %CF% tools\sim\orgb_test.c src\netutil.c ws2_32.lib winhttp.lib bcrypt.lib wintrust.lib crypt32.lib /Fe:%T%\orgb_test.exe >"%T%\orgb.log" 2>&1 || (type "%T%\orgb.log" & set "BAD=1" & goto node)
rem into its own log: written into this console, its lines cut into the tests' own
start "fake openrgb" /b cmd /c "python tools\sim\fake_devices.py openrgb --orgb-test --orgb-port=6799 >"%T%\fake-openrgb.log" 2>&1"
rem the server needs a moment to listen
ping -n 3 127.0.0.1 >nul
"%T%\orgb_test.exe" || set "BAD=1"
taskkill /f /fi "WINDOWTITLE eq fake openrgb*" >nul 2>&1
for /f "tokens=5" %%p in ('netstat -ano ^| findstr ":6799 " ^| findstr LISTENING') do taskkill /f /pid %%p >nul 2>&1

:node
echo === phone page (node)
node ui\mock.remote.test.js || set "BAD=1"

if defined BAD (echo SOME CHECKS FAILED& exit /b 1)
echo ALL CHECKS PASSED
exit /b 0

:one
set "N=%~1"
shift
set "A="
:args
if "%~1"=="" goto run
set "A=%A% %1"
shift
goto args
:run
echo === %N%
del /q "%T%\%N%_test.exe" 2>nul
cl %CF% /Fe:%T%\%N%_test.exe %A% >"%T%\%N%.log" 2>&1
if not exist "%T%\%N%_test.exe" (type "%T%\%N%.log" & set "BAD=1" & exit /b 0)
"%T%\%N%_test.exe" || set "BAD=1"
exit /b 0

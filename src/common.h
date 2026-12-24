// SPDX-License-Identifier: GPL-3.0-only
#pragma once
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <stdio.h>
#include <stdarg.h>
#include <string.h>
#include <math.h>

#define MAX_LEDS     2048   // whole scene (LAN strips can be long)
#define EXT_SLOTS    32     // LAN / bridge devices (devices.c)
#define MAX_PALETTE  8
#define NANO_MAX     8      // Nanoleaf controllers

typedef struct { float r, g, b; } rgbf;

typedef enum { DEV_RAM0, DEV_RAM1, DEV_GPU, DEV_BOARD, DEV_LIGHT, DEV_NANO, DEV_EXT, DEV_COUNT } dev_id;   // DEV_EXT: slot = zone - ZONE_EXT0, DEV_NANO: zone - ZONE_NANO0

// One physical LED with its position in a shared "scene" space.
//   x, y  : 0..1 (y = 0 at top)
//   path  : 0..1 position along the chain RAM0 -> RAM1 -> GPU (used by flowing effects)
//   fill  : 0..1 position inside its own device (bottom->top for RAM, left->right for GPU)
// Colour zones: each can follow the effect, use its own palette, or hold a fixed colour.
enum { ZONE_RAM, ZONE_GPU, ZONE_NANO0, ZONE_LIGHT0 = ZONE_NANO0 + NANO_MAX, ZONE_EXT0 = ZONE_LIGHT0 + 8, MAX_ZONES = ZONE_EXT0 + EXT_SLOTS };

typedef struct {
    dev_id dev;
    int    index;
    int    zone;
    float  x, y, path, fill;
    float  zpath;      // 0..1 position inside its own zone (for zones running their own effect)
} led_t;

typedef struct {
    led_t leds[MAX_LEDS];
    int   count;
} scene_t;

// Live sensor values, NAN when unavailable.
typedef struct {
    float gpu_temp;
    float water_temp;
    float flow;        // l/h or pump rpm fraction 0..1
    float audio_level; // 0..1
    float audio_bass;  // 0..1
    DWORD gpu_at;      // GetTickCount of the last GPU reading attempt, 0 never
} sensors_t;

// ---- config.c
int         cfg_load(const wchar_t *path);   // 0: not read (open or read failed), the settings in memory stay as they were
int         cfg_changed_on_disk(void);
const char *cfg_get(const char *section, const char *key, const char *def);
float       cfg_getf(const char *section, const char *key, float def);
int         cfg_geti(const char *section, const char *key, int def);
// a refused change leaves the settings as they were: CFG_FULL no line left for a new key (the file holds 4096),
// CFG_LONG the key and value would not fit one line whole
enum { CFG_OK = 1, CFG_FULL = 0, CFG_LONG = -1 };
int         cfg_set(const char *section, const char *key, const char *value);
int         cfg_set_many(const char *section, const char *const *kv, int n);   // n pairs, one change: all or none
int         cfg_dropped(void);         // changes refused since start (the window tells about them)
void        cfg_group_begin(void);     // many cfg_set as one change; cfg_group_end() 0: one was refused, all taken back
int         cfg_group_end(void);
void        cfg_group_undo(void);      // a group that went in taken back: memory as at cfg_group_begin()
int         cfg_write_to(const wchar_t *path);   // the settings in memory, whole, to another file; 0: not written
void        cfg_get_many(const char *section, const char *const *keys, int n, char (*vals)[256]);   // read together; "" when not there
int         cfg_save_if_dirty(void);   // 0: the file could not be written (the old one is left as it was)
int         cfg_unsaved(void);         // 1: the last write failed, changes are only in memory until a write goes through
void        cfg_set_and_save(const char *section, const char *key, const char *value);
int         cfg_palette(const char *section, rgbf *out, int max);
const wchar_t *cfg_path(void);
// a name typed by the user, made safe as a settings value: nothing that reads as a section, a key or a comment
static inline void cfg_clean_name(char *s) {
    for (; *s; s++) if (*s == ';' || *s == '[' || *s == ']' || *s == '=' || (unsigned char)*s < 0x20) *s = ' ';
}
// settings only this PC's own window may change: they name a program haku starts or where its updates come from,
// or what haku changed in another program's file here (link.c orgb_det). The phone page (ui_web.cpp) and a backup
// made elsewhere (backup.c) leave them alone.
static inline int cfg_pc_only(const char *sec, const char *key) {
    return (!strcmp(sec, "openrgb") && !strcmp(key, "path")) || (!strcmp(sec, "mood") && !strcmp(key, "ollama_path")) ||
           (!strcmp(sec, "general") && !strcmp(key, "update_repo")) || (!strcmp(sec, "ui") && !strcmp(key, "devtools")) ||
           (!strcmp(sec, "link") && !strcmp(key, "orgb_det")) || !strcmp(sec, "voice") ||   // voice: this PC's microphone
           !strcmp(sec, "wall");   // wallpapers: this PC's folders and desktop picture
}
int         cfg_json(char *out, int cap);   // whole config as {"section":{"key":"value"}}
void        cfg_remove_section(const char *section);
int         cfg_replace_section(const char *section, const char *const *kv, int n);   // written now: 1; 0 not on disk, the old section back; -1 no room
int         cfg_list_front(const char *section, const char *key, const char *item, int max);   // a recent-first list
typedef struct { char key[64], val[256]; } cfg_item;
int         cfg_items(const char *section, cfg_item *out, int max);      // a section's keys, copied
int         cfg_sections(const char *prefix, char (*out)[64], int max);  // section names starting with prefix
// a file written whole or not at all (path.new, then it replaces path); file_commit 0: not written, the old one as it was
extern int  file_fail;   // tests only: 1 can't create, 2 write fails, 3 replace fails
extern int  cfg_load_fail;   // tests only: 1 settings.ini can't be opened, 2 reading it fails after 3 lines
FILE       *file_begin(const wchar_t *path, wchar_t *tmp /* MAX_PATH */);
int         file_commit(FILE *f, const wchar_t *tmp, const wchar_t *path);

// ---- profiles' files and bookkeeping (profile.c); errors go to prof_json: {"err":PE_*,"id":N,"n":count}
typedef int (*prof_keep_fn)(const char *sec, const char *key);
extern prof_keep_fn prof_keep;   // does [sec] key belong to a profile's setup (main.c sets it)
typedef struct { char sec[64], key[64], val[256]; } prof_entry;
enum { PROF_MISSING = -1, PROF_BAD = -2, PROF_ROOM = -3 };
enum { PE_WRITE = 1, PE_LEAVE, PE_MISSING, PE_BAD, PE_FULL, PE_CFG, PE_ROOM };   // PE_ROOM: the settings file is full
int  prof_exists(int id);
int  prof_write(int id);                      // the live setup -> its file; 0: not written
int  prof_parse(char *text, size_t len, prof_entry *e, int max);   // entries, or PROF_BAD
int  prof_load(int id);                       // 1, PROF_MISSING, PROF_BAD or PROF_ROOM (then nothing changed)
int  prof_switch(int id);                     // 1: id's setup is the live one; 0: nothing changed
int  prof_save(int id, const char *name);     // its number, 0: none
int  prof_dup(int src, const char *name);     // its number, 0: none
void prof_delete(int id);
void prof_saved(int id);                      // writes the settings, PE_CFG when they can't be yet
void prof_check(void);
int  prof_renumber(const char *pre, const char *key, int gone);   // every file's [pre*] key follows a deleted item; files not written
int  prof_json(char *out, int cap);

// ---- effects.c
typedef struct {
    const char    *id;
    const wchar_t *title;      // English
    const wchar_t *title_ru;
    const wchar_t *title_fr;
} effect_info;

extern const effect_info g_effects[];
extern const int         g_effect_count;
int  effect_index(const char *id);
const wchar_t *effect_title(int i);   // in the chosen language
void effects_render(int effect, const scene_t *sc, const sensors_t *sn, double dt, rgbf *out);
void effects_reset(void);
int  effects_bake(int effect, const scene_t *sc, int dev, int zone, int max_frames, int stride, rgbf *out, float *step);   // a device's loop, see effects.c
void zone_section(int zone, char *out, int cap);
#define LOOP_S   6      // effects_loop: seconds of an effect that does not repeat
#define LOOP_X   2      // and of its end going over into its start
#define LOOP_MAX 240    // its frames at most
#define LOOP_LEDS 208   // LEDs of a device that plays one, at most (lianli.c LL_LEDS)
int  effects_loop(int effect, const scene_t *sc, int dev, int zone, int max_frames, int stride, rgbf *out, float *secs);   // the same, for a device without a fade
int  effects_need_gpu_temp(void);
int  effects_need_audio(void);
int  effects_audio_state(void);   // -2 not shown, -1 no capture, 0 silence, 1 sound
int  effects_temp_state(void);    // -2 not shown, 0 no reading, 1 reading
int  effects_palette(int effect, rgbf *out, int max);   // its colours as it lights, under cs
rgbf effects_kelvin(int k);                   // a colour temperature as RGB, as the white zones show it
int  effects_zone_white(int zone, int *kelvin);      // 1 if the zone is in "white light" mode   // "zone.ram", "zone.gpu", "zone.light1"...

// ---- dev_msi.c (MSI Mystic Light: onboard LED + JRAINBOW1 ARGB header)
int  msi_open(void);
int  msi_probe(void);   // 1: the board is there (not opened)
int  msi_send(const rgbf *gpu, int n, const rgbf *board);
void msi_restore(void);
void msi_close(void);

// ---- dev_ene.c (ENE DRAM RGB via PawnIO)
int  ene_open(void);
int  ene_count(void);
int  ene_addr(int stick);   // its SMBus address
int  ene_leds(int stick);   // its LED count (8 or fewer)
int  ene_send(int stick, const rgbf *c, int n);
void ene_restore(void);
void ene_close(void);

// ---- dev_aidot.c (AiDot Wi-Fi bulbs, local LAN protocol, own thread)
int  lights_start(void);
int  lights_count(void);
int  lights_online(void);
const char *lights_name(int i);
void lights_submit(const rgbf *c, const int *kelvin, int n, int enable);   // kelvin[i] > 0: use the white LEDs
void lights_stop(void);
int  lights_is_online(int i);
void lights_suspend(int sleeping);   // PC sleep / resume
int  lights_changed(void);        // 1 once after the key file was reloaded
const char *lights_ip(int i);
const char *lights_mac(int i);   // lower case, as the cloud gives it; "" when unknown

// ---- dev_nanoleaf.c (Nanoleaf controllers, local OpenAPI + UDP extControl, a thread each)
// k = slot - 1 (0..NANO_MAX-1): the first controller is [nanoleaf] / zone.nanoleaf, the others [nanoleafN] / zone.nanoleafN
int  nano_start(void);
int  nano_configured(void);       // any controller paired
int  nano_present(int k);
int  nano_count(int k);
int  nano_layout_changed(void);   // 1 once after a panel layout was (re)read or a controller came / went
void nano_panel(int k, int i, float *x, float *y, float *path);
void nano_title(int k, char *out, int cap);
void nano_submit(int k, const rgbf *c, int n, int enable);
#define NANO_MAX_PANELS 64
#define NANO_MAX_FRAMES 60
int  nano_on_device(int k);       // effects play on the panels themselves ([nanoleaf] mode != stream, custom animations work)
int  nano_bake_wanted(int k);     // 1 once when the panels need their animation (again)
void nano_upload(int k, const rgbf *frames, int nframes, int npanels, float step);   // frames[f * NANO_MAX_PANELS + panel]; 0 frames: stream
void nano_stop(void);
void nano_pair_start(void);       // find a new controller and wait for its power button (runs in background)
void nano_pair_start_ip(const char *ip);   // the same with one address (Add by address)
void nano_forget(int slot);
void nano_relayout(void);         // re-read the layouts (after rotate / flip changed)
void nano_suspend(int sleeping);  // PC sleep / resume
int  nano_json(char *out, int cap);

// ---- devices.c (LAN / bridge lights: WLED, OpenRGB, Govee, LIFX, Yeelight, Hue; own worker thread)
void ext_start(void);
void ext_stop(void);
void ext_reload(void);                    // [dev.*] settings changed
void ext_retry(void);                     // the offline devices try to connect now, not after their wait
void ext_suspend(int sleeping);
int  ext_count(void);                     // configured devices ("slots")
int  ext_slot_leds(int k);                // LEDs of slot k in the scene (0: disabled / not known yet)
int  ext_slot_id(int k);                  // N of its [dev.N] section
int  ext_slot_menu(int k, char *name, int cap);   // name and 1 on | 2 reached | 4 own lighting | 8 a try failed | 16 held | 32 Pro | 64 not supported; -1 none
int  ext_slot_steady(int k);              // 1: the controller holds one steady colour only, no animation
int  ext_slot_strip(int k);               // 1: addressable strip, 0: separate lights
void ext_slot_type(int k, char *out, int cap);   // strip, tv, bars, floor, lamp, panels, bulb
int  ext_layout_changed(void);            // 1 once after a device appeared / changed its LED count
void ext_submit(int k, const rgbf *c, int n);
LONG ext_loop_slot(int k);                // a device that plays a loop itself, lit now: a number that changes when it comes back; else 0
void ext_loop(int k, const rgbf *c, int n, int nf, float secs);   // its loop, nf frames of n; nf 0: none, the frames as they come
void ext_scan(void);                      // look for devices on the LAN (background)
int  ext_add(const char *kind, const char *host, int sub, const char *name, int leds);
void ext_remove(int id);
int  ext_orgb_split(int id, int on);   // a board's ARGB connectors each a device of their own (1) or the whole board (0)
int  ext_json(char *out, int cap);
int  ext_orgb_given_back(void);           // 1: OpenRGB's devices here are all given back to their own lighting ([dev.N] own)

// ---- remote.c (phone / LAN control over HTTP, [remote] enabled=1)
void remote_apply(void);          // start / stop / move to the configured port
void remote_stop(void);
void remote_forget(void);         // drop all paired devices
void remote_new_pin(void);
int  remote_json(char *out, int cap);
int app_remote_cmd(const char *json);    // runs a window command on the UI thread (main.c); 0: refused
int ui_dispatch(const char *json);       // ui_web.cpp: the window's command handler; 0: not allowed from outside

// ---- update.c (a newer GitHub release installed by itself, checked every 6 hours)
void update_start(void);
void update_stop(void);
void update_check_now(void);
void update_open_page(void);
void app_notify(const wchar_t *title, const wchar_t *text);   // a notice from the tray icon (main.c)
int  policy_blocked(char *msg, int mcap, char *url, int ucap);   // this version stopped by its author (update.c)
void app_blocked(const char *msg, const char *url);               // (main.c) let go of the lights, say so, quit
int  update_json(char *out, int cap);

// ---- mood.c (describe a mood -> palette, effect, speed through a local Ollama model)
int  mood_request(const char *text, int again, int apply);   // apply: shown as soon as it is ready (voice); 0: busy
int  mood_json(char *out, int cap);
int  ollama_http(const char *method, const char *path, const char *body, char *buf, int cap);   // status, body in buf; 0 offline
int  ollama_pick_model(char *out, int cap, char *buf, int bufcap);   // 1 picked, 0 none installed, -1 Ollama offline
void json_unesc(const char *s, char *out, int cap);   // the JSON string after its opening quote, escapes decoded to UTF-8
// ---- ollama.c (the local model for the mood: started only for requests, set up from the window)
int  ollama_acquire(void);          // 1: Ollama answers (started if needed); then ollama_release()
void ollama_release(void);
int  ollama_installed(void);
void ollama_init(void);             // at start: keeps it out of Windows startup if [mood] ollama_on_demand=1
void ollama_set_on_demand(int on);
void ollama_setup(void);            // installs Ollama (if missing) and pulls the model, in the background
int  ollama_json(char *out, int cap);

// ---- accounts.c (one-time vendor sign-ins that hand out local-control keys)
void accounts_aidot_login(const char *country, const char *email, const char *password);
void accounts_tuya_login(const char *region, const char *access_id, const char *secret);
void accounts_govee_login(const char *api_key);
int  acc_https(const char *section, const char *method, const char *host, const char *path, const char *headers,
               const char *body, char *out, int cap);   // WinHTTP; returns the status (0: no answer)
int  accounts_json(char *out, int cap);

// ---- net.c
int  net_broadcasts(unsigned long *out, int max);   // directed broadcast address of every IPv4 interface (network order)
int  net_addresses(unsigned long *out, int max);    // own IPv4 address of every interface (network order)
int  net_phone_addresses(unsigned long *out, int max);   // the ones a phone can reach, best first (no VM / WSL adapters)
void hotspot_watch_start(void);
void hotspot_watch_stop(void);
int  hotspot_active(void);
void net_check_start(int id, const char *host);   // "Check connection" on dev.<id>: ping, same network?
int  net_check_json(char *out, int cap);

// ---- sensors.c
void sensors_init(void);
void sensors_poll(sensors_t *s, int need_gpu, int need_audio);
// what a live LCD layout shows, NAN where it does not read: temperatures °C, loads and memory %, the fastest fan rpm.
// Read only while wanted (sensors_sys_want within the last 5 s), by the render loop's own poll, once a second.
typedef struct { float cpu_t, gpu_t, cpu_l, gpu_l, mem, fan; } sys_t;
void sensors_sys_want(void);
void sensors_sys(sys_t *out);              // any thread

// ---- audio.cpp (WASAPI loopback, own thread while needed)
void audio_start(void);
// ---- screen.cpp: the desktop, small, for the Screen effect
void screen_use(void);                     // keeps the copy running (it stops a few seconds after the last call)
int  screen_area(float u0, float v0, float u1, float v1, rgbf *out);   // average colour; 0 when none yet
int  screen_json(char *out, int cap);
void audio_stop(void);
void audio_read(float *level, float *bass);
int  audio_ok(void);                       // the capture is running (else the level is not a real silence)
void sensors_close(void);

// ---- fans.c: Aqua Computer QUADRO fan hub (own thread)
void fans_start(void);
int  fans_stop(void);                    // its channels get their own settings back; how many are not (-1: not confirmed)
void fans_suspend(int on);
void fans_crash(void);                   // a crash: every channel its own setting back, nothing taken after
void fans_feed(float gpu_temp, DWORD at); // the render loop's GPU reading and when it was taken, for curves
int  fans_need_gpu(void);
float fans_water(void);                 // the first connected temperature sensor, NAN when none
int  fans_rpm(void);                    // the fastest fan that reads, -1 none
int  fans_json(char *out, int cap);
int  fans_trouble(void);                  // 1 the QUADRO not heard from, 2 a channel on its emergency speed, 0 neither
// link.c while it holds the iCUE LINK hub: the % for each fan/pump channel (want comes in with link.c's default); n 0: let go
void fans_link(int n, const int *chn, const int *pump, const int *rpm, int hot, int *want);
// ---- lianli.c: Lian Li wireless fans through their USB dongle, read only (own thread)
void ll_start(void);
void ll_stop(void);
int  ll_json(char *out, int cap);
int  ll_bind(const char *mac);   // the window's Pair: bind a group that lost its dongle to this one (0: one is still going)
// ---- sio.c: the board's Super I/O fan controls (Nuvoton NCT67xx) over PawnIO; one thread only (fans.c)
int cpu_can(void); float cpu_last(void);   // whether it reads, the last reading (NAN when none is followed)
float cpu_temp(void);                   // °C (cputemp.c, PawnIO), NAN when the CPU does not read
int  sio_open(char *chip, int cap);      // how many fan controls, 0: none, or no PawnIO or LpcIO.bin
void sio_close(void);
int  sio_read(int *rpm, int *pct);       // rpm -1 when it does not read; 0 when the chip could not be read
int  sio_get(int i, int *mode, int *cmd);
int  sio_put(int i, int mode, int cmd);  // mode 0 is manual at cmd 0..255; HAKU_DEV: refused

// ---- link.c: Corsair iCUE LINK hub and the PSU on it (own thread, [link] on=1); fans, pumps and LEDs with [link] ctl=1
void link_start(void);
int  link_stop(void);                    // the hub's hardware mode back; 0 back, 1 not, -1 not confirmed
void link_suspend(int on);
void link_crash(void);                   // a crash: hardware mode back if the hub is held, nothing taken after
int  link_json(char *out, int cap);

// ---- main.c: application state shared with the settings window
#ifdef HAKU_DEV   // build.cmd dev: separate instance for testing, no PC hardware access, no admin rights
#define APP_ID L"haku-control-dev"
#else
#define APP_ID L"haku-control"            // exe, data folder, logon task, window class
#endif
void  app_data_path(const wchar_t *name, wchar_t *out);   // %APPDATA%\haku-control\<name> (MAX_PATH)
int   app_ru(void);                      // [general] lang=ru (English otherwise)
int   app_lang(void);                    // [general] lang: 0 English, 1 Russian (ru), 2 French (fr)
#define TR(en, ru, fr) (app_lang() == 1 ? (ru) : app_lang() == 2 ? (fr) : (en))
void  app_set_effect(int fx);
void  app_fx_recent(const char *id);   // a user's pick, kept for the tray (memory; set_effect saves it)
#define PRESET_MAX 32
int   app_preset_save(int id, const char *name, const char *effect, const char *palette, const char *speed,
                      const char *brightness, const char *zones, int fx_cur,
                      const char *const *fxkv, int nfx, int *written);   // id 0: new; returns its number, see main.c
void  app_preset_apply(int id);
void  app_preset_delete(int id);
int   app_preset_copy(int src, const char *name, int *written);   // a new number with every key of src; 0: none free, -1: the settings file is full
#define PROFILE_MAX 16
int   app_profile_save(int id, const char *name);   // id 0: new, from the setup as it is now; see main.c
void  app_profile_apply(int id);
void  app_auto_recheck(void);
void  app_profile_delete(int id);
int   app_profile_dup(int src, const char *name);   // a copy of profile src; returns its number (0: none made)
void  ui_refresh_state(void);   // the open window gets the whole state (settings included) again
void  app_set_brightness(float b, int save_now);
void  app_set_fans(const char *const *kv, int n);   // key, value pairs written as one change
int   app_comp_apply(const char *const *kv, int n);   // the constructor's [custom] keys as one change; 0: not written to disk, -1: no room, not taken, -3: a new track without Pro
int   comp_tracks_ok(const char *const *kv, int n);   // 0: a track (t1..t8) among these pairs that is new and Pro is off
// the constructor's scenes ("cscene.", 8) and layer groups ("cgroup.", 16): n, or -1 not understood, -2 no room,
// -3 Pro (saving and moving; deleting is free), -4 not saved
int   comp_store_save(const char *pre, int n, const char *const *kv, int pairs);
int   comp_store_delete(const char *pre, int n);
int   comp_store_move(int n, int d);
void  app_config_changed(int layout);   // after cfg_set: re-read params (and rebuild LED layout)
void  app_toggle_device(const char *layout_key);   // ram_enabled / gpu_enabled
void  app_pc_own(int own);                         // the PC's lighting given back to its own programs (1) / taken by haku (0)
int   app_pc_own_now(void);                        // 1: all of it is given back
int   app_hw_own(int orgb_type, const char *name);  // hardware of that OpenRGB type this app drives itself
void  orgbapp_setup(void);                         // OpenRGB's zip downloaded, checked, unpacked (openrgb_app.c)
// settings window (ui_web.cpp) <-> core
int   app_state_json(char *out, int cap);    // effects, config, devices
int   app_status_json(char *out, int cap);   // devices only (polled)
int   app_tray_json(char *out, int cap);     // the tray panel's view (ui_tray.cpp)
extern volatile LONG g_state_rev;           // goes up when the whole state changes ("rev" in the status: a phone reloads)
void  update_install(void);                 // download, check and run the latest release's installer (update.c)
void  diag_save(void);                      // diagnostics report to Downloads, in the background (diag.c)
void  diag_open(void);                      // the last one in Notepad
void  diag_report(const char *text, const char *contact, const char *install, int attach);   // a bug report sent to the developer
void  diag_fixed_check(void);            // one of this PC's reports marked as done on the site? (update thread)
void  diag_fixed_seen(const char *id);   // the window showed it
int   diag_json(char *out, int cap);
void  orgb_check_start(void);          // looks for OpenRGB on this PC (drv_openrgb.c), the page is told
int   orgb_json(char *out, int cap);
// an OpenRGB device (its host, its location) vs this PC's memory stick at SMBus addr (on PIIX4 port 0, dev_ene.c):
// 0 another one (another PC, bus or address), 1 the same stick, 2 it may be: the location does not say which bus
int   orgb_ram_match(const char *host, const char *loc, int addr);
int   hw_inventory(char *out, int cap);  // the PC hardware as text lines, for the diagnostics (hwinfo.c)
void  hw_scan_start(void);              // the PC's lighting hardware, as a list for the window (in the background)
int   hw_scan_json(char *out, int cap);  // "hw":{...}
// other lighting programs holding controllers (conflicts.c): listed for the PC page, closed on a click or by [conflicts] stop
void  conflicts_tick(void);             // every 3 s on the window thread
void  conflicts_close(const char *id);  // asked to end, in the background; the PC window only
void  conflicts_end(const char *id);    // ended the hard way, with its services; the PC window only, after a warning
int   conflicts_json(char *out, int cap);
void  app_reopen_devices(void);         // the PC's own controllers are opened again (main.c), as after sleep
// haku Pro (pro/license.c in the paid build, src/pro_free.c in the open one): the lights on Wi-Fi / the network
// and phone control run with a key or during the trial; the PC's own hardware and USB devices always do.
void  pro_start(void);
int   pro_active(void);
void  pro_set_key(const char *key);   // from the window ("" removes the key); checked in the background
void  pro_buy(const char *plan);      // the store's page in the browser; plan "m"/"h"/"y"/"l" opens that one's checkout
int   pro_json(char *out, int cap);
// "Invite friends" (pro/referral.c): a link to the download page; friends who install from it earn a discount
void  pro_ref_poll(void);             // with every update check (update.c): a fresh install's click, the points
void  pro_ref_join(void);             // "Get my invite link" in the window; answers with ui_refresh_state()
int   pro_ref_json(char *out, int cap);
int   pro_kind(const char *kind);     // 1: a device kind that needs Pro (devices.c)
// Scenarios (pro/rules.c; nothing in the open build): [rule.N] switch a profile and the brightness while their
// conditions hold. All on the main thread except rules_json.
#define RULE_MAX 16
int   rules_tick(int sensing);        // 1: every 3 s, conditions looked at; 0: steps only. 1 back while steps are left
void  rules_manual(void);             // a profile or brightness chosen by hand: the scenarios holding wait for their end
void  rules_suspend(int sleeping);
int   rules_holding(void);            // a scenario is in charge (programs' profiles wait)
void  rules_profile_gone(int id);
int   rules_save(int n, const char *const *kv, int pairs);   // n (0: new) or <0: -1 not understood, -2 no room, -3 Pro, -4 not saved
int   rules_on(int n, int on);
int   rules_delete(int n);
int   rules_move(int n, int d);
int   rules_json(char *out, int cap);
void  app_rule_profile(int id, int why);   // main.c: a scenario's steps (why 4), not a choice by hand
void  app_rule_bright(float b, int save);
int   app_prof_why(void);
void  app_rules_now(void);           // a scenario changed in the window: looked at now, not at the next 3 s tick
// Live LCD layouts (pro/lcdlive.cpp; nothing in the open build): [lcd.N] drawn once a second for a round screen that
// takes live frames ([dev.N] live = N). Editing needs Pro, deleting does not; without Pro lcd_open gives nothing.
#define LCD_MAX 6
typedef struct lcd_layout lcd_layout;
int   lcd_save(int n, const char *const *kv, int pairs);   // n (0: new) or <0: -1 not understood, -2 no room, -3 Pro, -4 not saved
int   lcd_delete(int n);              // the later ones move up, [dev.N] live follows them
unsigned lcd_sig(int n);              // changes when [lcd.n] or Pro does; 0: nothing to show
lcd_layout *lcd_open(int n);          // NULL: none, not valid or no Pro. Any thread
int   lcd_draw(lcd_layout *l, unsigned char **pack);   // the screen's frame pack (black, then the page now), malloc'd: its size, 0 none
void  lcd_free(lcd_layout *l);
int   lcd_json(char *out, int cap);   // what the widgets read now, while a layout is shown or edited; "null" otherwise
void  lcd_watch(void);                // the editor is open: read the values for the next 5 s
// Voice control (pro/voice.c; nothing in the open build): a hotkey, the window's button or "Haku ..." said aloud, heard
// by whisper.cpp on this PC and understood by the local Ollama model, then run as the window's own commands
void  voice_apply(void);              // [voice] or Pro changed (and at start): the microphone opened or closed to match
void  voice_listen(void);             // one command now (the hotkey, the window's button)
void  voice_wake_toggle(void);        // the hotkey: [voice] wake flipped
void  voice_hold(int on);             // the window's logo held down / let go: the command is what is said meanwhile
int   voice_level(void);              // 0..100 while a command is listened for (the window's waves), -1 otherwise
int   full_screen_now(void);          // pro/rules.c: a game or a film in full screen (scenarios, voice's "Haku" pause)
void  voice_setup(void);              // downloads whisper.cpp and its model, in the background
void  voice_suspend(int sleeping);
void  voice_stop(void);
int   voice_json(char *out, int cap); // "null" when there is no voice control
// wallpapers to match the lights (pro/wallpaper.cpp; nothing in the open build but putting the old one back)
void  wall_find(int more);            // 6 pictures for the palette showing, in the background; more: the next 6
void  wall_set(int k);                // the k-th shown as the desktop picture
void  wall_restore(void);             // the desktop picture before haku's first change
void  wall_pick_dir(HWND owner);      // a folder of the user's own pictures, looked through too
int   walls_json(char *out, int cap); // "null" in the open build
int   app_cur_palette(rgbf *out, int max);   // the colours of the effect showing, under cs
// Home Assistant through MQTT (pro/mqtt.c; nothing in the open build)
void  mqtt_apply(void);               // start / connect again after [mqtt] changed
void  mqtt_refresh(void);             // the profiles or the language changed: announce again
void  mqtt_stop(void);
int   mqtt_json(char *out, int cap);
// "Playing Haku Control" in the user's Discord profile (discord.c), off by default
void  discord_tick(const char *effect, int devs);   // main thread, every 3 s; effect NULL: the lights are off
int   discord_state(void);            // 0 off, 1 waiting for Discord, 2 shown, 3 hidden while a full-screen app runs
void  discord_stop(void);
int   app_effect_now(void);           // the effect showing (index into g_effects)
int   app_profiles_flush(void);       // the profile in use writes what changed in it to its file; 0: it could not
void  backup_recover(void);           // at start, after cfg_load: finishes or takes back a restore cut off part way
void  app_reload_all(void);           // settings replaced on disk (a restored backup): everything reads them again
// a backup of the settings without this PC's secrets (backup.c); owner: the window for the file dialogs
void  backup_save(void *owner);
void  backup_load(void *owner);
int   backup_json(char *out, int cap);
enum { TS_OPEN = 1, TS_WRITE, TS_REPLACE };
int   tryx_save(const wchar_t *path, const void *buf, DWORD n);   // the screen builder's file, replaced only once written (drv_tryx.c)
float app_brightness_now(void);       // 0..1
int   app_frame_json(char *out, int cap);    // live LED colours
void  app_set(const char *section, const char *key, const char *value);
void  app_power(void);                       // off <-> previous effect
void  app_timed_off(int minutes);            // everything off in N minutes, the last one fading out (0: no timer)
void  app_identify(const char *zone);        // "zone.dev3" etc. blinks white for a few seconds
void  app_test(const char *zone);            // that zone shows a steady test colour for up to a minute; "" ends it
void  app_preview(const char *zones);        // "zone.a,zone.b": warm white for a while, nothing saved (preview.h); "" ends it
int   app_preview_keep(void);                // saves it as those zones' white light: 1, 0 ended already, -1 not saved
void  app_calib(const char *zone, int mode, int from, int n);  // the calibration guide's pattern: 0 off, 1 the zone's ends red/blue, 2 everything white,
                                                               // 3 the ends of n LEDs from LED `from` (one connector of a device)
void  warmth_gain(float warmth, float g[3]);  // white balance -100 (cooler) .. 100 (warmer) as r/g/b gains
float app_gpu_temp(void);                    // the last GPU temperature read, NAN when unknown
void  app_open(const char *what);            // "log", "ini", "folder"
void  app_quit(void);
void  app_save_soon(void);                   // write settings.ini after a short pause
int   app_autostart(int set);                // -1: query; 0/1: disable / enable the logon task
HICON app_icon(int big);

// ---- ui_web.cpp: settings window, exists only while open
void  ui_open(HINSTANCE inst);
void  ui_open_help(HINSTANCE inst);       // the window, on its Help card
void  ui_open_at(HINSTANCE inst, const char *to);   // ... on a page: "help" or "settings" (a literal)
void  ui_refresh(void);                 // effect/brightness changed elsewhere (hotkey, tray)
int   ui_is_dialog_message(MSG *m);

// ---- ui_tray.cpp: the tray panel (a left click on the icon); its browser part is let go of 30 s after it closes
int   tray_toggle(HINSTANCE inst, HWND icon);   // 0: it cannot be made, show the menu instead
void  tray_close(void);
void  tray_refresh(void);                       // the open panel gets the state again
int   tray_visible(void);
void  app_tray_menu(void);                      // the classic tray menu (main.c), the panel's fallback

// ---- log
void logf_(const char *fmt, ...);

// appends to a text in out: what does not fit is cut, the result never passes cap - 1 (n += snprintf would walk past the end)
static inline int jcat(char *out, int cap, int n, const char *fmt, ...) {
    if (n >= cap - 1) return n;
    va_list a; va_start(a, fmt);
    int w = vsnprintf(out + n, (size_t)(cap - n), fmt, a);
    va_end(a);
    return w < 0 || w >= cap - n ? cap - 1 : n + w;
}

static inline float clampf(float v, float a, float b) { return v < a ? a : v > b ? b : v; }
static inline float fractf(float v) { return v - floorf(v); }
static inline rgbf mixc(rgbf a, rgbf b, float t) { rgbf r = { a.r + (b.r - a.r) * t, a.g + (b.g - a.g) * t, a.b + (b.b - a.b) * t }; return r; }
static inline rgbf scalec(rgbf a, float k) { rgbf r = { a.r * k, a.g * k, a.b * k }; return r; }
static inline rgbf addc(rgbf a, rgbf b) { rgbf r = { a.r + b.r, a.g + b.g, a.b + b.b }; return r; }

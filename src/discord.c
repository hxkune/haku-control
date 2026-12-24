// SPDX-License-Identifier: GPL-3.0-only
// "Playing Haku Control" in the user's Discord profile (Rich Presence), off by default: [discord] on = 1.
// Discord's app on this PC listens on a pipe, \\.\pipe\discord-ipc-0 (..9). A frame is a 32-bit opcode, a 32-bit
// length and JSON, both little endian: 0 handshake {"v":1,"client_id"}, 1 a command or an answer, 2 close, 3 ping, 4 pong.
// SET_ACTIVITY shows the status; Discord takes it away by itself when the pipe closes, so that is how haku hides it.
// It says the effect and how many devices are lit: no device names, addresses, profiles or presets.
#include "common.h"
#include <process.h>
#include <shellapi.h>
#include <time.h>

#define CLIENT_ID "1585635302372937780"   // the public id of "Haku Control" at discord.com/developers; not a secret
#ifdef DISCORD_TEST
#define PIPE_NAME L"\\\\.\\pipe\\haku-discord-test-%d"
#else
#define PIPE_NAME L"\\\\.\\pipe\\discord-ipc-%d"
#endif
#define IO_MS    3000    // one frame in or out
#define SEND_MS  5000    // Discord takes 5 updates in 20 s
#define RETRY_MS 15000   // Discord is not running: looked for again
#define ACT_MAX  1024
enum { OP_HELLO, OP_FRAME, OP_CLOSE, OP_PING, OP_PONG };

static HANDLE pipe_h = INVALID_HANDLE_VALUE, th, stop_ev, wake_ev, io_ev;
static SRWLOCK lk = SRWLOCK_INIT;
static char want[ACT_MAX];             // under lk: the activity's JSON, "" nothing to show
static volatile LONG on_now, hidden, acked;
static char shown[ACT_MAX], in[65536]; // the thread's own
static ULONGLONG sent_at, retry_at;
static int told;                       // a refusal went to the log already

static int io(int wr, void *buf, DWORD len) {
    for (DWORD at = 0; at < len;) {
        OVERLAPPED ov = { 0 }; ov.hEvent = io_ev;
        HANDLE w[2] = { io_ev, stop_ev };
        DWORD got = 0;
        BOOL ok = wr ? WriteFile(pipe_h, (char *)buf + at, len - at, NULL, &ov) : ReadFile(pipe_h, (char *)buf + at, len - at, NULL, &ov);
        if (!ok && GetLastError() != ERROR_IO_PENDING) return 0;
        if (WaitForMultipleObjects(2, w, FALSE, IO_MS) != WAIT_OBJECT_0) CancelIoEx(pipe_h, &ov);
        if (!GetOverlappedResult(pipe_h, &ov, &got, TRUE) || !got) return 0;   // waits for the cancel too: ov is on the stack
        at += got;
    }
    return 1;
}

static int frame_out(DWORD op, const char *js) {
    static char b[8 + ACT_MAX + 256];
    DWORD len = (DWORD)strlen(js);
    if (len > sizeof(b) - 8) return 0;
    memcpy(b, &op, 4); memcpy(b + 4, &len, 4); memcpy(b + 8, js, len);
    return io(1, b, 8 + len);
}

static int frame_in(void) {   // its opcode, the text in in[]; -1: no frame, or not one of Discord's
    DWORD h[2];
    if (!io(0, h, 8) || h[0] > OP_PONG || h[1] >= sizeof(in) || (h[1] && !io(0, in, h[1]))) return -1;
    in[h[1]] = 0;
    return (int)h[0];
}

static void hang_up(void) {
    if (pipe_h != INVALID_HANDLE_VALUE) CloseHandle(pipe_h);
    pipe_h = INVALID_HANDLE_VALUE;
    shown[0] = 0;
    InterlockedExchange(&acked, 0);
}

static void refused(const char *what) {
    if (!told) logf_("discord: %s: %.200s", what, in);
    told = 1;
}

static int dial(void) {
    for (int i = 0; i < 10; i++) {
        wchar_t p[64]; swprintf(p, 64, PIPE_NAME, i);
        // haku runs with admin rights: whoever made this pipe may see who calls, never act as the caller
        pipe_h = CreateFileW(p, GENERIC_READ | GENERIC_WRITE, 0, NULL, OPEN_EXISTING, FILE_FLAG_OVERLAPPED | SECURITY_SQOS_PRESENT | SECURITY_IDENTIFICATION, NULL);
        if (pipe_h == INVALID_HANDLE_VALUE) continue;
        int op = frame_out(OP_HELLO, "{\"v\":1,\"client_id\":\"" CLIENT_ID "\"}") ? frame_in() : -1;
        if (op == OP_FRAME && strstr(in, "\"READY\"")) { logf_("discord: connected"); return 1; }
        if (op == OP_CLOSE) refused("it closed the link");
        hang_up();
    }
    return 0;
}

// one look: the link follows what is wanted ("" : closed)
static void step(const char *act, ULONGLONG now) {
    if (!*act) { hang_up(); retry_at = 0; return; }
    if (pipe_h == INVALID_HANDLE_VALUE) {
        if (now < retry_at) return;
        retry_at = now + RETRY_MS;
        if (!dial()) return;
    }
    for (DWORD n;;) {
        if (!PeekNamedPipe(pipe_h, NULL, 0, NULL, &n, NULL)) { logf_("discord: the link ended"); hang_up(); return; }
        if (!n) break;
        int op = frame_in();
        if (op == OP_PING && frame_out(OP_PONG, in)) continue;
        if (op == OP_CLOSE) refused("it closed the link");
        if (op != OP_FRAME) { hang_up(); return; }
        if (strstr(in, "\"evt\":\"ERROR\"")) { refused("the status was not taken"); InterlockedExchange(&acked, 0); }
        else if (strstr(in, "\"SET_ACTIVITY\"")) { told = 0; InterlockedExchange(&acked, 1); }
    }
    if (!strcmp(act, shown) || (sent_at && now - sent_at < SEND_MS)) return;
    static int nonce; char js[ACT_MAX + 128];
    snprintf(js, sizeof(js), "{\"cmd\":\"SET_ACTIVITY\",\"nonce\":\"%d\",\"args\":{\"pid\":%lu,\"activity\":%s}}", ++nonce, GetCurrentProcessId(), act);
    if (!frame_out(OP_FRAME, js)) { hang_up(); return; }
    snprintf(shown, sizeof(shown), "%s", act);
    sent_at = now;
}

static unsigned __stdcall run(void *arg) {
    (void)arg;
    HANDLE ev[2] = { stop_ev, wake_ev };
    while (WaitForMultipleObjects(2, ev, FALSE, INFINITE) != WAIT_OBJECT_0) {
        char act[ACT_MAX];
        AcquireSRWLockShared(&lk); memcpy(act, want, sizeof(act)); ReleaseSRWLockShared(&lk);
        step(act, GetTickCount64());
    }
    hang_up();
    return 0;
}

// the effect's name is haku's own (effects.c): nothing in it needs escaping
static void activity(char *out, int cap, const char *effect, int devs, long long since) {
    int n = jcat(out, cap, 0, "{\"details\":\"");
    if (effect) n = jcat(out, cap, n, TR("Effect: %s", "Эффект: %s", "Effet : %s"), effect);
    else n = jcat(out, cap, n, "%s", TR("Lights off", "Подсветка выключена", "Éclairage éteint"));
    if (effect && devs > 0) n = jcat(out, cap, n, TR("\",\"state\":\"Devices lit: %d", "\",\"state\":\"Устройств с подсветкой: %d", "\",\"state\":\"Appareils éclairés : %d"), devs);
    jcat(out, cap, n, "\",\"timestamps\":{\"start\":%lld},\"buttons\":[{\"label\":\"%s\",\"url\":\"https://hakune.blog/haku-control.html\"},"
                            "{\"label\":\"%s\",\"url\":\"https://discord.gg/aEU2kUHVBv\"}]}",
         since, TR("Get haku control", "Скачать haku control", "Obtenir haku control"), TR("Join the Discord", "Discord-сервер", "Serveur Discord"));
}

// (main thread, every 3 s) effect: the one showing, NULL when the lights are off; devs: how many are lit
void discord_tick(const char *effect, int devs) {
    static long long since;
    int on = cfg_geti("discord", "on", 0) != 0, full = 0;
    if (!on && !th) return;
    QUERY_USER_NOTIFICATION_STATE q;   // a game in full screen: Discord shows the game alone
    if (on) full = SHQueryUserNotificationState(&q) == S_OK && (q == QUNS_BUSY || q == QUNS_RUNNING_D3D_FULL_SCREEN);
    if (!since) since = (long long)time(NULL);
    char act[ACT_MAX] = "";
    if (on && !full) activity(act, sizeof(act), effect, devs, since);
    AcquireSRWLockExclusive(&lk); memcpy(want, act, sizeof(want)); ReleaseSRWLockExclusive(&lk);
    InterlockedExchange(&on_now, on); InterlockedExchange(&hidden, full);
    if (!th) {
        if (!stop_ev) stop_ev = CreateEventW(NULL, TRUE, FALSE, NULL);
        if (!wake_ev) wake_ev = CreateEventW(NULL, FALSE, FALSE, NULL);
        if (!io_ev) io_ev = CreateEventW(NULL, TRUE, FALSE, NULL);
        if (!stop_ev || !wake_ev || !io_ev) return;
        th = (HANDLE)_beginthreadex(NULL, 0, run, NULL, 0, NULL);
    }
    SetEvent(wake_ev);
}

int discord_state(void) { return !on_now ? 0 : hidden ? 3 : acked ? 2 : 1; }

void discord_stop(void) {
    if (!th) return;
    SetEvent(stop_ev);
    WaitForSingleObject(th, 3000);   // the exit closes the pipe if it is still busy
}

#ifdef DISCORD_TEST
// cl /DDISCORD_TEST src\discord.c shell32.lib: the link against a made-up Discord on a pipe of its own; the real one is never called
#include <assert.h>
static int lang;
int app_lang(void) { return lang; }
int cfg_geti(const char *s, const char *k, int d) { (void)s; (void)k; return d; }
void logf_(const char *fmt, ...) { (void)fmt; }

static HANDLE srv;
static char got[4096];
static HANDLE serve(void) {
    wchar_t p[64]; swprintf(p, 64, PIPE_NAME, 3);   // not the first number: haku has to look through them
    HANDLE h = CreateNamedPipeW(p, PIPE_ACCESS_DUPLEX, PIPE_TYPE_BYTE, 1, 65536, 65536, 0, NULL);
    assert(h != INVALID_HANDLE_VALUE);
    return h;
}
static void put(DWORD op, const char *js) {
    DWORD n, h[2] = { op, (DWORD)strlen(js) };
    assert(WriteFile(srv, h, 8, &n, NULL) && WriteFile(srv, js, h[1], &n, NULL));
}
static int take(void) {   // the next frame haku sent, -1 none waiting
    DWORD n = 0, h[2];
    if (!PeekNamedPipe(srv, NULL, 0, NULL, &n, NULL) || !n) return -1;
    assert(ReadFile(srv, h, 8, &n, NULL) && n == 8 && h[1] < sizeof(got));
    assert(ReadFile(srv, got, h[1], &n, NULL) && n == h[1]);
    got[n] = 0;
    return (int)h[0];
}
static const char *answer;   // to the handshake; NULL: silence
static DWORD answer_op;
static unsigned __stdcall greet(void *a) {
    (void)a;
    ConnectNamedPipe(srv, NULL);
    DWORD n, h[2];
    assert(ReadFile(srv, h, 8, &n, NULL) && h[0] == OP_HELLO && ReadFile(srv, got, h[1], &n, NULL));
    got[n] = 0;
    if (answer) put(answer_op, answer);
    return 0;
}
static void meet(DWORD op, const char *js, const char *act, ULONGLONG now) {
    srv = serve(); answer = js; answer_op = op;
    HANDLE t = (HANDLE)_beginthreadex(NULL, 0, greet, NULL, 0, NULL);
    step(act, now);
    assert(WaitForSingleObject(t, 5000) == WAIT_OBJECT_0); CloseHandle(t);
}
#define READY "{\"cmd\":\"DISPATCH\",\"evt\":\"READY\",\"data\":{\"v\":1}}"

int main(void) {
    stop_ev = CreateEventW(NULL, TRUE, FALSE, NULL); io_ev = CreateEventW(NULL, TRUE, FALSE, NULL);
    char a[ACT_MAX], b[ACT_MAX];

    // what is shown, whole in every language and within Discord's limits (128 bytes a line, 32 letters a button)
    for (lang = 0; lang < 3; lang++) {
        activity(a, sizeof(a), "Метеорный дождь", 99, 1800000000);
        assert(strlen(a) < ACT_MAX - 1 && a[strlen(a) - 1] == '}' && strstr(a, "Метеорный дождь") && strstr(a, "99\"") && strstr(a, "\"start\":1800000000"));
        activity(b, sizeof(b), NULL, 5, 1);
        assert(!strstr(b, "\"state\"") && strstr(b, "\"details\":\"") && strstr(b, "haku-control.html"));
    }
    lang = 0;
    activity(a, sizeof(a), "Flow", 9, 1);
    assert(!strcmp(a, "{\"details\":\"Effect: Flow\",\"state\":\"Devices lit: 9\",\"timestamps\":{\"start\":1},"
                      "\"buttons\":[{\"label\":\"Get haku control\",\"url\":\"https://hakune.blog/haku-control.html\"},"
                      "{\"label\":\"Join the Discord\",\"url\":\"https://discord.gg/aEU2kUHVBv\"}]}"));
    activity(b, sizeof(b), "Lava", 9, 1);

    // no Discord: looked for again only after RETRY_MS
    ULONGLONG t = 1000000;
    step(a, t); assert(pipe_h == INVALID_HANDLE_VALUE && retry_at == t + RETRY_MS);
    srv = serve(); step(a, t + 3000); assert(pipe_h == INVALID_HANDLE_VALUE); CloseHandle(srv);

    // found: the handshake names haku, the status follows at once, and is shown only once Discord says so
    t += RETRY_MS;
    meet(OP_FRAME, READY, a, t);
    assert(strstr(got, "\"client_id\":\"" CLIENT_ID "\"") && take() == OP_FRAME && strstr(got, "SET_ACTIVITY") && strstr(got, a) && !acked);
    put(OP_FRAME, "{\"cmd\":\"SET_ACTIVITY\",\"data\":{},\"evt\":null,\"nonce\":\"1\"}");
    step(a, t + 3000); assert(acked && take() == -1);        // the same status is not sent twice
    step(b, t + 3000); assert(take() == -1);                 // a new one waits for its 5 s
    step(b, t + SEND_MS); assert(take() == OP_FRAME && strstr(got, "Lava"));
    put(OP_PING, "{\"x\":1}"); step(b, t + 6000);
    assert(take() == OP_PONG && !strcmp(got, "{\"x\":1}"));
    put(OP_FRAME, "{\"cmd\":\"SET_ACTIVITY\",\"evt\":\"ERROR\",\"data\":{\"code\":4000}}");
    step(b, t + 9000); assert(!acked && pipe_h != INVALID_HANDLE_VALUE);

    // hidden or switched off: the pipe closes, which is what takes the status away
    step("", t + 12000); assert(pipe_h == INVALID_HANDLE_VALUE && !retry_at); CloseHandle(srv);

    // back: sent again though it is the same text; then Discord quits
    t += 20000;
    meet(OP_FRAME, READY, b, t); assert(take() == OP_FRAME);
    CloseHandle(srv); step(b, t + 3000); assert(pipe_h == INVALID_HANDLE_VALUE);

    // turned away, a frame longer than any of Discord's, and one that says nothing: the link is let go, no crash, no hang
    t += RETRY_MS;
    meet(OP_CLOSE, "{\"code\":4000,\"message\":\"Invalid Client ID\"}", b, t); assert(pipe_h == INVALID_HANDLE_VALUE); CloseHandle(srv);
    t += RETRY_MS;
    meet(OP_FRAME, READY, b, t); take();
    DWORD n, bad[2] = { OP_FRAME, 0x7fffffff }; assert(WriteFile(srv, bad, 8, &n, NULL));
    step(b, t + 3000); assert(pipe_h == INVALID_HANDLE_VALUE); CloseHandle(srv);
    t += RETRY_MS;
    ULONGLONG at = GetTickCount64();
    meet(OP_FRAME, NULL, b, t); assert(pipe_h == INVALID_HANDLE_VALUE && GetTickCount64() - at < IO_MS + 2000); CloseHandle(srv);
    // haku closing does not wait for a silent Discord
    SetEvent(stop_ev); at = GetTickCount64(); t += RETRY_MS;
    meet(OP_FRAME, NULL, b, t); assert(pipe_h == INVALID_HANDLE_VALUE && GetTickCount64() - at < 1000);

    assert(!discord_state()); on_now = 1; assert(discord_state() == 1); acked = 1; assert(discord_state() == 2); hidden = 1; assert(discord_state() == 3);
    printf("discord: ok\n");
    return 0;
}
#endif

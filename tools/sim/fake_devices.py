# SPDX-License-Identifier: GPL-3.0-only
"""Fake LAN lights for testing haku control without the hardware.

    python tools/sim/fake_devices.py            # all fakes on this PC
    python tools/sim/fake_devices.py wled hue   # only some

Every fake prints what it receives (frames per second, a sample colour), so a dev build of haku control
(build.cmd dev) can be pointed at them. Addresses to add in the app:
    WLED     127.0.0.1:8080  (real WLED uses port 80; mDNS answers point there when port 80 is free)
    OpenRGB  127.0.0.1       (port 6742: keyboard, fan hub, graphics card, memory, board, then 60% / 75% / full-size
                              keyboards; --orgb-shuffle reverses them, --orgb-port=6743 when a real OpenRGB holds 6742;
                              --orgb-test adds the odd ones tools/sim/orgb_test.c checks)
    Govee    127.0.0.1       (scan answers on UDP 4002, commands on 4003)
    LIFX     127.0.0.1       (UDP 56700)
    WiZ      127.0.0.1       (UDP 38899)
    Yeelight 127.0.0.1       (TCP 55443, music mode)
    Hue      127.0.0.1:8081  (pairing succeeds on the second try, 3 colour lights)
    Elgato   127.0.0.1       (Key Light, HTTP 9123, found by mDNS) and 127.0.0.1:9124 (Light Strip, colour)
    Divoom   127.0.0.1:8082  (Times Gate, LocalToken 1234), 127.0.0.1:8083 (Times Frame)
    Magic Home 127.0.0.1    (RGBW controller, TCP 5577, found by UDP 48899) and 127.0.0.1:5578 (an addressable
                             model it must refuse)
    Shelly   127.0.0.1:8090 (RGBW2, colour mode), 127.0.0.1:8091 (Plus RGBW PM, rgbw profile; on port 80 too when
             it is free, found by mDNS), 127.0.0.1:8092 (RGBW2 in white mode: refused), 127.0.0.1:8093 (Bulb RGBW)
    Kasa     127.0.0.1      (KL130 colour bulb, off, TCP 9999, found by UDP 9999), 127.0.0.1:9998 (KL430 strip, on),
             127.0.0.1:9997 (KL110 white bulb: refused), 127.0.0.1:9996 (HS100 plug: not a light)
    Razer    Synapse's Chroma REST API on 127.0.0.1:54235 (found by Scan network; sessions on 54237)
    SteelSeries GG's GameSense on 127.0.0.1:51248: set [steelseries] address=127.0.0.1:51248 in the dev settings
             (the real address comes from %PROGRAMDATA%; --gg-old answers 404 to /supports_multiple_game_events)
    Logitech: not here, see fake_logiled.c (a stand-in for G HUB's LED library)
"""
import json, os, select, socket, struct, sys, threading, time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

LOCK = threading.Lock()
def log(tag, msg):
    with LOCK:
        print(f'{time.strftime("%H:%M:%S")} [{tag}] {msg}', flush=True)

class Rate:
    """Counts frames and prints the rate once a second."""
    def __init__(self, tag): self.tag, self.n, self.t, self.last = tag, 0, time.time(), ''
    def hit(self, sample):
        self.n += 1; self.last = sample
        now = time.time()
        if now - self.t >= 1:
            log(self.tag, f'{self.n / (now - self.t):.1f} frames/s  {sample}')
            self.n, self.t = 0, now

def own_ip():
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        s.connect(('10.255.255.255', 1)); return s.getsockname()[0]
    except OSError:
        return '127.0.0.1'
    finally:
        s.close()

def mcast_socket(group, port):
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM, socket.IPPROTO_UDP)
    s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    s.bind(('', port))
    mreq = struct.pack('4s4s', socket.inet_aton(group), socket.inet_aton(own_ip()))
    try: s.setsockopt(socket.IPPROTO_IP, socket.IP_ADD_MEMBERSHIP, mreq)
    except OSError as e: log('mcast', f'join {group} failed: {e}')
    return s

# ------------------------------------------------------------------ WLED
WLED = {'on': True, 'leds': 60}

class WledHttp(BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def reply(self, obj):
        b = json.dumps(obj).encode()
        self.send_response(200); self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(b))); self.end_headers(); self.wfile.write(b)
    def do_GET(self):
        if self.path == '/json/info':
            self.reply({'ver': '0.14.4', 'name': 'Fake WLED', 'arch': 'esp32', 'leds': {'count': WLED['leds'], 'rgbw': False}, 'fxcount': 187})
        elif self.path == '/json/state':
            self.reply({'on': WLED['on'], 'bri': 128})
        else:
            self.send_error(404)
    def do_POST(self):
        body = self.rfile.read(int(self.headers.get('Content-Length', 0))).decode()
        log('wled', f'POST {self.path} {body}')
        try:
            js = json.loads(body)
            if 'on' in js: WLED['on'] = js['on']
        except ValueError: pass
        self.reply({'success': True})

def wled_udp():
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM); s.bind(('', 21324))
    r = Rate('wled udp')
    while True:
        d, _ = s.recvfrom(2000)
        if d[0] == 4:
            start = d[2] << 8 | d[3]; n = (len(d) - 4) // 3
            r.hit(f'DNRGB timeout={d[1]} start={start} leds={n} first=#{d[4:7].hex()}')
        else:
            r.hit(f'protocol {d[0]} len {len(d)}')

def mdns_responder(services):
    """Answers legacy-unicast mDNS PTR queries for the given service labels (b'_wled', b'_hue')."""
    s = mcast_socket('224.0.0.251', 5353)
    while True:
        d, addr = s.recvfrom(1500)
        if len(d) < 12 or d[2] & 0x80: continue
        for label in services:
            if bytes([len(label)]) + label in d:
                # minimal answer: header (response, 1 answer) + the question name as a PTR record
                q = d[12:]
                end = q.index(0) + 1
                name = q[:end]
                ans = name + struct.pack('>HHIH', 12, 1, 120, len(name)) + name
                pkt = struct.pack('>HHHHHH', struct.unpack('>H', d[:2])[0], 0x8400, 0, 1, 0, 0) + ans
                s.sendto(pkt, addr)
                log('mdns', f'answered {label.decode()} to {addr}')

# ------------------------------------------------------------------ OpenRGB SDK (protocols 0 to 3, answering as OpenRGB 1.0)
def orgb_str(s):
    b = s.encode() + b'\0'
    return struct.pack('<H', len(b)) + b

# modes: (name, colour mode: 1 per LED, 2 mode specific, 0 none; colours); zones: (name, LEDs, matrix, resizable)
MODES = [('Direct', 1, 0), ('Static', 1, 1), ('Breathing', 1, 2)]
class orgb_controller:
    """A controller; its active mode follows UPDATEMODE (unless stuck), and the commands it gets are counted.
    bright: its modes' least and most brightness. direct: the zones that show the frames; flashed: frames for another one."""
    def __init__(self, name, ctype, nleds, matrix, modes=MODES, active=1, loc='HID: fake', zones=None, bright=(0, 0)):
        self.name, self.ctype, self.modes, self.active, self.loc, self.bright = name, ctype, modes, active, loc, bright
        self.zones = zones or [('Main', nleds - 4, matrix, False), ('Logo', 4, None, False)]
        self.stuck, self.counts, self.last, self.slow, self.direct, self.flashed = False, {}, 0, 0, set(), 0
    def mode(self, i, proto):   # protocol 3 added the brightness: least and most, then the one set
        (mname, cm, ncol), (lo, hi) = self.modes[i], self.bright
        b, now = (struct.pack('<II', lo, hi), struct.pack('<I', hi)) if proto >= 3 else (b'', b'')
        return orgb_str(mname) + struct.pack('<iIII', i, 0, 0, 0) + b + struct.pack('<III', min(ncol, 1), ncol, 0) + now + struct.pack('<II', 0, cm) + struct.pack('<H', ncol)
    def takes(self, i, desc, proto):
        """OpenRGB 1.0 takes a mode only when its name and its brightness limits are the controller's own (and says nothing);
        a client below protocol 3 sends no brightness, which counts as 0."""
        if i >= len(self.modes): return False
        n = 2 + struct.unpack('<H', desc[:2])[0]
        lo, hi = struct.unpack('<II', desc[n + 16:n + 24]) if proto >= 3 else (0, 0)
        now = struct.unpack('<I', desc[n + 36:n + 40])[0] if proto >= 3 else 0
        return desc[:n] == orgb_str(self.modes[i][0]) and (lo, hi) == self.bright and lo <= now <= hi
    def data(self, proto=0):
        body = struct.pack('<i', self.ctype) + orgb_str(self.name) + (orgb_str('fake vendor') if proto >= 1 else b'')
        body += orgb_str('fake device') + orgb_str('1.0') + orgb_str('SN1') + orgb_str(self.loc)
        body += struct.pack('<Hi', len(self.modes), self.active)
        for i, (_, _, ncol) in enumerate(self.modes): body += self.mode(i, proto) + b'\x11\x22\x33\x00' * ncol
        body += struct.pack('<H', len(self.zones))
        for zname, cnt, mtx, resizable in self.zones:
            body += orgb_str(zname) + struct.pack('<iIII', 1, 0 if resizable else cnt, 60 if resizable else cnt, cnt)
            if mtx:
                h, w = mtx
                body += struct.pack('<HII', 8 + 4 * h * w, h, w) + b''.join(struct.pack('<I', i) for i in range(h * w))
            else:
                body += struct.pack('<H', 0)
        nleds = sum(z[1] for z in self.zones)
        body += struct.pack('<H', nleds) + b''.join(orgb_str(f'Key {i}') + struct.pack('<I', i) for i in range(nleds))
        body += struct.pack('<H', nleds) + b''.join(struct.pack('<I', 0x00FF8000) for _ in range(nleds))
        return struct.pack('<I', 4 + len(body)) + body

ORGB_CTRL = [orgb_controller('Fake Keyboard', 5, 24, (4, 5)), orgb_controller('Fake Fan Hub', 3, 12, None),
             orgb_controller('ASUS TUF RTX 4070', 2, 8, None), orgb_controller('Corsair Vengeance RGB Pro', 1, 10, None),
             orgb_controller('ASUS ROG STRIX B550-F GAMING', 0, 12, None),
             orgb_controller('Fake 60% Keyboard', 5, 61, None), orgb_controller('Fake 75% Keyboard', 5, 84, None),
             orgb_controller('Fake Full Keyboard', 5, 104, None)]
if '--orgb-test' in sys.argv:   # 8: one steady colour only, 9: no mode haku can set, 10/11: same-named sticks, 12: ARGB headers, 13: a graphics card on I2C, 14: ARGB headers with no LEDs yet
    ORGB_CTRL += [orgb_controller('Test Static Only', 0, 6, None, [('Static', 2, 1), ('Breathing', 2, 1)], bright=(1, 10)),
                  orgb_controller('Test No Mode', 1, 6, None, [('Rainbow', 0, 0)], active=0),
                  orgb_controller('Test Stick', 1, 6, None, loc='I2C: PIIX4, address 0x58'),
                  orgb_controller('Test Stick', 1, 6, None, loc='I2C: PIIX4, address 0x59'),
                  orgb_controller('Test Board', 0, 0, None, zones=[('Header 1', 10, None, True), ('Header 2', 10, None, True)]),
                  orgb_controller('Test GPU', 2, 8, None, [('Static', 1, 0), ('Direct', 1, 0)], 0, 'I2C: AMD ADL, address 0x75', bright=(1, 10)),
                  orgb_controller('Test Aura', 0, 0, None, loc='HID: \\\\?\\HID#VID_0B05&PID_1AA6&MI_02#fake',
                                  zones=[('Aura Mainboard', 4, None, False)] + [(f'Header {i}', 0, None, True) for i in (1, 2, 3)])]
    sys.argv.remove('--orgb-test')
ORGB_PORT = 6742
for a in [a for a in sys.argv if a.startswith('--orgb-port=')]:
    ORGB_PORT = int(a.split('=')[1]); sys.argv.remove(a)
if '--orgb-shuffle' in sys.argv:   # OpenRGB found its devices in another order: haku finds them again by name
    ORGB_CTRL.reverse()
    sys.argv.remove('--orgb-shuffle')

ORGB_LIVE = {}      # every client's connection: is it waiting for the next packet
ORGB_OLD = [False]  # as OpenRGB before 0.5: knows no protocol versions
def orgb_settle(but):
    """Waits (10 s at most) until everything the other clients sent has been handled: nothing left to read, nobody busy."""
    end = time.time() + 10
    while time.time() < end:
        try:
            others = [x for x in list(ORGB_LIVE) if x is not but]
            if not others or not select.select(others, [], [], 0)[0] and all(ORGB_LIVE.get(x, True) for x in others): return
        except (OSError, ValueError): pass   # one closed just now
        time.sleep(.001)

def orgb_client(c, addr):
    rates = {}; proto = 0
    def recv(n):
        b = b''
        while len(b) < n:
            x = c.recv(n - len(b))
            if not x: raise ConnectionError
            b += x
        return b
    try:
        while True:
            ORGB_LIVE[c] = True; select.select([c], [], []); ORGB_LIVE[c] = False   # (in this order: see orgb_settle)
            h = recv(16)
            if h[:4] != b'ORGB': log('openrgb', 'bad magic'); return
            dev, pid, size = struct.unpack('<III', h[4:])
            data = recv(size) if size else b''
            def out(pid2, dev2, payload):
                c.sendall(b'ORGB' + struct.pack('<III', dev2, pid2, len(payload)) + payload)
            if pid == 50: log('openrgb', f'client name {data.rstrip(bytes(1)).decode()}')
            elif pid == 0: out(0, 0, struct.pack('<I', len(ORGB_CTRL)))
            elif pid == 1: out(1, dev, ORGB_CTRL[dev].data(struct.unpack('<I', data)[0] if size == 4 and not ORGB_OLD[0] else 0))
            elif pid == 40 and not ORGB_OLD[0]: proto = struct.unpack('<I', data)[0]; out(40, 0, struct.pack('<I', 6))
            elif pid >= 9000:   # test only (orgb_test.c): 9000 the commands counted since the last ask and the colour shown,
                x = ORGB_CTRL[dev]  # 9001 mode commands ignored or not, 9002 OpenRGB changed the mode itself,
                if pid == 9000:
                    orgb_settle(c)
                    out(9000, dev, struct.pack('<IIIIII', *(x.counts.get(i, 0) for i in (1100, 1101, 1050, 1051)), x.last, x.flashed)); x.counts = {}; x.flashed = 0
                elif pid == 9001: x.stuck = bool(data[0])
                elif pid == 9002: x.active = data[0]
                elif pid == 9003: c.close(); return   # 9003 the connection dropped,
                elif pid == 9004: x.slow = data[0] / 1000   # 9004 the ms its LEDs take a frame,
                elif pid == 9005: ORGB_OLD[0] = bool(data[0])   # 9005 an old OpenRGB from now on,
                elif pid == 9006: orgb_settle(c); out(9006, dev, b'')   # 9006 answered once all the others sent is handled
            else:
                x = ORGB_CTRL[dev] if dev < len(ORGB_CTRL) else None
                if x: x.counts[pid] = x.counts.get(pid, 0) + 1
                if pid == 1100:
                    log('openrgb', f'controller {dev}: custom mode')
                    if x and not x.stuck: x.active = next((i for i, m in enumerate(x.modes) if m[0] in ('Direct', 'Custom', 'Static')), x.active)
                elif pid == 1101:
                    i = struct.unpack('<I', data[4:8])[0]
                    ok = x and not x.stuck and (ORGB_OLD[0] or x.takes(i, data[8:], proto))
                    log('openrgb', f'controller {dev}: mode {i}' + ('' if ok else ' ignored'))
                    if ok:   # put on the zones that have LEDs, as OpenRGB does it on an ASUS board
                        x.active = i; x.direct = {z for z, y in enumerate(x.zones) if y[1]} if x.modes[i][0] in ('Direct', 'Custom') else set()
                    if x and i < len(x.modes) and x.modes[i][2]: x.last = struct.unpack('<I', data[-4:])[0]   # the colour it shows: the mode's last
                elif pid == 1000:
                    z, n = struct.unpack('<II', data)
                    if x and x.zones[z][3]: x.zones[z] = (x.zones[z][0], n, None, True)
                elif pid in (1050, 1051):
                    z = 4 if pid == 1051 else 0
                    if x and z and struct.unpack('<I', data[4:8])[0] not in x.direct: x.flashed += 1
                    n = struct.unpack('<H', data[4 + z:6 + z])[0]
                    first = data[6 + z:10 + z]
                    if x and x.slow: time.sleep(x.slow)
                    if x and n: x.last = struct.unpack('<I', first)[0]
                    rates.setdefault((dev, pid), Rate(f'openrgb {dev}')).hit(f'{n} colours, first=#{first[:3].hex()}')
                else: log('openrgb', f'packet {pid} ({size} bytes)')
    except (ConnectionError, OSError):
        log('openrgb', f'client {addr} gone')
    finally: ORGB_LIVE.pop(c, None); c.close()

def openrgb():
    s = socket.socket(); s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    s.bind(('127.0.0.1', ORGB_PORT)); s.listen()
    while True:
        c, a = s.accept()
        threading.Thread(target=orgb_client, args=(c, a), daemon=True).start()

# ------------------------------------------------------------------ Govee LAN
GOVEE = {'onOff': 1, 'brightness': 70, 'color': {'r': 255, 'g': 120, 'b': 0}, 'colorTemInKelvin': 0}

def govee():
    scan = mcast_socket('239.255.255.250', 4001)
    ctl = socket.socket(socket.AF_INET, socket.SOCK_DGRAM); ctl.bind(('', 4003))
    tx = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    def scanner():
        while True:
            d, addr = scan.recvfrom(1500)
            if b'"scan"' in d:
                rep = {'msg': {'cmd': 'scan', 'data': {'ip': '127.0.0.1', 'device': 'AA:BB:CC:DD:EE:FF:00:11', 'sku': 'H6076',
                                                       'bleVersionHard': '3.01.01', 'wifiVersionSoft': '1.02.03'}}}
                tx.sendto(json.dumps(rep).encode(), (addr[0], 4002)); log('govee', f'scan from {addr[0]}')
    threading.Thread(target=scanner, daemon=True).start()
    r = Rate('govee')
    while True:
        d, addr = ctl.recvfrom(1500)
        js = json.loads(d)['msg']
        if js['cmd'] == 'devStatus':
            tx.sendto(json.dumps({'msg': {'cmd': 'devStatus', 'data': GOVEE}}).encode(), (addr[0], 4002)); log('govee', 'devStatus')
        elif js['cmd'] == 'colorwc': r.hit(f'colour {js["data"]["color"]}')
        else: log('govee', f'{js["cmd"]} {js["data"]}')

# ------------------------------------------------------------------ LIFX
def lifx():
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM); s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    s.bind(('', 56700))
    state = {'hsbk': (0, 0, 40000, 3500), 'power': 65535}
    r = Rate('lifx')
    def reply(addr, source, seq, typ, payload):
        hdr = struct.pack('<HHI8s6sBBQHH', 36 + len(payload), 1024 | 0x1000, source, b'\xd0\x73\xd5\x00\x00\x01\x00\x00', b'\0' * 6, 0, seq, 0, typ, 0)
        s.sendto(hdr + payload, addr)
    while True:
        d, addr = s.recvfrom(1500)
        if len(d) < 36: continue
        size, proto, source, target, _, flags, seq, _, typ, _ = struct.unpack('<HHI8s6sBBQHH', d[:36])
        p = d[36:]
        if typ == 2: reply(addr, source, seq, 3, struct.pack('<BI', 1, 56700)); log('lifx', f'GetService from {addr[0]}')
        elif typ == 101:
            label = b'Fake LIFX'.ljust(32, b'\0')
            reply(addr, source, seq, 107, struct.pack('<HHHHhH', *state['hsbk'], 0, state['power']) + label + b'\0' * 8)
        elif typ == 102: h, sat, b, k = struct.unpack('<HHHH', p[1:9]); r.hit(f'hsbk {h} {sat} {b} {k}')
        elif typ == 117: log('lifx', f'power {struct.unpack("<H", p[:2])[0]}')
        else: log('lifx', f'type {typ}')

# ------------------------------------------------------------------ WiZ
def wiz():
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM); s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    s.bind(('', 38899))
    pilot = {'mac': 'a8bb50c0ffee', 'rssi': -50, 'state': True, 'sceneId': 11, 'speed': 100, 'temp': 2700, 'dimming': 60}
    r = Rate('wiz')
    while True:
        d, addr = s.recvfrom(1500)
        try: js = json.loads(d)
        except ValueError: continue
        m, p = js.get('method'), js.get('params', {})
        def out(res): s.sendto(json.dumps({'method': m, 'env': 'pro', 'result': res}).encode(), addr)
        if m == 'registration': out({'mac': pilot['mac'], 'success': True}); log('wiz', f'registration from {addr[0]}')
        elif m == 'getSystemConfig': out({'mac': pilot['mac'], 'moduleName': 'ESP01_SHRGB_03', 'fwVersion': '1.25.0', 'homeId': 1})
        elif m == 'getPilot': out(pilot); log('wiz', 'getPilot')
        elif m == 'setPilot':
            out({'success': True})
            if 'r' in p: r.hit(f"rgb {p['r']} {p['g']} {p['b']} dim {p['dimming']}")
            else: log('wiz', f'setPilot {p}')

# ------------------------------------------------------------------ Yeelight
def yeelight():
    ssdp = mcast_socket('239.255.255.250', 1982)
    def search():
        while True:
            d, addr = ssdp.recvfrom(1500)
            if b'M-SEARCH' in d:
                rep = ('HTTP/1.1 200 OK\r\nCache-Control: max-age=3600\r\nLocation: yeelight://127.0.0.1:55443\r\n'
                       'id: 0x000000000015243f\r\nmodel: color\r\nfw_ver: 18\r\nsupport: get_prop set_rgb set_bright set_power set_music\r\n'
                       'power: on\r\nbright: 100\r\ncolor_mode: 2\r\nct: 4000\r\nrgb: 16711680\r\nname: Fake Yeelight\r\n\r\n')
                ssdp.sendto(rep.encode(), addr); log('yeelight', f'search from {addr}')
    threading.Thread(target=search, daemon=True).start()
    srv = socket.socket(); srv.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1); srv.bind(('', 55443)); srv.listen()
    def lines(c):
        buf = b''
        while True:
            x = c.recv(4096)
            if not x: return
            buf += x
            while b'\r\n' in buf:
                ln, buf = buf.split(b'\r\n', 1)
                if ln: yield json.loads(ln)
    def music(ip, port):
        m = socket.create_connection((ip, port), timeout=3)
        log('yeelight', f'music mode connected to {ip}:{port}')
        r = Rate('yeelight music')
        try:
            for js in lines(m): r.hit(f'{js["method"]} {js["params"]}')
        except OSError: pass
        log('yeelight', 'music connection closed')
    def client(c):
        try:
            for js in lines(c):
                m = js['method']
                if m == 'get_prop': res = ['on', '100', '16711680', '4000', '2']
                else: res = ['ok']
                c.sendall((json.dumps({'id': js['id'], 'result': res}) + '\r\n').encode())
                log('yeelight', f'{m} {js["params"]}')
                if m == 'set_music' and js['params'][0] == 1:
                    threading.Thread(target=music, args=(js['params'][1], js['params'][2]), daemon=True).start()
        except (OSError, ValueError): pass
    while True:
        c, _ = srv.accept()
        threading.Thread(target=client, args=(c,), daemon=True).start()

# ------------------------------------------------------------------ Hue bridge
HUE = {'tries': 0, 'user': 'fakeuser0123456789'}
HUE_LIGHTS = {str(i): {'state': {'on': True, 'bri': 200, 'xy': [0.4, 0.4], 'ct': 300, 'colormode': 'xy', 'reachable': True},
                       'type': 'Extended color light', 'name': f'Lamp {i}'} for i in (1, 2, 4)}
HUE_LIGHTS['3'] = {'state': {'on': True, 'bri': 100, 'ct': 300, 'colormode': 'ct'}, 'type': 'Color temperature light', 'name': 'White lamp'}
HUE_RATE = Rate('hue')

class HueHttp(BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def reply(self, obj):
        b = json.dumps(obj).encode()
        self.send_response(200); self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(b))); self.end_headers(); self.wfile.write(b)
    def do_GET(self):
        if self.path == '/api/config': self.reply({'name': 'Fake Hue', 'bridgeid': '001788FFFE000000', 'modelid': 'BSB002', 'apiversion': '1.60.0'})
        elif self.path == f'/api/{HUE["user"]}/lights': self.reply(HUE_LIGHTS)
        elif self.path.endswith('/lights'): self.reply([{'error': {'type': 1, 'description': 'unauthorized user'}}])
        else: self.send_error(404)
    def do_POST(self):
        self.rfile.read(int(self.headers.get('Content-Length', 0)))
        HUE['tries'] += 1
        if HUE['tries'] < 2:
            log('hue', 'pairing: link button not pressed'); self.reply([{'error': {'type': 101, 'description': 'link button not pressed'}}])
        else:
            log('hue', 'pairing: ok'); self.reply([{'success': {'username': HUE['user']}}])
    def do_PUT(self):
        body = self.rfile.read(int(self.headers.get('Content-Length', 0))).decode()
        HUE_RATE.hit(f'{self.path.split("/")[4]} {body}')
        self.reply([{'success': {}}])

# ------------------------------------------------------------------ Elgato (Key Light / Light Strip)
def elgato_http(product, colour):
    state = {'on': 1, 'brightness': 40, 'hue': 30.0, 'saturation': 60.0} if colour else {'on': 1, 'brightness': 40, 'temperature': 213}
    rate = Rate('elgato ' + ('strip' if colour else 'key'))
    class H(BaseHTTPRequestHandler):
        def log_message(self, *a): pass
        def reply(self, obj):
            b = json.dumps(obj).encode()
            self.send_response(200); self.send_header('Content-Type', 'application/json')
            self.send_header('Content-Length', str(len(b))); self.end_headers(); self.wfile.write(b)
        def do_GET(self):
            if self.path == '/elgato/accessory-info':
                self.reply({'productName': product, 'hardwareBoardType': 70 if colour else 53, 'firmwareBuildNumber': 218,
                            'firmwareVersion': '1.0.3', 'serialNumber': 'CW00SIM000', 'displayName': '', 'features': ['lights']})
            elif self.path == '/elgato/lights': self.reply({'numberOfLights': 1, 'lights': [state]})
            else: self.send_error(404)
        def do_PUT(self):
            body = json.loads(self.rfile.read(int(self.headers.get('Content-Length', 0))) or b'{}')
            if self.path != '/elgato/lights' or 'lights' not in body: self.send_error(400); return
            state.update(body['lights'][0])
            l = state
            k = f"{round(1e6 / l['temperature'])} K" if 'temperature' in l else f"hue {l['hue']} sat {l['saturation']}"
            rate.hit(f"on={l['on']} bri={l['brightness']} {k}")
            self.reply({'numberOfLights': 1, 'lights': [state]})
    return H

# ------------------------------------------------------------------ Divoom Times Gate (hardware 400: POST /post)
DIVOOM_TOKEN = 1234
GATE_SCREEN = {'on': 1}
DIVOOM_RATE = Rate('divoom')

class DivoomHttp(BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def reply(self, obj):
        b = json.dumps(obj).encode()
        self.send_response(200); self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(b))); self.end_headers(); self.wfile.write(b)
    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers.get('Content-Length', 0))) or b'{}')
        if self.path == '/Channel/MyClockGetList':   # Divoom's cloud list of dials ([divoom] clocks_url= points here)
            self.reply({'ReturnCode': 0, 'ClockList': [{'ClockId': 923, 'ClockName': 'Pixel Cat', 'ImagePixelId': '', 'ClockType': 0, 'Position': 1},
                                                       {'ClockId': 1044, 'ClockName': 'Cyber Calendar', 'ImagePixelId': '', 'ClockType': 0, 'Position': 2}]})
            return
        if self.path == '/Device/ReturnSameLANDevice':   # Divoom's cloud list ([divoom] lan_url= points here)
            self.reply({'ReturnCode': 0, 'ReturnMessage': '', 'DeviceList': [
                {'DeviceName': 'Times Gate', 'DeviceId': 585010, 'DevicePrivateIP': '127.0.0.1:8082', 'DeviceMac': 'a8032a000000', 'Hardware': 400}]})
            return
        if self.path != '/post': self.send_error(404); return
        if body.get('LocalToken') != DIVOOM_TOKEN: log('divoom', f"refused {body.get('Command')}: token {body.get('LocalToken')}"); self.reply({'error_code': 'DeviceToken is err'}); return
        c = body.get('Command')
        if c == 'Channel/GetAllConf':
            self.reply({'error_code': 0, 'Brightness': 80, 'RotationFlag': 0, 'ClockTime': 60, 'GalleryTime': 60, 'LightSwitch': 1})
        elif c == 'Channel/SetRGBInfo':
            DIVOOM_RATE.hit(f"on={body['OnOff']} {body['Color']} bri={body['Brightness']} zone={body['SelectLightIndex']} fx={[x['SelectEffect'] for x in body['LightList']]}")
            if not GATE_SCREEN['on']: GATE_SCREEN['on'] = 1; log('divoom', 'screens on=1 (woken by the light command, as a real one seemed to)')
            self.reply({'error_code': 0})
        elif c == 'Channel/OnOffScreen':
            GATE_SCREEN['on'] = body.get('OnOff')
            log('divoom', f"screens on={body.get('OnOff')}")
            self.reply({'error_code': 0})
        else: self.reply({'error_code': 1})

# Divoom Times Frame: POST or GET with the JSON as its body, answers {"ReturnCode": ...} pretty-printed with tabs;
# its light (the DIVOOM letters and the bars under them) takes Channel/SetAmbientLight, as a real one did
FRAME_LIGHT = {'Brightness': 0, 'ColorCycle': 0, 'EqOnOff': 0, 'Color': '#000000', 'SelectEffect': 0}
FRAME_SCREEN = {'clock': 923, 'on': 1, 'custom': False}

class DivoomFrameHttp(DivoomHttp):
    def reply(self, obj):   # pretty-printed with tabs, as the real one answers
        b = json.dumps(obj, indent='\t', separators=(',', ':\t')).encode()
        self.send_response(200); self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(b))); self.end_headers(); self.wfile.write(b)
    def do_POST(self): self.do_GET()
    def do_GET(self):
        body = json.loads(self.rfile.read(int(self.headers.get('Content-Length', 0))) or b'{}')
        if self.path != '/divoom_api': self.send_error(404); return
        c = body.get('Command')
        head = {'Command': c, 'DeviceId': 300256986, 'PacketFlag': 1788914207, 'DeviceType': 'Frame', 'ReturnCode': 0, 'ReturnMessage': ''}
        if c == 'Channel/GetAllConf': self.reply(head)
        elif c == 'Channel/GetAmbientLight': self.reply({**head, **FRAME_LIGHT})
        elif c == 'Channel/GetClockInfo': self.reply({**head, 'ClockId': FRAME_SCREEN['clock'], 'Brightness': 90})
        elif c == 'Channel/OnOffScreen' and os.environ.get('FAKE_FRAME_NO_SCREEN_OFF'):   # (to test haku's other way)
            log('divoom-frame', 'refused Channel/OnOffScreen'); self.reply({'ReturnCode': 1, 'ReturnMessage': 'Only accept JSON parameters'})
        elif c == 'Channel/SetBrightness':
            FRAME_SCREEN['bri'] = body.get('Brightness'); log('divoom-frame', f"screen brightness={body.get('Brightness')}"); self.reply(head)
        elif c in ('Channel/SetClockSelectId', 'Channel/OnOffScreen', 'Device/EnterCustomControlMode', 'Device/UpdateDisplayItems', 'Device/ExitCustomControlMode'):
            if c == 'Channel/SetClockSelectId': FRAME_SCREEN['clock'] = body.get('ClockId')
            if c == 'Channel/OnOffScreen': FRAME_SCREEN['on'] = body.get('OnOff')
            if c == 'Device/EnterCustomControlMode': FRAME_SCREEN['custom'] = True
            if c == 'Device/ExitCustomControlMode': FRAME_SCREEN['custom'] = False
            texts = [x.get('TextMessage') for x in body.get('DispList', []) if x.get('TextMessage')]
            log('divoom-frame', f"{c} clock={FRAME_SCREEN['clock']} on={FRAME_SCREEN['on']} custom={FRAME_SCREEN['custom']} {texts if texts else ''}")
            self.reply(head)
        elif c == 'Channel/SetAmbientLight':
            for k in FRAME_LIGHT:
                if k in body: FRAME_LIGHT[k] = body[k]
            DIVOOM_RATE.hit(f"frame fx={FRAME_LIGHT['SelectEffect']} {FRAME_LIGHT['Color']} bri={FRAME_LIGHT['Brightness']}")
            self.reply(head)
        else: log('divoom-frame', f"unknown {c}"); self.reply({'ReturnCode': 1, 'ReturnMessage': 'Only accept JSON parameters'})

# ------------------------------------------------------------------ Razer Synapse (Chroma SDK REST API)
RAZER = {'session': 0, 'beat': 0}
RAZER_RATE = {}

class RazerHttp(BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def reply(self, obj, code=200):
        b = json.dumps(obj).encode()
        self.send_response(code); self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(b))); self.end_headers(); self.wfile.write(b)
    def body(self):
        n = int(self.headers.get('Content-Length', 0))
        return json.loads(self.rfile.read(n) or b'{}') if n else {}
    def do_GET(self):
        if self.path == '/razer/chromasdk': self.reply({'core': '3.36.1', 'device': '3.36.1', 'version': '3.36.1'})
        else: self.send_error(404)
    def do_POST(self):
        b = self.body()
        if self.path != '/razer/chromasdk': self.send_error(404); return
        RAZER['session'] += 1
        log('razer', f"session {RAZER['session']} for {b.get('title')} ({', '.join(b.get('device_supported', []))})")
        self.reply({'sessionid': RAZER['session'], 'uri': 'http://localhost:54237/chromasdk'})
    def do_PUT(self):
        b = self.body()
        dev = self.path.rsplit('/', 1)[-1]
        if dev == 'heartbeat': RAZER['beat'] += 1; self.reply({'tick': RAZER['beat']}); return
        p = b.get('param')
        first = p[0][0] if p and isinstance(p[0], list) else p[0] if p else None
        shape = f'{len(p)}x{len(p[0])}' if p and isinstance(p[0], list) else str(len(p or []))
        if dev not in RAZER_RATE: RAZER_RATE[dev] = Rate('razer-' + dev)
        RAZER_RATE[dev].hit(f"{b.get('effect')} {shape} first=#{first or 0:06x} (BGR)")
        self.reply({'result': 0})
    def do_DELETE(self):
        log('razer', f'session ended ({self.path})'); self.reply({'result': 0})

# ------------------------------------------------------------------ SteelSeries GG (GameSense)
GG_OLD = '--gg-old' in sys.argv
if GG_OLD: sys.argv.remove('--gg-old')
GG_RATE = {}

class GameSenseHttp(BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def reply(self, obj, code=200):
        b = json.dumps(obj).encode()
        self.send_response(code); self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(b))); self.end_headers(); self.wfile.write(b)
    def do_GET(self):
        if self.path == '/supports_multiple_game_events' and not GG_OLD: self.reply({})
        else: self.send_error(404)
    def event(self, e):
        f = e.get('data', {}).get('frame', {})
        name = e.get('event')
        if name not in GG_RATE: GG_RATE[name] = Rate('gg-' + name)
        if 'bitmap' in f: GG_RATE[name].hit(f"bitmap {len(f['bitmap'])} first={f['bitmap'][0]}")
        else: GG_RATE[name].hit(f"{len(f)} colours c0={f.get('c0')}")
    def do_POST(self):
        b = json.loads(self.rfile.read(int(self.headers.get('Content-Length', 0))) or b'{}')
        if self.path == '/bind_game_event':
            hs = b.get('handlers', [])
            bad = [h for h in hs if h.get('mode') not in ('bitmap', 'context-color')]
            log('gg', f"bind {b.get('event')}: {len(hs)} handlers ({hs[0].get('device-type')}, zones {hs[0].get('zone')}..{hs[-1].get('zone')}){' BAD' if bad else ''}")
            self.reply({'game': b.get('game')})
        elif self.path in ('/game_metadata', '/stop_game', '/game_heartbeat'):
            log('gg', f"{self.path} {b}"); self.reply({})
        elif self.path == '/game_event': self.event(b); self.reply({})
        elif self.path == '/multiple_game_events' and not GG_OLD:
            for e in b.get('events', []): self.event(e)
            self.reply({})
        else: self.send_error(404)

# ------------------------------------------------------------------ Magic Home
def magichome(port=5577, model=0x06):
    """A Magic Home RGBW controller (model 0x06, running built-in effect 25): the 14-byte state, power, levels, effects; every checksum checked.
    The one on 5578 is an addressable model (0xA1) the driver must refuse."""
    st = {'power': 0x23, 'pattern': 0x25, 'delay': 0x10, 'rgb': (10, 20, 30), 'warm': 40, 'cool': 0}
    tag = 'magichome' if port == 5577 else f'magichome:{port}'
    r = Rate(tag)
    def state():
        b = bytes([0x81, model, st['power'], st['pattern'], 0x23, st['delay'], *st['rgb'], st['warm'], 4, st['cool'], 0xF0])
        return b + bytes([sum(b) & 255])
    def client(c, addr):
        buf = b''
        while True:
            try: x = c.recv(4096)
            except OSError: return
            if not x: return
            buf += x
            while buf:
                n = {0x81: 4, 0x71: 4, 0x41: 8, 0x31: 8, 0x61: 5}.get(buf[0])
                if not n: log(tag, f'unknown byte {buf[0]:02X}'); buf = buf[1:]; continue
                if len(buf) < n: break
                m, buf = buf[:n], buf[n:]
                if sum(m[:-1]) & 255 != m[-1]: log(tag, f'BAD CHECKSUM {m.hex(" ")}'); continue
                if m[0] == 0x81: c.sendall(state()); log(tag, f'state query from {addr[0]}')
                elif m[0] == 0x71:
                    st['power'] = m[1]; log(tag, 'power ' + ('on' if m[1] == 0x23 else 'off'))
                    a = bytes([0x0F, 0x71, m[1]]); c.sendall(a + bytes([sum(a) & 255]))   # pushed back, as real ones do
                elif m[0] == 0x41:
                    st['rgb'] = tuple(m[1:4]); st['pattern'] = 0x61
                    if m[5] == 0x00: st['warm'] = m[4]; log(tag, f'levels {m[1]} {m[2]} {m[3]} warm {m[4]} (whites too)')
                    else: r.hit(f'rgb {m[1]} {m[2]} {m[3]}')
                elif m[0] == 0x31: log(tag, f'LEVELS WRITTEN TO FLASH (31): {m.hex(" ")}')
                elif m[0] == 0x61: st['pattern'], st['delay'] = m[1], m[2]; log(tag, f'effect {m[1]:02X} delay {m[2]}')
    srv = socket.socket(); srv.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1); srv.bind(('', port)); srv.listen()
    if port == 5577:
        def disc():
            u = socket.socket(socket.AF_INET, socket.SOCK_DGRAM); u.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            u.bind(('', 48899))
            while True:
                d, addr = u.recvfrom(1500)
                if d == b'HF-A11ASSISTHREAD': u.sendto(b'127.0.0.1,ACCF23C0FFEE,AK001-ZJ2145', addr); log(tag, f'scan from {addr[0]}')
        threading.Thread(target=disc, daemon=True).start()
    while True:
        c, addr = srv.accept()
        threading.Thread(target=client, args=(c, addr), daemon=True).start()

# ------------------------------------------------------------------ TP-Link Kasa (the old local protocol, TCP/UDP 9999)
def kasa_xor(b):
    k, o = 171, bytearray()
    for c in b: k ^= c; o.append(k)
    return bytes(o)

def kasa_unxor(b):
    k, o = 171, bytearray()
    for c in b: o.append(k ^ c); k = c
    return bytes(o)

def kasa_sysinfo(kind):
    base = {'sw_ver': '1.8.11 Build 191113 Rel.105336', 'hw_ver': '1.0', 'mic_mac': '50C7BF0A1B2C', 'err_code': 0}
    if kind == 'plug':
        return dict(base, model='HS100(EU)', alias='Desk plug', type='IOT.SMARTPLUGSWITCH', relay_state=1)
    if kind == 'white':
        return dict(base, model='KL110(EU)', alias='Hall', mic_type='IOT.SMARTBULB', is_color=0, is_dimmable=1,
                    light_state={'on_off': 1, 'mode': 'normal', 'hue': 0, 'saturation': 0, 'color_temp': 2700, 'brightness': 60})
    if kind == 'strip':
        return dict(base, model='KL430(US)', alias='TV strip', mic_type='IOT.SMARTBULB', is_color=1, is_variable_color_temp=1, length=16,
                    light_state={'on_off': 1, 'mode': 'normal', 'hue': 200, 'saturation': 80, 'color_temp': 0, 'brightness': 70},
                    lighting_effect_state={'enable': 0, 'name': 'Aurora', 'brightness': 100, 'custom': 0, 'id': 'xqUxDhbAhNLqulcuRMyPBmVGyTOyEMEu'})
    # off: what it is lit with when it comes on is in dft_on_state
    return dict(base, model='KL130(EU)', alias='Lamp', mic_type='IOT.SMARTBULB', is_color=1, is_variable_color_temp=1,
                light_state={'on_off': 0, 'dft_on_state': {'mode': 'normal', 'hue': 0, 'saturation': 0, 'color_temp': 4000, 'brightness': 50}})

def kasa(port=9999, kind='bulb'):
    """A Kasa light on the old local protocol: get_sysinfo and the bulb's or strip's set call (the other service is refused, as real
    ones do), every message checked for its length and the colour fields it must have. 9999 also answers the UDP scan."""
    tag = f'kasa:{port}'
    info = kasa_sysinfo(kind); r = Rate(tag)
    svc = 'smartlife.iot.lightStrip' if kind == 'strip' else 'smartlife.iot.smartbulb.lightingservice'
    meth = 'set_light_state' if kind == 'strip' else 'transition_light_state'
    def answer(q):
        if 'system' in q: return {'system': {'get_sysinfo': info}}
        if kind in ('bulb', 'strip') and svc in q and meth in q[svc]:
            a = q[svc][meth]; ls = info['light_state']
            if a.get('on_off') == 0:
                if ls['on_off']: ls['dft_on_state'] = {k: ls.pop(k) for k in ('mode', 'hue', 'saturation', 'color_temp', 'brightness')}
                ls['on_off'] = 0; log(tag, 'off')
            else:
                bad = [k for k in ('hue', 'saturation', 'brightness', 'color_temp') if k not in a]
                if bad or a.get('ignore_default') != 1 or not 0 <= a['hue'] <= 360 or not 0 <= a['saturation'] <= 100 or not 1 <= a['brightness'] <= 100:
                    log(tag, f'BAD SET {a}'); return {svc: {meth: {'err_code': -3, 'err_msg': 'invalid argument'}}}
                ls.pop('dft_on_state', None)
                ls.update(on_off=1, mode='normal', **{k: a[k] for k in ('hue', 'saturation', 'brightness', 'color_temp')})
                if a.get('transition_period', 0) == 0: log(tag, f"set hsv {a['hue']} {a['saturation']} {a['brightness']} k {a['color_temp']} (no fade)")
                else: r.hit(f"hsv {a['hue']} {a['saturation']} {a['brightness']}")
            return {svc: {meth: dict(ls, err_code=0)}}
        log(tag, f'REFUSED {list(q)}'); return {next(iter(q)): {'err_code': -1, 'err_msg': 'module not support'}}
    def client(c, addr):
        buf = b''
        while True:
            try: x = c.recv(4096)
            except OSError: return
            if not x: return
            buf += x
            while len(buf) >= 4:
                n = struct.unpack('>I', buf[:4])[0]
                if len(buf) < 4 + n: break
                m, buf = kasa_unxor(buf[4:4 + n]), buf[4 + n:]
                try: q = json.loads(m)
                except ValueError: log(tag, f'BAD JSON {m[:80]}'); return
                a = json.dumps(answer(q)).encode()
                c.sendall(struct.pack('>I', len(a)) + kasa_xor(a))
    srv = socket.socket(); srv.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1); srv.bind(('', port)); srv.listen()
    if port == 9999:
        def disc():
            u = socket.socket(socket.AF_INET, socket.SOCK_DGRAM); u.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            u.bind(('', 9999))
            while True:
                d, addr = u.recvfrom(1500)
                try: q = json.loads(kasa_unxor(d))
                except ValueError: continue
                if 'system' in q: u.sendto(kasa_xor(json.dumps(answer(q)).encode()), addr); log(tag, f'scan from {addr[0]}')
        threading.Thread(target=disc, daemon=True).start()
    while True:
        c, addr = srv.accept()
        threading.Thread(target=client, args=(c, addr), daemon=True).start()

# ------------------------------------------------------------------ Shelly (Gen1 RGBW2 / Bulb RGBW, Gen2 Plus RGBW PM)
def shelly_http(kind):
    """kind: 'rgbw2' (Gen1, colour mode), 'rgbw2-white' (Gen1, white mode: refused), 'bulb' (Gen1 Bulb RGBW, white
    mode now), 'plus' (Gen2 Plus RGBW PM, rgbw profile)."""
    from urllib.parse import urlsplit, parse_qs
    gen1 = kind != 'plus'
    st = {'ison': True, 'mode': 'white' if kind == 'bulb' else 'color', 'red': 10, 'green': 20, 'blue': 30, 'white': 40,
          'gain': 70, 'temp': 4500, 'brightness': 60, 'effect': 2 if kind == 'rgbw2' else 0, 'transition': 500}
    plus = {'id': 0, 'source': 'init', 'output': True, 'rgb': [10, 20, 30], 'brightness': 70, 'white': 40}
    rate = Rate('shelly ' + kind)
    class H(BaseHTTPRequestHandler):
        def log_message(self, *a): pass
        def reply(self, obj, code=200):
            b = json.dumps(obj).encode()
            self.send_response(code); self.send_header('Content-Type', 'application/json')
            self.send_header('Content-Length', str(len(b))); self.end_headers(); self.wfile.write(b)
        def do_GET(self):
            u = urlsplit(self.path); q = {k: v[0] for k, v in parse_qs(u.query).items()}
            if u.path == '/shelly':
                if gen1: self.reply({'type': 'SHCB-1' if kind == 'bulb' else 'SHRGBW2', 'mac': 'ACCF23C0BEEF', 'auth': False,
                                     'fw': '20230913-112003/v1.14.0-gcb84623', 'longid': 1})
                else: self.reply({'name': None, 'id': 'shellyplusrgbwpm-a0b1c2d3e4f5', 'mac': 'A0B1C2D3E4F5', 'model': 'SNDC-0D4P10WW',
                                  'gen': 2, 'fw_id': '20241011-114455/1.4.4-g6d2a586', 'ver': '1.4.4', 'app': 'PlusRGBWPM',
                                  'auth_en': False, 'auth_domain': None, 'profile': 'rgbw'})
            elif u.path == '/settings' and gen1:
                self.reply({'mode': 'white' if kind == 'rgbw2-white' else 'color', 'lights': [dict(st)]})
            elif gen1 and u.path == ('/light/0' if kind == 'bulb' else '/color/0'):
                if kind == 'rgbw2-white': self.send_error(404); return
                if 'mode' in q and kind != 'bulb': self.send_error(400); return
                for k in ('red', 'green', 'blue', 'white', 'gain', 'temp', 'brightness', 'effect'):
                    if k in q: st[k] = int(q[k])
                if 'mode' in q: st['mode'] = q['mode']
                if 'turn' in q: st['ison'] = q['turn'] == 'on'
                if set(q) == {'turn', 'red', 'green', 'blue', 'gain', 'effect', 'transition'} | ({'mode'} if kind == 'bulb' else set()):
                    rate.hit(f"{st['red']} {st['green']} {st['blue']} gain {st['gain']} white {st['white']}")
                elif q: log('shelly ' + kind, f'set {q} -> ' + (f"{st['mode']} temp {st['temp']} bri {st['brightness']}" if st['mode'] == 'white'
                                                                 else f"{st['red']} {st['green']} {st['blue']} white {st['white']} gain {st['gain']} effect {st['effect']}") + f" {'on' if st['ison'] else 'off'}")
                self.reply(st)
            elif not gen1 and u.path == '/rpc/RGBW.GetStatus' and q.get('id') == '0': self.reply(plus)
            elif not gen1 and u.path == '/rpc/RGBW.Set' and q.get('id') == '0':
                if 'transition_duration' in q and float(q['transition_duration']) < 0.5: self.reply({'code': -103, 'message': 'transition_duration below 0.5'}, 400); return
                if 'rgb' in q: plus['rgb'] = json.loads(q['rgb'])
                for k in ('brightness', 'white'):
                    if k in q: plus[k] = int(q[k])
                if 'on' in q: plus['output'] = q['on'] == 'true'
                if 'transition_duration' in q: rate.hit(f"{plus['rgb']} bri {plus['brightness']} white {plus['white']}")
                else: log('shelly plus', f"set {q} -> {plus['rgb']} bri {plus['brightness']} white {plus['white']} {'on' if plus['output'] else 'off'}")
                self.reply({'was_on': True})
            else: self.send_error(404)
    return H

def serve(cls, port, tag):
    try:
        ThreadingHTTPServer(('', port), cls).serve_forever()
    except OSError as e:
        log(tag, f'port {port}: {e}')

FAKES = {
    'wled': lambda: [threading.Thread(target=serve, args=(WledHttp, 8080, 'wled'), daemon=True).start(),
                     threading.Thread(target=serve, args=(WledHttp, 80, 'wled'), daemon=True).start(), wled_udp()],
    'openrgb': openrgb, 'govee': govee, 'lifx': lifx, 'yeelight': yeelight, 'wiz': wiz,
    'hue': lambda: serve(HueHttp, 8081, 'hue'),
    'elgato': lambda: [threading.Thread(target=serve, args=(elgato_http('Elgato Light Strip', True), 9124, 'elgato'), daemon=True).start(),
                       serve(elgato_http('Elgato Key Light Air', False), 9123, 'elgato')],
    'divoom': lambda: [threading.Thread(target=serve, args=(DivoomFrameHttp, 8083, 'divoom-frame'), daemon=True).start(),
                       serve(DivoomHttp, 8082, 'divoom')],
    'razer': lambda: [threading.Thread(target=serve, args=(RazerHttp, 54237, 'razer'), daemon=True).start(),
                      serve(RazerHttp, 54235, 'razer')],
    'steelseries': lambda: serve(GameSenseHttp, 51248, 'gg'),
    'magichome': lambda: [threading.Thread(target=magichome, args=(5578, 0xA1), daemon=True).start(), magichome()],
    'shelly': lambda: [threading.Thread(target=serve, args=(shelly_http(k), p, 'shelly'), daemon=True).start()
                       for k, p in (('rgbw2', 8090), ('rgbw2-white', 8092), ('bulb', 8093), ('plus', 80))] + [serve(shelly_http('plus'), 8091, 'shelly')],
    'kasa': lambda: [threading.Thread(target=kasa, args=(p, k), daemon=True).start()
                     for p, k in ((9998, 'strip'), (9997, 'white'), (9996, 'plug'))] + [kasa()],
    'mdns': lambda: mdns_responder([b'_wled', b'_hue', b'_elg', b'_shelly']),
}

if __name__ == '__main__':
    names = sys.argv[1:] or list(FAKES)
    for n in names:
        threading.Thread(target=FAKES[n], daemon=True, name=n).start()
    log('sim', 'running: ' + ', '.join(names))
    try:
        while True: time.sleep(1)
    except KeyboardInterrupt:
        pass

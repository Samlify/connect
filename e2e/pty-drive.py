#!/usr/bin/env python3
# The outer terminal for measuring Samlify with the real Claude Code: runs a command under a pseudo terminal, answers
# the terminal questions a real terminal answers (device attributes, cursor position, colours), types the steps of a
# plan, and writes a timeline: every output chunk with its time, and every distinct screen a person would have seen
# (drawn with pyte when it is installed; a screen is counted only outside a synchronized update, as a terminal that
# supports them shows it). Test tooling only, never shipped.
#
#   python3 pty-drive.py plan.json
#   plan: { argv, env, cwd, rows, cols, out, steps: [ {wait: regex, timeout}, {send: text}, {sleep: s}, {mark: name} ] }
import base64, json, os, pty, re, select, signal, struct, sys, time, fcntl, termios

plan = json.load(open(sys.argv[1]))
rows, cols = plan.get('rows', 40), plan.get('cols', 120)
try:
    import pyte
except ImportError:
    pyte = None

t0 = time.monotonic()
now = lambda: round(time.monotonic() - t0, 4)
pid, fd = pty.fork()
if pid == 0:
    fcntl.ioctl(0, termios.TIOCSWINSZ, struct.pack('HHHH', rows, cols, 0, 0))
    os.chdir(plan['cwd'])
    env = dict(plan.get('env', {}))
    os.execvpe(plan['argv'][0], plan['argv'], env)

chunks, screens, marks = [], [], []
raw = bytearray()
main_scr = alt_scr = None
if pyte:
    main_scr = pyte.Screen(cols, rows); alt_scr = pyte.Screen(cols, rows)
    state = {'scr': main_scr}
    streams = {id(main_scr): pyte.ByteStream(main_scr), id(alt_scr): pyte.ByteStream(alt_scr)}
sync_depth = 0
last_text = None
QUERIES = [
    (re.compile(rb'\x1b\[0?c'), lambda m: b'\x1b[?62;22c'),
    (re.compile(rb'\x1b\[6n'), lambda m: b'\x1b[%d;%dR' % ((state['scr'].cursor.y + 1, state['scr'].cursor.x + 1) if pyte else (1, 1))),
    (re.compile(rb'\x1b\]11;\?(\x07|\x1b\\)'), lambda m: b'\x1b]11;rgb:1e1e/1e1e/1e1e\x1b\\'),
    (re.compile(rb'\x1b\]10;\?(\x07|\x1b\\)'), lambda m: b'\x1b]10;rgb:dddd/dddd/dddd\x1b\\'),
]
queries_seen = []
ALT = re.compile(rb'\x1b\[\?(1049|47|1047)([hl])')
SYNC = re.compile(rb'\x1b\[\?2026([hl])')

def screen_text():
    return '\n'.join(l.rstrip() for l in state['scr'].display).rstrip()

def feed(data):
    global sync_depth, last_text
    pos = 0
    for m in ALT.finditer(data):
        if pyte: streams[id(state['scr'])].feed(data[pos:m.start()])
        if pyte:
            if m.group(2) == b'h': alt_scr.reset(); state['scr'] = alt_scr
            else: state['scr'] = main_scr
        pos = m.end()
    if pyte: streams[id(state['scr'])].feed(data[pos:])
    for m in SYNC.finditer(data):
        sync_depth = 1 if m.group(1) == b'h' else 0
    if pyte and sync_depth == 0:
        t = screen_text()
        if t != last_text:
            screens.append([now(), t]); last_text = t

def answer(data):
    for rx, fn in QUERIES:
        for m in rx.finditer(data):
            queries_seen.append([now(), m.group(0).decode('latin1')])
            os.write(fd, fn(m))
    for m in re.finditer(rb'\x1b\[[?>=]?[0-9;]*[a-zA-Z]|\x1b\][0-9]+;\?', data):
        s = m.group(0)
        if s.endswith((b'n', b'c', b'q', b'u', b'p')) or s.startswith(b'\x1b]'):
            if not any(q[1] == s.decode('latin1') for q in queries_seen[-20:]): queries_seen.append([now(), 'seen ' + s.decode('latin1')])

def pump(until):
    while True:
        left = until - time.monotonic()
        if left <= 0: return True
        r, _, _ = select.select([fd], [], [], min(left, 0.05))
        if fd in r:
            try: data = os.read(fd, 65536)
            except OSError: return False
            if not data: return False
            chunks.append([now(), base64.b64encode(data).decode()])
            raw.extend(data); answer(data); feed(data)

alive = True
for step in plan['steps']:
    if not alive: break
    if 'wait' in step:
        rx = re.compile(step['wait'])
        end = time.monotonic() + step.get('timeout', 30)
        ok = False
        while time.monotonic() < end:
            target = screen_text() if (pyte and not step.get('raw')) else raw.decode('utf8', 'replace')
            if rx.search(target): ok = True; break
            if not pump(time.monotonic() + 0.03): alive = False; break
        marks.append([now(), 'wait ' + step['wait'], ok])
        if not ok and step.get('must', True): marks.append([now(), 'FAILED', False]); break
    elif 'send' in step:
        for ch in step['send'].encode():
            os.write(fd, bytes([ch])); pump(time.monotonic() + step.get('gap', 0.01))
        marks.append([now(), 'sent ' + step['send'].replace('\r', '<CR>'), True])
    elif 'sleep' in step:
        alive = pump(time.monotonic() + step['sleep'])
    elif 'mark' in step:
        marks.append([now(), step['mark'], True])

if alive:
    try: os.kill(pid, signal.SIGTERM)
    except ProcessLookupError: pass
    pump(time.monotonic() + 3)
# Keep reading while waiting: a process that exits with output still unread can hang in its exit on macOS.
end = time.monotonic() + 15
while time.monotonic() < end:
    try:
        if os.waitpid(pid, os.WNOHANG)[0] == pid: break
    except ChildProcessError: break
    pump(time.monotonic() + 0.05)
else:
    os.kill(pid, signal.SIGKILL)
json.dump({'chunks': chunks, 'screens': screens, 'marks': marks, 'queries': queries_seen, 'final': screen_text() if pyte else None}, open(plan['out'], 'w'))

# Pseudo terminal for screen.mjs (standard library only). python3 -I pty-helper.py ROWS COLS command [args...]
# fd 0 keys, fd 1 output; fd 3 in: env as JSON line, "W rows cols", "C" (fg); fd 4 out: "ok <pid>", "T" (stopped).
# The env is passed exactly: Python and the macOS shim add LC_CTYPE, SDKROOT and more (measured 2 Dec 2026).
import fcntl, json, os, pty, select, shutil, signal, struct, sys, termios

rows, cols, cmd = int(sys.argv[1]), int(sys.argv[2]), sys.argv[3:]
ctl = b''
while b'\n' not in ctl:
    part = os.read(3, 65536)
    if not part: sys.exit(126)
    ctl += part
first, ctl = ctl.split(b'\n', 1)
env = {str(k): str(v) for k, v in json.loads(first).items()}
if not shutil.which(cmd[0], path=env.get('PATH', '')): sys.exit(127)  # no "ok": samlify runs it directly

up_r, up_w = os.pipe()
down_r, down_w = os.pipe()
def forward_to(p, cont=False):
    def f(n, _):
        try:
            os.kill(p, n)
            if cont: os.killpg(p, signal.SIGCONT)  # a stopped command must be able to end
        except OSError: pass
    return f
pid, master = pty.fork()
if pid == 0:
    # The terminal's session leader runs the command in a process group of its own, as a shell does, so Ctrl+Z can
    # stop it (a session leader's own group would be orphaned and the stop dropped, measured 2 Dec 2026).
    try: fcntl.ioctl(0, termios.TIOCSWINSZ, struct.pack('HHHH', rows, cols, 0, 0))
    except OSError: pass
    for fd in (3, 4, up_r, down_w):
        try: os.close(fd)
        except OSError: pass
    signal.signal(signal.SIGTTOU, signal.SIG_IGN)
    kid = os.fork()
    if kid == 0:
        os.setpgid(0, 0)
        os.tcsetpgrp(0, os.getpid())
        for n in (signal.SIGPIPE, signal.SIGXFSZ, signal.SIGINT, signal.SIGTERM, signal.SIGHUP, signal.SIGQUIT, signal.SIGTTOU):
            signal.signal(n, signal.SIG_DFL)
        os.closerange(3, 4096)
        try: os.execvpe(cmd[0], cmd, env)
        except OSError: os._exit(127)
    try: os.setpgid(kid, kid); os.tcsetpgrp(0, kid)
    except OSError: pass
    for n in (signal.SIGTERM, signal.SIGHUP, signal.SIGINT): signal.signal(n, forward_to(kid, True))
    st = os.waitpid(kid, os.WUNTRACED)[1]
    while os.WIFSTOPPED(st):
        os.write(up_w, b'T')
        st = None
        while st is None:  # until fg ("C"), the helper is gone, or a signal continued or ended it
            if select.select([down_r], [], [], 0.2)[0]:
                os.read(down_r, 1)
                try: os.tcsetpgrp(0, kid)
                except OSError: pass
                os.killpg(kid, signal.SIGCONT)
                st = os.waitpid(kid, os.WUNTRACED)[1]
                break
            p, s2 = os.waitpid(kid, os.WNOHANG | os.WUNTRACED | os.WCONTINUED)
            if p == kid and not os.WIFCONTINUED(s2): st = s2
            elif p == kid: st = os.waitpid(kid, os.WUNTRACED)[1]
    if os.WIFSIGNALED(st):
        signal.signal(os.WTERMSIG(st), signal.SIG_DFL)
        os.kill(os.getpid(), os.WTERMSIG(st))
    os._exit(os.WEXITSTATUS(st) if os.WIFEXITED(st) else 1)

os.close(up_w); os.close(down_r)
forward = forward_to(pid)
def tell(b):
    try: os.write(4, b)
    except OSError: pass
for s in (signal.SIGTERM, signal.SIGHUP, signal.SIGINT): signal.signal(s, forward)
tell(b'ok %d\n' % pid)
for fd in (0, 3, master): fcntl.fcntl(fd, fcntl.F_SETFL, fcntl.fcntl(fd, fcntl.F_GETFL) | os.O_NONBLOCK)
ins, pending, out_ok, status = [0, 3, master, up_r], b'', True, None

def read(fd):
    try: return os.read(fd, 65536)
    except BlockingIOError: return None
    except OSError: return b''  # the terminal: every holder closed it

def drain():  # samlify gone: output dropped, the command goes on
    global out_ok
    data = read(master)
    view = memoryview(data or b'')
    while out_ok and view:
        try: view = view[os.write(1, view):]
        except BlockingIOError: select.select([], [1], [], 1)
        except OSError: out_ok = False
    return data != b''

def control():
    global ctl
    while b'\n' in ctl:
        line, ctl = ctl.split(b'\n', 1)
        p = line.split()
        try:
            if len(p) == 3 and p[0] == b'W': fcntl.ioctl(master, termios.TIOCSWINSZ, struct.pack('HHHH', int(p[1]), int(p[2]), 0, 0))
            elif p == [b'C']: os.write(down_w, b'C')
        except (OSError, ValueError): pass

control()
while status is None:
    try:
        p, st = os.waitpid(pid, os.WNOHANG)
        if p == pid: status = st
    except ChildProcessError: status = 0
    if status is not None:  # its last output still goes out
        while select.select([master], [], [], 0.05)[0] and drain(): pass
        break
    try: r, w, _ = select.select(ins, [master] if pending else [], [], 0.1)
    except InterruptedError: continue
    if master in r and not drain(): ins.remove(master)
    if up_r in r:
        if read(up_r): tell(b'T\n')
        else: ins.remove(up_r)
    for fd in (0, 3):
        data = read(fd) if fd in r else None
        if data == b'': ins.remove(fd)
        elif data and fd == 0: pending += data
        elif data: ctl += data; control()
    if pending and master in w:
        try: pending = pending[os.write(master, pending):]
        except BlockingIOError: pass
        except OSError: pending = b''

if os.WIFSIGNALED(status):
    signal.signal(os.WTERMSIG(status), signal.SIG_DFL)
    os.kill(os.getpid(), os.WTERMSIG(status))
sys.exit(os.WEXITSTATUS(status) if os.WIFEXITED(status) else 1)

import os, sys, json, time, stat, re, signal, base64, subprocess, selectors, tempfile, fcntl, contextlib, functools

LIMIT = 4 * 1024 * 1024
FINAL = {'exited', 'cancelled', 'timed_out', 'failed'}

def private_dir(path):
    info = os.lstat(path)
    if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:
        raise RuntimeError('unsafe job directory')
    return path

def job_id(job):
    if not re.fullmatch(r'[a-z0-9]{12,80}', job): raise ValueError('invalid job ID')
    return job

def job_root():
    return os.path.join(os.path.expanduser('~'), '.terminal-jobs-v1')

@contextlib.contextmanager
def controller_lock():
    root = job_root()
    try: os.mkdir(root, 0o700)
    except FileExistsError: pass
    private_dir(root)
    fd = os.open(os.path.join(root, '.lock'), os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600)
    try:
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:
            raise RuntimeError('unsafe controller lock')
        deadline = time.monotonic() + 3
        while True:
            try:
                fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
                break
            except BlockingIOError:
                if time.monotonic() >= deadline: raise RuntimeError('job controller busy')
                time.sleep(.05)
        yield
    finally: os.close(fd)

def serialized(fn):
    @functools.wraps(fn)
    def call(job, *args):
        job_id(job)
        with controller_lock():
            return fn(job, *args)
    return call

def claim_job(job, allow_existing=False):
    path = os.path.join(job_root(), '.claimed-' + job_id(job))
    try: fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    except FileExistsError:
        info = os.lstat(path)
        if not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077 or info.st_size != 0:
            raise RuntimeError('unsafe job receipt')
        if not allow_existing: raise RuntimeError('job ID already used; do not restart')
        return
    os.close(fd)

def directory(job, create=False):
    if not re.fullmatch(r'[a-z0-9]{12,80}', job):
        raise ValueError('invalid job ID')
    root = os.path.join(os.path.expanduser('~'), '.terminal-jobs-v1')
    if create:
        try: os.mkdir(root, 0o700)
        except FileExistsError: pass
    private_dir(root)
    path = os.path.join(root, job)
    if create: os.mkdir(path, 0o700)
    return private_dir(path)

def write_state(path, state):
    fd, tmp = tempfile.mkstemp(prefix='.state-', dir=path)
    try:
        with os.fdopen(fd, 'w') as f:
            json.dump(state, f, separators=(',', ':'))
        os.replace(tmp, os.path.join(path, 'state.json'))
    finally:
        if os.path.exists(tmp): os.unlink(tmp)

def get_state(path):
    with open(os.path.join(path, 'state.json')) as f:
        return json.load(f)

def worker(path, timeout, command):
    path = private_dir(path)
    started = time.time()
    state = {'state': 'running', 'started': started, 'deadline': started + timeout, 'exit_code': None, 'truncated': False, 'output_incomplete': False}
    child = None
    reason = None
    written = 0
    sel = selectors.DefaultSelector()
    try:
        with open(os.path.join(path, 'output'), 'xb', buffering=0) as out:
            if os.path.exists(os.path.join(path, 'cancel')):
                state['state'] = 'cancelled'
                return
            signal.signal(signal.SIGCHLD, signal.SIG_DFL)
            child = subprocess.Popen(['/bin/sh', '-c', command], stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, start_new_session=True)
            write_state(path, state)
            sel.register(child.stdout, selectors.EVENT_READ)
            deadline = time.monotonic() + timeout
            kill_at = None
            exit_at = None
            while True:
                now = time.monotonic()
                # Do not reap the process-group leader during the TERM grace
                # period. Its PID must remain reserved until group escalation.
                if reason is None and child.returncode is None and (os.path.exists(os.path.join(path, 'cancel')) or now >= deadline):
                    reason = 'cancelled' if os.path.exists(os.path.join(path, 'cancel')) else 'timed_out'
                    try: os.killpg(child.pid, signal.SIGTERM)
                    except ProcessLookupError: pass
                    kill_at = now + 2
                if kill_at is not None:
                    if now >= kill_at:
                        try: os.killpg(child.pid, signal.SIGKILL)
                        except ProcessLookupError: pass
                        state['group_stop_escalated'] = True
                        kill_at = None
                        rc = child.poll()
                    else:
                        rc = None
                else:
                    rc = child.poll()
                if rc is not None and exit_at is None:
                    exit_at = now
                if sel.get_map():
                    for key, _ in sel.select(0.1):
                        data = os.read(key.fd, 65536)
                        if not data: sel.unregister(key.fileobj)
                        else:
                            remaining = max(0, LIMIT - written)
                            if len(data) > remaining: state['truncated'] = True
                            if remaining:
                                part = data[:remaining]
                                out.write(part)
                                written += len(part)
                elif rc is None:
                    time.sleep(0.1)
                if rc is not None and (not sel.get_map() or now - exit_at > 1):
                    state['output_incomplete'] = bool(sel.get_map())
                    if state['output_incomplete']: state['process_state_unknown'] = True
                    state['exit_code'] = rc
                    state['state'] = reason or 'exited'
                    break
    except Exception as exc:
        state['state'] = 'failed'
        state['error'] = type(exc).__name__
        if child is not None and child.returncode is None:
            try: os.killpg(child.pid, signal.SIGKILL)
            except ProcessLookupError: pass
            try: child.wait(timeout=3)
            except subprocess.TimeoutExpired: state['process_state_unknown'] = True
    finally:
        sel.close()
        if child is not None and child.stdout is not None: child.stdout.close()
        state['finished'] = time.time()
        state['bytes'] = written
        write_state(path, state)

@serialized
def start(job, timeout, encoded):
    timeout = int(timeout)
    if not 5 <= timeout <= 3600: raise ValueError('invalid timeout')
    command = base64.b64decode(encoded, validate=True).decode('utf-8')
    if not command.strip() or '\x00' in command or len(command.encode()) > 32768: raise ValueError('invalid command')
    claim_job(job)
    path = directory(job, True)
    write_state(path, {'state': 'starting', 'created': time.time(), 'timeout': timeout, 'exit_code': None})
    # The caller passes the exact runner source through an environment variable only to this process.
    try:
        subprocess.Popen([sys.executable, '-c', os.environ['TERMINAL_JOB_SOURCE'], 'worker', path, str(timeout), encoded], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True, close_fds=True, env={k:v for k,v in os.environ.items() if k != 'TERMINAL_JOB_SOURCE'})
    except Exception:
        write_state(path, {'state': 'failed', 'error': 'launch failed', 'exit_code': None, 'finished': time.time()})
        raise
    return {'ok': True, 'job_id': job, 'state': 'starting'}

@serialized
def poll(job, offset):
    offset = int(offset)
    if not 0 <= offset <= LIMIT: raise ValueError('invalid offset')
    try: path = directory(job)
    except FileNotFoundError:
        return {'ok': True, 'job_id': job, 'state': 'absent', 'directory_absent': True, 'process_state_unknown': True, 'remote_state_unknown': True}
    state = get_state(path)
    output = os.path.join(path, 'output')
    try:
        with open(output, 'rb') as f:
            f.seek(offset)
            data = f.read(16384)
            size = os.fstat(f.fileno()).st_size
    except FileNotFoundError:
        data, size = b'', 0
    if offset > size: raise ValueError('offset beyond output')
    if state['state'] == 'starting' and time.time() - state.get('created', time.time()) > 30:
        state = dict(state, state='unknown', error='worker startup not confirmed')
    if state['state'] == 'running' and time.time() > state.get('deadline', time.time()) + 15:
        state = dict(state, state='unknown', error='worker completion not confirmed')
    return {'ok': True, 'job_id': job, **state, 'offset': offset, 'next_offset': offset+len(data), 'output_size': size, 'base64': base64.b64encode(data).decode('ascii'), 'eof': state['state'] in FINAL and offset+len(data) >= size, 'cancel_requested': os.path.exists(os.path.join(path, 'cancel'))}

@serialized
def cancel(job):
    path = directory(job)
    state = get_state(path)
    if state['state'] in FINAL: return {'ok': True, 'job_id': job, 'state': state['state'], 'already_finished': True}
    try:
        with open(os.path.join(path, 'cancel'), 'xb'): pass
    except FileExistsError: pass
    return {'ok': True, 'job_id': job, 'state': state['state'], 'cancel_requested': True}

@serialized
def cleanup(job):
    if not re.fullmatch(r'[a-z0-9]{12,80}', job): raise ValueError('invalid job ID')
    root = os.path.join(os.path.expanduser('~'), '.terminal-jobs-v1')
    try: private_dir(root)
    except FileNotFoundError:
        return {'ok': True, 'job_id': job, 'state': 'cleaned', 'already_absent': True}
    path = os.path.join(root, job)
    try: private_dir(path)
    except FileNotFoundError:
        claim_job(job, allow_existing=True)
        return {'ok': True, 'job_id': job, 'state': 'cleaned', 'already_absent': True, 'creation_fenced': True, 'process_state_unknown': True}
    state = get_state(path)
    if state['state'] not in FINAL: raise RuntimeError('job not finished')
    for name in os.listdir(path):
        if name not in ('output', 'state.json', 'cancel'): raise RuntimeError('unexpected job file')
        if not stat.S_ISREG(os.lstat(os.path.join(path,name)).st_mode): raise RuntimeError('unexpected file type')
    claim_job(job, allow_existing=True)
    for name in ('output', 'cancel', 'state.json'):
        try: os.unlink(os.path.join(path, name))
        except FileNotFoundError: pass
    os.rmdir(path)
    return {'ok': True, 'job_id': job, 'state': 'cleaned', 'creation_fenced': True, 'process_state_unknown': bool(state.get('process_state_unknown'))}

if __name__ == '__main__':
    try:
        op = sys.argv[1]
        if op == 'worker':
            worker(sys.argv[2], int(sys.argv[3]), base64.b64decode(sys.argv[4]).decode('utf-8'))
            sys.exit(0)
        fn = {'start': start, 'poll': poll, 'cancel': cancel, 'cleanup': cleanup}[op]
        print(json.dumps(fn(*sys.argv[2:]), separators=(',', ':')))
    except Exception as exc:
        print(json.dumps({'ok': False, 'error': str(exc)[:240]}, separators=(',', ':')))
        sys.exit(1)

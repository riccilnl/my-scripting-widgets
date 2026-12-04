import os, sys, re, stat, json, base64, subprocess, socket, errno, fcntl, time, shutil, secrets, select, hashlib

KEYS = {"Enter","C-c","C-d","C-z","C-l","Tab","Escape","Up","Down","Left","Right","Home","End","BSpace","DC"}
TARGET = "terminal:0.0"
MUTATIONS = {"start","input","close","read"}

def private(path):
    s = os.lstat(path)
    if not stat.S_ISDIR(s.st_mode) or s.st_uid != os.getuid() or s.st_mode & 0o077:
        raise RuntimeError("unsafe session directory")

def locked_root():
    root = os.path.join(os.path.expanduser("~"), ".terminal-pty-v1")
    try: os.mkdir(root, 0o700)
    except FileExistsError: pass
    private(root)
    fd = os.open(os.path.join(root, ".lock"), os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600)
    try:
        s = os.fstat(fd)
        if not stat.S_ISREG(s.st_mode) or s.st_uid != os.getuid() or s.st_mode & 0o077:
            raise RuntimeError("unsafe lock")
        deadline = time.monotonic() + 3
        while True:
            try:
                fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
                return root, fd
            except BlockingIOError:
                if time.monotonic() >= deadline: raise RuntimeError("session controller busy")
                time.sleep(0.05)
    except BaseException:
        os.close(fd)
        raise

def live(path):
    try: s = os.lstat(path)
    except FileNotFoundError: return False
    if not stat.S_ISSOCK(s.st_mode) or s.st_uid != os.getuid():
        raise RuntimeError("unsafe session socket")
    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as client:
        client.settimeout(1)
        try: client.connect(path)
        except OSError as e:
            if e.errno in (errno.ENOENT, errno.ECONNREFUSED): return False
            raise
    return True

def controller(sock):
    tmux = shutil.which("tmux")
    if not tmux: raise RuntimeError("tmux unavailable")
    env = dict(os.environ)
    for name in ("TMUX","TMUX_PANE","TERMINAL_PTY_SOURCE"): env.pop(name,None)
    def tm(*argv, payload=None):
        r = subprocess.run([tmux,"-S",sock,"-f","/dev/null",*argv], input=payload if payload is not None else b"", stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=5, env=env)
        if r.returncode: raise RuntimeError("tmux command failed: "+r.stderr.decode("utf-8","replace")[:120])
        return r.stdout
    return tm

def claim_session(root,sid,allow_existing=False):
    if not re.fullmatch(r"[a-z0-9]{12,80}",sid): raise ValueError("invalid session ID")
    path=os.path.join(root,".claimed-"+sid)
    try: fd=os.open(path,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
    except FileExistsError:
        info=os.lstat(path)
        if not stat.S_ISREG(info.st_mode) or info.st_uid!=os.getuid() or info.st_mode&0o077 or info.st_size!=0: raise RuntimeError("unsafe session receipt")
        if not allow_existing: raise RuntimeError("session ID already used; do not restart")
        return
    os.close(fd)

def has_receipt(root,sid):
    try: info=os.lstat(os.path.join(root,".claimed-"+sid))
    except FileNotFoundError: return False
    if not stat.S_ISREG(info.st_mode) or info.st_uid!=os.getuid() or info.st_mode&0o077 or info.st_size!=0: raise RuntimeError("unsafe session receipt")
    return True

def close_session(directory,sock,tm):
    claim_session(os.path.dirname(directory),os.path.basename(directory),True)
    if live(sock):
        tm("kill-server")
        for _ in range(20):
            if not live(sock): break
            time.sleep(0.05)
        if live(sock): raise RuntimeError("session endpoint still active")
    names=os.listdir(directory)
    for name in names:
        s=os.lstat(os.path.join(directory,name))
        regular=name=="lease.json" or re.fullmatch(r"input\.[a-z0-9]{12,80}",name) or re.fullmatch(r"\.lease-[a-f0-9]{32}",name)
        if s.st_uid!=os.getuid() or not ((name=="socket" and stat.S_ISSOCK(s.st_mode)) or (name=="socket.lock" and stat.S_ISREG(s.st_mode)) or (regular and stat.S_ISREG(s.st_mode) and not s.st_mode&0o077)):
            raise RuntimeError("unexpected session file")
    for name in names: os.unlink(os.path.join(directory,name))
    os.rmdir(directory)

def lease_read(directory):
    path=os.path.join(directory,"lease.json")
    try: fd=os.open(path,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK)
    except FileNotFoundError: return None
    try:
        s=os.fstat(fd)
        if not stat.S_ISREG(s.st_mode) or s.st_uid!=os.getuid() or s.st_mode&0o077 or s.st_size>1024: raise RuntimeError("unsafe lease")
        data=json.loads(os.read(fd,1024))
        if not re.fullmatch(r"[a-f0-9]{32}",data["token"]) or not isinstance(data["last"],(int,float)) or not isinstance(data["idle"],int) or not (data["idle"]==5 or 300<=data["idle"]<=86400): raise RuntimeError("invalid lease")
        return data
    finally: os.close(fd)

def lease_write(directory,data):
    tmp=os.path.join(directory,".lease-"+secrets.token_hex(16))
    try:
        fd=os.open(tmp,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
        with os.fdopen(fd,"w") as f: json.dump(data,f,separators=(",",":"))
        os.replace(tmp,os.path.join(directory,"lease.json"))
    finally:
        if os.path.lexists(tmp): os.unlink(tmp)

def watch(sid,token):
    if not re.fullmatch(r"[a-z0-9]{12,80}",sid) or not re.fullmatch(r"[a-f0-9]{32}",token): raise ValueError("invalid watchdog identity")
    # Acknowledge entry before waiting for the starting controller's lock.
    print("READY",flush=True)
    failures=0
    while True:
        delay=1
        try:
            root,lock=locked_root()
            try:
                directory=os.path.join(root,sid)
                if not os.path.lexists(directory): return
                private(directory)
                data=lease_read(directory)
                if not data or data["token"]!=token: return
                sock=os.path.join(directory,"socket")
                left=data["idle"]-(time.monotonic()-data["last"])
                if left<=0 or not live(sock):
                    close_session(directory,sock,controller(sock))
                    return
                delay=max(0.1,min(5,left))
                failures=0
            finally: os.close(lock)
        except Exception:
            # A transient failure must not be represented as successful cleanup.
            failures+=1
            if failures>=3:return
            delay=5
        time.sleep(delay)

def launch_watch(sid,token):
    source=os.environ.get("TERMINAL_PTY_SOURCE")
    if not source: raise RuntimeError("watchdog source unavailable")
    env=dict(os.environ);env.pop("TERMINAL_PTY_SOURCE",None)
    child=subprocess.Popen([sys.executable,"-c",source,"watch",sid,token],stdin=subprocess.DEVNULL,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,start_new_session=True,close_fds=True,env=env)
    try:
        if not select.select([child.stdout],[],[],2)[0] or child.stdout.readline()!=b"READY\n":
            raise RuntimeError("watchdog startup not confirmed")
    except BaseException:
        try: child.terminate()
        except OSError: pass
        raise
    finally: child.stdout.close()

def claim_input(directory,rid):
    if not re.fullmatch(r"[a-z0-9]{12,80}",rid): raise ValueError("invalid input request ID")
    if sum(n.startswith("input.") for n in os.listdir(directory))>=2048: raise RuntimeError("session input receipt limit reached; open a new session")
    path=os.path.join(directory,"input."+rid)
    try: fd=os.open(path,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
    except FileExistsError: return False
    os.close(fd)
    return True

def run(op, sid, args):
    if not re.fullmatch("[a-z0-9]{12,80}", sid): raise ValueError("invalid session ID")
    if op not in ("start","read","inspect","input","close"): raise ValueError("invalid operation")
    if op == "input":
        if len(args) != 3: raise ValueError("invalid input")
        rid, mode, encoded = args
        if not re.fullmatch(r"[a-z0-9]{12,80}",rid): raise ValueError("invalid input request ID")
        text = base64.b64decode(encoded, validate=True).decode("utf-8")
        if mode == "key":
            if text not in KEYS: raise ValueError("invalid key")
        elif mode in ("text","line"):
            if not text or len(text.encode()) > 4096 or any(ord(c)<32 or 127<=ord(c)<=159 or 0x202a<=ord(c)<=0x202e or 0x2066<=ord(c)<=0x2069 for c in text):
                raise ValueError("invalid literal input")
        else: raise ValueError("invalid input mode")
    elif op=="start":
        if len(args)>1: raise ValueError("invalid timeout")
        idle=int(args[0]) if args else 0
        if idle not in (0,5) and not 300<=idle<=86400: raise ValueError("invalid idle timeout")
    elif op=="read":
        if len(args)>1 or (args and not re.fullmatch(r"[a-f0-9]{64}",args[0])): raise ValueError("invalid snapshot digest")
        known=args[0] if args else ""
    elif args: raise ValueError("unexpected arguments")
    root, lock = locked_root()
    try:
        directory = os.path.join(root, sid)
        sock = os.path.join(directory, "socket")
        if len(os.fsencode(sock)) > 100: raise ValueError("session socket path too long")
        tm=controller(sock)
        if op == "start":
            claim_session(root,sid)
            os.mkdir(directory, 0o700)
            private(directory)
            tm("new-session","-d","-s","terminal","-n","shell","-x","100","-y","30","/bin/sh","-i")
            if not live(sock): raise RuntimeError("session startup not confirmed")
            if idle:
                token=secrets.token_hex(16)
                try:
                    lease_write(directory,{"token":token,"last":time.monotonic(),"idle":idle})
                    launch_watch(sid,token)
                except BaseException:
                    close_session(directory,sock,tm)
                    raise
            return {"ok":True,"state":"open","session_id":sid,"idle_seconds":idle}
        if not os.path.lexists(directory):
            if op == "close":
                claim_session(root,sid,True)
                return {"ok":True,"state":"closed","session_id":sid,"endpoint_absent":True,"creation_fenced":True}
            return {"ok":True,"state":"closed","session_id":sid,"endpoint_absent":True,"creation_fenced":has_receipt(root,sid)} if op in ("read","inspect") else {"ok":False,"error":"session not found","session_id":sid}
        private(directory)
        if op == "close":
            close_session(directory,sock,tm)
            return {"ok":True,"state":"closed","session_id":sid,"endpoint_absent":True,"creation_fenced":True}
        lease=lease_read(directory)
        if op=="inspect":
            present=live(sock)
            return {"ok":True,"session_id":sid,"state":"open" if present else "ended","endpoint_absent":not present,"directory_exists":True,"idle_seconds":lease["idle"] if lease else 0}
        if lease and time.monotonic()-lease["last"]>=lease["idle"]:
            close_session(directory,sock,tm)
            return {"ok":op=="read","state":"closed","session_id":sid,"endpoint_absent":True,"idle_expired":True,"creation_fenced":True}
        if not live(sock):
            return {"ok":True,"state":"ended","session_id":sid} if op=="read" else {"ok":False,"error":"session ended","session_id":sid}
        if op == "input":
            if not claim_input(directory,rid): return {"ok":False,"session_id":sid,"error":"input already claimed; delivery unknown; do not retry","duplicate":True,"remote_state_unknown":True}
        if lease:
            lease["last"]=time.monotonic()
            lease_write(directory,lease)
        if op == "input":
            if mode == "key":
                tm("send-keys","-t",TARGET,text)
            else:
                # stdin buffer avoids tmux command parsing of arbitrary text.
                tm("load-buffer","-b","terminal-input","-",payload=text.encode())
                try: tm("paste-buffer","-d","-r","-b","terminal-input","-t",TARGET)
                except Exception:
                    try: tm("delete-buffer","-b","terminal-input")
                    except Exception: pass
                    raise
                if mode=="line": tm("send-keys","-t",TARGET,"Enter")
            return {"ok":True,"state":"open","session_id":sid,"input_delivered":True}
        raw = tm("capture-pane","-p","-S","-100","-t",TARGET)
        # Plain text snapshot, not a byte stream or command completion signal.
        data = raw[-16384:].decode("utf-8","replace").encode()
        while len(data)>16384: data=data[3:].decode("utf-8","replace").encode()
        truncated=len(raw)>16384
        digest=hashlib.sha256((b"1" if truncated else b"0")+data).hexdigest()
        result={"ok":True,"state":"open","session_id":sid,"truncated":truncated,"snapshot":True,"etag":digest,"snapshot_bytes":len(data),"unchanged":known==digest}
        if known!=digest: result["base64"]=base64.b64encode(data).decode("ascii")
        return result
    finally:
        os.close(lock)

if __name__=="__main__":
    op = sys.argv[1] if len(sys.argv)>1 else ""
    sid = sys.argv[2] if len(sys.argv)>2 else ""
    if op=="watch":
        try: watch(sid,sys.argv[3])
        except Exception: pass
        sys.exit(0)
    try: result = run(op,sid,sys.argv[3:])
    except Exception as e: result={"ok":False,"session_id":sid,"error":str(e)[:240],"remote_state_unknown":op in MUTATIONS}
    print(json.dumps(result,separators=(",",":")))

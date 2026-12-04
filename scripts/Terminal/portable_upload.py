import os, sys, stat, json, base64, secrets, errno

LIMIT = 24576

def signature(info):
    return (info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns, info.st_mode, info.st_uid, info.st_gid, info.st_nlink)

def basic(info):
    return (stat.S_IMODE(info.st_mode), info.st_uid, info.st_gid, getattr(info, 'st_flags', 0))

def attrs(fd):
    return {name: os.getxattr(fd, name) for name in os.listxattr(fd)}

def copy_metadata(src, dst, old):
    if old.st_mode & (stat.S_ISUID | stat.S_ISGID) or getattr(old, 'st_flags', 0):
        raise RuntimeError('special mode or file flags: refusing replacement')
    if sys.platform == 'darwin':
        import ctypes
        lib = ctypes.CDLL(None, use_errno=True)
        fn = lib.fcopyfile
        fn.argtypes = [ctypes.c_int, ctypes.c_int, ctypes.c_void_p, ctypes.c_uint32]
        fn.restype = ctypes.c_int
        # COPYFILE_METADATA = ACL | STAT | XATTR (Apple copyfile.h).
        if fn(src, dst, None, 7) != 0:
            raise OSError(ctypes.get_errno(), 'fcopyfile metadata failed')
        kind = 'darwin_copyfile'
    elif sys.platform.startswith('linux') and all(hasattr(os, n) for n in ('listxattr', 'getxattr', 'setxattr', 'removexattr')):
        original = attrs(src)
        current = os.fstat(dst)
        if (current.st_uid, current.st_gid) != (old.st_uid, old.st_gid):
            os.fchown(dst, old.st_uid, old.st_gid)
        os.fchmod(dst, stat.S_IMODE(old.st_mode))
        for name in set(attrs(dst)) - set(original): os.removexattr(dst, name)
        for name, value in original.items(): os.setxattr(dst, name, value)
        if attrs(dst) != original: raise RuntimeError('extended attribute verification failed')
        kind = 'linux_xattrs_verified'
    else:
        raise RuntimeError('metadata preservation unavailable; existing file not replaced')
    if basic(os.fstat(dst)) != basic(old):
        raise RuntimeError('metadata verification failed')
    return kind

def readback(fd, expected):
    os.lseek(fd, 0, os.SEEK_SET)
    chunks = []
    remaining = len(expected) + 1
    while remaining:
        data = os.read(fd, remaining)
        if not data: break
        chunks.append(data)
        remaining -= len(data)
    return b''.join(chunks) == expected

def upload(path, payload, overwrite=True):
    if not path.startswith('/') or path == '/' or path.endswith('/') or any(x in ('.', '..') for x in path.split('/')) or any(ord(c) < 32 or ord(c) == 127 for c in path):
        raise ValueError('invalid absolute target')
    if len(payload) > LIMIT: raise ValueError('payload too large')
    if not hasattr(os, 'O_NOFOLLOW') or not hasattr(os, 'O_DIRECTORY'):
        raise RuntimeError('safe path APIs unavailable')
    parent, name = os.path.split(path)
    dirfd = os.open(parent, os.O_RDONLY | os.O_DIRECTORY)
    src = dst = final = None
    staged = None
    attempted = committed = False
    try:
        try: old = os.stat(name, dir_fd=dirfd, follow_symlinks=False)
        except FileNotFoundError: old = None
        if old is not None:
            if not overwrite: raise FileExistsError('target exists')
            if not stat.S_ISREG(old.st_mode) or old.st_nlink != 1:
                raise RuntimeError('nonregular or hard-linked target')
            src = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=dirfd)
            if signature(os.fstat(src)) != signature(old): raise RuntimeError('target changed before staging')
        stage_name = '.terminal-upload.' + secrets.token_hex(16)
        dst = os.open(stage_name, os.O_RDWR | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600, dir_fd=dirfd)
        staged = stage_name
        view = memoryview(payload)
        while view:
            n = os.write(dst, view)
            if n <= 0: raise RuntimeError('short write')
            view = view[n:]
        kind = 'new_file'
        if old is not None: kind = copy_metadata(src, dst, old)
        if not readback(dst, payload): raise RuntimeError('staged verification failed')
        os.fsync(dst)
        stage_info = os.fstat(dst)
        if old is not None:
            if signature(os.stat(name, dir_fd=dirfd, follow_symlinks=False)) != signature(old): raise RuntimeError('target changed during staging')
            attempted = True
            os.replace(staged, name, src_dir_fd=dirfd, dst_dir_fd=dirfd)
            committed = True
            staged = None
        else:
            attempted = True
            # Atomic no-overwrite publication; a racing creator is never replaced.
            os.link(staged, name, src_dir_fd=dirfd, dst_dir_fd=dirfd, follow_symlinks=False)
            committed = True
            os.unlink(staged, dir_fd=dirfd)
            staged = None
        final = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=dirfd)
        actual = os.fstat(final)
        if (actual.st_dev, actual.st_ino) != (stage_info.st_dev, stage_info.st_ino) or not readback(final, payload):
            raise RuntimeError('published content changed')
        if old is not None and basic(actual) != basic(old): raise RuntimeError('published metadata changed')
        if old is not None and kind == 'linux_xattrs_verified' and attrs(final) != attrs(src): raise RuntimeError('published xattrs changed')
        durable = True
        try: os.fsync(dirfd)
        except OSError: durable = False
        return {'ok': True, 'bytes': len(payload), 'remote_size': actual.st_size, 'verified': 'readback_equal', 'atomic_replace': True, 'directory_synced': durable, 'metadata': kind, 'remote_state_unknown': False}
    except Exception as exc:
        return {'ok': False, 'error': str(exc)[:240], 'remote_state_unknown': attempted or committed, 'published': committed}
    finally:
        for fd in (final, dst, src):
            if fd is not None:
                try: os.close(fd)
                except OSError: pass
        if staged is not None:
            try: os.unlink(staged, dir_fd=dirfd)
            except OSError: pass
        os.close(dirfd)

if __name__ == '__main__':
    try:
        path, encoded, mode = sys.argv[1:4]
        if mode not in ('yes', 'no'): raise ValueError('invalid overwrite flag')
        result = upload(path, base64.b64decode(encoded, validate=True), mode == 'yes')
    except Exception as exc:
        result = {'ok': False, 'error': str(exc)[:240], 'remote_state_unknown': False}
    print(json.dumps(result, separators=(',', ':')))

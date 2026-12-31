#!/usr/bin/python3 -I
"""Local, lock-coordinated maintenance for immutable application releases."""
import argparse
import fcntl
import json
import os
from pathlib import Path
import re
import shutil
import stat
import sys
import tempfile

ROOT = Path('/opt/aidatastory')
VERSION = re.compile(r'ads-[0-9a-f]{40}')
LAYOUT = {
    '.': {'apps', 'marketing', 'outputs'},
    'apps': {'cli', 'marketing', 'server', 'web'},
    'apps/server': set('client dist migrations node_modules package.json package-lock.json '
                       'README.md scripts src tsconfig.json'.split()),
    'marketing': {'index.html', 'galaxy.js', 'iceblue-wechat.jpg'},
    'outputs': {'aidatastory-product-prototype'},
}
BIN_LINKS = {
    'nanoid': '../nanoid/bin/nanoid.cjs',
    'pino': '../pino/bin.js',
    'safe-regex2': '../safe-regex2/bin/safe-regex2.js',
    'semver': '../semver/bin/semver.js',
}
FIXTURES = {
    'apps/server/node_modules/thread-stream/test/ts-commonjs-default-export.zip',
    'apps/server/node_modules/thread-stream/test/dir with spaces/test-package.zip',
}
PROC = Path('/proc')


class Stop(Exception):
    pass


def check(ok, reason):
    if not ok:
        raise Stop(reason)


def audit(event, **fields):
    print(json.dumps(dict(event=event, **fields), sort_keys=True), flush=True)


def trusted(info):
    check(info.st_uid == 0 and not info.st_mode & 0o7022, 'unsafe-permissions')


def directory(path):
    info = path.lstat()
    trusted(info)
    check(stat.S_ISDIR(info.st_mode), 'unsafe-directory')
    return info.st_dev, info.st_ino, info.st_ctime_ns


def snapshot(lock, stage=None):
    for path in reversed(ROOT.parents):
        directory(path)
    directory(ROOT)
    info = os.fstat(lock)
    trusted(info)
    check(info.st_nlink == 1 and os.path.samestat(info, (ROOT / '.release.lock').lstat()),
          'lock-changed')
    try:
        (ROOT / '.migration-pending').lstat()
    except FileNotFoundError:
        pass
    else:
        raise Stop('migration-pending')
    folder = ROOT / 'releases'
    parent = directory(folder)[:2]
    versions = {}
    for path in folder.iterdir():
        check(path == stage or not path.name.startswith('.prune-'), 'unfinished-prune')
        check(not stat.S_ISLNK(path.lstat().st_mode), 'unsafe-alias')
        if VERSION.fullmatch(path.name):
            versions[path.name] = directory(path)
            check(versions[path.name][0] == parent[0], 'different-device')
    pins = []
    for key in ('current', 'previous'):
        link = ROOT / key
        check(link.lstat().st_uid == 0, 'unsafe-pointer')
        raw = os.readlink(link)
        name = Path(raw).name
        check(name in versions and raw in (str(folder / name), 'releases/' + name),
              'invalid-pointer')
        pins.append(name)
    check(pins[0] != pins[1], 'duplicate-pointer')
    return parent, pins, versions


def plan(pins, versions):
    others = sorted((name for name in versions if name not in pins),
                    key=lambda name: versions[name][2], reverse=True)
    if len(others) > 3:
        check(versions[others[2]][2] > versions[others[3]][2], 'ambiguous-ctime')
    return pins + others[:3], others[3:][::-1]


def unmounted(folder):
    # mountinfo root also catches subtrees bind-mounted elsewhere.
    entries = (PROC / 'self/mountinfo').read_text(errors='surrogateescape').splitlines()
    check(entries, 'missing-mounts')
    for line in entries:
        fields = line.split()
        check(len(fields) >= 10, 'invalid-mount')
        for raw in fields[3:5]:
            path = Path(re.sub(r'\\([0-7]{3})', lambda m: chr(int(m[1], 8)), raw))
            check(path != folder and folder not in path.parents, 'mounted-release')


def unused(paths):
    def inspect(raw):
        for path in paths:
            check(raw != path and raw != path + ' (deleted)' and not raw.startswith(path + '/'),
                  'release-in-use')

    namespaces = {os.readlink(PROC / 'self/ns/mnt')}
    for pid in PROC.iterdir():
        if not pid.name.isdecimal():
            continue
        try:
            for link in ('cwd', 'root', 'exe'):
                try:
                    inspect(os.readlink(pid / link))
                except FileNotFoundError:
                    pass  # Kernel thread or exited.
            for fd in (pid / 'fd').iterdir():
                try:
                    inspect(os.readlink(fd))
                except FileNotFoundError:
                    pass  # Descriptor closed during enumeration.
            try:
                namespace = os.readlink(pid / 'ns/mnt')
            except FileNotFoundError:
                namespace = None  # Kernel thread or exited.
            if namespace and namespace not in namespaces:
                mounts = (pid / 'mountinfo').read_bytes()
                check(not any(path.encode() in mounts for path in paths), 'mounted-release')
                namespaces.add(namespace)
            command = (pid / 'cmdline').read_bytes()
            check(not any(path.encode() in command for path in paths), 'release-in-use')
            with (pid / 'maps').open(errors='surrogateescape') as stream:
                for line in stream:
                    fields = line.split(None, 5)
                    if len(fields) == 6:
                        inspect(fields[5].rstrip('\n'))
        except (FileNotFoundError, ProcessLookupError):
            check(not pid.exists(), 'incomplete-proc')


def layout(path):
    for relative, allowed in LAYOUT.items():
        folder = path / relative
        directory(folder)
        check(set(os.listdir(folder)) == allowed, 'unexpected-layout')
    for relative in ('apps/server/dist', 'apps/server/node_modules', 'apps/web',
                     'apps/cli', 'apps/marketing', 'outputs/aidatastory-product-prototype'):
        directory(path / relative)
    for marker in ('apps/server/dist/db.js', 'marketing/index.html'):
        check(stat.S_ISREG((path / marker).lstat().st_mode), 'missing-artifact')


def validate(path):
    device = directory(path)[0]

    def fail(error):
        raise error

    for base, dirs, files, fd in os.fwalk(path, onerror=fail, follow_symlinks=False):
        for name in dirs + files:
            info = os.stat(name, dir_fd=fd, follow_symlinks=False)
            check(info.st_dev == device, 'different-device')
            if stat.S_ISLNK(info.st_mode):
                # npm executable links only. rmtree unlinks them without following.
                check(info.st_uid == 0 and Path(base) == path / 'apps/server/node_modules/.bin'
                      and os.readlink(name, dir_fd=fd) == BIN_LINKS.get(name), 'unsafe-link')
                target = Path(base).parent / BIN_LINKS[name][3:]
                parent = Path(base).parent
                for part in target.relative_to(parent).parts[:-1]:
                    parent = parent / part
                    directory(parent)
                check(stat.S_ISREG(target.lstat().st_mode), 'unsafe-bin-target')
                continue
            trusted(info)
            check(stat.S_ISDIR(info.st_mode) or
                  (stat.S_ISREG(info.st_mode) and info.st_nlink == 1), 'special-file')
            if name.endswith('.zip') and str((Path(base) / name).relative_to(path)) in FIXTURES:
                continue
            check(not re.fullmatch(r'\.env(?:\..*)?|uploads?|userdata|user-data|pgdata|backups?|'
                                   r'storage|private-volumes|logs?|secrets?|private|\.git', name, re.I)
                  and not name.lower().endswith(('.sqlite', '.sqlite3', '.db', '.dump', '.pem',
                                                 '.key', '.log', '.bak', '.zip', '.tgz', '.gz')),
                  'possible-data')
            if stat.S_ISREG(info.st_mode) and '/node_modules/' not in base + '/':
                check(name.startswith('._') or re.search(
                    r'\.(js|mjs|ts|css|sql|sh|png|md|json|html|jpg|inc|webp|woff2)$', name),
                    'unexpected-file')


def maintain(apply=False):
    check(sys.platform == 'linux' and os.geteuid() == 0 and shutil.rmtree.avoids_symlink_attacks,
          'unsupported-host')
    for path in reversed(ROOT.parents):
        directory(path)
    directory(ROOT)
    with os.fdopen(os.open(ROOT / '.release.lock', os.O_RDONLY | os.O_NOFOLLOW |
                           os.O_NONBLOCK), 'rb') as stream:
        lock = stream.fileno()
        info = os.fstat(lock)
        trusted(info)
        check(stat.S_ISREG(info.st_mode) and info.st_nlink == 1, 'unsafe-lock')
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            audit('busy')
            return
        parent, pins, versions = snapshot(lock)
        keep, remove = plan(pins, versions)
        if not remove:
            audit('unchanged', count=len(keep))
            return
        folder = ROOT / 'releases'
        audit('plan', apply=apply, keep=keep, candidates=remove)
        unmounted(folder)
        for name in versions:
            layout(folder / name)
        for name in remove:
            validate(folder / name)
        unused([str(folder / name) for name in remove])
        check(snapshot(lock) == (parent, pins, versions), 'state-changed')
        if not apply:
            audit('preview', count=len(remove))
            return
        for name in remove:
            path = folder / name
            unmounted(folder)
            unused([str(path)])
            check(snapshot(lock) == (parent, pins, versions), 'state-changed')
            audit('retiring', release=name, inode=versions[name][1])
            # Isolate first. An interruption must never promote a partly removed
            # version via ctime or cause automatic cleanup of unknown leftovers.
            stage = Path(tempfile.mkdtemp(prefix='.prune-', dir=folder))
            retired = stage / name
            path.rename(retired)
            check(directory(retired)[:2] == versions[name][:2], 'identity-changed')
            del versions[name]
            unmounted(folder)
            check(snapshot(lock, stage) == (parent, pins, versions), 'state-changed')
            shutil.rmtree(retired)
            stage.rmdir()
            audit('removed', release=name)
        audit('complete', count=len(remove), keep=keep)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(allow_abbrev=False)
    parser.add_argument('--apply', action='store_true')
    try:
        maintain(parser.parse_args().apply)
    except (Stop, OSError) as error:
        audit('blocked', reason=str(error) if isinstance(error, Stop) else type(error).__name__)
        sys.exit(1)

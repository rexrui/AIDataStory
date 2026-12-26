#!/usr/bin/python3 -I
"""Single-purpose deployment handler. Installed root-owned outside releases."""
import base64
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import signal
import subprocess
import sys
import tempfile
import time

ROOT = Path('/opt/aidatastory')
LIMIT = 24 * 1024 * 1024
WEB = re.compile(r'apps/web/(?:[A-Za-z0-9_-]+/)*[A-Za-z0-9_-][A-Za-z0-9._-]*\.(?:js|mjs|css|png|jpg|webp|woff2)')
SERVER = re.compile(r'apps/server/dist/(?:[A-Za-z0-9_-]+/)*[A-Za-z0-9_-][A-Za-z0-9._-]*\.js')
STATIC = {'apps/server/dist/assets/discovery-client.mjs',
          'apps/cli/README.md', 'apps/cli/aidatastory.mjs',
          'marketing/index.html', 'marketing/galaxy.js', 'marketing/iceblue-wechat.jpg'}


def require(ok):
    if not ok:
        raise ValueError('rejected')


def version(name):
    link = ROOT / name
    path = link.resolve(strict=True)
    require(link.is_symlink() and path.parent == ROOT / 'releases' and path.is_dir())
    require(re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9_-]{0,79}', path.name))
    return path


def migration_snapshot(root, replacement=None):
    # Inspect the compiled literal as data only. Never import a release as root.
    server = root / 'apps/server'
    folder = server / 'migrations'
    registry = server / 'dist/db.js'
    for path in (folder, registry):
        require(path.resolve() == path)
    require(folder.is_dir() and registry.is_file())
    source = (registry.read_bytes() if replacement is None else replacement).decode('utf8')
    declarations = re.findall(r"^export const migrationFiles = (.*);$", source, re.M)
    require(len(declarations) == 1)
    literal = declarations[0]
    name = r'[0-9]{3}-[a-z0-9_-]+\.sql'
    require(re.fullmatch(rf"\['{name}'(?:, '{name}')*\]", literal))
    ordered = re.findall(name, literal)
    require(len(ordered) == len(set(ordered)))
    digests = {}
    for path in folder.iterdir():
        require(re.fullmatch(name, path.name) and not path.is_symlink() and path.is_file())
        require(path.stat().st_size > 0)
        digests[path.name] = hashlib.sha256(path.read_bytes()).hexdigest()
    require(set(ordered) <= digests.keys())
    return ordered, digests


def validate(raw, current):
    doc = json.loads(raw)
    require(doc['base'] == current.name and re.fullmatch('[a-f0-9]{40}', doc['commit']))
    files = doc['files']
    require(isinstance(files, list) and 1 <= len(files) <= 512)
    changes = {}
    for item in files:
        path = item['path']
        require(path in STATIC or WEB.fullmatch(path) or SERVER.fullmatch(path))
        require(path not in changes and len(path) <= 240 and 'node_modules' not in path.split('/'))
        target = current
        for part in path.split('/'):
            target = target / part
            require(not target.is_symlink())
        require(target.parent.is_dir() and (not target.exists() or target.is_file()))
        data = base64.b64decode(item['data'], validate=True)
        require(data and hashlib.sha256(data).hexdigest() == item['sha256'])
        changes[path] = data
    if 'apps/server/dist/db.js' in changes:
        require(migration_snapshot(current) == migration_snapshot(current, changes['apps/server/dist/db.js']))
    return current.parent / ('ads-' + doc['commit']), changes


def healthy():
    result = subprocess.run(['/usr/bin/curl', '-q', '-fs', '--max-time', '3',
                             'http://127.0.0.1:60939/healthz'], capture_output=True)
    try:
        return result.returncode == 0 and json.loads(result.stdout) == {'status': 'ok'}
    except (ValueError, UnicodeError):
        return False


def restart():
    subprocess.run(['/usr/bin/systemctl', 'restart', 'aidatastory.service'],
                   check=True, timeout=60, capture_output=True)
    for _ in range(12):
        if healthy():
            return
        time.sleep(1)
    raise RuntimeError('health check failed')


def point(name, target):
    with tempfile.TemporaryDirectory(dir=ROOT) as temp:
        link = Path(temp) / name
        link.symlink_to(target)
        os.replace(link, ROOT / name)


def activate(current, target):
    point('current', target)
    try:
        restart()
        require(version('current') == target)
        point('previous', current)
    except Exception:
        point('current', current)
        restart()
        raise
    return target.name


def execute(action, raw):
    current = version('current')
    if action == 'status':
        return {'current': current.name, 'healthy': healthy(),
                'previous': version('previous').name if (ROOT / 'previous').is_symlink() else None}
    if action == 'restart':
        restart()
        return current.name
    if action == 'rollback':
        previous = version('previous')
        require(migration_snapshot(current) == migration_snapshot(previous))
        return activate(current, previous)
    require(action in ('check', 'deploy'))
    target, changes = validate(raw, current)
    require(not target.exists() and not target.is_symlink())
    if action == 'check':
        return {'validated': len(changes), 'base': current.name, 'target': target.name,
                'sha256': {name: hashlib.sha256(data).hexdigest() for name, data in changes.items()}}
    require(shutil.disk_usage(current).free > 1024**3)
    with tempfile.TemporaryDirectory(dir=current.parent) as temp:
        candidate = Path(temp) / 'candidate'
        shutil.copytree(current, candidate, symlinks=True, copy_function=shutil.copy)
        for name, data in changes.items():
            path = candidate / name
            path.write_bytes(data)
            path.chmod(0o644)
            require(path.read_bytes() == data)
        require(version('current') == current)
        candidate.rename(target)
    return activate(current, target)


if __name__ == '__main__':
    try:
        os.chdir('/')
        os.umask(0o022)
        os.environ.clear()
        os.environ['PATH'] = '/usr/bin:/bin'
        action, = sys.argv[1:]
        signal.alarm(60)
        raw = sys.stdin.buffer.read(LIMIT + 1) if action in ('check', 'deploy') else b''
        signal.alarm(0)
        require(len(raw) <= LIMIT)
        with (ROOT / '.release.lock').open('a') as lock:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            signal.signal(signal.SIGHUP, signal.SIG_IGN)
            result = execute(action, raw)
        print(json.dumps(result))
    except Exception as error:
        sys.exit('Release rejected or failed: ' + type(error).__name__ + '; check status.')

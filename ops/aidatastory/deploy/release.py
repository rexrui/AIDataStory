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
import stat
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


def migration_snapshot(root, replacement=None, addition=None):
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
    require(set(ordered) <= set(digests) | {addition})
    return ordered, digests


APPROVERS = Path('/etc/aidatastory/release-signers')
SCHEMA = Path('/usr/local/lib/aidatastory/schema.py')
NAMESPACE = 'aidatastory-production-add-v1'


def trusted_file(path):
    for parent in path.parents:
        info = parent.lstat()
        require(stat.S_ISDIR(info.st_mode) and info.st_uid == 0 and not info.st_mode & 0o022)
    info = path.lstat()
    require(stat.S_ISREG(info.st_mode) and info.st_uid == 0 and not info.st_mode & 0o022)


def schema_module():
    trusted_file(SCHEMA)
    import importlib.util
    spec = importlib.util.spec_from_file_location('ads_schema', SCHEMA)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def fresh(ticket):
    now = int(time.time())
    require(type(ticket['issued']) is int and type(ticket['expires']) is int)
    require(ticket['issued'] <= now < ticket['expires'] <= ticket['issued'] + 900)


def signed_request(doc, current, changes):
    trusted_file(APPROVERS)
    message = doc['approval'].encode('utf8')
    signature = doc['signature'].encode('ascii')
    require(len(message) <= 256 * 1024 and len(signature) <= 4096)
    with tempfile.TemporaryDirectory(dir=ROOT) as temp:
        path = Path(temp) / 'approval.sig'
        path.write_bytes(signature)
        subprocess.run(['/usr/bin/ssh-keygen', '-Y', 'verify', '-f', str(APPROVERS),
                        '-I', 'release-review', '-n', NAMESPACE, '-s', str(path)],
                       input=message, capture_output=True, check=True, timeout=10)
    def unique(pairs):
        result = dict(pairs)
        require(len(result) == len(pairs))
        return result
    ticket = json.loads(message, object_pairs_hook=unique)
    require(set(ticket) == {'scope', 'action', 'issued', 'expires', 'nonce', 'base',
                            'commit', 'files', 'migrations', 'manifest', 'plan'})
    fresh(ticket)
    require(ticket['scope'] == NAMESPACE and ticket['action'] == 'deploy')
    require(re.fullmatch(r'ads-[a-f0-9]{40}', current.name))
    require(ticket['base'] == current.name and ticket['commit'] == doc['commit'])
    require(ticket['files'] == {k: hashlib.sha256(v).hexdigest() for k, v in changes.items()})
    nonce = ticket['nonce']
    require(re.fullmatch('[a-f0-9]{32}', nonce))
    marker = ROOT / ('.used-' + nonce)
    require(not marker.exists() and not marker.is_symlink())
    module = schema_module()
    name, sql = module.render(ticket['plan'])
    require(re.fullmatch(r'[0-9]{3}-[a-z0-9_-]+\.sql', name) and sql)
    ordered, hashes = migration_snapshot(current)
    require(name not in hashes and int(name[:3]) == int(ordered[-1][:3]) + 1)
    ledger = {k: hashes[k] for k in ordered}
    hashes[name] = hashlib.sha256(sql).hexdigest()
    require(ticket['migrations'] == hashes)
    pairs = sorted([*ticket['files'].items(), *hashes.items()])
    manifest = json.dumps(pairs, separators=(',', ':')).encode('ascii')
    require(ticket['manifest'] == hashlib.sha256(manifest).hexdigest())
    ordered.append(name)
    require(migration_snapshot(current, changes['apps/server/dist/db.js'], name)[0] == ordered)
    module.run('check', ticket['plan'], ledger, nonce)
    return module, ticket, ledger, marker, name, sql


def sync_root():
    directory = os.open(ROOT, os.O_RDONLY)
    try:
        os.fsync(directory)
    finally:
        os.close(directory)


def migrate(job, current, target, pending):
    module, ticket, ledger, marker, name, _ = job
    nonce = ticket['nonce']
    fresh(ticket)
    # Persist the one-use reservation and fail-closed interlock before stopping.
    for path in (marker, pending):
        with path.open('x') as stream:
            stream.write(json.dumps([current.name, target.name, name, nonce]))
            stream.flush()
            os.fsync(stream.fileno())
    sync_root()
    subprocess.run(['/usr/bin/systemctl', 'stop', 'aidatastory.service'],
                   check=True, timeout=60, capture_output=True)
    try:
        module.run('deploy', ticket['plan'], ledger, nonce, expires=ticket['expires'])
        require(module.probe(ticket['plan'], ledger, nonce) == 'after')
    except Exception:
        if module.probe(ticket['plan'], ledger, nonce) == 'before':
            restart()
            verify_ready(list(ledger)[-1])
        raise
    # The old app cannot boot against an advanced ledger. Never roll it back here.
    point('previous', current)
    point('current', target)
    require(version('current') == target)
    sync_root()
    try:
        restart()
        verify_ready(name)
        require(version('current') == target and version('previous') == current)
        require(module.probe(ticket['plan'], ledger, nonce) == 'after')
    except Exception:
        subprocess.run(['/usr/bin/systemctl', 'stop', 'aidatastory.service'],
                       check=True, timeout=60, capture_output=True)
        raise
    pending.unlink()
    try:
        sync_root()
    except Exception:
        os.link(marker, pending)
        sync_root()
        raise
    return target.name


def verify_ready(name):
    result = subprocess.run(['/usr/bin/curl', '-q', '-fs', '--max-time', '5',
                             'http://127.0.0.1:60939/readyz'], check=True, capture_output=True)
    state = json.loads(result.stdout)
    require(state['ready'] is True and state['version'] == name and state['issues'] == [])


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
    require(set(doc) in ({'base', 'commit', 'files'}, {'base', 'commit', 'files', 'approval', 'signature'}))
    job = None
    if 'approval' in doc or 'signature' in doc:
        job = signed_request(doc, current, changes)
    elif 'apps/server/dist/db.js' in changes:
        require(migration_snapshot(current) == migration_snapshot(current, changes['apps/server/dist/db.js']))
    return current.parent / ('ads-' + doc['commit']), changes, job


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


def observe(current):
    # No caller-selected queries, paths or service names. Use the existing
    # read-only dump role and never return raw SQL or service output.
    schema = schema_module()
    db, _, _ = schema._config()
    config = schema.CONFIG / 'monitor-pgdata'
    trusted_file(config)
    data = Path(config.read_text().strip())
    require(data.is_absolute() and (data / 'pg_wal').is_dir())
    volumes, groups = {}, {}
    for name, path in [('release', current), ('backup', schema.STATE),
                       ('archives', schema.STATE / 'archives'),
                       ('database', data), ('wal', data / 'pg_wal')]:
        stats = os.statvfs(path)
        volumes[name] = dict(group=groups.setdefault(path.stat().st_dev, len(groups)),
                             freeBytes=stats.f_bavail * stats.f_frsize, freeFiles=stats.f_favail)
    fields = ['ActiveState', 'KillMode', 'TimeoutStopUSec', 'SendSIGKILL', 'Restart']
    result = subprocess.run(['/usr/bin/systemctl', 'show', 'aidatastory.service',
                             '--property=' + ','.join(fields)], capture_output=True,
                            check=True, timeout=5, text=True)
    unit = dict(line.split('=', 1) for line in result.stdout.splitlines())
    require(set(unit) == set(fields))
    row = schema._sql(schema.BACKUP, db, """
BEGIN READ ONLY;
SET LOCAL search_path = pg_catalog;
SET LOCAL statement_timeout = '3s';
SELECT pg_database_size(current_database()),
 (SELECT count(*) FROM pg_stat_activity WHERE datname=current_database()
  AND backend_type='client backend' AND pid<>pg_backend_pid()),
 (SELECT count(*) FROM pg_prepared_xacts WHERE database=current_database()),
 (SELECT count(*) FROM public.document_uploads WHERE touched_at >= now()-interval '1 hour');
ROLLBACK;
""")
    require(re.fullmatch(r'[0-9]+(?:[|][0-9]+){3}', row))
    size, clients, prepared, recent = map(int, row.split('|'))
    return dict(sampledAt=int(time.time()), current=current.name, volumes=volumes,
                unit=unit, databaseBytes=size, otherClients=clients, prepared=prepared,
                uploadRowsTouchedLastHour=recent, transfersInFlight=None,
                writesFenced=None, objectsProtected=None)


def execute(action, raw):
    current = version('current')
    pending = ROOT / '.migration-pending'
    blocked = pending.exists() or pending.is_symlink()
    if action == 'observe':
        require(not raw)
        return observe(current)
    if action == 'status':
        return {'current': current.name, 'blocked': blocked, 'healthy': healthy(),
                'previous': version('previous').name if (ROOT / 'previous').is_symlink() else None}
    require(not blocked)
    if action == 'restart':
        restart()
        return current.name
    if action == 'rollback':
        previous = version('previous')
        require(migration_snapshot(current) == migration_snapshot(previous))
        return activate(current, previous)
    require(action in ('check', 'deploy'))
    target, changes, job = validate(raw, current)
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
        if job:
            _, ticket, _, _, name, sql = job
            with (candidate / 'apps/server/migrations' / name).open('xb') as stream:
                stream.write(sql)
            require(migration_snapshot(candidate)[1] == ticket['migrations'])
        require(version('current') == current)
        candidate.rename(target)
    if job:
        return migrate(job, current, target, pending)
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

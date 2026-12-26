"""Administrator-installed, fixed additive template. Never import release code."""
import hashlib
import json
import os
from pathlib import Path
import pwd
import re
import shutil
import stat
import subprocess
import tempfile
import time

CONFIG = Path('/etc/aidatastory/schema')
STATE = Path('/var/lib/aidatastory-release/schema')
TOOLS = Path('/usr/local/lib/aidatastory/backup')
MIGRATE, BACKUP, DRILL, LAB = 'ads_gate_ddl', 'ads_gate_dump', 'ads_gate_restore', 'ads_gate_lab'
TYPES = {'text', 'uuid', 'boolean', 'integer', 'bigint', 'timestamptz', 'date'}


def require(ok):
    if not ok:
        raise ValueError('schema rejected')


def identifier(name):
    require(type(name) is str and re.fullmatch('[a-z][a-z0-9_]{0,39}', name))
    return '"' + name + '"'


def render(plan: dict) -> tuple[str, bytes]:
    require(type(plan) is dict and set(plan) == {'version', 'table', 'columns', 'indexes'})
    version, table = plan['version'], plan['table']
    require(type(version) is int and 22 <= version <= 999)
    require(type(table) is str and re.fullmatch('ads_ext_[a-z][a-z0-9_]{0,31}', table))
    filename = f"{version:03}-{table.replace('_', '-')}.sql"
    columns, indexes = plan['columns'], plan['indexes']
    require(type(columns) is list and 1 <= len(columns) <= 24)
    require(type(indexes) is list and len(indexes) <= 4)
    names = {'id'}
    fields = ['"id" uuid PRIMARY KEY']
    for col in columns:
        require(type(col) is dict and set(col) == {'name', 'type'})
        name, kind = col['name'], col['type']
        quoted = identifier(name)
        require(name not in names | {'oid', 'xmin', 'xmax', 'cmin', 'cmax', 'ctid', 'tableoid'})
        require(type(kind) is str and kind in TYPES)
        names.add(name)
        fields.append(f'{quoted} {kind}')
    sql = ['BEGIN;', f'CREATE TABLE "{table}" (' + ', '.join(fields) + ');']
    for n, keys in enumerate(indexes):
        require(type(keys) is list and 1 <= len(keys) <= 3)
        require(all(type(k) is str and k in names for k in keys))
        require(len(set(keys)) == len(keys) and keys != ['id'] and keys not in indexes[:n])
        sql.append(f'CREATE INDEX "{table}_idx{n}" ON "{table}" (' +
                   ', '.join(map(identifier, keys)) + ');')
    sql.append(f"INSERT INTO ads_schema_migrations(filename) VALUES ('{filename}');")
    sql.append('COMMIT;')
    return filename, ('\n'.join(sql) + '\n').encode('ascii')


def _trusted(path, directory=False):
    for parent in path.parents:
        info = parent.lstat()
        require(stat.S_ISDIR(info.st_mode) and info.st_uid == 0 and not info.st_mode & 0o022)
    info = path.lstat()
    require(info.st_uid == 0 and not info.st_mode & 0o022)
    require((stat.S_ISDIR if directory else stat.S_ISREG)(info.st_mode))


def _uid(role):
    account = pwd.getpwnam(role)
    require(account.pw_uid != 0 and account.pw_gid != 0)
    return account.pw_uid, account.pw_gid


def _config():
    config = CONFIG / 'target.json'
    _trusted(config)
    _trusted(STATE, True)
    require(stat.S_IMODE(STATE.stat().st_mode) == 0o711)
    _trusted(STATE / 'audit', True)
    _trusted(STATE / 'archives', True)
    for folder in ('audit', 'archives'):
        require(stat.S_IMODE((STATE / folder).stat().st_mode) == 0o700)
    for exe in ('node', 'psql', 'pg_dump', 'pg_restore'):
        _trusted((Path('/usr/bin') / exe).resolve(strict=True))
    for file in ('backup.mjs', 'backup-crypto.mjs'):
        _trusted(TOOLS / file)
    require(len({_uid(r)[0] for r in (MIGRATE, BACKUP, DRILL, LAB)}) == 4)
    for role in (BACKUP, DRILL):
        info = (CONFIG / (role + '.key')).lstat()
        require(stat.S_ISREG(info.st_mode) and info.st_uid == _uid(role)[0]
                and stat.S_IMODE(info.st_mode) == 0o600 and info.st_nlink == 1)
    target = json.loads(config.read_bytes())
    require(set(target) == {'database', 'app', 'bindir'})
    directory = target['bindir']
    require(directory in ('/usr/bin', '/usr/pgsql-15/bin', '/usr/lib/postgresql/15/bin'))
    _trusted(Path(directory), True)
    _trusted(Path('/usr/bin'), True)
    for program in ('initdb', 'pg_ctl', 'postgres'):
        _trusted((Path(directory) / program).resolve(strict=True))
    for name in (target['database'], target['app']):
        identifier(name)
    require(target['app'] not in (MIGRATE, BACKUP, DRILL, LAB, 'postgres', 'public')
            and not target['app'].startswith('pg_'))
    require(not target['database'].startswith('ads_restore_'))
    return target['database'], target['app'], directory


def _exec(role, db, command, sql='', work=None, socket=None):
    require((role in (LAB, DRILL)) == bool(socket))
    uid, gid = _uid(role)
    env = {'PATH': '/usr/bin:/bin', 'HOME': '/nonexistent', 'LANG': 'C',
           'PGHOST': str(socket or '/run/postgresql'), 'PGPORT': '55432' if socket else '5432',
           'PGDATABASE': db, 'PGUSER': role, 'PGCONNECT_TIMEOUT': '5',
           'PGPASSFILE': '/dev/null'}
    if work:
        env.update(TMPDIR=str(work), ADS_BACKUP_KEY_FILE=str(CONFIG / (role + '.key')))
    result = subprocess.run(command, input=sql.encode('ascii'), capture_output=True,
                            cwd='/', env=env, user=uid, group=gid, extra_groups=[],
                            umask=0o077, timeout=600 if work else 45)
    require(result.returncode == 0)
    return result.stdout.decode('utf8').strip()


def _sql(role, db, sql, socket=None):
    return _exec(role, db, ['/usr/bin/psql', '-X', '-qAtw', '-v', 'ON_ERROR_STOP=1',
                            '-f', '-'], sql, socket=socket)


def _record(path, value):
    with path.open('xb') as out:
        os.fchmod(out.fileno(), 0o600)
        out.write(json.dumps(dict(value, timestamp=int(time.time())), sort_keys=True).encode())
        out.flush()
        os.fsync(out.fileno())
    fd = os.open(path.parent, os.O_DIRECTORY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def _validate(plan, ledger, nonce):
    filename, content = render(plan)
    require(type(nonce) is str and re.fullmatch('[0-9a-f]{32}', nonce))
    require(type(ledger) is dict and all(
        type(k) is str and re.fullmatch('[0-9]{3}-[a-z0-9_-]{1,100}[.]sql', k)
        and type(v) is str and re.fullmatch('[0-9a-f]{64}', v) for k, v in ledger.items()))
    require([int(k[:3]) for k in sorted(ledger)] ==
            [i for i in range(1, plan['version']) if i != 9])
    return filename, content


def _array(files):
    return 'ARRAY[' + ','.join("'" + k + "'" for k in sorted(files)) + ']::text[]'


_LOCK = """SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='20s';
SET LOCAL search_path=public;
SELECT pg_advisory_xact_lock(hashtextextended('ads_schema_migrations',0));
"""
_LEDGER = 'ARRAY(SELECT filename FROM public.ads_schema_migrations ORDER BY filename)'
_LIMITED = """NOT rolsuper AND NOT rolcreaterole AND NOT rolreplication AND NOT rolbypassrls"""


def _before(plan, ledger, app, major):
    table = plan['table']
    return f"""{_LEDGER}={_array(ledger)}
        AND to_regclass('public.{table}') IS NULL
        AND to_regtype('public.{table}') IS NULL
        AND EXISTS(SELECT FROM pg_roles WHERE rolname=current_user AND {_LIMITED}
                   AND NOT rolcreatedb AND rolname='{MIGRATE}')
        AND NOT EXISTS (SELECT FROM pg_roles WHERE rolname IN ('{DRILL}','{LAB}'))
        AND NOT EXISTS (SELECT FROM pg_database WHERE datname=current_database() AND datdba=current_user::regrole)
        AND current_setting('server_version_num')::int / 10000 = {major}
        AND EXISTS(SELECT FROM pg_roles WHERE rolname='{app}' AND {_LIMITED} AND NOT rolcreatedb)
        AND has_schema_privilege(current_user,'public','CREATE')
        AND has_table_privilege(current_user,'public.ads_schema_migrations','INSERT')
        AND NOT has_table_privilege(current_user,'public.ads_schema_migrations','UPDATE,DELETE,TRUNCATE')
        AND NOT has_schema_privilege('{app}','public','CREATE')
        AND NOT pg_has_role('{app}',current_user,'MEMBER')
        AND NOT pg_has_role('{app}','pg_write_all_data','MEMBER')
        AND NOT EXISTS (SELECT FROM pg_auth_members WHERE member=current_user::regrole)"""


def probe(plan, ledger, nonce) -> str:
    filename, content = _validate(plan, ledger, nonce)
    db, app, directory = _config()
    table = plan['table']
    major = _major(db, directory)
    answer = _sql(MIGRATE, db, f"""BEGIN READ ONLY;
{_LOCK}
SELECT CASE WHEN {_before(plan, ledger, app, major)} THEN 'before'
 WHEN current_setting('server_version_num')::int / 10000 = {major} AND {_LEDGER}={_array([*ledger, filename])}
 AND EXISTS (SELECT FROM pg_class WHERE oid=to_regclass('public.{table}')
   AND relkind='r' AND relowner=current_user::regrole)
 THEN 'after' ELSE 'unknown' END;
COMMIT;""")
    require(answer in ('before', 'after'))
    if answer == 'after':
        audit = STATE / 'audit' / nonce
        record = json.loads(audit.read_bytes())
        require(record['file'] == filename and record['sha256'] == hashlib.sha256(content).hexdigest()
                and record['base'] == hashlib.sha256(json.dumps(ledger, sort_keys=True).encode()).hexdigest()
                and audit.with_suffix('.verified').is_file())
    return answer


def _major(db, directory):
    major = _sql(MIGRATE, db, "SELECT current_setting('server_version_num')::int / 10000;")
    require(major == '15' or (major == '16' and directory == '/usr/bin'))
    for exe in ('psql', 'pg_dump', 'pg_restore', 'pg_ctl', 'initdb', 'postgres'):
        base = '/usr/bin' if exe in ('psql', 'pg_dump', 'pg_restore') else directory
        version = _exec(LAB, 'postgres', [base + '/' + exe, '--version'], socket='/nonexistent')
        require(re.fullmatch(rf'{exe} \(PostgreSQL\) {major}[.][0-9]+(?: [^\r\n]+)?', version))
    return int(major)


def _preflight(db, directory):
    major = _major(db, directory)
    require(_sql(BACKUP, db, f"""SELECT {_LIMITED} AND NOT rolcreatedb
        AND rolname='{BACKUP}' AND NOT has_schema_privilege(current_user,'public','CREATE')
        AND NOT has_table_privilege(current_user,'public.ads_schema_migrations','INSERT,UPDATE,DELETE')
        FROM pg_roles WHERE rolname=current_user;""") == 't')

    return major


def _quiet(expires):
    return f"""extract(epoch FROM clock_timestamp()) < {expires}
      AND NOT EXISTS (SELECT FROM pg_stat_activity WHERE datname=current_database()
                      AND pid<>pg_backend_pid())
      AND NOT EXISTS (SELECT FROM pg_prepared_xacts WHERE database=current_database())
      AND NOT EXISTS (SELECT FROM pg_stat_subscription WHERE pid IS NOT NULL)"""


def _drill(archive, digest, scratch, ledger, directory):
    # A new socket namespace for every rehearsal. No persistent cluster or TCP.
    lab = Path(tempfile.mkdtemp(prefix='lab-', dir=STATE))
    data = str(lab / 'data')
    ctl = [directory + '/pg_ctl', '-D', data, '-w', '-t', '25']
    def local(command):
        return _exec(LAB, 'postgres', command, socket=lab)
    os.chown(lab, *_uid(LAB))
    lab.chmod(0o711)
    started = False
    try:
        local([directory + '/initdb', '-D', data, '-E', 'UTF8', '--no-locale',
               '--auth-local=peer', '--auth-host=reject'])
        started = True
        local(ctl + ['-l', str(lab / 'log'), '-o',
                     f"-c listen_addresses='' -p 55432 -k {lab}", 'start'])
        _sql(LAB, 'postgres', f"""CREATE ROLE {DRILL} LOGIN;
CREATE DATABASE "{scratch}" TEMPLATE template0 OWNER {DRILL};
REVOKE ALL ON DATABASE "{scratch}" FROM PUBLIC;""", lab)
        _restore(archive, digest, scratch, ledger, lab)
    finally:
        # If stop cannot be confirmed, retain the private lab for SRE inspection.
        if started:
            local(ctl + ['-m', 'fast', 'stop'])
        shutil.rmtree(lab)


def _restore(archive, digest, scratch, ledger, lab):
    command = ['/usr/bin/node', str(TOOLS / 'backup.mjs')]
    with tempfile.TemporaryDirectory(dir=STATE) as tmp:
        work = Path(tmp)
        sealed = work / 'sealed'
        verify = hashlib.sha256()
        with archive.open('rb') as src, sealed.open('xb') as dst:
            os.fchmod(dst.fileno(), 0o600)
            while chunk := src.read(1024 * 1024):
                verify.update(chunk)
                dst.write(chunk)
        require(verify.digest() == digest.digest())
        os.chown(sealed, *_uid(DRILL))
        os.chown(work, *_uid(DRILL))
        _exec(DRILL, scratch, command + ['restore', str(sealed)], work=work, socket=lab)
    require(_sql(DRILL, scratch, f"SELECT current_database()='{scratch}' AND {_LEDGER}={_array(ledger)};", lab) == 't')


def _backup(db, ledger, nonce, directory):
    # Only the two service accounts see plaintext. The privileged process
    # copies sealed bytes, never loads Javascript and never runs pg_restore.
    archive = STATE / 'archives' / (nonce + '.sealed')
    scratch = 'ads_restore_' + nonce
    command = ['/usr/bin/node', str(TOOLS / 'backup.mjs')]
    digest = hashlib.sha256()
    with tempfile.TemporaryDirectory(dir=STATE) as tmp:
        work = Path(tmp)
        os.chown(work, *_uid(BACKUP))
        sealed = work / 'sealed'
        _exec(BACKUP, db, command + ['dump', str(sealed)], work=work)
        with os.fdopen(os.open(sealed, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), 'rb') as src:
            info = os.fstat(src.fileno())
            require(stat.S_ISREG(info.st_mode) and info.st_uid == _uid(BACKUP)[0]
                    and info.st_nlink == 1 and info.st_size > 36)
            with archive.open('xb') as dst:
                os.fchmod(dst.fileno(), 0o600)
                while chunk := src.read(1024 * 1024):
                    digest.update(chunk)
                    dst.write(chunk)
                dst.flush()
                os.fsync(dst.fileno())
    fd = os.open(archive.parent, os.O_DIRECTORY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)
    _drill(archive, digest, scratch, ledger, directory)
    return digest.hexdigest()


def run(action: str, plan: dict, ledger: dict[str, str], nonce: str, *, expires=None) -> None:
    require(action in ('check', 'deploy'))
    filename, content = _validate(plan, ledger, nonce)
    db, app, directory = _config()
    audit = STATE / 'audit' / nonce
    require(not audit.exists() and probe(plan, ledger, nonce) == 'before')
    major = _preflight(db, directory)
    if action == 'check':
        return
    require(type(expires) is int and time.time() < expires < 2**53)
    require(_sql(MIGRATE, db, 'SELECT ' + _quiet(expires) + ';') == 't')
    # The release gate holds its process lock and has stopped the application.
    # O_EXCL makes a failed or interrupted nonce non-reusable as well.
    _record(audit, {'file': filename, 'sha256': hashlib.sha256(content).hexdigest(),
                    'base': hashlib.sha256(json.dumps(ledger, sort_keys=True).encode()).hexdigest()})
    try:
        digest = _backup(db, ledger, nonce, directory)
        _record(audit.with_suffix('.verified'), {'archive': digest})
        # Recheck after waiting for the same transaction lock as openDb.
        # Nothing comes from a client-supplied SQL file.
        ddl = content.decode('ascii').splitlines()[1:-1]
        table = plan['table']
        require(time.time() < expires)
        _sql(MIGRATE, db, f"""BEGIN;
{_LOCK}
DO $guard$ BEGIN IF NOT ({_before(plan, ledger, app, major)} AND {_quiet(expires)}) THEN
 RAISE EXCEPTION 'baseline mismatch'; END IF; END $guard$;
{chr(10).join(ddl)}
REVOKE ALL ON "{table}" FROM PUBLIC;
GRANT SELECT, INSERT ON "{table}" TO "{app}";
GRANT SELECT ON "{table}" TO "{BACKUP}";
DO $acl$ BEGIN IF EXISTS (
 SELECT FROM pg_class c, LATERAL aclexplode(c.relacl) a
 WHERE c.oid='public.{table}'::regclass AND a.grantee<>c.relowner AND
 (a.is_grantable OR NOT ((a.grantee='{app}'::regrole AND a.privilege_type IN ('SELECT','INSERT'))
 OR (a.grantee='{BACKUP}'::regrole AND a.privilege_type='SELECT'))))
 THEN RAISE EXCEPTION 'unexpected grants'; END IF; END $acl$;
COMMIT;""")
        require(probe(plan, ledger, nonce) == 'after')
        _record(audit.with_suffix('.committed'), {'file': filename})
    except Exception:
        _record(audit.with_suffix('.interrupted'), {'file': filename})
        raise

"""Local peer-only worker. Run with python3 -I from a protected installation."""
import fcntl
import os
import pwd
import re
import stat
import subprocess
import sys
import time
from pathlib import Path

STATE = Path("/run/aidatastory-retention")
ROLE = "ads_visit_gc"


def require(ok):
    if not ok:
        raise RuntimeError("retention guard")


def drain(database):
    require(re.fullmatch("[a-z][a-z0-9_]{0,62}", database))
    deadline = time.monotonic() + 90
    for _ in range(50):
        remaining = deadline - time.monotonic()
        require(remaining > 0)
        now = int(time.time())
        sql = (f"SELECT CASE WHEN abs(extract(epoch FROM statement_timestamp()) - {now}) <= 2 "
               "THEN ads_retention.prune() ELSE -1 END")
        response = subprocess.run(
            ["/usr/bin/psql", "-X", "-w", "-qAt", "-v", "ON_ERROR_STOP=1",
             "-h", "/run/postgresql", "-p", "5432", "-U", ROLE, "-d", database, "-c", sql],
            cwd="/", env={"PGCONNECT_TIMEOUT": "3", "PGPASSFILE": "/dev/null",
                          "PGOPTIONS": "-c statement_timeout=5000 -c lock_timeout=1000"},
            stdin=subprocess.DEVNULL, stderr=subprocess.DEVNULL, stdout=subprocess.PIPE,
            timeout=min(10, remaining), check=True).stdout
        if response == b"0\n":
            continue
        require(re.fullmatch(rb"[0-9]{10}\n", response))
        require(0 <= time.time() - int(response) <= 2)
        return b"visit-retention-v1 " + response
    raise RuntimeError("backlog")


def main():
    uid = os.getuid()
    require(uid != 0 and uid == os.geteuid() == pwd.getpwnam(ROLE).pw_uid)
    parent = STATE.parent.lstat()
    require(stat.S_ISDIR(parent.st_mode) and parent.st_uid == 0 and not parent.st_mode & 0o022)
    lock = os.open(STATE, os.O_DIRECTORY | os.O_NOFOLLOW | os.O_RDONLY)
    try:
        directory = os.fstat(lock)
        require(directory.st_uid == uid and stat.S_IMODE(directory.st_mode) == 0o755)
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        ok = STATE / "ok"
        pending = STATE / ".pending"
        try:
            require(len(sys.argv) == 1)
            signal = drain(os.environ["ADS_VISIT_GC_DATABASE"])
            pending.unlink(missing_ok=True)
            os.umask(0o022)
            fd = os.open(pending, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o644)
            with os.fdopen(fd, "wb") as stream:
                stream.write(signal)
                stream.flush()
                os.fsync(fd)
                meta = os.fstat(fd)
                require(meta.st_uid == uid and meta.st_nlink == 1 and stat.S_IMODE(meta.st_mode) == 0o644)
                require(abs(meta.st_mtime - int(signal.split()[1])) <= 2)
            os.replace(pending, ok)
        except BaseException:
            ok.unlink(missing_ok=True)
            raise
    finally:
        os.close(lock)


if __name__ == "__main__":
    try:
        main()
    except Exception:
        sys.exit("visit-retention failed")
    print("visit-retention ok")

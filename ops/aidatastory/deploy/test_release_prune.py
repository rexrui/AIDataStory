import contextlib
import fcntl
import importlib.util
import io
import json
import os
from pathlib import Path
import sys
import tempfile
import time
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location(
    'prune', Path(__file__).with_name('aidatastory-release-prune.py'))
prune = importlib.util.module_from_spec(spec)
spec.loader.exec_module(prune)


class Planning(unittest.TestCase):
    def test_cutoff_tie(self):
        with self.assertRaisesRegex(prune.Stop, 'ambiguous'):
            prune.plan(['a', 'b'], dict.fromkeys('abcdef', (1, 1, 1)))

    def test_few(self):
        self.assertEqual(prune.plan(['a', 'b'], {'a': (), 'b': ()}), (['a', 'b'], []))

    def test_mounts(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(prune, 'PROC', Path(tmp)):
            folder = Path('/opt/example/releases')
            mounts = Path(tmp) / 'self/mountinfo'
            mounts.parent.mkdir()
            for pair in (r'/ /opt/example/releases/child\040name', '/opt/example/releases/a /mnt'):
                mounts.write_text('1 0 8:1 ' + pair + ' rw - ext4 /dev/test rw\n')
                with self.assertRaisesRegex(prune.Stop, 'mounted'):
                    prune.unmounted(folder)


@unittest.skipUnless(sys.platform == 'linux' and os.geteuid() == 0,
                     'use disposable Linux root container')
class Integration(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory(dir='/opt')
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        change = patch.object(prune, 'ROOT', self.root)
        change.start()
        self.addCleanup(change.stop)
        self.folder = self.root / 'releases'
        self.folder.mkdir()
        self.lock = self.root / '.release.lock'
        self.lock.touch()
        self.versions = []
        for index in range(7):
            path = self.folder / ('ads-%040x' % index)
            self.versions.append(path)
            for prefix, names in prune.LAYOUT.items():
                for name in names:
                    child = path / prefix / name
                    if '.' in name:
                        child.touch()
                    else:
                        child.mkdir(parents=True, exist_ok=True)
            (path / 'apps/server/dist/db.js').touch()
            bins = path / 'apps/server/node_modules/.bin'
            bins.mkdir()
            (bins.parent / "pino").mkdir()
            (bins.parent / "pino/bin.js").touch()
            (bins / 'pino').symlink_to('../pino/bin.js')
            os.utime(path, (100 - index, 100 - index))
            time.sleep(.012)
        self.current = self.root / 'current'
        self.current.symlink_to(self.versions[6])
        self.previous = self.root / 'previous'
        self.previous.symlink_to(self.versions[0].relative_to(self.root))
        self.old = self.versions[1]
        self.log = io.StringIO()
        redirect = contextlib.redirect_stdout(self.log)
        redirect.__enter__()
        self.addCleanup(redirect.__exit__, None, None, None)

    def test_preview_apply_idempotent(self):
        legacy = self.folder / 'ads-ABC'
        legacy.mkdir()
        (legacy / 'uploads').touch()
        prune.maintain()
        self.assertTrue(all(p.exists() for p in self.versions))
        prune.maintain(True)
        prune.maintain(True)
        self.assertEqual(set(self.folder.iterdir()), {legacy, self.versions[0], *self.versions[3:]})
        self.assertTrue((legacy / 'uploads').exists())
        events = [json.loads(line)['event'] for line in self.log.getvalue().splitlines()]
        self.assertEqual(events.count('removed'), 2)
        self.assertEqual(events[-1], 'unchanged')

    def test_lock_busy(self):
        with self.lock.open('a') as handle:
            fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
            prune.maintain(True)
        self.assertIn('busy', self.log.getvalue())
        self.assertTrue(self.old.exists())

    def blocked(self, reason):
        with self.assertRaisesRegex(prune.Stop, reason):
            prune.maintain(True)
        self.assertTrue(self.old.exists())

    def test_pending(self):
        (self.root / '.migration-pending').symlink_to('absent')
        self.blocked('migration')

    def test_pointer(self):
        self.previous.unlink()
        self.previous.symlink_to(self.current)
        self.blocked('invalid-pointer')

    def test_alias(self):
        (self.folder / ('ads-' + 'f' * 40)).symlink_to(self.old)
        self.blocked('unsafe')

    def test_link_inside(self):
        (self.old / 'apps/web/alias').symlink_to(self.root)
        self.blocked('unsafe-link')

    def test_data_in_second_candidate(self):
        (self.versions[2] / 'apps/web/uploads').mkdir()
        self.blocked('possible-data')

    def test_permissions(self):
        self.old.chmod(0o777)
        self.blocked('unsafe-permissions')

    def test_unexpected_contents(self):
        (self.old / 'archives').mkdir()
        self.blocked('unexpected-layout')

    def test_file_in_use(self):
        with (self.old / 'marketing/index.html').open():
            self.blocked('in-use')

    def test_cwd_in_use(self):
        cwd = os.getcwd()
        try:
            os.chdir(self.old)
            self.blocked('in-use')
        finally:
            os.chdir(cwd)

    def test_pointer_race(self):
        def switch(paths):
            self.previous.unlink()
            self.previous.symlink_to(self.old)
        with patch.object(prune, 'unused', side_effect=switch):
            self.blocked('state-changed')

    def test_lock_replaced(self):
        def switch(paths):
            self.lock.unlink()
            self.lock.touch()
        with patch.object(prune, "unused", side_effect=switch):
            self.blocked("lock-changed")

    def test_symlink_lock(self):
        self.lock.unlink()
        self.lock.symlink_to(self.old / "marketing/index.html")
        with self.assertRaises(OSError):
            prune.maintain(True)
        self.assertTrue(self.old.exists())

    def test_special_file(self):
        os.mkfifo(self.old / "apps/web/pipe")
        self.blocked("special-file")

    def test_hardlink(self):
        os.link(self.old / "marketing/index.html", self.root / "external")
        self.blocked("special-file")

    def test_invalid_bin(self):
        link = self.old / "apps/server/node_modules/.bin/pino"
        link.unlink()
        link.symlink_to("../../outside")
        self.blocked("unsafe-link")

    def test_interruption(self):
        with patch.object(prune.shutil, 'rmtree', side_effect=OSError):
            with self.assertRaises(OSError):
                prune.maintain(True)
        with self.assertRaisesRegex(prune.Stop, 'unfinished'):
            prune.maintain(True)
        self.assertTrue(self.versions[2].exists())


if __name__ == '__main__':
    unittest.main()

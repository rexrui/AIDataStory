import base64
import hashlib
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import release


class DeployTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        root = Path(temp.name).resolve()
        self.current = root / 'current'
        self.old = root / 'releases' / 'base-1234567'
        self.file = 'apps/web/atlas.css'
        (self.old / self.file).parent.mkdir(parents=True)
        (self.old / self.file).write_bytes(b'old')
        self.current.symlink_to(self.old)
        self.payload = dict(base=self.old.name, commit='1' * 40,
                            files=[dict(path=self.file, data=base64.b64encode(b'new').decode(),
                                        sha256=hashlib.sha256(b'new').hexdigest())])
        change = patch.object(release, 'ROOT', root)
        change.start()
        self.addCleanup(change.stop)

    def run_action(self, action):
        return release.execute(action, json.dumps(self.payload).encode())

    def test_restricted(self):
        for path in ['../data', '/etc/hosts', 'apps/web/../config.js', 'apps/server/src/index.js',
                     'apps/server/node_modules/a.js', 'apps/web/.env', 'apps/web/a.sh',
                     'apps/server/migrations/file.sql', 'apps/web/node_modules/test.js']:
            self.payload['files'][0]['path'] = path
            with self.assertRaises(ValueError, msg=path):
                self.run_action('check')
        self.payload['files'][0]['path'] = self.file
        with self.assertRaises(ValueError):
            self.run_action('shell')
        self.payload['files'][0]['sha256'] = '0' * 64
        with self.assertRaises(ValueError):
            self.run_action('check')
        self.assertEqual(self.current.resolve(), self.old)

    def test_bundle_boundary(self):
        bundle = 'apps/server/dist/assets/discovery-client.mjs'
        item = self.payload['files'][0]
        item['path'] = bundle
        with self.assertRaises(ValueError):
            self.run_action('check')
        (self.old / bundle).parent.mkdir(parents=True)
        for path in ['apps/server/dist/assets/other.mjs', 'apps/server/dist/discovery-client.mjs',
                     bundle + '.mjs', bundle + '.map', bundle.upper(), bundle.replace('mjs', 'css')]:
            item['path'] = path
            with self.assertRaises(ValueError, msg=path):
                self.run_action('check')
        item['path'] = bundle
        (self.old / bundle).symlink_to(self.old / self.file)
        with self.assertRaises(ValueError):
            self.run_action('deploy')

    @patch('release.subprocess.run')
    def test_health(self, run):
        run.return_value.returncode = 0
        for data in [b'not json', b'{"status":"error","message":"ok"}']:
            run.return_value.stdout = data
            self.assertFalse(release.healthy())
        run.return_value.stdout = b'{"status":"ok"}'
        self.assertTrue(release.healthy())

    def test_link(self):
        (self.old / 'apps/web/link').symlink_to(self.old)
        self.payload['files'][0]['path'] = 'apps/web/link/test.js'
        with self.assertRaises(ValueError):
            self.run_action('check')

    @patch('release.restart')
    def test_publish_rollback(self, restart):
        self.run_action('check')
        restart.assert_not_called()
        self.assertEqual(self.current.resolve(), self.old)
        self.run_action('deploy')
        self.assertEqual((self.current / self.file).read_bytes(), b'new')
        self.assertEqual((self.old / self.file).read_bytes(), b'old')
        with self.assertRaises(ValueError):
            self.run_action('deploy')
        release.execute('rollback', b'')
        self.assertEqual(self.current.resolve(), self.old)
        self.assertEqual(restart.call_count, 2)

    @patch('release.restart', side_effect=[RuntimeError(), None])
    def test_failed_health_reverts(self, restart):
        with self.assertRaises(RuntimeError):
            self.run_action('deploy')
        self.assertEqual(self.current.resolve(), self.old)
        self.assertEqual(restart.call_count, 2)


if __name__ == '__main__':
    unittest.main()

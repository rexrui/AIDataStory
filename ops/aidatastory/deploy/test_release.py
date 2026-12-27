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
        server = self.old / 'apps/server'
        (server / 'dist').mkdir(parents=True)
        (server / 'migrations').mkdir()
        (server / 'dist/db.js').write_text("export const migrationFiles = ['019-usage.sql'];")
        (server / 'migrations/019-usage.sql').write_bytes(b'fixture')
        self.current.symlink_to(self.old)
        self.payload = dict(base=self.old.name, commit='1' * 40,
                            files=[dict(path=self.file, data=base64.b64encode(b'new').decode(),
                                        sha256=hashlib.sha256(b'new').hexdigest())])
        change = patch.object(release, 'ROOT', root)
        change.start()
        self.addCleanup(change.stop)

    def run_action(self, action):
        return release.execute(action, json.dumps(self.payload).encode())

    @patch.object(release, 'schema_module')
    @patch.object(release.subprocess, 'run')
    @patch.object(release, 'trusted_file')
    def test_observe(self, trusted, run, module):
        schema = module.return_value
        schema.STATE = schema.CONFIG = self.old
        (self.old / 'archives').mkdir()
        (self.old / 'pg_wal').mkdir()
        (self.old / 'monitor-pgdata').write_text(str(self.old))
        schema._config.return_value = ('db', 'app', 'bin')
        schema._sql.return_value = '123|2|0|0'
        run.return_value.stdout = ('ActiveState=active\nKillMode=control-group\n'
                                   'TimeoutStopUSec=45s\nRestart=no\nSendSIGKILL=yes\n')
        out = release.execute('observe', b'')
        self.assertEqual(out['otherClients'], 2)
        self.assertEqual(out['volumes']['wal']['group'], out['volumes']['backup']['group'])
        self.assertNotIn(str(self.old), json.dumps(out))
        self.assertIsNone(out['transfersInFlight'])
        self.assertIsNone(out['writesFenced'])
        self.assertIsNone(out['objectsProtected'])
        role, db, sql = schema._sql.call_args.args
        self.assertEqual((role, db), (schema.BACKUP, 'db'))
        self.assertIn('BEGIN READ ONLY', sql)
        self.assertRaises(ValueError, release.execute, 'observe', b'arg')
        schema._sql.return_value = 'bad'
        self.assertRaises(ValueError, release.execute, 'observe', b'')
        run.return_value.stdout = ''
        self.assertRaises(ValueError, release.execute, 'observe', b'')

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

    @patch('release.restart')
    def test_schema_boundary(self, restart):
        self.run_action('deploy')
        server = self.current / 'apps/server'
        registry = server / 'dist/db.js'
        original = registry.read_bytes()
        extra = server / 'migrations/020-asset-stars.sql'
        extra.write_bytes(b'new')
        registry.write_text("export const migrationFiles = ['019-usage.sql', '020-asset-stars.sql'];")
        active = self.current.resolve()
        def rejected():
            with self.assertRaises(ValueError):
                release.execute('rollback', b'')
            self.assertEqual(self.current.resolve(), active)
            self.assertEqual(release.version('previous'), self.old)
            self.assertEqual(restart.call_count, 1)
        rejected()
        registry.write_bytes(original)
        rejected()
        extra.unlink()
        file = server / 'migrations/019-usage.sql'
        file.write_bytes(b'changed')
        rejected()
        file.unlink()
        rejected()
        file.symlink_to(self.old / 'apps/server/migrations/019-usage.sql')
        rejected()

    def test_check_registry_change(self):
        data = b"export const migrationFiles = ['021-user-admin.sql'];"
        self.payload['files'][0] = dict(path='apps/server/dist/db.js',
            data=base64.b64encode(data).decode(), sha256=hashlib.sha256(data).hexdigest())
        with self.assertRaises(ValueError):
            self.run_action('check')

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

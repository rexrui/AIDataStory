"""Real ephemeral signatures. No remote SSH, service manager or database."""
import base64
import hashlib
import json
from pathlib import Path
import subprocess
import time
from unittest import TestCase
from unittest.mock import patch, Mock

import release
import schema
import test_release


class Signed(TestCase):
    run_action = test_release.DeployTest.run_action

    def setUp(self):
        test_release.DeployTest.setUp(self)
        self.old = self.old.rename(self.old.parent / ('ads-' + 'a'*40))
        release.point('current', self.old)
        self.payload['base'] = self.old.name
        root = release.ROOT
        self.key = root/'fixture'
        subprocess.run(['ssh-keygen','-q','-t','ed25519','-N','','-f',str(self.key)],check=True)
        signers = root/'signers'
        signers.write_text('release-review '+self.key.with_suffix('.pub').read_text())
        self.db = Mock(render=schema.render)
        self.db.probe.return_value = 'after'
        self.restart = Mock()
        for name, value in [('APPROVERS',signers),('trusted_file',Mock()),
                            ('schema_module',lambda:self.db),('restart',self.restart)]:
            change = patch.object(release,name,value)
            change.start()
            self.addCleanup(change.stop)
        self.ready = '022-ads-ext-notes.sql'
        real = subprocess.run
        def safe_run(argv, **kw):
            if argv[0] == '/usr/bin/curl':
                self.assertTrue(argv[-1].endswith('/readyz'))
                return Mock(stdout=json.dumps(dict(ready=True,version=self.ready,issues=[])))
            if argv[0] == '/usr/bin/systemctl':
                self.assertEqual(argv[1:],['stop','aidatastory.service'])
                return
            self.assertIn(argv[0],['ssh-keygen','/usr/bin/ssh-keygen'])
            return real(argv,**kw)
        change = patch.object(subprocess,'run',safe_run)
        change.start()
        self.addCleanup(change.stop)
        plan = dict(version=22,table='ads_ext_notes',columns=[dict(name='label',type='text')],indexes=[['label']])
        self.name, self.sql = schema.render(plan)
        folder = self.old/'apps/server'
        (folder/'migrations/019-usage.sql').rename(folder/'migrations/021-user-admin.sql')
        db = folder/'dist/db.js'
        db.write_text("export const migrationFiles = ['021-user-admin.sql'];")
        data = db.read_text().replace(']',", '"+self.name+"']").encode()
        self.payload['files'].append(dict(path='apps/server/dist/db.js',data=base64.b64encode(data).decode(),
                                          sha256=hashlib.sha256(data).hexdigest()))
        hashes = release.migration_snapshot(self.old)[1]
        hashes[self.name] = hashlib.sha256(self.sql).hexdigest()
        now = int(time.time())
        self.ticket = dict(scope=release.NAMESPACE,action='deploy',base=self.old.name,commit=self.payload['commit'],
                           files={f['path']:f['sha256'] for f in self.payload['files']},migrations=hashes,
                           issued=now,expires=now+900,nonce='b'*32,plan=plan)
        pairs = sorted([*self.ticket['files'].items(), *hashes.items()])
        self.ticket['manifest'] = hashlib.sha256(json.dumps(pairs,separators=(',',':')).encode()).hexdigest()
        self.sign()

    def sign(self, **changes):
        message = json.dumps({**self.ticket,**changes})
        self.payload['approval'] = message
        self.payload['signature'] = subprocess.run(['ssh-keygen','-Y','sign','-f',str(self.key),
            '-n',release.NAMESPACE],input=message,text=True,capture_output=True,check=True).stdout

    def assert_blocked(self):
        with patch.object(release,'healthy',return_value=False):
            self.assertTrue(release.execute('status',b'')['blocked'])
        self.assertTrue((release.ROOT/('.used-'+self.ticket['nonce'])).is_file())
        for action in ('restart','rollback','check','deploy'):
            with self.assertRaises(ValueError):
                self.run_action(action)

    def test_interrupted_start(self):
        self.restart.side_effect = KeyboardInterrupt()
        with self.assertRaises(KeyboardInterrupt):
            self.run_action('deploy')
        self.assert_blocked()

    def test_binding(self):
        self.payload['approval'] += ' '
        with self.assertRaises(subprocess.CalledProcessError):
            self.run_action('check')
        for diff in [dict(action='restart'),dict(scope='staging'),dict(expires=0),dict(issued=0),
                     dict(commit='2'*40),dict(base='ads-'+'c'*40),dict(files={}),dict(migrations={}),dict(manifest="bad"),
                     dict(plan={**self.ticket['plan'],'sql':'SELECT 1'})]:
            self.sign(**diff)
            with self.assertRaises(ValueError):
                self.run_action('check')
        self.db.run.assert_not_called()
        self.restart.assert_not_called()

    def test_revoke_and_strip(self):
        self.run_action('check')
        (release.ROOT/'signers').write_text('')
        with self.assertRaises(subprocess.CalledProcessError):
            self.run_action('deploy')
        del self.payload['approval'], self.payload['signature']
        with self.assertRaises(ValueError):
            self.run_action('deploy')
        self.assertEqual(self.current.resolve(),self.old)
        self.restart.assert_not_called()

    def test_apply(self):
        self.run_action('check')
        self.assertFalse(list(release.ROOT.glob('.used-*')))
        self.run_action('deploy')
        self.assertFalse((release.ROOT/'.migration-pending').exists())
        self.assertEqual((self.current/'apps/server/migrations'/self.name).read_bytes(),self.sql)
        self.assertEqual([c.args[0] for c in self.db.run.call_args_list],['check','check','deploy'])
        with self.assertRaises(ValueError):
            release.execute('rollback',b'')
        self.restart.assert_called_once()

    def test_failure_reservation(self):
        self.db.run.side_effect = [None,RuntimeError()]
        self.ready = '021-user-admin.sql'
        self.db.probe.return_value = 'before'
        with self.assertRaises(RuntimeError):
            self.run_action('deploy')
        self.assert_blocked()
        self.assertEqual(self.current.resolve(),self.old)
        self.restart.assert_called_once()
        with self.assertRaises(ValueError):
            release.validate(json.dumps(self.payload),self.old)

    def test_unknown_ledger_blocks(self):
        self.db.run.side_effect = [None,RuntimeError()]
        self.db.probe.side_effect = RuntimeError()
        with self.assertRaises(RuntimeError):
            self.run_action('deploy')
        with self.assertRaises(ValueError):
            release.execute('restart', b'')
        self.restart.assert_not_called()

    def test_wrong_ready_version(self):
        self.ready = '021-user-admin.sql'
        with self.assertRaises(ValueError):
            self.run_action('deploy')
        self.assert_blocked()
        self.assertEqual(self.current.resolve().name,'ads-'+'1'*40)
        self.assertEqual(self.db.run.call_args.kwargs['expires'],self.ticket['expires'])

    def test_no_auto_rollback_after_commit(self):
        self.restart.side_effect = RuntimeError()
        with self.assertRaises(RuntimeError):
            self.run_action('deploy')
        self.assert_blocked()
        self.assertEqual(self.current.resolve().name,'ads-'+'1'*40)
        self.restart.assert_called_once()

"""Run the Node client against a temporary git repository and a local SSH double."""
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

HERE = Path(__file__).resolve().parent
BUNDLE = 'apps/server/dist/assets/discovery-client.mjs'


class ClientTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name).resolve()
        self.repo = root / 'repo'
        self.repo.mkdir()
        self.log = root / 'calls'
        self.env = dict(os.environ, PATH=str(root)+os.pathsep+os.environ['PATH'],
                        HOME=str(root), PYTHONPATH=str(HERE), GIT_CONFIG_NOSYSTEM='1')
        ssh = root / 'ssh'
        ssh.write_text("""#!/usr/bin/env python3
import json, os, sys, release
from pathlib import Path
release.ROOT = Path.home()
release.restart = lambda: None
release.healthy = lambda: True
release.shutil.disk_usage = lambda path: type('Disk', (), {'free': 2**31})
with (release.ROOT/'calls').open('a') as log:
    print(json.dumps(sys.argv[1:]), file=log)
if os.getenv('SIGNED_TEST'):
    import schema
    release.trusted_file = lambda path: None
    release.APPROVERS = release.ROOT/'signers'
    release.schema_module = lambda: schema
    schema.run = lambda action, plan, ledger, nonce, **kw: schema._validate(plan,ledger,nonce)
    release.verify_ready = lambda name: None
    schema.probe = lambda *args: 'after'
    original = release.subprocess.run
    def fake_service(argv,**kwargs):
        if argv[0] == '/usr/bin/ssh-keygen':
            return original(argv,**kwargs)
        assert argv == ['/usr/bin/systemctl','stop','aidatastory.service']
    release.subprocess.run = fake_service
action = sys.argv[-1]
if os.getenv('FAIL_AUTH'):
    sys.exit(255)
result = release.execute(action, sys.stdin.buffer.read())
if action == 'check' and os.getenv('BAD'):
    result[os.environ['BAD']] = {}
print(json.dumps(result))
""")
        ssh.chmod(0o700)
        old = root / 'releases/base'
        for directory, data in [(old,b'old'),(self.repo,b'new')]:
            file = directory / BUNDLE
            file.parent.mkdir(parents=True)
            file.write_bytes(data)
        (old/'apps/server/dist/db.js').write_text("export const migrationFiles = ['019-usage.sql'];")
        (old/'apps/server/migrations').mkdir()
        (old/'apps/server/migrations/019-usage.sql').write_bytes(b'fixture')
        self.current = root / 'current'
        self.current.symlink_to(old)
        def git(*args):
            return subprocess.check_output(['git', *args], cwd=self.repo, env=self.env).decode().strip()
        git('init', '-q')
        git('config', 'aidatastory.deployHost', 'fake.invalid')
        git('add', BUNDLE)
        git('-c', 'user.name=test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'fixture')
        self.target = 'ads-' + git('rev-parse', 'HEAD')

    def client(self, *args, code=0, **env):
        run = subprocess.run(['node', HERE/'client.mjs', *args], cwd=self.repo,
                             env={**self.env, **env}, capture_output=True, timeout=10)
        self.assertEqual(run.returncode, code, run.stderr)
        if not code:
            return json.loads(run.stdout)

    def test_signed_client(self):
        import schema
        root = self.repo.parent
        base = 'ads-'+'a'*40
        old = self.current.resolve().rename(root/'releases'/base)
        (old/'apps/server/migrations/019-usage.sql').unlink()
        self.current.unlink()
        self.current.symlink_to(old)
        key = root/'ephemeral'
        subprocess.run(['ssh-keygen','-q','-t','ed25519','-N','','-f',key],check=True)
        (root/'signers').write_text('release-review '+key.with_suffix('.pub').read_text())
        plan = dict(version=22,table='ads_ext_notes',columns=[dict(name='label',type='text')],indexes=[['label']])
        spec = root/'plan'
        spec.write_text(json.dumps(plan))
        filename, sql = schema.render(plan)
        registry = 'apps/server/dist/db.js'
        names = [f'{n:03}-fixture.sql' for n in range(1,22) if n != 9]
        for directory in [old,self.repo]:
            folder = directory/'apps/server/migrations'
            folder.mkdir(exist_ok=True)
            for name in names:
                (folder/name).write_text('fixture')
            ordered = names if directory == old else names+[filename]
            (directory/registry).write_text(f"export const migrationFiles = {ordered!r};")
        (self.repo/'apps/server/migrations'/filename).write_bytes(sql)
        for args in [['add','.'],['-c','user.name=test','-c','user.email=test@example.invalid','commit','-qm','v22']]:
            subprocess.run(['git',*args],cwd=self.repo,env=self.env,check=True)
        args = [base,registry,BUNDLE]
        ticket = self.client('prepare',spec,*args)
        self.assertFalse(self.log.exists())
        approval = root/'approval'
        approval.write_text(json.dumps(ticket))
        subprocess.run(['ssh-keygen','-Y','sign','-f',key,'-n','aidatastory-production-add-v1',approval],
                       check=True,capture_output=True)
        self.assertEqual(self.client('deploy','--approval',approval,*args,SIGNED_TEST='1'),'ads-'+ticket['commit'])
        self.assertEqual((self.current/'apps/server/migrations'/filename).read_bytes(),sql)

    def test_gateway_rejects_arguments(self):
        for command in ['', 'deploy --force', 'rollback now', 'sh', 'check; status']:
            run = subprocess.run(['/bin/sh', HERE/'gate.sh'], env={'SSH_ORIGINAL_COMMAND':command})
            self.assertEqual(run.returncode,126)

    def test_roundtrip(self):
        self.assertEqual(self.client('check','base',BUNDLE)['target'],self.target)
        self.assertEqual((self.current/BUNDLE).read_bytes(), b'old')
        self.assertEqual(self.client('deploy','base',BUNDLE),self.target)
        self.assertEqual((self.current/BUNDLE).read_bytes(), b'new')
        self.assertEqual(self.client('status')['previous'], 'base')
        self.assertEqual(self.client('rollback'), 'base')
        self.assertEqual((self.current/BUNDLE).read_bytes(), b'old')
        calls = [json.loads(line) for line in self.log.read_text().splitlines()]
        self.assertEqual([call[-1] for call in calls], ['check','check','deploy','status','rollback'])
        for call in calls:
            self.assertEqual(call[-2], 'ads-deploy@fake.invalid')
            self.assertEqual(call[call.index('-i')+1], str(self.repo.parent/'.ssh/aidatastory_deploy'))
            for option in ['BatchMode=yes','PreferredAuthentications=publickey','IdentityAgent=none',
                           'IdentitiesOnly=yes','StrictHostKeyChecking=yes','ClearAllForwardings=yes','-T']:
                self.assertIn(option,call)

    def test_fail_closed(self):
        self.client('check','base',BUNDLE+'x.mjs',code=1)
        self.client('deploy','base',BUNDLE,BUNDLE,code=1)
        self.client('shell',code=1)
        self.assertFalse(self.log.exists())
        self.client('deploy','base',BUNDLE,code=255,FAIL_AUTH='1')
        for field in ['target','base','sha256','validated']:
            self.client('deploy','base',BUNDLE,code=1,BAD=field)
        self.assertEqual([json.loads(line)[-1] for line in self.log.read_text().splitlines()], ['check']*5)
        self.assertEqual((self.current/BUNDLE).read_bytes(),b'old')

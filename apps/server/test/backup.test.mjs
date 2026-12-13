import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,rm,access} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Readable} from 'node:stream';
import {randomBytes} from 'node:crypto';
import {PGlite} from '@electric-sql/pglite';
import {encryptBackup,decryptBackup} from '../scripts/backup-crypto.mjs';

test('encrypted isolated restore reopens data and refuses tampered ciphertext',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'ads-backup-test-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const source=new PGlite();let snapshot;
 try{await source.exec("CREATE TABLE evidence (value text); INSERT INTO evidence VALUES ('恢复校验 2026');");snapshot=await source.dumpDataDir('gzip');}finally{await source.close();}
 const key=randomBytes(32),sealed=join(dir,'backup.ads'),plain=join(dir,'verified.tar.gz');
 await encryptBackup(Readable.fromWeb(snapshot.stream()),sealed,key);
 assert.equal((await readFile(sealed)).includes(Buffer.from('恢复校验 2026')),false);
 await decryptBackup(sealed,plain,key);
 const restore=new PGlite({loadDataDir:new Blob([await readFile(plain)])});
 try{assert.deepEqual((await restore.query('SELECT value FROM evidence')).rows,[{value:'恢复校验 2026'}]);}finally{await restore.close();}
 const bad=await readFile(sealed);bad[32]^=1;await writeFile(join(dir,'bad.ads'),bad);
 const denied=join(dir,'denied.tar.gz');await assert.rejects(decryptBackup(join(dir,'bad.ads'),denied,key));await assert.rejects(access(denied),{code:'ENOENT'});
});

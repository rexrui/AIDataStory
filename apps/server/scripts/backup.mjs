import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,readFile,rm,stat} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {encryptBackup,decryptBackup} from './backup-crypto.mjs';

const [action,file,...extra]=process.argv.slice(2);
try{
 if(extra.length||!['dump','restore'].includes(action)||!file||!process.env.ADS_BACKUP_KEY_FILE)throw Error('用法：设置 ADS_BACKUP_KEY_FILE 和标准 PG 连接变量，运行 node scripts/backup.mjs dump|restore 文件。');
 const keyFile=process.env.ADS_BACKUP_KEY_FILE;
 if(((await stat(keyFile)).mode&0o077)!==0)throw Error('密钥文件必须仅所有者可访问（chmod 600）。');
 const raw=(await readFile(keyFile,'utf8')).trim();
 if(!/^[a-f0-9]{64}$/i.test(raw))throw Error('密钥文件必须是 64 位十六进制字符。');
 const key=Buffer.from(raw,'hex');
 if(action==='dump'){
  if(!process.env.PGDATABASE)throw Error('请明确设置 PGDATABASE。');
  const dir=await mkdtemp(join(tmpdir(),'ads-dump-'));
  try{
   const path=join(dir,'sealed');
   const child=spawn('pg_dump',['-Fc','--no-owner','--no-privileges','--no-password'],{stdio:['ignore','pipe','inherit']});
   const exit=once(child,'exit');
   try{await Promise.all([encryptBackup(child.stdout,path,key),exit.then(([code])=>{if(code!==0)throw Error('pg_dump 未成功。');})]);}
   catch(error){child.kill();throw error;}
   const {copyFile,constants}=await import('node:fs/promises');
   await copyFile(path,resolve(file),constants.COPYFILE_EXCL);
  }finally{await rm(dir,{recursive:true,force:true});}
 }else{
  if(!/^ads_restore_[a-z0-9_]+$/.test(process.env.PGDATABASE??''))throw Error('只能恢复到专用 ads_restore_ 开头的隔离数据库。');
  const dir=await mkdtemp(join(tmpdir(),'ads-restore-'));
  try{
   const dump=join(dir,'verified.dump');
   await decryptBackup(resolve(file),dump,key);
   const child=spawn('pg_restore',['--exit-on-error','--single-transaction','--no-owner','--no-privileges','--no-password','--dbname',process.env.PGDATABASE,dump],{stdio:'inherit'});
   if((await once(child,'exit'))[0]!==0)throw Error('pg_restore 未成功。');
  }finally{await rm(dir,{recursive:true,force:true});}
 }
 console.log(action==='dump'?'备份已加密。':'已恢复到隔离数据库；禁止直接对外开放，先清理会话和核对下架记录。');
}catch(error){console.error(error.message);process.exitCode=1;}

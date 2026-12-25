// Node 24, from repository root. The server independently validates every path and digest.
import {createHash} from 'node:crypto';
import {execFileSync, spawnSync} from 'node:child_process';
import {readFileSync,realpathSync,statSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';

const git=(...args)=>execFileSync('git',args,{encoding:'utf8'}).trim();
const host=git('config','--local','--get','aidatastory.deployHost');
if(!/^[a-z0-9][a-z0-9.-]*$/i.test(host))throw Error('Invalid deployment hostname');
const [action,...args]=process.argv.slice(2);
let input='';
if(action==='check'||action==='deploy'){
  const [base,...paths]=args;
  if(!base||!paths.length)throw Error('Expected base release and a list of runtime files');
  if(action==='deploy'&&git('status','--porcelain'))throw Error('Commit and verify the release before deploying');
  const exact=['apps/cli/README.md','apps/cli/aidatastory.mjs','marketing/index.html','marketing/galaxy.js','marketing/iceblue-wechat.jpg'];
  const runtime=/^apps\/(server\/dist|web)\/(?:[\w-]+\/)*[\w-][\w.-]*\.(js|mjs|css|png|jpg|webp|woff2)$/;
  let bytes=0;
  const files=paths.map(path=>{
    if((!exact.includes(path)&&!runtime.test(path))||path.split('/').includes('node_modules'))throw Error('Invalid path');
    const file=join(process.cwd(),path.startsWith('marketing/')?'apps/marketing/dist/'+path.slice(10):path);
    if(realpathSync(file)!==file||!statSync(file).isFile())throw Error('Expected a regular runtime file');
    bytes+=statSync(file).size;
    if(bytes>18*1024*1024)throw Error('Release too large');
    const data=readFileSync(file);
    return {path,data:data.toString('base64'),sha256:createHash('sha256').update(data).digest('hex')};
  });
  input=JSON.stringify({base,commit:git('rev-parse','HEAD'),files});
  if(Buffer.byteLength(input)>24*1024*1024)throw Error('Release too large');
}else if(!['status','restart','rollback'].includes(action)||args.length){
  throw Error('Expected status, check, deploy, restart or rollback');
}
const run=spawnSync('ssh',['-F','/dev/null','-S','none','-T','-o','IdentityAgent=none',
  '-o','IdentitiesOnly=yes','-o','StrictHostKeyChecking=yes','-o','BatchMode=yes',
  '-o','ConnectTimeout=10','-i',join(homedir(),'.ssh','aidatastory_deploy'),
  'ads-deploy@'+host,action],{input,stdio:['pipe','inherit','inherit']});
if(run.error)throw run.error;
process.exitCode=run.status??1;

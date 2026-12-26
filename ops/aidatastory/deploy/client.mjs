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
let input='', expected;
if(action==='check'||action==='deploy'){
  const [base,...paths]=args;
  if(!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/.test(base)||!paths.length||paths.length>512||new Set(paths).size!==paths.length)throw Error('Expected base release and a list of runtime files');
  if(action==='deploy'&&git('status','--porcelain'))throw Error('Commit and verify the release before deploying');
  const exact=['apps/server/dist/assets/discovery-client.mjs','apps/cli/README.md','apps/cli/aidatastory.mjs','marketing/index.html','marketing/galaxy.js','marketing/iceblue-wechat.jpg'];
  const server=/^apps\/server\/dist\/(?:[\w-]+\/)*[\w-][\w.-]*\.js$/;
  const runtime=/^apps\/web\/(?:[\w-]+\/)*[\w-][\w.-]*\.(js|mjs|css|png|jpg|webp|woff2)$/;
  let bytes=0;
  const files=paths.map(path=>{
    if(path.length>240||(!server.test(path)&&!exact.includes(path)&&!runtime.test(path))||path.split('/').includes('node_modules'))throw Error('Invalid path');
    const file=join(process.cwd(),path.startsWith('marketing/')?'apps/marketing/dist/'+path.slice(10):path);
    if(realpathSync(file)!==file||!statSync(file).isFile())throw Error('Expected a regular runtime file');
    bytes+=statSync(file).size;
    if(bytes>18*1024*1024)throw Error('Release too large');
    const data=readFileSync(file);
    if(!data.length)throw Error('Empty runtime file');
    return {path,data:data.toString('base64'),sha256:createHash('sha256').update(data).digest('hex')};
  });
  const commit=git('rev-parse','HEAD');
  expected={base,target:'ads-'+commit,files};
  input=JSON.stringify({base,commit,files});
  if(Buffer.byteLength(input)>24*1024*1024)throw Error('Release too large');
}else if(!['status','restart','rollback'].includes(action)||args.length){
  throw Error('Expected status, check, deploy, restart or rollback');
}
function request(command){
  const run=spawnSync('ssh',['-F','/dev/null','-S','none','-T','-o','IdentityAgent=none',
    '-o','IdentitiesOnly=yes','-o','StrictHostKeyChecking=yes','-o','BatchMode=yes',
    '-o','PreferredAuthentications=publickey','-o','ClearAllForwardings=yes',
    '-o','ConnectTimeout=10','-i',join(homedir(),'.ssh','aidatastory_deploy'),
    'ads-deploy@'+host,command],{input,stdio:['pipe','pipe','inherit'],encoding:'utf8'});
  if(run.error)throw run.error;
  if(run.status!==0)process.exit(run.status??1);
  try{return JSON.parse(run.stdout);}
  catch{throw Error('Invalid release response. Check status before retrying.');}
}

if(expected){
  // Check and deploy send exactly the same bytes, even if local files change.
  const receipt=request('check');
  const {base,target,files}=expected;
  if(receipt?.base!==base||receipt.target!==target||receipt.validated!==files.length||
    Object.keys(receipt.sha256??{}).length!==files.length||
    files.some(({path,sha256})=>receipt.sha256[path]!==sha256)){
    throw Error('Release manifest mismatch. Check the installed handler and files.');
  }
  if(action==='deploy'&&request('deploy')!==target){
    throw Error('Unexpected deployed version. Check status before retrying.');
  }
  console.log(JSON.stringify(action==='deploy'?target:receipt));
}else{
  console.log(JSON.stringify(request(action)));
}

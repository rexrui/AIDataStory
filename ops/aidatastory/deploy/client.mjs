// Node 24, from repository root. The server independently validates every path and digest.
import {createHash,randomBytes} from 'node:crypto';
import {execFileSync, spawnSync} from 'node:child_process';
import {readFileSync,readdirSync,realpathSync,statSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';

const git=(...args)=>execFileSync('git',args,{encoding:'utf8'}).trim();
const [action,...args]=process.argv.slice(2);
let input='', expected;
const prepare=action==='prepare';
const approval=!prepare&&args[0]==='--approval';
if(prepare||action==='check'||action==='deploy'){
  if(approval)args.shift();
  const source=(prepare||approval)?args.shift():null;
  const [base,...paths]=args;
  if(!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/.test(base)||!paths.length||paths.length>512||new Set(paths).size!==paths.length)throw Error('Expected base release and a list of runtime files');
  if((prepare||action==='deploy')&&git('status','--porcelain'))throw Error('Commit and verify the release before deploying');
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
  const payload={base,commit,files};
  if(prepare||approval){
    if(!/^ads-[a-f0-9]{40}$/.test(base)||!paths.includes('apps/server/dist/db.js')){
      throw Error('Expected full base release and compiled migration registry');
    }
    const hashes=Object.fromEntries(files.map(({path,sha256})=>[path,sha256]));
    const raw=readFileSync(source,'utf8');
    const spec=JSON.parse(raw);
    if(prepare){
      const dir=join(process.cwd(),'apps/server/migrations');
      const migrations={};
      for(const name of readdirSync(dir).sort()){
        const file=join(dir,name);
        if(!/^\d{3}-[a-z0-9_-]+\.sql$/.test(name)||realpathSync(file)!==file||!statSync(file).isFile()){
          throw Error('Unexpected migration entry');
        }
        migrations[name]=createHash('sha256').update(readFileSync(file)).digest('hex');
      }
      const manifest=createHash('sha256').update(JSON.stringify(
        [...Object.entries(hashes),...Object.entries(migrations)].sort(([a],[b])=>a<b?-1:a>b?1:0)
      )).digest('hex');
      const issued=Math.floor(Date.now()/1000);
      console.log(JSON.stringify({scope:'aidatastory-production-add-v1',action:'deploy',base,commit,
        nonce:randomBytes(16).toString('hex'),issued,expires:issued+900,files:hashes,migrations,manifest,plan:spec},null,2));
      process.exit(0);
    }
    if(spec.base!==base||spec.commit!==commit||Object.keys(spec.files).length!==paths.length||
      paths.some(path=>spec.files[path]!==hashes[path]))throw Error('Approval mismatch');
    payload.approval=raw;
    payload.signature=readFileSync(source+'.sig','ascii');
  }
  input=JSON.stringify(payload);
  if(Buffer.byteLength(input)>24*1024*1024)throw Error('Release too large');
}else if(!['status','observe','restart','rollback'].includes(action)||args.length){
  throw Error('Expected prepare, status, observe, check, deploy, restart or rollback');
}
const host=git('config','--local','--get','aidatastory.deployHost');
if(!/^[a-z0-9][a-z0-9.-]*$/i.test(host))throw Error('Invalid deployment hostname');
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

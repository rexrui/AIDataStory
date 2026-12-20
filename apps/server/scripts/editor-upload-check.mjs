import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createServer} from 'node:net';
import {once} from 'node:events';
import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';
import {openDb} from '../dist/db.js';
import {createApp} from '../dist/app.js';
const {chromium}=await import(process.env.ADS_PLAYWRIGHT_MODULE?pathToFileURL(process.env.ADS_PLAYWRIGHT_MODULE).href:'playwright');
const dir=await mkdtemp(join(tmpdir(),'editor-upload-'));
const probe=createServer();probe.listen(0,'127.0.0.1');await once(probe,'listening');
const port=probe.address().port;probe.close();await once(probe,'close');
const origin='http://127.0.0.1:'+port,db=await openDb({dataDir:'memory://'});
const app=createApp(db,{origin,attachmentDir:dir});
const browser=await chromium.launch({executablePath:process.env.ADS_CHROME});
try{
 await app.listen({host:'127.0.0.1',port});
 const page=await browser.newPage();page.setDefaultTimeout(12000);
 const reg=await page.request.post(origin+'/register',{headers:{origin},form:{nickname:'Upload',email:'upload@example.test',password:'test'},maxRedirects:0});
 assert.equal(reg.status(),303);
 await page.goto(origin+'/workspace/new?type=prompt');
 await page.locator('#document-editor').fill('测试正文');
 await page.locator('[name=title]').fill('测试附件');
 await page.locator('[name=summary]').fill('测试大文件上传');
 await page.locator('#tab-materials').click();
 const max=100*1024*1024;
 const choose=size=>page.locator('input[type=file]').evaluate((el,n)=>{
  const data=new DataTransfer();data.items.add(new File(['%PDF-',new Uint8Array(n-5)],'demo.pdf',{type:'application/pdf'}));
  el.files=data.files;el.dispatchEvent(new Event('change'));
 },size);
 await choose(max+1);
 await page.locator('.upload-error').getByText(/100 MiB/).waitFor();
 await page.getByRole('button',{name:'忽略 demo.pdf'}).click();
 await page.route('**/workspace/upload',route=>route.fulfill({status:429}),{times:1});
 await choose(6*1024*1024);
 await page.getByRole('button',{name:'重试上传 demo.pdf'}).click();
 await page.getByText(/已上传 1/).waitFor();
 await choose(max);
 await page.getByText(/已上传 2/).waitFor();
 const params=await page.locator('#studio-edit').evaluate(f=>Object.fromEntries(['csrf','docId','version','type','topic'].map(k=>[k,f.elements[k]?.value||''])));
 const buffer=Buffer.alloc(max+1);buffer.write('%PDF-');
 const over=await page.request.post(origin+'/workspace/upload',{headers:{origin},multipart:{...params,attachment:{name:'bad.pdf',mimeType:'application/pdf',buffer}}});
 assert.equal(over.status(),413);
 await page.getByRole('button',{name:'保存资产',exact:true}).click();
 await page.waitForURL(/workspace\/[0-9a-f-]{36}/);
 await page.locator('#tab-materials').click();
 assert.equal(await page.getByText(/不解析全文/).count(),2);
 const path=await page.locator('.doc-file-row a[download],.doc-file-row a:not([target])').last().getAttribute('href');
 for(const suffix of ['','/preview']){
  const res=await page.request.get(origin+path+suffix);
  assert.equal(res.status(),200);assert.equal((await res.body()).length,max);
 }
 const guest=await browser.newPage();
 assert.notEqual((await guest.request.get(origin+path+'/preview',{maxRedirects:0})).status(),200);
 console.log('Upload retry, 100 MiB, 100 MiB+1, save, private preview and download passed');
}finally{await browser.close();await app.close();await db.close();await rm(dir,{recursive:true,force:true});}

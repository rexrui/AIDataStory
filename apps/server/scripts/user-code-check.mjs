import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';
import {createApp} from '../dist/app.js';
import {openDb} from '../dist/db.js';

const {chromium}=await import(process.env.ADS_PLAYWRIGHT_MODULE?pathToFileURL(process.env.ADS_PLAYWRIGHT_MODULE).href:'playwright');
const db=await openDb({dataDir:'memory://'});
const port=Number(process.env.ADS_CHECK_PORT||49738);
const app=createApp(db,{origin:'http://127.0.0.1:'+port});
let browser;
try {
 const origin=await app.listen({host:'127.0.0.1',port});
 browser=await chromium.launch({executablePath:process.env.ADS_CHROME});
 for(const width of [1440,375])for(const theme of ['light','dark']){
  const page=await browser.newPage({viewport:{width,height:850}});
  await page.emulateMedia({colorScheme:theme});
  page.setDefaultTimeout(5000);
  await page.addInitScript(theme=>{
   localStorage.setItem('aidatastory.manualTheme.v1',theme);
   Object.defineProperty(navigator,'clipboard',{value:{writeText:async value=>window.copied=value}});
  },theme);
  const code='Test_A-'+width+theme;
  await page.goto(origin+'/register');
  const verify=async()=>{
   assert.equal(await page.locator('html').getAttribute('data-theme'),'light');
   assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  };
  await verify();
  await page.getByLabel('用户名 Code').fill(code);
  await page.getByLabel('昵称').fill('测试');
  await page.getByLabel('邮箱').fill(code+'@example.test');
  await page.getByLabel('密码',{exact:true}).fill('x');
  await page.getByText('创建账号',{exact:true}).click();
  await page.waitForURL(origin+'/settings');
  await verify();
  assert.equal(await page.getByLabel('用户名 Code').isEditable(),false);
  await page.getByText('复制 Code',{exact:true}).click();
  assert.equal(await page.evaluate(()=>window.copied),code);
  await page.close();
  console.log(width,theme,'OK');
 }
}finally{
 await browser?.close();
 await app.close();
 await db.close();
}

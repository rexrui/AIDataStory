// Local-only browser regression. Never submits a paid render.
import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {mkdtempSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {chromium} from 'playwright'
const {SAMPLE,PORTRAIT}=process.env
assert.ok(SAMPLE && PORTRAIT)
const root=mkdtempSync(join(tmpdir(),'remix-preview-'))
const token=crypto.randomUUID()
const app=spawn('python3',['-B','apps/video-remix/scripts/server.py'],{env:{...process.env,REMIX_TOKEN:token,REMIX_ROOT:root,PORT:'0',ARK_API_KEY:''}})
let browser
try {
  const origin=await new Promise((resolve,reject)=>{
    app.stderr.on('data',chunk=>{
      const url=String(chunk).match(/http:\/\/127\.0\.0\.1:\d+/)
      if(url)resolve(url[0])
    })
    app.on('exit',()=>reject(Error('Local server stopped')))
  })
  browser=await chromium.launch({channel:'chrome'})
  for(const width of [1360,390]){
    const page=await browser.newPage({viewport:{width,height:900}})
    page.setDefaultTimeout(8000)
    const errors=[]
    let posts=0
    page.on('pageerror',e=>errors.push(e.message))
    page.on('request',r=>{if(r.method()==='POST')posts++})
    await page.goto(origin)
    await page.fill('#token',token)
    await page.click('#connect')
    await page.waitForSelector('#fields:enabled')
    await page.setInputFiles('#source',SAMPLE)
    await page.setInputFiles('#image',PORTRAIT)
    await page.waitForFunction(()=>document.querySelector('video').readyState>=2)
    await page.fill('#brief','替换画面中央的讲解员')
    await page.fill('#end','5.208')
    assert.ok(await page.isHidden('#reference') && await page.isHidden('#replacement'))
    await page.click('.full')
    assert.match(await page.textContent('#notice'),/权利/)
    assert.equal(posts,0)
    await page.check('#authorized')
    await page.click('.full')
    await page.waitForSelector('#fields:enabled')
    await page.waitForSelector('#render:visible')
    assert.equal(posts,1)
    assert.match(await page.textContent('#phase'),/本地原片/)
    await page.click('#render') // default dialog dismissal must not incur a charge
    assert.equal(posts,1)
    assert.ok(await page.isHidden('#progress'))
    assert.ok(await page.isHidden('#notice'))
    for(const theme of ['light','dark']){
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
      await page.screenshot({path:join(root,width+'-'+theme+'.png'),fullPage:true})
      await page.click('#theme')
    }
    if(width===1360){
      const download=page.waitForEvent('download')
      await page.click('#export')
      await (await download).saveAs(join(root,'selection.mp4'))
    }
    await page.click('#advanced summary')
    await page.fill('#reference','asset://sample-video')
    await page.fill('#replacement','asset://sample-person')
    await page.check('#authorized')
    await page.route('**/api/jobs',route=>route.fulfill({status:422,json:{detail:'授权已过期'}}),{times:1})
    await page.click('.full')
    await page.waitForSelector('#fields:enabled')
    assert.match(await page.textContent('#detail'),/授权已过期/)
    assert.ok(await page.isHidden('#progress'))
    await page.click('.full')
    await page.waitForSelector('#render:visible')
    assert.match(await page.textContent('#detail'),/保留原声/)
    await page.fill('#brief','替换为另一段说明')
    assert.ok(await page.isHidden('#render'),'changing the input must disarm the previous paid action')
    assert.deepEqual(errors,[])
    await page.close()
    console.log(width,'passed',root)
  }
} finally {app.kill();await browser?.close()}

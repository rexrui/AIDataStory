// Local-only browser regression. Never submits a paid render.
import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {mkdtempSync,writeFileSync,readFileSync,copyFileSync} from 'node:fs'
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
    assert.equal(await page.inputValue('#voice'),'auto')
    await page.selectOption('#target','product')
    assert.ok(await page.isHidden('#voiceBox'))
    await page.selectOption('#target','person')
    await page.setInputFiles('#source',SAMPLE)
    await page.setInputFiles('#image',PORTRAIT)
    await page.waitForSelector('#meta:text-matches("[0-9]+ 秒")')
    assert.equal(await page.locator('#brief').inputValue(),'')
    await page.fill('#end','5.208')
    assert.equal(await page.locator('#reference,#replacement,#authorized,#materials').count(),0)
    assert.ok(await page.isHidden('#job'))
    assert.equal(await page.locator('#history .row').count(),0)
    let release
    const gate=new Promise(resolve=>{release=resolve})
    await page.route('**/api/jobs?page=*',async route=>{await gate;await route.continue()},{times:1})
    await page.click('.full')
    await page.waitForSelector('#render:visible')
    const unlocked=await page.isEnabled('#source')
    release()
    assert.ok(unlocked,'visible confirmation must work while history is loading')
    assert.equal(posts,1)
    assert.match(await page.textContent('#phase'),/等待确认/)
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
    await page.click('#records')
    await page.waitForSelector('#history .row')
    assert.match(await page.textContent('#history'),/提交.*结束.*方舟/s)
    await page.click('#close')
    assert.match(await page.textContent('#detail'),/出镜人物/)
    await page.route('**/api/jobs',route=>route.fulfill({status:422,json:{detail:'授权已过期'}}),{times:1})
    await page.click('.full')
    await page.waitForSelector('#fields:enabled')
    assert.match(await page.textContent('#detail'),/授权已过期/)
    assert.ok(await page.isHidden('#progress'))
    await page.click('.full')
    await page.waitForSelector('#render:visible')
    assert.match(await page.textContent('#detail'),/自动匹配声线/)
    await page.fill('#brief','替换为另一段说明')
    assert.ok(await page.isHidden('#render'),'changing the input must disarm the previous paid action')
    if(process.env.RESULT){
      const id=(await page.textContent('#time')).match(/[0-9a-f]{32}/)[0]
      const path=join(root,id,'status.json')
      const saved=readFileSync(path)
      try{
        copyFileSync(process.env.RESULT,join(root,id,'result.mp4'))
        writeFileSync(path,JSON.stringify({...JSON.parse(saved),phase:'succeeded'}))
        await page.evaluate(i=>localStorage.setItem('remix-current',i),id)
        await page.reload()
        await page.fill('#token',token)
        await page.click('#connect')
        await page.waitForSelector('#records:enabled')
        assert.ok(await page.isHidden('#job'))
        assert.ok(await page.isHidden('#compare'))
        await page.click('#records')
        await page.getByRole('button',{name:'查看'}).first().click()
        await page.waitForSelector('#download:visible')
        for(const key of ['original','output']){
          await page.locator('#'+key).evaluate(async v=>{
            v.muted=true
            v.currentTime=2
            await Promise.race([v.play().then(()=>new Promise(resolve=>{
              v.ontimeupdate=()=>{if(v.currentTime>2.05)resolve()}
            })),new Promise((_,fail)=>setTimeout(()=>fail(Error('Playback timeout')),8000))])
          })
        }
        for(const theme of ['light','dark']){
          assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
          await page.screenshot({path:join(root,width+'-pair-'+theme+'.png'),fullPage:true})
          await page.click('#theme')
        }
        const dl=page.waitForEvent('download')
        await page.click('#download')
        assert.ok(readFileSync(await (await dl).path()).equals(readFileSync(process.env.RESULT)))
        await page.click('#back')
        assert.ok(await page.isHidden('#compare'))
      }finally{writeFileSync(path,saved)}
    }
    assert.deepEqual(errors,[])
    await page.close()
    console.log(width,'passed',root)
  }
} finally {app.kill();await browser?.close()}

'use strict'
const $ = id => document.getElementById(id)
let shared=false
let page=1, active='', timer, url, token='', busy=false
const phase={ready:'等待确认',preparing:'准备视频',submitting:'提交方舟',queued:'排队中',running:'生成中',finishing:'合成与校验',paused:'查询或合成暂停',uncertain:'待核对 · 禁止重投',succeeded:'已完成',failed:'未完成'}
const show=t=>{$('msg').textContent=t}
const safe=fn=>async e=>{
  e?.preventDefault()
  try{ await fn(e) }catch(err){
    show(err.message==='Failed to fetch'?'连接中断，请刷新历史核对任务，不要重复提交。':err.message)
    $('msg').scrollIntoView({block:'nearest'})
  }
}
const headers=()=>({Authorization:'Bearer '+token})
async function api(path,method='GET',data,extra={}){
  if(!token) throw Error('请先连接工作台')
  const r=await fetch('./api/'+path,{method,headers:{...headers(),'Content-Type':'application/json',...extra},body:JSON.stringify(data),redirect:'error'})
  if(!r.ok){
    const msg=(await r.json().catch(()=>({}))).detail
    throw Error(typeof msg==='string'?msg:'请求未完成，请检查输入或刷新历史核对状态')
  }
  return path.endsWith('.mp4')?r.blob():r.json()
}
function preview(blob){
  URL.revokeObjectURL(url)
  $('hint').hidden=true
  $('video').hidden=false
  $('video').src=url=URL.createObjectURL(blob)
}
$('theme').onclick=()=>{
  const root=document.documentElement
  root.dataset.theme=root.dataset.theme==='dark'?'light':'dark'
}
// An edited form must never confirm the previous, immutable job.
function disarm(){
  if(!$('render').hidden&&$('render').textContent.includes('计费')){
    active=''
    $('render').hidden=$('job').hidden=true
    show('已修改素材或要求，请重新检查。原任务保留在历史中。')
  }
}
for(const id of ['fields','source','start','end'])$(id).addEventListener('input',disarm)
const person=()=>$('target').value==='person'
let photoUrl='', duration=0
const tones={auto:'自动匹配声线',lower:'调低声线',higher:'调高声线',original:'保留原声',unsure:'无法判断，保留原声'}
function voiceHint(){
  const mode=$('voice').value
  $('voiceHint').textContent=mode==='original'?'不修改原片音轨。':
    (mode==='auto'?'确认后向方舟发送选段截图和参考图做额外计费分析。形象相近或不明确时保留原声。':'')+
    '仅对选段整体变调，不克隆声音。背景音乐和其他说话者也可能变化。'
}
$('voice').onchange=voiceHint
function options(){
  $('voiceBox').hidden=!person()
  voiceHint()
  disarm()
  $('compress').hidden=person()
  $('optimize').disabled=person()
  $('imageHelp').textContent=person()?'选择清晰的单人照片，原图上传。':'请上传要替换成的商品或公司参考图。'
}
$('target').onchange=options
function resetRange(){disarm()}
$('start').oninput=$('end').oninput=resetRange
$('source').onchange=()=>{
  const file=$('source').files[0]
  if(!file)return
  duration=0
  resetRange()
  $('start').value=0
  $('end').value=''
  $('video').onloadedmetadata=()=>{
    duration=$('video').duration
    $('meta').textContent=file.name+' · '+$('video').videoWidth+' × '+$('video').videoHeight+' · '+duration.toFixed(3)+' 秒'
    $('video').onloadedmetadata=null
  }
  preview(file)
}
$('image').onchange=()=>{
  const f=$('image').files[0]
  URL.revokeObjectURL(photoUrl)
  $('thumbnail').hidden=$('clearImage').hidden=!f
  options()
  if(f){
    $('thumbnail').src=photoUrl=URL.createObjectURL(f)
    $('size').textContent=(f.name.length>28?f.name.slice(0,12)+'…'+f.name.slice(-8):f.name)+' · '+mb(f.size)
  }else $('size').textContent='请选择参考图'
}
$('clearImage').onclick=()=>{$('image').value='';$('image').onchange()}
options()
function rangeError(){
  const a=$('start').valueAsNumber,b=$('end').value?$('end').valueAsNumber:duration
  if(!$('source').files[0]||$('source').files[0].size>200*1048576)return '请选择 200 MiB 内的原片'
  if(!duration||!Number.isFinite(duration))return '未读到视频时长，请等待预览或更换文件'
  if(!(a>=0&&b<=duration+.001&&b-a>=4&&b-a<=30))return '请选择原片内连续 4–30 秒'
}
function issues(){
  const list=[]
  if(rangeError())list.push(rangeError())
  if(!$('image').files.length)list.push('请选择替换参考图片')
  return list
}
function notice(message){
  $('notice').textContent=message
  $('notice').hidden=!message
  if(message)$('notice').scrollIntoView({block:'nearest'})
}
function freeze(value){
  busy=value
  $('records').disabled=value||!token
  for(const key of ['fields','start','end','source','export'])$(key).disabled=value
}
$('export').onclick=async()=>{
  if(busy)return
  if(rangeError()){$('cut').textContent=rangeError();return}
  const body=new FormData()
  body.append('source',$('source').files[0])
  for(const key of ['start','end'])body.append(key,$(key).value)
  freeze(true)
  $('cut').textContent='正在导出，不提交方舟…'
  try{
    const r=await fetch('./api/selection',{method:'POST',headers:headers(),body,signal:AbortSignal.timeout(180000)})
    if(!r.ok)throw Error((await r.json()).detail)
    const a=document.createElement('a')
    a.href=URL.createObjectURL(await r.blob())
    a.download='selection.mp4'
    a.click()
    setTimeout(()=>URL.revokeObjectURL(a.href),60000)
    $('cut').textContent='已导出无声选段，未创建生成任务。'
  }catch(e){$('cut').textContent='导出失败：'+e.message}
  finally{freeze(false)}
}
const mb=v=>(v/1048576).toFixed(2)+' MiB'
async function optimize(f){
  if(!$('optimize').checked||$('optimize').disabled)return f
  const bitmap=await createImageBitmap(f)
  try{
    const scale=Math.min(1,1920/Math.max(bitmap.width,bitmap.height))
    const canvas=document.createElement('canvas')
    canvas.width=Math.round(bitmap.width*scale)
    canvas.height=Math.round(bitmap.height*scale)
    canvas.getContext('2d').drawImage(bitmap,0,0,canvas.width,canvas.height)
    const out=await new Promise(resolve=>canvas.toBlob(resolve,'image/jpeg',.9))
    return out&&out.size<f.size?out:f
  }finally{bitmap.close()}
}
function upload(body){
  return new Promise((resolve,reject)=>{
    const x=new XMLHttpRequest(), start=Date.now()
    x.open('POST','./api/jobs')
    x.timeout=180000
    x.setRequestHeader('Authorization',headers().Authorization)
    x.setRequestHeader('Idempotency-Key',crypto.randomUUID())
    x.responseType='json'
    x.upload.onprogress=e=>{
      if(!e.lengthComputable||!e.loaded)return
      $('progress').value=e.loaded*100/e.total
      const seconds=Math.ceil((Date.now()-start)*(e.total-e.loaded)/e.loaded/1000)
      if(e.loaded===e.total){
        $('progress').removeAttribute('value')
        $('phase').textContent='正在检查素材'
        $('detail').textContent='文件已传输，等待服务器校验。'
      }else $('detail').textContent=mb(e.loaded)+' / '+mb(e.total)+' · 预计剩余 '+seconds+' 秒'
    }
    x.onload=()=>x.status===201?resolve(x.response):reject(Error(x.response?.detail||'上传未完成，请刷新历史'))
    x.ontimeout=x.onerror=()=>reject(Error('上传超时或网络中断，请刷新历史确认。未自动生成。'))
    x.send(body)
  })
}
$('edit').onsubmit=safe(async()=>{
  const src=$('source').files[0],image=$('image').files[0]
  if(busy)return
  const missing=issues()
  notice(missing.join('；'))
  if(missing.length){
    clearTimeout(timer)
    active=''
    $('job').hidden=$('progress').hidden=$('render').hidden=true
    $('detail').textContent=''
    return
  }
  freeze(true)
  clearTimeout(timer)
  active=''
  $('progress').hidden=false
  $('job').hidden=false
  $('job').scrollIntoView({block:'nearest'})
  $('render').hidden=true
  $('phase').textContent='准备上传'
  $('time').textContent=$('detail').textContent=''
  $('progress').value=0
  try{
    const body=new FormData()
    body.append('source',src)
    if(image){
      if(image.size>32*1048576)throw Error('图片过大，请先选择较小的图片')
      const f=await optimize(image)
      $('size').textContent=image.size===f.size?'原图 · '+mb(f.size):mb(image.size)+' → '+mb(f.size)
      if(f.size>12*1048576)throw Error('上传图片须小于 12 MiB')
      body.append('image',f,'reference')
    }
    const spec={start:Number($('start').value),end:$('end').value?Number($('end').value):null}
    if(person())spec.voice=$('voice').value
    for(const key of ['target','brief'])spec[key]=$(key).value.trim()
    body.append('spec',JSON.stringify(spec))
    $('phase').textContent='上传原片和素材'
    const result=await upload(body)
    active=result.id
    show('已读取任务，重复内容会返回已有记录。')
    display(result)
    page=1
  }catch(e){
    if(active)throw e
    $('progress').hidden=true
    $('progress').value=0
    $('phase').textContent='未能创建任务'
    $('detail').textContent=e.message
    notice(e.message)
  }finally{freeze(false)}
})
function display(j){
  if(active!==j.id)return
  $('render').dataset.job=j.id
  $('render').dataset.auto=String(j.plan?.voice==='auto'&&!!j.plan?.source?.audio)
  clearTimeout(timer)
  $('job').hidden=false
  $('phase').textContent=(j.legacy?'旧版 · ':'')+(phase[j.phase]||j.phase)
  $('progress').hidden=!['preparing','submitting','queued','running','finishing','succeeded'].includes(j.phase)
  $('progress').removeAttribute('value')
  if(j.phase==='submitting'&&j.total)$('progress').value=100*j.sent/j.total
  if(['ready','failed','paused','uncertain','succeeded'].includes(j.phase))$('progress').value=j.phase==='succeeded'?100:0
  const p=j.plan
  $('detail').textContent=(j.legacy?'旧版未校验原声。':p.start+'–'+p.end+' 秒 · '+(p.source.audio?tones[j.voice_result||p.voice||'original']:'原片无声')+' · '+p.brief+'。')+(j.detail||'')
  $('time').textContent=stamp(j)+'\n工作台 ID '+j.id+(j.request_id?'\n请求号 '+j.request_id:'')
  $('watch').textContent=j.pending?'正在自动跟踪…':''
  $('render').hidden=j.legacy||!['ready','paused'].includes(j.phase)||j.pending
  $('render').textContent=j.phase==='ready'?'确认计费并生成':'恢复查询与合成'
  if(j.phase==='succeeded'&&$('compare').hidden)compare(j.id)
  if(j.pending||['preparing','submitting','queued','running','finishing','uncertain'].includes(j.phase)){
    timer=setTimeout(()=>monitor(j.id),j.phase==='uncertain'?30000:4000)
  }
}
function stamp(j){
  const fmt=t=>t?new Date(t*1000).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false}):'—'
  const end=j.finished||(['failed','succeeded'].includes(j.phase)?j.updated:null)
  return '提交 '+fmt(j.submitted)+'　结束 '+fmt(end)+'\n方舟 ID '+(j.task||'—')
}
async function monitor(id){
  if(id!==active||busy)return
  try{await openJob(id)}
  catch{
    if(id!==active)return
    $('watch').textContent='网络中断，8 秒后自动恢复查询，不会重新提交。'
    timer=setTimeout(()=>monitor(id),8000)
  }
}
async function openJob(id){display(await api('jobs/'+id))}
$('render').onclick=safe(async()=>{
  const id=$('render').dataset.job
  if(!id||active!==id||busy||$('render').hidden)return
  const paid=$('render').textContent.includes('计费')
  if(paid&&!confirm('将向方舟提交一次收费编辑。'+($('render').dataset.auto==='true'?'另有一次计费声线分析，发送选段截图及参考图。':'')+'\n任务 '+id+'\n'+$('phase').textContent+'\n'+$('detail').textContent))return
  $('render').disabled=true
  try{
    display(await api('jobs/'+id+'/render','POST',undefined,{'Idempotency-Key':id,...(paid?{'X-Confirm':'generate'}:{})}))
  }catch(err){
    $('render').hidden=true
    timer=setTimeout(()=>monitor(id),4000)
    throw err
  }finally{$('render').disabled=false}
})
let revision=0
const editor=document.querySelector('.editor')
function returnToEditor(){
  revision++
  for(const key of ['original','output']){
    const v=$(key)
    v.pause()
    v.removeAttribute('src')
    v.load()
  }
  $('compare').hidden=true
  $('workspace').hidden=false
  editor.prepend($('job'))
  $('job').hidden=true
  clearTimeout(timer)
  active=''
}
$('back').onclick=()=>{returnToEditor();show('已返回编辑，成片可在历史记录查看。')}
$('retry').onclick=()=>compare(active)
async function compare(id){
  const current=++revision
  $('video').pause()
  $('workspace').hidden=true
  $('compare').hidden=false
  $('summary').append($('job'))
  $('download').hidden=true
  $('download').removeAttribute('href')
  for(const key of ['original','output']){
    const v=$(key)
    v.pause()
    v.removeAttribute('src')
    v.load()
    $(key+'State').textContent='正在加载…'
  }
  show('生成完成 · 可分别播放原片和成片')
  $('compare').scrollIntoView({block:'start'})
  try{
    const links=await api('jobs/'+id+'/media')
    if(active!==id||current!==revision)return
    for(const [key,src] of [['original',links.source],['output',links.result]]){
      const v=$(key),state=$(key+'State')
      if(!src){state.textContent='文件不可用';continue}
      v.onplay=()=>$(key==='original'?'output':'original').pause()
      v.onloadedmetadata=()=>{state.textContent=v.videoWidth+' × '+v.videoHeight+' · '+v.duration.toFixed(2)+' 秒'}
      v.onwaiting=()=>{state.textContent='缓冲中…'}
      v.onplaying=()=>{state.textContent='播放中'}
      v.onpause=()=>{if(v.readyState)v.onloadedmetadata()}
      v.onerror=()=>{state.textContent='无法播放，请重新加载或下载查看。'}
      v.src=src
    }
    if(links.download){
      $('download').href=links.download
      $('download').download='remix-'+id.slice(0,8)+'.mp4'
      $('download').hidden=false
    }
  }catch(err){
    if(current===revision)$('originalState').textContent=$('outputState').textContent='加载失败，请重新加载。'
  }
}
$('download').onclick=()=>show('请在浏览器下载列表查看进度。链接过期时请重新加载。')
$('records').onclick=()=>{
  $('drawer').showModal()
  page=1
  $('sync').textContent='加载中…'
  historyList().catch(()=>{$('sync').textContent='加载失败，请刷新'})
}
$('close').onclick=()=>$('drawer').close()
function row(container,text,actions){
  const div=document.createElement('div')
  div.className='row'
  const span=document.createElement('span')
  span.textContent=text
  div.append(span)
  for(const [label,fn] of Object.entries(actions)){
    if(shared&&label==='删除')continue
    const b=document.createElement('button')
    b.textContent=label
    b.onclick=safe(fn)
    div.append(b)
  }
  $(container).append(div)
}
let historyRevision=0
async function historyList(){
  if(!$('drawer').open)return
  const request=++historyRevision
  const {items,total}=await api('jobs?page='+page)
  if(request!==historyRevision||!$('drawer').open)return
  $('sync').textContent='北京时间 · 每 10 秒刷新 · '+new Date().toLocaleTimeString('zh-CN',{timeZone:'Asia/Shanghai'})
  $('history').textContent=total?'':'还没有任务'
  $('page').textContent=page+' / '+Math.max(1,Math.ceil(total/12))
  $('next').disabled=page*12>=total
  $('prev').disabled=page===1
  for(const j of items){
    const label=({person:'人物',company:'公司',product:'商品'}[j.target]||'视频')+'  ·  '+(phase[j.phase]||j.phase)+(j.voice_result?' · '+tones[j.voice_result]:'')+'\n'+stamp(j)+'\n工作台 ID '+j.id
    row('history',label,{查看:async()=>{
      if(busy)return
      $('drawer').close()
      returnToEditor()
      $('render').hidden=true
      active=j.id
      await openJob(active)
      if($('compare').hidden)$('job').scrollIntoView({block:'center'})
    },删除:async()=>{
      if(!confirm('永久删除此任务的本地文件与记录？不会取消方舟费用。'))return
      await api('jobs/'+j.id,'DELETE')
      if(j.id===active)returnToEditor()
      if(items.length===1&&page>1)page--
      await historyList()
    }})
  }
}
$('prev').onclick=safe(()=>{page--;return historyList()})
$('next').onclick=safe(()=>{page++;return historyList()})
$('refresh').onclick=safe(async()=>{await historyList();if(active)await openJob(active)})
$('connect').onclick=safe(async()=>{
  token=$('token').value.trim()
  $('token').value=''
  $('fields').disabled=true
  shared=(await api('session')).workspace==='hand'
  document.querySelector('header b').textContent=shared?'团队工作台':'个人工作台'
  $('records').disabled=false
  setInterval(()=>{
    if(!document.hidden&&!busy)historyList().catch(()=>{$('sync').textContent='连接中断，自动重连中'})
  },10000)
  window.addEventListener('online',()=>{if(active)monitor(active)})
  $('fields').disabled=false
  $('export').disabled=false
  document.querySelector('.auth').hidden=true
  $('connect').disabled=$('token').disabled=true
  show((shared?'团队成员共享历史与计费额度 · ':'已连接 · ')+'创建任务不扣费，确认生成后才会提交方舟。')
})

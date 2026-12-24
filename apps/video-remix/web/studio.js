'use strict'
const $ = id => document.getElementById(id)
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
function options(){
  disarm()
  const ref=$('reference').value.trim(),img=$('replacement').value.trim()
  $('compress').hidden=person()||!!img
  $('optimize').disabled=$('compress').hidden
  $('authorized').checked=false
  $('imageHelp').textContent=img?'已指定方舟图片，本地图片仅用于预览。':person()?'选择清晰的单人照片，保留原始画质。真人素材须通过方舟审核。':'可上传参考图或仅填写替换要求。'
  $('materialNote').textContent=[ref?'方舟视频':'本地原片',img?'方舟图片':$('image').files.length?'本地图片':''].filter(Boolean).join(' + ')
}
$('target').onchange=()=>{
  $('replacement').value=''
  options()
}
$('reference').oninput=$('replacement').oninput=options
function resetRange(){
  $('reference').value=''
  options()
}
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
  if(f)$('replacement').value=''
  options()
  if(f){
    $('thumbnail').src=photoUrl=URL.createObjectURL(f)
    $('size').textContent=(f.name.length>28?f.name.slice(0,12)+'…'+f.name.slice(-8):f.name)+' · '+mb(f.size)
  }else $('size').textContent='请选择参考图或填写素材 ID'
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
  const list=[],ref=$('reference').value.trim(),img=$('replacement').value.trim()
  const valid=s=>/^asset:\/\/[\w-]{4,128}$/.test(s)
  if(rangeError())list.push(rangeError())
  if(ref&&!valid(ref)&&!/^cgt-[\w-]{5,80}$/.test(ref))list.push('原片：请填写对应选段的授权视频 ID')
  if(ref&&ref.startsWith('cgt-')&&(Number($('start').value)||$('end').value))list.push('整片任务号请从 0 开始并留空结束时间')
  if(person()&&!img&&!$('image').files[0])list.push('请选择人物参考图片')
  if(img&&(!valid(img)||(ref&&ref===img)))list.push('替换图片需要独立的 asset:// 素材 ID')
  if(!$('brief').value.trim())list.push('请说明要替换的对象')
  if(!$('authorized').checked)list.push('请核实素材权利后再勾选确认')
  return list
}
function notice(message){
  $('notice').textContent=message
  $('notice').hidden=!message
  if(message)$('notice').scrollIntoView({block:'nearest'})
}
function freeze(value){
  busy=value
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
  $('render').hidden=$('play').hidden=$('download').hidden=true
  $('phase').textContent='准备上传'
  $('time').textContent=$('detail').textContent=''
  $('progress').value=0
  try{
    const body=new FormData()
    body.append('source',src)
    if(image&&!$('replacement').value.trim()){
      if(image.size>32*1048576)throw Error('图片过大，请先选择较小的图片')
      const f=await optimize(image)
      $('size').textContent=image.size===f.size?'原图 · '+mb(f.size):mb(image.size)+' → '+mb(f.size)
      if(f.size>12*1048576)throw Error('上传图片须小于 12 MiB')
      body.append('image',f,'reference')
    }
    const spec={start:Number($('start').value),end:$('end').value?Number($('end').value):null,authorized:$('authorized').checked}
    for(const key of ['reference','target','replacement','brief'])spec[key]=$(key).value.trim()
    body.append('spec',JSON.stringify(spec))
    $('phase').textContent='上传原片和素材'
    const result=await upload(body)
    active=result.id
    show('已读取任务，重复内容会返回已有记录。')
    display(result)
    page=1
    await historyList()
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
  clearTimeout(timer)
  $('job').hidden=false
  $('phase').textContent=(j.legacy?'旧版 · ':'')+(phase[j.phase]||j.phase)
  $('progress').hidden=!['preparing','submitting','queued','running','finishing','succeeded'].includes(j.phase)
  $('progress').removeAttribute('value')
  if(j.phase==='submitting'&&j.total)$('progress').value=100*j.sent/j.total
  if(['ready','failed','paused','uncertain','succeeded'].includes(j.phase))$('progress').value=j.phase==='succeeded'?100:0
  const p=j.plan
  if(!j.legacy)$('phase').textContent+=p.reference?' · 方舟授权原片':' · 本地原片'
  $('detail').textContent=(j.legacy?'旧版未校验原声。':p.start+'–'+p.end+' 秒 · '+(p.source.audio?'保留原声':'原片无声')+' · '+p.brief+'。')+(j.detail||'')
  if(j.phase==='failed'&&j.detail?.includes('隐私审核')){
    $('advanced').open=true
    $('guide').open=true
  }
  $('time').textContent=[j.id,j.task,j.request_id,j.submitted&&new Date(j.submitted*1000).toLocaleString(),j.elapsed!=null?'已用 '+j.elapsed+' 秒':'',j.eta?'预计剩余 '+j.eta+' 秒':''].filter(Boolean).join(' · ')
  $('render').hidden=j.legacy||!['ready','paused'].includes(j.phase)||j.pending
  $('render').textContent=j.phase==='ready'?'确认计费并生成':'恢复查询与合成'
  $('play').hidden=$('download').hidden=j.phase!=='succeeded'
  if(j.pending||(!j.legacy&&['preparing','submitting','queued','running','finishing'].includes(j.phase)))
    timer=setTimeout(safe(async()=>{await openJob(j.id);await historyList()}),3500)
}
async function openJob(id){display(await api('jobs/'+id))}
$('render').onclick=safe(async()=>{
  const id=$('render').dataset.job
  if(!id||active!==id||busy||$('render').hidden)return
  const paid=$('render').textContent.includes('计费')
  if(paid&&!confirm('将向方舟提交一次收费编辑。原有口播不会更改。\n任务 '+id+'\n'+$('phase').textContent+'\n'+$('detail').textContent))return
  $('render').disabled=true
  try{
    display(await api('jobs/'+id+'/render','POST',undefined,{'Idempotency-Key':id,...(paid?{'X-Confirm':'generate'}:{})}))
    await historyList()
  }finally{$('render').disabled=false}
})
$('play').onclick=$('download').onclick=safe(async e=>{
  const id=active,play=e.target.id==='play'
  const blob=await api('jobs/'+id+'/result.mp4')
  if(play){
    preview(blob)
    $('meta').textContent='正在预览成片 · '+id+'，编辑仍使用所选原片'
  }else{
    const a=document.createElement('a')
    a.href=URL.createObjectURL(blob)
    a.download=id+'.mp4'
    a.click()
    setTimeout(()=>URL.revokeObjectURL(a.href),60000)
  }
})
function row(container,text,actions){
  const div=document.createElement('div')
  div.className='row'
  const span=document.createElement('span')
  span.textContent=text
  div.append(span)
  for(const [label,fn] of Object.entries(actions)){
    const b=document.createElement('button')
    b.textContent=label
    b.onclick=safe(fn)
    div.append(b)
  }
  $(container).append(div)
}
async function historyList(){
  const {items,total}=await api('jobs?page='+page)
  $('history').textContent=total?'':'还没有任务'
  $('page').textContent=page+' / '+Math.max(1,Math.ceil(total/12))
  $('next').disabled=page*12>=total
  $('prev').disabled=page===1
  for(const j of items){
    const label=[j.version===2?'':'旧版',new Date(j.updated*1000).toLocaleString(),phase[j.phase]||j.phase,j.id].filter(Boolean).join(' · ')
    row('history',label,{查看:async()=>{
      if(busy)return
      clearTimeout(timer)
      $('job').hidden=true
      $('render').hidden=$('play').hidden=$('download').hidden=true
      active=j.id
      await openJob(active)
      $('job').scrollIntoView({block:'center'})
    },删除:async()=>{
      if(!confirm('永久删除此任务的本地文件与记录？不会取消方舟费用。'))return
      await api('jobs/'+j.id,'DELETE')
      if(j.id===active){active='';clearTimeout(timer);$('job').hidden=true}
      if(items.length===1&&page>1)page--
      await historyList()
    }})
  }
}
async function library(){
  const entries=await api('materials')
  for(const k of ['videos','images','library'])$(k).replaceChildren()
  for(const e of entries){
    const expired=e.expires&&e.expires*1000<=Date.now()
    if(!expired)$(e.kind==='video'?'videos':'images').append(new Option(e.label,e.asset))
    row('library',e.label+' · '+e.asset+(expired?' · 已过期':''),{移除:async()=>{
      if(confirm('移除登记？')){await api('materials/'+e.id,'DELETE');await library()}
    }})
  }
}
$('materials').onsubmit=safe(async()=>{
  await api('materials','POST',{label:$('label').value.trim(),asset:$('asset').value.trim(),kind:$('kind').value,expires:$('expires').value?Date.parse($('expires').value+'T23:59:59+08:00')/1000:0})
  $('materials').reset()
  await library()
})
$('prev').onclick=safe(()=>{page--;return historyList()})
$('next').onclick=safe(()=>{page++;return historyList()})
$('refresh').onclick=safe(async()=>{await historyList();if(active)await openJob(active)})
$('connect').onclick=safe(async()=>{
  token=$('token').value.trim()
  $('token').value=''
  $('fields').disabled=true
  await Promise.all([historyList(),library()])
  $('fields').disabled=false
  $('export').disabled=false
  document.querySelector('.auth').hidden=true
  $('connect').disabled=$('token').disabled=true
  show('已连接 · 创建任务不扣费，确认生成后才会提交方舟。')
})

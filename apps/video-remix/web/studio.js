'use strict'
const $ = id => document.getElementById(id)
let page=1, active='', timer, url, token='', busy=false
const phase={ready:'等待确认',preparing:'检查授权',submitting:'提交方舟',queued:'排队中',running:'生成中',finishing:'合成与校验',paused:'查询或合成暂停',uncertain:'待核对 · 禁止重投',succeeded:'已完成',failed:'未完成'}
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
$('useReference').onchange=()=>{
  const use=$('useReference').checked
  $('advanced').hidden=!use
  $('reference').required=use
  $('localInfo').hidden=use
  $('authorized').checked=false
}
$('source').onchange=()=>{
  const file=$('source').files[0]
  if(!file)return
  preview(file)
  $('reference').value=''
  $('start').value=0
  $('end').value=''
  $('authorized').checked=false
  $('video').onloadedmetadata=()=>{
    $('meta').textContent=file.name+' · '+$('video').duration.toFixed(3)+' 秒'
    $('video').onloadedmetadata=null
  }
}
function options(){
  $('compress').hidden=$('target').value==='person'||$('trusted').checked
  $('optimize').disabled=$('compress').hidden
}
$('target').onchange=$('trusted').onchange=options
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
      $('detail').textContent=e.loaded===e.total?'分析原片中…':mb(e.loaded)+' / '+mb(e.total)+' · 预计剩余 '+seconds+' 秒'
    }
    x.onload=()=>x.status===201?resolve(x.response):reject(Error(x.response?.detail||'上传未完成，请刷新历史'))
    x.ontimeout=x.onerror=()=>reject(Error('上传超时或网络中断，请刷新历史确认。未自动生成。'))
    x.send(body)
  })
}
$('edit').onsubmit=safe(async()=>{
  const src=$('source').files[0],image=$('image').files[0]
  if(!src||src.size>200*1048576)throw Error('请选择 200 MiB 内的原片')
  if(busy)return
  busy=true
  clearTimeout(timer)
  active=''
  $('fields').disabled=true
  $('job').hidden=false
  $('job').scrollIntoView({block:'nearest'})
  $('render').hidden=$('play').hidden=$('download').hidden=true
  $('phase').textContent='准备上传'
  $('time').textContent=$('detail').textContent=''
  $('progress').value=0
  try{
    const body=new FormData()
    body.append('source',src)
    if(image){
      if(image.size>32*1048576)throw Error('图片过大，请先选择较小的图片')
      const f=await optimize(image)
      $('size').textContent=mb(image.size)+' → '+mb(f.size)
      if(f.size>12*1048576)throw Error('上传图片须小于 12 MiB')
      body.append('image',f,'reference')
    }
    const spec={start:Number($('start').value),end:$('end').value?Number($('end').value):null,authorized:$('authorized').checked,trusted:$('trusted').checked}
    for(const key of ['reference','target','replacement','brief'])spec[key]=$(key).value.trim()
    if(!$('useReference').checked)delete spec.reference
    if(image&&spec.replacement)throw Error('请移除图片或清空已授权的替换图片 ID')
    body.append('spec',JSON.stringify(spec))
    $('phase').textContent='上传原片和素材'
    const result=await upload(body)
    active=result.id
    show('已读取任务，重复内容会返回已有记录。')
    display(result)
    page=1
    await historyList()
  }catch(e){if(!active)$('phase').textContent='上传未完成';throw e}
  finally{busy=false;$('fields').disabled=false}
})
function display(j){
  if(active!==j.id)return
  $('render').dataset.job=j.id
  clearTimeout(timer)
  $('job').hidden=false
  $('phase').textContent=(j.legacy?'旧版 · ':'')+(phase[j.phase]||j.phase)
  $('progress').removeAttribute('value')
  if(j.phase==='submitting'&&j.total)$('progress').value=100*j.sent/j.total
  if(['ready','failed','paused','uncertain','succeeded'].includes(j.phase))$('progress').value=j.phase==='succeeded'?100:0
  const p=j.plan
  if(!j.legacy)$('phase').textContent+=p.reference?' · 方舟授权原片':' · 本地原片'
  $('detail').textContent=(j.legacy?'旧版未校验原声。':p.start+'–'+p.end+' 秒 · '+(p.source.audio?'保留原声':'原片无声')+' · '+p.brief+'。')+(j.detail||'')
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
    const label=[j.version===2?'':'旧版',new Date(j.updated*1000).toLocaleString(),phase[j.phase]||j.phase,j.id].join(' · ')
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
  $('connect').disabled=$('token').disabled=true
  show('已连接 · 创建任务不扣费，确认生成后才会提交方舟。')
})

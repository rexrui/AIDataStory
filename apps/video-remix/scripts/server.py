"""Single trusted operator, one process, persistent local queue."""
import hashlib, json, os, re, secrets, shutil, tempfile, threading, time, logging
from concurrent.futures import ThreadPoolExecutor
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Literal
from fastapi import FastAPI, Request, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse,JSONResponse
from starlette.concurrency import run_in_threadpool
from starlette.background import BackgroundTask
from pydantic import model_validator,BaseModel,Field,ValidationError,ConfigDict
from PIL import Image,ImageOps
import edit
import hmac

ROOT=Path(os.getenv('REMIX_ROOT','./remix-data')).resolve()
WEB=Path(__file__).resolve().parent.parent/'web'
from contextvars import ContextVar,copy_context
team=ContextVar('team',default=False)

def area():
    return ROOT/'hand' if team.get() else ROOT

def team_digest():
    return os.getenv('REMIX_TEAM_SHA256','')

def signed_scope(check,mac):
    if secrets.compare_digest(check(),mac):return True
    if not team_digest():return False
    team.set(True)
    return secrets.compare_digest(check(),mac)

def signing_key():
    key=os.environ['REMIX_TOKEN'].encode()
    return hmac.digest(key,('hand:'+team_digest()).encode(),'sha256') if team.get() else key

lock=threading.RLock()
pool=ThreadPoolExecutor(max_workers=1)
pending=set()
LIMIT=250*1024**2
ID=r'[0-9a-f]{32}'
ASSET=r'asset://[a-zA-Z0-9_-]{4,128}'
REF=r'^(asset://[a-zA-Z0-9_-]{4,128}|cgt-[a-zA-Z0-9_-]{5,80})$'
log=logging.getLogger('uvicorn.error')

class Spec(BaseModel):
    model_config=ConfigDict(extra='forbid',str_strip_whitespace=True,allow_inf_nan=False)
    mode:Literal['same']='same'
    reference:str=Field(default='',pattern=r'^$|'+REF)
    target:Literal['person','product','company']
    voice:Literal['auto','original','lower','higher']='original'
    replacement:str=Field(default='',pattern='^('+ASSET+')?$')
    brief:str=Field(default='',max_length=600)
    start:float=Field(default=0,ge=0)
    end:float|None=None
    authorized:Literal[True]|None=None
    optimize:bool=False
    trusted:bool=False

    @model_validator(mode='after')
    def defaults(self):
        if self.target!='person' and self.voice!='original':raise ValueError('仅人物支持变声')
        if self.voice=='auto' and self.replacement:raise ValueError('自动匹配需要上传参考图')
        if not self.brief and self.target=='person':
            self.brief='用图片1中的人物替换视频1中的出镜人物，包括面部、发型和服装，不保留原人物外观'
        if not self.brief:self.brief='用参考图中的'+edit.TARGETS[self.target]+'替换视频中的'+edit.TARGETS[self.target]
        return self

class Entry(BaseModel):
    kind:Literal['video','person','product','company']
    label:str=Field(min_length=1,max_length=60)
    asset:str=Field(pattern=REF)
    expires:int=Field(default=0,ge=0)

def read(path,default=None):
    if not path.exists() and default is not None:return default
    return json.loads(path.read_bytes())

def save(path,obj):
    temp=path.with_suffix('.tmp')
    with temp.open('w',encoding='utf8') as f:
        json.dump(obj,f,ensure_ascii=False)
        f.flush()
        os.fsync(f.fileno())
    temp.replace(path)
    fd=os.open(path.parent,os.O_RDONLY)
    try:os.fsync(fd)
    finally:os.close(fd)

def folder(i):
    if not re.fullmatch(ID,i) or not (area()/i/'status.json').is_file():raise HTTPException(404,'找不到任务')
    return area()/i

def update(i,**kw):
    with lock:
        path=folder(i)/'status.json'
        now=time.time()
        if kw.get('phase') in ('failed','succeeded'):kw['finished']=now
        old=read(path)
        if set(kw)=={'relay'}:now=old['updated']
        save(path,dict(old,updated=now,**kw))

def jobs():
    return [dict(read(f),id=f.parent.name) for f in area().glob('*/status.json') if re.fullmatch(ID,f.parent.name)]

def public(i):
    with lock:
        d=folder(i)
        s=dict(read(d/'status.json'),id=i,pending=i in pending)
        p=read(d/'plan.json',{})
        s['plan']=p
        s['legacy']=s.get('version')!=2
        if s.get('submitted') and s['phase'] not in ('failed','succeeded'):
            samples=sorted((j for j in jobs() if j.get('phase')=='succeeded' and j.get('submitted') and j.get('model')==s.get('model') and abs(j['duration']-s['duration'])<=2),key=lambda j:-j['updated'])[:10]
            s['elapsed']=int(time.time()-s['submitted'])
            if len(samples)>=3:s['eta']=max(0,int(sum(j['updated']-j['submitted'] for j in samples)/len(samples))-s['elapsed'])
        return s

def verify_materials(spec):
    entries=read(area()/'library.json',[])
    for name in (spec.reference,spec.replacement):
        if any(e['asset']==name and 0<e['expires']<=time.time() for e in entries):
            raise edit.Invalid('登记的素材已过期')

def image(file,d,spec):
    ext={'PNG':'image/png','JPEG':'image/jpeg','WEBP':'image/webp'}
    try:
        with Image.open(file) as im:
            w,h=im.size
            if im.format not in ext or getattr(im,'is_animated',False) or not (300<=min(w,h)<=max(w,h)<=6000 and .4<=w/h<=2.5):raise edit.Invalid('静态图片每边 300–6000 像素，宽高比 0.4–2.5')
            mime=ext[im.format]
            im.load()
            if spec.optimize and not spec.trusted and spec.target!='person':
                tmp=d/'optimized.jpg'
                small=ImageOps.exif_transpose(im).convert('RGB')
                small.thumbnail((1920,1920))
                small.save(tmp,quality=89)
                if tmp.stat().st_size<file.stat().st_size:
                    tmp.replace(file)
                    mime='image/jpeg'
                else:tmp.unlink()
            return mime
    except (OSError,Image.DecompressionBombError):raise edit.Invalid('图片无法解码')

def keyed(key,action,signature):
    if not key:return
    if not re.fullmatch('[a-zA-Z0-9._:-]{1,128}',key):raise HTTPException(400,'幂等键格式不正确')
    path=area()/'keys.json'
    items=read(path,{})
    k=action+':'+key
    if k in items and items[k]!=signature:raise HTTPException(409,'同一幂等键不能用于不同请求')
    if k not in items:
        items[k]=signature
        save(path,items)

def create_job(form,key):
    try:spec=Spec.model_validate_json(form.get('spec',''))
    except (ValidationError,TypeError,ValueError):raise HTTPException(422,'请检查替换类型、说明长度与时间范围')
    src,img=form.get('source'),form.get('image')
    if team.get() and (spec.reference or spec.replacement):raise HTTPException(403,'团队只支持本地上传')
    if not 0<getattr(src,'size',0)<=200*1024**2:raise HTTPException(422,'原片须在 200 MiB 内')
    if img and (spec.replacement or not 0<getattr(img,'size',0)<=12*1024**2):raise HTTPException(422,'图片和素材 ID 二选一，图片上限 12 MiB')
    if spec.target=='person' or not spec.authorized:
        if not (img or spec.replacement):raise HTTPException(422,'请选择替换参考图')
        if spec.reference and spec.reference==spec.replacement:raise HTTPException(422,'原片与人物图须使用不同的素材 ID')
    if shutil.disk_usage(ROOT).free<1500*1024**2:raise HTTPException(507,'空间不足，请先清理历史任务')
    with tempfile.TemporaryDirectory(dir=area()) as temp:
        d=Path(temp)
        source=d/'source.mp4'
        with source.open('wb') as f:shutil.copyfileobj(src.file,f)
        info=edit.probe(source)
        if not spec.reference:edit.validate_clip(info)
        end=spec.end if spec.end is not None else info['seconds']
        if end>info['seconds']+.001 or not 4<=end-spec.start<=30:raise edit.Invalid('编辑范围限原片内 4–30 秒')
        if spec.reference.startswith('cgt-') and (spec.start or end!=info['seconds']):raise edit.Invalid('可信任务号仅可匹配整段原片')
        p=dict(spec.model_dump(),source=info,sha256=edit.digest(source),model=edit.MODEL)
        p['end']=end
        if img:
            file=d/'image.bin'
            with file.open('wb') as f:shutil.copyfileobj(img.file,f)
            p.update(original_bytes=img.size,mime=image(file,d,spec),image_bytes=file.stat().st_size,image_sha=edit.digest(file))
        identity={k:v for k,v in p.items() if k not in ('trusted','optimize','original_bytes')}
        if spec.voice=='original':identity.pop('voice')
        signature=hashlib.sha256(json.dumps(identity,sort_keys=True).encode()).hexdigest()
        with lock:
            verify_materials(spec)
            keyed(key,'create',signature)
            for j in jobs():
                if j.get('signature')==signature:return public(j['id'])
            i=secrets.token_hex(16)
            save(d/'plan.json',p)
            save(d/'status.json',dict(phase='ready',created=time.time(),signature=signature,version=2,model=edit.MODEL,target=spec.target,duration=end-spec.start,updated=time.time()))
            d.rename(area()/i)
            return public(i)

def signature(i,expires):
    return hmac.digest(signing_key(),f'clip-v1:{i}:{expires}'.encode(),'sha256').hex()

def clip_url(i,path):
    if path!=folder(i)/'selection.mp4' or not path.is_file():raise edit.Invalid('选段不存在')
    expires=int(time.time())+1800
    base=os.environ['REMIX_PUBLIC_BASE'].rstrip('/')
    if not re.fullmatch(r'https://[A-Za-z0-9.-]+(/[a-zA-Z0-9_-]+)*',base):
        raise edit.Invalid('请配置工作台 HTTPS 地址')
    return f'{base}/clips/{i}/{expires}/{signature(i,expires)}.mp4'

def relay(i,path=None):
    import httpx
    transport=httpx.HTTPTransport(uds='/run/remix-relay/clip.sock')
    with httpx.Client(transport=transport,timeout=180) as client:
        endpoint='http://localhost/'+i
        if path is None:
            client.delete(endpoint).raise_for_status()
            return
        with path.open('rb') as f:
            url=client.put(endpoint,content=f,headers={'Content-Length':str(path.stat().st_size)}).raise_for_status().text
    if not url.startswith('https://') or '?' not in url:raise edit.Invalid('临时视频链接不可用')
    with httpx.Client(timeout=30,trust_env=False,headers={'Range':'bytes=0-15'}) as check:
        if check.get(url.split('?')[0]).status_code!=403:raise edit.Invalid('临时存储隐私检查失败')
        r=check.get(url)
        with path.open('rb') as f:
            if r.status_code!=206 or r.content!=f.read(16):raise edit.Invalid('临时视频读取检查失败')
    return url

def purge(i):
    try:
        relay(i)
        with lock:
            if (area()/i/'status.json').exists():update(i,relay=False)
    except Exception:log.warning('clip cleanup pending %s',i)

def sweep(stop):
    while not stop.is_set():
        with lock:
            stale=[s['id'] for s in jobs() if s.get('relay') and s['id'] not in pending
                   and time.time()-s.get('submitted',s['updated'])>1800]
        for i in stale:purge(i)
        stop.wait(300)

def run(i):
    d=folder(i)
    s=read(d/'status.json')
    p=read(d/'plan.json')
    if s['phase']=='uncertain':
        task=edit.reconcile(s)
        if not task:
            update(i,checked=time.time(),detail='已核查近期任务，暂无唯一可验证的任务关联，请在方舟控制台核对。不会重新提交。')
            return
        update(i,phase='queued',task=task,detail='已核对请求编号')
        s=read(d/'status.json')
    t=s.get('task')
    if not t:
        if s['phase']!='preparing':return
        if edit.digest(d/'source.mp4')!=p['sha256']:raise edit.Invalid('原片发生变化')
        with lock:verify_materials(Spec.model_validate({k:p[k] for k in Spec.model_fields if k in p}))
        if 'voice_result' not in s:
            if 'image_sha' in p and edit.digest(d/'image.bin')!=p['image_sha']:raise edit.Invalid('图片发生变化')
            if p.get('voice')=='auto':update(i,detail='正在匹配人物声线')
            update(i,voice_result=edit.voice_choice(d,p))
        if not p['reference']:
            update(i,detail='正在从原片导出无声编辑片段')
            clip=edit.prepare_clip(d,p)
            if os.getenv('REMIX_RELAY')=='1':
                update(i,relay=True,detail='正在传输无声选段并验证读取')
                p['reference']=relay(i,clip)
            else:p['reference']=clip_url(i,clip)
        elif p['reference'].startswith('cgt-'):
            original=edit.lookup(p['reference'])
            tmp=d/'trusted.mp4'
            try:
                edit.download(original['content']['video_url'],tmp)
                if edit.digest(tmp)!=p['sha256']:raise edit.Invalid('授权任务与原片不匹配')
                p['reference']=original['content']['video_url']
            finally:tmp.unlink(missing_ok=True)
        if 'image_sha' in p:
            f=d/'image.bin'
            if edit.digest(f)!=p['image_sha']:raise edit.Invalid('图片发生变化')
            p['replacement']='data:'+p['mime']+';base64,'+edit.base64.b64encode(f.read_bytes()).decode()
        update(i,phase='submitting',submitted=time.time(),detail='')
        t=edit.submit(p,lambda sent,total:update(i,sent=sent,total=total),lambda rid:update(i,request_id=rid))
        update(i,phase='queued',task=t)
    if not (d/'raw.mp4').exists():
        for _ in range(180):
            r=edit.lookup(t)
            state=r['status']
            if state=='succeeded':
                update(i,phase='finishing',usage=r.get('usage',{}))
                edit.download(r['content']['video_url'],d/'raw.mp4')
                break
            if state in ('failed','expired','cancelled','canceled'):
                update(i,phase='failed',detail=edit.failure(r,state))
                return
            if state not in ('queued','running'):raise edit.Invalid('方舟返回未识别的状态')
            update(i,phase=state)
            time.sleep(6)
        else:raise edit.Invalid('轮询超时，恢复查询不会重新计费')
    update(i,phase='finishing')
    p['voice_result']=read(d/'status.json').get('voice_result','original')
    qc=edit.finish(d,p)
    save(d/'qc.json',qc)
    update(i,phase='succeeded',detail={'lower':'选段已调低声线','higher':'选段已调高声线',
        'unsure':'无法确定声线，保留原声'}.get(p['voice_result'],'保留原声' if qc['audio'] else '原片无声')+'，已核对时长')

def worker(i):
    try:run(i)
    except Exception as exc:
        log.warning('job %s: %s',i,type(exc).__name__)
        s=read(folder(i)/'status.json')
        phase='paused' if s.get('task') else 'failed'
        detail=str(exc) if isinstance(exc,(edit.Invalid,edit.Rejected)) else '连接或处理失败，请核对任务'
        if s['phase']=='uncertain' or (s['phase']=='submitting' and not isinstance(exc,edit.Rejected)):
            phase='uncertain'
            detail='提交状态待核对，已阻止重投'
            if s['phase']=='submitting':
                try:
                    update(i,phase='uncertain',checked=time.time(),detail=detail)
                    recovered=edit.reconcile(read(folder(i)/'status.json'))
                    if recovered:
                        update(i,phase='paused',task=recovered,detail='已找到同一任务，请恢复查询')
                        return
                    detail='已查方舟列表，缺少唯一关联，请人工核对，禁止重投'
                except Exception:pass
        update(i,phase=phase,detail=detail)
    finally:
        current=read(folder(i)/'status.json')
        if current.get('relay') and current['phase'] in ('failed','succeeded','finishing'):
            purge(i)
        with lock:
            pending.discard(i)
            if read(folder(i)/'status.json')['phase'] in ('failed','succeeded','paused'):
                (folder(i)/'selection.mp4').unlink(missing_ok=True)

def dispatch(i):
    if i not in pending:
        pending.add(i)
        pool.submit(copy_context().run,worker,i)

@asynccontextmanager
async def lifespan(app):
    if len(os.getenv('REMIX_TOKEN',''))<24 or os.environ['REMIX_TOKEN']==os.getenv('ARK_API_KEY'):raise RuntimeError('请配置独立服务令牌')
    if team_digest() and not re.fullmatch('[a-f0-9]{64}',team_digest()):raise RuntimeError('团队令牌配置无效')
    stop=threading.Event()
    for shared in (False,True):
        token=team.set(shared)
        try:
            area().mkdir(mode=0o700,parents=True,exist_ok=True)
            with lock:
                for s in jobs():
                    if s.get('version')!=2:continue
                    i=s['id']
                    if s['phase']=='preparing':update(i,phase='ready')
                    if s['phase']=='submitting':
                        update(i,phase='uncertain')
                        dispatch(i)
                    if s.get('task') and s['phase'] in ('queued','running','finishing'):dispatch(i)
            if os.getenv('REMIX_RELAY')=='1':threading.Thread(target=copy_context().run,args=(sweep,stop),daemon=True).start()
        finally:team.reset(token)
    try:yield
    finally:stop.set()

app=FastAPI(lifespan=lifespan,docs_url=None,redoc_url=None,openapi_url=None)
slots=threading.BoundedSemaphore(1)
@app.middleware('http')
async def guard(req,call):
    team.set(False)
    clip=req.method in ('GET','HEAD') and req.url.path.startswith('/clips/')
    if not clip and req.url.path not in ('/','/studio.js','/healthz','/style.css'):
        header=req.headers.get('authorization','')
        if secrets.compare_digest(header.encode(),('Bearer '+os.environ['REMIX_TOKEN']).encode()):
            pass
        elif (team_digest() and header.startswith('Bearer hand') and
              secrets.compare_digest(hashlib.sha256(header[7:].encode()).hexdigest(),team_digest())):
            team.set(True)
            if req.method=='DELETE' or req.url.path.startswith('/api/materials'):
                return JSONResponse({'detail':'团队仅可上传、生成、查看和下载'},403)
        else:
            return JSONResponse({'detail':'服务令牌无效，请勿填写网站密码或方舟密钥'},401)
    if req.method=='POST':
        length=req.headers.get('content-length','')
        if not length.isdecimal():return JSONResponse({'detail':'需要 Content-Length'},411)
        if int(length)>(LIMIT if req.url.path in ('/api/jobs','/api/selection') else 8192):return JSONResponse({'detail':'上传超过限制'},413)
    r=await call(req)
    r.headers['Cache-Control']='private, no-store'
    r.headers['Content-Security-Policy']="default-src 'self'; media-src 'self' blob:; img-src 'self' blob:; object-src 'none'; frame-ancestors 'none'; base-uri 'none'"
    r.headers['X-Content-Type-Options']='nosniff'
    return r

# Only token-protected APIs participate. "null" also represents opaque origins,
# not proof of a local file. Never accept ambient credentials for these routes.
class LocalApiCors(CORSMiddleware):
    async def __call__(self,scope,receive,send):
        if scope['type']=='http' and scope['path'].startswith('/api/'):
            return await super().__call__(scope,receive,send)
        return await self.app(scope,receive,send)

# Register outside guard so preflights and authentication errors reach the browser.
app.add_middleware(LocalApiCors,
    allow_origins=['null'],
    allow_origin_regex=r'https?://(?:localhost|127\.0\.0\.1|\[::1\])(?::[0-9]{1,5})?',
    allow_credentials=False,
    allow_methods=['GET','POST','DELETE'],
    allow_headers=['Authorization','Content-Type','Idempotency-Key','X-Confirm','Range'],
    expose_headers=['Content-Disposition','Content-Range','Accept-Ranges'],
    max_age=600)

@app.api_route('/clips/{i}/{expires}/{mac}.mp4',methods=['GET','HEAD'])
def selected(i:str,expires:str,mac:str):
    if not (re.fullmatch(ID,i) and re.fullmatch('[0-9]{10}',expires) and
            time.time()<int(expires)<=time.time()+1800 and re.fullmatch('[a-f0-9]{64}',mac)
            and signed_scope(lambda:signature(i,expires),mac)):
        raise HTTPException(404)
    d=folder(i)
    if read(d/'status.json')['phase'] not in ('submitting','queued','running','uncertain') or not (d/'selection.mp4').is_file():
        raise HTTPException(404)
    return FileResponse(d/'selection.mp4',media_type='video/mp4')

@app.get('/')
def page():return FileResponse(WEB/'studio.html')
@app.get('/studio.js')
def js():return FileResponse(WEB/'studio.js',media_type='text/javascript')
@app.get('/style.css')
def css():return FileResponse(WEB/'style.css',media_type='text/css')
@app.get('/healthz')
def health():return {'ok':True}
@app.get('/api/session')
def session():return {'ok':True,'workspace':'hand' if team.get() else 'personal'}

MEDIA={'source':'source.mp4','result':'result.mp4','download':'result.mp4'}
def media_mac(i,kind,expires):
    return hmac.digest(signing_key(),f'media-v1:{i}:{kind}:{expires}'.encode(),'sha256').hex()

@app.get('/api/jobs/{i}/media')
def media(i:str):
    d=folder(i)
    if read(d/'status.json')['phase']!='succeeded':raise HTTPException(409,'成片未就绪')
    expires=str(int(time.time())+1800)
    return {kind:f'./clips/watch/{i}/{kind}/{expires}/{media_mac(i,kind,expires)}.mp4'
            for kind,name in MEDIA.items() if (d/name).is_file()}

@app.api_route('/clips/watch/{i}/{kind}/{expires}/{mac}.mp4',methods=['GET','HEAD'])
def watch(i:str,kind:str,expires:str,mac:str):
    if not (kind in MEDIA and re.fullmatch(ID,i) and re.fullmatch('[0-9]{10}',expires)
            and time.time()<int(expires)<=time.time()+1800 and re.fullmatch('[a-f0-9]{64}',mac)
            and signed_scope(lambda:media_mac(i,kind,expires),mac)):
        raise HTTPException(403,'播放链接失效，请重新加载')
    d=folder(i)
    path=d/MEDIA[kind]
    if read(d/'status.json')['phase']!='succeeded' or not path.is_file():raise HTTPException(404)
    return FileResponse(path,media_type='video/mp4',filename=f'remix-{i[:8]}.mp4' if kind=='download' else None)
@app.get('/api/materials')
def library():return read(area()/'library.json',[])
@app.post('/api/materials')
def remember(e:Entry):
    if e.asset.startswith('cgt-') and e.kind!='video':raise HTTPException(422,'任务号仅限视频')
    with lock:
        entries=[a for a in library() if a['asset']!=e.asset]
        if len(entries)>=100:raise HTTPException(409,'素材已满')
        entry=dict(e.model_dump(),id=secrets.token_hex(12))
        save(area()/'library.json',[entry]+entries)
        return entry
@app.delete('/api/materials/{mid}')
def forget(mid:str):
    with lock:
        save(area()/'library.json',[e for e in library() if e['id']!=mid])
        return {'removed':mid}

@app.get('/api/jobs')
def history(page:int=1):
    with lock:
        items=sorted(jobs(),key=lambda j:-(j.get('submitted') or j.get('created') or j['updated']))
        for j in items:
            if j['phase'] in ('failed','succeeded'):j.setdefault('finished',j['updated'])
        start=max(0,page-1)*12
        return dict(items=items[start:start+12],total=len(items))

def export_selection(d,form):
    src=form.get('source')
    if not 0<getattr(src,'size',0)<=200*1024**2:raise edit.Invalid('请选择 200 MiB 内的原片')
    with (d/'source.mp4').open('wb') as f:shutil.copyfileobj(src.file,f)
    info=edit.probe(d/'source.mp4')
    try:
        a=float(form.get('start',0))
        b=float(form.get('end') or info['seconds'])
    except (ValueError,TypeError):raise edit.Invalid('请输入正确的起止秒数')
    if not (0<=a<b<=info['seconds']+.001 and 4<=b-a<=30):raise edit.Invalid('请选择原片内 4–30 秒')
    return edit.prepare_clip(d,dict(source=info,start=a,end=b))

@app.post('/api/selection')
async def selection(request:Request):
    if not slots.acquire(False):raise HTTPException(429,'暂时有其他上传，请稍后再试')
    temp=None
    try:
        temp=tempfile.TemporaryDirectory(dir=area())
        async with request.form(max_files=1,max_fields=2,max_part_size=128) as form:
            path=await run_in_threadpool(export_selection,Path(temp.name),form)
        return FileResponse(path,filename='selection.mp4',background=BackgroundTask(temp.cleanup))
    except edit.Invalid as exc:raise HTTPException(422,str(exc))
    finally:slots.release()

@app.post('/api/jobs',status_code=201)
async def create(request:Request):
    if not slots.acquire(False):raise HTTPException(429,'暂时有其他上传，请稍后再试')
    try:
        async with request.form(max_files=2,max_fields=2,max_part_size=16384) as form:
            return await run_in_threadpool(create_job,form,request.headers.get('idempotency-key'))
    except edit.Invalid as e:raise HTTPException(422,str(e))
    finally:slots.release()
@app.post('/api/jobs/{i}/render',status_code=202)
def render(i:str,request:Request):
    with lock:
        s=public(i)
        if s['legacy']:raise HTTPException(409,'旧任务仅供查看，请重新上传原片')
        keyed(request.headers.get('idempotency-key'),'render',i)
        if i in pending:return s
        if s['phase']=='ready':
            if request.headers.get('x-confirm')!='generate':raise HTTPException(409,'请确认计费')
            if not os.getenv('ARK_API_KEY'):raise HTTPException(503,'未配置模型密钥')
            if len(pending)>=6:raise HTTPException(429,'队列已满')
            update(i,phase='preparing')
            dispatch(i)
        elif s['phase']=='paused' and s.get('task'):dispatch(i)
        return public(i)

@app.get('/api/jobs/{i}')
def status(i:str):
    with lock:
        s=public(i)
        if s['phase']=='uncertain' and time.time()-s.get('checked',0)>300 and i not in pending:
            update(i,checked=time.time())
            dispatch(i)
        return public(i)

@app.get('/api/jobs/{i}/{name}')
def result(i:str,name:str):
    d=folder(i)
    if name=='result.mp4' and read(d/'status.json')['phase']!='succeeded':
        raise HTTPException(409,'尚未完成校验')
    if name not in ('result.mp4','before.jpg','after.jpg','qc.json','plan.json','captions.srt') or not (d/name).is_file():raise HTTPException(404,'文件未就绪')
    return FileResponse(d/name,filename=name)

@app.delete('/api/jobs/{i}')
def remove(i:str):
    with lock:
        s=public(i)
        if s['pending'] or s['phase'] not in ('ready','failed','succeeded'):raise HTTPException(409,'请先核对任务状态')
        if s.get('relay'):raise HTTPException(409,'临时文件清理中，请稍后再试')
        shutil.rmtree(folder(i))
        return dict(deleted=i)

if __name__=='__main__':
    import uvicorn
    os.umask(0o077)
    uvicorn.run(app,host='127.0.0.1',port=int(os.getenv('PORT','8765')),access_log=False)

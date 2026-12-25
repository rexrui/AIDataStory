import os,sys,unittest,tempfile
from pathlib import Path
from unittest.mock import patch
from fastapi.testclient import TestClient
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'scripts'))
tmp=tempfile.TemporaryDirectory()
os.environ.update(REMIX_ROOT=tmp.name,REMIX_TOKEN="x"*64,ARK_API_KEY="mock")
sample=os.environ.get("SAMPLE")
class Edit(unittest.TestCase):
 def test_local_browser(self):
    import server,hashlib,secrets
    token='hand'+secrets.token_hex(16)
    with patch.dict(os.environ,REMIX_TEAM_SHA256=hashlib.sha256(token.encode()).hexdigest()),TestClient(server.app) as c:
      for origin in ('null','http://localhost:5173','https://127.0.0.1:8080','http://[::1]'):
        headers={'Origin':origin}
        preflight=c.options('/api/jobs',headers={**headers,'Access-Control-Request-Method':'POST',
          'Access-Control-Request-Headers':'authorization,content-type,idempotency-key,x-confirm'})
        self.assertTrue(preflight.is_success,preflight.status_code)
        auth={**headers,'Authorization':'Bearer '+token}
        for response,status in [(preflight,200),(c.get('/api/session',headers=headers),401),
            (c.get('/api/session',headers=auth),200),(c.get('/api/materials',headers=auth),403)]:
          self.assertEqual(response.status_code,status)
          self.assertEqual(response.headers['access-control-allow-origin'],origin)
          self.assertNotIn('access-control-allow-credentials',response.headers)
          self.assertIn('Origin',response.headers['vary'])
      for origin,path in [('https://localhost.example.org','/api/session'),('http://127.0.0.1.example.org','/api/jobs'),
                          ('null','/clips/invalid'),('http://localhost','/healthz')]:
        self.assertNotIn('access-control-allow-origin',c.get(path,headers={'Origin':origin}).headers)
      for method,header in [('PUT','authorization'),('GET','x-unknown')]:
        self.assertEqual(c.options('/api/jobs',headers={'Origin':'http://localhost',
          'Access-Control-Request-Method':method,'Access-Control-Request-Headers':header}).status_code,400)
 @unittest.skipUnless(sample and os.getenv('PORTRAIT'),'requires local media')
 def test_spaces(self):
    import server,edit,secrets,hashlib,json
    key='hand'+secrets.token_hex(16)
    with tempfile.TemporaryDirectory() as root,patch.object(server,'ROOT',Path(root)),patch.dict(os.environ,REMIX_TEAM_SHA256=hashlib.sha256(key.encode()).hexdigest()),TestClient(server.app) as c:
      owner={'Authorization':'Bearer '+os.environ['REMIX_TOKEN']}
      group={'Authorization':'Bearer '+key}
      self.assertEqual(c.get('/api/session',headers=group).json()['workspace'],'hand')
      self.assertEqual(c.get('/api/session',headers=owner).json()['workspace'],'personal')
      self.assertEqual(c.get('/api/materials',headers=group).status_code,403)
      def create(headers):
        response=c.post('/api/jobs',headers={**headers,'Idempotency-Key':'same'},files=dict(source=Path(sample).read_bytes(),image=Path(os.environ['PORTRAIT']).read_bytes()),data={'spec':json.dumps(dict(target='person',end=5.208))})
        self.assertEqual(response.status_code,201)
        return response.json()['id']
      personal,shared=create(owner),create(group)
      self.assertNotEqual(personal,shared)
      self.assertEqual(shared,create(group))
      for auth,visible,hidden in [(owner,personal,shared),(group,shared,personal)]:
        self.assertEqual([j['id'] for j in c.get('/api/jobs',headers=auth).json()['items']],[visible])
        for suffix in ('','/plan.json','/result.mp4','/media'):
          self.assertEqual(c.get('/api/jobs/'+hidden+suffix,headers=auth).status_code,404)
        self.assertEqual(c.post('/api/jobs/'+hidden+'/render',headers=auth).status_code,404)
        self.assertIn(c.delete('/api/jobs/'+hidden,headers=auth).status_code,(403,404))
      path='/api/jobs/'+shared
      self.assertEqual(c.delete(path,headers=group).status_code,403)
      def finish(i):
        (server.folder(i)/'result.mp4').write_bytes(b'shared')
        server.update(i,phase='succeeded')
        server.pending.discard(i)
      with patch.object(server,'worker',finish):
        self.assertEqual(c.post(path+'/render',headers={**group,'X-Confirm':'generate'}).status_code,202)
        server.pool.submit(lambda:None).result(timeout=5)
      link=c.get(path+'/media',headers=group).json()['result']
      self.assertEqual(c.get(link).content,b'shared')
      with patch.dict(os.environ,REMIX_TEAM_SHA256=''):
        self.assertEqual(c.get(link).status_code,403)
        self.assertEqual(c.get('/api/session',headers=group).status_code,401)
        self.assertEqual(c.get('/api/session',headers=owner).status_code,200)
 @unittest.skipUnless(sample and os.getenv('PORTRAIT'),'set SAMPLE and PORTRAIT to test actual media')
 def test_portrait(self):
    import json,edit,server
    source=Path(sample).read_bytes()
    image=Path(os.environ['PORTRAIT']).read_bytes()
    spec=dict(target='person',brief='只替换画面中央的讲解员',authorized=True,end=5.208)
    with TestClient(server.app) as c:
     self.assertEqual(c.post('/api/selection').status_code,401)
     c.headers['Authorization']='Bearer '+'x'*64
     with patch.object(edit,'submit') as submit:
      resp=c.post('/api/jobs',files=dict(source=source,image=image),data={'spec':json.dumps(spec)})
      self.assertEqual(resp.status_code,201,resp.text[:100])
      job=resp.json()
      self.assertEqual(job['phase'],'ready')
      self.assertFalse(job['plan']['reference'] or job['plan']['trusted'])
      self.assertEqual(job['plan']['image_bytes'],len(image))
      self.assertEqual(c.post('/api/jobs',files=dict(source=source),data={'spec':json.dumps(spec)}).status_code,422)
      refused=json.dumps(dict(spec,authorized=False))
      self.assertEqual(c.post('/api/jobs',files=dict(source=source,image=image),data={'spec':refused}).status_code,422)
      path='/api/jobs/'+job['id']+'/render'
      self.assertEqual(c.post(path).status_code,409)
      with patch.object(server,'dispatch') as dispatch:
       for _ in range(2):
        self.assertEqual(c.post(path,headers={'X-Confirm':'generate'}).status_code,202)
       dispatch.assert_called_once_with(job['id'])
      clip=c.post('/api/selection',files=dict(source=source),data=dict(start='0',end='5.208'))
      self.assertEqual(clip.status_code,200)
      with tempfile.TemporaryDirectory() as td:
       f=Path(td)/'part.mp4'
       f.write_bytes(clip.content)
       meta=edit.probe(f)
       self.assertFalse(meta['audio'])
       self.assertLess(abs(meta['seconds']-5.208),.042)
      self.assertTrue(job['created'])
      spec.update(reference='asset://test-video',replacement='asset://test-image')
      res=c.post('/api/jobs',files=dict(source=source),data={'spec':json.dumps(spec)})
      self.assertEqual(res.status_code,201)
      data=edit.payload(res.json()['plan'])
      self.assertEqual(data['content'][2]['image_url']['url'],spec['replacement'])
      self.assertIn('背景',data['content'][0]['text'])
      submit.assert_not_called()
      submit.return_value='cgt-sample'
      failure=dict(status='failed',error={'code':'InputVideoSensitiveContent.PrivacyInformation','message':'private-secret'})
      with patch.dict(os.environ,REMIX_PUBLIC_BASE='https://example.test'),patch.object(edit,'lookup',return_value=failure):
       server.worker(job['id'])
       c.post(path,headers={'X-Confirm':'generate'})
      submit.assert_called_once()
      payload=edit.payload(submit.call_args.args[0])
      self.assertTrue(payload['content'][1]['video_url']['url'].startswith('https://example.test/clips/'))
      self.assertEqual(edit.base64.b64decode(payload['content'][2]['image_url']['url'].split(',')[1]),image)
      status=server.public(job['id'])
      self.assertEqual(status['phase'],'failed')
      self.assertGreaterEqual(status['finished'],status['submitted'])
      self.assertIn('原片',status['detail'])
      self.assertNotIn('private-secret',str(status))
      self.assertNotIn('/clips/',str(status))
 def test_workbench(self):
    import server,edit
    default=server.Spec(target='person',brief=' ').brief
    self.assertIn('服装',default)
 def test_voice_modes(self):
    import edit,server
    self.assertEqual(server.Spec(target='person').voice,'original')
    for target in ('product','company'):
      with self.assertRaises(ValueError):server.Spec(target=target,voice='lower')
    self.assertEqual(edit.voice_choice(None,dict(target='person',voice='auto',source={'audio':False})),'original')
 @unittest.skipUnless(sample and os.getenv('PORTRAIT'),'requires local media')
 def test_voice(self):
    import edit,httpx
    with tempfile.TemporaryDirectory() as tmpdir:
      d=Path(tmpdir)
      (d/'source.mp4').symlink_to(Path(sample).resolve())
      (d/'image.bin').symlink_to(Path(os.environ['PORTRAIT']).resolve())
      p=dict(start=.5,end=5.5,source=edit.probe(sample),target='person',voice='auto')
      edit.prepare_clip(d,p).rename(d/'raw.mp4')
      with patch.object(edit.httpx,'post') as post:
        for choice in ('lower','higher','original','unexpected'):
          post.return_value=httpx.Response(200,request=httpx.Request('POST','https://example.test'),json={'choices':[{'message':{'content':choice}}]})
          result=edit.voice_choice(d,p)
          self.assertEqual(result,choice if choice!='unexpected' else 'unsure')
          self.assertEqual(len(post.call_args.kwargs['json']['messages'][0]['content']),5)
          if choice not in ('lower','higher'):continue
          qc=edit.finish(d,dict(p,voice_result=result))
          self.assertTrue(qc['audio'])
          self.assertAlmostEqual(qc['total'],p['source']['total'],delta=.04)
          self.assertNotEqual(edit.audio(sample),edit.audio(d/'result.mp4'))
        post.side_effect=httpx.TimeoutException('timeout')
        with self.assertRaises(edit.Invalid):edit.voice_choice(d,p)
 def test_streams(self):
    import server,edit
    d=server.ROOT/('8'*32)
    d.mkdir()
    server.save(d/'status.json',dict(phase='ready'))
    (d/'source.mp4').write_bytes(b'original')
    (d/'result.mp4').write_bytes(b'edited')
    c=TestClient(server.app)
    path='/api/jobs/'+d.name+'/media'
    self.assertEqual(c.get(path).status_code,401)
    h={'Authorization':'Bearer '+os.environ['REMIX_TOKEN']}
    self.assertEqual(c.get(path,headers=h).status_code,409)
    server.update(d.name,phase='succeeded')
    urls=c.get(path,headers=h).json()
    r=c.get(urls['result'],headers={'Range':'bytes=1-3'})
    self.assertEqual((r.status_code,r.content),(206,b'dit'))
    self.assertEqual(c.get(urls['source']).content,b'original')
    self.assertEqual(c.get(urls['result'].replace('/result/','/source/')).status_code,403)
    self.assertIn('attachment',c.get(urls['download']).headers['content-disposition'])
 def test_person_prompt(self):
    import server,edit
    default=server.Spec(target='person',brief=' ').brief
    self.assertEqual(server.Spec(target='person',brief='保留原服装').brief,'保留原服装')
    prompt=edit.payload(dict(target='person',brief=default,reference='video',replacement='image'))['content'][0]['text']
    self.assertIn('用图片1中的人物替换视频1中的出镜人物',prompt)
    self.assertIn('保留原字幕',prompt)
    for kind in edit.TARGETS:
      s=server.Spec(target=kind,brief=' ')
      self.assertIn(edit.TARGETS[kind],s.brief)
    self.assertIn('超时',edit.failure({'error':{'code':'InvalidParameter','message':'Timeout occurred while processing video for content[3].'}},'failed'))
 def test_rejected(self):
    import edit,httpx
    for code,hint in [('InputImageSensitiveContent.PrivacyInformation','图片'),('InvalidParameter','参数')]:
     r=httpx.Response(400,json={'error':{'code':code,'message':'private-secret'}},headers={'x-request-id':'request-1'})
     with self.assertRaises(edit.Rejected) as ctx:edit.checked(r)
     self.assertIn(hint,str(ctx.exception))
     self.assertIn('request-1',str(ctx.exception))
     self.assertNotIn('private-secret',str(ctx.exception))
 def test_private_clip(self):
    import server,time
    d=server.ROOT/('c'*32)
    d.mkdir()
    path=d/'selection.mp4'
    path.write_bytes(b'test stream')
    server.save(d/'status.json',dict(phase='queued',updated=1,version=2))
    with TestClient(server.app) as c,patch.dict(os.environ,REMIX_PUBLIC_BASE='https://example.test'):
     url=server.clip_url(d.name,path)
     self.assertEqual(c.head(url).status_code,200)
     self.assertEqual(c.get(url,headers={'Range':'bytes=1-3'}).content,b'est')
     self.assertEqual(c.get(url.replace(d.name,'a'*32)).status_code,404)
     expired=int(time.time())-1
     self.assertEqual(c.get(f'/clips/{d.name}/{expired}/{server.signature(d.name,expired)}.mp4').status_code,404)
     server.update(d.name,phase='succeeded')
     self.assertEqual(c.get(url).status_code,404)
 def test_local(self):
    import server,edit
    from pydantic import ValidationError
    data=dict(target='product',brief='替换瓶子',authorized=True)
    self.assertFalse(server.Spec(**data).reference)
    with self.assertRaises(ValidationError):server.Spec(**data,reference='https://example.org')
    if not sample:return
    d=Path(tmp.name)/('d'*32)
    d.mkdir()
    (d/'source.mp4').symlink_to(Path(sample).resolve())
    p=dict(server.Spec(**data,start=.5,end=5.5).model_dump(),source=edit.probe(d/'source.mp4'),sha256=edit.digest(d/'source.mp4'))
    server.save(d/'plan.json',p)
    server.save(d/'status.json',dict(phase='preparing',updated=1,version=2))
    def upload(i,path):
      meta=edit.probe(path)
      self.assertFalse(meta['audio'])
      self.assertAlmostEqual(meta['seconds'],5,places=1)
      return 'https://example.test/private?signature=temporary'
    def submit(plan,*args):
      self.assertEqual(edit.payload(plan)['content'][1]['video_url']['url'], 'https://example.test/private?signature=temporary')
      raise TimeoutError()
    with patch.object(server,'clip_url',side_effect=upload),patch.object(edit,'submit',side_effect=submit) as send,patch.object(edit,'lookup',return_value={}):
      server.worker(d.name)
      server.worker(d.name)
      send.assert_called_once()
      self.assertEqual(server.public(d.name)['phase'],'uncertain')
      self.assertNotIn('signature=temporary',str(server.public(d.name)))
 def test_reconcile(self):
    import edit
    s=dict(version=2,request_id='request-1')
    row=dict(request_id='request-1',model=edit.MODEL,id='cgt-test')
    for rows,expected in [([],None),([row],'cgt-test'),([row,row],None),([dict(row,request_id='other')],None)]:
     with patch.object(edit,'lookup',return_value=dict(items=rows)):
      self.assertEqual(edit.reconcile(s),expected)
 def test_restart(self):
    import server
    d=Path(tmp.name)/('b'*32)
    d.mkdir()
    server.save(d/'status.json',dict(version=2,phase='submitting',updated=1))
    with patch.object(server,'dispatch') as dispatch,TestClient(server.app):
     self.assertEqual(server.public(d.name)['phase'],'uncertain')
     dispatch.assert_called_once_with(d.name)
 def test_direct(self):
    import edit
    a=edit.payload(dict(target='company',brief='换公司',reference='asset://abcd',replacement='asset://efgh'))
    self.assertEqual((a['omni_reference_task_type'],a['duration'],a['ratio'],a['generate_audio']),('edit',-1,'adaptive',False))
    self.assertEqual(a['content'][1]['role'],'reference_video')
 def test_jobs(self):
    import server
    from fastapi import HTTPException
    with TestClient(server.app) as c:
     self.assertEqual(c.get('/api/jobs').status_code,401)
     c.headers['Authorization']='Bearer '+'x'*64
     self.assertEqual(c.get('/api/jobs').status_code,200)
     self.assertEqual(c.post('/api/jobs',data={'spec':'{"mode":"viral"}'}).status_code,422)
     self.assertEqual(c.post('/api/jobs',data={'spec':'{}'}).status_code,422)
     if not sample:return
     import json
     spec=dict(target='person',brief='仅替换主持人',reference='asset://abcd',replacement='asset://efgh',authorized=True)
     def create():
      return c.post('/api/jobs',files={'source':('sample.mp4',Path(sample).read_bytes())},data={'spec':json.dumps(spec)},headers={'Idempotency-Key':'create-test'})
     r=create()
     self.assertEqual(r.status_code,201,r.text[:150])
     i=r.json()['id']
     self.assertEqual(create().json()['id'],i)
     spec['brief']='修改'
     self.assertEqual(create().status_code,409)
     path='/api/jobs/'+i+'/render'
     self.assertEqual(c.post(path).status_code,409)
     with patch.object(server,'dispatch') as fn:
      for _ in range(2):
       self.assertEqual(c.post(path,headers={'X-Confirm':'generate'}).status_code,202)
      self.assertEqual(fn.call_count,1)
     server.update(i,phase='uncertain')
     self.assertEqual(c.delete('/api/jobs/'+i).status_code,409)
     with patch.object(server.edit,'lookup',return_value={'items':[{'id':'cgt-unrelated'}]}),patch.object(server.edit,'submit') as submit:
      server.worker(i)
      submit.assert_not_called()
      self.assertEqual(server.public(i)['phase'],'uncertain')
     with patch.object(server.edit,'lookup',side_effect=server.edit.Rejected('401')):
      server.worker(i)
      self.assertEqual(server.public(i)['phase'],'uncertain')
     expired=c.post('/api/materials',json=dict(asset='asset://abcd',kind='video',label='过期',expires=1)).json()
     self.assertEqual(create().status_code,422)
     self.assertEqual(c.delete('/api/materials/'+expired['id']).status_code,200)
 @unittest.skipUnless(sample,'set SAMPLE to a 5–30 second local MP4')
 def test_mux(self):
    import edit
    d=Path(tmp.name)/'test'
    d.mkdir()
    (d/'source.mp4').symlink_to(Path(sample).resolve())
    edit.ff('-i',sample,'-t','5','-an','-c:v','libx264','-vf','hue=s=0',d/'raw.mp4')
    info=edit.finish(d,dict(start=0.5,end=5.5))
    self.assertTrue(info['audio'])
    self.assertEqual(edit.audio(sample),edit.audio(d/'result.mp4'))
    for at in ('0.2','6.0'):
     if float(at)>=info['seconds']:continue
     def frame(path):
      return edit.ff('-ss',at,'-i',path,'-frames:v','1','-vf','scale=64:64','-pix_fmt','rgb24','-f','rawvideo','-')
     before,after=frame(sample),frame(d/'result.mp4')
     self.assertEqual(len(after),12288)
     self.assertLess(sum(abs(a-b) for a,b in zip(before,after))/len(after),5)
    silent=d/'silent'
    silent.mkdir()
    for name in ['source','raw']:(silent/(name+'.mp4')).symlink_to(d/'raw.mp4')
    self.assertFalse(edit.finish(silent,dict(start=0,end=5))['audio'])

import os,sys,unittest,tempfile
from pathlib import Path
from unittest.mock import patch
from fastapi.testclient import TestClient
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'scripts'))
tmp=tempfile.TemporaryDirectory()
os.environ.update(REMIX_ROOT=tmp.name,REMIX_TOKEN="x"*64,ARK_API_KEY="mock")
sample=os.environ.get("SAMPLE")
class Edit(unittest.TestCase):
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

import test from 'node:test';
import assert from 'node:assert/strict';
import {capability,inspectPackage} from '../dist/machine/reuse.js';
import {contentFrom} from '../dist/assets/model.js';

test('typed package limits, provenance and static-only capability extraction',()=>{
 const meta={type:'skill',license:'own',source:'author',capability:{modes:['outline','translate']}};
 const bundle={'iceblue.json':JSON.stringify(meta),'SKILL.md':'Use Python for {{document}}'};
 const report=inspectPackage('skill',bundle);
 assert.ok(report);
 const content=contentFrom('skill',{title:'Sample',body:'Example'});
 const capabilityData=capability('skill',content,report);
 assert.equal(capabilityData.status,'configuration');
 assert.equal(capabilityData.validation.runtime_tested,false);
 assert.deepEqual(capabilityData.parameters,['document']);
 assert.equal(capability('skill',content).rights.personal,null);
 assert.equal(inspectPackage('agent',bundle),undefined);
 for(const key of ['../notes.md','attachments/../notes.md','.env','app/server.js','app/archive.zip','references/.git/notes.md']){
  assert.equal(inspectPackage('skill',{...bundle,[key]:'sample'}),undefined);
 }
 for(const value of ['x'.repeat(262145),'api_key=example-value']){
  assert.equal(inspectPackage('skill',{...bundle,'examples/notes.md':value}),undefined);
 }
 for(const patch of [{license:'MIT'},{source:'unknown'},{license:'unknown'},{capability:{status:'verified'}}]){
  assert.equal(inspectPackage('skill',{...bundle,'iceblue.json':JSON.stringify({...meta,...patch})}),undefined);
 }
});

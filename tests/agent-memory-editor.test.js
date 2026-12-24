'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {AgentMemory}=require('../lib/agent-memory');
const {createMemoryEditor}=require('../lib/agent-memory-editor');
const {createMemoryTransfer}=require('../lib/agent-memory-transfer');
const {createMemoryPlanner}=require('../lib/agent-memory-planner');
const {parseModelPlan}=require('../lib/agent-plan');
function fixture(t){const dir=fs.mkdtempSync(path.join(os.tmpdir(),'lumi-memory-edit-'));t.after(()=>{const resolved=path.resolve(dir);assert.equal(path.dirname(resolved),path.resolve(os.tmpdir()));assert.ok(path.basename(resolved).startsWith('lumi-memory-edit-'));fs.rmSync(resolved,{recursive:true,force:true});});return {dir,m:new AgentMemory({dir})};}
test('atomic correction rotates revision and prevents old-backup restoration across restart',t=>{
 const {dir,m}=fixture(t),old=m.remember('我喜欢音量 35%').entry;
 const proposed=m.replace(old.id,old.text,'我喜欢音量 45%');
 assert.equal(proposed.reason,'updated');assert.notEqual(proposed.entry.id,old.id);assert.equal(proposed.entry.kind,'preference');assert.equal(m.list().entries.length,1);assert.equal(m.search('35%').entries.length,0);
 const restored=new AgentMemory({dir});assert.equal(restored.list().entries[0].text,'我喜欢音量 45%');assert.equal(restored.isForgotten(old.text),true);assert.doesNotMatch(fs.readFileSync(restored.file,'utf8'),/35%/);
 const backup=path.join(dir,'old.json');fs.writeFileSync(backup,JSON.stringify({format:'lumi-explicit-memory',version:1,entries:[{text:old.text}]}));
 // importBatch independently refuses the superseded text even without preview.
 assert.equal(restored.importBatch([old.text]).ok,false);
 assert.equal(restored.replace(old.id,old.text,'我喜欢音量 50%').reason,'memory-changed');
 const revised=restored.replace(proposed.entry.id,proposed.entry.text,old.text);
 assert.equal(revised.ok,true);assert.equal(restored.isForgotten(old.text),false);assert.equal(restored.isForgotten(proposed.entry.text),true);
});
test('duplicate, sensitive, oversized and failed writes leave previous exact entry and guard intact',t=>{
 const {m}=fixture(t),old=m.remember('项目 Lumi').entry,other=m.remember('我喜欢小音量').entry;
 const before=m.list(),guard=m.importState();
 assert.equal(m.replace(old.id,'different','新项目').reason,'memory-changed');
 assert.equal(m.replace(old.id,old.text,old.text).reason,'unchanged');
 assert.equal(m.replace(old.id,old.text,other.text).reason,'duplicate');
 assert.equal(m.replace(old.id,old.text,'密码 test').reason,'sensitive');
 assert.equal(m.replace(old.id,old.text,'x'.repeat(161)).reason,'invalid-length');
 m.write=()=>false;assert.equal(m.replace(old.id,old.text,'项目 Lumi 更新').reason,'save-failed');
 assert.deepEqual(m.list(),before);assert.deepEqual(m.importState(),guard);
});
test('correction works at capacity; edit preview is owner-bound, expiring, cancelable and one-use',t=>{
 const {m}=fixture(t),owner={},other={};let now=1,busy=false;
 const old=m.remember('项目 Lumi').entry;
 for(let i=1;i<50;i++)assert.equal(m.remember('事实 '+i).ok,true);
 const e=createMemoryEditor({getMemory:()=>m,getOwner:()=>owner,canSave:()=>!busy,now:()=>now});
 assert.equal(e.begin(other,{id:old.id,expectedText:old.text}).ok,false);
 assert.equal(e.begin(owner,{id:old.id,expectedText:'changed'}).ok,false);
 let p=e.begin(owner,{id:old.id,expectedText:old.text});assert.equal(p.ok,true);
 assert.equal(e.save(other,{id:p.id,text:'局部修改'}).ok,false);
 e.cancel(owner);assert.equal(e.save(owner,{id:p.id,text:'局部修改'}).ok,false);
 p=e.begin(owner,{id:old.id,expectedText:old.text});now=300002;assert.equal(e.save(owner,{id:p.id,text:'局部修改'}).reason,'expired');
 p=e.begin(owner,{id:old.id,expectedText:old.text});const replaced=e.begin(owner,{id:old.id,expectedText:old.text});assert.equal(e.save(owner,{id:p.id,text:'局部修改'}).ok,false);
 busy=true;assert.equal(e.save(owner,{id:replaced.id,text:'局部修改'}).reason,'busy');busy=false;
 assert.equal(e.save(owner,{id:replaced.id,text:'密码 test'}).reason,'sensitive');
 assert.equal(e.save(owner,{id:replaced.id,text:'项目 Lumi 更新'}).ok,true);
 assert.equal(e.save(owner,{id:replaced.id,text:'局部修改'}).ok,false);
 assert.equal(m.list().entries.length,50);e.clear();
});
test('edited memory invalidates a model response still being generated',async t=>{
 const {m}=fixture(t),old=m.remember('项目 Lumi 合成记录').entry;let resolve,entered=false;
 const config={enabled:true,configured:true,baseUrl:'https://example.invalid/v1',model:'fixture',apiKey:'fixture'};
 const plan=createMemoryPlanner({getMemory:()=>m.list(),getConfig:()=>config,getOrigin:()=> 'https://example.invalid',confirm:async()=>true,complete:()=>{entered=true;return new Promise(r=>resolve=r);},systemPrompt:'fixture',parsePlan:parseModelPlan});
 const p=plan('检查 Lumi 项目状态');while(!entered)await new Promise(r=>setImmediate(r));assert.equal(m.replace(old.id,old.text,'项目 Lumi 更新').ok,true);
 resolve({ok:true,text:'{"steps":[{"tool":"player-query","args":{"query":"volume"}}]}'});
 assert.equal((await p).reason,'context-changed');
});
test('a previously previewed import cannot restore superseded memory or merge after edit',t=>{
 const {dir,m}=fixture(t),old=m.remember('项目 Lumi 旧记录').entry,backup=path.join(dir,'legacy.json');
 fs.writeFileSync(backup,JSON.stringify({format:'lumi-explicit-memory',version:1,entries:[{text:old.text},{text:'项目 Lumi 新增记录'}]}));
 const transfer=createMemoryTransfer({memory:m});const p=transfer.preview(backup);assert.ok(p.proposal);
 assert.equal(m.replace(old.id,old.text,'项目 Lumi 更正记录').ok,true);assert.equal(transfer.confirm(p.proposal.id).reason,'memory-changed');
 const fresh=transfer.preview(backup);assert.equal(fresh.forgotten,1);assert.deepEqual(fresh.proposal.texts,['项目 Lumi 新增记录']);
});

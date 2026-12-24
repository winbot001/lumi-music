'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {AgentPlanJournal,formatJournal}=require('../lib/agent-plan-journal');
test('journal persists only task metadata and conservatively interrupts running plans on restart',t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'lumi-plan-journal-'));t.after(()=>{const p=path.resolve(dir);assert.equal(path.dirname(p),path.resolve(os.tmpdir()));assert.ok(path.basename(p).startsWith('lumi-plan-journal-'));fs.rmSync(p,{recursive:true,force:true});});
 const j=new AgentPlanJournal({dir,now:()=>100});const plan={id:'test',state:'running',goal:'private goal',steps:[{tool:'file-read',args:{path:'private path'}}],receipts:[{index:0,status:'completed',message:'private file content'}]};
 assert.equal(j.record(plan),true);const raw=fs.readFileSync(path.join(dir,'agent-plan-journal.json'),'utf8');assert.doesNotMatch(raw,/private/);
 const reloaded=new AgentPlanJournal({dir});assert.equal(reloaded.list().entries[0].state,'interrupted');assert.match(formatJournal(reloaded.list()),/中断/);
 assert.equal(reloaded.clear(),true);assert.equal(reloaded.record({...plan,state:'completed'}),false);assert.equal(reloaded.list().entries.length,0);
});

test('recovery on restart includes only the unconfirmed safe suffix and no original data',t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'lumi-plan-journal-'));t.after(()=>{const p=path.resolve(dir);assert.equal(path.dirname(p),path.resolve(os.tmpdir()));assert.ok(path.basename(p).startsWith('lumi-plan-journal-'));fs.rmSync(p,{recursive:true,force:true});});
 let now=100;const j=new AgentPlanJournal({dir,now:()=>now});
 const steps=[{tool:'player-action',permission:'action',args:{action:'volume-set',args:{volume:.45}}},{tool:'player-query',permission:'read-only',args:{query:'volume'}},{tool:'computer-status',permission:'read-only',args:{}}];
 assert.ok(j.record({id:'safe',state:'running',goal:'private goal',steps,receipts:[{index:0,status:'completed',message:'private receipt'}]}));assert.equal(j.recovery('safe'),null);
 const reloaded=new AgentPlanJournal({dir,now:()=>now});assert.equal(reloaded.list().entries[0].state,'interrupted');assert.equal(reloaded.list().entries[0].recoverable,true);
 assert.deepEqual(reloaded.recovery('safe'),[{tool:'player-query',args:{query:'volume'}},{tool:'computer-status',args:{}}]);
 const raw=fs.readFileSync(path.join(dir,'agent-plan-journal.json'),'utf8');assert.doesNotMatch(raw,/private|volume-set|0\.45/);
 assert.ok(reloaded.consumeRecovery('safe'));assert.equal(reloaded.recovery('safe'),null);
});
test('uncertain action, blocked receipt, unsafe read and expired recovery cannot be reopened',t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'lumi-plan-journal-'));t.after(()=>{const p=path.resolve(dir);assert.equal(path.dirname(p),path.resolve(os.tmpdir()));assert.ok(path.basename(p).startsWith('lumi-plan-journal-'));fs.rmSync(p,{recursive:true,force:true});});
 let now=100;const j=new AgentPlanJournal({dir,now:()=>now});const q={tool:'player-query',permission:'read-only',args:{query:'volume'}},action={tool:'player-action',permission:'action',args:{action:'volume-set',args:{volume:.45}}};
 j.record({id:'uncertain',state:'running',steps:[action,q],receipts:[]});
 j.record({id:'blocked',state:'stopped',steps:[q],receipts:[{index:0,status:'blocked'}]});
 j.record({id:'file',state:'running',steps:[{tool:'file-read',permission:'read-only',args:{relative:'private.md'}},q],receipts:[]});
 j.record({id:'retry',state:'stopped',steps:[q],receipts:[{index:0,status:'failed'}]});
 const r=new AgentPlanJournal({dir,now:()=>now});
 for(const id of ['uncertain','blocked','file'])assert.equal(r.recovery(id),null);
 assert.ok(r.recovery('retry'));now+=24*60*60*1000;assert.equal(r.recovery('retry'),null);
});
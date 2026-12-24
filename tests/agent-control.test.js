'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {AgentControl}=require('../lib/agent-control'),{buildOverview}=require('../lib/agent-overview');
function temp(t){const d=fs.mkdtempSync(path.join(os.tmpdir(),'lumi-control-'));t.after(()=>{const p=path.resolve(d);assert.equal(path.dirname(p),path.resolve(os.tmpdir()));assert.ok(path.basename(p).startsWith('lumi-control-'));fs.rmSync(p,{recursive:true,force:true});});return d;}
test('pause survives restart; failed resume stays paused; corrupted settings fail closed',t=>{
 const dir=temp(t);let c=new AgentControl({dir});assert.deepEqual(c.status(),{paused:false,persisted:true});assert.deepEqual(c.setPaused(true),{ok:true,paused:true,persisted:true});
 c=new AgentControl({dir,write:()=>false});assert.equal(c.status().paused,true);assert.deepEqual(c.setPaused(false),{ok:false,paused:true,persisted:true});
 c=new AgentControl({dir});assert.equal(c.status().paused,true);assert.deepEqual(c.setPaused(false),{ok:true,paused:false,persisted:true});
 fs.writeFileSync(path.join(dir,'agent-control.json'),'bad');c=new AgentControl({dir});assert.deepEqual(c.status(),{paused:true,persisted:false});
 assert.deepEqual(c.setPaused(false),{ok:true,paused:false,persisted:true});
});
test('failed pause still stops current session; no false durable claim',t=>{
 const dir=temp(t),c=new AgentControl({dir,write:()=>false});assert.deepEqual(c.setPaused(true),{ok:true,paused:true,persisted:false});assert.deepEqual(c.setPaused(false),{ok:false,paused:true,persisted:false});
});
test('capability overview only exposes status and paused schedules, no API key or notes',()=>{
 const v=buildOverview({scope:'private-root',backgroundPaused:true,pausePersisted:false,capability:{modelEnabled:true,modelConfigured:false,apiKey:'PRIVATE_SECRET',memoryOk:true,memoryCount:2,notes:['PRIVATE_NOTE'],habitsEnabled:false,voiceInputEnabled:false,voiceEnabled:false},web:{ok:true,records:[{id:'web',url:'https://example.com/',status:'active',lastOutcome:'baseline',nextAt:100,changeCount:0}]},file:{ok:true,records:[{id:'file',scope:'private-root',relative:'note.txt',status:'active',lastOutcome:'baseline',nextAt:100,changeCount:0}]}});
 assert.equal(v.capabilities.length,5);assert.equal(v.backgroundPaused,true);assert.equal(v.pausePersisted,false);assert.equal(v.rows.every(r=>r.next===null),true);assert.equal(v.rows.every(r=>r.state==='全局暂停'),true);assert.doesNotMatch(JSON.stringify(v),/private-root|PRIVATE_SECRET|PRIVATE_NOTE/);assert.equal(v.capabilities.find(c=>c.id==='hands').granted,true);
});
'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {AgentDailyCap,parseDailyCap}=require('../lib/agent-daily-cap');
const {createExecutor}=require('../renderer/agent-player-actions');
function temp(t){const d=fs.mkdtempSync(path.join(os.tmpdir(),'lumi-daily-cap-'));t.after(()=>{const p=path.resolve(d);assert.equal(path.dirname(p),path.resolve(os.tmpdir()));assert.ok(path.basename(p).startsWith('lumi-daily-cap-'));fs.rmSync(p,{recursive:true,force:true});});return d;}
test('daily cap requires consent, runs once in agreed grace window, skips missed and never replays uncertain actions',t=>{
 const dir=temp(t);let now=new Date(2026,11,24,21,59).getTime();let w=new AgentDailyCap({dir,now:()=>now,makeId:()=> 'cap'});
 const cmd=parseDailyCap('每天 22:00 确保音量不高于 30%');assert.deepEqual(cmd,{kind:'propose',schedule:{hour:22,minute:0,percent:30}});
 assert.equal(w.propose({...cmd.schedule,percent:101}).ok,false);assert.ok(w.propose(cmd.schedule).ok);assert.equal(w.claim(),null);assert.ok(w.confirm().ok);assert.equal(w.claim(),null);
 now+=60000;const claimed=w.claim();assert.equal(claimed.percent,30);assert.equal(w.claim(),null);assert.ok(w.finish('cap',{status:'completed',data:{before:60,after:30,muted:true}}));assert.equal(w.list().records[0].lastOutcome,'lowered');assert.equal(w.list().records[0].changeCount,1);
 now=w.list().records[0].nextAt;assert.ok(w.claim());assert.ok(w.finish('cap',{status:'completed',data:{before:20,after:20,muted:true}}));assert.equal(w.list().records[0].lastOutcome,'already');assert.equal(w.list().records[0].changeCount,1);
 now=w.list().records[0].nextAt+6*60000;assert.equal(w.claim(),null);assert.equal(w.list().records[0].lastOutcome,'missed');assert.ok(w.list().records[0].nextAt>now);
 now=w.list().records[0].nextAt;assert.ok(w.claim());w=new AgentDailyCap({dir,now:()=>now});assert.equal(w.list().records[0].lastOutcome,'interrupted');assert.equal(w.claim(),null);assert.equal(w.list().records[0].changeCount,1);
});
test('uncertain renderer receipt never repeats and cancelling in-flight marks unconfirmed',t=>{
 const dir=temp(t);let now=new Date(2026,11,24,21,59).getTime();const w=new AgentDailyCap({dir,now:()=>now,makeId:()=> 'cap'});w.propose({hour:22,minute:0,percent:30});w.confirm();now+=60000;w.claim();w.finish('cap',{status:'failed',reason:'player-state-not-confirmed'});assert.equal(w.list().records[0].lastOutcome,'unconfirmed');assert.equal(w.claim(),null);
 now=w.list().records[0].nextAt;w.claim();assert.ok(w.cancel('cap'));assert.equal(w.list().records[0].lastOutcome,'unconfirmed');assert.equal(w.finish('cap',{status:'completed',data:{before:60,after:30,muted:true}}),false);
});
test('renderer atomic cap verifies actual lower-only value with mute preserved, duplicate delivery not replayed',async()=>{
 let vol=.6,muted=true,calls=0;const exec=createExecutor({snapshot:()=>({volume:vol,audioVolume:vol,muted,audioMuted:muted}),operations:{'volume-cap':n=>{calls++;vol=Math.min(vol,n/100);}}});
 const a=await exec.execute({id:'a',action:'volume-cap',args:{percent:30}});assert.deepEqual(a,{id:'a',ok:true,data:{before:60,after:30,muted:true}});assert.equal(calls,1);
 assert.deepEqual(await exec.execute({id:'a',action:'volume-cap',args:{percent:30}}),a);assert.equal(calls,1);
 const b=await exec.execute({id:'b',action:'volume-cap',args:{percent:80}});assert.equal(b.data.before,30);assert.equal(b.data.after,30);assert.equal(b.data.muted,true);assert.equal(vol,.3);
 assert.equal((await exec.execute({id:'invalid',action:'volume-cap',args:{percent:110}})).ok,false);
 const bad=createExecutor({snapshot:()=>({volume:vol,audioVolume:vol,muted,audioMuted:muted}),operations:{'volume-cap':()=>{muted=false;}}});assert.equal((await bad.execute({id:'bad',action:'volume-cap',args:{percent:20}})).ok,false);
 let inconsistentCalls=0;const inconsistent=createExecutor({snapshot:()=>({volume:.6,audioVolume:.1,muted:false,audioMuted:true}),operations:{'volume-cap':()=>inconsistentCalls++}});assert.equal((await inconsistent.execute({id:'inconsistent',action:'volume-cap',args:{percent:30}})).ok,false);assert.equal(inconsistentCalls,0);
});
'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {createJobWriter,atomicWrite}=require('../lib/agent-job-writer');
const {AgentWebWatch}=require('../lib/agent-web-watch'),{AgentFileWatch}=require('../lib/agent-file-watch'),{AgentRoutines}=require('../lib/agent-routines'),{AgentTasks}=require('../lib/agent-tasks');
function temp(t){const d=fs.mkdtempSync(path.join(os.tmpdir(),'lumi-job-writer-'));t.after(()=>{const p=path.resolve(d);assert.equal(path.dirname(p),path.resolve(os.tmpdir()));assert.ok(path.basename(p).startsWith('lumi-job-writer-'));fs.rmSync(p,{recursive:true,force:true});});return d;}
function fixture(t){let now=100,failed=false,attempts=0;const dir=temp(t);return {dir,now:()=>now,advance:n=>now+=n,setFail:v=>failed=v,attempts:()=>attempts,write:(file,value)=>{attempts++;return !failed&&atomicWrite(file,value);}};}
test('write failure backs off exponentially and clock rollback cannot freeze retries',()=>{
 let now=100,attempts=0,fail=true;const w=createJobWriter({file:'fixture',now:()=>now,write:()=>{attempts++;return !fail;}});
 assert.equal(w.attempt({}),false);assert.equal(w.remaining(),1000);assert.equal(w.attempt({}),false);assert.equal(attempts,1);
 now+=1000;assert.equal(w.attempt({}),false);assert.equal(w.remaining(),2000);now=1;assert.equal(w.remaining(),2000);now+=2000;fail=false;assert.equal(w.attempt({}),true);assert.deepEqual(w.status(),{failures:0,retryMs:0});
});
test('web result awaiting persistence is retried without another fetch or false change count',t=>{
 const f=fixture(t),w=new AgentWebWatch({...f,makeId:()=> 'web'});w.propose('https://example.com/',{type:'interval',minutes:30});assert.ok(w.confirm().ok);w.claim();w.finish('web','a'.repeat(64));f.advance(1800000);w.claim();
 f.setFail(true);const r=w.finish('web','b'.repeat(64));assert.equal(r.ok,false);assert.equal(r.outcome,'pending-save');assert.equal(w.list().records[0].changeCount,0);assert.ok(w.list().pendingFinish);const attempts=f.attempts();
 assert.equal(w.claim(),null);assert.equal(f.attempts(),attempts);assert.equal(w.delay(),1000);
 f.advance(1000);assert.equal(w.claim(),null);assert.equal(w.delay(),2000);f.advance(2000);f.setFail(false);assert.equal(w.claim(),null);
 const record=w.list().records[0];assert.equal(record.lastOutcome,'changed');assert.equal(record.changeCount,1);assert.equal(record.noticeCount,0);assert.equal(w.list().pendingFinish,false);assert.equal(w.claimNotices().count,1);
});
test('file pending result survives temporarily failed save but cancelled watch cannot be resurrected',t=>{
 const f=fixture(t),w=new AgentFileWatch({...f,makeId:()=> 'file'});w.propose(f.dir,'note.txt',1);w.confirm('file',f.dir);w.claim(f.dir);w.finish('file','a'.repeat(64),f.dir);f.advance(60000);w.claim(f.dir);f.setFail(true);assert.equal(w.finish('file','b'.repeat(64),f.dir).outcome,'pending-save');assert.ok(w.delay(null)>=1000);
 f.advance(1000);f.setFail(false);assert.equal(w.cancel('file'),true);assert.equal(w.claim(f.dir),null);assert.equal(w.list().records[0].status,'cancelled');assert.equal(w.list().records[0].changeCount,0);assert.equal(w.claimNotices(f.dir).count,0);
});
test('one-shot routine result retries persistence, focus event retained, no execution replay',t=>{
 const f=fixture(t),r=new AgentRoutines({...f,makeId:()=> 'once'});r.propose('computer-status',{type:'once',minutes:1});r.confirm();f.advance(60000);r.claim();f.setFail(true);assert.equal(r.finish('once',{ok:true,message:'fixture result'}),false);assert.ok(r.list().pendingFinish);assert.equal(r.nextDelay(),1000);
 f.advance(1000);f.setFail(false);assert.equal(r.claim(),null);assert.equal(r.list().tasks[0].lastResult,'fixture result');assert.equal(r.list().tasks[0].lastStatus,'completed');assert.equal(r.nextDelay(),null);
 const event=new AgentRoutines({...f,makeId:()=> 'focus'});event.propose('player-volume',{type:'event',event:'focus-complete'});event.confirm();f.setFail(true);assert.ok(event.signalEvent('focus-complete','focus:5'));assert.equal(event.claim(),null);assert.equal(event.nextDelay(),1000);f.advance(1000);f.setFail(false);const task=event.claim();assert.equal(task.lastEvent,'focus:5');assert.equal(event.signalEvent('focus-complete','focus:5'),false);
});
test('reminder due write failure is not hot-looped; delivery is claimed only after successful persistence',t=>{
 const f=fixture(t),r=new AgentTasks({...f,makeId:()=> 'reminder'});assert.ok(r.create('fixture reminder',1).ok);f.advance(60000);f.setFail(true);assert.equal(r.poll().ok,false);assert.equal(r.nextDelay(true),1000);const a=f.attempts();assert.equal(r.poll().ok,false);assert.equal(f.attempts(),a);assert.equal(r.claimNext(true),null);f.advance(1000);f.setFail(false);assert.ok(r.poll().changed);assert.ok(r.claimNext(true));assert.equal(r.claimNext(true),null);
});
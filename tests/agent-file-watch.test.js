'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {AgentFileWatch,parseFileWatch,formatFileWatchProposal}=require('../lib/agent-file-watch');
function temp(t){const d=fs.mkdtempSync(path.join(os.tmpdir(),'lumi-file-watch-'));t.after(()=>{const p=path.resolve(d);assert.equal(path.dirname(p),path.resolve(os.tmpdir()));assert.ok(path.basename(p).startsWith('lumi-file-watch-'));fs.rmSync(p,{recursive:true,force:true});});return d;}
test('file watch needs exact authorized scope, allowed extension, explicit confirmation',t=>{
 const dir=temp(t);let now=1;const w=new AgentFileWatch({dir,now:()=>now,makeId:()=> 'id'});
 assert.equal(w.propose(null,'note.txt',5).ok,false);assert.equal(w.propose(dir,'../note.txt',5).ok,false);assert.equal(w.propose(dir,'note.exe',5).ok,false);assert.equal(w.propose(dir,'note.txt',0).ok,false);
 const c=parseFileWatch('每隔 1 分钟检查文件变化 note.txt');assert.equal(c.minutes,1);
 const p=w.propose(dir,c.relative,c.minutes);assert.ok(p.ok);assert.match(formatFileWatchProposal(p.proposal),/哈希/);
 assert.equal(w.claim(dir),null);assert.equal(w.confirm('id',path.join(dir,'other')).ok,false);assert.equal(w.confirm('id',dir).ok,true);
 assert.equal(w.claim(null),null);assert.equal(w.claim(path.join(dir,'other')),null);assert.equal(w.claim(dir).relative,'note.txt');
});
test('restart pauses file monitor until same scope authorized and catches changed hash once',t=>{
 const dir=temp(t);let now=1;let w=new AgentFileWatch({dir,now:()=>now,makeId:()=> 'id'});const a='a'.repeat(64),b='b'.repeat(64);
 w.propose(dir,'note.txt',1);w.confirm('id',dir);w.claim(dir);assert.equal(w.finish('id',a,dir).outcome,'baseline');
 now+=60000;w.claim(dir);assert.equal(w.finish('id',a,dir).outcome,'unchanged');
 now+=600000;w=new AgentFileWatch({dir,now:()=>now});assert.equal(w.claim(null),null);assert.equal(w.delay(null),null);assert.ok(w.claim(dir));assert.equal(w.finish('id',b,dir).changed,true);assert.equal(w.claim(dir),null);assert.equal(w.list().records[0].changeCount,1);
 now+=60000;w.claim(dir);assert.equal(w.finish('id',null,dir).outcome,'failed');assert.equal(w.list().records[0].lastHash,b);
 now+=60000;w.claim(dir);assert.equal(w.finish('id',b,dir).changed,false);assert.ok(w.cancel('id'));now+=60000;assert.equal(w.claim(dir),null);
});
test('interrupted checks preserve last accepted baseline and do not replay',t=>{
 const dir=temp(t);let now=1;let w=new AgentFileWatch({dir,now:()=>now,makeId:()=> 'id'});
 w.propose(dir,'note.md',1);w.confirm('id',dir);w.claim(dir);w.finish('id','a'.repeat(64),dir);now+=60000;w.claim(dir);
 w=new AgentFileWatch({dir,now:()=>now});assert.equal(w.list().records[0].lastOutcome,'interrupted');assert.equal(w.claim(dir),null);assert.equal(w.list().records[0].lastHash,'a'.repeat(64));now+=60000;assert.ok(w.claim(dir));assert.equal(w.finish('id','b'.repeat(64),dir).changed,true);
});
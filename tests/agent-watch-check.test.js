'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {AgentWebWatch}=require('../lib/agent-web-watch'),{AgentFileWatch}=require('../lib/agent-file-watch'),{flushWatchAlerts}=require('../lib/agent-watch-alerts'),{buildOverview}=require('../lib/agent-overview');
function temp(t){const d=fs.mkdtempSync(path.join(os.tmpdir(),'lumi-watch-check-'));t.after(()=>{const p=path.resolve(d);assert.equal(path.dirname(p),path.resolve(os.tmpdir()));assert.ok(path.basename(p).startsWith('lumi-watch-check-'));fs.rmSync(p,{recursive:true,force:true});});return d;}
test('sleep coalesces missed polls, failed check preserves verified time and hash, retry B under DND then one unread alert',t=>{
 const dir=temp(t);let now=100;let w=new AgentWebWatch({dir,now:()=>now,makeId:()=> 'web'});w.propose('https://example.com/',{type:'interval',minutes:30});w.confirm();
 w.claim();w.finish('web','a'.repeat(64));const baseline=w.list().records[0];assert.equal(baseline.lastSuccessAt,100);
 now+=10*1800000;assert.ok(w.claim());assert.equal(w.claim(),null);w.finish('web',null);const failed=w.list().records[0];assert.equal(failed.lastOutcome,'failed');assert.equal(failed.lastHash,baseline.lastHash);assert.equal(failed.lastSuccessAt,baseline.lastSuccessAt);assert.equal(failed.changedAt,null);assert.equal(failed.changeCount,0);assert.equal(failed.failureCount,1);assert.equal(w.claim(),null);assert.equal(failed.nextAt,now+1800000);
 const overview=buildOverview({web:w.list()});assert.equal(overview.rows[0].last,'暂无法检查');assert.equal(overview.rows[0].lastVerified,100);assert.equal(overview.rows[0].lastAttempt,now);
 now+=1800000;w.claim();w.finish('web','b'.repeat(64));assert.equal(w.list().records[0].failureCount,0);assert.equal(w.list().records[0].lastSuccessAt,now);assert.equal(w.list().records[0].changedAt,now);assert.equal(w.list().records[0].changeCount,1);
 assert.equal(flushWatchAlerts({allowed:false,web:w}).attempted,false);w=new AgentWebWatch({dir,now:()=>now});const seen=[];const present=x=>{seen.push(x);return {shown:true};};assert.equal(flushWatchAlerts({allowed:true,web:w,present}).count,1);assert.equal(flushWatchAlerts({allowed:true,web:w,present}).count,0);assert.deepEqual(seen,[{count:1,tasks:1}]);assert.equal(buildOverview({web:w.list()}).unread,1);
});
test('repeated file check failures back off within safe cadence and daily web check not accelerated',t=>{
 const dir=temp(t);let now=100;const f=new AgentFileWatch({dir,now:()=>now,makeId:()=> 'file'});f.propose(dir,'note.txt',1);f.confirm('file',dir);f.claim(dir);f.finish('file','a'.repeat(64),dir);
 now+=60000;f.claim(dir);f.finish('file',null,dir);assert.equal(f.list().records[0].nextAt,now+60000);
 now+=60000;f.claim(dir);f.finish('file',null,dir);assert.equal(f.list().records[0].nextAt,now+120000);assert.equal(f.list().records[0].lastSuccessAt,100);assert.equal(f.list().records[0].changeCount,0);
 now+=60000;assert.equal(f.claim(dir),null);now+=60000;f.claim(dir);f.finish('file','a'.repeat(64),dir);assert.equal(f.list().records[0].failureCount,0);assert.equal(f.list().records[0].changeCount,0);assert.equal(f.list().records[0].lastSuccessAt,now);
 const daily=new AgentWebWatch({dir,now:()=>now,makeId:()=> 'daily'});daily.propose('https://example.com/',{type:'daily',hour:9,minute:30});daily.confirm();const claim=daily.claim();daily.finish('daily',null);assert.equal(daily.list().records[0].nextAt,claim.nextAt);
});
'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {AgentWebWatch}=require('../lib/agent-web-watch'),{AgentFileWatch}=require('../lib/agent-file-watch'),{flushWatchAlerts,normalizeAlertCounters}=require('../lib/agent-watch-alerts');
const {buildOverview}=require('../lib/agent-overview');
function temp(t){const d=fs.mkdtempSync(path.join(os.tmpdir(),'lumi-watch-alerts-'));t.after(()=>{const p=path.resolve(d);assert.equal(path.dirname(p),path.resolve(os.tmpdir()));assert.ok(path.basename(p).startsWith('lumi-watch-alerts-'));fs.rmSync(p,{recursive:true,force:true});});return d;}
function setup(t){
 const dir=temp(t);let now=100;const web=new AgentWebWatch({dir,now:()=>now,makeId:()=> 'web'}),file=new AgentFileWatch({dir,now:()=>now,makeId:()=> 'file'});
 web.propose('https://example.com/',{type:'interval',minutes:30});assert.ok(web.confirm().ok);
 file.propose(dir,'note.txt',1);assert.ok(file.confirm('file',dir).ok);
 const scan=(hash)=>{assert.ok(web.claim());assert.ok(web.finish('web',hash).ok);assert.ok(file.claim(dir));assert.ok(file.finish('file',hash,dir).ok);now+=1800000;};
 scan('a'.repeat(64));scan('b'.repeat(64));scan('c'.repeat(64));return {dir,web,file,now:()=>now};
}
test('suppressed changes persist across restart and later emit one generic aggregated attempt',t=>{
 const {dir,web,file,now}=setup(t);let calls=[];
 const show=x=>{calls.push(x);return {shown:true};};
 assert.equal(flushWatchAlerts({allowed:false,web,file,scope:dir,present:show}).attempted,false);assert.equal(calls.length,0);
 const w=new AgentWebWatch({dir,now}),f=new AgentFileWatch({dir,now});
 let v=buildOverview({web:w.list(),file:f.list(),scope:dir});assert.equal(v.unread,4);assert.equal(v.rows.reduce((n,r)=>n+r.pending,0),4);
 let result=flushWatchAlerts({allowed:true,web:w,file:f,scope:dir,present:show});assert.deepEqual(result,{count:4,tasks:2,attempted:true,shown:true});assert.deepEqual(calls,[{count:4,tasks:2}]);
 const restarted=new AgentWebWatch({dir,now});assert.equal(flushWatchAlerts({allowed:true,web:restarted,file:f,scope:dir,present:show}).count,0);
 v=buildOverview({web:w.list(),file:f.list(),scope:dir});assert.equal(v.unread,4);assert.equal(v.rows.reduce((n,r)=>n+r.pending,0),0);
 assert.ok(w.acknowledge('web'));assert.ok(f.acknowledge('file'));assert.equal(buildOverview({web:w.list(),file:f.list(),scope:dir}).unread,0);
});
test('revoked scope and cancelled task do not emit; explicit read prevents future duplicate alerts',t=>{
 const {dir,web,file}=setup(t);assert.ok(web.cancel('web'));let calls=0;const show=()=>{calls++;return {shown:true};};
 assert.equal(flushWatchAlerts({allowed:true,web,file,scope:null,present:show}).count,0);assert.equal(calls,0);
 assert.ok(file.acknowledge('file'));assert.equal(flushWatchAlerts({allowed:true,web,file,scope:dir,present:show}).count,0);assert.equal(calls,0);
 assert.equal(file.list().records[0].changeCount,2);assert.equal(file.list().records[0].seenCount,2);
});
test('failed notification is not claimed twice and remains unread; legacy counts are migrated without replay',t=>{
 const {dir,web,file}=setup(t);let calls=0;
 const result=flushWatchAlerts({allowed:true,web,file,scope:dir,present:()=>{calls++;throw Error('fixture');}});
 assert.equal(result.attempted,true);assert.equal(result.shown,false);assert.equal(calls,1);
 assert.equal(flushWatchAlerts({allowed:true,web,file,scope:dir,present:()=>{calls++;}}).attempted,false);
 assert.equal(buildOverview({web:web.list(),file:file.list(),scope:dir}).unread,4);
 assert.deepEqual(normalizeAlertCounters({changeCount:9}),{changeCount:9,noticeCount:9,seenCount:9});
 assert.deepEqual(normalizeAlertCounters({changeCount:9,seenCount:4,noticeCount:2}),{changeCount:9,noticeCount:4,seenCount:4});
});
'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {AgentWebWatch,parseWebWatch,watchUrl,hashPreview,formatProposal}=require('../lib/agent-web-watch');
function temp(t){const d=fs.mkdtempSync(path.join(os.tmpdir(),'lumi-web-watch-'));t.after(()=>{const p=path.resolve(d);assert.equal(path.dirname(p),path.resolve(os.tmpdir()));assert.ok(path.basename(p).startsWith('lumi-web-watch-'));fs.rmSync(p,{recursive:true,force:true});});return d;}
test('public web monitor validates explicit target, minimum frequency, and confirmation',t=>{
 const dir=temp(t);let now=1,i=0;const w=new AgentWebWatch({dir,now:()=>now,makeId:()=>String(++i)});
 assert.equal(watchUrl('https://example.com/?token=abc'),null);assert.equal(watchUrl('https://127.0.0.1/'),null);assert.equal(watchUrl('http://example.com/'),null);assert.equal(watchUrl('https://a.internal/'),null);
 assert.equal(w.propose('https://example.com/',{type:'interval',minutes:5}).ok,false);
 const c=parseWebWatch('每隔 60 分钟检查网页变化 https://example.com/');assert.equal(c.schedule.minutes,60);
 const p=w.propose(c.url,c.schedule);assert.ok(p.ok);assert.match(formatProposal(p.proposal),/只在预览有变化/);
 assert.equal(w.claim(),null);assert.equal(w.confirm('wrong').ok,false);assert.equal(w.confirm().ok,true);
 assert.equal(w.claim().url,'https://example.com/');
});
test('baseline and unchanged never notify, changed is durable and only once, no raw text stored',t=>{
 const dir=temp(t);let now=1;let w=new AgentWebWatch({dir,now:()=>now,makeId:()=> 'watch'});
 const first=hashPreview({ok:true,title:'Page',text:'Synthetic baseline private?'}),next=hashPreview({ok:true,title:'Page',text:'Synthetic changed text'});
 w.propose('https://example.com/',{type:'interval',minutes:30});w.confirm();assert.ok(w.claim());
 assert.deepEqual(w.finish('watch',first),{ok:true,changed:false,outcome:'baseline'});assert.equal(w.claim(),null);
 now+=1800000;assert.ok(w.claim());assert.equal(w.finish('watch',first).changed,false);
 now+=1800000;assert.ok(w.claim());assert.equal(w.finish('watch',next).changed,true);assert.equal(w.list().records[0].changeCount,1);
 w=new AgentWebWatch({dir,now:()=>now});assert.equal(w.claim(),null);assert.equal(w.list().records[0].lastOutcome,'changed');
 const raw=fs.readFileSync(path.join(dir,'agent-web-watch.json'),'utf8');assert.doesNotMatch(raw,/Synthetic baseline|Synthetic changed/);
 now+=1800000;assert.ok(w.claim());assert.equal(w.finish('watch',next).changed,false);assert.equal(w.list().records[0].changeCount,1);
 assert.equal(w.cancel('watch'),true);now+=3600000;assert.equal(w.claim(),null);
});
test('interrupted checks and failures do not discard last hash or replay old checks',t=>{
 const dir=temp(t);let now=1;let w=new AgentWebWatch({dir,now:()=>now,makeId:()=> 'id'});
 const baseline=hashPreview({ok:true,title:'x',text:'A'}),later=hashPreview({ok:true,title:'x',text:'B'});
 w.propose('https://example.com/',{type:'interval',minutes:60});w.confirm();w.claim();w.finish('id',baseline);
 now+=3600000;w.claim();
 w=new AgentWebWatch({dir,now:()=>now});assert.equal(w.list().records[0].lastOutcome,'interrupted');assert.equal(w.claim(),null);assert.equal(w.list().records[0].lastHash,baseline);
 now+=9*3600000;assert.ok(w.claim());assert.equal(w.finish('id',null).outcome,'failed');assert.equal(w.list().records[0].lastHash,baseline);
 assert.equal(w.claim(),null);now+=3600000;assert.ok(w.claim());assert.equal(w.finish('id',later).changed,true);
});

'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {AgentMetricWatch,parseMetricWatch,validCondition}=require('../lib/agent-metric-watch'),{flushWatchAlerts}=require('../lib/agent-watch-alerts'),{buildOverview}=require('../lib/agent-overview');
function temp(t){const d=fs.mkdtempSync(path.join(os.tmpdir(),'lumi-metric-'));t.after(()=>{const p=path.resolve(d);assert.equal(path.dirname(p),path.resolve(os.tmpdir()));assert.ok(path.basename(p).startsWith('lumi-metric-'));fs.rmSync(p,{recursive:true,force:true});});return d;}
test('explicit threshold proposal and user confirmation only',t=>{
 const dir=temp(t);let now=100;const w=new AgentMetricWatch({dir,now:()=>now,makeId:()=> 'm'}),c=parseMetricWatch('当音量超过 80% 时提醒我');assert.deepEqual(c,{kind:'propose',condition:{metric:'volume',op:'gt',threshold:80,minutes:5}});
 assert.equal(w.propose({...c.condition,threshold:101}).ok,false);assert.equal(w.propose({...c.condition,minutes:0}).ok,false);assert.equal(parseMetricWatch('当音量超过 80MB 时提醒我').kind,'invalid');assert.equal(w.propose(c.condition).ok,true);assert.equal(w.claim(),null);assert.equal(w.confirm('wrong').ok,false);assert.ok(w.confirm('m').ok);assert.equal(w.claim().metric,'volume');
 assert.deepEqual(parseMetricWatch('每隔 1 分钟检查可用内存低于 1024MiB'),{kind:'propose',condition:{metric:'memory',op:'lt',threshold:1024,minutes:1}});
});
test('threshold entry once, repeated match or failed read not duplicate, exit and reenter alerts again',t=>{
 const dir=temp(t);let now=100;let w=new AgentMetricWatch({dir,now:()=>now,makeId:()=> 'm'});w.propose({metric:'volume',op:'gt',threshold:80,minutes:1});w.confirm();
 const step=v=>{assert.ok(w.claim());const r=w.finish('m',v);now=w.list().records[0].nextAt;return r;};
 assert.equal(step(60).entered,false);assert.equal(step(81).entered,true);assert.equal(step(90).entered,false);assert.equal(step(null).entered,false);assert.equal(step(85).entered,false);assert.equal(w.list().records[0].changeCount,1);
 assert.equal(step(80).entered,false);assert.equal(step(90).entered,true);assert.equal(w.list().records[0].changeCount,2);
 assert.equal(flushWatchAlerts({allowed:false,metric:w}).attempted,false);w=new AgentMetricWatch({dir,now:()=>now});assert.equal(buildOverview({metric:w.list()}).unread,2);let attempts=0;const show=()=>{attempts++;return {shown:true};};
 assert.equal(flushWatchAlerts({allowed:true,metric:w,present:show}).count,2);assert.equal(flushWatchAlerts({allowed:true,metric:w,present:show}).count,0);assert.equal(attempts,1);assert.ok(w.acknowledge('m'));assert.equal(buildOverview({metric:w.list()}).unread,0);assert.ok(w.cancel('m'));assert.equal(w.claim(),null);
});
test('initial satisfied condition can alert once; failure preserves last valid measurement and condition',t=>{
 const dir=temp(t);let now=100;const w=new AgentMetricWatch({dir,now:()=>now,makeId:()=> 'mem'});w.propose({metric:'memory',op:'lt',threshold:1024,minutes:1});w.confirm();w.claim();assert.equal(w.finish('mem',900).entered,true);
 now+=60000;w.claim();w.finish('mem',null);const r = w.list().records[0];assert.equal(r.lastMatched,true);assert.equal(r.lastValue,900);assert.equal(r.lastSuccessAt,100);assert.equal(r.lastOutcome,'failed');assert.equal(r.changeCount,1);
});
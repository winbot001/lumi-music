'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {createPlanEngine,parsePlanControl,parseModelPlan,formatPlan}=require('../lib/agent-plan');
const {createWorkspaceReader,normalizeRelative,safeBrowserUrl}=require('../lib/agent-workspace');
const {localPlan,directGoal,buildTools}=require('../lib/agent-capabilities');
const call=(tool,args={})=>({tool,args});
test('explicit control and local multi-step natural commands',()=>{
 assert.deepEqual(parsePlanControl('计划：音量调到70%；现在音量是多少'),{kind:'propose',goal:'音量调到70%；现在音量是多少'});
 assert.deepEqual(localPlan('音量调到70%；现在音量是多少'),[call('player-action',{action:'volume-set',args:{volume:.7}}),call('player-query',{query:'volume'})]);
 assert.equal(directGoal('打开记事本'),'打开记事本');
 assert.equal(directGoal('不要打开记事本'),null);
 assert.equal(localPlan('执行 powershell'),null);
 assert.equal(parsePlanControl('不要确认计划'),null);
 assert.deepEqual(parseModelPlan('{"steps":[{"tool":"computer-status","args":{}}]}'),[call('computer-status')]);
 assert.equal(parseModelPlan('untrusted text'),null);
});
test('confirmation gates every step, sequential actual results, no replay',async()=>{
 let volume=0.6, calls=0;const engine=createPlanEngine({makeId:()=> 'abc',tools:[
 {name:'set',readOnly:false,validate:a=>({v:a.v}),describe:a=>'set '+a.v,run:async a=>{calls++;volume=a.v;return {status:'completed',message:'actual '+volume};}},
 {name:'read',readOnly:true,validate:()=>({}),describe:()=> 'read',run:async()=>{calls++;return {status:'completed',message:String(volume)};}}]});
 const p=engine.propose('set then read',[call('set',{v:.7}),call('read')]);
 assert.equal(p.ok,true);assert.equal(calls,0);assert.match(formatPlan(p.plan),/确认计划 abc/);
 assert.equal((await engine.confirm('wrong')).ok,false);
 const r=await engine.confirm('abc');assert.equal(r.ok,true);assert.equal(r.plan.receipts[1].message,'0.7');assert.equal(calls,2);
 assert.equal((await engine.confirm('abc')).ok,false);
});
test('unknown or invalid step invalidates last approval before any execution',async()=>{
 let calls=0;const e=createPlanEngine({makeId:()=> 'id',tools:[{name:'read',readOnly:true,validate:a=>a?.ok?{}:null,describe:()=> 'read',run:()=>{calls++;return {status:'completed',message:'ok'};}}]});
 assert.equal(e.propose('a',[call('read',{ok:true})]).ok,true);
 assert.equal(e.propose('b',[call('read',{ok:true}),call('shell')]).ok,false);
 assert.equal((await e.confirm('id')).ok,false);assert.equal(calls,0);
 assert.equal(e.propose('bad',[call('read')]).ok,false);
});
test('only read-only explicit retry, uncertainty stops all later steps',async()=>{
 let reads=0,writes=0,after=0;
 const tools=[
 {name:'read',readOnly:true,validate:()=>({}),describe:()=> 'r',run:()=>++reads===1?{status:'failed',retryable:true}:{status:'completed',message:'ok'}},
 {name:'write',readOnly:false,validate:()=>({}),describe:()=> 'w',run:()=>{writes++;return {status:'dispatched',retryable:true,message:'uncertain'};}},
 {name:'after',readOnly:true,validate:()=>({}),describe:()=> 'x',run:()=>{after++;return {status:'completed'};}}];
 const e=createPlanEngine({makeId:()=> 'id',tools});
 e.propose('task',[call('read'),call('write'),call('after')]);const r=await e.confirm('id');
 assert.equal(r.plan.state,'stopped');assert.equal(reads,2);assert.equal(writes,1);assert.equal(after,0);assert.equal(r.plan.receipts.length,2);
});
test('expires and cancels safely',async()=>{
 let now=1,calls=0;const e=createPlanEngine({makeId:()=> 'id',now:()=>now,ttlMs:10,tools:[{name:'read',readOnly:true,validate:()=>({}),describe:()=> 'r',run:()=>{calls++;return {status:'completed'};}}]});
 e.propose('x',[call('read')]);now=11;assert.equal((await e.confirm()).reason,'expired');assert.equal(calls,0);
 e.propose('x',[call('read')]);assert.equal(e.cancel().ok,true);assert.equal((await e.confirm()).ok,false);
 e.propose('x',[call('read')]);const c=new AbortController();c.abort();assert.equal((await e.confirm(null,{signal:c.signal})).ok,false);assert.equal(calls,0);
});
test('workspace scope rejects traversal, sensitive paths, links and oversized files',()=>{
 const base=fs.mkdtempSync(path.join(os.tmpdir(),'lumi-agent-qa-'));const root=path.join(base,'root'),outside=path.join(base,'outside');fs.mkdirSync(root);fs.mkdirSync(outside);
 try{
 fs.writeFileSync(path.join(root,'note.txt'),'demo text');fs.writeFileSync(path.join(root,'.env'),'secret');fs.writeFileSync(path.join(root,'large.txt'),'a'.repeat(12001));fs.writeFileSync(path.join(outside,'other.txt'),'not allowed');
 fs.symlinkSync(outside,path.join(root,'jump'),process.platform==='win32'?'junction':'dir');
 const w=createWorkspaceReader();assert.equal(w.read('note.txt').ok,false);assert.equal(w.grant(root),true);
 assert.equal(w.read('note.txt').text,'demo text');assert.equal(w.read('../outside/other.txt').ok,false);
 assert.equal(w.read('jump/other.txt').ok,false);assert.equal(w.read('.env').ok,false);assert.equal(w.read('large.txt').ok,false);
 assert.equal(w.read(path.join(outside,'other.txt')).ok,false);assert.equal(w.list().items.some(x=>['.env','jump'].includes(x.name)),false);
 w.revoke();assert.equal(w.list().ok,false);assert.equal(normalizeRelative('foo/../bar'),null);assert.equal(normalizeRelative('NUL.txt'),null);
 }finally{const actual=path.resolve(base);assert.equal(path.dirname(actual),path.resolve(os.tmpdir()));assert.ok(path.basename(actual).startsWith('lumi-agent-qa-'));fs.rmSync(actual,{recursive:true,force:true});}
});
test('browser exact user URL and fixed application allowlist, no shell or model-generated URL',async()=>{
 let opened=0;const w=createWorkspaceReader(),tools=buildTools({workspace:w,playerRead:async()=>({}),playerAction:async()=>({}),computerStatus:async()=> 'system',openBrowser:async()=>{opened++;},openApp:async()=>{opened++;}});
 const e=createPlanEngine({makeId:()=> 'id',tools});
 assert.equal(safeBrowserUrl('file:///C:/a.txt'),null);
 assert.equal(safeBrowserUrl('https://127.0.0.1/'),null);
 assert.equal(safeBrowserUrl('https://u:p@example.com'),null);
 assert.equal(e.propose('浏览网页',[call('browser-open',{url:'https://example.com/'})],{source:'model'}).ok,false);
 assert.equal(e.propose('打开网址 https://example.com/',[call('browser-open',{url:'https://example.com/'})]).ok,true);assert.equal(opened,0);
 const r=await e.confirm('id');assert.equal(opened,1);assert.equal(r.plan.receipts[0].status,'dispatched');assert.equal(r.ok,false);
 assert.equal(e.propose('打开程序',[call('app-open',{app:'cmd.exe'})]).ok,false);
 assert.equal(e.propose('音量',[call('player-action',{action:'volume-set',args:{volume:4}})]).ok,false);
});

test('resume after read failure requires new approval and never repeats completed side effects',async()=>{
 let writes=0,reads=0;let id=0;
 const e=createPlanEngine({makeId:()=>String(++id),tools:[
 {name:'write',readOnly:false,validate:()=>({}),describe:()=> 'write',run:()=>{writes++;return {status:'completed'};}},
 {name:'read',readOnly:true,validate:()=>({}),describe:()=> 'read',run:()=>++reads===1?{status:'failed'}:{status:'completed'}},
 ]});
 e.propose('work',[call('write'),call('read')]);const stop=await e.confirm();assert.equal(stop.plan.state,'stopped');assert.equal(writes,1);
 const resume=e.resume();assert.equal(resume.ok,true);assert.equal(resume.plan.steps.length,1);assert.equal(reads,1);
 assert.equal((await e.confirm(resume.plan.id)).ok,true);assert.equal(writes,1);assert.equal(reads,2);
 const unsafe=createPlanEngine({makeId:()=> 'u',tools:[{name:'write',readOnly:false,validate:()=>({}),describe:()=> 'write',run:()=>({status:'dispatched'})}]});
 unsafe.propose('x',[call('write')]);await unsafe.confirm();assert.equal(unsafe.resume().reason,'unsafe-to-replay');
});

test('normal conversation requests are routed to a plan with no keyword boilerplate',()=>{
 const goal='帮我先把音量调整到45%，然后现在音量是多少，最后查看电脑状态';
 assert.equal(directGoal(goal),goal);
 assert.deepEqual(localPlan(goal),[call('player-action',{action:'volume-set',args:{volume:.45}}),call('player-query',{query:'volume'}),call('computer-status')]);
 assert.equal(directGoal('请不要打开记事本'),null);
 assert.equal(directGoal('如何打开记事本'),null);
 assert.equal(directGoal('我想知道先打开记事本再做什么'),null);
 assert.equal(directGoal('帮我读取文件 note.txt'),'帮我读取文件 note.txt');
 assert.deepEqual(localPlan('帮我搜索工作目录：然后'),[call('file-search',{query:'然后'})]);
});
test('failed durable checkpoint blocks startup and stops before subsequent side effect',async()=>{
 let calls=0,allowed=false;let n=0;
 const tool={name:'write',readOnly:false,validate:()=>({}),describe:()=> 'write',run:()=>{calls++;return {status:'completed',message:'verified'};}};
 const e=createPlanEngine({makeId:()=>String(++n),tools:[tool],checkpoint:()=>allowed&&calls===0});
 e.propose('work',[call('write'),call('write')]);let r=await e.confirm();assert.equal(calls,0);assert.equal(r.plan.checkpointFailed,true);assert.equal(r.plan.state,'stopped');
 allowed=true;e.propose('work',[call('write'),call('write')]);r=await e.confirm();assert.equal(calls,1);assert.equal(r.plan.receipts[0].status,'completed');assert.equal(r.plan.state,'stopped');assert.equal(r.plan.canResume,false);assert.match(formatPlan(r.plan),/无法保存/);
});
test('authorization revoked during a previous step is rechecked before next tool',async()=>{
 let authorized=true,calls=0;
 const e=createPlanEngine({makeId:()=> 'id',tools:[
 {name:'first',readOnly:true,validate:()=>({}),describe:()=> 'first',run:async()=>{authorized=false;return {status:'completed'};}},
 {name:'second',validate:()=>({}),describe:()=> 'second',preflight:()=>({ok:authorized}),run:()=>{calls++;return {status:'completed'};}}]});
 e.propose('work',[call('first'),call('second')]);const r=await e.confirm();
 assert.equal(calls,0);assert.equal(r.plan.receipts[0].status,'completed');assert.equal(r.plan.receipts[1].status,'blocked');assert.match(formatPlan(r.plan),/之前确认完成/);
});
test('cancel during a verified action retains its receipt and prevents remaining steps',async()=>{
 const ctrl=new AbortController();let calls=0;
 const e=createPlanEngine({makeId:()=> 'id',tools:[{name:'write',validate:()=>({}),describe:()=> 'write',run:()=>{calls++;ctrl.abort();return {status:'completed',message:'read-back verified'};}}]});
 e.propose('work',[call('write'),call('write')]);const r=await e.confirm(null,{signal:ctrl.signal});assert.equal(calls,1);assert.equal(r.plan.state,'cancelled');assert.equal(r.plan.receipts[0].status,'completed');assert.match(formatPlan(r.plan),/未撤销/);
});
test('natural language summary is staged rather than treated as arbitrary model command',()=>{
 const {parseWorkflow}=require('../lib/agent-workflow');
 assert.deepEqual(parseWorkflow('帮我把文件 notes.md 总结成摘要，保存为 summary.md'),{kind:'start-file',source:'notes.md',relative:'summary.md'});
 assert.deepEqual(parseWorkflow('请把网页 https://example.com/ 总结一下，然后保存到 brief.md'),{kind:'start',url:'https://example.com/',relative:'brief.md'});
 assert.equal(parseWorkflow('不要把笔记.md 总结成摘要，保存为 summary.md'),null);
});

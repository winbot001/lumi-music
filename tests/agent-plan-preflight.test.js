'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {createPlanEngine,formatPlan}=require('../lib/agent-plan');
const {buildTools}=require('../lib/agent-capabilities');
const call=(tool,args={})=>({tool,args});
const tool=(name,run,preflight)=>({name,validate:a=>a,describe:()=>name,run,preflight});
test('later missing authority blocks all earlier steps without an execution attempt',async()=>{
 const events=[];let actions=0;
 const e=createPlanEngine({makeId:()=> 'qa',observe:event=>events.push(event.type),tools:[tool('action',()=>{actions++;return {status:'completed'}}),tool('read',()=>{actions++;return {status:'completed'}},()=>({ok:false,message:'grant expired'}))]});
 const p=e.propose('test',[call('action'),call('read')]);assert.equal(p.ok,true);
 const r=await e.confirm('qa');assert.equal(actions,0);assert.equal(r.plan.state,'stopped');assert.deepEqual(r.plan.receipts.map(x=>[x.index,x.status,x.attempts]),[[1,'blocked',0]]);
 assert.deepEqual(events,['preflight-blocked','plan-finish']);assert.match(formatPlan(r.plan),/任何步骤均未执行/);assert.equal(e.resume().ok,false);
});
test('preflight succeeds before any run, exceptions fail closed',async()=>{
 const events=[];const make=(name,check)=>tool(name,()=>{events.push('run-'+name);return {status:'completed'}},()=>{events.push('check-'+name);return check()});
 const e=createPlanEngine({makeId:()=> 'qa',tools:[make('first',()=>({ok:true})),make('second',()=>({ok:true}))]});
 e.propose('test',[call('first'),call('second')]);assert.equal((await e.confirm('qa')).ok,true);assert.deepEqual(events,['check-first','check-second','check-first','run-first','check-second','run-second']);
 const bad=createPlanEngine({makeId:()=> 'qa',tools:[make('first',()=>{throw Error('internal')})]});bad.propose('test',[call('first')]);assert.equal((await bad.confirm('qa')).plan.receipts[0].attempts,0);
});
test('capability preflight recognizes revoked scope and stale selection without doing I/O',()=>{
 let scope='fixture',selected={relative:'note.txt'},link={url:'https://example.com/x',source:'https://example.com'},window={id:'fixture',name:'Fixture'};
 const tools=buildTools({workspace:{scope:()=>scope},readSession:{searchPick:()=>selected,link:()=>link},matchWindow:()=>window});
 const check=(name,args)=>tools.find(t=>t.name===name).preflight(args).ok;
 assert.equal(check('file-follow',{scope,relative:'note.txt'}),true);selected=null;assert.equal(check('file-follow',{scope,relative:'note.txt'}),false);
 assert.equal(check('file-read',{scope}),true);scope='revoked';assert.equal(check('file-read',{scope:'fixture'}),false);
 assert.equal(check('web-follow',link),true);link=null;assert.equal(check('web-follow',{url:'https://example.com/x'}),false);
 assert.equal(check('window-focus',{id:'fixture',title:'Fixture'}),true);window=null;assert.equal(check('window-controls',{id:'fixture',title:'Fixture'}),false);
});
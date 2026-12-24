'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {createPlanEngine,parsePlanControl,formatPlan}=require('../lib/agent-plan');
const call=(tool,args={})=>({tool,args});
const make=()=>{let id=0,time=1000,runs=[];const e=createPlanEngine({now:()=>time,makeId:()=>String(++id),tools:[{name:'first',validate:a=>a,describe:()=> 'first',run:a=>{runs.push(a);return {status:'completed'};}},{name:'second',validate:a=>a,describe:()=> 'second',run:a=>{runs.push(a);return {status:'completed'};}}]});return {e,runs,advance:()=>time+=300001}};
test('remove step is a new approval, preserves exact original arguments and expiry',async()=>{
 const {e,runs}=make(),p=e.propose('ordinary',[call('first',{volume:45}),call('second',{scope:'fixture',token:'fixed'})]).plan;
 assert.equal(p.canRemoveStep,true);const r=e.removeStep(p.id,0);assert.equal(r.ok,true);assert.notEqual(r.plan.id,p.id);assert.equal(r.plan.expiresAt,p.expiresAt);
 assert.deepEqual(r.plan.steps,[p.steps[1]]);assert.equal(r.plan.canRemoveStep,false);assert.equal(runs.length,0);assert.equal((await e.confirm(p.id)).ok,false);
 assert.equal((await e.confirm(r.plan.id)).ok,true);assert.deepEqual(runs,[{scope:'fixture',token:'fixed'}]);
});
test('no removing sole step or workflow/recovery steps, expired or stale id',()=>{
 const {e,advance}=make();let p=e.propose('workflow',[call('first'),call('second')],{source:'workflow-read'}).plan;
 assert.equal(p.canRemoveStep,false);assert.equal(e.removeStep(p.id,0).ok,false);
 p=e.propose('single',[call('first')]).plan;assert.equal(e.removeStep(p.id,0).ok,false);
 p=e.propose('ordinary',[call('first'),call('second')]).plan;assert.equal(e.removeStep('old',0).ok,false);assert.equal(e.removeStep(p.id,2).ok,false);
 advance();assert.equal(e.removeStep(p.id,0).reason,'expired');assert.equal(e.status().state,'expired');
});
test('explicit revision command is bound to the preview id',()=>{
 assert.deepEqual(parsePlanControl('移除计划 abcd1234 第 2 步'),{kind:'remove-step',id:'abcd1234',index:1});
 assert.equal(parsePlanControl('不要移除计划 abcd1234 第 2 步'),null);assert.equal(parsePlanControl('移除计划 第 2 步'),null);
});
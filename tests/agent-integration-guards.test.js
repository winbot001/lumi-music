'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {parsePlanControl,createPlanEngine}=require('../lib/agent-plan');
const {converse,parseIntent,ACTIONS}=require('../lib/pet-companion');
test('exact percent request is local, with no model call or over-range clamping',async()=>{
 let calls=0;const result=await converse('帮我把音量调整到55%',{}, {router:{complete:async()=>{calls++;throw Error('unexpected model');}}});
 assert.equal(result.action,ACTIONS.VOLUME_SET);assert.equal(result.args.volume,.55);assert.equal(result.source,'local');assert.equal(calls,0);
 for(const input of ['不要把音量调到55%','音量调到101%','如果音量调到55%','把音量调到55%？','我想知道音量调到55%怎样'])assert.notEqual(parseIntent(input).action,ACTIONS.VOLUME_SET,input);
});
test('query can bind original current plan id and expired preview is no longer shown pending',async()=>{
 assert.deepEqual(parsePlanControl('查看计划 abc123'),{kind:'status',id:'abc123'});
 assert.deepEqual(parsePlanControl('查看计划'),{kind:'status'});
 let now=100;
 const e=createPlanEngine({now:()=>now,ttlMs:10,makeId:()=> 'id',tools:[{name:'read',readOnly:true,validate:()=>({}),describe:()=> 'read',run:()=>({status:'completed'})}]});
 e.propose('test',[{tool:'read',args:{}}]);assert.equal(e.status().state,'awaiting-confirmation');now=111;assert.equal(e.status().state,'expired');assert.equal((await e.confirm('id')).reason,'expired');
});
test('safe resume only if every remaining step is read-only; blocked later side effect cannot be carried forward',async()=>{
 let writes=0;
 const e=createPlanEngine({makeId:()=> 'id',tools:[
 {name:'read',readOnly:true,validate:()=>({}),describe:()=> 'read',run:()=>({status:'failed'})},
 {name:'write',readOnly:false,validate:()=>({}),describe:()=> 'write',run:()=>{writes++;return {status:'completed'};}}]});
 e.propose('test',[{tool:'read',args:{}},{tool:'write',args:{}}]);const r=await e.confirm('id');assert.equal(r.plan.state,'stopped');assert.equal(r.plan.canResume,false);assert.equal(e.resume().reason,'unsafe-to-replay');assert.equal(writes,0);
});

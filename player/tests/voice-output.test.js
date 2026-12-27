'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {createVoiceOutput}=require('../renderer/voice-output');
function fixture(){
 let allowed=true,opts=[],states=[],cancels=0,id=0,timers=new Map();
 const control=createVoiceOutput({canSpeak:()=>allowed,adapter:{speak:(t,v,callbacks)=>opts.push({t,v,callbacks}),cancel:()=>cancels++},notify:e=>states.push(e),setTimer:(fn,ms)=>{const key=++id;timers.set(key,{fn,ms});return key;},clearTimer:k=>timers.delete(k)});
 return {control,opts,states,timers,block:()=>allowed=false,cancels:()=>cancels,fire:()=>{const cb=[...timers.values()][0];cb?.fn();}};
}
test('voice output reports queued/speaking/idle, stops explicitly and rejects stale callbacks',()=>{
 const f=fixture(),v={localService:true};
 assert.equal(f.control.start('fixture A',v),true);assert.equal(f.control.status(),'queued');
 const old=f.opts[0].callbacks;old.start();assert.equal(f.control.status(),'speaking');
 assert.equal(f.control.stop('explicit-stop'),true);assert.equal(f.control.status(),'idle');assert.equal(f.cancels(),1);
 f.control.start('fixture B',v);const next=f.opts[1].callbacks;next.start();old.end();old.error();old.start();assert.equal(f.control.status(),'speaking');
 next.end();assert.equal(f.control.status(),'idle');assert.equal(f.timers.size,0);
 assert.deepEqual(f.states.map(s=>s.state),['queued','speaking','idle','queued','speaking','idle']);
});
test('new reply replaces old one, suppression blocks both queue and late start',()=>{
 const f=fixture(),v={localService:true};f.control.start('A',v);f.control.start('B',v);
 assert.equal(f.cancels(),1);f.block();f.opts[1].callbacks.start();assert.equal(f.control.status(),'idle');assert.equal(f.cancels(),2);
 assert.equal(f.control.start('C',v),false);assert.equal(f.opts.length,2);
});
test('start and speaking timeouts clear active state and never invoke real audio',()=>{
 const f=fixture(),v={localService:true};f.control.start('A',v);assert.equal([...f.timers.values()][0].ms,5000);f.fire();assert.equal(f.states.at(-1).reason,'start-timeout');assert.equal(f.control.status(),'idle');
 f.control.start('B',v);f.opts[1].callbacks.start();assert.equal([...f.timers.values()][0].ms,30000);f.fire();assert.equal(f.states.at(-1).reason,'speech-timeout');assert.equal(f.cancels(),2);assert.equal(f.timers.size,0);
});
test('adapter exceptions leave no active animation; invalid request is rejected',()=>{
 const states=[];const c=createVoiceOutput({adapter:{speak:()=>{throw Error('synthetic')},cancel:()=>{}},notify:s=>states.push(s)});
 assert.equal(c.start('',{}),false);assert.equal(c.start('fixture',null),false);assert.equal(c.start('fixture',{}),false);assert.equal(c.status(),'idle');assert.equal(states.at(-1).reason,'error');
});
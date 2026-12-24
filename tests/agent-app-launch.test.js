'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {cleanSnapshot,verifiedWindow,launchVerifiedApp}=require('../lib/agent-app-launch');
const snap=(...windows)=>({ok:true,windows});
const win=(key,foreground=false)=>({key,foreground});
test('only new visible app window or transition to foreground confirms dispatch',()=>{
 assert.equal(verifiedWindow([win('1:4')],[win('1:4')]),false);
 assert.equal(verifiedWindow([win('1:4')],[win('1:4',true)]),true);
 assert.equal(verifiedWindow([win('1:4',true)],[win('1:4',true)]),false);
 assert.equal(verifiedWindow([win('1:4')],[win('2:5')]),true);
 assert.equal(cleanSnapshot(snap(win('invalid'))),null);
});
test('app launch can continue only after independent verified observation',async()=>{
 let calls=0,probes=0;
 const r=await launchVerifiedApp('notepad',{probe:async()=>++probes===1?snap():snap(win('3:8',true)),launch:async()=>calls++,wait:async()=>{}});
 assert.equal(r.status,'completed');assert.equal(calls,1);
 const unknown=await launchVerifiedApp('calculator',{probe:async()=>snap(win('3:8')),launch:async()=>calls++,wait:async()=>{}});
 assert.equal(unknown.status,'dispatched');assert.equal(calls,2);
 const denied=await launchVerifiedApp('cmd.exe',{probe:async()=>{throw Error('no');},launch:async()=>calls++});
 assert.equal(denied.status,'cancelled');assert.equal(calls,2);
});
test('missing baseline and cancellation after launch never claim success',async()=>{
 const ctrl=new AbortController();let calls=0;
 const r=await launchVerifiedApp('notepad',{signal:ctrl.signal,probe:async()=>snap(),launch:async()=>{calls++;ctrl.abort();}});
 assert.equal(r.status,'dispatched');assert.equal(calls,1);
 const noBaseline=await launchVerifiedApp('calculator',{probe:async()=>null,launch:async()=>calls++,wait:async()=>{}});
 assert.equal(noBaseline.status,'dispatched');assert.equal(calls,2);
});

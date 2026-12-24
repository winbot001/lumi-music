'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {createCheckboxAction,createWindowAdapter,safeCheckboxName,validCheckbox}=require('../lib/agent-window-tools');
const owner={};
const identity={windowPid:123,processStamp:'638000000000000000'};
const box={kind:'CheckBox',name:'Word wrap',controlId:'42,8',enabled:true,toggleable:true,checked:false};
const ticket=()=>({owner,id:'window:1234:0',windowName:'Test',controls:[{...box}],expiresAt:30000,...identity});
const payload={id:'window:1234:0',controlId:'42,8',desired:true};
function setup({approved=true,run,now=()=>100}={}){
 let cache=ticket(),calls=0,consents=0;
 const action=createCheckboxAction({getCache:()=>cache,clearCache:c=>{if(cache===c)cache=null;},ownerAllowed:o=>o===owner,now,confirm:async(...args)=>{consents++;return typeof approved==='function'?approved(...args):approved;},run:async(...args)=>{calls++;return run?run(...args):{ok:true,reason:'checkbox-state-confirmed',checked:true};}});
 return {action,getCache:()=>cache,setCache:c=>cache=c,calls:()=>calls,consents:()=>consents};
}
test('only positively listed binary display controls with exact identity are actionable',()=>{
 for(const v of ['Send private data','Disable security','Delete files','Auto save','Word wrap and send data',' word wrap'])assert.equal(safeCheckboxName(v),false);
 assert.equal(safeCheckboxName('Word wrap'),true);assert.equal(safeCheckboxName('显示行号'),true);
 assert.equal(validCheckbox({...identity,controlId:'42,8',name:'Word wrap',expected:false,desired:true}),true);
 assert.equal(validCheckbox({...identity,controlId:'42,8',name:'Word wrap',expected:'false',desired:true}),false);
});
test('checkbox consent is bound to exact owner, control and target, consumed once',async()=>{
 const f=setup({run:(o,id,d)=>{assert.equal(o,owner);assert.equal(id,payload.id);assert.deepEqual(d,{controlId:box.controlId,name:box.name,expected:false,desired:true,...identity});return {ok:true,reason:'checkbox-state-confirmed',checked:true};}});
 assert.equal((await f.action.execute({},payload)).ok,false);
 assert.equal((await f.action.execute(owner,{...payload,desired:'on'})).ok,false);
 assert.equal((await f.action.execute(owner,{...payload,controlId:'bogus'})).ok,false);
 assert.equal(f.consents(),0);
 assert.equal((await f.action.execute(owner,payload)).ok,true);assert.equal(f.calls(),1);assert.equal(f.getCache(),null);
 assert.equal((await f.action.execute(owner,payload)).ok,false);assert.equal(f.calls(),1);
});
test('denial, expiry, incomplete tree, ambiguity and changed cache fail closed',async()=>{
 for(const mutate of [c=>({...c,incomplete:true}),c=>({...c,expiresAt:100}),c=>({...c,processStamp:'invalid'}),c=>({...c,controls:[...c.controls,{...box,controlId:'43,8',name:'WORD WRAP'}]})]){
  const f=setup();f.setCache(mutate(ticket()));assert.equal((await f.action.execute(owner,payload)).ok,false);assert.equal(f.calls(),0);
 }
 const denied=setup({approved:false});assert.equal((await denied.action.execute(owner,payload)).ok,false);assert.equal(denied.calls(),0);assert.equal(denied.getCache(),null);
 let release;const f=setup({approved:()=>new Promise(resolve=>release=resolve)});
 const pending=f.action.execute(owner,payload);assert.equal(f.action.busy(),true);assert.equal((await f.action.execute(owner,payload)).ok,false);f.setCache(ticket());release(true);assert.equal((await pending).ok,false);assert.equal(f.calls(),0);
});
test('adapter and authorization gate refuse unconfirmed state and filter unknown checkbox metadata',async()=>{
 let response={ok:true,reason:'checkbox-state-confirmed',checked:false};
 const a=createWindowAdapter({resolveSelection:async()=>({id:'window:1234:0',rawName:'Fixture'}),invoke:async()=>response});
 const detail={...identity,controlId:box.controlId,name:box.name,expected:false,desired:true};
 assert.equal((await a.run('set-checkbox',owner,'window:1234:0',undefined,detail)).ok,false);
 response={ok:true,reason:'checkbox-state-confirmed',checked:true};
 assert.equal((await a.run('set-checkbox',owner,'window:1234:0',undefined,detail)).ok,true);
 response={ok:true,reason:'controls-read',...identity,controls:[box,{...box,name:'Delete files',controlId:'8,9'}]};
 const r=await a.run('inspect',owner,'window:1234:0');assert.equal(r.controls[0].toggleable,true);assert.equal(r.controls[1].toggleable,undefined);
 const f=setup({run:async()=>({ok:true,reason:'checkbox-state-confirmed',checked:false})});assert.equal((await f.action.execute(owner,payload)).ok,false);
});

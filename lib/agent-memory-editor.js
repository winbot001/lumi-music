'use strict';
const crypto=require('node:crypto');
function createMemoryEditor({getMemory,getOwner,canSave=()=>true,now=Date.now,makeId=()=>crypto.randomUUID(),ttlMs=300000}){
 let pending=null,timer=null;
 const ownerOk=owner=>!!owner&&owner===getOwner()&&!owner.isDestroyed?.();
 function clear(){pending=null;clearTimeout(timer);timer=null;}
 function cancel(owner){if(!ownerOk(owner))return {ok:false,reason:'unauthorized'};clear();return {ok:true};}
 function begin(owner,payload){
  if(!ownerOk(owner))return {ok:false,reason:'unauthorized'};
  clear();
  const m=getMemory(),snapshot=m?.list(),entry=snapshot?.entries?.find(e=>e.id===payload?.id);
  if(!snapshot?.ok||!entry||typeof payload?.expectedText!=='string'||entry.text!==payload.expectedText)return {ok:false,reason:'memory-changed'};
  const id=String(makeId()),expiresAt=now()+ttlMs;pending={id,owner,entryId:entry.id,expectedText:entry.text,expiresAt};
  timer=setTimeout(clear,ttlMs);timer.unref?.();
  return {ok:true,id,entry:{...entry},expiresAt};
 }
 function save(owner,payload){
  if(!ownerOk(owner))return {ok:false,reason:'unauthorized'};
  const p=pending;if(!p||p.owner!==owner||p.id!==payload?.id||now()>=p.expiresAt){if(p&&now()>=p.expiresAt)clear();return {ok:false,reason:'expired'};}
  if(!canSave())return {ok:false,reason:'busy'};
  const result=getMemory()?.replace(p.entryId,p.expectedText,payload.text)||{ok:false,reason:'unavailable'};
  if(result.ok||['memory-changed','unreadable','unavailable'].includes(result.reason))clear();
  return result;
 }
 return {begin,save,cancel,clear};
}
module.exports={createMemoryEditor};

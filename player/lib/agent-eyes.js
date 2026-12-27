'use strict';
function makeEyeGate({getOwner,getSources,now=Date.now,disabled=()=>false}={}){
 if(typeof getOwner!=='function'||typeof getSources!=='function')throw new TypeError('owner and window source adapter required');
 let listed=null,grant=null,generation=0;
 function ownerAllowed(owner){return !!owner&&owner===getOwner()&&!owner.isDestroyed?.();}
 function revoke(){generation++;listed=null;grant=null;}
 const nameOf=s=>String(s.name).replace(/[\u0000-\u001f\u007f]/g,' ').slice(0,180);
 async function list(owner){
   if(disabled()||!ownerAllowed(owner))return {ok:false,reason:'unavailable',windows:[]};
   try{
     const epoch=++generation;listed=null;grant=null;
     const sources=await getSources();
     if(epoch!==generation||!ownerAllowed(owner))return {ok:false,reason:'unavailable',windows:[]};
     const items=sources.filter(s=>typeof s.id==='string'&&s.id.startsWith('window:')&&typeof s.name==='string'&&s.name.trim()&&s.name.length<=1000).slice(0,40).map(s=>({id:s.id,name:nameOf(s),rawName:s.name}));
     listed={owner,items,expiresAt:now()+60000};
     return {ok:true,windows:items.map(({id,name})=>({id,name}))};
   }catch{return {ok:false,reason:'window-list-unavailable',windows:[]};}
 }
 function authorize(owner,id){
   if(disabled()||!ownerAllowed(owner)||!listed||listed.owner!==owner||now()>=listed.expiresAt)return {ok:false,reason:'no-fresh-selection'};
   const source=listed.items.find(s=>s.id===id);
   if(!source||listed.items.filter(i=>i.name===source.name).length!==1)return {ok:false,reason:'invalid-or-ambiguous-selection'};
   grant={owner,source:{...source},expiresAt:now()+8000,generation:++generation};
   return {ok:true,name:source.name};
 }
 function match(owner,title){
   if(disabled()||!ownerAllowed(owner)||!listed||listed.owner!==owner||now()>=listed.expiresAt)return null;
   const items=listed.items.filter(s=>s.name===title);return items.length===1?{id:items[0].id,name:items[0].name}:null;
 }
 async function resolveSelection(owner,id){
   if(disabled()||!ownerAllowed(owner)||!listed||listed.owner!==owner||now()>=listed.expiresAt)return null;
   const selected=listed.items.find(s=>s.id===id),epoch=generation;
   if(!selected||listed.items.filter(s=>s.name===selected.name).length!==1)return null;
   try{
     const sources=await getSources();
     if(epoch!==generation||!ownerAllowed(owner)||!listed||now()>=listed.expiresAt)return null;
     const current=sources.find(s=>s.id===selected.id&&s.name===selected.rawName);
     return current?{id:selected.id,name:selected.name,rawName:selected.rawName}:null;
   }catch{return null;}
 }
 function allowDisplay(owner){return !disabled()&&ownerAllowed(owner)&&!!grant&&grant.owner===owner&&now()<grant.expiresAt;}
 async function consume(request){
   const ticket=grant;grant=null;
   if(disabled()||!ticket||!ownerAllowed(ticket.owner)||now()>=ticket.expiresAt||request?.frame!==ticket.owner.mainFrame||request.videoRequested!==true||request.audioRequested!==false||request.userGesture!==true)return null;
   try{
     const sources=await getSources();
     if(ticket.generation!==generation||!ownerAllowed(ticket.owner)||now()>=ticket.expiresAt)return null;
     return sources.find(s=>s.id===ticket.source.id&&s.name===ticket.source.rawName)||null;
   }catch{return null;}
 }
 return Object.freeze({list,authorize,match,resolveSelection,allowDisplay,consume,revoke});
}
module.exports={makeEyeGate};

'use strict';
// Deliberately narrow, in-memory-only shelf. It holds no confirmation token, file
// path, URL, selected window, credentials or user text. Return a fresh proposal.
const QUERIES=new Set(['current','next','queue-count','progress','volume','mode']);
const ttl=30*60*1000;
const idOk=id=>typeof id==='string'&&/^[a-z0-9-]{1,40}$/i.test(id);
function safeCall(step){
 if(step?.tool==='player-query'&&QUERIES.has(step.args?.query))return {tool:'player-query',args:{query:step.args.query}};
 if(step?.tool==='computer-status')return {tool:'computer-status',args:{}};
 if(step?.tool==='ensure-volume'&&Number.isInteger(step.args?.percent)&&step.args.percent>=0&&step.args.percent<=100)return {tool:'ensure-volume',args:{percent:step.args.percent}};
 const a=step?.args;
 if(step?.tool==='player-action'&&a?.action==='volume-set'&&Number.isFinite(a.args?.volume)&&a.args.volume>=0&&a.args.volume<=1)return {tool:'player-action',args:{action:'volume-set',args:{volume:a.args.volume}}};
 return null;
}
function createChatTaskShelf({now=Date.now,limit=30}={}){
 const drafts=new Map();
 function discard(id){return drafts.delete(id);}
 function peek(id){const d=drafts.get(id);if(!d||now()>=d.expiresAt){drafts.delete(id);return null;}return JSON.parse(JSON.stringify(d));}
 function info(id){const d=peek(id);return d?{count:d.calls.length,kind:d.kind,expiresAt:d.expiresAt}:null;}
 function stash(id,plan){
  if(!idOk(id)||!plan||!Array.isArray(plan.steps)||!Array.isArray(plan.receipts))return false;
  let steps,kind;
  if(plan.state==='awaiting-confirmation'&&plan.receipts.length===0&&now()<plan.expiresAt){steps=plan.steps;kind='draft';}
  else if(plan.state==='stopped'&&plan.canResume===true&&!plan.checkpointFailed){
   const last=plan.receipts.at(-1);if(last?.status!=='failed'||!Number.isInteger(last.index)||last.index<0)return false;
   steps=plan.steps.slice(last.index);if(steps.some(s=>s.permission!=='read-only'))return false;kind='read-retry';
  }else return false;
  if(steps.length<1||steps.length>6)return false;
  const calls=steps.map(safeCall);if(calls.some(c=>!c))return false;
  for(const key of drafts.keys())peek(key);
  if(drafts.size>=limit&&!drafts.has(id))return false;
  drafts.set(id,{kind,calls,expiresAt:now()+ttl});return true;
 }
 return Object.freeze({stash,peek,info,discard,clear:()=>drafts.clear()});
}
module.exports={createChatTaskShelf,safeCall};

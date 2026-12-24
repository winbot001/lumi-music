'use strict';
const crypto=require('node:crypto');
const {safeBrowserUrl,normalizeRelative}=require('./agent-workspace');
function parseWorkflow(raw){
 if(typeof raw!=='string')return null;const t=raw.trim().replace(/^(?:(?:请(?:你)?|麻烦(?:你)?|帮我)\s*){1,3}/u,'');
 if(/^(?:不要|别|如果|假设|举例|如何|怎么|能否|是否)/u.test(t))return null;
 const m=t.match(/^(?:工作流[：:]\s*摘要网页|生成网页摘要文件[：:])\s*(https:\/\/[^\s]+)\s*(?:→|=>)\s*(.+)$/);
 if(m)return {kind:'start',url:m[1],relative:m[2].trim()};
 const f=t.match(/^工作流[：:]\s*摘要文件\s+(.+?)\s+(?:到|=>)\s+(.+)$/u);
 if(f)return {kind:'start-file',source:f[1].trim(),relative:f[2].trim()};
 const fileNatural=t.match(/^(?:(?:把|将)\s*(?:文件\s*)?|文件\s*)([^\s，；]+\.(?:txt|md))\s*(?:总结|整理|摘要)(?:一下|成摘要)?[，,；;\s]*(?:并|然后|再)?\s*(?:保存|写入)(?:到|为)\s*([^\s，；]+\.(?:txt|md))[。！!]?$/iu);
 if(fileNatural)return {kind:'start-file',source:fileNatural[1],relative:fileNatural[2]};
 const webNatural=t.match(/^(?:把|将)?(?:网页\s*)?(https:\/\/[^\s，；]+)\s+(?:总结|整理|摘要)(?:一下|成摘要)?[，,；;\s]*(?:并|然后|再)?\s*(?:保存|写入)(?:到|为)\s*([^\s，；]+\.(?:txt|md))[。！!]?$/iu);
 if(webNatural)return {kind:'start',url:webNatural[1],relative:webNatural[2]};
 if(t==='继续工作流')return {kind:'continue'};
 if(t==='查看工作流')return {kind:'status'};
 if(t==='取消工作流')return {kind:'cancel'};
 return null;
}
function validDraft(text){return typeof text==='string'&&text.trim()&&text.length<=800&&Buffer.byteLength(text,'utf8')<=4000&&!/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text);}
function createWorkflow({now=Date.now,makeId=()=>crypto.randomUUID().slice(0,8)}={}){
 let current=null;
 function status(){return current?{...current}:null;}
 function start(url,relative,scope){
  current=null;
  const safe=safeBrowserUrl(url),rel=normalizeRelative(relative);
  if(!safe||!rel||!/\.(?:txt|md)$/i.test(rel)||!scope)return {ok:false,reason:'invalid-url-or-workspace'};
  current={id:makeId(),sourceKind:'web',url:safe,relative:rel,scope,state:'prepare-read',planId:null,webToken:null,createdAt:now()};
  return {ok:true,workflow:status()};
 }
 function startFile(source,relative,scope){
  current=null;const from=normalizeRelative(source),to=normalizeRelative(relative);
  if(!scope||!from||!to||!/\.(?:txt|md)$/i.test(from)||!/\.(?:txt|md)$/i.test(to)||from.toLowerCase()===to.toLowerCase())return {ok:false,reason:'invalid-file-or-workspace'};
  current={id:makeId(),sourceKind:'file',source:from,relative:to,scope,state:'prepare-read',planId:null,webToken:null,createdAt:now()};return {ok:true,workflow:status()};
 }
 function matchesSource(data){return !!data?.token&&(current?.sourceKind==='file'?data.kind==='file'&&data.scope===current.scope&&data.relative===current.source:data.url===current?.url);}
 function readProposal(){
  if(!current||!['prepare-read','blocked-read'].includes(current.state))return null;
  if(current.sourceKind==='file')return {goal:'工作流读取文件 '+current.source+' 并准备摘要到 '+current.relative,steps:[{tool:'file-read',args:{relative:current.source}}]};
  return {goal:'工作流读取 '+current.url+'，后续将摘要保存为 '+current.relative,steps:[{tool:'web-read',args:{url:current.url}}]};
 }
 function bindRead(plan){
  if(!current||!plan?.id||!['prepare-read','blocked-read'].includes(current.state))return false;
  current={...current,state:'awaiting-read-confirmation',planId:plan.id};return true;
 }
 function observePlan(plan,web,scope){
  if(!current||!plan||plan.id!==current.planId)return null;
  if(current.scope!==scope){current={...current,state:'cancelled'};return status();}
  if(current.state==='awaiting-read-confirmation'){
   current={...current,state:plan.state==='completed'&&matchesSource(web)?'ready-analysis':'blocked-read',webToken:plan.state==='completed'&&matchesSource(web)?web.token:null};
  }else if(current.state==='awaiting-save-confirmation'){
   current={...current,state:plan.state==='completed'?'completed':'blocked-save'};
  }
  return status();
 }
 function canAnalyze(web,scope){
  return !!current&&current.state==='ready-analysis'&&current.scope===scope&&web?.token===current.webToken&&matchesSource(web);
 }
 function draftProposal(text,web,scope){
  if(!canAnalyze(web,scope)||!validDraft(text))return null;
  return {goal:'保存已生成的摘要草稿到 '+current.relative,steps:[{tool:'file-create',args:{relative:current.relative,content:text}}]};
 }
 function bindSave(plan,web,scope){
  if(!plan?.id||!canAnalyze(web,scope))return false;
  current={...current,state:'awaiting-save-confirmation',planId:plan.id};return true;
 }
 function cancel(){if(!current||current.state==='completed')return false;current={...current,state:'cancelled'};return true;}
 return Object.freeze({start,startFile,status,readProposal,bindRead,observePlan,canAnalyze,draftProposal,bindSave,cancel});
}
function formatWorkflow(w){
 if(!w)return '当前没有工作流。';
 const states={'prepare-read':'准备读取','awaiting-read-confirmation':'等待确认读取','blocked-read':'读取失败，未执行后续','ready-analysis':'文本读取已完成，等待你确认发送片段给模型','awaiting-save-confirmation':'草稿已生成，等待确认新建文件','blocked-save':'未确认保存；不会覆盖已有文件','completed':'网页读取、分析及新建文件已完成','cancelled':'已取消'};
 return '工作流 '+w.id+'：'+(w.sourceKind==='file'?w.source:w.url)+' → '+w.relative+'\n'+states[w.state]+(w.state==='ready-analysis'?'。输入「继续工作流」进入单次分析授权。':w.state==='blocked-read'?'。输入「继续工作流」可重新预览失败的只读阶段。':w.state==='awaiting-save-confirmation'?'。仅点击确认后才写入。':'。');
}
module.exports={parseWorkflow,createWorkflow,formatWorkflow,validDraft};

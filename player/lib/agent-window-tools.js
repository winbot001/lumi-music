'use strict';
const path=require('node:path');
const {spawn}=require('node:child_process');
const MAX_OUTPUT=32768;
const MODES=new Set(['focus','inspect','select-tab','set-checkbox']);
// Positive list only: general checkbox activation is not supported.
const SAFE_CHECKBOX_NAMES=new Set(['word wrap','auto wrap','show line numbers','show whitespace','show status bar','show gridlines','自动换行','显示行号','显示空白字符','显示状态栏','显示网格线']);
const safeCheckboxName=name=>typeof name==='string'&&SAFE_CHECKBOX_NAMES.has(name.toLowerCase());
const validIdentity=d=>Number.isSafeInteger(d?.windowPid)&&d.windowPid>0&&typeof d.processStamp==='string'&&/^\d{15,20}$/.test(d.processStamp);
function validCheckbox(detail){return validTab(detail)&&safeCheckboxName(detail.name)&&validIdentity(detail)&&typeof detail.expected==='boolean'&&typeof detail.desired==='boolean';}
const KINDS=new Set(['Button','MenuItem','TabItem','CheckBox','RadioButton','ComboBox','ToolBar']);
function parseHandle(id){
 const m=typeof id==='string'&&id.match(/^window:(\d{1,16}):\d+$/);
 if(!m)return null;const n=Number(m[1]);return Number.isSafeInteger(n)&&n>0?String(n):null;
}
function validTab(detail){return detail&&typeof detail.controlId==='string'&&detail.controlId.length<=200&&/^-?\d+(,-?\d+){0,20}$/.test(detail.controlId)&&typeof detail.name==='string'&&detail.name.trim()&&detail.name.length<=120&&!/[\u0000-\u001f\u007f]/.test(detail.name);}
function sanitized(result){
 if(!result||typeof result.ok!=='boolean'||typeof result.reason!=='string')return {ok:false,reason:'invalid-response',controls:[]};
 const d=result.diagnostics,diagnostics=d&&typeof d==='object'?{visited:Math.max(0,Math.min(160,Number(d.visited)||0)),readErrors:Math.max(0,Math.min(160,Number(d.readErrors)||0)),walkErrors:Math.max(0,Math.min(160,Number(d.walkErrors)||0)),truncated:!!d.truncated}:null;
 return {ok:result.ok,reason:result.reason.slice(0,80),...(diagnostics?{diagnostics}:{}),...(validIdentity(result)?{windowPid:result.windowPid,processStamp:result.processStamp}:{}),...(typeof result.checked==='boolean'?{checked:result.checked}:{}),controls:Array.isArray(result.controls)?result.controls.filter(c=>KINDS.has(c?.kind)&&typeof c.name==='string').slice(0,40).map(c=>({kind:c.kind,name:c.name.replace(/[\u0000-\u001f\u007f]/g,' ').slice(0,120),enabled:!!c.enabled,...(c.kind==='TabItem'&&c.selectable===true&&validTab(c)?{controlId:c.controlId,selectable:true,selected:!!c.selected}:{}),...(c.kind==='CheckBox'&&c.toggleable===true&&c.enabled===true&&safeCheckboxName(c.name)&&validTab(c)&&typeof c.checked==='boolean'?{controlId:c.controlId,toggleable:true,checked:c.checked}:{})})):[]};
}
function createWindowAdapter({resolveSelection,invoke}){
 if(typeof resolveSelection!=='function'||typeof invoke!=='function')throw new TypeError('window scope required');
 return {run:async(mode,owner,id,signal,detail)=>{
  if(!MODES.has(mode)||!parseHandle(id)||signal?.aborted||mode==='select-tab'&&!validTab(detail)||mode==='set-checkbox'&&!validCheckbox(detail))return {ok:false,reason:'invalid-or-aborted',controls:[]};
  const selected=await resolveSelection(owner,id);
  if(!selected||selected.id!==id||typeof selected.rawName!=='string'||signal?.aborted)return {ok:false,reason:'window-selection-expired',controls:[]};
  const target=mode==='select-tab'?{controlId:detail.controlId,name:detail.name}:mode==='set-checkbox'?{controlId:detail.controlId,name:detail.name,windowPid:detail.windowPid,processStamp:detail.processStamp,expected:detail.expected,desired:detail.desired}:undefined;
  const result=sanitized(await invoke(mode,parseHandle(id),selected.rawName,signal,target));
  if(mode==='set-checkbox'&&(signal?.aborted||result.ok&&(result.reason!=='checkbox-state-confirmed'||result.checked!==detail.desired)))return {ok:false,reason:'checkbox-state-unconfirmed',controls:[]};
  return {...result,windowName:selected.name};
 }};
}
function invokeWindowsHelper({root,mode,handle,title,signal,detail,spawnImpl=spawn,platform=process.platform,systemRoot=process.env.SystemRoot||'C:\\Windows',timeoutMs=5500}){
 if(platform!=='win32'||mode==='select-tab'&&!validTab(detail)||mode==='set-checkbox'&&!validCheckbox(detail)||!MODES.has(mode)||!parseHandle('window:'+handle+':0')||typeof title!=='string'||!title.trim()||title.length>1000||signal?.aborted)return Promise.resolve({ok:false,reason:'unavailable'});
 const exe=path.join(systemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
 const helper=path.join(root,'tools','window-inspect.ps1');
 const args=['-NoProfile','-NonInteractive','-File',helper,'-Mode',mode,'-WindowHandle',handle,'-ExpectedTitleB64',Buffer.from(title,'utf8').toString('base64')];
 if(mode==='select-tab'||mode==='set-checkbox')args.push('-ControlId',detail.controlId,'-ExpectedControlNameB64',Buffer.from(detail.name,'utf8').toString('base64'));
 if(mode==='set-checkbox')args.push('-ExpectedPid',String(detail.windowPid),'-ExpectedProcessStamp',detail.processStamp,'-ExpectedChecked',detail.expected?'on':'off','-DesiredChecked',detail.desired?'on':'off');
 return new Promise(resolve=>{
  let child,closed=false,timer,chunks=[],size=0;
  const finish=result=>{if(closed)return;closed=true;clearTimeout(timer);signal?.removeEventListener('abort',abort);try{child?.kill();}catch{}resolve(sanitized(result));};
  const abort=()=>finish({ok:false,reason:'aborted'});
  try{
   child=spawnImpl(exe,args,{shell:false,windowsHide:true,stdio:['ignore','pipe','ignore']});
   signal?.addEventListener('abort',abort,{once:true});if(signal?.aborted){abort();return;}
   timer=setTimeout(()=>finish({ok:false,reason:'helper-timeout'}),timeoutMs);timer.unref?.();
   child.stdout.on('data',chunk=>{size+=chunk.length;if(size>MAX_OUTPUT){finish({ok:false,reason:'response-limit'});return;}chunks.push(Buffer.from(chunk));});
   child.on('error',()=>finish({ok:false,reason:'helper-unavailable'}));
   child.on('close',code=>{if(closed)return;try{if(code!==0)throw Error('helper-exit');finish(JSON.parse(Buffer.concat(chunks).toString('utf8').replace(/^\uFEFF/,'')));}catch{finish({ok:false,reason:'helper-unavailable'});}});
  }catch{finish({ok:false,reason:'helper-unavailable'});}
 });
}
function createCheckboxAction({getCache,clearCache,ownerAllowed,confirm,run,now=Date.now}){
 let busy=false;
 return {busy:()=>busy,execute:async(owner,payload)=>{
   if(busy||!ownerAllowed(owner)||typeof payload?.desired!=='boolean')return {ok:false,reason:'unauthorized-or-busy'};
   const cache=getCache();
   if(!cache||cache.owner!==owner||cache.id!==payload.id||now()>=cache.expiresAt||!validIdentity(cache)||cache.incomplete===true)return {ok:false,reason:'refresh-controls-first'};
   const candidates=cache.controls.filter(c=>c.kind==='CheckBox'&&c.enabled===true&&c.toggleable===true&&c.controlId===payload.controlId);
   if(candidates.length!==1)return {ok:false,reason:'invalid-checkbox'};
   const box=candidates[0],detail={controlId:box.controlId,name:box.name,expected:box.checked,desired:payload.desired,windowPid:cache.windowPid,processStamp:cache.processStamp};
   if(!validCheckbox(detail)||cache.controls.filter(c=>c.kind==='CheckBox'&&c.name.toLowerCase()===box.name.toLowerCase()).length!==1)return {ok:false,reason:'invalid-or-ambiguous-checkbox'};
   busy=true;
   try{
     const approved=await confirm(cache.windowName,detail);
     if(!approved||getCache()!==cache||!ownerAllowed(owner)||now()>=cache.expiresAt){clearCache(cache);return {ok:false,reason:'cancelled-or-expired'};}
     clearCache(cache);
     const r=await run(owner,cache.id,detail);
     return r?.ok===true&&r.reason==='checkbox-state-confirmed'&&r.checked===detail.desired?{ok:true,reason:r.reason,checked:r.checked}:{ok:false,reason:r?.reason||'checkbox-state-unconfirmed'};
   }catch{clearCache(cache);return {ok:false,reason:'checkbox-state-unconfirmed'};}finally{busy=false;}
 }};
}
module.exports={parseHandle,createWindowAdapter,invokeWindowsHelper,validTab,validCheckbox,safeCheckboxName,createCheckboxAction};

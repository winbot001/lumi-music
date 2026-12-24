'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {createJobWriter}=require('./agent-job-writer');
const alerts=require('./agent-watch-alerts');
const checks=require('./agent-watch-check');
const {normalizeRelative}=require('./agent-workspace');
const MAX=10;
function parseFileWatch(t){
 if(typeof t!=='string')return null;const v=t.trim();let m=v.match(/^每隔\s*(\d{1,4})\s*分钟检查文件变化[：:\s]+(.+)$/);
 if(m)return {kind:'propose',minutes:Number(m[1]),relative:m[2].trim()};
 m=v.match(/^监控文件变化[：:\s]+(.+)$/);if(m)return {kind:'propose',minutes:5,relative:m[1].trim()};
 m=v.match(/^确认文件监控(?:\s+([a-z0-9-]+))?$/i);if(m)return {kind:'confirm',id:m[1]||null};
 m=v.match(/^取消文件监控\s+([a-z0-9-]+)$/i);if(m)return {kind:'cancel',id:m[1]};
 m=v.match(/^标记文件监控已读\s+([a-z0-9-]+)$/i);if(m)return {kind:'ack',id:m[1]};
 if(v==='查看文件监控')return {kind:'list'};
 if(v==='取消待确认文件监控')return {kind:'discard'};
 return null;
}
function validRelative(relative){const r=normalizeRelative(relative);return r&&/\.(?:txt|md)$/i.test(r)?r:null;}
function normalize(r){
 const relative=validRelative(r?.relative);
 if(!relative||typeof r.id!=='string'||typeof r.scope!=='string'||!path.isAbsolute(r.scope)||!Number.isInteger(r.minutes)||r.minutes<1||r.minutes>1440||!['active','cancelled'].includes(r.status)||!Number.isFinite(r.nextAt)||!['never','running','baseline','changed','unchanged','failed','interrupted'].includes(r.lastOutcome))return null;
 return {id:r.id.slice(0,40),scope:r.scope,relative,minutes:r.minutes,status:r.status,nextAt:r.nextAt,lastOutcome:r.lastOutcome,lastHash:/^[a-f0-9]{64}$/.test(r.lastHash)?r.lastHash:null,checkedAt:Number.isFinite(r.checkedAt)?r.checkedAt:null,changedAt:Number.isFinite(r.changedAt)?r.changedAt:null,...alerts.normalizeAlertCounters(r),...checks.normalizeCheckState(r)};
}
class AgentFileWatch{
 constructor({dir,now=Date.now,makeId=()=>crypto.randomUUID().slice(0,8),write}){
  this.file=path.join(dir,'agent-file-watch.json');this.now=now;this.makeId=makeId;this.records=[];this.pending=null;this.error=null;this.writer=createJobWriter({file:this.file,now,write});this.pendingFinish=null;this.pendingReset=false;
  try{const j=JSON.parse(fs.readFileSync(this.file,'utf8'));if(j?.version!==1||!Array.isArray(j.records)||j.records.length>MAX||j.records.some(r=>!normalize(r)))throw Error('invalid');this.records=j.records.map(normalize);if(new Set(this.records.map(r=>r.id)).size!==this.records.length)throw Error('duplicate');if(this.records.some(r=>r.lastOutcome==='running')&&!this.save(this.records.map(r=>r.lastOutcome==='running'?{...r,lastOutcome:'interrupted'}:r)))this.pendingReset=true;}catch(e){if(e.code!=='ENOENT')this.error='unreadable';}
 }
 save(records){
  if(this.error||!this.writer.attempt({version:1,records}))return false;this.records=records;return true;
 }
 propose(scope,raw,minutes){
  this.pending=null;const relative=validRelative(raw);
  if(this.error||!scope||!path.isAbsolute(scope)||!relative||!Number.isInteger(minutes)||minutes<1||minutes>1440)return {ok:false,reason:'invalid-scope-path-or-frequency'};
  this.pending={id:this.makeId(),scope,relative,minutes,expiresAt:this.now()+300000};return {ok:true,proposal:{...this.pending}};
 }
 confirm(id,scope){
  const p=this.pending;if(!p||id&&id!==p.id||p.scope!==scope||this.now()>=p.expiresAt)return {ok:false,reason:'expired-or-scope-changed'};this.pending=null;
  const active=this.records.filter(r=>r.status==='active');
  if(active.length>=MAX||active.some(r=>r.scope===scope&&r.relative===p.relative)||this.records.some(r=>r.id===p.id))return {ok:false,reason:'capacity-or-duplicate'};
  const w={id:p.id,scope,relative:p.relative,minutes:p.minutes,status:'active',nextAt:this.now(),lastOutcome:'never',lastHash:null,checkedAt:null,changedAt:null,changeCount:0,noticeCount:0,seenCount:0,lastSuccessAt:null,failureCount:0};
  return this.save([w,...active,...this.records.filter(r=>r.status==='cancelled').slice(0,MAX-active.length-1)])?{ok:true,watch:{...w}}:{ok:false,reason:'save-failed'};
 }
 discard(){this.pending=null;}
 cancel(id){return this.records.some(r=>r.id===id&&r.status==='active')&&this.save(this.records.map(r=>r.id===id?{...r,status:'cancelled'}:r));}
 list(){return {ok:!this.error,storage:this.writer.status(),pendingFinish:!!this.pendingFinish,records:this.records.map(r=>({...r}))};}
 retryPending(){
  if(this.error||this.writer.remaining()>0)return false;
  if(this.pendingReset){if(!this.save(this.records.map(r=>r.lastOutcome==='running'?{...r,lastOutcome:'interrupted'}:r)))return false;this.pendingReset=false;}
  const p=this.pendingFinish;
  if(p){
   const r=this.records.find(x=>x.id===p.id&&x.status==='active'&&x.lastOutcome==='running'&&x.checkedAt===p.checkedAt);
   if(r&&!this.save(this.records.map(x=>x.id===p.id?{...x,...p.patch}:x)))return false;
   this.pendingFinish=null;
  }
  return true;
 }
 claim(scope){
  if(!this.retryPending()||!scope)return null;const now=this.now();
  const r=this.records.filter(r=>r.status==='active'&&r.scope===scope&&r.lastOutcome!=='running'&&r.nextAt<=now).sort((a,b)=>a.nextAt-b.nextAt)[0];if(!r)return null;
  const next={...r,lastOutcome:'running',nextAt:now+r.minutes*60000,checkedAt:now};
  return this.save(this.records.map(x=>x.id===r.id?next:x))?{...next}:null;
 }
 finish(id,hash,scope){
  const r=this.records.find(x=>x.id===id&&x.scope===scope&&x.status==='active'&&x.lastOutcome==='running');if(!r)return {ok:false,changed:false};
  const {changed,patch}=checks.finishCheck(r,hash,this.now(),{intervalMs:r.minutes*60000});
  const ok=this.save(this.records.map(x=>x.id===id?{...r,...patch}:x));
  if(!ok)this.pendingFinish={id,checkedAt:r.checkedAt,patch};
  return {ok,changed:ok&&changed,outcome:ok?patch.lastOutcome:'pending-save'};
 }
 claimNotices(scope){return this.error||!scope?{count:0,tasks:0}:alerts.claimNotices(this.records,r=>r.status==='active'&&r.scope===scope,records=>this.save(records));}
 acknowledge(id){return !this.error&&alerts.acknowledge(this.records,id,records=>this.save(records));}
 delay(scope){if(this.error)return null;if(this.pendingFinish||this.pendingReset||this.writer.remaining()>0)return Math.max(100,this.writer.remaining());const tasks=this.records.filter(r=>r.status==='active'&&r.scope===scope&&r.lastOutcome!=='running');return this.error||!scope||!tasks.length?null:Math.max(100,Math.min(60000,Math.min(...tasks.map(r=>r.nextAt))-this.now()));}
}
function formatFileWatchProposal(p){return '每隔 '+p.minutes+' 分钟检查文件：'+p.scope+' / '+p.relative+'。\n只计算指定 UTF-8 txt/md 哈希、不存原文、不传模型。首次建立基线，只提醒变化。程序运行且同一工作目录获得本次会话授权才检查，撤销目录后暂停。输入「确认文件监控 '+p.id+'」或「取消待确认文件监控」。';}
function formatFileWatchList(r,scope){
 if(!r?.ok)return '文件监控不可用。';if(!r.records.length)return '暂无文件监控。示例：监控文件变化 note.txt。';
 const labels={never:'未执行',running:'检查中',baseline:'基线已建立',changed:'发生变化',unchanged:'未变化',failed:'暂无法检查',interrupted:'上次中断'};
 return r.records.map(w=>w.id+' '+w.relative+' 每 '+w.minutes+' 分钟：'+(w.status==='cancelled'?'已取消':w.scope!==scope?'暂停（需重新授权原工作目录）':'监控中')+'；'+labels[w.lastOutcome]+'；累计变化 '+w.changeCount+' 次'+(w.changeCount>w.seenCount?'；未读 '+(w.changeCount-w.seenCount)+' 次':'' )+(w.lastSuccessAt!==null?'；最近成功核验 '+new Date(w.lastSuccessAt).toLocaleString('zh-CN'):'')).join('\n');
}
module.exports={AgentFileWatch,parseFileWatch,formatFileWatchProposal,formatFileWatchList};

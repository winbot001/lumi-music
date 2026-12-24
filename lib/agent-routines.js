'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {createJobWriter}=require('./agent-job-writer');
const KINDS=new Set(['computer-status','player-volume']);
const labels={'computer-status':'电脑状态','player-volume':'播放器音量'};
const MAX=30;
function nextDaily(now,hour,minute){
 const d=new Date(now);d.setHours(hour,minute,0,0);if(d.getTime()<=now)d.setDate(d.getDate()+1);return d.getTime();
}
function parseRoutineControl(t){
 if(typeof t!=='string')return null;
 const v=t.trim().replace(/[。！!]+$/,'');
 const onFocus=v.match(/^每次专注结束后\s*检查(电脑状态|播放器音量)$/);if(onFocus)return {kind:'propose',check:onFocus[1]==='电脑状态'?'computer-status':'player-volume',schedule:{type:'event',event:'focus-complete'}};
 let m=v.match(/^每天\s*(\d{1,2})[:：](\d{2})\s*检查(电脑状态|播放器音量)$/);
 if(m)return {kind:'propose',check:m[3]==='电脑状态'?'computer-status':'player-volume',schedule:{type:'daily',hour:Number(m[1]),minute:Number(m[2])}};
 m=v.match(/^(\d{1,4})\s*分钟后\s*检查(电脑状态|播放器音量)$/);
 if(m)return {kind:'propose',check:m[2]==='电脑状态'?'computer-status':'player-volume',schedule:{type:'once',minutes:Number(m[1])}};
 m=v.match(/^确认定时检查(?:\s+([a-z0-9-]+))?$/i);if(m)return {kind:'confirm',id:m[1]||null};
 m=v.match(/^取消定时检查\s+([a-z0-9-]+)$/i);if(m)return {kind:'cancel',id:m[1]};
 if(v==='查看定时检查')return {kind:'list'};
 if(v==='取消待确认检查')return {kind:'discard'};
 return null;
}
function validSchedule(s){
 return s?.type==='event'&&s.event==='focus-complete'||s?.type==='once'&&Number.isInteger(s.minutes)&&s.minutes>=1&&s.minutes<=1440||s?.type==='daily'&&Number.isInteger(s.hour)&&s.hour>=0&&s.hour<24&&Number.isInteger(s.minute)&&s.minute>=0&&s.minute<60;
}
function sanitizeResult(text){return typeof text==='string'?text.replace(/[\u0000-\u001f\u007f]/g,' ').slice(0,400):'';}
function normalizeRecord(r){
 if(!r||typeof r.id!=='string'||!KINDS.has(r.kind)||!validSchedule(r.schedule)||!['active','complete','cancelled'].includes(r.status)||!Number.isFinite(r.nextAt)||!['never','running','completed','failed','interrupted'].includes(r.lastStatus))return null;
 const s=r.schedule;
 return {id:r.id.slice(0,40),kind:r.kind,schedule:s.type==='once'?{type:'once',minutes:s.minutes}:s.type==='event'?{type:'event',event:'focus-complete'}:{type:'daily',hour:s.hour,minute:s.minute},nextAt:r.nextAt,status:r.status,lastStatus:r.lastStatus,lastRunAt:Number.isFinite(r.lastRunAt)?r.lastRunAt:null,lastResult:sanitizeResult(r.lastResult),pendingEvent:typeof r.pendingEvent==='string'&&/^focus:\d+$/.test(r.pendingEvent)?r.pendingEvent:null,lastEvent:typeof r.lastEvent==='string'&&/^focus:\d+$/.test(r.lastEvent)?r.lastEvent:null};
}
class AgentRoutines {
 constructor({dir,now=Date.now,makeId=()=>crypto.randomUUID().slice(0,8),write}){
  this.file=path.join(dir,'agent-routines.json');this.now=now;this.makeId=makeId;this.tasks=[];this.pending=null;this.error=null;this.writer=createJobWriter({file:this.file,now,write});this.pendingFinish=null;this.pendingReset=false;this.pendingFocusEvent=null;
  try{const x=JSON.parse(fs.readFileSync(this.file,'utf8'));if(x?.version!==1||!Array.isArray(x.tasks)||x.tasks.length>MAX||x.tasks.some(r=>!normalizeRecord(r)))throw Error('invalid');this.tasks=x.tasks.map(normalizeRecord);
    if(new Set(this.tasks.map(t=>t.id)).size!==this.tasks.length)throw Error('duplicate');
    if(this.tasks.some(t=>t.lastStatus==='running')){
      if(!this.save(this.tasks.map(t=>t.lastStatus==='running'?{...t,lastStatus:'interrupted',lastResult:'上次执行中断，未确认结果。'}:t)))this.pendingReset=true;
    }
  }catch(e){if(e.code!=='ENOENT')this.error='unreadable';}
 }
 save(tasks){
  if(this.error||!this.writer.attempt({version:1,tasks}))return false;this.tasks=tasks;return true;
 }
 propose(kind,schedule){
  this.pending=null;
  if(this.error||!KINDS.has(kind)||!validSchedule(schedule))return {ok:false,reason:'invalid-or-unavailable'};
  const now=this.now(),proposal={id:this.makeId(),kind,schedule:{...schedule},expiresAt:now+300000};
  this.pending=proposal;return {ok:true,proposal:{...proposal,schedule:{...schedule}}};
 }
 confirm(id){
  if(!this.pending||id&&id!==this.pending.id||this.now()>=this.pending.expiresAt)return {ok:false,reason:'expired-or-missing'};
  const p=this.pending;this.pending=null;const now=this.now();
  const active=this.tasks.filter(t=>t.status==='active');
  if(active.length>=MAX||active.some(t=>t.kind===p.kind&&JSON.stringify(t.schedule)===JSON.stringify(p.schedule)))return {ok:false,reason:'capacity-or-duplicate'};
  const r={id:p.id,kind:p.kind,schedule:p.schedule,nextAt:p.schedule.type==='daily'?nextDaily(now,p.schedule.hour,p.schedule.minute):p.schedule.type==='event'?0:now+p.schedule.minutes*60000,status:'active',lastStatus:'never',lastRunAt:null,lastResult:'',pendingEvent:null,lastEvent:null};
  const older=this.tasks.filter(t=>t.status!=='active').slice(0,Math.max(0,MAX-active.length-1));
  return this.save([...active,r,...older])?{ok:true,task:{...r}}:{ok:false,reason:'save-failed'};
 }
 discard(){this.pending=null;}
 cancel(id){
  const t=this.tasks.find(t=>t.id===id&&t.status==='active');if(!t)return false;
  return this.save(this.tasks.map(t=>t.id===id?{...t,status:'cancelled'}:t));
 }
 list(){return {ok:!this.error,storage:this.writer.status(),pendingFinish:!!this.pendingFinish,tasks:this.tasks.map(t=>({...t,schedule:{...t.schedule}}))};}
 signalEvent(event,id){
  if(this.error||event!=='focus-complete'||typeof id!=='string'||!/^focus:\d+$/.test(id))return false;
    const count=Number(id.slice(6));if(!Number.isSafeInteger(count)||count<1)return false;
  const eventCount=value=>typeof value==='string'?Number(value.slice(6))||0:0;
  const affected=this.tasks.filter(t=>t.status==='active'&&t.schedule.type==='event'&&t.schedule.event===event&&count>Math.max(eventCount(t.lastEvent),eventCount(t.pendingEvent)));
  if(!affected.length)return false;
  const ids=new Set(affected.map(t=>t.id)),ok=this.save(this.tasks.map(t=>ids.has(t.id)?{...t,pendingEvent:id}:t));
  if(!ok&&count>eventCount(this.pendingFocusEvent))this.pendingFocusEvent=id;
  return true;
 }
 retryPending(){
  if(this.error||this.writer.remaining()>0)return false;
  if(this.pendingReset){if(!this.save(this.tasks.map(t=>t.lastStatus==='running'?{...t,lastStatus:'interrupted',lastResult:'上次执行中断，未确认结果'}:t)))return false;this.pendingReset=false;}
  const p=this.pendingFinish;
  if(p){
   const r=this.tasks.find(t=>t.id===p.id&&t.status!=='cancelled'&&t.lastStatus==='running'&&t.lastRunAt===p.lastRunAt);
   if(r&&!this.save(this.tasks.map(t=>t.id===p.id?{...t,...p.patch}:t)))return false;
   this.pendingFinish=null;
  }
  if(this.pendingFocusEvent){const id=this.pendingFocusEvent;this.pendingFocusEvent=null;this.signalEvent('focus-complete',id);if(this.pendingFocusEvent)return false;}
  return true;
 }
 claim(){
  if(!this.retryPending())return null;const now=this.now();
  const due=this.tasks.filter(t=>t.status==='active'&&(t.schedule.type==='event'?!!t.pendingEvent:t.nextAt<=now)&&t.lastStatus!=='running').sort((a,b)=>a.nextAt-b.nextAt)[0];if(!due)return null;
  const task={...due,status:due.schedule.type==='once'?'complete':'active',nextAt:due.schedule.type==='daily'?nextDaily(now,due.schedule.hour,due.schedule.minute):due.nextAt,lastRunAt:now,lastStatus:'running',lastResult:'',lastEvent:due.schedule.type==='event'?due.pendingEvent:due.lastEvent,pendingEvent:null};
  return this.save(this.tasks.map(t=>t.id===due.id?task:t))?{...task}:null;
 }
 finish(id,{ok,message}){
  const r=this.tasks.find(t=>t.id===id&&t.status!=='cancelled'&&t.lastStatus==='running');if(!r)return false;
  const patch={lastStatus:ok?'completed':'failed',lastResult:sanitizeResult(message)},saved=this.save(this.tasks.map(t=>t.id===id?{...t,...patch}:t));
  if(!saved)this.pendingFinish={id,lastRunAt:r.lastRunAt,patch};return saved;
 }
 nextDelay(){
  if(this.error)return null;if(this.pendingFinish||this.pendingReset||this.pendingFocusEvent||this.writer.remaining()>0)return Math.max(100,this.writer.remaining());
  const tasks=this.tasks.filter(t=>t.status==='active'&&t.lastStatus!=='running'&&(t.schedule.type!=='event'||!!t.pendingEvent));
  if(this.error||!tasks.length)return null;
  return Math.max(100,Math.min(60000,Math.min(...tasks.map(t=>t.nextAt))-this.now()));
 }
}
function describeSchedule(s){return s.type==='event'?'每次专注结束后':s.type==='daily'?'每天 '+String(s.hour).padStart(2,'0')+':'+String(s.minute).padStart(2,'0'):s.minutes+' 分钟后';}
function formatRoutineProposal(p){return '定时检查：'+describeSchedule(p.schedule)+'，'+labels[p.kind]+'。仅本地只读检查，Lumi 运行时执行；关闭后不会后台运行，重启只补一次。输入「确认定时检查 '+p.id+'」或「取消待确认检查」。';}
function formatRoutineList(r){
 if(!r?.ok)return '定时检查暂不可用。';
 if(!r.tasks.length)return '暂无定时检查。示例：每天 09:30 检查电脑状态；10 分钟后检查播放器音量。';
 const states={active:'已安排',complete:'已结束',cancelled:'已取消'},result={never:'未执行',running:'执行中',completed:'检查完成',failed:'检查失败',interrupted:'上次中断'};
 return r.tasks.map(t=>t.id+' '+describeSchedule(t.schedule)+' '+labels[t.kind]+'：'+states[t.status]+'；'+result[t.lastStatus]+(t.lastResult?'；'+t.lastResult:'')+(t.status==='active'?(t.schedule.type==='event'?'；等待下一次专注完成':'；下次 '+new Date(t.nextAt).toLocaleString('zh-CN')):'')).join('\n');
}
module.exports={AgentRoutines,parseRoutineControl,formatRoutineProposal,formatRoutineList,nextDaily};

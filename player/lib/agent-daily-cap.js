'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {createJobWriter}=require('./agent-job-writer'),alerts=require('./agent-watch-alerts');
const MAX=6,GRACE=5*60000;
function nextDaily(now,hour,minute){const d=new Date(now);d.setHours(hour,minute,0,0);if(d.getTime()<=now)d.setDate(d.getDate()+1);return d.getTime();}
function dayKey(time){const d=new Date(time);return d.getFullYear()+'-'+(d.getMonth()+1)+'-'+d.getDate();}
function validSchedule(s){return !!s&&Number.isInteger(s.hour)&&s.hour>=0&&s.hour<=23&&Number.isInteger(s.minute)&&s.minute>=0&&s.minute<60&&Number.isInteger(s.percent)&&s.percent>=0&&s.percent<=100;}
function parseDailyCap(raw){
 if(typeof raw!=='string')return null;const t=raw.trim();
 let m=t.match(/^每天\s*(\d{1,2})[:：](\d{2})\s*确保(?:播放器)?音量不高于\s*(\d{1,3})\s*%[。！!]?$/u);
 if(m)return {kind:'propose',schedule:{hour:Number(m[1]),minute:Number(m[2]),percent:Number(m[3])}};
 m=t.match(/^确认定时音量(?:\s+([a-z0-9-]+))?$/i);if(m)return {kind:'confirm',id:m[1]||null};
 m=t.match(/^取消定时音量\s+([a-z0-9-]+)$/i);if(m)return {kind:'cancel',id:m[1]};
 m=t.match(/^标记定时音量已读\s+([a-z0-9-]+)$/i);if(m)return {kind:'ack',id:m[1]};
 if(t==='查看定时音量')return {kind:'list'};if(t==='取消待确认定时音量')return {kind:'discard'};
 return null;
}
function label(r){return '每天 '+String(r.hour).padStart(2,'0')+':'+String(r.minute).padStart(2,'0')+' 音量不高于 '+r.percent+'%';}
const percent=n=>Number.isInteger(n)&&n>=0&&n<=100?n:null;
function normalize(r){
 if(!r||!validSchedule(r)||typeof r.id!=='string'||!/^[a-z0-9-]{1,40}$/i.test(r.id)||!['active','cancelled'].includes(r.status)||!Number.isFinite(r.nextAt)||!['never','running','lowered','already','failed','unconfirmed','missed','interrupted'].includes(r.lastOutcome))return null;
 return {id:r.id,hour:r.hour,minute:r.minute,percent:r.percent,status:r.status,nextAt:r.nextAt,lastDay:typeof r.lastDay==='string'&&/^\d{4}-\d{1,2}-\d{1,2}$/.test(r.lastDay)?r.lastDay:null,lastOutcome:r.lastOutcome,checkedAt:Number.isFinite(r.checkedAt)?r.checkedAt:null,before:percent(r.before),after:percent(r.after),changedAt:Number.isFinite(r.changedAt)?r.changedAt:null,...alerts.normalizeAlertCounters(r)};
}
class AgentDailyCap{
 constructor({dir,now=Date.now,makeId=()=>crypto.randomUUID().slice(0,8),write}){
  this.file=path.join(dir,'agent-daily-cap.json');this.now=now;this.makeId=makeId;this.records=[];this.pending=null;this.error=null;this.writer=createJobWriter({file:this.file,now,write});this.pendingFinish=null;this.pendingReset=false;
  try{const j=JSON.parse(fs.readFileSync(this.file,'utf8'));if(j?.version!==1||!Array.isArray(j.records)||j.records.length>MAX||j.records.some(r=>!normalize(r)))throw Error('invalid');this.records=j.records.map(normalize);if(new Set(this.records.map(r=>r.id)).size!==this.records.length)throw Error('duplicate');if(this.records.some(r=>r.lastOutcome==='running')&&!this.save(this.records.map(r=>r.lastOutcome==='running'?{...r,lastOutcome:'interrupted'}:r)))this.pendingReset=true;}catch(e){if(e.code!=='ENOENT')this.error='unreadable';}
 }
 save(records){if(this.error||!this.writer.attempt({version:1,records}))return false;this.records=records;return true;}
 propose(schedule){this.pending=null;if(!validSchedule(schedule)||this.error)return {ok:false,reason:'invalid-or-unavailable'};this.pending={id:this.makeId(),hour:schedule.hour,minute:schedule.minute,percent:schedule.percent,expiresAt:this.now()+300000};return {ok:true,proposal:{...this.pending}};}
 confirm(id){
  const p=this.pending;if(!p||id&&id!==p.id||this.now()>=p.expiresAt)return {ok:false,reason:'expired-or-missing'};this.pending=null;
  const active=this.records.filter(r=>r.status==='active');if(active.length>=MAX||this.records.some(r=>r.id===p.id)||active.some(r=>r.hour===p.hour&&r.minute===p.minute))return {ok:false,reason:'capacity-or-duplicate-time'};
  const r={id:p.id,hour:p.hour,minute:p.minute,percent:p.percent,status:'active',nextAt:nextDaily(this.now(),p.hour,p.minute),lastDay:null,lastOutcome:'never',checkedAt:null,before:null,after:null,changedAt:null,changeCount:0,seenCount:0,noticeCount:0};
  return this.save([r,...active,...this.records.filter(x=>x.status==='cancelled').slice(0,MAX-active.length-1)])?{ok:true,watch:{...r}}:{ok:false,reason:'save-failed'};
 }
 discard(){this.pending=null;}
 cancel(id){return this.records.some(r=>r.id===id&&r.status==='active')&&this.save(this.records.map(r=>r.id===id?{...r,status:'cancelled',lastOutcome:r.lastOutcome==='running'?'unconfirmed':r.lastOutcome}:r));}
 acknowledge(id){return !this.error&&alerts.acknowledge(this.records,id,r=>this.save(r));}
 claimNotices(){return this.error?{count:0,tasks:0}:alerts.claimNotices(this.records,r=>r.status==='active',r=>this.save(r));}
 list(){return {ok:!this.error,storage:this.writer.status(),pendingFinish:!!this.pendingFinish,records:this.records.map(r=>({...r}))};}
 retryPending(){
  if(this.error||this.writer.remaining()>0)return false;
  if(this.pendingReset){if(!this.save(this.records.map(r=>r.lastOutcome==='running'?{...r,lastOutcome:'interrupted'}:r)))return false;this.pendingReset=false;}
  const p=this.pendingFinish;if(p){const r=this.records.find(x=>x.id===p.id&&x.status==='active'&&x.lastOutcome==='running'&&x.checkedAt===p.checkedAt);if(r&&!this.save(this.records.map(x=>x.id===p.id?{...x,...p.patch}:x)))return false;this.pendingFinish=null;}return true;
 }
 claim(){
  if(!this.retryPending())return null;const now=this.now(),r=this.records.filter(x=>x.status==='active'&&x.lastOutcome!=='running'&&x.nextAt<=now).sort((a,b)=>a.nextAt-b.nextAt)[0];if(!r)return null;
  const today=dayKey(now),scheduledDay=dayKey(r.nextAt),scheduledDate=new Date(r.nextAt);
  if(now-r.nextAt>GRACE||today!==scheduledDay||r.lastDay===today||scheduledDate.getHours()!==r.hour||scheduledDate.getMinutes()!==r.minute){
    this.save(this.records.map(x=>x.id===r.id?{...r,nextAt:nextDaily(now,r.hour,r.minute),lastOutcome:'missed',checkedAt:now}:x));return null;
  }
  // Durable claim before acting; never replay after crash/uncertain ACK.
  const next={...r,lastDay:today,nextAt:nextDaily(now,r.hour,r.minute),lastOutcome:'running',checkedAt:now,before:null,after:null};
  return this.save(this.records.map(x=>x.id===r.id?next:x))?{...next}:null;
 }
 finish(id,receipt){
  const r=this.records.find(x=>x.id===id&&x.status==='active'&&x.lastOutcome==='running');if(!r)return false;
  const before=percent(receipt?.data?.before),after=percent(receipt?.data?.after);
  const valid=receipt?.status==='completed'&&before!==null&&after!==null&&after<=Math.min(before,r.percent)&&typeof receipt?.data?.muted==='boolean',lowered=valid&&after<before;
  const patch={lastOutcome:valid?(lowered?'lowered':'already'):(['dispatched','cancelled'].includes(receipt?.status)||receipt?.reason==='player-state-not-confirmed')?'unconfirmed':'failed',before:valid?before:null,after:valid?after:null,changedAt:lowered?this.now():r.changedAt,changeCount:lowered?Math.min(1000000,r.changeCount+1):r.changeCount};
  const ok=this.save(this.records.map(x=>x.id===id?{...x,...patch}:x));if(!ok)this.pendingFinish={id,checkedAt:r.checkedAt,patch};return ok;
 }
 delay(){if(this.error)return null;if(this.pendingFinish||this.pendingReset||this.writer.remaining()>0)return Math.max(100,this.writer.remaining());const active=this.records.filter(r=>r.status==='active'&&r.lastOutcome!=='running');return active.length?Math.max(100,Math.min(60000,Math.min(...active.map(r=>r.nextAt))-this.now())):null;}
}
function formatProposal(p){return '定时音量：'+label(p)+'。只在约定时间后五分钟内执行；已低于上限则不操作，绝不提高音量或解除静音，错过不补执行、不自动重试不确定动作。Lumi 运行且后台检查未暂停时才执行。输入「确认定时音量 '+p.id+'」授权每日执行，随时取消。';}
function formatList(result){if(!result?.ok)return '定时音量不可用。';const states={never:'未执行',running:'进行中',lowered:'已降低',already:'已满足',failed:'未能执行',unconfirmed:'结果未确认',missed:'已错过',interrupted:'上次中断'};return result.records.map(r=>r.id+' '+label(r)+'；'+(r.status==='active'?'已安排':'已取消')+'；'+states[r.lastOutcome]+(r.before!==null?' '+r.before+'% → '+r.after+'%':'')).join('\n')||'暂无定时音量。';}
module.exports={AgentDailyCap,parseDailyCap,label,formatProposal,formatList};
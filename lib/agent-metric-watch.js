'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {createJobWriter}=require('./agent-job-writer'),alerts=require('./agent-watch-alerts');
const MAX=12;
function validCondition(c){return !!c&&['volume','memory'].includes(c.metric)&&['gt','lt'].includes(c.op)&&Number.isInteger(c.threshold)&&c.threshold>=0&&c.threshold<=(c.metric==='volume'?100:1048576)&&Number.isInteger(c.minutes)&&c.minutes>=1&&c.minutes<=1440;}
function parseMetricWatch(raw){
 if(typeof raw!=='string')return null;const t=raw.trim();
 let m=t.match(/^(?:每隔\s*(\d{1,4})\s*分钟检查|当)\s*(?:播放器)?(音量|可用内存)\s*(高于|超过|低于|少于)\s*(\d{1,7})\s*(%|MB|MiB)\s*(?:时提醒我?|提醒我?)?[。！!]?$/i);
 if(m){const metric=m[2]==='音量'?'volume':'memory';if((metric==='volume')!==(m[5]==='%'))return {kind:'invalid'};return {kind:'propose',condition:{metric,op:['高于','超过'].includes(m[3])?'gt':'lt',threshold:Number(m[4]),minutes:m[1]?Number(m[1]):5}};}
 m=t.match(/^确认条件监控(?:\s+([a-z0-9-]+))?$/i);if(m)return {kind:'confirm',id:m[1]||null};
 m=t.match(/^取消条件监控\s+([a-z0-9-]+)$/i);if(m)return {kind:'cancel',id:m[1]};
 m=t.match(/^标记条件监控已读\s+([a-z0-9-]+)$/i);if(m)return {kind:'ack',id:m[1]};
 if(t==='查看条件监控')return {kind:'list'};if(t==='取消待确认条件监控')return {kind:'discard'};
 return null;
}
function metricLabel(c){return (c.metric==='volume'?'播放器音量':'可用内存')+' '+(c.op==='gt'?'>':'<')+' '+c.threshold+(c.metric==='volume'?'%':' MiB');}
function conditionFrom(c){return {metric:c.metric,op:c.op,threshold:c.threshold,minutes:c.minutes};}
function validValue(metric,value){return Number.isInteger(value)&&value>=0&&value<=(metric==='volume'?100:1048576);}
function normalize(r){
 if(!r||!validCondition(r)||typeof r.id!=='string'||!/^[a-z0-9-]{1,40}$/i.test(r.id)||!['active','cancelled'].includes(r.status)||!Number.isFinite(r.nextAt)||!['never','running','matched','not-matched','failed','interrupted'].includes(r.lastOutcome))return null;
 return {id:r.id,...conditionFrom(r),status:r.status,nextAt:r.nextAt,lastOutcome:r.lastOutcome,lastMatched:typeof r.lastMatched==='boolean'?r.lastMatched:null,lastValue:validValue(r.metric,r.lastValue)?r.lastValue:null,checkedAt:Number.isFinite(r.checkedAt)?r.checkedAt:null,lastSuccessAt:Number.isFinite(r.lastSuccessAt)?r.lastSuccessAt:null,changedAt:Number.isFinite(r.changedAt)?r.changedAt:null,failureCount:Number.isInteger(r.failureCount)&&r.failureCount>=0?Math.min(20,r.failureCount):0,...alerts.normalizeAlertCounters(r)};
}
class AgentMetricWatch{
 constructor({dir,now=Date.now,makeId=()=>crypto.randomUUID().slice(0,8),write}){
  this.file=path.join(dir,'agent-metric-watch.json');this.now=now;this.makeId=makeId;this.records=[];this.pending=null;this.error=null;this.writer=createJobWriter({file:this.file,now,write});this.pendingFinish=null;this.pendingReset=false;
  try{const j=JSON.parse(fs.readFileSync(this.file,'utf8'));if(j?.version!==1||!Array.isArray(j.records)||j.records.length>MAX||j.records.some(r=>!normalize(r)))throw Error('invalid');this.records=j.records.map(normalize);if(new Set(this.records.map(r=>r.id)).size!==this.records.length)throw Error('duplicate');if(this.records.some(r=>r.lastOutcome==='running')&&!this.save(this.records.map(r=>r.lastOutcome==='running'?{...r,lastOutcome:'interrupted'}:r)))this.pendingReset=true;}catch(e){if(e.code!=='ENOENT')this.error='unreadable';}
 }
 save(records){if(this.error||!this.writer.attempt({version:1,records}))return false;this.records=records;return true;}
 propose(condition){
  this.pending=null;if(!validCondition(condition)||this.error)return {ok:false,reason:'invalid-condition'};
  const p={id:this.makeId(),...conditionFrom(condition),expiresAt:this.now()+300000};this.pending=p;return {ok:true,proposal:{...p}};
 }
 confirm(id){
  const p=this.pending;if(!p||id&&p.id!==id||this.now()>=p.expiresAt)return {ok:false,reason:'expired-or-missing'};this.pending=null;
  const active=this.records.filter(r=>r.status==='active');if(active.length>=MAX||this.records.some(r=>r.id===p.id)||active.some(r=>r.metric===p.metric&&r.op===p.op&&r.threshold===p.threshold))return {ok:false,reason:'capacity-or-duplicate'};
  const record={id:p.id,...conditionFrom(p),status:'active',nextAt:this.now(),lastOutcome:'never',lastMatched:null,lastValue:null,checkedAt:null,lastSuccessAt:null,changedAt:null,failureCount:0,changeCount:0,noticeCount:0,seenCount:0};
  return this.save([record,...active,...this.records.filter(r=>r.status==='cancelled').slice(0,MAX-active.length-1)])?{ok:true,watch:{...record}}:{ok:false,reason:'save-failed'};
 }
 discard(){this.pending=null;}
 cancel(id){return this.records.some(r=>r.id===id&&r.status==='active')&&this.save(this.records.map(r=>r.id===id?{...r,status:'cancelled'}:r));}
 acknowledge(id){return !this.error&&alerts.acknowledge(this.records,id,r=>this.save(r));}
 claimNotices(){return this.error?{count:0,tasks:0}:alerts.claimNotices(this.records,r=>r.status==='active',rs=>this.save(rs));}
 list(){return {ok:!this.error,storage:this.writer.status(),pendingFinish:!!this.pendingFinish,records:this.records.map(r=>({...r}))};}
 retryPending(){
  if(this.error||this.writer.remaining()>0)return false;
  if(this.pendingReset){if(!this.save(this.records.map(r=>r.lastOutcome==='running'?{...r,lastOutcome:'interrupted'}:r)))return false;this.pendingReset=false;}
  const p=this.pendingFinish;if(p){const hold=this.records.find(r=>r.id===p.id&&r.status==='active'&&r.lastOutcome==='running'&&r.checkedAt===p.checkedAt);if(hold&&!this.save(this.records.map(r=>r.id===p.id?{...r,...p.patch}:r)))return false;this.pendingFinish=null;}
  return true;
 }
 claim(){
  if(!this.retryPending())return null;const now=this.now(),r=this.records.filter(x=>x.status==='active'&&x.lastOutcome!=='running'&&x.nextAt<=now).sort((a,b)=>a.nextAt-b.nextAt)[0];if(!r)return null;
  const next={...r,lastOutcome:'running',checkedAt:now,nextAt:now+r.minutes*60000};
  return this.save(this.records.map(x=>x.id===r.id?next:x))?{...next}:null;
 }
 finish(id,value){
  const r=this.records.find(x=>x.id===id&&x.status==='active'&&x.lastOutcome==='running');if(!r)return {ok:false,entered:false};
  const valid=validValue(r.metric,value),now=this.now(),matched=valid?(r.op==='gt'?value>r.threshold:value<r.threshold):r.lastMatched,entered=valid&&matched===true&&r.lastMatched!==true,failureCount=valid?0:Math.min(20,r.failureCount+1),interval=r.minutes*60000;
  const patch={lastOutcome:!valid?'failed':matched?'matched':'not-matched',lastMatched:matched,lastValue:valid?value:r.lastValue,lastSuccessAt:valid?now:r.lastSuccessAt,changedAt:entered?now:r.changedAt,changeCount:entered?Math.min(1000000,r.changeCount+1):r.changeCount,failureCount,nextAt:!valid?Math.max(r.nextAt,now+Math.min(86400000,interval*2**Math.min(10,failureCount-1))):r.nextAt};
  const ok=this.save(this.records.map(x=>x.id===id?{...x,...patch}:x));if(!ok)this.pendingFinish={id,checkedAt:r.checkedAt,patch};return {ok,entered:ok&&entered,outcome:ok?patch.lastOutcome:'pending-save'};
 }
 delay(){if(this.error)return null;if(this.pendingFinish||this.pendingReset||this.writer.remaining()>0)return Math.max(100,this.writer.remaining());const active=this.records.filter(r=>r.status==='active'&&r.lastOutcome!=='running');return active.length?Math.max(100,Math.min(60000,Math.min(...active.map(r=>r.nextAt))-this.now())):null;}
}
function formatProposal(p){return '条件监控：'+metricLabel(p)+'，每隔 '+p.minutes+' 分钟仅在本地读取状态。首次或再次进入条件时提醒，连续满足不会重复提醒，不自动调整播放器或电脑。输入「确认条件监控 '+p.id+'」或取消待确认条件监控。';}
function formatList(result){if(!result?.ok)return '条件监控不可用。';return result.records.map(r=>r.id+' '+metricLabel(r)+'；'+(r.status==='active'?'已安排':'已取消')+'；'+(r.lastOutcome==='failed'?'暂无法核验':r.lastMatched===null?'未核验':r.lastMatched?'满足条件':'不满足条件')+'；进入条件 '+r.changeCount+' 次'+(r.changeCount>r.seenCount?'，未读 '+(r.changeCount-r.seenCount)+' 次':'')).join('\n')||'暂无条件监控。';}
module.exports={AgentMetricWatch,parseMetricWatch,metricLabel,formatProposal,formatList,validCondition};
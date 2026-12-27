'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {createJobWriter}=require('./agent-job-writer');
const alerts=require('./agent-watch-alerts');
const checks=require('./agent-watch-check');
const {safeBrowserUrl}=require('./agent-workspace');
const MAX=12;
function watchUrl(raw){
 const safe=safeBrowserUrl(raw);if(!safe)return null;const u=new URL(safe);
 // Background reads are public, unauthenticated and contain no query or fragment.
 if(u.search||u.hash||(u.port&&u.port!=='443')||/\.(?:internal|local|localhost|onion|test|invalid)$/i.test(u.hostname)||/(?:\/token\/|\/secret\/|sk-[a-z0-9_-]{8,})/i.test(u.pathname))return null;
 return u.href;
}
function scheduleValid(s){return s?.type==='interval'&&Number.isInteger(s.minutes)&&s.minutes>=30&&s.minutes<=1440||s?.type==='daily'&&Number.isInteger(s.hour)&&s.hour>=0&&s.hour<=23&&Number.isInteger(s.minute)&&s.minute>=0&&s.minute<=59;}
function nextAt(now,s){if(s.type==='interval')return now+s.minutes*60000;const d=new Date(now);d.setHours(s.hour,s.minute,0,0);if(d.getTime()<=now)d.setDate(d.getDate()+1);return d.getTime();}
function parseWebWatch(input){
 if(typeof input!=='string')return null;const t=input.trim();let m=t.match(/^每隔\s*(\d{1,4})\s*分钟检查网页变化[：:\s]+(https:\/\/\S+)$/);
 if(m)return {kind:'propose',url:m[2],schedule:{type:'interval',minutes:Number(m[1])}};
 m=t.match(/^每天\s*(\d{1,2})[:：](\d{2})\s*检查网页变化[：:\s]+(https:\/\/\S+)$/);
 if(m)return {kind:'propose',url:m[3],schedule:{type:'daily',hour:Number(m[1]),minute:Number(m[2])}};
 m=t.match(/^确认网页监控(?:\s+([a-z0-9-]+))?$/i);if(m)return {kind:'confirm',id:m[1]||null};
 m=t.match(/^取消网页监控\s+([a-z0-9-]+)$/i);if(m)return {kind:'cancel',id:m[1]};
 m=t.match(/^标记网页监控已读\s+([a-z0-9-]+)$/i);if(m)return {kind:'ack',id:m[1]};
 if(t==='查看网页监控')return {kind:'list'};
 if(t==='取消待确认监控')return {kind:'discard'};
 return null;
}
function normalized(r){
 const url=watchUrl(r?.url);
 if(!url||typeof r.id!=='string'||!scheduleValid(r.schedule)||!['active','cancelled'].includes(r.status)||!Number.isFinite(r.nextAt)||!['never','running','baseline','changed','unchanged','failed','interrupted'].includes(r.lastOutcome))return null;
 return {id:r.id.slice(0,40),url,schedule:r.schedule.type==='interval'?{type:'interval',minutes:r.schedule.minutes}:{type:'daily',hour:r.schedule.hour,minute:r.schedule.minute},status:r.status,nextAt:r.nextAt,lastOutcome:r.lastOutcome,lastHash:/^[a-f0-9]{64}$/.test(r.lastHash)?r.lastHash:null,checkedAt:Number.isFinite(r.checkedAt)?r.checkedAt:null,changedAt:Number.isFinite(r.changedAt)?r.changedAt:null,...alerts.normalizeAlertCounters(r),...checks.normalizeCheckState(r)};
}
class AgentWebWatch{
 constructor({dir,now=Date.now,makeId=()=>crypto.randomUUID().slice(0,8),write}){
  this.file=path.join(dir,'agent-web-watch.json');this.now=now;this.makeId=makeId;this.records=[];this.pending=null;this.error=null;this.writer=createJobWriter({file:this.file,now,write});this.pendingFinish=null;this.pendingReset=false;
  try{const j=JSON.parse(fs.readFileSync(this.file,'utf8'));if(j?.version!==1||!Array.isArray(j.records)||j.records.length>MAX||j.records.some(r=>!normalized(r)))throw Error('invalid');this.records=j.records.map(normalized);if(new Set(this.records.map(r=>r.id)).size!==this.records.length)throw Error('duplicate');if(this.records.some(r=>r.lastOutcome==='running')){if(!this.save(this.records.map(r=>r.lastOutcome==='running'?{...r,lastOutcome:'interrupted'}:r)))this.pendingReset=true;}}
  catch(e){if(e.code!=='ENOENT')this.error='unreadable';}
 }
 save(records){
  if(this.error||!this.writer.attempt({version:1,records}))return false;this.records=records;return true;
 }
 propose(raw,schedule){
  this.pending=null;const url=watchUrl(raw);
  if(!url||!scheduleValid(schedule)||this.error)return {ok:false,reason:'invalid-url-or-schedule'};
  const p={id:this.makeId(),url,schedule:{...schedule},expiresAt:this.now()+300000};this.pending=p;return {ok:true,proposal:{...p,schedule:{...p.schedule}}};
 }
 confirm(id){
  const p=this.pending;if(!p||id&&id!==p.id||this.now()>=p.expiresAt)return {ok:false,reason:'expired-or-missing'};this.pending=null;
  const active=this.records.filter(r=>r.status==='active');if(active.length>=MAX||active.some(r=>r.url===p.url)||this.records.some(r=>r.id===p.id))return {ok:false,reason:'capacity-or-duplicate'};
  const watch={id:p.id,url:p.url,schedule:p.schedule,status:'active',nextAt:this.now(),lastOutcome:'never',lastHash:null,checkedAt:null,changedAt:null,changeCount:0,noticeCount:0,seenCount:0,lastSuccessAt:null,failureCount:0};
  return this.save([watch,...active,...this.records.filter(r=>r.status==='cancelled').slice(0,MAX-active.length-1)])?{ok:true,watch:{...watch}}:{ok:false,reason:'save-failed'};
 }
 discard(){this.pending=null;}
 cancel(id){const found=this.records.find(r=>r.id===id&&r.status==='active');return !!found&&this.save(this.records.map(r=>r.id===id?{...r,status:'cancelled'}:r));}
 list(){return {ok:!this.error,storage:this.writer.status(),pendingFinish:!!this.pendingFinish,records:this.records.map(r=>({...r,schedule:{...r.schedule}}))};}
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
 claim(){
  if(!this.retryPending())return null;const now=this.now();
  const r=this.records.filter(r=>r.status==='active'&&r.lastOutcome!=='running'&&r.nextAt<=now).sort((a,b)=>a.nextAt-b.nextAt)[0];if(!r)return null;
  const next={...r,lastOutcome:'running',nextAt:nextAt(now,r.schedule),checkedAt:now};
  return this.save(this.records.map(x=>x.id===r.id?next:x))?{...next}:null;
 }
 finish(id,hash){
  const r=this.records.find(x=>x.id===id&&x.status==='active'&&x.lastOutcome==='running');if(!r)return {ok:false,changed:false};
  const {changed,patch}=checks.finishCheck(r,hash,this.now(),{intervalMs:r.schedule.type==='interval'?r.schedule.minutes*60000:null});
  const ok=this.save(this.records.map(x=>x.id===id?{...r,...patch}:x));
  if(!ok)this.pendingFinish={id,checkedAt:r.checkedAt,patch};
  return {ok,changed:ok&&changed,outcome:ok?patch.lastOutcome:'pending-save'};
 }
 interrupt(id){
  const r=this.records.find(x=>x.id===id&&x.status==='active'&&x.lastOutcome==='running');if(!r)return false;
  const patch={lastOutcome:'interrupted'},ok=this.save(this.records.map(x=>x.id===id?{...x,...patch}:x));
  if(!ok)this.pendingFinish={id,checkedAt:r.checkedAt,patch};
  return ok;
 } claimNotices(){return this.error?{count:0,tasks:0}:alerts.claimNotices(this.records,r=>r.status==='active',records=>this.save(records));}
 acknowledge(id){return !this.error&&alerts.acknowledge(this.records,id,records=>this.save(records));}
 delay(){if(this.error)return null;if(this.pendingFinish||this.pendingReset||this.writer.remaining()>0)return Math.max(100,this.writer.remaining());const active=this.records.filter(r=>r.status==='active'&&r.lastOutcome!=='running');return this.error||!active.length?null:Math.max(100,Math.min(60000,Math.min(...active.map(r=>r.nextAt))-this.now()));}
}
function hashPreview(r){return r?.ok&&typeof r.text==='string'?crypto.createHash('sha256').update(JSON.stringify({title:r.title||'',text:r.text})).digest('hex'):null;}
function cadence(s){return s.type==='interval'?'每隔 '+s.minutes+' 分钟':'每天 '+String(s.hour).padStart(2,'0')+':'+String(s.minute).padStart(2,'0');}
function formatProposal(p){return '网页变化监控：'+p.url+'\n'+cadence(p.schedule)+'。确认后先建立公开文本预览哈希基线，只在预览有变化时提醒；不登录、不发送模型、不存原文。Lumi 运行时才检查；重启补一次，免打扰时只记录。\n输入「确认网页监控 '+p.id+'」或「取消待确认监控」。';}
function formatList(r){
 if(!r?.ok)return '网页监控不可用。';if(!r.records.length)return '暂无网页监控。示例：每隔 60 分钟检查网页变化 https://example.com/';
 const outcomes={never:'未执行',running:'检查中',baseline:'基线已建立',changed:'检测到变化',unchanged:'未变化',failed:'暂无法检查',interrupted:'上次中断'};
 return r.records.map(w=>w.id+' '+cadence(w.schedule)+' '+w.url+'：'+(w.status==='active'?'监控中':'已取消')+'；'+outcomes[w.lastOutcome]+'；累计变化 '+w.changeCount+' 次'+(w.changeCount>w.seenCount?'；未读 '+(w.changeCount-w.seenCount)+' 次':'')+(w.checkedAt!==null?'；最近尝试 '+new Date(w.checkedAt).toLocaleString('zh-CN'):'')+(w.lastSuccessAt!==null?'；最近成功核验 '+new Date(w.lastSuccessAt).toLocaleString('zh-CN'):'')+(w.status==='active'?'；下次 '+new Date(w.nextAt).toLocaleString('zh-CN'):'')).join('\n');
}
module.exports={AgentWebWatch,parseWebWatch,hashPreview,formatProposal,formatList,watchUrl};

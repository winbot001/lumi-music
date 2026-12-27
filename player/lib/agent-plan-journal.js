'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const STATES=new Set(['running','completed','stopped','cancelled','interrupted']);
const RECEIPTS=new Set(['completed','failed','blocked','dispatched','cancelled']);
const SAFE_QUERIES=new Set(['current','next','queue-count','progress','volume','mode']);
const RECOVERY_TTL=24*60*60*1000;
function remainingIndex(steps,receipts){
 const sorted=receipts.slice().sort((a,b)=>a.index-b.index);let next=0;
 for(const r of sorted){if(r.index!==next)return null;if(r.status==='completed')next++;else return r.status==='failed'&&r===sorted.at(-1)?next:null;}
 return next<steps.length?next:null;
}
function safeRecoveryStep(step){
 if(step?.tool==='computer-status')return {tool:'computer-status'};
 if(step?.tool==='player-query'&&SAFE_QUERIES.has(step.query))return {tool:'player-query',query:step.query};
 return null;
}
function normalizeRecovery(raw,steps,receipts,state){
 if(!['running','interrupted','stopped'].includes(state)||!Array.isArray(raw))return null;
 const start=remainingIndex(steps,receipts);
 if(start===null||raw.length!==steps.length-start||!raw.length)return null;
 const clean=raw.map(safeRecoveryStep);
 return clean.every((x,i)=>x&&x.tool===steps[start+i])?clean:null;
}
function buildRecovery(plan){
 if(!['running','stopped'].includes(plan?.state)||!Array.isArray(plan.steps)||!Array.isArray(plan.receipts))return null;
 const steps=plan.steps.map(s=>s.tool),start=remainingIndex(steps,plan.receipts);if(start===null)return null;
 const candidate=plan.steps.slice(start).map(s=>s.permission==='read-only'?safeRecoveryStep({tool:s.tool,query:s.args?.query}):null);
 return candidate.every(Boolean)?candidate:null;
}function sanitize(entry){
 if(!entry||typeof entry.id!=='string'||!/^[a-z0-9-]{1,40}$/i.test(entry.id)||!STATES.has(entry.state)||!Array.isArray(entry.steps)||entry.steps.length>6||!Array.isArray(entry.receipts))return null;
 const steps=entry.steps.filter(x=>typeof x==='string'&&/^[a-z-]{1,40}$/.test(x));
 if(steps.length!==entry.steps.length)return null;
 const receipts=entry.receipts.filter(r=>Number.isInteger(r?.index)&&r.index>=0&&r.index<steps.length&&RECEIPTS.has(r.status)).slice(0,6).map(r=>({index:r.index,status:r.status}));
 const recovery=normalizeRecovery(entry.recovery,steps,receipts,entry.state);
 return {id:entry.id,state:entry.state,steps,receipts,updatedAt:Number.isFinite(entry.updatedAt)?entry.updatedAt:0,recovery};
}
class AgentPlanJournal{
 constructor({dir,now=Date.now}){
  this.file=path.join(dir,'agent-plan-journal.json');this.now=now;this.entries=[];this.error=null;this.ignored=new Set();
  try{const data=JSON.parse(fs.readFileSync(this.file,'utf8'));if(data?.version!==1||!Array.isArray(data.entries)||data.entries.some(e=>!sanitize(e)))throw Error('invalid');this.entries=data.entries.map(sanitize).slice(0,30);
    if(this.entries.some(e=>e.state==='running')){if(!this.save(this.entries.map(e=>e.state==='running'?{...e,state:'interrupted'}:e)))this.error='save-failed';}
  }catch(e){if(e.code!=='ENOENT')this.error='unreadable';}
 }
 save(entries){
  if(this.error)return false;const tmp=this.file+'.tmp-'+crypto.randomUUID();
  try{fs.mkdirSync(path.dirname(this.file),{recursive:true});fs.writeFileSync(tmp,JSON.stringify({version:1,entries},null,2),'utf8');fs.renameSync(tmp,this.file);this.entries=entries;return true;}catch{try{fs.unlinkSync(tmp)}catch{}return false;}
 }
 record(plan){
  if(this.ignored.has(plan?.id))return false;
  const entry=sanitize({id:plan?.id,state:plan?.state,steps:plan?.steps?.map(s=>s.tool),receipts:plan?.receipts,recovery:buildRecovery(plan),updatedAt:this.now()});
  if(!entry)return false;
  return this.save([entry,...this.entries.filter(e=>e.id!==entry.id)].slice(0,30));
 }
 recovery(id){
  if(this.error||typeof id!=='string')return null;
  const e=this.entries.find(x=>x.id===id),age=this.now()-(e?.updatedAt||0);
  if(!e||!['interrupted','stopped'].includes(e.state)||age<0||age>=RECOVERY_TTL||!e.recovery?.length)return null;
  const safe=normalizeRecovery(e.recovery,e.steps,e.receipts,e.state);if(!safe)return null;
  return safe.map(s=>s.tool==='computer-status'?{tool:s.tool,args:{}}:{tool:s.tool,args:{query:s.query}});
 }
 consumeRecovery(id){if(!this.entries.some(e=>e.id===id&&e.recovery))return false;return this.save(this.entries.map(e=>e.id===id?{...e,recovery:null}:e));}
 list(){return {ok:!this.error,entries:this.entries.map(e=>({id:e.id,state:e.state,steps:[...e.steps],receipts:e.receipts.map(r=>({...r})),updatedAt:e.updatedAt,recoverable:!!this.recovery(e.id)}))};}
 clear(){const ids=this.entries.map(e=>e.id);const ok=this.save([]);if(ok)this.ignored=new Set([...this.ignored,...ids].slice(-60));return ok;}
}
function formatJournal(j){
 if(!j?.ok)return '执行记录不可用。';
 const labels={running:'运行中',completed:'已完成',stopped:'已停止',cancelled:'已取消',interrupted:'上次中断，需重新核对'};
 const toolLabels={'file-create':'文件新建','file-read':'文件读取','file-search':'文本检索','file-list':'目录列表','player-query':'播放状态查询','player-action':'音乐/专注控制','ensure-volume':'音量目标检查','computer-status':'电脑状态','web-read':'网页读取','browser-open':'浏览器打开','app-open':'应用打开','memory-search':'记忆检索','window-list':'窗口标题'};
 const receipt={completed:'完成',failed:'失败',blocked:'阻止',dispatched:'未确认',cancelled:'取消'};
 if(!j.entries.length)return '暂无任务执行记录。';
 return j.entries.slice(0,10).map(e=>e.id+' '+labels[e.state]+'：'+e.steps.map((s,i)=>(toolLabels[s]||s)+' '+(receipt[e.receipts.find(r=>r.index===i)?.status]||'未执行')).join('；')+(e.recoverable?'；可恢复只读检查（输入「恢复中断计划 '+e.id+'」）':'')).join('\n')+'\n本记录只保存步骤类型、状态和固定只读检查参数，不含任务正文、文件内容或截图。中断不会自动重放，恢复仍需确认。';
}
module.exports={AgentPlanJournal,formatJournal};

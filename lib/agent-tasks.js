'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const {createJobWriter}=require('./agent-job-writer');
const { containsSecret } = require('./agent-memory');
const MAX_TASKS = 100, MAX_MINUTES = 10080;
const STATES = new Set(['pending','due','completed','cancelled']);

function clean(value) { return typeof value === 'string' ? value.normalize('NFKC').replace(/[\u0000-\u001f\u007f]/g,' ').replace(/\s+/g,' ').trim() : ''; }
function clockNumber(value){if(/^\d{1,2}$/u.test(value))return Number(value);const digits={零:0,一:1,二:2,两:2,三:3,四:4,五:5,六:6,七:7,八:8,九:9};if(Object.hasOwn(digits,value))return digits[value];const parts=value.split('十');if(parts.length===2){const tens=parts[0]?digits[parts[0]]:1,ones=parts[1]?digits[parts[1]]:0;return Number.isInteger(tens)&&Number.isInteger(ones)?tens*10+ones:NaN;}return NaN;}
function parseAbsoluteReminder(text,now){
 // Parse the complete clock before looking for a title. Never backtrack
 // into a clock token to manufacture a nonempty reminder title.
 const first=text.startsWith('提醒我');
 const input=first?text.slice('提醒我'.length).trimStart():text;
 const a=/^(今天|明天|后天|今晚|明晚|明早)\s*(凌晨|早上|上午|中午|下午|晚上|晚间)?\s*([0-9零一二两三四五六七八九十]+)(?:(:)([0-9]+)|点(?:(半)|(一刻钟?|三刻钟?)|([0-9零一二两三四五六七八九十]+)分?)?)/u.exec(input);
 if(!a)return null;
 const rest=input.slice(a[0].length);
 if(!first&&!/提醒我/u.test(rest))return null;
 if(!first&&!rest.trimStart().startsWith('提醒我'))return /^[0-9:刻半]/u.test(rest)?{kind:'need-time'}:null;
 // An attached time-like suffix indicates an unsupported or malformed clock.
 if(first&&/^[0-9:刻半]/u.test(rest))return {kind:'need-time'};
 const msg=first?rest:rest.trimStart().slice('提醒我'.length);
 const [,day,periodRaw,h,colon,colonMinute,half,quarter,minuteRaw]=a;
 const period=periodRaw||(/晚$/u.test(day)?'晚上':day==='明早'?'早上':'');
 let hour=clockNumber(h),minute=half?30:quarter?(quarter.startsWith('一')?15:45):colon?Number(colonMinute):minuteRaw?clockNumber(minuteRaw):0;
 if(colon&&colonMinute.length!==2||!Number.isInteger(hour)||!Number.isInteger(minute)||hour<0||hour>23||minute<0||minute>59||(!period&&!colon&&hour>=1&&hour<=12))return {kind:'need-time'};
 if(period){
   if(hour>12||hour===0&&!['凌晨','早上','上午'].includes(period)||hour===12&&['早上','上午','晚上','晚间'].includes(period))return {kind:'need-time'};
   if(period==='中午'&&![11,12,1,2].includes(hour))return {kind:'need-time'};
   if(['下午','晚上','晚间'].includes(period)&&hour<12)hour+=12;else if(period==='中午'&&hour<11)hour+=12;else if(period==='凌晨'&&hour===12)hour=0;
 }
 const date=new Date(now),days=day.startsWith('明')?1:day==='后天'?2:0;date.setDate(date.getDate()+days);date.setHours(hour,minute,0,0);
 const dueAt=date.getTime(),task=clean(msg);if(!Number.isFinite(dueAt)||dueAt<=now||!task)return {kind:'need-time'};
 return {kind:'create-at',dueAt,text:task};
}
function parseTaskCommand(raw,now=Date.now()) {
  const text = clean(raw).replace(/^(?:Lumi|小露)[，,\s]*/i,'').replace(/^(?:(?:请(?:你)?|帮我|麻烦(?:你)?)\s*){1,3}/u,'').replace(/[。！!]+$/g,'');
  if (/^(?:查看提醒|查看任务|我的提醒|待办提醒)[?？]?$/.test(text)) return { kind:'list' };
  const cancel = /^(?:请\s*)?取消提醒[：:，,\s]*(.+)$/.exec(text);
  if (cancel) return {kind:'cancel',text:clean(cancel[1])};
  const first = /^(?:请\s*)?提醒我\s*(\d{1,5})\s*(分钟|小时)后\s*(.+)$/.exec(text);
  const second = /^(\d{1,5})\s*(分钟|小时)后\s*(?:请\s*)?提醒我\s*(.+)$/.exec(text);
  const m = first || second;
  if (m) return {kind:'create', minutes:Number(m[1])*(m[2]==='小时'?60:1),text:clean(m[3])};
  const absolute=parseAbsoluteReminder(text,now);if(absolute)return absolute;
  if (/^提醒我/.test(text)) return {kind:'need-time'};
  return null;
}

function normalizeTask(raw) {
  if (!raw || typeof raw.id !=='string' || !/^[\w-]{1,80}$/.test(raw.id)) return null;
  const text=clean(raw.text);
  if (!text || text.length>160 || containsSecret(text) || !Number.isFinite(raw.dueAt) || !STATES.has(raw.status)) return null;
  return {id:raw.id,text,dueAt:raw.dueAt,status:raw.status,createdAt:Number.isFinite(raw.createdAt)?raw.createdAt:0,
    attemptedAt:Number.isFinite(raw.attemptedAt)?raw.attemptedAt:null,
    delivery:['shown','unavailable','suppressed','unknown'].includes(raw.delivery)?raw.delivery:'unknown'};
}

class AgentTasks {
  constructor({dir,now=Date.now,makeId=crypto.randomUUID,write}={}) {
    if (!dir) throw new TypeError('dir required');
    this.file=path.join(dir,'agent-tasks.json'); this.dir=dir; this.now=now; this.makeId=makeId;
    this.tasks=[]; this.error='';this.writer=createJobWriter({file:this.file,now,write});
    try {
      const raw=JSON.parse(fs.readFileSync(this.file,'utf8').replace(/^\uFEFF/,''));
      if (raw?.version!==1 || !Array.isArray(raw.tasks)) throw Error('invalid');
      const seen=new Set(); this.tasks=raw.tasks.map(normalizeTask).filter(t=>{if(!t||seen.has(t.id))return false;seen.add(t.id);return true}).slice(0,MAX_TASKS);
    } catch(e) { if(e?.code!=='ENOENT')this.error='unreadable'; }
  }
  list() {
    return {ok:!this.error,reason:this.error||'ok',storage:this.writer.status(),tasks:this.tasks.map(t=>({...t})).sort((a,b)=>a.dueAt-b.dueAt)};
  }
  save(tasks) {
    if(this.error||!this.writer.attempt({version:1,tasks}))return false;
    this.tasks=tasks;return true;
  }
  create(text,minutes) {
    if(!Number.isInteger(minutes)||minutes<1||minutes>MAX_MINUTES)return {ok:false,reason:'invalid-input'};
    return this.createAt(text,this.now()+minutes*60000);
  }
  createAt(text,dueAt){
    if(this.error)return {ok:false,reason:this.error};
    const msg=clean(text),now=this.now();
    if(!msg||msg.length>160||containsSecret(msg)||!Number.isFinite(dueAt)||dueAt<=now||dueAt-now>MAX_MINUTES*60000)return {ok:false,reason:'invalid-input'};
    const existing=this.tasks.filter(t=>t.status==='pending'||t.status==='due');
    if(existing.length>=MAX_TASKS)return {ok:false,reason:'capacity'};
    const duplicate=existing.find(t=>t.text===msg&&t.dueAt===dueAt);if(duplicate)return {ok:true,task:{...duplicate},duplicate:true};
    const task={id:this.makeId(),text:msg,dueAt,status:'pending',createdAt:now,attemptedAt:null,delivery:'unknown'};
    if(!normalizeTask(task))return {ok:false,reason:'invalid-input'};
    const recent=this.tasks.filter(t=>t.status==='completed'||t.status==='cancelled').slice(-(MAX_TASKS-existing.length-1));
    const next=[...existing,...(MAX_TASKS-existing.length-1?recent:[]),task];
    return this.save(next)?{ok:true,task:{...task}}:{ok:false,reason:'save-failed'};
  }
  change(id,status) {
    if(!['cancelled','completed'].includes(status))return {ok:false,reason:'invalid-status'};
    const task=this.tasks.find(t=>t.id===id&&(t.status==='pending'||t.status==='due'));
    if(!task)return {ok:false,reason:'not-found'};
    const updated={...task,status};
    return this.save(this.tasks.map(t=>t.id===id?updated:t))?{ok:true,task:updated}:{ok:false,reason:'save-failed'};
  }
  cancelText(value) {
    const matches=this.tasks.filter(t=>(t.status==='pending'||t.status==='due')&&t.text===clean(value));
    return matches.length===1?this.change(matches[0].id,'cancelled'):{ok:false,reason:matches.length?'ambiguous':'not-found'};
  }
  poll(now=this.now()) {
    const due=this.tasks.filter(t=>t.status==='pending'&&t.dueAt<=now);
    if(!due.length)return {ok:!this.error,changed:false};
    const ids=new Set(due.map(t=>t.id));
    const ok=this.save(this.tasks.map(t=>ids.has(t.id)?{...t,status:'due'}:t));
    return {ok,changed:ok};
  }
  // Persist an attempt before the OS notification. After a crash we cannot
  // prove a notification was delivered, so the due record stays visible and
  // is not automatically attempted a second time.
  claimNext(canAnnounce, now=this.now()) {
    if(this.error||!canAnnounce)return null;
    const task=this.tasks.filter(t=>t.status==='due'&&t.attemptedAt===null).sort((a,b)=>a.dueAt-b.dueAt)[0];
    if(!task)return null;
    const updated={...task,attemptedAt:now,delivery:'unknown'};
    return this.save(this.tasks.map(t=>t.id===task.id?updated:t))?updated:null;
  }
  markDelivery(id,delivery) {
    if(!['shown','unavailable','suppressed'].includes(delivery))return false;
    const task=this.tasks.find(t=>t.id===id&&t.attemptedAt!==null);
    return !!task&&this.save(this.tasks.map(t=>t.id===id?{...t,delivery}:t));
  }
  nextDelay(canAnnounce, now=this.now(), dueDelay=3200) {
    if(this.error)return null;
    if(this.writer.remaining()>0)return this.writer.remaining();
    const due=canAnnounce&&this.tasks.some(t=>t.status==='due'&&t.attemptedAt===null);
    const pending=this.tasks.filter(t=>t.status==='pending');
    const waits=[];
    if(due)waits.push(Number.isFinite(dueDelay)?Math.max(20,dueDelay):3200);
    if(pending.length)waits.push(Math.max(20,Math.min(60000,Math.min(...pending.map(t=>t.dueAt))-now)));
    return waits.length?Math.min(...waits):null;
  }
}

// Preflight before the durable claim: cooldown delays an unclaimed reminder,
// but an already claimed OS dispatch is still never repeated after restart.
function runReminderTick({tasks,canAnnounce,preflight,present,publish=()=>{}}) {
  const polled=tasks.poll();
  if(polled.changed)publish();
  if(!polled.ok)return tasks.nextDelay(false);
  const decision=canAnnounce?preflight():null;
  const cooldown=decision?.reason==='cooldown';
  const claimed=tasks.claimNext(canAnnounce&&decision?.notify===true);
  if(claimed){
    const outcome=present(claimed);
    tasks.markDelivery(claimed.id,outcome?.shown?'shown':outcome?.reason==='unsupported'?'unavailable':'suppressed');
    publish();
  }
  const retry=Number.isFinite(decision?.retryInMs)?Math.max(20,decision.retryInMs):3200;
  return tasks.nextDelay(canAnnounce&&(decision?.notify===true||cooldown),undefined,cooldown?retry:3200);
}
function formatTaskResult(command,result) {
  if(command.kind==='need-time')return '请告诉我多久后或具体钟点，需尚未过去，例如：10分钟后提醒我喝水，或明天下午3点提醒我开会。';
  if(!result?.ok)return result?.reason==='ambiguous'?'有多条同名提醒，请在任务面板选择要取消的那条。':'这次没有修改提醒，请检查内容与时间。提醒范围为 1 分钟至 7 天，不能保存敏感信息。';
  if(command.kind==='create'||command.kind==='create-at')return '已安排本地提醒：'+result.task.text+'（'+new Date(result.task.dueAt).toLocaleString('zh-CN')+'）。Lumi 关闭时不会通知，下次打开会处理到期事项。';
  if(command.kind==='cancel')return '已取消这条提醒。';
  const active=result.tasks.filter(t=>t.status==='pending'||t.status==='due');
  return active.length?'当前 '+active.length+' 条提醒：\n'+active.map(t=>(t.status==='due'?'已到期':'待提醒')+' · '+t.text+' · '+new Date(t.dueAt).toLocaleString('zh-CN')).join('\n'):'目前没有待处理提醒。';
}

module.exports={AgentTasks,parseTaskCommand,formatTaskResult,runReminderTick,MAX_MINUTES};

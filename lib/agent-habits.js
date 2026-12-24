'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const DAY=86400000;
const defaults=()=>({version:1,enabled:false,proactive:false,entries:[],lastSuggestionAt:0,pendingSuggestion:null});
function dayKey(now){const d=new Date(now);return d.getFullYear()+'-'+(d.getMonth()+1)+'-'+d.getDate();}
function bucket(action,args){
 if(action==='volume-set'&&Number.isFinite(args?.volume)&&args.volume>=0&&args.volume<=1)return {kind:'volume',value:Math.round(args.volume*20)*5};
 if(action==='focus-start'&&Number.isInteger(args?.minutes)&&args.minutes>=1&&args.minutes<=180)return {kind:'focus',value:Math.round(args.minutes/5)*5||5};
 return null;
}
function validEntry(e){return e&&['volume','focus'].includes(e.kind)&&Number.isInteger(e.value)&&e.value>=0&&e.value<=180&&Number.isInteger(e.count)&&e.count>0&&e.count<=10000&&Number.isInteger(e.days)&&e.days>=1&&e.days<=e.count&&typeof e.lastDay==='string'&&/^\d{4}-\d{1,2}-\d{1,2}$/.test(e.lastDay);}
function validSuggestion(p){return p&&typeof p.id==='string'&&['volume','focus'].includes(p.kind)&&Number.isInteger(p.value)&&p.value>=0&&p.value<=180&&Number.isFinite(p.expiresAt);}
function suggestionText(e){return e.kind==='focus'?'你有多次选择 '+e.value+' 分钟专注，是否继续用这个时长？':'你有多次把音量设为 '+e.value+'%，需要时可以设为这个音量。';}
class AgentHabits {
 constructor({dir,now=Date.now}){
  this.file=path.join(dir,'agent-habits.json');this.now=now;this.data=defaults();this.error=null;
  try{const r=JSON.parse(fs.readFileSync(this.file,'utf8'));if(r?.version!==1||typeof r.enabled!=='boolean'||typeof r.proactive!=='boolean'||!Array.isArray(r.entries)||!r.entries.every(validEntry))throw Error('invalid');this.data={version:1,enabled:r.enabled,proactive:r.proactive,entries:r.entries.slice(0,40).map(e=>({kind:e.kind,value:e.value,count:e.count,days:e.days,lastDay:e.lastDay})),lastSuggestionAt:Number.isFinite(r.lastSuggestionAt)?r.lastSuggestionAt:0,pendingSuggestion:validSuggestion(r.pendingSuggestion)?{...r.pendingSuggestion}:null};}catch(e){if(e.code!=='ENOENT')this.error='unreadable';}
 }
 save(next){
  if(this.error)return false;const tmp=this.file+'.tmp-'+crypto.randomUUID();
  try{fs.mkdirSync(path.dirname(this.file),{recursive:true});fs.writeFileSync(tmp,JSON.stringify(next,null,2),'utf8');fs.renameSync(tmp,this.file);this.data=next;return true;}catch{try{fs.unlinkSync(tmp)}catch{}return false;}
 }
 settings({enabled=this.data.enabled,proactive=this.data.proactive}={}){
  return this.save({...this.data,enabled:!!enabled,proactive:!!proactive,pendingSuggestion:enabled&&proactive?this.data.pendingSuggestion:null});
 }
 list(){return {ok:!this.error,enabled:this.data.enabled,proactive:this.data.proactive,entries:this.data.entries.map(({kind,value,count,days})=>({kind,value,count,days})).sort((a,b)=>b.count-a.count)};}
 clear(){
  if(this.error)return false;return this.save({...this.data,entries:[],lastSuggestionAt:0,pendingSuggestion:null});
 }
 observe(action,args){
  if(!this.data.enabled||this.error)return false;
  const b=bucket(action,args);if(!b)return false;
  const day=dayKey(this.now()),entries=this.data.entries.map(e=>({...e}));let e=entries.find(e=>e.kind===b.kind&&e.value===b.value);
  if(!e){if(entries.length>=40)entries.sort((a,b)=>b.count-a.count).pop();e={...b,count:0,days:0,lastDay:''};entries.push(e);}
  if(e.count>=10000)return false;
  e.count++;if(e.lastDay!==day){e.days++;e.lastDay=day;}
  return this.save({...this.data,entries});
 }
 pending(){
   const p=this.data.pendingSuggestion;
   if(!this.error&&this.data.enabled&&this.data.proactive&&validSuggestion(p)&&this.now()<p.expiresAt&&this.data.entries.some(e=>e.kind===p.kind&&e.value===p.value&&e.days>=3&&e.count>=3))return {...p,message:suggestionText(p)};
   return null;
 }
 takeSuggestion(){const p=this.pending();if(!p||!this.save({...this.data,pendingSuggestion:null}))return null;return p;}
 discardSuggestion(){return this.save({...this.data,pendingSuggestion:null});}
 claimSuggestion({allowed=false}={}){
  if(!allowed||!this.data.enabled||!this.data.proactive||this.error)return null;
  const now=this.now();if(this.data.lastSuggestionAt&&now-this.data.lastSuggestionAt<3*DAY)return null;
  const e=this.data.entries.filter(x=>x.days>=3&&x.count>=3).sort((a,b)=>b.days-a.days||b.count-a.count)[0];
  if(!e)return null;
  if(!this.save({...this.data,lastSuggestionAt:now,pendingSuggestion:{id:crypto.randomUUID(),kind:e.kind,value:e.value,expiresAt:now+DAY}}))return null;
  return suggestionText(e)+' 输入「查看主动建议」，确认后才执行。';
 }
}
function parseHabitControl(t){
 if(typeof t!=='string')return null;
 const v=t.trim().replace(/[。！!]+$/,'');
 return ({'开启习惯学习':'enable','关闭习惯学习':'disable','查看习惯':'list','清除习惯':'clear','开启主动建议':'enable-proactive','关闭主动建议':'disable-proactive','查看主动建议':'suggestion','采纳建议':'accept-suggestion','忽略建议':'discard-suggestion','按常用音量':'use-volume','按常用专注时长':'use-focus'})[v]||null;
}
function formatHabits(h){
 if(!h?.ok)return '习惯数据暂不可用。';
 return '习惯学习：'+(h.enabled?'已开启':'已关闭')+'；主动建议：'+(h.proactive?'已开启':'已关闭')+'。'+(h.entries.length?'\n'+h.entries.slice(0,8).map(e=>(e.kind==='volume'?'音量 '+e.value+'%':'专注 '+e.value+' 分钟')+'：'+e.count+' 次、'+e.days+' 天').join('\n'):'暂无足够的本地习惯记录。')+'\n仅保留粗粒度成功动作，不记录对话原文、文件内容或密钥。';
}
module.exports={AgentHabits,parseHabitControl,formatHabits};

'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {createJobWriter}=require('./agent-job-writer'),{containsSecret}=require('./agent-memory');
const MAX=12,QUERIES=new Set(['current','next','queue-count','progress','volume','mode']);
function validName(raw){if(typeof raw!=='string')return null;const t=raw.normalize('NFKC').trim();return t.length>=1&&t.length<=32&&!/[\u0000-\u001f\u007f]/.test(t)&&!containsSecret(t)?t:null;}
function safePresetStep(step){
 const tool=step?.tool,a=step?.args;
 if(tool==='computer-status')return {tool,args:{}};
 if(tool==='player-query'&&QUERIES.has(a?.query))return {tool,args:{query:a.query}};
 if(tool==='ensure-volume'&&Number.isInteger(a?.percent)&&a.percent>=0&&a.percent<=100)return {tool,args:{percent:a.percent}};
 if(tool==='player-action'){
  if(a?.action==='volume-set'&&Number.isFinite(a.args?.volume)&&a.args.volume>=0&&a.args.volume<=1)return {tool,args:{action:'volume-set',args:{volume:a.args.volume}}};
  if(a?.action==='focus-start'&&Number.isInteger(a.args?.minutes)&&a.args.minutes>=1&&a.args.minutes<=180)return {tool,args:{action:'focus-start',args:{minutes:a.args.minutes}}};
  if(a?.action==='focus-stop')return {tool,args:{action:'focus-stop',args:{}}};
 }
 return null;
}
function stepLabel(s){
 if(s.tool==='computer-status')return '检查电脑状态';
 if(s.tool==='player-query')return '查询播放器'+({current:'当前曲目',next:'下一曲', 'queue-count':'队列',progress:'进度',volume:'音量',mode:'播放模式'}[s.args.query]||'状态');
 if(s.tool==='ensure-volume')return '确保音量至少 '+s.args.percent+'%';
 if(s.args.action==='volume-set')return '设置音量 '+Math.round(s.args.args.volume*100)+'%';
 if(s.args.action==='focus-start')return '开始专注 '+s.args.args.minutes+' 分钟';
 return '结束专注';
}
function parsePreset(raw){
 if(typeof raw!=='string')return null;const t=raw.trim();let m=t.match(/^保存当前计划[：:\s]+(.+)$/u);
 if(m)return {kind:'save',name:m[1].trim()};
 m=t.match(/^(?:使用计划预设|使用预设)[：:\s]+(.+)$/u);if(m)return {kind:'use',name:m[1].trim()};
 m=t.match(/^删除计划预设[：:\s]+(.+)$/u);if(m)return {kind:'delete',name:m[1].trim()};
 if(t==='查看计划预设')return {kind:'list'};if(t.startsWith('保存当前计划'))return {kind:'save',name:''};if(t.startsWith('使用计划预设')||t.startsWith('使用预设'))return {kind:'use',name:''};if(t.startsWith('删除计划预设'))return {kind:'delete',name:''};
 return null;
}
function normalize(raw){
 if(!raw||typeof raw.id!=='string'||!/^[a-z0-9-]{1,80}$/i.test(raw.id)||!validName(raw.name)||!Array.isArray(raw.steps)||!raw.steps.length||raw.steps.length>6)return null;
 const steps=raw.steps.map(safePresetStep);if(steps.some(s=>!s))return null;
 return {id:raw.id,name:validName(raw.name),steps,createdAt:Number.isFinite(raw.createdAt)?raw.createdAt:0};
}
class AgentPresets{
 constructor({dir,now=Date.now,makeId=()=>crypto.randomUUID().slice(0,12),write}){
  this.file=path.join(dir,'agent-presets.json');this.now=now;this.makeId=makeId;this.records=[];this.error=null;this.writer=createJobWriter({file:this.file,now,write});
  try{const j=JSON.parse(fs.readFileSync(this.file,'utf8'));if(j?.version!==1||!Array.isArray(j.records)||j.records.length>MAX||j.records.some(x=>!normalize(x)))throw Error('invalid');this.records=j.records.map(normalize);if(new Set(this.records.map(x=>x.name.toLowerCase())).size!==this.records.length||new Set(this.records.map(x=>x.id)).size!==this.records.length)throw Error('duplicate');}catch(e){if(e.code!=='ENOENT')this.error='unreadable';}
 }
 save(records){if(this.error||!this.writer.attempt({version:1,records}))return false;this.records=records;return true;}
 add(name,plan){
  const n=validName(name);if(!n||this.error||!plan||!['awaiting-confirmation','completed'].includes(plan.state)||!Array.isArray(plan.steps)||!plan.steps.length||plan.steps.length>6)return {ok:false,reason:'invalid-or-no-plan'};
  if(this.records.some(r=>r.name.toLowerCase()===n.toLowerCase()))return {ok:false,reason:'already-exists'};
  if(this.records.length>=MAX)return {ok:false,reason:'capacity'};
  const steps=plan.steps.map(safePresetStep);if(steps.some(s=>!s))return {ok:false,reason:'unsupported-step'};
  const r=normalize({id:this.makeId(),name:n,steps,createdAt:this.now()});if(!r||this.records.some(x=>x.id===r.id))return {ok:false,reason:'invalid-id'};
  return this.save([...this.records,r])?{ok:true,preset:{name:r.name,labels:r.steps.map(stepLabel)}}:{ok:false,reason:'save-failed'};
 }
 list(){return {ok:!this.error,presets:this.records.map(r=>({name:r.name,labels:r.steps.map(stepLabel),createdAt:r.createdAt}))};}
 use(name){const n=validName(name),r=n&&!this.error?this.records.find(x=>x.name.toLowerCase()===n.toLowerCase()):null;return r?{name:r.name,steps:r.steps.map(safePresetStep)}:null;}
 delete(name){const r=this.use(name);return !!r&&this.save(this.records.filter(x=>x.name!==r.name));}
}
function formatPresets(result){if(!result?.ok)return '计划预设不可读取，原文件未覆盖。';return result.presets.length?result.presets.map(p=>p.name+'：'+p.labels.join(' → ')).join('\n')+'\n使用预设会重新生成计划，仍需你确认。':'还没有计划预设。可先提出本地计划，再说「保存当前计划：工作模式」。';}
module.exports={AgentPresets,parsePreset,safePresetStep,formatPresets};
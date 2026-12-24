'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {containsSecret}=require('./agent-memory');
const MAX_SESSIONS=30,MAX_TURNS=40,MAX_BYTES=2*1024*1024;
const idOk=id=>typeof id==='string'&&/^[a-z0-9-]{1,40}$/i.test(id);
const clean=(v,n)=>typeof v==='string'?v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g,'').slice(0,n):'';
const sensitive=text=>containsSecret(text)||/(?:手机号|身份证|银行卡|验证码|密钥|私密|口令|api[ _-]*key|password|token|secret|[a-z0-9_-]{16,}\.[a-z0-9_-]{16,}\.[a-z0-9_-]{12,})/i.test(text);
function safeSource(item){
 if(!item||typeof item.url!=='string')return null;
 try{const u=new URL(item.url);if(!['http:','https:'].includes(u.protocol)||u.username||u.password||u.href.length>1000)return null;return {title:clean(item.title,160),url:u.href};}catch{return null;}
}
function persistableSources(sources){return sources.filter(s=>{try{const u=new URL(s.url);return u.protocol==='https:'&&!u.search&&!u.hash&&!sensitive(s.title+' '+s.url)&&!['localhost','127.0.0.1','::1'].includes(u.hostname)&&!/^\d+\./.test(u.hostname)&&!u.hostname.endsWith('.local');}catch{return false;}});}
function normalizeTurn(raw){
 if(!raw||typeof raw!=='object')return null;
 const question=clean(raw.question,1200),display=clean(raw.display,1200)||question,reply=clean(raw.reply,12000);
 if(!question.trim()||!reply.trim())return null;
 return {question,display,reply,sources:(Array.isArray(raw.sources)?raw.sources:[]).slice(0,5).map(safeSource).filter(Boolean),plain:raw.plain===true,notice:clean(raw.notice,500),ordinary:raw.ordinary===true,aborted:raw.aborted===true};
}
function canPersist(t){return t.ordinary&&!t.aborted&&!sensitive(t.question+' '+t.display+' '+t.reply+' '+t.notice);}
function sanitizeSaved(t){return canPersist(t)?{question:t.question,display:t.display,reply:t.reply,sources:persistableSources(t.sources),plain:false,notice:'',ordinary:true,aborted:false}:null;}
function titleOf(turns){const item=turns.find(t=>!sensitive(t.display));return item?item.display.replace(/\s+/g,' ').slice(0,30):'新对话';}
function makeChatSessions({dir,protect,unprotect,now=Date.now,makeId=()=>crypto.randomUUID().slice(0,16),write,remove}={}){
 if(!dir)throw new TypeError('session directory required');
 const file=path.join(dir,'chat-sessions.enc.json');
 const writer=write||((data)=>{const tmp=file+'.tmp-'+crypto.randomUUID();try{fs.writeFileSync(tmp,data,'utf8');fs.renameSync(tmp,file);return true;}catch{try{fs.unlinkSync(tmp);}catch{}return false;}});
 const remover=remove||(()=>{try{fs.unlinkSync(file);return true;}catch(e){return e?.code==='ENOENT';}});
 let sessions=[],activeId=null,enabled=false,error='';
 const clone=o=>JSON.parse(JSON.stringify(o));
 const active=()=>sessions.find(s=>s.id===activeId);
 function newBlank(){const id=String(makeId());if(!idOk(id)||sessions.some(s=>s.id===id))throw Error('invalid session id');const date=now();sessions.unshift({id,createdAt:date,updatedAt:date,turns:[]});activeId=id;}
 try{
   if(fs.existsSync(file)){
    enabled=true;const st=fs.statSync(file);if(st.size>MAX_BYTES)throw Error('oversize');
    const envelope=JSON.parse(fs.readFileSync(file,'utf8'));if(envelope?.version!==1||typeof envelope.sealed!=='string')throw Error('format');
    const data=JSON.parse(unprotect(envelope.sealed));
    if(data?.version!==1||!Array.isArray(data.sessions)||data.sessions.length>MAX_SESSIONS)throw Error('invalid');
    const seen=new Set();
    sessions=data.sessions.map(s=>{
      if(!idOk(s.id)||seen.has(s.id)||!Number.isFinite(s.createdAt)||!Number.isFinite(s.updatedAt)||!Array.isArray(s.turns)||s.turns.length>MAX_TURNS)throw Error('invalid session');seen.add(s.id);
      const turns=s.turns.map(normalizeTurn);if(turns.some(t=>!t||!canPersist(t)))throw Error('invalid saved turn');
      return {id:s.id,createdAt:s.createdAt,updatedAt:s.updatedAt,turns:turns.map(sanitizeSaved)};
    }).filter(s=>s.turns.length);
   }
 }catch{enabled=true;error='unreadable';sessions=[];}
 newBlank(); // Never automatically restore saved chat into the remote-model context.
 function meta(){return {ok:true,activeId,enabled,error,sessions:sessions.map(s=>({id:s.id,title:titleOf(s.turns),count:s.turns.length,updatedAt:s.updatedAt})),limit:MAX_SESSIONS};}
 function snapshot(){return {...meta(),turns:clone(active()?.turns||[])};}
 function context(){return (active()?.turns||[]).filter(canPersist).slice(-8).flatMap(t=>[{role:'user',content:t.question},{role:'assistant',content:t.reply}]);}
 function save(){
  if(error==='unreadable')return false;
  try{
   const safe=sessions.map(s=>({id:s.id,createdAt:s.createdAt,updatedAt:s.updatedAt,turns:s.turns.map(sanitizeSaved).filter(Boolean)})).filter(s=>s.turns.length);
   if(safe.length>MAX_SESSIONS)throw Error('limit');
   const payload=JSON.stringify({version:1,sessions:safe});const sealed=protect(payload);
   if(typeof sealed!=='string'||!sealed.length||sealed===payload)throw Error('invalid ciphertext');
   const encoded=JSON.stringify({version:1,sealed});if(Buffer.byteLength(encoded,'utf8')>MAX_BYTES)throw Error('capacity');
   if(!writer(encoded))throw Error('write');
   error='';return true;
  }catch{error='save-failed';return false;}
 }
 function persistence(value){
  if(typeof value!=='boolean')return {ok:false,reason:'invalid'};
  if(value){if(!save())return {...meta(),ok:false,reason:error};enabled=true;}
  else{if(!remover())return {...meta(),ok:false,reason:'delete-failed'};enabled=false;error='';}
  return snapshot();
 }
 function create(){
  if(!active()?.turns.length)return snapshot();
  if(sessions.length>=MAX_SESSIONS+1||sessions.filter(s=>s.turns.length).length>=MAX_SESSIONS)return {...snapshot(),ok:false,reason:'capacity'};
  newBlank();return snapshot();
 }
 function select(id){if(!idOk(id)||!sessions.some(s=>s.id===id))return {...snapshot(),ok:false,reason:'unknown-session'};const old=active();activeId=id;if(old&&old.id!==id&&!old.turns.length)sessions=sessions.filter(s=>s.id!==old.id);return snapshot();}
 function deleteActive(id){
  if(id!==activeId||!active())return {...snapshot(),ok:false,reason:'not-active'};
  const before=clone(sessions),prior=activeId;sessions=sessions.filter(s=>s.id!==id);newBlank();
  if(enabled&&!save()){sessions=before;activeId=prior;return {...snapshot(),ok:false,reason:'save-failed'};}
  return snapshot();
 }
 function clearActive(){const s=active();if(!s)return {...snapshot(),ok:false};const before=clone(s.turns);s.turns=[];s.updatedAt=now();if(enabled&&!save()){s.turns=before;return {...snapshot(),ok:false,reason:'save-failed'};}return snapshot();}
 function record(id,raw){if(id!==activeId)return false;const t=normalizeTurn(raw);if(!t)return false;const s=active();if(!s)return false;s.turns.push(t);if(s.turns.length>MAX_TURNS)s.turns.shift();s.updatedAt=now();if(enabled)save();return true;}
 return Object.freeze({meta,snapshot,context,create,select,deleteActive,clearActive,record,persistence});
}
module.exports={makeChatSessions,normalizeTurn,canPersist,MAX_SESSIONS,MAX_TURNS};

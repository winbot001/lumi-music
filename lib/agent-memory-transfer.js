'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {cleanText,containsSecret,LIMIT,MAX_TEXT}=require('./agent-memory');
const FORMAT='lumi-explicit-memory',MAX_BYTES=32768;
function digest(entries){return crypto.createHash('sha256').update(JSON.stringify(entries)).digest('hex');}
function safeText(raw){if(typeof raw!=='string')return null;const t=cleanText(raw);return t&&t.length<=MAX_TEXT&&!containsSecret(t)?t:null;}
function readExport(file){
 if(typeof file!=='string'||!path.isAbsolute(file)||path.extname(file).toLowerCase()!=='.json')return null;
 let fd=null;
 try{
  const st=fs.lstatSync(file);if(st.isSymbolicLink()||!st.isFile()||st.nlink>1||st.size>MAX_BYTES)return null;
  fd=fs.openSync(file,'r');const post=fs.fstatSync(fd);if(!post.isFile()||post.nlink>1||post.size!==st.size||post.ino!==st.ino||post.dev!==st.dev||post.mtimeMs!==st.mtimeMs)return null;
  const bytes=Buffer.alloc(post.size);let off=0;while(off<bytes.length){const n=fs.readSync(fd,bytes,off,bytes.length-off,off);if(!n)return null;off+=n;}
  const end=fs.fstatSync(fd);if(end.size!==post.size||end.mtimeMs!==post.mtimeMs||end.nlink>1)return null;
  const text=bytes.toString('utf8');if(!Buffer.from(text,'utf8').equals(bytes)||bytes.includes(0))return null;
  const j=JSON.parse(text.replace(/^\uFEFF/,''));if(j?.version!==1||!Array.isArray(j.entries)||j.entries.length>LIMIT)return null;
  const exported=j.format===FORMAT;
  const legacy=j.format===undefined&&path.basename(file).toLowerCase()==='agent-memory.json'&&Object.keys(j).every(k=>['version','entries','importGuard'].includes(k))&&j.entries.every(e=>e&&typeof e.id==='string'&&/^[\w-]{1,80}$/.test(e.id)&&typeof e.text==='string'&&['fact','preference'].includes(e.kind));
  if(!exported&&!legacy)return null;
  return j.entries;
 }catch{return null;}finally{if(fd!==null)try{fs.closeSync(fd)}catch{}}
}
function createMemoryTransfer({memory,now=Date.now,makeId=()=>crypto.randomUUID()}){
 let pending=null;
 function exportTo(file){
  if(typeof file!=='string'||!path.isAbsolute(file)||path.extname(file).toLowerCase()!=='.json')return {ok:false,reason:'invalid-path'};
  const snapshot=memory.list();if(!snapshot.ok)return {ok:false,reason:'unavailable'};
  const entries=snapshot.entries.map(e=>safeText(e.text)).filter(Boolean).map(text=>({text}));
  const data=JSON.stringify({format:FORMAT,version:1,entries},null,2);
  if(Buffer.byteLength(data,'utf8')>MAX_BYTES)return {ok:false,reason:'too-large'};
  let fd=null,created=false;
  try{fd=fs.openSync(file,'wx');created=true;fs.writeFileSync(fd,data,'utf8');fs.fsyncSync(fd);fs.closeSync(fd);fd=null;return {ok:true,count:entries.length};}
  catch(e){if(fd!==null)try{fs.closeSync(fd)}catch{}return {ok:false,reason:e?.code==='EEXIST'?'already-exists':created?'partial-export':'export-failed'};}
 }
 function preview(file){
  pending=null;const current=memory.list();if(!current.ok)return {ok:false,reason:'unavailable'};
  const guard=memory.importState();if(guard.blocked)return {ok:false,reason:'forgotten-history-full'};
  const parsed=readExport(file);if(!parsed)return {ok:false,reason:'invalid-export'};
  const seen=new Set(current.entries.map(e=>e.text)),texts=[];let skipped=0,duplicates=0,forgotten=0;
  for(const row of parsed){const text=safeText(row?.text);if(!text){skipped++;continue;}if(memory.isForgotten(text)){forgotten++;continue;}if(seen.has(text)){duplicates++;continue;}seen.add(text);texts.push(text);}
  if(current.entries.length+texts.length>LIMIT)return {ok:false,reason:'capacity',count:texts.length,duplicates,skipped,forgotten};
  if(!texts.length)return {ok:true,count:0,duplicates,skipped,forgotten,proposal:null};
  pending={id:makeId(),texts,snapshot:digest(current.entries),guardToken:guard.token,expiresAt:now()+300000};
  return {ok:true,count:texts.length,duplicates,skipped,forgotten,proposal:{id:pending.id,texts:[...texts]}};
 }
 function confirm(id){
  const p=pending;pending=null;if(!p||p.id!==id||now()>=p.expiresAt)return {ok:false,reason:'expired'};
  const current=memory.list();if(!current.ok||digest(current.entries)!==p.snapshot||memory.importState().blocked||memory.importState().token!==p.guardToken)return {ok:false,reason:'memory-changed'};
  return memory.importBatch(p.texts);
 }
 function cancel(){pending=null;}
 return Object.freeze({exportTo,preview,confirm,cancel});
}
module.exports={createMemoryTransfer,readExport,FORMAT};
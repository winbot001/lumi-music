'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const MAX_ENTRIES=8,MAX_SEALED=40000;
const digest=b=>crypto.createHash('sha256').update(b).digest('hex');
const STATES=new Set(['prepared','applied','uncertain','restored']);
function validate(r){
 if(!r||typeof r.id!=='string'||!/^[a-f0-9-]{8,40}$/i.test(r.id)||typeof r.scope!=='string'||typeof r.relative!=='string'||!path.isAbsolute(r.scope)||r.relative.length>260||!/^[a-f0-9]{64}$/.test(r.beforeHash)||!/^[a-f0-9]{64}$/.test(r.afterHash)||!STATES.has(r.state)||!Number.isFinite(r.createdAt))return null;
 if(r.state!=='restored'&&(typeof r.sealed!=='string'||!r.sealed||r.sealed.length>MAX_SEALED))return null;
 return {id:r.id,scope:r.scope,relative:r.relative,beforeHash:r.beforeHash,afterHash:r.afterHash,state:r.state,createdAt:r.createdAt,sealed:r.state==='restored'?'':r.sealed};
}
class FileUndoStore{
 constructor({dir,protect,unprotect,now=Date.now,makeId=()=>crypto.randomUUID().slice(0,12)}){
  this.file=path.join(dir,'agent-file-undo.json');this.protect=protect;this.unprotect=unprotect;this.now=now;this.makeId=makeId;this.entries=[];this.error=null;
  try{const data=JSON.parse(fs.readFileSync(this.file,'utf8'));if(data?.version!==1||!Array.isArray(data.entries)||data.entries.length>MAX_ENTRIES||data.entries.some(e=>!validate(e)))throw Error('invalid journal');this.entries=data.entries.map(validate);if(new Set(this.entries.map(e=>e.id)).size!==this.entries.length)throw Error('duplicate');}
  catch(e){if(e.code!=='ENOENT')this.error='unreadable';}
 }
 save(entries){
  if(this.error)return false;const tmp=this.file+'.tmp-'+crypto.randomUUID();
  try{fs.mkdirSync(path.dirname(this.file),{recursive:true});fs.writeFileSync(tmp,JSON.stringify({version:1,entries},null,2),'utf8');fs.renameSync(tmp,this.file);this.entries=entries;return true;}catch{try{fs.unlinkSync(tmp)}catch{}return false;}
 }
 prepare({scope,relative,before,afterHash}){
  if(this.error||!Buffer.isBuffer(before)||before.length>12000||typeof this.protect!=='function'||typeof this.unprotect!=='function')return {ok:false,reason:'encrypted-backup-unavailable'};
  const active=this.entries.filter(e=>e.state!=='restored');
  if(active.length>=MAX_ENTRIES)return {ok:false,reason:'undo-capacity'};
  try{
   const encoded=before.toString('base64'),sealed=this.protect(encoded);
   // The production adapter uses Electron safeStorage (Windows DPAPI).
   if(typeof sealed!=='string'||!sealed||sealed===encoded||sealed.length>MAX_SEALED||this.unprotect(sealed)!==encoded)return {ok:false,reason:'encrypted-backup-unavailable'};
   const r=validate({id:this.makeId(),scope,relative,beforeHash:digest(before),afterHash,state:'prepared',createdAt:this.now(),sealed});
   if(!r||this.entries.some(e=>e.id===r.id))return {ok:false,reason:'invalid-backup'};
   const retained=this.entries.filter(e=>e.state==='restored').slice(0,MAX_ENTRIES-active.length-1);
   return this.save([r,...active,...retained])?{ok:true,id:r.id}:{ok:false,reason:'backup-save-failed'};
  }catch{return {ok:false,reason:'encrypted-backup-unavailable'};}
 }
 list(){return {ok:!this.error,entries:this.entries.map(({sealed,...meta})=>({...meta}))};}
 get(id){
  if(this.error)return null;
  const r=this.entries.find(e=>e.id===id&&e.state!=='restored');if(!r)return null;
  try{const encoded=this.unprotect(r.sealed);if(typeof encoded!=='string'||encoded.length>16000)return null;const before=Buffer.from(encoded,'base64');if(before.length>12000||digest(before)!==r.beforeHash||before.toString('base64')!==encoded)return null;const {sealed,...meta}=r;return {...meta,before};}catch{return null;}
 }
 mark(id,state){
  if(!['applied','uncertain','restored'].includes(state))return false;
  const r=this.entries.find(e=>e.id===id&&e.state!=='restored');if(!r)return false;
  return this.save(this.entries.map(e=>e.id===id?{...e,state,sealed:state==='restored'?'':e.sealed}:e));
 }
 clear(){return this.save([]);}
}
module.exports={FileUndoStore,digest};

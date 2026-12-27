'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {digest}=require('./agent-file-undo');
const {containsSecret}=require('./agent-memory');
const TEXT_EXT=new Set(['.txt','.md','.csv','.json','.js','.ts','.py','.html','.css','.log','.xml','.yaml','.yml']);
const SENSITIVE=/(?:^\.|^id_(?:rsa|ed25519)|(?:secret|credential|password|passwd|private.key|token|api.key|auth|\.pem|\.pfx|\.key|\.env))/i;
const MAX_BYTES=12000;
function normalizeRelative(value,{allowRoot=false}={}){
  if(allowRoot&&(value===undefined||value===''||value==='.')) return '';
  if(typeof value!=='string'||!value.trim()||value.length>260||/[\x00-\x1f:*?"<>|]/.test(value)||/^[\\/]/.test(value))return null;
  const parts=value.trim().split(/[\\/]+/);
  if(parts.some(n=>!n||n==='.'||n==='..'||n.endsWith('.')||n.endsWith(' ')||SENSITIVE.test(n)||/^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(n)))return null;
  return parts.join('/');
}
function createWorkspaceReader({api=fs,pathApi=path,replaceNative}={}){
  let root=null;
  const inside=(base,target)=>{const rel=pathApi.relative(base,target);return rel===''||(!rel.startsWith('..'+pathApi.sep)&&rel!=='..'&&!pathApi.isAbsolute(rel));};
  function grant(directory){
    if(typeof directory!=='string'||!pathApi.isAbsolute(directory))return false;
    try{const real=api.realpathSync(directory);if(!api.statSync(real).isDirectory()||pathApi.parse(real).root===real)return false;root=real;return true;}catch{return false;}
  }
  function revoke(){root=null;}
  function resolved(relative,{allowRoot=false}={}){
    if(!root)throw new Error('no-workspace');
    const canonical=normalizeRelative(relative,{allowRoot});
    if(canonical===null)throw new Error('invalid-path');
    let candidate=root;
    for(const part of canonical?canonical.split('/'):[]){
      candidate=pathApi.join(candidate,part);
      if(api.lstatSync(candidate).isSymbolicLink())throw new Error('link');
    }
    const real=api.realpathSync(candidate);
    if(!inside(root,real))throw new Error('out-of-scope');
    return real;
  }
  function list(relative=''){
    try{
      const dir=resolved(relative,{allowRoot:true});
      const cursor=api.opendirSync(dir);const items=[];let scanned=0,truncated=false;
      try{while(scanned<200&&items.length<40){const item=cursor.readSync();if(!item)break;scanned++;
        if(SENSITIVE.test(item.name)||item.isSymbolicLink()||(!item.isFile()&&!item.isDirectory()))continue;
        items.push({name:item.name.replace(/[\u0000-\u001f\u007f]/g,' ').slice(0,180),kind:item.isDirectory()?'directory':'file'});
      }truncated=scanned>=200||items.length>=40;}finally{cursor.closeSync();}
      return {ok:true,items,truncated};
    }catch{return {ok:false,reason:'workspace-or-path-unavailable'};}
  }
  function read(relative){
    let fd=null;
    try{
      const canonical=normalizeRelative(relative);
      if(canonical===null||!TEXT_EXT.has(pathApi.extname(canonical).toLowerCase()))return {ok:false,reason:'unsupported-file'};
      const file=resolved(canonical);
      const pre=api.statSync(file);
      if(!pre.isFile()||pre.size>MAX_BYTES||pre.nlink>1)return {ok:false,reason:'file-too-large-linked-or-not-text'};
      fd=api.openSync(file,'r');
      const post=api.fstatSync(fd);
      if(!post.isFile()||post.size!==pre.size||post.nlink>1||post.ino!==pre.ino||post.dev!==pre.dev||post.mtimeMs!==pre.mtimeMs)return {ok:false,reason:'file-changed'};
      const bytes=Buffer.alloc(post.size);let offset=0;
      while(offset<bytes.length){const n=api.readSync(fd,bytes,offset,bytes.length-offset,offset);if(!n)return {ok:false,reason:'short-read'};offset+=n;}
      const end=api.fstatSync(fd);
      if(end.size!==post.size||end.mtimeMs!==post.mtimeMs||end.ino!==post.ino||end.dev!==post.dev||end.nlink>1)return {ok:false,reason:'file-changed'};
      const text=bytes.toString('utf8');
      if(bytes.includes(0)||!Buffer.from(text,'utf8').equals(bytes))return {ok:false,reason:'unsupported-file'};
      return {ok:true,text};
    }catch{return {ok:false,reason:'workspace-or-path-unavailable'};}finally{if(fd!==null)try{api.closeSync(fd);}catch{}}
  }
  function createText(relative,content){
    if(typeof content!=='string'||!content.trim()||content.length>800||Buffer.byteLength(content,'utf8')>4000||/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(content))return {ok:false,reason:'invalid-content'};
    let fd=null,created=false;
    try{
      const canonical=normalizeRelative(relative);
      if(canonical===null||!['.txt','.md'].includes(pathApi.extname(canonical).toLowerCase()))return {ok:false,reason:'unsupported-file'};
      const pieces=canonical.split('/'),name=pieces.pop();
      const parent=resolved(pieces.join('/'),{allowRoot:true});
      if(!api.statSync(parent).isDirectory())return {ok:false,reason:'invalid-parent'};
      const file=pathApi.join(parent,name);
      fd=api.openSync(file,'wx');created=true; // exclusive create; never overwrite
      api.writeFileSync(fd,content,'utf8');api.fsyncSync(fd);api.closeSync(fd);fd=null;
      const result=read(canonical);
      return result.ok&&result.text===content?{ok:true,relative:canonical}:{ok:false,reason:'write-unconfirmed'};
    }catch(e){return {ok:false,reason:created?'write-unconfirmed':e?.code==='EEXIST'?'already-exists':'workspace-or-path-unavailable'};}
    finally{if(fd!==null)try{api.closeSync(fd);}catch{}}
  }
  function editSource(relative){
    const canonical=normalizeRelative(relative);
    if(canonical===null||!['.txt','.md'].includes(pathApi.extname(canonical).toLowerCase()))throw Error('unsupported-file');
    const file=resolved(canonical),pre=api.statSync(file);
    if(!pre.isFile()||pre.size>MAX_BYTES||pre.nlink>1)throw Error('unsupported-or-linked-file');
    const fd=api.openSync(file,'r');
    try{
      const post=api.fstatSync(fd);
      if(!post.isFile()||post.size!==pre.size||post.nlink>1||post.ino!==pre.ino||post.dev!==pre.dev||post.mtimeMs!==pre.mtimeMs)throw Error('file-changed');
      const bytes=Buffer.alloc(post.size);let offset=0;
      while(offset<bytes.length){const n=api.readSync(fd,bytes,offset,bytes.length-offset,offset);if(!n)throw Error('short-read');offset+=n;}
      const end=api.fstatSync(fd);if(end.size!==post.size||end.mtimeMs!==post.mtimeMs||end.ino!==post.ino||end.dev!==post.dev)throw Error('file-changed');
      const text=bytes.toString('utf8');
      if(bytes.includes(0)||!Buffer.from(text,'utf8').equals(bytes))throw Error('non-utf8-text');
      return {relative:canonical,file,bytes,text,hash:digest(bytes),ino:post.ino,dev:post.dev,mode:post.mode};
    }finally{api.closeSync(fd);}
  }
  function computeEdit(source,mode,before,after){
    if(typeof after!=='string'||!after.trim()||after.length>300||/[\u0000-\u001f\u007f]/.test(after))return null;
    let next,preview;
    if(mode==='append'){
      const line=source.text&& !/[\r\n]$/.test(source.text)?(source.text.includes('\r\n')?'\r\n':'\n'):'';
      next=source.text+line+after;preview={before:'',after:line+after};
    }else if(mode==='replace'){
      if(typeof before!=='string'||!before||before.length>300||/[\u0000-\u001f\u007f]/.test(before)||before===after)return null;
      const first=source.text.indexOf(before);if(first<0||source.text.indexOf(before,first+1)>=0)return null;
      next=source.text.slice(0,first)+after+source.text.slice(first+before.length);preview={before,after};
    }else return null;
    const bytes=Buffer.from(next,'utf8');if(bytes.length>MAX_BYTES)return null;
    return {bytes,preview,afterHash:digest(bytes)};
  }
  // Literal local text search. No raw result snippets, globbing, shell or
  // recursion beyond two child levels. Skip links, hidden/sensitive paths,
  // generated dependency trees and large/non-UTF8 files.
  function search(query){
    if(!root||typeof query!=='string'||query.trim().length<2||query.trim().length>80||/[\u0000-\u001f\u007f]/.test(query)||containsSecret(query))return {ok:false,reason:'invalid-query-or-workspace'};
    const needle=query.trim().toLocaleLowerCase(),queue=[{relative:'',depth:0}],matches=[];let inspected=0,scanned=0,skipped=0,truncated=false;
    const excluded=/^(?:node_modules|dist(?:-.*)?|build|vendor|target|__pycache__)$/i;
    while(queue.length&&inspected<300&&scanned<60&&matches.length<10){
      const {relative,depth}=queue.shift();let cursor=null;
      try{
       cursor=api.opendirSync(resolved(relative,{allowRoot:true}));
       while(inspected<300&&scanned<60&&matches.length<10){
        const item=cursor.readSync();if(!item)break;inspected++;
        const rel=relative?relative+'/'+item.name:item.name;
        if(normalizeRelative(rel)===null||excluded.test(item.name)||item.isSymbolicLink())continue;
        if(item.isDirectory()){if(depth<2)queue.push({relative:rel,depth:depth+1});else truncated=true;continue;}
        if(!item.isFile()||!/\.(?:txt|md)$/i.test(item.name))continue;
        scanned++;
        try{
          const data=editSource(rel),lines=[];let total=0;
          for(const [i,line] of data.text.split(/\r\n|\r|\n/).entries())if(line.toLocaleLowerCase().includes(needle)){total++;if(lines.length<5)lines.push(i+1);}
          if(total)matches.push({relative:rel,lines,total});
        }catch{skipped++;}
       }
      }catch{skipped++;}
      finally{if(cursor)try{cursor.closeSync();}catch{}}
    }
    if(queue.length||inspected>=300||scanned>=60||matches.length>=10)truncated=true;
    return {ok:true,matches,scanned,skipped,truncated};
  }
  function fingerprint(relative){try{return {ok:true,hash:editSource(relative).hash};}catch{return {ok:false,reason:'workspace-or-text-unavailable'};}}
  function prepareEdit(relative,mode,before,after){
    try{
      const source=editSource(relative),proposal=computeEdit(source,mode,before,after);
      if(!proposal)return {ok:false,reason:'invalid-or-nonunique-edit'};
      return {ok:true,scope:root,relative:source.relative,mode,before:mode==='replace'?before:'',after,expectedHash:source.hash,afterHash:proposal.afterHash,preview:proposal.preview};
    }catch{return {ok:false,reason:'workspace-or-text-unavailable'};}
  }
  async function replaceChecked(source,expected,nextBytes,signal){
    // Optimistic compare at both caller and signed native helper; the helper
    // performs same-directory replacement preserving security metadata.
    if(typeof replaceNative!=='function'||signal?.aborted)return {ok:false,reason:'secure-replace-unavailable'};
    const sourceScope=root;
    try{
      const current=editSource(source.relative);
      if(current.file!==source.file||current.hash!==expected||current.ino!==source.ino||current.dev!==source.dev)return {ok:false,reason:'file-changed'};
      const result=await replaceNative({root,target:source.file,bytes:nextBytes,expectedHash:expected,afterHash:digest(nextBytes)},signal);
      if(!result?.ok)return {ok:false,reason:result?.reason||'write-unconfirmed'};
      if(root!==sourceScope)return {ok:false,reason:'scope-changed-after-write'};
      const readback=editSource(source.relative);
      return readback.hash===digest(nextBytes)?{ok:true}:{ok:false,reason:'write-unconfirmed'};
    }catch{return {ok:false,reason:'write-unconfirmed'};}
  }

  async function applyEdit(plan,undo,signal){
    if(!plan||plan.scope!==root||!undo||typeof replaceNative!=='function'||signal?.aborted)return {ok:false,reason:'scope-or-backup-unavailable'};
    let source,proposal;
    try{
      source=editSource(plan.relative);
      if(source.hash!==plan.expectedHash)return {ok:false,reason:'file-changed'};
      proposal=computeEdit(source,plan.mode,plan.before,plan.after);
      if(!proposal||proposal.afterHash!==plan.afterHash)return {ok:false,reason:'edit-changed'};
    }catch{return {ok:false,reason:'workspace-or-text-unavailable'};}
    const saved=undo.prepare({scope:root,relative:source.relative,before:source.bytes,afterHash:proposal.afterHash});
    if(!saved.ok)return saved;
    const result=await replaceChecked(source,plan.expectedHash,proposal.bytes,signal);
    const marked=undo.mark(saved.id,result.ok?'applied':'uncertain');
    return {...result,undoId:saved.id,recordConfirmed:marked};
  }
  function prepareUndo(id,undo){
    const record=undo?.get(id);
    if(!record||record.scope!==root)return {ok:false,reason:'undo-or-scope-unavailable'};
    try{
      const current=editSource(record.relative);
      if(current.hash!==record.afterHash)return {ok:false,reason:'file-changed'};
      return {ok:true,id,scope:root,relative:record.relative,expectedHash:current.hash,restoreHash:record.beforeHash};
    }catch{return {ok:false,reason:'workspace-or-text-unavailable'};}
  }
  async function applyUndo(plan,undo,signal){
    if(!plan||plan.scope!==root)return {ok:false,reason:'scope-changed'};
    const record=undo?.get(plan.id);
    if(!record||record.scope!==root||record.relative!==plan.relative||record.afterHash!==plan.expectedHash||record.beforeHash!==plan.restoreHash)return {ok:false,reason:'undo-record-changed'};
    try{
     const current=editSource(record.relative);
     if(current.hash!==plan.expectedHash)return {ok:false,reason:'file-changed'};
     const result=await replaceChecked(current,plan.expectedHash,record.before,signal);
     if(!result.ok)return result;
     return {ok:true,recordConfirmed:undo.mark(plan.id,'restored')};
    }catch{return {ok:false,reason:'undo-unconfirmed'};}
  }

  return Object.freeze({grant,revoke,list,read,createText,search,fingerprint,prepareEdit,applyEdit,prepareUndo,applyUndo,scope:()=>root});
}
function safeBrowserUrl(raw){
  if(typeof raw!=='string'||raw.length>1000)return null;
  try{const u=new URL(raw);
    if(u.protocol!=='https:'||u.username||u.password||!u.hostname.includes('.')||u.hostname==='localhost'||/^(?:\d{1,3}\.){3}\d{1,3}$/.test(u.hostname)||u.hostname.endsWith('.local')||u.hostname.endsWith('.localhost'))return null;
    return u.href;
  }catch{return null;}
}
module.exports={createWorkspaceReader,normalizeRelative,safeBrowserUrl};

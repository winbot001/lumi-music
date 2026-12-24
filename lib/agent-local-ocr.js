'use strict';
const path=require('node:path'),crypto=require('node:crypto');
const {spawn}=require('node:child_process');
const {isSafeImage}=require('./agent-vision');
const LANGUAGE=new Set(['zh-Hans-CN','en-US']);
const MAX=4000,MAX_BYTES=3000000;
function pngBuffer(image){
 if(!isSafeImage(image))return null;
 const raw=image.slice('data:image/png;base64,'.length);
 try{const b=Buffer.from(raw,'base64');if(b.length>MAX_BYTES||b.toString('base64')!==raw||b.readUInt32BE(8)!==13)return null;return b;}catch{return null;}
}
function cleanResult(value,language){
 if(value?.ok!==true)return {ok:false,reason:['language-unavailable','invalid-image','timeout','aborted','unavailable','ocr-unavailable'].includes(value?.reason)?value.reason:'ocr-unavailable'};
 if(!LANGUAGE.has(language)||value.language!==language||typeof value.text!=='string')return {ok:false,reason:'ocr-unavailable'};
 let safe=value.text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g,'').replace(/\r\n/g,'\n');
 // Windows Chinese OCR separates adjacent Han glyphs with a single space.
 // Preserve newlines and wider gaps (which can represent columns).
 if(language==='zh-Hans-CN')safe=safe.replace(/(\p{Script=Han}) (?=\p{Script=Han})/gu,'$1');
 const text=safe.split('\n').slice(0,120).join('\n').slice(0,MAX);
 return {ok:true,reason:text.trim()?'recognized':'no-text',language,text,truncated:!!value.truncated||text.length<safe.length};
}
function invokeOcr({root,bytes,language,signal,spawnImpl=spawn,platform=process.platform,systemRoot=process.env.SystemRoot||'C:\\Windows',timeoutMs=12000}){
 if(platform!=='win32'||!Buffer.isBuffer(bytes)||bytes.length>MAX_BYTES||!LANGUAGE.has(language)||signal?.aborted)return Promise.resolve({ok:false,reason:signal?.aborted?'aborted':'unavailable'});
 const exe=path.join(systemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe'),helper=path.join(root,'tools','ocr-local.ps1');
 return new Promise(resolve=>{
  let child,timer,closed=false,chunks=[],length=0;
  const done=value=>{if(closed)return;closed=true;clearTimeout(timer);signal?.removeEventListener('abort',abort);try{child?.kill();}catch{}resolve(cleanResult(value,language));};
  const abort=()=>done({ok:false,reason:'aborted'});
  try{
   child=spawnImpl(exe,['-NoProfile','-NonInteractive','-File',helper,'-Mode','recognize','-Language',language],{shell:false,windowsHide:true,stdio:['pipe','pipe','ignore']});
   signal?.addEventListener('abort',abort,{once:true});if(signal?.aborted){abort();return;}
   timer=setTimeout(()=>done({ok:false,reason:'timeout'}),timeoutMs);timer.unref?.();
   child.stdout.on('data',c=>{length+=c.length;if(length>50000){done({ok:false,reason:'ocr-unavailable'});return;}chunks.push(Buffer.from(c));});
   child.stdin.on('error',()=>done({ok:false,reason:'ocr-unavailable'}));child.on('error',()=>done({ok:false,reason:'unavailable'}));
   child.on('close',code=>{if(closed)return;try{if(code!==0)throw Error('helper-exit');done(JSON.parse(Buffer.concat(chunks).toString('utf8').replace(/^\uFEFF/,'')));}catch{done({ok:false,reason:'ocr-unavailable'});}});
   child.stdin.end(bytes);
  }catch{done({ok:false,reason:'unavailable'});}
 });
}
function createOcrPreview({getOwner,recognize,copy,onClear=()=>{},now=Date.now,makeId=()=>crypto.randomUUID(),ttlMs=120000}){
 let current=null,controller=null,expiryTimer=null;
 const ownerOk=owner=>!!owner&&getOwner()===owner&&!owner.isDestroyed?.();
 function clear(){current=null;clearTimeout(expiryTimer);expiryTimer=null;controller?.abort();controller=null;onClear();}
 function expireIn(ms){clearTimeout(expiryTimer);expiryTimer=setTimeout(clear,ms);expiryTimer.unref?.();}
 function valid(owner,token){return ownerOk(owner)&&current?.owner===owner&&current.token===token&&now()<current.expiresAt;}
 function start(owner,id){clear();if(!ownerOk(owner)||typeof id!=='string'||!id)return null;const token=String(makeId());current={owner,id,token,expiresAt:now()+15000,consumed:false,ready:false,used:false,text:''};expireIn(15000);return token;}
 function consumed(owner,id){if(!ownerOk(owner)||current?.owner!==owner||current.id!==id||now()>=current.expiresAt)return false;current.consumed=true;return true;}
 function release(owner,token){if(!valid(owner,token)||!current.consumed||current.ready){clear();return false;}current.ready=true;current.expiresAt=now()+ttlMs;expireIn(ttlMs);return true;}
 async function run(owner,payload){
  const token=payload?.token,language=payload?.language;if(!valid(owner,token)||!current.ready||current.used||!LANGUAGE.has(language))return {ok:false,reason:'preview-expired'};
  const bytes=pngBuffer(payload.image);if(!bytes)return {ok:false,reason:'invalid-image'};
  const grant=current;grant.used=true;const local=new AbortController();controller=local;
  try{const value=cleanResult(await recognize(bytes,language,local.signal),language);if(current!==grant||local.signal.aborted||!valid(owner,token))return {ok:false,reason:'preview-expired'};
    if(value.ok)grant.text=value.text;return value;
  }catch{return {ok:false,reason:'ocr-unavailable'};}finally{bytes.fill(0);if(controller===local)controller=null;}
 }
 function copyResult(owner,token){if(!valid(owner,token)||!current.used||!current.text.trim())return {ok:false,reason:'preview-expired'};try{return {ok:copy(current.text)===true};}catch{return {ok:false,reason:'copy-failed'};}}
 function getText(owner,token){return valid(owner,token)&&current.used&&current.text.trim()?current.text:null;}
 return {start,consumed,release,clear,run,copyResult,getText};
}
module.exports={pngBuffer,cleanResult,invokeOcr,createOcrPreview};

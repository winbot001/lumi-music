'use strict';
const path=require('node:path');
const {spawn}=require('node:child_process');
const APPS=new Map([['notepad','notepad.exe'],['calculator','calc.exe']]);
const unconfirmed=()=>({status:'dispatched',message:'已请求打开应用，尚未确认新窗口或前台状态'});
function cleanSnapshot(value){
 if(value?.ok!==true||!Array.isArray(value.windows)||value.windows.length>32)return null;
 const windows=value.windows;
 if(!windows.every(w=>typeof w?.key==='string'&&/^\d{1,10}:\d{1,16}$/.test(w.key)&&typeof w.foreground==='boolean'))return null;
 return windows.map(w=>({key:w.key,foreground:w.foreground}));
}
function verifiedWindow(before,after){
 if(!before||!after)return false;
 const known=new Map(before.map(w=>[w.key,w.foreground]));
 return after.some(w=>!known.has(w.key)||(w.foreground&&!known.get(w.key)));
}
async function launchVerifiedApp(name,{probe,launch,signal,wait=ms=>new Promise(resolve=>setTimeout(resolve,ms))}={}){
 if(!APPS.has(name)||signal?.aborted)return {status:'cancelled',message:'未打开应用'};
 let before=null;
 try{before=cleanSnapshot(await probe(name,signal));}catch{}
 if(signal?.aborted)return {status:'cancelled',message:'未打开应用'};
 // A failed baseline must not manufacture certainty from an already open app.
 let dispatched=false;
 try{await launch(name);dispatched=true;}catch{return {status:'failed',message:'应用启动失败'};}
 if(!dispatched||!before||signal?.aborted)return unconfirmed();
 for(const delay of [300,850,1400]){
   await wait(delay);if(signal?.aborted)return unconfirmed();
   try{const after=cleanSnapshot(await probe(name,signal));if(!signal?.aborted&&verifiedWindow(before,after))return {status:'completed',message:'已核对新窗口或目标应用已切到前台'};}catch{}
 }
 return unconfirmed();
}
function invokeAppSnapshot({root,name,signal,spawnImpl=spawn,platform=process.platform,systemRoot=process.env.SystemRoot||'C:\\Windows'}){
 if(platform!=='win32'||!APPS.has(name)||signal?.aborted)return Promise.resolve(null);
 const exe=path.join(systemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
 const helper=path.join(root,'tools','app-window-verify.ps1');
 return new Promise(resolve=>{
  let child,done=false,timer,parts=[],length=0;
  const finish=value=>{if(done)return;done=true;clearTimeout(timer);signal?.removeEventListener('abort',abort);try{child?.kill();}catch{}resolve(value);};
  const abort=()=>finish(null);
  try{child=spawnImpl(exe,['-NoProfile','-NonInteractive','-File',helper,'-App',name],{shell:false,windowsHide:true,stdio:['ignore','pipe','ignore']});
   signal?.addEventListener('abort',abort,{once:true});if(signal?.aborted){abort();return;}
   timer=setTimeout(()=>finish(null),4000);
   child.stdout.on('data',c=>{length+=c.length;if(length>4096){finish(null);return;}parts.push(Buffer.from(c));});
   child.on('error',()=>finish(null));child.on('close',code=>{if(done)return;try{const raw=JSON.parse(Buffer.concat(parts).toString('utf8').replace(/^\uFEFF/,''));finish(code===0&&cleanSnapshot(raw)?raw:null);}catch{finish(null);}});
  }catch{finish(null);}
 });
}
function launchWindowsApp(name,{root,signal,platform=process.platform,systemRoot=process.env.SystemRoot||'C:\\Windows'}={}){
 if(platform!=='win32'||!APPS.has(name))return Promise.resolve({status:'failed',message:'此应用不可用'});
 return launchVerifiedApp(name,{signal,probe:(app,signal)=>invokeAppSnapshot({root,name:app,signal,systemRoot,platform}),launch:app=>new Promise((resolve,reject)=>{
   const child=spawn(path.join(systemRoot,'System32',APPS.get(app)),[],{shell:false,detached:true,stdio:'ignore',windowsHide:false});
   child.once('error',reject);child.once('spawn',()=>{child.unref();resolve();});
 })});
}
module.exports={cleanSnapshot,verifiedWindow,launchVerifiedApp,launchWindowsApp};

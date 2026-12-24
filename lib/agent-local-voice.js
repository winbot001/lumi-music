'use strict';
const path=require('node:path');
const {spawn}=require('node:child_process');
const MAX_WAVE=960044,MAX_OUTPUT=8192;
function validLocalWave(value){
 let b;try{b=Buffer.from(value||[]);}catch{return false;}
 if(b.length<=44||b.length>MAX_WAVE||b.length%2!==0)return false;
 return b.toString('ascii',0,4)==='RIFF'&&b.toString('ascii',8,12)==='WAVE'&&b.toString('ascii',12,16)==='fmt '&&b.toString('ascii',36,40)==='data'&&
 b.readUInt32LE(4)===b.length-8&&b.readUInt32LE(16)===16&&b.readUInt16LE(20)===1&&b.readUInt16LE(22)===1&&b.readUInt32LE(24)===16000&&b.readUInt32LE(28)===32000&&b.readUInt16LE(32)===2&&b.readUInt16LE(34)===16&&b.readUInt32LE(40)===b.length-44;
}
function invokeLocalVoice({root,mode,bytes,signal,spawnImpl=spawn,platform=process.platform,systemRoot=process.env.SystemRoot||'C:\\Windows',timeoutMs=mode==='probe'?8000:35000}={}){
 if(platform!=='win32'||!['probe','transcribe'].includes(mode)||signal?.aborted)return Promise.resolve({ok:false,reason:'local-unavailable'});
 if(mode==='transcribe'&&!validLocalWave(bytes))return Promise.resolve({ok:false,reason:'invalid-audio'});
 const file=path.join(root,'tools','voice-local.ps1'),exe=path.join(systemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
 return new Promise(resolve=>{
  let child,timer,done=false,chunks=[],count=0;
  const finish=result=>{if(done)return;done=true;clearTimeout(timer);signal?.removeEventListener('abort',abort);try{child?.kill();}catch{};resolve(result);};
  const abort=()=>finish({ok:false,reason:'cancelled-or-timeout'});
  try{
    child=spawnImpl(exe,['-NoProfile','-NonInteractive','-File',file,'-Mode',mode],{shell:false,windowsHide:true,stdio:['pipe','pipe','ignore']});
    signal?.addEventListener('abort',abort,{once:true});if(signal?.aborted){abort();return;}
    timer=setTimeout(abort,timeoutMs);
    child.stdout.on('data',chunk=>{count+=chunk.length;if(count>MAX_OUTPUT){finish({ok:false,reason:'local-response-limit'});return;}chunks.push(Buffer.from(chunk));});
    child.on('error',()=>finish({ok:false,reason:'local-unavailable'}));
    child.stdin.on('error',()=>finish({ok:false,reason:'local-unavailable'}));
    child.on('close',code=>{
      try{
        if(code!==0)throw Error('helper exit');
        const r=JSON.parse(Buffer.concat(chunks).toString('utf8').replace(/^\uFEFF/,''));
        if(r.ok!==true)return finish({ok:false,reason:typeof r.reason==='string'?r.reason.slice(0,80):'local-unavailable'});
        if(mode==='probe')return finish({ok:true,reason:'local-recognizer-ready',culture:'zh-CN'});
        const text=typeof r.text==='string'?r.text.replace(/[\u0000-\u001f\u007f]/g,' ').trim():'';
        finish(text?{ok:true,text:text.slice(0,220),truncated:text.length>220}:{ok:false,reason:'empty-transcript'});
      }catch{finish({ok:false,reason:'local-unavailable'});}
    });
    child.stdin.end(mode==='transcribe'?Buffer.from(bytes):undefined);
  }catch{finish({ok:false,reason:'local-unavailable'});}
 });
}
module.exports={validLocalWave,invokeLocalVoice};
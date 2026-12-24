'use strict';
const path=require('node:path'),{spawn}=require('node:child_process');
function nameSafe(request){
 return request&&typeof request.root==='string'&&typeof request.target==='string'&&path.isAbsolute(request.root)&&path.isAbsolute(request.target)&&Buffer.isBuffer(request.bytes)&&request.bytes.length<=12000&&/^[a-f0-9]{64}$/.test(request.expectedHash)&&/^[a-f0-9]{64}$/.test(request.afterHash);
}
function secureReplace({root,request,signal,platform=process.platform,systemRoot=process.env.SystemRoot||'C:\\Windows',spawnImpl=spawn,timeoutMs=8000}){
 if(platform!=='win32'||!nameSafe(request)||signal?.aborted)return Promise.resolve({ok:false,reason:'secure-replace-unavailable'});
 const executable=path.join(systemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe'),helper=path.join(root,'tools','text-replace.ps1');
 const args=['-NoProfile','-NonInteractive','-File',helper];
 const input=JSON.stringify({root:request.root,target:request.target,expectedHash:request.expectedHash,afterHash:request.afterHash,contentBase64:request.bytes.toString('base64')});
 return new Promise(resolve=>{
   let child,finished=false,started=false,timer,size=0,chunks=[];
   const finish=result=>{if(finished)return;finished=true;clearTimeout(timer);signal?.removeEventListener('abort',abort);try{child?.kill();}catch{}resolve(result);};
   const abort=()=>finish({ok:false,reason:started?'write-unconfirmed':'aborted'});
   try{
     child=spawnImpl(executable,args,{shell:false,windowsHide:true,stdio:['pipe','pipe','ignore']});started=true;
     signal?.addEventListener('abort',abort,{once:true});if(signal?.aborted){abort();return;}
     timer=setTimeout(()=>finish({ok:false,reason:'write-unconfirmed'}),timeoutMs);timer.unref?.();
     child.stdout.on('data',b=>{size+=b.length;if(size>4096){finish({ok:false,reason:'write-unconfirmed'});return;}chunks.push(Buffer.from(b));});
     child.stdin.on('error',()=>finish({ok:false,reason:'secure-replace-unavailable'}));
     child.on('error',()=>finish({ok:false,reason:'secure-replace-unavailable'}));
     child.on('close',code=>{if(finished)return;try{if(code!==0)throw Error('exit');const r=JSON.parse(Buffer.concat(chunks).toString('utf8').replace(/^\uFEFF/,''));finish({ok:r.ok===true&&r.reason==='readback-confirmed',reason:typeof r.reason==='string'?r.reason.slice(0,60):'write-unconfirmed'});}catch{finish({ok:false,reason:'write-unconfirmed'});}});
     child.stdin.end(input,'utf8');
   }catch{finish({ok:false,reason:'secure-replace-unavailable'});}
 });
}
module.exports={secureReplace,nameSafe};

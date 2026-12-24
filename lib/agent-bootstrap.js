'use strict';

// Explicit commissioning flag only, not a renderer IPC. Secret is read from
// a non-interactive stdin pipe (not argv/env/disk) and bounded at 256 bytes.
function readDeepSeekStartupKey(stream,timeoutMs=8000){
 if(!stream||stream.isTTY||typeof stream.on!=='function')return Promise.resolve('');
 return new Promise(resolve=>{
  let done=false,size=0,chunks=[],timer;
  const finish=value=>{
   if(done)return;done=true;clearTimeout(timer);
   stream.removeListener('data',data);stream.removeListener('end',end);stream.removeListener('error',error);
   stream.pause?.();chunks=[];resolve(value);
  };
  const data=chunk=>{const b=Buffer.from(chunk);size+=b.length;if(size>256){finish('');return;}chunks.push(b);};
  const end=()=>{const value=Buffer.concat(chunks).toString('utf8').trim();finish(/^sk-[A-Za-z0-9_-]{16,200}$/.test(value)?value:'');};
  const error=()=>finish('');
  timer=setTimeout(error,timeoutMs);stream.on('data',data);stream.once('end',end);stream.once('error',error);stream.resume?.();
 });
}
function readDeepSeekStartupFd(fd=0,fsImpl=require('node:fs'),platform=process.platform){
 try{
  const stat=fsImpl.fstatSync(fd);
  // The explicit commissioning caller must supply and close an anonymous
  // pipe; do not read a terminal, file or arbitrary device.
  // Electron on Windows may expose an anonymous redirected handle with no
  // Node stat type flags. Reject known interactive/disk devices, allow only
  // that Windows unknown type under the explicit commissioning flag.
  const knownOther=stat.isFile()||stat.isDirectory()||stat.isCharacterDevice()||stat.isBlockDevice()||stat.isSymbolicLink();
  if(knownOther||(!stat.isFIFO()&&!stat.isSocket()&&platform!=='win32'))return '';
  const chunks=[];let size=0;const buf=Buffer.alloc(64);
  for(;;){
    const n=fsImpl.readSync(fd,buf,0,buf.length,null);
    if(n===0)break;
    size+=n;if(size>256)return '';
    chunks.push(Buffer.from(buf.subarray(0,n)));
  }
  const value=Buffer.concat(chunks).toString('utf8').trim();
  return /^sk-[A-Za-z0-9_-]{16,200}$/.test(value)?value:'';
 }catch{return '';}
}
module.exports={readDeepSeekStartupKey,readDeepSeekStartupFd};
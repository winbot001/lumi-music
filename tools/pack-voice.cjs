// SPDX-License-Identifier: MIT
'use strict';
const fs=require('node:fs'), path=require('node:path'), crypto=require('node:crypto');
const project=path.resolve(__dirname,'..');
const target=path.join(project,'dist/Lumi Music 3.1/resources/voice');
const lock=path.join(project,'tools/voice-runtime.sha256');
const entries=dir=>fs.readdirSync(dir,{recursive:true,withFileTypes:true}).flatMap(e=>{
  if(e.isSymbolicLink())throw Error('Refusing link '+e.name);
  return e.isFile()?[path.relative(dir,path.join(e.parentPath,e.name)).replaceAll('\\','/')]:[];
});
function digest(f){
  const hash=crypto.createHash('sha256'),fd=fs.openSync(f,'r'),buf=Buffer.allocUnsafe(1024*1024);
  try{for(let n;(n=fs.readSync(fd,buf,0,buf.length,null));)hash.update(buf.subarray(0,n))}
  finally{fs.closeSync(fd)}
  return hash.digest('hex');
}
const inventory=root=>['runtime','models','cosy-runtime'].flatMap(d=>entries(path.join(root,d)).map(p=>d+'/'+p)).sort();
const stamp=root=>inventory(root).map(f=>digest(path.join(root,f))+'  '+f).join('\n')+'\n';
const engines=['service','recognition','cosy_worker','cosy_sft'].map(n=>'engine/'+n+'.py');
if(process.argv[2]==='--record'){
  if(fs.existsSync(lock))throw Error('Review the existing checksums first');
  fs.writeFileSync(lock,stamp(project),'utf8');
}else{
  const verify=process.argv[2]==='--verify',base=verify?target:project;
  if(stamp(base)!==fs.readFileSync(lock,'utf8').replace(/\r/g,''))throw Error('Voice assets differ from reviewed set');
  const files=inventory(base).concat(engines);
  if(!verify){
    for(const rel of files){
      const src=path.join(project,rel),dst=path.join(target,rel);
      fs.mkdirSync(path.dirname(dst),{recursive:true});
      if(fs.existsSync(dst)&&digest(src)===digest(dst))continue;
      fs.copyFileSync(src,dst);
    }
  }
  if(entries(target).sort().join('\n')!==files.sort().join('\n'))throw Error('Unexpected voice files');
  for(const f of engines)if(digest(path.join(project,f))!==digest(path.join(target,f)))throw Error('Stale voice engine');
  console.log(verify?'Verified':'Staged',files.length,'voice resources');
}

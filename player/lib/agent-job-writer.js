'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
function atomicWrite(file,value){
 const tmp=file+'.tmp-'+crypto.randomUUID();
 try{fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(tmp,JSON.stringify(value,null,2),'utf8');fs.renameSync(tmp,file);return true;}
 catch{try{fs.unlinkSync(tmp)}catch{}return false;}
}
function createJobWriter({file,now=Date.now,write=atomicWrite,minMs=1000,maxMs=60000}={}){
 let failures=0,retryAt=0,observed=now();
 function clock(){const t=now();if(t<observed&&failures)retryAt=t+Math.min(maxMs,minMs*2**Math.min(16,failures-1));observed=t;return t;}
 function remaining(){const t=clock();return Math.max(0,retryAt-t);}
 function attempt(value){
  if(remaining()>0)return false;
  try{if(write(file,value)!==true)throw Error('write-failed');failures=0;retryAt=0;return true;}
  catch{failures=Math.min(32,failures+1);retryAt=clock()+Math.min(maxMs,minMs*2**Math.min(16,failures-1));return false;}
 }
 return Object.freeze({attempt,remaining,status:()=>({failures,retryMs:remaining()})});
}
module.exports={createJobWriter,atomicWrite};
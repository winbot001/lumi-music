'use strict';
const fs=require('node:fs'),path=require('node:path');
const {atomicWrite}=require('./agent-job-writer');
class AgentControl{
 constructor({dir,write=atomicWrite}){
  this.file=path.join(dir,'agent-control.json');this.write=write;this.paused=false;this.persisted=true;
  try{const data=JSON.parse(fs.readFileSync(this.file,'utf8'));if(data?.version!==1||typeof data.paused!=='boolean')throw Error('invalid control');this.paused=data.paused;}
  catch(e){if(e.code!=='ENOENT'){this.paused=true;this.persisted=false;}}
 }
 status(){return {paused:this.paused,persisted:this.persisted};}
 setPaused(value){
  if(typeof value!=='boolean')return {ok:false,...this.status()};
  if(value)this.paused=true; // pause in memory first, even if disk is unavailable
  let saved=false;try{saved=this.write(this.file,{version:1,paused:value})===true;}catch{}
  if(saved){this.paused=value;this.persisted=true;}
  else if(value)this.persisted=false;
  // A failed resume cannot enable background checks.
  return {ok:value||saved,...this.status()};
 }
}
module.exports={AgentControl};
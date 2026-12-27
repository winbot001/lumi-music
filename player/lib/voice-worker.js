// SPDX-License-Identifier: MIT
'use strict';
const {spawn} = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');
const {StringDecoder} = require('node:string_decoder');
const {randomUUID} = require('node:crypto');

const timbres=['CosyVoice · 中文女','CosyVoice · 中文男'];
const kinds={asr:['runtime','service.py'],cosy:['cosy-runtime','cosy_worker.py']};
function paths(root,kind){
  const [dir,script]=kinds[kind];
  return [path.join(root,dir,'python.exe'),path.join(root,'engine',script)];
}
function installed(root,kind){
  return paths(root,kind).every(f=>fs.existsSync(f))&&
    (kind==='asr'?['engine/recognition.py','models/silero/silero_vad.onnx','models/sensevoice/model.int8.onnx',
      'models/sensevoice/tokens.txt',...['encoder.int8.onnx','decoder.int8.onnx','joiner.int8.onnx','tokens.txt','keywords.txt'].map(n=>'models/kws/'+n)]
      :['engine/cosy_sft.py',...['llm.pt','flow.pt','hift.pt','spk2info.pt','multilingual.tiktoken'].map(n=>'models/cosyvoice/'+n)])
      .every(f=>fs.existsSync(path.join(root,f)));
}
// No model credentials, inherited code paths or internet model discovery in workers.
function cleanEnv(){
  const env={PYTHONUTF8:'1',OMP_NUM_THREADS:'2',MKL_NUM_THREADS:'2',OPENBLAS_NUM_THREADS:'1',HF_HUB_OFFLINE:'1',TRANSFORMERS_OFFLINE:'1',HF_HUB_DISABLE_TELEMETRY:'1'};
  for(const n of ['SystemRoot','WINDIR','TEMP','TMP','LOCALAPPDATA','USERPROFILE','APPDATA','ProgramData','ProgramFiles','SystemDrive','PATH','COMSPEC','PROCESSOR_ARCHITECTURE']){
    if(process.env[n])env[n]=process.env[n];
  }
  return env;
}
class Pipe {
  constructor(root,kind,handle,fail,launch=spawn){
    Object.assign(this,{root,kind,handle,fail,launch});
  }
  start(){
    if(this.child)return;
    const [exe,script]=paths(this.root,this.kind);
    const p=this.launch(exe,['-I','-B','-u','-X','utf8',script],{
      cwd:this.root,shell:false,windowsHide:true,env:cleanEnv(),stdio:['pipe','pipe','ignore']
    });
    this.child=p;
    const decoder=new StringDecoder('utf8');
    let pending='';
    const fault=()=>{if(this.child===p){this.stop();this.fail();}};
    for(const stream of [p,p.stdin,p.stdout])stream.on('error',fault);
    p.once('close',fault);
    p.stdout.on('data',chunk=>{
      if(p!==this.child)return;
      const lines=(pending+decoder.write(chunk)).split('\n');
      pending=lines.pop();
      if(pending.length>4194304)return fault();
      for(const line of lines){
        if(p!==this.child)return;
        if(line.length>4194304)return fault();
        if(!line.trim())continue;
        try{
          const msg=JSON.parse(line);
          if(typeof msg.id==='string'&&msg.id.length<=64)this.handle(msg);
        }catch{return fault();}
      }
    });
  }
  send(data){
    try{
      this.start();
      if(this.child.stdin.writableLength>524288)throw Error();
      this.child.stdin.write(JSON.stringify(data)+'\n');
      return true;
    }catch{this.stop();this.fail();return false;}
  }
  stop(){
    const child=this.child;this.child=null;
    if(child){try{child.stdin.end()}catch{}try{child.kill()}catch{}}
  }
}
class Synthesis {
  constructor(root,out){
    this.out=out;
    this.pipe=new Pipe(root,'cosy',msg=>this.receive(msg),()=>this.error());
  }
  begin(token,text,voice){
    if(!timbres.includes(voice)||typeof text!=='string'||!text.trim()||text.length>640||!Number.isSafeInteger(token))return false;
    this.cancel();
    this.ticket={id:randomUUID(),token,bytes:0};
    this.timer=setTimeout(()=>this.error(),150000);this.timer.unref?.();
    return this.pipe.send({id:this.ticket.id,text:text.trim(),voice:voice.split(' · ')[1]});
  }
  receive(m){
    if(!this.ticket||m.id!==this.ticket.id)return;
    const {token}=this.ticket;
    if(m.error)return this.error();
    if(m.pcm){
      if(typeof m.pcm!=='string'||m.pcm.length>4194304||!Number.isInteger(m.rate)||m.rate<8000||m.rate>48000)return this.error();
      const b=Buffer.from(m.pcm,'base64');
      this.ticket.bytes+=b.length;
      if(!b.length||b.length%2||this.ticket.bytes>16777216)return this.error();
      this.out({token,pcm:new Uint8Array(b),rate:m.rate});
    }
    if(m.done){
      if(!this.ticket.bytes)return this.error();
      clearTimeout(this.timer);this.ticket=null;this.out({token,done:true});
      this.cool=setTimeout(()=>this.pipe.stop(),120000);this.cool.unref?.();
    }
  }
  error(){
    if(this.ticket)this.out({token:this.ticket.token,error:true});
    this.cancel();
  }
  cancel(token){
    if(token!==undefined&&token!==this.ticket?.token)return;
    clearTimeout(this.timer);clearTimeout(this.cool);
    if(this.ticket)this.pipe.stop();
    this.ticket=null;
  }
  close(){this.cancel();this.pipe.stop()}
}
module.exports={Pipe,installed,timbres,Synthesis};

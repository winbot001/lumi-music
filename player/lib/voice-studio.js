// SPDX-License-Identifier: MIT
'use strict';
const {randomUUID}=require('node:crypto');
const {Pipe,Synthesis,timbres,installed}=require('./voice-worker');
const phrases=new Map([
 ['下一首','next'],['下一首歌','next'],['上一首','prev'],['上一首歌','prev'],
 ['暂停播放','pause'],['暂停音乐','pause'],['继续播放','resume'],['继续音乐','resume'],
 ['开始专注','focus-start'],['暂停专注','focus-pause'],['继续专注','focus-resume'],['打开主窗口','open']
]);
function suggest(text){return phrases.get(text.trim().replace(/[。！!.]+$/u,'').trim())||'draft'}
const failed='本地语音暂时不可用，请检查语音包或重新尝试';
const clean=s=>typeof s==='string'?s.replace(/[\u0000-\u001f]/g,' ').trim().slice(0,220):'';
class Studio {
  constructor(io){
    this.io=io;
    this.asr=io.available??installed(io.root,'asr');
    this.cosy=io.cosy??installed(io.root,'cosy');
    this.pipe=io.pipe||new Pipe(io.root,'asr',msg=>this.receive(msg),()=>this.fail(failed));
    this.tts=new Synthesis(io.root,m=>io.pet('studio:pcm',m));
    this.preview='';this.phase='idle';this.error='';this.mode='';this.wake=false;this.level=0;
  }
  snapshot(){
    return {type:'voice',phase:this.phase,level:this.level,text:this.preview,error:this.error,
      requesting:!!this.ticket?.permit&&this.phase==='listening',voiceName:this.io.name()||'自动中文',mode:this.mode,wake:this.wake,asr:this.asr,cosy:this.cosy,action:suggest(this.preview)};
  }
  emit(){
    const s=this.snapshot();
    this.io.main('studio:state',s);
    if(this.mode==='island'||this.phase==='idle')this.io.island(s);
  }
  get busy(){return !!this.ticket}
  allow(sender,types){
    const t=this.ticket;
    return !!t&&!t.stopped&&t.owner===sender&&Date.now()<t.permit&&this.io.allowed()&&
      Array.isArray(types)&&types.length===1&&types[0]==='audio';
  }
  begin(mode){
    if(!this.io.allowed()||this.io.blocked()||!this.asr||this.ticket||this.phase!=='idle'||!this.io.owner()||
       (mode!=='island'&&!this.io.inputEnabled()))return false;
    clearTimeout(this.cool);
    this.preview='';this.error='';this.mode=mode;
    const t={id:randomUUID(),owner:this.io.owner(),bytes:0,permit:Date.now()+12000};
    this.ticket=t;this.phase='listening';
    if(mode!=='wake')this.io.record(t.id,true);
    this.emit();
    const wake=mode==='wake';
    this.timeout(wake?900000:32000);
    if(!this.pipe.send({cmd:wake?'wake':'begin',id:t.id}))return false;
    this.io.main('studio:mic',{id:t.id,cmd:'start'});
    return true;
  }
  timeout(ms){
    clearTimeout(this.timer);
    this.timer=setTimeout(()=>{
      if(this.mode==='wake'){this.cancel();return}
      if(this.phase==='listening')this.finish();
      else this.fail('本地识别超时，请重试');
    },ms);this.timer.unref?.();
  }
  input(sender,m){
    const t=this.ticket;
    if(!t||sender!==t.owner||m?.id!==t.id||t.stopped)return;
    if(m.kind==='fault')return this.fail('麦克风不可用，请检查 Windows 麦克风权限');
    if(m.kind==='started'){t.permit=0;this.emit();return}
    if(m.kind==='flushed'){
      if(!t.flushing)return;
      this.stopCapture();
      this.pipe.send({cmd:'finish',id:t.id});return;
    }
    if(!(m.pcm instanceof Uint8Array)||m.pcm.length>4096||!m.pcm.length||m.pcm.length%2)return;
    if(!this.io.allowed())return this.cancel();
    const b=Buffer.from(m.pcm);
    t.bytes+=b.length;
    if(this.mode!=='wake'){
      if(t.bytes>960000){this.finish();return}
      let energy=0;
      for(let i=0;i<b.length;i+=2)energy+=b.readInt16LE(i)**2;
      this.level=Math.min(1,Math.sqrt(energy*2/b.length)/4096);
      if(this.phase==='listening')this.emit();
    }
    this.pipe.send({cmd:'pcm',id:t.id,pcm:b.toString('base64')});
  }
  finish(){
    const t=this.ticket;
    if(!t||t.flushing||t.stopped||this.mode==='wake')return;
    t.flushing=true;this.phase='transcribing';this.level=0;
    this.emit();this.timeout(30000);
    this.io.main('studio:mic',{cmd:'flush',id:t.id});
    t.flushTimer=setTimeout(()=>{if(this.ticket===t&&!t.stopped)this.input(t.owner,{kind:'flushed',id:t.id})},400);
    t.flushTimer.unref?.();
  }
  stopCapture(){
    const t=this.ticket;
    if(!t||t.stopped)return;
    clearTimeout(t.flushTimer);
    t.stopped=true;t.permit=0;this.level=0;
    this.io.main('studio:mic',{cmd:'stop',id:t.id});
  }
  clearTicket(){
    clearTimeout(this.timer);
    const t=this.ticket;
    if(!t)return;
    this.stopCapture();
    this.io.record(t.id,false);this.ticket=null;
    this.cool=setTimeout(()=>this.pipe.stop(),120000);this.cool.unref?.();
  }
  receive(msg){
    const t=this.ticket;
    if(!t||msg.id!==t.id||!this.io.allowed())return;
    if(this.mode==='wake'&&!['awake','empty','error'].includes(msg.kind))return;
    if(msg.kind==='awake'&&this.mode==='wake'){
      this.mode=this.io.islandActive()?'island':'main';t.bytes=0;
      this.io.record(t.id,true);this.timeout(32000);this.emit();return;
    }
    if(msg.kind==='partial'&&this.phase==='listening'){this.preview=clean(msg.text);this.emit()}
    if(msg.kind==='decoding'){
      this.stopCapture();this.phase='transcribing';this.timeout(30000);this.emit();
    }
    if(msg.kind==='error'||msg.kind==='empty')return this.fail(msg.kind==='empty'?'没有听清，请再说一次':failed);
    if(msg.kind==='final'){
      const text=clean(msg.text);
      if(!text)return this.fail('没有听清，请重试');
      this.clearTicket();this.phase='preview';this.preview=text;this.emit();
    }
  }
  fail(reason){
    if(!this.ticket)return;
    this.wake=false;this.clearTicket();this.pipe.stop();
    this.phase='idle';this.error=reason;this.preview='';this.emit();
  }
  cancel(resume=false){
    if(!resume)this.wake=false;
    if(this.ticket){
      const id=this.ticket.id;
      this.clearTicket();this.pipe.send({cmd:'cancel',id});
    }
    if(this.phase==='speaking')this.io.pet('pet:voice-stop',{});
    this.error='';this.preview='';this.phase='idle';this.level=0;this.mode='';
    this.emit();
  }
  resume(){
    if(this.wake&&this.phase==='idle'&&!this.begin('wake')){
      this.wake=false;this.emit();
    }
  }
  action(op,source='main'){
    if(source==='island'&&op!=='press'&&this.mode!=='island')return false;
    switch(op){
      case 'wake':
        if(this.wake){this.wake=false;if(this.mode==='wake')this.cancel();else this.emit();return true}
        if(this.phase!=='idle')return false;
        this.wake=true;
        if(!this.begin('wake')){this.wake=false;this.emit();return false}
        return true;
      case 'press':
        if(this.mode==='wake')this.cancel(true);
        if(this.begin(source))return true;
        if(source==='island'&&this.phase!=='idle'&&this.mode!=='island'){
          this.io.island({phase:'idle',text:'',level:0,error:'主窗口正在使用语音，请先结束本轮',voiceName:this.io.name()});
        }
        if(this.phase==='idle'){this.mode=source;this.error=this.asr?'请先开启语音输入或结束正在进行的录音':failed;this.emit()}
        return false;
      case 'release':if(this.mode===source&&this.phase==='listening')this.finish();return true;
      case 'cancel':this.cancel(this.mode!=='wake');this.resume();return true;
      case 'confirm':{
        if(this.phase!=='preview'||!this.preview||!this.io.allowed())return false;
        const text=this.preview,action=suggest(text);
        this.cancel(true);
        this.io.confirm({action,...(action==='draft'?{text}:{})});
        this.resume();return true;
      }
      case 'speak':
        if(this.phase!=='preview'||!this.preview||!this.io.allowed())return false;
        this.phase='speaking';this.error='';this.emit();
        if(!this.io.pet('studio:audition',{text:this.preview,name:this.io.name()}))this.spoken('unavailable');
        return true;
      case 'stop':
        if(this.phase!=='speaking')return false;
        this.io.pet('pet:voice-stop',{});this.spoken('stopped');return true;
      default:return false;
    }
  }
  spoken(reason){
    if(this.phase!=='speaking')return;
    this.phase='preview';
    this.error=['completed','stopped','explicit-stop'].includes(reason)?'':'试听未完成，请检查音色或静音设置';
    this.emit();
  }
  close(){
    this.cancel();clearTimeout(this.cool);this.pipe.stop();this.tts.close();
  }
}
// Only completed speech-sized units of public answer text enter the output queue.
class Sentences {
  constructor(output){this.output=output;this.clear()}
  clear(){this.id=0;this.tail='';this.sent=0;this.blocked=false}
  push(id,part,final=false){
    if(this.id!==id){this.clear();this.id=id}
    if(!this.blocked&&typeof part==='string'&&this.sent<600)this.tail+=part;
    const stop=this.tail.search(/[\x60\[\]{}<>]|https?:\/\/|(?:sk-|ghp_)[a-z0-9]/i);
    if(stop>=0){this.tail=this.tail.slice(0,stop);this.blocked=true}
    while(this.tail&&this.sent<600){
      const p=this.tail.search(/[。！？；!?\n]/u);
      const n=p>=0?Math.min(p+1,72):this.tail.length>=80?72:final?Math.min(72,this.tail.length):0;
      if(!n)break;
      const text=this.tail.slice(0,n).trim().slice(0,600-this.sent);
      this.tail=this.tail.slice(n);
      if(text&&this.output(id,text))this.sent+=text.length;
    }
    return this.sent>0;
  }
}
module.exports={Studio,Sentences,suggest,timbres};

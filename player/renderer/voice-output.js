'use strict';
(function(root,factory){
 const api=factory();if(typeof module==='object'&&module.exports)module.exports=api;else root.LumiVoiceOutput=api;
})(typeof globalThis==='object'?globalThis:this,()=>{
 // Preserve the configured local voice. Only modest prosody changes, never infer
 // identity or switch to an external voice/model. These are requested context presets.
 const PROSODY=Object.freeze({
  idle:Object.freeze({rate:.93,pitch:1.03,volume:.9}),
  happy:Object.freeze({rate:1.00,pitch:1.07,volume:.9}),
  focus:Object.freeze({rate:.93,pitch:1.01,volume:.88}),
  calm:Object.freeze({rate:.89,pitch:1.00,volume:.88}),
 });
 const voiceStyle=mood=>PROSODY[typeof mood==='string'&&Object.prototype.hasOwnProperty.call(PROSODY,mood)?mood:'idle'];
 function localChineseVoices(voices){
  return Array.from(voices||[]).filter(v=>v?.localService===true&&/^zh/i.test(String(v.lang||''))&&typeof v.name==='string'&&!!v.name.trim()&&v.name.length<=160);
 }
 function selectLocalChineseVoice(voices,name='',strict=false){
  const local=localChineseVoices(voices);
  if(name){const exact=local.find(v=>v.name===name);if(exact||strict)return exact||null;}
  return local.find(v=>/xiaoxiao|xiaoyi|huihui|yaoyao|tingting|mei|female/i.test(v.name))||local[0]||null;
 }
 function voiceBoundaryCue(text,event,previous){
  const index=event?.charIndex;
  if(!Number.isSafeInteger(index)||index<0||index>=text.length||index<=previous)return null;
  // Boundary events are word/phrase cues, not phonemes. Never fake exact visemes.
  const character=text[index],name=event?.name;
  const shape=/[\s，。！？、；：,.!?;:]/u.test(character)?'rest':name==='sentence'?'small':'open';
  return {index,shape};
 }
 function createVoiceOutput({adapter,canSpeak=()=>true,notify=()=>{},notifyBoundary=()=>{},setTimer=setTimeout,clearTimer=clearTimeout,startTimeout=5000,speechTimeout=30000}={}){
  let serial=0,current=null,timer=null,state='idle';
  function publish(next,reason){state=next;try{notify({state:next,reason:reason||'',id:serial});}catch{}}
  function clear(){if(timer!==null)clearTimer(timer);timer=null;}
  function stop(reason='stopped'){
   const active=!!current;serial++;current=null;clear();
   if(active){try{adapter?.cancel();}catch{}publish('idle',reason);}
   return active;
  }
  function start(text,voice,options={}){
   const request={mode:['audition','island'].includes(options?.mode)?options.mode:'normal',mood:options?.mood};
   if(typeof text!=='string'||!text.trim()||!voice||!canSpeak(request)||!adapter)return false;
   stop('replaced');
   const id=++serial;
   const sentence=text.trim().slice(0,request.mode==='island'?220:90);
   current={id,lastBoundary:-1};publish('queued','');
   const valid=()=>current?.id===id;
   const end=(reason)=>{if(!valid())return;current=null;clear();publish('idle',reason);};
   timer=setTimer(()=>{if(valid())stop('start-timeout');},voice.cosy?150000:startTimeout);
   try{
    adapter.speak(sentence,voice,{
     start:()=>{if(!valid()||state!=='queued')return;if(!canSpeak(request)){stop('suppressed');return;}clear();publish('speaking','');timer=setTimer(()=>{if(valid())stop('speech-timeout');},voice.cosy?150000:speechTimeout);},
     boundary:event=>{
      if(!valid()||state!=='speaking')return;
      if(!canSpeak(request)){stop('suppressed');return;}
      const cue=voiceBoundaryCue(sentence,event,current.lastBoundary);
      if(!cue)return;
      current.lastBoundary=cue.index;
      try{notifyBoundary({id,shape:cue.shape});}catch{}
     },
     end:()=>end('completed'),error:()=>end('error')
    },voiceStyle(request.mood));
   }catch{if(valid())stop('error');return false;}
   return true;
  }
  return Object.freeze({start,stop,status:()=>state});
 }
 return {createVoiceOutput,voiceStyle,voiceBoundaryCue,localChineseVoices,selectLocalChineseVoice};
});
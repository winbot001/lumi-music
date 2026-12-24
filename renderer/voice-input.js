'use strict';
(function initVoiceInput(root,factory){const api=factory();if(typeof module==='object'&&module.exports)module.exports=api;else root.LumiVoiceInput=api;})(typeof globalThis==='object'?globalThis:this,function(){
  // Format conversion of the existing, user-recorded clip only. OfflineAudioContext
  // never plays the recording; Windows speech requires bounded mono PCM WAV.
  function encodePcmWave(channels,sampleRate){
    if(sampleRate!==16000||!Array.isArray(channels)||!channels.length||channels.length>8)throw Error('unsupported-audio');
    const n=channels[0]?.length||0;
    if(!n||n>480000||channels.some(c=>!c||c.length!==n))throw Error('invalid-audio');
    const buffer=new ArrayBuffer(44+n*2),v=new DataView(buffer);
    const word=(at,s)=>{for(let i=0;i<s.length;i++)v.setUint8(at+i,s.charCodeAt(i));};
    word(0,'RIFF');v.setUint32(4,36+n*2,true);word(8,'WAVE');word(12,'fmt ');v.setUint32(16,16,true);
    v.setUint16(20,1,true);v.setUint16(22,1,true);v.setUint32(24,16000,true);v.setUint32(28,32000,true);
    v.setUint16(32,2,true);v.setUint16(34,16,true);word(36,'data');v.setUint32(40,n*2,true);
    for(let i=0;i<n;i++){
      let x=0;for(const c of channels)x+=Number.isFinite(c[i])?c[i]:0;
      x=Math.max(-1,Math.min(1,x/channels.length));v.setInt16(44+i*2,Math.round(x<0?x*32768:x*32767),true);
    }
    return buffer;
  }
  async function decodeToWave(audio){
    if(typeof OfflineAudioContext!=='function')throw Error('conversion-unavailable');
    const context=new OfflineAudioContext(1,1,16000);
    const decoded=await context.decodeAudioData(audio.slice(0));
    const channels=Array.from({length:decoded.numberOfChannels},(_,i)=>decoded.getChannelData(i));
    return encodePcmWave(channels,decoded.sampleRate);
  }
  function createCapture({api,getMedia,makeRecorder,convertToWave=decodeToWave,onState=()=>{},onTranscript=()=>{},setTimer=setTimeout,clearTimer=clearTimeout,maxBytes=8*1024*1024}={}){
    let current=null;
    const stopTracks=(stream)=>{for(const track of stream?.getTracks?.()||[]){try{track.stop()}catch{}}};
    const clean=(record)=>{
      if(record.timer!==null)clearTimer(record.timer);
      try{if(record.recorder?.state==='recording')record.recorder.stop()}catch{}
      stopTracks(record.stream);
      record.chunks=[];
    };
    const busy=()=>!!current;
    function cancel(reason='cancelled'){
      const record=current;
      if(!record)return false;
      current=null;clean(record);
      if(record.id)Promise.resolve(api.cancel(record.id)).catch(()=>{});
      onState({phase:'idle',reason});return true;
    }
    async function start(){
      if(current)return false;
      const record={id:null,phase:'requesting',stream:null,recorder:null,chunks:[],size:0,timer:null};
      current=record;onState({phase:'requesting'});
      try{
        const ticket=await api.begin();
        if(current!==record){if(ticket?.id)await api.cancel(ticket.id);return false;}
        if(!ticket?.ok){cancel(ticket?.reason||'disabled-or-unconfigured');return false;}
        record.id=ticket.id;record.format=ticket.format==='wav'?'wav':'original';
        const stream=await getMedia({audio:true,video:false});
        if(current!==record){stopTracks(stream);return false;}
        record.stream=stream;record.recorder=makeRecorder(stream);
        record.recorder.addEventListener('dataavailable',event=>{
          if(current!==record||!event.data?.size)return;
          record.size+=event.data.size;
          if(record.size>maxBytes){cancel('too-large');return;}
          record.chunks.push(event.data);
        });
        record.recorder.addEventListener('error',()=>{if(current===record)cancel('recording-failed');});
        const permitted = await api.recording(record.id);
        if(current!==record)return false;
        if(!permitted){cancel('permission-lost');return false;}
        record.recorder.start(250);
        record.phase='recording';
        record.timer=setTimer(()=>{if(current===record)cancel('recording-limit');},Math.min(30,ticket.maxSeconds||30)*1000);
        onState({phase:'recording',origin:ticket.origin});
        return true;
      }catch{if(current===record)cancel('microphone-unavailable');return false;}
    }
    async function submit(){
      const record=current;
      if(!record||record.phase!=='recording')return false;
      record.phase='transcribing';
      if(record.timer!==null){clearTimer(record.timer);record.timer=null;}
      onState({phase:'transcribing'});
      try{
        await new Promise((resolve,reject)=>{
          record.recorder.addEventListener('stop',resolve,{once:true});
          record.recorder.addEventListener('error',reject,{once:true});
          record.recorder.stop();
        });
        stopTracks(record.stream);
        if(current!==record)return false;
        let mime=record.recorder.mimeType||record.chunks[0]?.type||'audio/webm';
        const blob=new Blob(record.chunks,{type:mime});record.chunks=[];
        if(!blob.size||blob.size>maxBytes){cancel('invalid-audio');return false;}
        let audio=await blob.arrayBuffer();
        if(record.format==='wav'){
          try{audio=await convertToWave(audio);mime='audio/wav';}catch{cancel('local-conversion-failed');return false;}
        }
        if(current!==record)return false;
        const result=await api.transcribe({id:record.id,mime,audio});
        if(current!==record)return false;
        current=null;
        if(result?.ok){
          onTranscript(result.text,result.truncated===true);
          onState({phase:'idle',reason:'transcribed'});
          return true;
        }
        onState({phase:'idle',reason:result?.reason||'transcription-failed'});return false;
      }catch{if(current===record)cancel('transcription-failed');return false;}
    }
    return Object.freeze({start,submit,cancel,busy,phase:()=>current?.phase||'idle',id:()=>current?.id||null});
  }
  return Object.freeze({createCapture,encodePcmWave});
});

'use strict';
(function(root,factory){
 const api=factory();if(typeof module==='object'&&module.exports)module.exports=api;else root.LumiEyes=api;
})(typeof window==='object'?window:globalThis,()=>{
 function createOneShot({authorize,getDisplayMedia,frame,revoke,timeoutMs=4500}){
   let generation=0,current=null,busy=false;
   const stop=stream=>{try{for(const track of stream?.getTracks?.()||[])track.stop();}catch{}};
   function cancel(){generation++;stop(current);current=null;busy=false;try{void Promise.resolve(revoke()).catch(()=>{});}catch{}}
   async function capture(id){
     if(busy||typeof id!=='string'||!id)return {ok:false,reason:'no-selection-or-busy'};
     busy=true;const epoch=++generation;let stream=null,timer=null,previewToken=null;
     try {
       const ticket=await authorize(id);
       if(epoch!==generation||!ticket?.ok)return {ok:false,reason:'selection-expired-or-denied'};
       stream=await getDisplayMedia({video:{frameRate:1},audio:false});
       if(epoch!==generation)return {ok:false,reason:'cancelled'};
       current=stream;
       if(!stream.getVideoTracks?.().length||stream.getAudioTracks?.().length)return {ok:false,reason:'unexpected-stream'};
       const deadline=new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('frame-timeout')),timeoutMs);});
       const result=await Promise.race([frame(stream),deadline]);
       if(epoch!==generation)return {ok:false,reason:'cancelled'};
       if(typeof result!=='string'||!/^data:image\/png;base64,[a-z0-9+/=]+$/i.test(result)||result.length>4000000)return {ok:false,reason:'invalid-frame'};
       previewToken=typeof ticket.previewToken==='string'?ticket.previewToken:null;
       return {ok:true,preview:result,name:ticket.name,previewToken};
     }catch{return {ok:false,reason:'capture-unavailable-or-denied'};}
     finally {
       clearTimeout(timer);stop(stream);
       if(epoch===generation){current=null;busy=false;try{await revoke(previewToken);}catch{}}
     }
   }
   return {capture,cancel,busy:()=>busy};
 }
 async function captureFrame(stream){
   const video=document.createElement('video');video.muted=true;video.playsInline=true;video.srcObject=stream;
   try{
     await video.play();
     if(!video.videoWidth||!video.videoHeight)throw Error('frame-unavailable');
     await new Promise(r=>setTimeout(r,150));
     const scale=Math.min(1,1280/Math.max(video.videoWidth,video.videoHeight));
     const canvas=document.createElement('canvas');canvas.width=Math.max(1,Math.round(video.videoWidth*scale));canvas.height=Math.max(1,Math.round(video.videoHeight*scale));
     const ctx=canvas.getContext('2d',{alpha:false});ctx.drawImage(video,0,0,canvas.width,canvas.height);
     return canvas.toDataURL('image/png');
   }finally{video.pause();video.srcObject=null;}
 }
 return {createOneShot,captureFrame};
});

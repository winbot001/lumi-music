// SPDX-License-Identifier: MIT
// One adapter shared by the desktop pet, the island and the settings preview.
(function(root,factory){
  if(typeof module==='object'&&module.exports)module.exports=factory();
  else root.LumiSynthesis=factory();
})(globalThis,()=>{
  function resolve(name,system,strict=false){
    if(/^CosyVoice · 中文[男女]$/u.test(name))return {name,cosy:true};
    return system(name,strict);
  }
  function create(bridge,makeContext=()=>new AudioContext()){
    let serial=0,active=null,ctx;
    function cancel(){
      const a=active;
      active=null;
      if(!a)return;
      for(const n of a.nodes){n.onended=null;try{n.stop()}catch{}n.disconnect()}
      a.nodes.clear();
      void bridge.studioSynth({token:a.token,cancel:true}).catch(()=>{});
    }
    function fault(a){
      if(a!==active)return;
      cancel();a.events.error();
    }
    function finish(a){
      if(a===active&&a.done&&!a.nodes.size){active=null;a.events.end()}
    }
    bridge.onStudioPcm?.(m=>{
      const a=active;
      if(!a||m.token!==a.token)return;
      if(m.error){fault(a);return}
      if(m.done){a.done=true;finish(a);return}
      try{
        if(!(m.pcm instanceof Uint8Array)||m.pcm.length%2||!m.pcm.length)throw Error();
        const input=new DataView(m.pcm.buffer,m.pcm.byteOffset,m.pcm.byteLength);
        const buf=ctx.createBuffer(1,m.pcm.length/2,m.rate);
        const data=buf.getChannelData(0);
        for(let i=0;i<data.length;i++)data[i]=input.getInt16(2*i,true)/32768*a.volume;
        const node=ctx.createBufferSource();node.buffer=buf;node.connect(ctx.destination);
        const time=Math.max(ctx.currentTime+0.035,a.end||0);
        a.end=time+buf.duration;
        a.nodes.add(node);
        node.onended=()=>{node.disconnect();a.nodes.delete(node);finish(a)};
        node.start(time);
        if(!a.started){a.started=true;a.events.start()}
      }catch{fault(a)}
    });
    function speak(text,events,volume){
      cancel();
      const a=active={token:++serial,events,nodes:new Set(),volume:volume??0.9};
      try{
        if(!ctx||ctx.state==='closed')ctx=makeContext();
        Promise.resolve(ctx.resume()).then(()=>{
          if(a!==active)return;
          return bridge.studioSynth({token:a.token,text}).then(ok=>{if(!ok)fault(a)});
        }).catch(()=>fault(a));
      }catch{fault(a)}
    }
    return {cancel,speak};
  }
  // Never restart a cancelled answer because of a late delta.
  function queue(play){
    let last=0,blocked=0,current=false;
    const jobs=[];
    function drain(){
      if(!current&&jobs.length){current=true;if(!play(jobs.shift()))stop()}
    }
    function stop(){
      blocked=last;jobs.length=0;current=false;
    }
    function push({id,text}){
      if(!Number.isSafeInteger(id)||id<=blocked||id<last||!text)return;
      if(id!==last){jobs.length=0;last=id}
      if(jobs.length<32)jobs.push(text);
      drain();
    }
    function ended(completed){
      if(!current)return;
      if(!completed)stop();
      else{current=false;queueMicrotask(drain)}
    }
    return {stop,push,ended};
  }
  return {resolve,create,queue};
});

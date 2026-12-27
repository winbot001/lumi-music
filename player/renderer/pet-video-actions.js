'use strict';
(function(root,factory){
  const api=factory();
  if(typeof module==='object' && module.exports) module.exports=api;
  else root.LumiPetVideoActions=api;
})(typeof globalThis==='object'?globalThis:this,function(){
  const actions=Object.freeze({
    dance:Object.freeze(['dance','dance-alt']),
    kungfu:Object.freeze(['kungfu','kungfu-alt']),
    sword_dance:Object.freeze(['sword-dance']),
    sword_flight:Object.freeze(['sword-flight']),
  });
  const isAction=name=>Object.prototype.hasOwnProperty.call(actions,String(name));
  const manual=Object.freeze({'跳舞':'dance','跳个舞':'dance','跳支舞':'dance','练功':'kungfu','打拳':'kungfu','打套拳':'kungfu','功夫':'kungfu','舞剑':'sword_dance','御剑飞行':'sword_flight','御剑':'sword_flight','停止动作':'auto','恢复待机':'auto','停止表演':'auto'});
  function parseManual(text){
    const command=String(text||'').trim().replace(/[。！!？?]+$/,'').replace(/^(?:Lumi[，,：:\s]*)?(?:请)?(?:给我|来个|来一段)?/i,'').trim();
    return Object.prototype.hasOwnProperty.call(manual,command)?manual[command]:null;
  }
  function choose(event){
    if(!event||typeof event!=='object')return null;
    if(event.kind==='manual')return isAction(event.action)?event.action:null;
    if(event.kind==='music-start')return 'dance';
    if(event.kind==='focus-complete')return 'kungfu';
    if(event.kind==='plan-complete')return Number(event.steps)>=3?'sword_flight':Number(event.steps)===2?'sword_dance':null;
    return null;
  }
  function createPlayer({video,body,canPlay=()=>true,wake=()=>{},onActive=()=>{},clock=()=>Date.now(),setTimer=setTimeout,clearTimer=clearTimeout}){
    let active=null, serial=0, timeout=null, lastAutomatic=-Infinity;
    const familyLast=new Map(), variants=new Map(), seen=new Set();
    const cooldowns={dance:180000,kungfu:300000,sword_dance:300000,sword_flight:900000};
    function stop(){
      serial++;
      if(timeout!==null){clearTimer(timeout);timeout=null;}
      const had=!!active; const wasPlaying=!!active?.playing; active=null;
      body.classList.remove('video-action-active');
      delete body.dataset.videoAction;
      if(wasPlaying)try{onActive(false);}catch{}
      if(video&&had){video.onended=null;video.onerror=null;video.onplaying=null;video.pause();video.removeAttribute('src');video.load();}
      return true;
    }
    function trigger(event){
      const kind=event?.kind, family=choose(event), manual=kind==='manual', now=clock();
      if(!family||!video||!canPlay(manual,kind))return false;
      if(!manual){
        if(active||now-lastAutomatic<60000||now-(familyLast.get(family)??-Infinity)<cooldowns[family])return false;
        if(event.id&&seen.has(event.id))return false;
      }
      if(active)stop();
      if(manual)wake();
      const clips=actions[family], i=(variants.get(family)||0)%clips.length, clip=clips[i];
      const token=++serial;
      active={family,clip,manual,playing:false};
      video.muted=true;video.loop=false;video.playbackRate=1;
      video.onplaying=()=>{
        if(token!==serial||active?.playing)return;
        if(!canPlay(manual,kind)){stop();return;}
        active.playing=true;
        variants.set(family,(i+1)%clips.length);
        if(!manual){
          lastAutomatic=clock();familyLast.set(family,clock());
          if(event.id){seen.add(event.id);if(seen.size>100)seen.delete(seen.values().next().value);}
        }
        body.dataset.videoAction=family;
        body.classList.add('video-action-active');
        try{onActive(true,kind);}catch{}
      };
      video.onended=()=>{if(token===serial)stop();};
      video.onerror=()=>{if(token===serial)stop();};
      video.src='../assets/pet-actions/'+clip+'.webm';
      timeout=setTimer(()=>{if(token===serial)stop();},10500);
      try{Promise.resolve(video.play()).catch(()=>{if(token===serial)stop();});}
      catch{stop();return false;}
      return true;
    }
    return Object.freeze({trigger,stop,cancelFamily:(family)=>active?.family===family&&stop(),getState:()=>active?{...active}:null});
  }
  return Object.freeze({actions,isAction,parseManual,choose,createPlayer});
});

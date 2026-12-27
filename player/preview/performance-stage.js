'use strict';
(function(){
  const m=window.lumiMotion, lib=window.LumiMotionLibrary, upgraded=window.__performanceStudioUpgraded;
  document.body.classList.remove('sleeping');document.body.classList.add('awake','studio-stage');m.wake();
  m.setDirectorAuto(false);m.setStance('calm_float',{force:true,lockStance:false});
  const timers=new Set();
  function later(fn,ms){const timer=setTimeout(()=>{timers.delete(timer);fn();},ms);timers.add(timer);}
  function reset(){
    for(const t of timers)clearTimeout(t);timers.clear();
    m.setSpeaking(false,'studio');document.body.dataset.speechShape='rest';
    if(m.getDebugState().mode==='sleep')m.wake();
    m.stopActivity?.();m.setCompanionPhase('done');m.setDirectorAuto(false);
    m.setStance('calm_float',{force:true,lockStance:false});
    document.body.classList.remove('sleeping','dancing');document.body.classList.add('awake');
  }
  const samples={
    listen:{text:'嗯，我在听。你慢慢说。',mood:'listen',frames:[[0,'small'],[230,'rest'],[550,'open'],[920,'small'],[1450,'rest'],[1850,'small'],[2250,'round'],[2700,'rest']]},
    think:{text:'让我想一想，先把关键点理清楚。',mood:'thinking',frames:[[0,'small'],[250,'open'],[670,'small'],[1000,'rest'],[1450,'small'],[1820,'round'],[2200,'small'],[2680,'rest'],[2900,'smile'],[3400,'rest']]},
    happy:{text:'完成啦！今天又向前了一小步。',mood:'happy',frames:[[0,'open'],[350,'smile'],[780,'rest'],[1150,'small'],[1600,'open'],[2050,'small'],[2450,'smile'],[3020,'rest']]},
    calm:{text:'不急，我们一步一步来。',mood:'idle',frames:[[0,'small'],[430,'rest'],[930,'open'],[1360,'small'],[1800,'round'],[2250,'rest']]},
  };
  function run(type,id){
    reset();
    if(type==='atom' && lib.ATOMS[id])return m.playAtom(id,{force:true,params:{intensity:1,speed:1,mirror:1}});
    if(type==='stance' && lib.STANCES[id]){
      if(id==='deep_sleep'){m.sleep();document.body.classList.add('sleeping');return true;}
      if(lib.ACTIVITY_STANCES.includes(id))return m.setActivity(id,{force:true});
      return !!m.setStance(id,{force:true,lockStance:true});
    }
    if(type==='sequence' && lib.SEQUENCES[id])return m.playSequence(id,{force:true,params:{mirror:1}});
    if(type==='face' && lib.MOODS.includes(id)){m.setMood(id);return true;}
    if(type==='phase' && ['listening','thinking','searching','executing','done'].includes(id)){
      m.setCompanionPhase(id);
      if(upgraded&&id!=='done'){const entry={listening:'listenTilt',thinking:'ponder',searching:'lookAround',executing:'quickNod'}[id];
        m.playAtom(entry,{force:true,params:{speed:1,intensity:.85,mirror:1}});
        later(()=>{m.setCompanionPhase(id);},lib.ATOMS[entry].duration+120);
      }
      return true;
    }
    if(type==='speech' && samples[id]){
      const sample=samples[id];m.setMood(sample.mood);m.setSpeaking(true,'studio');
      // This is a silent, text-timed design demonstration, never audio or microphone capture.
      if(upgraded){
        m.playAtom(id==='happy'?'happyPulse':id==='think'?'ponder':'quickNod',{force:true,params:{speed:.9,intensity:.75,mirror:1}});
        m.setMood(sample.mood);
        for(const [at,key] of sample.frames)later(()=>{document.body.dataset.speechShape=key;},at);
      }
      later(()=>{m.setSpeaking(false,'studio');document.body.dataset.speechShape='rest';m.setMood('idle');},sample.frames.at(-1)[0]+500);
      return true;
    }
    return false;
  }
  window.studioStage={run,reset,getState:()=>({upgraded,debug:m.getDebugState(),phase:m.getCompanionPhase(),face:document.querySelector('.performance-eye')?.getAttribute('d')||null,activeAnimations:document.getAnimations().length})};
  addEventListener('message',event=>{
    if(event.source!==parent||event.data?.kind!=='lumi-performance-studio')return;
    if(event.data.type==='hello'){parent.postMessage({kind:'lumi-stage-ready',upgraded},'*');return;}
    const {id,type,requestId}=event.data;
    const ok=type==='reset'?(reset(),true):run(type,id);
    parent.postMessage({kind:'lumi-stage-result',requestId,ok,upgraded,state:window.studioStage.getState()},'*');
  });
  parent.postMessage({kind:'lumi-stage-ready',upgraded},'*');
})();
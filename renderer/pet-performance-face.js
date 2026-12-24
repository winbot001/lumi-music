'use strict';
// Production avatar: the approved V2 library is installed only when it is complete.
window.__lumiPerformanceV2=!!(window.LumiMotionLibrary&&window.LumiPerformanceV2);
if(window.__lumiPerformanceV2){
  const eyeL=document.querySelector(".eye-left"),eyeR=document.querySelector(".eye-right"),visor=document.getElementById("headLook");
  if(!eyeL||!eyeR||!visor)window.__lumiPerformanceV2=false;
}
if(window.__lumiPerformanceV2){
  try{
  document.body.classList.add('performance-v2');
  window.LumiMotionLibrary={...window.LumiPerformanceV2.upgrade(window.LumiMotionLibrary),VERSION:'2.0.0-live'};
  const ns='http://www.w3.org/2000/svg';
  const make=(tag,attrs)=>{const element=document.createElementNS(ns,tag);Object.entries(attrs).forEach(([k,v])=>element.setAttribute(k,v));return element;};
  const left=document.querySelector('.eye-left'),right=document.querySelector('.eye-right'),face=document.getElementById('headLook');
  for(const [side,group] of [['left',left],['right',right]]){
    const d=LumiPerformanceV2.face.idle[side==='left'?0:1];
    group.append(make('path',{class:'performance-eye',d,'data-side':side}),make('path',{class:'performance-eye-highlight',d,'data-side':side}));
  }
  const mouth=make('path',{class:'performance-mouth',d:LumiPerformanceV2.mouths[0]});
  face.append(make('ellipse',{class:'performance-cheek',cx:104,cy:124,rx:3,ry:1.7}),make('ellipse',{class:'performance-cheek',cx:176,cy:124,rx:3,ry:1.7}),mouth);
  const syncFace=()=>{
    const mood=window.LumiMotionLibrary.MOODS.find(m=>document.body.classList.contains('mood-'+m))||'idle';
    const f=LumiPerformanceV2.face[mood]||LumiPerformanceV2.face.idle;
    for(const el of document.querySelectorAll('.performance-eye,.performance-eye-highlight')){
      const d=f[el.dataset.side==='left'?0:1];if(el.getAttribute('d')!==d){el.setAttribute('d',d);el.style.setProperty('d','path("'+d+'")');}
    }
    const speaking=document.body.classList.contains('voice-mouth-active')&&!document.body.classList.contains('presence-asleep')&&!document.body.classList.contains('sleeping')&&!document.hidden;
    const shape=LumiPerformanceV2.speaking[document.body.dataset.speechShape]||LumiPerformanceV2.speaking.rest;
    const mouthPath=speaking?shape:LumiPerformanceV2.mouths[f[2]];mouth.setAttribute('d',mouthPath);mouth.style.setProperty('d','path("'+mouthPath+'")');
    mouth.style.opacity=speaking?'.95':f[2]===0?'0':'.8';
  };
  new MutationObserver(syncFace).observe(document.body,{attributes:true,attributeFilter:['class','data-speech-shape']});
  document.addEventListener('visibilitychange',syncFace);
  syncFace();
  }catch(error){
    window.__lumiPerformanceV2=false;
    document.body.classList.remove('performance-v2');
    for(const node of document.querySelectorAll('.performance-eye,.performance-eye-highlight,.performance-mouth,.performance-cheek'))node.remove();
    console.warn('[pet] expressive layer unavailable',error?.message||'unknown');
  }
}
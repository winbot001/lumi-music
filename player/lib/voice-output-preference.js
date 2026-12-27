'use strict';
function normalizeVoiceName(name){
 if(typeof name!=='string')return null;
 const clean=name.trim();
 if(clean.length>160||/[\x00-\x1f\x7f]/u.test(clean))return null;
 return clean; // Empty means automatically select a local Chinese voice.
}
function voicePreviewPolicy(ctx={}){
 if(ctx.isSnapshot===true)return {ok:false,reason:'snapshot-disabled'};
 if(ctx.hidden===true||ctx.suppressed===true)return {ok:false,reason:'pet-hidden'};
 if(ctx.recording===true||ctx.focusing===true||ctx.dnd===true)return {ok:false,reason:'quiet-state'};
 if(!Number.isInteger(ctx.hour)||ctx.hour<0||ctx.hour>23||ctx.hour>=23||ctx.hour<5)return {ok:false,reason:'late-night'};
 return {ok:true,reason:'explicit-preview'};
}
module.exports={normalizeVoiceName,voicePreviewPolicy};
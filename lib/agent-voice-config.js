'use strict';

const {voiceAddress,voiceModel,selectProvider}=require('./agent-voice');
const PRESETS=Object.freeze({
  windows:Object.freeze({preset:'windows',baseUrl:'',model:'zh-CN'}),
  openai:Object.freeze({preset:'openai',baseUrl:'https://api.openai.com/v1',model:'gpt-transcribe'}),
  custom:Object.freeze({preset:'custom',baseUrl:'',model:'whisper-1'}),
});
const owns=(o,k)=>Object.hasOwn(o,k);
function knownPreset(value){return typeof value==='string'&&owns(PRESETS,value);}
function normalize(saved){
  const raw=saved&&typeof saved==='object'?saved:{};
  const preset=knownPreset(raw.preset)?raw.preset:'openai';
  const base=typeof raw.baseUrl==='string'?raw.baseUrl.trim():PRESETS[preset].baseUrl;
  const parsed=voiceAddress({preset,baseUrl:base});
  const model=voiceModel(raw.model,preset)||PRESETS[preset].model;
  const apiKeyEnc=typeof raw.apiKeyEnc==='string'&&raw.apiKeyEnc.startsWith('v1:')?raw.apiKeyEnc:'';
  let apiKeyOrigin='';
  try{const u=new URL(raw.apiKeyOrigin);if(u.origin===raw.apiKeyOrigin&&voiceAddress({preset:'custom',baseUrl:u.origin}))apiKeyOrigin=u.origin;}catch{}
  return {preset,baseUrl:parsed?.baseUrl||'',model,apiKeyEnc:apiKeyOrigin?apiKeyEnc:'',apiKeyOrigin};
}
function createVoiceConfig({initial,protect,unprotect,save,localAvailable=()=>false}={}){
  if(![protect,unprotect,save].every(fn=>typeof fn==='function'))throw new TypeError('voice config dependencies required');
  let state=normalize(initial),key='';
  if(state.apiKeyEnc)try{key=unprotect(state.apiKeyEnc)||'';}catch{}
  function effective(enabled){
    const address=voiceAddress(state);
    return {enabled:enabled===true,preset:state.preset,baseUrl:state.baseUrl,model:state.model,apiKey:state.preset!=='windows'&&address?.origin===state.apiKeyOrigin?key:'',localReady:localAvailable()===true};
  }
  function publicConfig(){
    const cfg=effective(true),address=voiceAddress(state);
    return {preset:state.preset,baseUrl:state.baseUrl,model:state.model,origin:address?.origin||'',configured:!!selectProvider(cfg),hasApiKey:!!cfg.apiKey,storedKey:!!state.apiKeyEnc,localReady:localAvailable()===true};
  }
  function update(patch){
    const p=patch&&typeof patch==='object'?patch:{},next={...state};let nextKey=key;
    if(owns(p,'preset')){
      if(!knownPreset(p.preset))return {ok:false,reason:'invalid-preset'};
      if(p.preset!==state.preset){
        next.preset=p.preset;next.baseUrl=PRESETS[p.preset].baseUrl;next.model=PRESETS[p.preset].model;
      }
    }
    if(owns(p,'baseUrl')){
      if(typeof p.baseUrl!=='string'||p.baseUrl.length>500)return {ok:false,reason:'invalid-address'};
      next.baseUrl=p.baseUrl.trim();
    }
    if(next.preset==='windows'&&next.baseUrl)return {ok:false,reason:'invalid-address'};
    const address=voiceAddress(next);
    if(next.baseUrl&&!address)return {ok:false,reason:'invalid-address'};
    if(address)next.baseUrl=address.baseUrl;
    if(owns(p,'model')){
      if(typeof p.model!=='string'||!voiceModel(p.model,next.preset))return {ok:false,reason:'invalid-model'};
      next.model=voiceModel(p.model,next.preset);
    }
    if(p.clearApiKey===true){nextKey='';next.apiKeyEnc='';next.apiKeyOrigin='';}
    else if(owns(p,'apiKey')){
      if(typeof p.apiKey!=='string'||p.apiKey.length>4096)return {ok:false,reason:'invalid-key'};
      const supplied=p.apiKey.trim();
      if(supplied){
        if(next.preset==='windows'||!address||/[\x00-\x20\x7f]/.test(supplied))return {ok:false,reason:'invalid-key'};
        let sealed='';
        try{sealed=protect(supplied)||'';}catch{}
        if(typeof sealed!=='string'||!sealed.startsWith('v1:'))return {ok:false,reason:'encryption-unavailable'};
        next.apiKeyEnc=sealed;next.apiKeyOrigin=address.origin;nextKey=supplied;
      }
    }
    try{if(save(next)!==true)return {ok:false,reason:'save-failed'};}catch{return {ok:false,reason:'save-failed'};}
    state=next;key=nextKey;
    return {ok:true,config:publicConfig()};
  }
  return Object.freeze({effective,publicConfig,update});
}
module.exports={createVoiceConfig,PRESETS};
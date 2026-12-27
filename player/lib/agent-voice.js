'use strict';

const MAX_SECONDS = 30;
const MAX_BYTES = 8 * 1024 * 1024;
const TICKET_MS = 60000;
const MIME_TYPES = Object.freeze({
  'audio/webm': 'webm', 'audio/webm;codecs=opus': 'webm',
  'audio/ogg': 'ogg', 'audio/ogg;codecs=opus': 'ogg',
  'audio/wav': 'wav', 'audio/mp4': 'm4a',
});

/**
 * Voice upload is opt-in and bound to the selected transcription destination.
 * Official OpenAI uses gpt-transcribe per current documentation:
 * https://developers.openai.com/api/docs/guides/speech-to-text
 * Custom compatible servers may use their own self-hosted whisper-1 alias.
 */
function voiceAddress(config) {
  if (!config) return null;
  const preset = typeof config.preset === 'string' ? config.preset : config.preset?.id;
  if(preset==='windows')return {baseUrl:'',endpoint:'windows-speech:zh-CN',origin:'本机 Windows 中文语音（离线）',loopback:true,preset};
  if (!['openai','custom'].includes(preset) || typeof config.baseUrl !== 'string') return null;
  let url;
  try { url = new URL(config.baseUrl.trim()); } catch { return null; }
  const host = url.hostname.toLowerCase();
  const loopback = ['localhost','127.0.0.1','[::1]'].includes(host);
  if (url.username || url.password || url.search || url.hash ||
      (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback))) return null;
  if (preset === 'openai' && (url.origin !== 'https://api.openai.com')) return null;
  const base = url.href.replace(/\/+$/,'').replace(/\/chat\/completions$/i,'').replace(/\/audio\/transcriptions$/i,'');
  const endpoint = /\/v\d+$/i.test(base) ? base + '/audio/transcriptions' : base + '/v1/audio/transcriptions';
  return { baseUrl:base, endpoint, origin:url.origin, loopback, preset };
}
function voiceModel(value,preset) {
  const model=typeof value==='string'?value.trim():'';
  if(preset==='windows')return !model||model==='zh-CN'?'zh-CN':'';
  if(!model)return preset==='openai'?'gpt-transcribe':'whisper-1';
  return /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,99}$/.test(model)?model:'';
}
function selectProvider(config) {
  if(!config||config.enabled!==true)return null;
  const address=voiceAddress(config);
  if(!address)return null;
  if(address.preset==='windows')return config.localReady===true?{endpoint:address.endpoint,origin:address.origin,key:'',model:'zh-CN',preset:'windows'}:null;
  const key=typeof config.apiKey==='string'?config.apiKey:'';
  const model=voiceModel(config.model,address.preset);
  if(!model||(!address.loopback&&!key))return null;
  return {endpoint:address.endpoint,origin:address.origin,key,model,preset:address.preset};
}
function bufferOf(value) {
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer,value.byteOffset,value.byteLength);
  return null;
}
function createVoiceSession({getOwner,getConfig,fetchImpl,localTranscribe,makeId,now=Date.now,setTimer=setTimeout,clearTimer=clearTimeout}={}) {
  if(![getOwner,getConfig,fetchImpl,makeId].every(fn=>typeof fn==='function'))throw new TypeError('voice dependencies required');
  let ticket=null, active=null;
  const sameOwner=owner=>!!owner&&owner===getOwner();
  const provider=()=>selectProvider(getConfig());
  function status(owner) {
    if(!sameOwner(owner))return {ok:false,enabled:false,available:false};
    const p=provider();
    return {ok:true,enabled:getConfig()?.enabled===true,available:!!p,origin:p?.origin||'',model:p?.model||'',maxSeconds:MAX_SECONDS};
  }
  function invalidate() {
    ticket=null;
    if(active){active.controller.abort();active=null;}
  }
  function begin(owner) {
    if(!sameOwner(owner))return {ok:false,reason:'unauthorized'};
    const p=provider();
    if(!p)return {ok:false,reason:'disabled-or-unconfigured'};
    invalidate();
    const id=makeId();
    ticket={id,owner,p,expires:now()+TICKET_MS};
    return {ok:true,id,origin:p.origin,model:p.model,maxSeconds:MAX_SECONDS,format:p.preset==='windows'?'wav':'original'};
  }
  function allowMedia(owner, types) {
    const current=provider();
    return sameOwner(owner)&&!!ticket&&ticket.owner===owner&&now()<=ticket.expires&&
      !!current&&current.endpoint===ticket.p.endpoint&&current.key===ticket.p.key&&current.model===ticket.p.model&&Array.isArray(types)&&types.length===1&&types[0]==='audio';
  }
  function cancel(owner,id) {
    if(!sameOwner(owner))return false;
    if(ticket?.id===id&&ticket.owner===owner){ticket=null;return true;}
    if(active?.id===id&&active.owner===owner){active.controller.abort();if(active?.id===id)active=null;return true;}
    return false;
  }
  async function transcribe(owner,payload) {
    if(!sameOwner(owner)||!ticket||ticket.owner!==owner||ticket.id!==payload?.id)return {ok:false,reason:'unauthorized'};
    const request=ticket; ticket=null; // single use, never retry automatically
    const current=provider();
    if(now()>request.expires||!current||current.endpoint!==request.p.endpoint||current.key!==request.p.key||current.model!==request.p.model)return {ok:false,reason:'expired-or-changed'};
    const mime=typeof payload?.mime==='string'?payload.mime.toLowerCase():'';
    const bytes=bufferOf(payload?.audio);
    if(!Object.hasOwn(MIME_TYPES,mime)||!bytes||bytes.byteLength<1||bytes.byteLength>MAX_BYTES)return {ok:false,reason:'invalid-audio'};
    const controller=new AbortController();
    const operation={id:request.id,owner,controller};active=operation;
    const timer=setTimer(()=>controller.abort(),35000);
    try {
      if(current.preset==='windows'){
        if(mime!=='audio/wav'||typeof localTranscribe!=='function')return {ok:false,reason:'invalid-audio'};
        const result=await localTranscribe(bytes,controller.signal);
        if(controller.signal.aborted)return {ok:false,reason:'cancelled-or-timeout'};
        if(result?.ok!==true)return {ok:false,reason:result?.reason||'local-transcription-unavailable'};
        const text=typeof result.text==='string'?result.text.replace(/[\u0000-\u001f\u007f]/g,' ').trim():'';
        return text?{ok:true,text:text.slice(0,220),truncated:text.length>220||result.truncated===true}:{ok:false,reason:'empty-transcript'};
      }
      const form=new FormData();
      form.append('model',current.model);
      form.append('file',new Blob([bytes],{type:mime.split(';')[0]}),'recording.'+MIME_TYPES[mime]);
      const headers=current.key?{Authorization:'Bearer '+current.key}:{};
      const response=await fetchImpl(current.endpoint,{method:'POST',headers,body:form,signal:controller.signal,redirect:'error'});
      if(controller.signal.aborted)return {ok:false,reason:'cancelled-or-timeout'};
      if(!response?.ok)return {ok:false,reason:'http-error',status:Number(response?.status)||0};
      const data=await response.json();
      if(controller.signal.aborted)return {ok:false,reason:'cancelled-or-timeout'};
      const text=typeof data?.text==='string'?data.text.replace(/[\u0000-\u001f\u007f]/g,' ').trim():'';
      if(!text)return {ok:false,reason:'empty-transcript'};
      // Transcription is only an editable draft; never a command/action.
      return {ok:true,text:text.slice(0,220),truncated:text.length>220};
    } catch {
      return {ok:false,reason:controller.signal.aborted?'cancelled-or-timeout':'transcription-failed'};
    } finally {
      clearTimer(timer);
      if(active===operation)active=null;
    }
  }
  return Object.freeze({status,begin,allowMedia,cancel,invalidate,transcribe});
}
module.exports={selectProvider,voiceAddress,voiceModel,createVoiceSession,MAX_SECONDS,MAX_BYTES};

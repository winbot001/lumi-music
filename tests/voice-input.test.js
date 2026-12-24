'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {createCapture}=require('../renderer/voice-input');
function setup(){
  let media=0,uploads=0,stopped=0,cancels=0;
  const transcripts=[],phases=[];
  class Recorder extends EventTarget {
    constructor(){super();this.state='inactive';this.mimeType='audio/webm';}
    start(){this.state='recording';}
    stop(){this.state='inactive';const e=new Event('dataavailable');Object.defineProperty(e,'data',{value:new Blob(['sample'])});this.dispatchEvent(e);this.dispatchEvent(new Event('stop'));}
  }
  const capture=createCapture({api:{begin:async()=>({ok:true,id:'ticket',origin:'https://example.invalid',maxSeconds:30}),recording:async()=>true,cancel:async()=>{cancels++},transcribe:async p=>{uploads++;assert.equal(p.mime,'audio/webm');return {ok:true,text:'下一首'}}},getMedia:async constraints=>{media++;assert.deepEqual(constraints,{audio:true,video:false});return {getTracks:()=>[{stop:()=>{stopped++}}]}},makeRecorder:()=>new Recorder(),onState:e=>phases.push(e.phase),onTranscript:t=>transcripts.push(t)});
  return {capture,transcripts,phases,counts:()=>({media,uploads,stopped,cancels})};
}
test('recording starts only after explicit start; upload only on explicit submit; transcript is draft',async()=>{
  const {capture,transcripts,phases,counts}=setup();
  assert.deepEqual(counts(),{media:0,uploads:0,stopped:0,cancels:0});
  assert.equal(await capture.start(),true);
  assert.equal(counts().uploads,0);
  assert.equal(await capture.submit(),true);
  assert.equal(counts().uploads,1);
  assert.equal(counts().stopped,1);
  assert.deepEqual(transcripts,['下一首']);
  assert.deepEqual(phases,['requesting','recording','transcribing','idle']);
});
test('cancel stops microphone without uploading audio',async()=>{
  const {capture,counts,transcripts}=setup();await capture.start();capture.cancel();assert.equal(counts().stopped,1);assert.equal(counts().uploads,0);assert.deepEqual(transcripts,[]);assert.equal(capture.busy(),false);
});
test('permission denial prevents microphone access',async()=>{
  let media=0;
  const capture=createCapture({api:{begin:async()=>({ok:false,reason:'disabled'}),cancel:async()=>{}},getMedia:async()=>{media++;},makeRecorder:()=>{}});
  assert.equal(await capture.start(),false);assert.equal(media,0);
});

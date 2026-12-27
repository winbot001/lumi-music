// SPDX-License-Identifier: MIT
'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');
const {EchoCanceller}=require('../renderer/voice-aec');
const {create,queue,resolve}=require('../renderer/voice-synthesis');
const {Sentences}=require('../lib/voice-studio');
const tick=()=>new Promise(r=>setImmediate(r));
function random(seed){
  return ()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return (seed/4294967296-.5)*.4}
}
test('AEC passes near voice without a reference and bounds PCM',()=>{
 const f=new EchoCanceller();
 assert.deepEqual(Array.from(f.process(new Float32Array([0,.5,-.5,2,-2]),new Float32Array(5))),[0,16384,-16384,32767,-32768]);
 assert.throws(()=>f.process(new Float32Array(1),new Float32Array(0)));
});
test('synthetic 137 ms speaker delay with a second reflection and independent near speech',t=>{
 const f=new EchoCanceller(),n=1280,d=2192,src=Float32Array.from({length:n*16},random(17)),near=random(63),noise=random(81);
 let before=0,after=0,clean=0,loss=0;
 for(let j=0;j<16;j++){
   const voice=Float32Array.from({length:n},()=>j>=11?near():0);
   const mic=voice.map((v,k)=>v+.003*noise()+.28*(src[j*n+k-d]||0)+.12*(src[j*n+k-d-35]||0));
   const y=f.process(mic,src.subarray(j*n,j*n+n));
   if(j<5)continue;
   for(let k=0;k<n;k++){
     if(j<11){before+=mic[k]**2;after+=(y[k]/32768)**2}
     else{clean+=voice[k]**2;loss+=(voice[k]-y[k]/32768)**2}
   }
 }
 const db=10*Math.log10(before/after),snr=10*Math.log10(clean/loss);
 t.diagnostic('synthetic echo attenuation '+db.toFixed(1)+' dB, double-talk near signal/error '+snr.toFixed(1)+' dB');
 assert.ok(db>25&&snr>20);
});
for(const rate of [44100,48000])test('worklet mono 16 kHz, synchronized stereo reference and flush at '+rate,()=>{
 let Capture;const frames=[];
 vm.runInNewContext(readFileSync(require.resolve('../renderer/voice-worklet'),'utf8'),{
   registerProcessor:(id,k)=>{assert.equal(id,'lumi-capture');Capture=k},sampleRate:rate,
   AudioWorkletProcessor:class{constructor(){this.port={postMessage:m=>frames.push(m)}}}
 });
 const c=new Capture();
 for(let i=0;i<rate;i+=128){
   const data=v=>new Float32Array(Math.min(128,rate-i)).fill(v);
   c.process([[data(.125)],[data(.25),data(.75)]]);
 }
 c.port.onmessage({data:'flush'});assert.equal(frames.pop().end,true);
 assert.equal(frames.reduce((s,m)=>s+m.mic.length,0),16000);
 assert.ok(frames.every(m=>m.mic.every(v=>v===.125)&&m.ref.every(v=>v===.5)&&m.mic.length===m.ref.length));
});
test('shared voice selection preserves the system preference and both Chinese timbres',()=>{
 const system=(name,strict)=>({name,strict});
 assert.deepEqual(resolve('本地',system,true),{name:'本地',strict:true});
 for(const name of ['CosyVoice · 中文女','CosyVoice · 中文男'])assert.deepEqual(resolve(name,system,true),{name,cosy:true});
});
test('queued sentences end in order, stop drops late text and the next answer can speak',async()=>{
 const played=[];
 const q=queue(text=>!!played.push(text));
 const flow=new Sentences((id,text)=>{q.push({id,text});return true});
 flow.push(1,'第一');assert.deepEqual(played,[]);
 flow.push(1,'句。第二句！第三句。');assert.deepEqual(played,['第一句。']);
 q.ended(true);await tick();assert.deepEqual(played,['第一句。','第二句！']);
 q.stop();flow.push(1,'迟到的句子。');flow.push(2,'新的回答',true);
 assert.deepEqual(played,['第一句。','第二句！','新的回答']);
});
test('PCM frames schedule once on the same clock and stale frames cannot restart sound',async()=>{
 let receive;const calls=[],scheduled=[],events=[];
 const bridge={onStudioPcm:cb=>receive=cb,studioSynth:async m=>{calls.push(m);return true}};
 const ctx={resume:async()=>{},state:'running',currentTime:1,
  createBuffer:(c,n,hz)=>({duration:n/hz,getChannelData:()=>new Float32Array(n)}),
  createBufferSource:()=>({connect(){},disconnect(){},start(at){this.at=at;scheduled.push(this)},stop(){this.stopped=true}})};
 const synth=create(bridge,()=>ctx);
 const cb={start:()=>events.push('start'),end:()=>events.push('end'),error:()=>events.push('error')};
 synth.speak('你好',cb);await tick();
 const frame={token:1,rate:22050,pcm:new Uint8Array(4410)};
 receive(frame);receive(frame);receive({token:1,done:true});
 assert.deepEqual(events,['start']);assert.ok(Math.abs(scheduled[1].at-scheduled[0].at-.1)<.0001);
 scheduled[0].onended();scheduled[1].onended();assert.deepEqual(events,['start','end']);
 synth.speak('取消',cb);await tick();receive({...frame,token:2});synth.cancel();receive({...frame,token:2});
 assert.equal(scheduled.length,3);assert.equal(scheduled[2].stopped,true);
 assert.deepEqual(calls.at(-1),{token:2,cancel:true});
});

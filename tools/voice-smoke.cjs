// SPDX-License-Identifier: MIT
// No physical input or playback. Pass a 16 kHz PCM16 mono wake+pause test WAV.
'use strict';
const path=require('node:path'),fs=require('node:fs'),assert=require('node:assert/strict');
const root=path.resolve(process.argv[2]||path.join(__dirname,'..'));
const js=fs.existsSync(path.join(root,'../app/lib/voice-studio.js'))?path.join(root,'../app/lib'):path.resolve(__dirname,'../player/lib');
const {Studio}=require(path.join(js,'voice-studio'));
const wav=fs.readFileSync(process.argv[3]);
assert.equal(wav.readUInt32LE(24),16000);
assert.equal(wav.readUInt16LE(22),1);
assert.equal(wav.readUInt16LE(34),16);
const data=wav.indexOf('data');assert.ok(data>0);
const samples=Buffer.concat([wav.subarray(data+8,data+8+wav.readUInt32LE(data+4)),Buffer.alloc(48000)]);
const owner={},actions=[],events=[],phases=[];
const studio=new Studio({root,owner:()=>owner,allowed:()=>true,blocked:()=>false,
 inputEnabled:()=>true,islandActive:()=>true,name:()=> 'CosyVoice · 中文女',
 main:(k,m)=>{if(k==='studio:mic')events.push(m.cmd)},pet:()=>true,island:m=>phases.push(m.phase),
 record:()=>{},confirm:m=>actions.push(m)});
const wait=ms=>new Promise(r=>setTimeout(r,ms));
(async()=>{
 try{
  assert.ok(studio.asr);
  assert.ok(studio.action('wake'));
  const id=studio.ticket.id;
  studio.input(owner,{id,kind:'started'});
  for(let i=0;i<samples.length&&studio.ticket?.id===id;i+=2560){
    studio.input(owner,{id,pcm:samples.subarray(i,i+2560)});
    await wait(16);
  }
  for(let i=0;i<200&&studio.ticket;i++)await wait(60);
  const preview=studio.snapshot();console.log('review',preview.phase,preview.mode,preview.action,preview.error);
  assert.equal(preview.phase,'preview');assert.equal(preview.mode,'island');assert.equal(preview.action,'pause');
  assert.ok(phases.includes('listening')&&phases.includes('transcribing')&&phases.includes('preview'));
  assert.deepEqual(events,['start','stop']);
  assert.equal(actions.length,0);
  assert.ok(studio.action('confirm','island'));
  assert.deepEqual(actions,[{action:'pause'}]);
  assert.equal(studio.mode,'wake');
  assert.ok(studio.action('wake'));
  assert.equal(studio.wake,false);assert.equal(studio.busy,false);
  assert.deepEqual(events,['start','stop','start','stop']);
  console.log('PASS wake → speech → endpoint → preview → manual confirm once → rearm → stop');
 }finally{studio.close()}
})().catch(err=>{console.error(err);process.exitCode=1});

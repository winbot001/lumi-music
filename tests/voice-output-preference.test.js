'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {normalizeVoiceName,voicePreviewPolicy}=require('../lib/voice-output-preference');
const {selectLocalChineseVoice,localChineseVoices,createVoiceOutput}=require('../renderer/voice-output');
const voices=[{name:'Microsoft Huihui',lang:'zh-CN',localService:true},{name:'Microsoft Kangkang',lang:'zh-CN',localService:true},{name:'Microsoft Yaoyao',lang:'zh-CN',localService:true},{name:'Remote Chinese',lang:'zh-CN',localService:false},{name:'English',lang:'en-US',localService:true}];
test('local output voice preference is independent, bounded and only resolves installed local Chinese voices',()=>{
 assert.equal(normalizeVoiceName(' Microsoft Yaoyao '),'Microsoft Yaoyao');assert.equal(normalizeVoiceName(''),'');assert.equal(normalizeVoiceName('x\nq'),null);assert.equal(normalizeVoiceName('x'.repeat(161)),null);
 assert.equal(localChineseVoices(voices).length,3);assert.equal(selectLocalChineseVoice(voices).name,'Microsoft Huihui');
 assert.equal(selectLocalChineseVoice(voices,'Microsoft Kangkang').name,'Microsoft Kangkang');
 assert.equal(selectLocalChineseVoice(voices,'Remote Chinese',true),null);assert.equal(selectLocalChineseVoice(voices,'unknown',true),null);
 assert.equal(selectLocalChineseVoice(voices,'missing').name,'Microsoft Huihui');
});
test('audition is explicit, denied during snapshot/quiet/focus/mic/hidden/night',()=>{
 assert.equal(voicePreviewPolicy({hour:13}).ok,true);
 for(const state of [{isSnapshot:true},{hidden:true},{suppressed:true},{recording:true},{focusing:true},{dnd:true},{hour:23},{hour:3}])assert.equal(voicePreviewPolicy({hour:13,...state}).ok,false,JSON.stringify(state));
});
test('one-shot audition mode does not enable automatic voice and stops when gate changes',()=>{
 let blocked=false;const calls=[],states=[];const ctl=createVoiceOutput({canSpeak:req=>req.mode==='audition'&&!blocked,adapter:{speak:(t,v,e,p)=>calls.push({t,v,e,p}),cancel:()=>{}},notify:s=>states.push(s)});
 assert.equal(ctl.start('normal',voices[0]),false);
 assert.equal(ctl.start('explicit sample',voices[1],{mode:'audition',mood:'calm'}),true);
 calls[0].e.start();assert.equal(ctl.status(),'speaking');
 blocked=true;calls[0].e.boundary({charIndex:1,name:'word'});assert.equal(ctl.status(),'idle');assert.equal(states.at(-1).reason,'suppressed');
 assert.equal(ctl.start('normal',voices[0]),false);
});
test('output settings are separate and the production preview route has fixed text only',()=>{
 const read=p=>fs.readFileSync(path.join(__dirname,'..',p),'utf8');const html=read('renderer/index.html'),pet=read('renderer/pet.js'),main=read('main.js');
 assert.match(html,/id="voiceOutputName"/);assert.match(html,/id="voiceOutputPreview"/);assert.match(html,/id="voiceServicePreset"/);
 assert.match(pet,/voiceOutput\.start\('你好，我是 Lumi。今天想听点什么呢？',localVoice,\{mode:'audition'/);assert.match(main,/voicePreviewPolicy\(\{isSnapshot:IS_SNAPSHOT/);
});
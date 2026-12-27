'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {createVoiceOutput,voiceStyle,voiceBoundaryCue}=require('../renderer/voice-output');
const approved=require('../preview/performance-v2'),live=require('../renderer/pet-performance-v2'),legacy=require('../renderer/pet-motion-library');
test('production catalog matches approved V2 exactly and excludes retired actions',()=>{
 const a=approved.upgrade(legacy),b=live.upgrade(legacy);
 assert.deepEqual(b.ATOMS,a.ATOMS);assert.deepEqual(b.SEQUENCES,a.SEQUENCES);assert.deepEqual(b.STANCES,a.STANCES);assert.deepEqual(live.face,approved.face);
 assert.equal(b.ATOM_IDS.length,28);assert.equal(b.STANCE_IDS.length,14);assert.equal(b.SEQUENCE_IDS.length,10);
 assert.equal(b.STANCES.typing_work,undefined);assert.equal(b.STANCES.sweeping_tidy,undefined);
});
test('real utterance start and boundary events drive approximate cue only, never text or stale callbacks',()=>{
 const events=[],statuses=[],cues=[],styles=[];let allowed=true;
 const out=createVoiceOutput({canSpeak:()=>allowed,adapter:{speak:(t,v,e,p)=>{events.push(e);styles.push(p);},cancel:()=>{}},notify:s=>statuses.push(s),notifyBoundary:c=>cues.push(c)});
 out.start('你好，世界。',{localService:true},{mood:'happy'});events[0].boundary({charIndex:0,name:'word'});assert.equal(cues.length,0);
 events[0].start();events[0].boundary({charIndex:0,name:'word'});events[0].boundary({charIndex:0,name:'word'});events[0].boundary({charIndex:2,name:'word'});
 assert.deepEqual(cues.map(x=>x.shape),['open','rest']);assert.ok(cues.every(x=>Object.keys(x).sort().join(',')==='id,shape'));assert.deepEqual(styles[0],voiceStyle('happy'));
 out.start('新回复',{localService:true},{mood:'focus'});events[0].boundary({charIndex:3,name:'word'});events[1].start();events[1].boundary({charIndex:0,name:'sentence'});assert.equal(cues.at(-1).shape,'small');
 allowed=false;events[1].boundary({charIndex:2,name:'word'});assert.equal(out.status(),'idle');assert.equal(statuses.at(-1).reason,'suppressed');events[1].boundary({charIndex:1,name:'word'});assert.equal(cues.length,3);
});
test('voice presets are bounded, immutable and default unknown context to idle',()=>{
 for(const mood of ['happy','focus','calm','idle','unknown','__proto__']){
  const p=voiceStyle(mood);assert.ok(p.rate>=.85&&p.rate<=1.1);assert.ok(p.pitch>=.95&&p.pitch<=1.1);assert.ok(p.volume<=.9);
  assert.ok(Object.isFrozen(p));
 }
 assert.deepEqual(voiceStyle('__proto__'),voiceStyle('idle'));
 assert.equal(voiceBoundaryCue('你好',{charIndex:99},-1),null);
});
test('renderer installs approved face before motion and boundary callback is separate from text typing',()=>{
 const read=p=>fs.readFileSync(path.join(__dirname,'../renderer',p),'utf8');
 const html=read('pet.html'),js=read('pet.js'),face=read('pet-performance-face.js');
 assert.ok(html.indexOf('src="pet-performance-v2.js"')<html.indexOf('src="pet-motion.js"'));
 assert.ok(html.indexOf('src="pet-performance-face.js"')<html.indexOf('src="pet-motion.js"'));
 assert.match(face,/voice-mouth-active/);assert.match(js,/utter\.onboundary/);assert.match(js,/notifyBoundary:applyVoiceBoundary/);
 assert.match(js,/onActive:\(active,kind\)=>motion\('setVideoPerformanceActive',active,kind\)/);
});

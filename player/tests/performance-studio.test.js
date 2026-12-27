'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const legacy=require('../renderer/pet-motion-library');
const perf=require('../preview/performance-v2'),v2=perf.upgrade(legacy);
test('independent candidate covers every original action, stance, sequence and face without resurrecting retired moves',()=>{
  assert.deepEqual(Object.keys(v2.ATOMS),legacy.ATOM_IDS);
  assert.deepEqual(Object.keys(v2.STANCES),legacy.STANCE_IDS);
  assert.deepEqual(Object.keys(v2.SEQUENCES),legacy.SEQUENCE_IDS);
  assert.deepEqual(Object.keys(perf.face).sort(),[...legacy.MOODS].sort());
  assert.equal(v2.ATOMS.typing_work,undefined);assert.equal(v2.STANCES.sweeping_tidy,undefined);
  assert.notEqual(v2.ATOMS.happyWave,legacy.ATOMS.happyWave);
  assert.equal(legacy.VERSION,'1.0.0');
});
test('all 28 authored shots are finite ordered tracks with normalized endpoints',()=>{
  for(const id of legacy.ATOM_IDS){
    const a=v2.ATOMS[id];assert.ok(a.duration>=900&&a.duration<=2200,id);
    for(const track of [a.head,a.eyes,a.antenna,a.neck,a.body,a.eyeBars,a.arms?.L,a.arms?.R].filter(Boolean)){
      assert.equal(track[0][0],0,id);assert.equal(track.at(-1)[0],1,id);
      let previous=-1;for(const [at,value] of track){assert.ok(at>previous&&at<=1,id);previous=at;assert.ok(Object.values(value).every(Number.isFinite),id);}
    }
  }
});
test('candidate default stance arm curves remain inside sampled safety envelope',()=>{
  let samples=0;
  for(const a of Object.values(v2.ATOMS))for(const side of ['L','R']){
    const frames=a.arms?.[side];if(!frames)continue;
    const base=v2.STANCES.calm_float.arms[side];let previous=null;
    for(const [,p] of frames){
      const q=legacy.clampArmPose(side,{lift:base.lift+p.lift,fold:base.fold+p.fold,shrug:base.shrug+p.shrug});
      if(previous)for(let j=0;j<=20;j++){
        const s=j/20,pose={lift:previous.lift+(q.lift-previous.lift)*s,fold:previous.fold+(q.fold-previous.fold)*s,shrug:previous.shrug+(q.shrug-previous.shrug)*s};
        assert.ok(legacy.isArmPoseSafe(side,pose),a.id+' '+side+' '+j);samples++;
      }
      previous=q;
    }
  }
  assert.ok(samples>=3339);
});
test('studio stage is local, has no audio capture, no production IPC, and no app control',()=>{
  const read=n=>fs.readFileSync(path.join(__dirname,'../preview',n),'utf8');
  const stage=read('performance-pet.html'),js=read('performance-stage.js');
  assert.doesNotMatch(stage,/src="[^"]*\/pet\.js"/);assert.doesNotMatch(js,/getUserMedia|speechSynthesis|\.speak\s*\(|window\.lumi\.|fetch\s*\(/);
  assert.match(read('performance-studio.html'),/performance-pet\.html\?mode=legacy/);
  assert.match(read('performance-studio.html'),/performance-pet\.html\?mode=v2/);
});
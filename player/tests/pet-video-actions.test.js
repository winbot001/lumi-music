'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const api=require('../renderer/pet-video-actions');
const settings=require('../lib/system-shell');
const lib=require('../renderer/pet-motion-library');
function fixture(){
  const classes=new Set(),body={dataset:{},classList:{add:x=>classes.add(x),remove:x=>classes.delete(x)}};
  const video={pause(){this.paused=true},load(){},removeAttribute(){delete this.src},play(){this.paused=false;return Promise.resolve()}};
  let now=0,allowed=true,wakes=0,timer;
  const player=api.createPlayer({video,body,canPlay:()=>allowed,wake:()=>wakes++,clock:()=>now,setTimer:f=>(timer=f,1),clearTimer:()=>{timer=null}});
  return {video,body,classes,player,advance:t=>now+=t,allow:v=>allowed=v,wakeCount:()=>wakes,timeout:()=>timer?.()};
}
test('exact manual motion intent and four whitelisted families only',()=>{
  assert.equal(api.parseManual('请给我跳舞'),'dance');
  assert.equal(api.parseManual('给我跳个舞！'),'dance');
  assert.equal(api.parseManual('练功'),'kungfu');
  assert.equal(api.parseManual('御剑飞行'),'sword_flight');
  assert.equal(api.parseManual('停止表演'),'auto');
  assert.equal(api.parseManual('扫地'),null);
  assert.equal(api.parseManual('打开网页然后跳舞'),null);
  assert.equal(api.choose({kind:'plan-failed',steps:10}),null);
  assert.equal(api.choose({kind:'plan-complete',steps:3}),'sword_flight');
  assert.equal(api.choose({kind:'plan-complete',steps:2}),'sword_dance');
  assert.equal(api.choose({kind:'plan-complete',steps:1}),null);
  assert.equal(api.choose({kind:'focus-complete'}),'kungfu');
});
test('video plays once, alternates variants and restores vector on end/error',()=>{
  const f=fixture();assert.equal(f.player.trigger({kind:'manual',action:'dance'}),true);
  assert.equal(f.classes.size,0);assert.equal(f.video.muted,true);assert.equal(f.video.loop,false);
  f.video.onplaying();assert.equal(f.body.dataset.videoAction,'dance');
  assert.equal(f.player.getState().clip,'dance');f.video.onended();
  assert.equal(f.player.getState(),null);assert.equal(f.classes.size,0);
  f.player.trigger({kind:'manual',action:'dance'});f.video.onplaying();
  assert.equal(f.player.getState().clip,'dance-alt');f.video.onerror();
  assert.equal(f.player.getState(),null);assert.equal(f.wakeCount(),2);
});
test('quiet gate, cooldown and duplicates suppress auto actions and timeouts recover',()=>{
  const f=fixture();f.allow(false);assert.equal(f.player.trigger({kind:'music-start'}),false);
  f.allow(true);assert.equal(f.player.trigger({kind:'music-start'}),true);f.video.onplaying();f.video.onended();
  f.advance(61000);assert.equal(f.player.trigger({kind:'music-start'}),false);
  assert.equal(f.player.trigger({kind:'plan-complete',id:'a',steps:3}),true);
  f.video.onplaying();f.video.onended();f.advance(1000000);
  assert.equal(f.player.trigger({kind:'plan-complete',id:'a',steps:3}),false);
  assert.equal(f.player.trigger({kind:'plan-complete',id:'b',steps:3}),true);f.timeout();
  assert.equal(f.player.getState(),null);
});
test('retired activities cannot reappear and legacy true cannot restore patrol',()=>{
  assert.equal(lib.STANCES.typing_work,undefined);assert.equal(lib.STANCES.sweeping_tidy,undefined);
  assert.equal(settings.normalizeSettings({patrolEnabled:true}).patrolEnabled,false);
  assert.equal(settings.mergeSettings({}, {patrolEnabled:true}).patrolEnabled,false);
  const html=fs.readFileSync(path.join(__dirname,'../renderer/pet.html'),'utf8');
  assert.doesNotMatch(html,/prop-typing|prop-sweeping/);
  assert.equal(api.isAction('typing_work'),false);assert.equal(api.isAction('sweeping_tidy'),false);
  const main=fs.readFileSync(path.join(__dirname,'../main.js'),'utf8');
  assert.doesNotMatch(main,/setPetActivity\('sweeping_tidy'|label: '桌面漫步（屏幕穿梭）'/);
  for(const id of Object.values(api.actions).flat())assert.ok(fs.statSync(path.join(__dirname,'../assets/pet-actions',id+'.webm')).size>1000);
});
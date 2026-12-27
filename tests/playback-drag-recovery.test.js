'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const ui=require('../renderer/player-ui-logic'),physics=require('../lib/pet-physics');
const mk=id=>({id,stream:'local:'+id,kind:'local'});
test('decode, unsupported, local load failure and local timeout are skippable; pause/autoplay/remote network are not',()=>{
 const local=mk('a'),remote={kind:'online'};
 for(const error of [{code:3},{code:4},{code:2},{name:'NotSupportedError'},{name:'PlaybackTimeoutError'}])assert.equal(ui.isSkippablePlaybackFailure(error,null,local),true);
 for(const error of [{code:1},{name:'AbortError'},{name:'NotAllowedError'},{name:'SecurityError'}])assert.equal(ui.isSkippablePlaybackFailure(error,null,local),false);
 assert.equal(ui.isSkippablePlaybackFailure({code:2},null,remote),false);
 assert.equal(ui.isSkippablePlaybackFailure({code:3},null,remote),true);
});
test('failure recovery skips attempted IDs, respects sequential end and bounds repeat/shuffle',()=>{
 const q=[mk('a'),mk('b'),mk('c')],failed=new Set(['a','b']);
 assert.equal(ui.nextPlayableCandidate(q,1,'b',failed,{repeat:0}),2);
 assert.equal(ui.nextPlayableCandidate(q,2,'c',new Set(['c']),{repeat:0}),-1);
 assert.equal(ui.nextPlayableCandidate(q,2,'c',new Set(['c']),{repeat:1}),0);
 assert.equal(ui.nextPlayableCandidate(q,2,'c',new Set(['c']),{repeat:2}),0);
 assert.equal(ui.nextPlayableCandidate(q,1,'b',failed,{shuffle:true,random:()=>.5}),2);
 assert.equal(ui.nextPlayableCandidate(q,2,'c',new Set(['a','b','c']),{repeat:1,shuffle:true}),-1);
 assert.equal(ui.nextPlayableCandidate([mk('a')],0,'a',new Set(['a']),{repeat:2}),-1);
 assert.equal(ui.nextPlayableCandidate([mk('a'),{id:'empty'},mk('c')],0,'a',new Set(['a']),{}),2);
});
test('drag tracker uses native cursor deltas, unchanged frames avoid setBounds, preserves exact DPI dimensions and stationary release',()=>{
 const drag=physics.createDragTracker({x:-400,y:200,width:261,height:237},{x:-350,y:240},0);
 assert.equal(drag.step({x:-350,y:240},16).changed,false);
 assert.deepEqual(drag.step({x:-330,y:230},32),{changed:true,bounds:{x:-380,y:190,width:261,height:237}});
 assert.equal(drag.step({x:-330,y:230},48).changed,false);
 assert.deepEqual(drag.step({x:-320,y:250},64).bounds,{x:-370,y:210,width:261,height:237});
 for(let at=80;at<=176;at+=16)drag.step({x:-320,y:250},at);
 assert.equal(drag.velocity().speed,0);
 assert.equal(drag.step({x:-319,y:250},192).changed,true);
});

function playbackFixture(){
 const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
 const {createExecutor}=require('../renderer/agent-player-actions');
 const source=fs.readFileSync(path.join(__dirname,'../renderer/app.js'),'utf8');
 const tracks=['a','b','c'].map(id=>({id:'local-'+id,title:id,kind:'local',stream:'lumi://file/fixture-'+id+'.wav'}));
 const state={current:tracks[0],queue:tracks,index:0,playing:false,shuffle:false,repeat:0,library:tracks};
 const events=new Map(),calls=[],notices=[],timers=new Map();
 let mediaSource=tracks[0].stream;
 const audio={paused:true,error:null,currentTime:0,
  get src(){return mediaSource},set src(value){mediaSource=value;this.paused=true;this.error=null;},
  addEventListener(name,handler){events.set(name,handler)},
  play(){const source=this.src;return new Promise((resolve,reject)=>calls.push({
    source,
    success:()=>{if(this.src===source){this.paused=false;events.get('playing')?.();}resolve();},
    fail:()=>{const error=Object.assign(new Error('bad fixture'),{name:'NotSupportedError',code:4});if(this.src===source){this.error=error;events.get('error')?.();}reject(error);}
  }))},
  pause(){this.paused=true;events.get('pause')?.();}
 };
 const noop=()=>{};
 const context=vm.createContext({state,audio,playerUi:ui,performance:{now:()=>12345},queueMicrotask,
  console:{warn:noop},toast:s=>notices.push(s),$:(id)=>({setAttribute:noop}),
  renderNowPlaying:noop,renderPlayIcons:noop,paintSeek:noop,renderQueuePanel:noop,publish:noop,
  persistSoon:noop,stopBeatDetector:noop,startBeatDetector:noop,startVisualizer:noop,ensureGraph:noop,
  ctx:null,beatEnergy:0,lastBeatAt:0,beatWindow:null,
  setTimeout:fn=>{const id=Symbol();timers.set(id,fn);return id;},clearTimeout:id=>timers.delete(id)});
 const functions=source.slice(source.indexOf('function playTrack('),source.indexOf('// --------------------------------------------------------------- progress & volume'));
 const listeners=source.slice(source.indexOf("audio.addEventListener('playing'"),source.indexOf('function seekBy('));
 vm.runInContext(functions+listeners,context);
 const run=code=>vm.runInContext(code,context);
 const executor=createExecutor({snapshot:()=>({trackId:state.current?.id||'',paused:audio.paused,playing:state.playing&&!audio.paused,queueLength:state.queue.length,time:audio.currentTime,pending:run('playPending')}),
  operations:{play:()=>run('play()'),pause:()=>run('pause()'),next:()=>run('next(false)'),prev:()=>run('prev()'),
   'library-play':id=>{context.selected=tracks.find(t=>t.id===id);return run('playTrack(selected,null,true,false,true)');}}});
 return {tracks,state,audio,calls,notices,timers,executor,run};
}
const yieldMicrotasks=()=>new Promise(resolve=>setImmediate(resolve));

test('generic Play receipt waits across corrupt candidate recovery and verifies the valid successor',async()=>{
 const f=playbackFixture();
 let done=false;const receipt=f.executor.execute({id:'play',action:'play'}).then(r=>{done=true;return r});
 assert.match(f.calls[0].source,/fixture-a/);
 f.calls[0].fail();await yieldMicrotasks();
 assert.match(f.calls[1].source,/fixture-b/);assert.equal(done,false);
 assert.equal(f.state.current.id,'local-b');assert.equal(f.notices.filter(x=>x.includes('已跳过')).length,1);
 f.calls[1].success();assert.equal((await receipt).ok,true);assert.equal(f.state.playing,true);
 assert.equal(f.calls.length,2);assert.equal(f.timers.size,0);
});

test('Pause or a new exact request settles the old receipt without claiming the newer track',async()=>{
 for(const replace of [false,true]){
  const f=playbackFixture();
  const first=f.executor.execute({id:'first',action:'play'});f.calls[0].fail();await yieldMicrotasks();
  assert.equal(f.calls.length,2);
  if(replace){
   const newer=f.executor.execute({id:'new',action:'library-play',args:{id:'local-c'}});
   assert.match(f.calls[2].source,/fixture-c/);f.calls[2].success();
   assert.equal((await newer).ok,true);assert.equal((await first).ok,false);
   f.calls[1].fail();await yieldMicrotasks();assert.equal(f.state.current.id,'local-c');assert.equal(f.state.playing,true);
  }else{
   assert.equal((await f.executor.execute({id:'stop',action:'pause'})).ok,true);
   assert.equal((await first).ok,false);f.calls[1].fail();await yieldMicrotasks();
   assert.equal(f.state.playing,false);assert.equal(f.calls.length,2);
  }
 }
});

test('exact request does not skip to a different song and generic all-failed recovery is a truthful failure',async()=>{
 const exact=playbackFixture();const named=exact.executor.execute({id:'named',action:'library-play',args:{id:'local-a'}});
 exact.calls[0].fail();await yieldMicrotasks();assert.equal((await named).ok,false);
 assert.equal(exact.calls.length,1);assert.equal(exact.state.current.id,'local-a');
 const generic=playbackFixture();const play=generic.executor.execute({id:'play',action:'play'});
 for(let i=0;i<3;i++){generic.calls[i].fail();await yieldMicrotasks();}
 assert.equal((await play).ok,false);assert.equal(generic.state.playing,false);
 assert.equal(generic.calls.length,3);assert.equal(generic.timers.size,0);
});

test('bridge deadline stays unconfirmed when a recovered valid candidate is still loading',async()=>{
 const f=playbackFixture(),{createPlayerBridge}=require('../lib/agent-player-bridge');
 const owner={},outgoing=[],timers=[];
 let bridge;
 bridge=createPlayerBridge({getOwner:()=>owner,makeId:()=>'req',setTimer:fn=>{timers.push(fn);return fn},clearTimer(){},
  send:(_owner,cmd)=>{outgoing.push(cmd);f.executor.execute(cmd).then(result=>bridge.receive(owner,result));return true;}});
 const outcome=bridge.run('play',{});f.calls[0].fail();await yieldMicrotasks();
 assert.equal(f.calls.length,2);timers[0]();
 assert.equal((await outcome).reason,'timeout-unconfirmed');
 f.calls[1].success();await yieldMicrotasks();
 assert.equal(outgoing.length,1);assert.equal(bridge.pendingCount(),0);assert.equal(f.state.playing,true);
});
test('generic Next uses the same recovery receipt instead of reporting failure while the following track starts',async()=>{
 const f=playbackFixture();let settled=false;
 const result=f.executor.execute({id:'next',action:'next'}).then(r=>{settled=true;return r;});
 assert.match(f.calls[0].source,/fixture-b/);
 f.calls[0].fail();await yieldMicrotasks();assert.match(f.calls[1].source,/fixture-c/);
 assert.equal(settled,false);f.calls[1].success();assert.equal((await result).ok,true);
 assert.equal(f.state.current.id,'local-c');
});
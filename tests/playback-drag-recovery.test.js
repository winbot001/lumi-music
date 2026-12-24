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

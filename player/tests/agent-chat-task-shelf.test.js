'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {createChatTaskShelf}=require('../lib/agent-chat-task-shelf');
const read={tool:'player-query',permission:'read-only',args:{query:'volume'}};
const write={tool:'player-action',permission:'action',args:{action:'volume-set',args:{volume:.45}}};
const pending=(steps,expiresAt=1000)=>({state:'awaiting-confirmation',expiresAt,steps,receipts:[],id:'obsolete-approval',goal:'private raw goal'});
test('only safe fixed local draft is parked per session without old approval or raw goal',()=>{
 let time=100;const shelf=createChatTaskShelf({now:()=>time});
 assert.equal(shelf.stash('session-a',pending([write,read])),true);assert.equal(shelf.info('session-b'),null);
 const draft=shelf.peek('session-a');assert.deepEqual(draft.calls,[{tool:'player-action',args:{action:'volume-set',args:{volume:.45}}},{tool:'player-query',args:{query:'volume'}}]);assert.doesNotMatch(JSON.stringify(draft),/obsolete|private/);
 time+=30*60000;assert.equal(shelf.peek('session-a'),null);
});
test('no file, web, desktop, unknown actions, expired approval, or partial uncertain write can be parked',()=>{
 const s=createChatTaskShelf({now:()=>100});
 for(const step of [{tool:'file-read',args:{relative:'notes.txt'}},{tool:'web-read',args:{url:'https://example.com/'}},{tool:'window-focus',args:{id:'window'}},{tool:'player-action',args:{action:'next',args:{}}}])assert.equal(s.stash('a',pending([step])),false);
 assert.equal(s.stash('a',pending([read],100)),false);assert.equal(s.stash('a',{state:'stopped',canResume:true,steps:[write,read],receipts:[{index:0,status:'failed'}]}),false);
});
test('stopped read-only suffix parks only failed and unexecuted reads, not completed side effect',()=>{
 const s=createChatTaskShelf({now:()=>100});
 const p={state:'stopped',canResume:true,steps:[write,read,{tool:'computer-status',permission:'read-only',args:{}}],receipts:[{index:0,status:'completed'},{index:1,status:'failed'}]};
 assert.equal(s.stash('a',p),true);assert.equal(s.info('a').kind,'read-retry');assert.deepEqual(s.peek('a').calls.map(x=>x.tool),['player-query','computer-status']);
 s.discard('a');assert.equal(s.info('a'),null);
});

'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {AgentHabits,parseHabitControl,formatHabits}=require('../lib/agent-habits');
const {AgentRoutines,parseRoutineControl,formatRoutineProposal,nextDaily}=require('../lib/agent-routines');
function fixture(t){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'lumi-memory-routine-'));
 t.after(()=>{const p=path.resolve(root);assert.equal(path.dirname(p),path.resolve(os.tmpdir()));assert.ok(path.basename(p).startsWith('lumi-memory-routine-'));fs.rmSync(p,{recursive:true,force:true});});
 return root;
}
test('habit learning off by default, only coarse opted-in successful types persisted, revocable',t=>{
 const dir=fixture(t);let now=new Date(2026,11,24,9).getTime();const h=new AgentHabits({dir,now:()=>now});
 assert.equal(h.observe('volume-set',{volume:.7}),false);assert.equal(h.settings({enabled:true}),true);
 assert.equal(h.observe('file-read',{text:'secret'}),false);
 assert.equal(h.observe('volume-set',{volume:.72,notes:'private'}),true);
 assert.deepEqual(h.list().entries,[{kind:'volume',value:70,count:1,days:1}]);
 assert.equal(h.observe('focus-start',{minutes:25}),true);
 const raw=fs.readFileSync(path.join(dir,'agent-habits.json'),'utf8');assert.doesNotMatch(raw,/secret|private|notes/);
 const reloaded=new AgentHabits({dir,now:()=>now});assert.equal(reloaded.list().entries.length,2);
 reloaded.settings({enabled:false,proactive:false});assert.equal(reloaded.observe('focus-start',{minutes:25}),false);
 assert.equal(reloaded.clear(),true);assert.equal(reloaded.list().entries.length,0);
 assert.equal(parseHabitControl('不要开启习惯学习'),null);
 assert.match(formatHabits(reloaded.list()),/已关闭/);
});
test('proactive suggestion needs three distinct days, opt-in, allowed context and cooldown',t=>{
 const dir=fixture(t);let now=new Date(2026,11,24,9).getTime();const h=new AgentHabits({dir,now:()=>now});
 h.settings({enabled:true});for(let i=0;i<10;i++)h.observe('focus-start',{minutes:25});
 assert.equal(h.claimSuggestion({allowed:true}),null);
 now+=86400000;h.observe('focus-start',{minutes:25});now+=86400000;h.observe('focus-start',{minutes:25});
 assert.equal(h.claimSuggestion({allowed:true}),null);
 h.settings({proactive:true});assert.equal(h.claimSuggestion({allowed:false}),null);
 assert.match(h.claimSuggestion({allowed:true}),/25 分钟/);assert.equal(h.claimSuggestion({allowed:true}),null);
 const r=new AgentHabits({dir,now:()=>now});assert.equal(r.claimSuggestion({allowed:true}),null);
 now+=3*86400000;assert.match(r.claimSuggestion({allowed:true}),/25 分钟/);
});
test('routine requires specific confirmation, validates times, persists and deduplicates',t=>{
 const dir=fixture(t);let now=new Date(2026,11,24,9).getTime();let i=0;const q=new AgentRoutines({dir,now:()=>now,makeId:()=>String(++i)});
 assert.equal(parseRoutineControl('每天 09:30 检查电脑状态').kind,'propose');
 assert.equal(q.propose('browser-open',{type:'daily',hour:9,minute:30}).ok,false);
 assert.equal(q.propose('computer-status',{type:'daily',hour:25,minute:30}).ok,false);
 const p=q.propose('computer-status',{type:'daily',hour:9,minute:30});
 assert.match(formatRoutineProposal(p.proposal),/确认定时检查 1/);
 assert.equal(q.list().tasks.length,0);assert.equal(q.confirm('wrong').ok,false);
 const r=q.confirm('1');assert.equal(r.ok,true);assert.equal(r.task.nextAt,new Date(2026,11,24,9,30).getTime());
 q.propose('computer-status',{type:'daily',hour:9,minute:30});assert.equal(q.confirm().ok,false);
 const reload=new AgentRoutines({dir,now:()=>now});assert.equal(reload.list().tasks.length,1);assert.equal(reload.claim(),null);
});
test('overdue daily claims once, advance before execution, crash does not replay',t=>{
 const dir=fixture(t);let now=new Date(2026,11,24,9).getTime();
 let q=new AgentRoutines({dir,now:()=>now,makeId:()=> 'daily'});
 q.propose('player-volume',{type:'daily',hour:9,minute:30});q.confirm('daily');
 now=new Date(2026,11,28,10).getTime();
 const due=q.claim();assert.equal(due.lastStatus,'running');assert.equal(due.nextAt,nextDaily(now,9,30));assert.equal(q.claim(),null);
 q=new AgentRoutines({dir,now:()=>now});assert.equal(q.list().tasks[0].lastStatus,'interrupted');assert.equal(q.claim(),null);
 now=due.nextAt;assert.equal(q.claim().id,'daily');assert.equal(q.finish('daily',{ok:true,message:'actual volume 70%'}),true);
 assert.equal(q.list().tasks[0].lastResult,'actual volume 70%');assert.equal(q.cancel('daily'),true);assert.equal(q.nextDelay(),null);
});
test('once routine expires, completes or records failure, no replay and no schedule without approval',t=>{
 const dir=fixture(t);let now=1;let i=0;const q=new AgentRoutines({dir,now:()=>now,makeId:()=>String(++i)});
 q.propose('computer-status',{type:'once',minutes:1});now=300001;assert.equal(q.confirm().ok,false);assert.equal(q.list().tasks.length,0);
 q.propose('computer-status',{type:'once',minutes:1});q.confirm();now+=60000;const due=q.claim();assert.equal(due.status,'complete');assert.equal(q.finish(due.id,{ok:false,message:'unavailable'}),true);assert.equal(q.claim(),null);
 assert.equal(q.list().tasks[0].lastStatus,'failed');
});

test('pending suggestion survives restart, can be consumed only once, clear/disable invalidates it',t=>{
 const dir=fixture(t);let now=new Date(2026,11,24,9).getTime();let h=new AgentHabits({dir,now:()=>now});
 h.settings({enabled:true,proactive:true});for(let i=0;i<3;i++){h.observe('volume-set',{volume:.8});if(i<2)now+=86400000;}
 assert.equal(h.claimSuggestion({allowed:false}),null);assert.equal(h.pending(),null);
 assert.match(h.claimSuggestion({allowed:true}),/80%/);const p=h.pending();assert.equal(p.value,80);
 h=new AgentHabits({dir,now:()=>now});assert.equal(h.pending().id,p.id);assert.equal(h.claimSuggestion({allowed:true}),null);
 assert.equal(h.takeSuggestion().id,p.id);assert.equal(h.takeSuggestion(),null);
 now+=3*86400000;assert.ok(h.claimSuggestion({allowed:true}));h.clear();assert.equal(h.pending(),null);assert.equal(h.takeSuggestion(),null);
});

test('confirmed event routine fires on completed focus only, deduplicates replay and restart',t=>{
 const dir=fixture(t);let now=1;let i=0;let q=new AgentRoutines({dir,now:()=>now,makeId:()=>String(++i)});
 const c=parseRoutineControl('每次专注结束后检查播放器音量');assert.equal(c.schedule.type,'event');q.propose(c.check,c.schedule);
 assert.equal(q.signalEvent('focus-complete','focus:1'),false);
 assert.equal(q.confirm().ok,true);assert.equal(q.nextDelay(),null);assert.equal(q.claim(),null);
 assert.equal(q.signalEvent('focus-complete','focus:4'),true);assert.equal(q.signalEvent('focus-complete','focus:4'),false);
 assert.equal(q.signalEvent('focus-complete','focus:3'),false);
 q=new AgentRoutines({dir,now:()=>now});const due=q.claim();assert.equal(due.lastEvent,'focus:4');q.finish(due.id,{ok:true,message:'actual'});
 q=new AgentRoutines({dir,now:()=>now});assert.equal(q.claim(),null);assert.equal(q.signalEvent('focus-complete','focus:4'),false);assert.equal(q.signalEvent('focus-complete','focus:5'),true);assert.equal(q.claim().lastEvent,'focus:5');
});

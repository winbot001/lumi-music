'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {AgentTasks,parseTaskCommand}=require('../lib/agent-tasks');
test('natural clock reminders use local calendar time and refuse ambiguous or passed time',()=>{
 const now=new Date(2026,11,24,14,0).getTime();
 assert.deepEqual(parseTaskCommand('帮我明天下午三点半提醒我开会',now),{kind:'create-at',dueAt:new Date(2026,11,25,15,30).getTime(),text:'开会'});
 assert.deepEqual(parseTaskCommand('提醒我今晚8点喝水',now),{kind:'create-at',dueAt:new Date(2026,11,24,20,0).getTime(),text:'喝水'});
 assert.deepEqual(parseTaskCommand('明天15:30提醒我写报告',now),{kind:'create-at',dueAt:new Date(2026,11,25,15,30).getTime(),text:'写报告'});
 assert.equal(parseTaskCommand('今天上午9点提醒我开会',now).kind,'need-time');
 assert.equal(parseTaskCommand('明天3点提醒我开会',now).kind,'need-time');
 assert.deepEqual(parseTaskCommand('10分钟后提醒我喝水',now),{kind:'create',minutes:10,text:'喝水'});
});
test('absolute reminder persists exactly, deduplicates, and remains due when app was closed',t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'lumi-clock-'));t.after(()=>{assert.equal(path.dirname(path.resolve(dir)),path.resolve(os.tmpdir()));assert.ok(path.basename(dir).startsWith('lumi-clock-'));fs.rmSync(dir,{recursive:true,force:true});});let now=new Date(2026,11,24,14,0).getTime();
 const due=new Date(2026,11,25,15,30).getTime(),store=new AgentTasks({dir,now:()=>now});
 assert.equal(store.createAt('开会',due).ok,true);assert.equal(store.createAt('开会',due).duplicate,true);
 assert.equal(store.createAt('过去',now-1).ok,false);assert.equal(store.list().tasks.length,1);
 now=due+60*60000;const restart=new AgentTasks({dir,now:()=>now});restart.poll();assert.equal(restart.list().tasks[0].dueAt,due);assert.equal(restart.list().tasks[0].status,'due');assert.equal(restart.claimNext(false),null);
});

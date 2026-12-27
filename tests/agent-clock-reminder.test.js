'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {AgentTasks,parseTaskCommand,formatTaskResult}=require('../lib/agent-tasks');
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

test('quarter-hour reminders preserve the whole title and actual saved minute in both word orders',()=>{
 const now=new Date(2026,11,26,19,26).getTime();
 const written=[];
 const store=new AgentTasks({dir:path.join(os.tmpdir(),'lumi-clock-stub-'+require('node:crypto').randomUUID()),now:()=>now,write:(_file,value)=>{written.push(value);return true;}});
 for(const [input,minute,title] of [
 ['提醒我明天下午三点一刻做验收',15,'做验收'],
 ['明天下午三点三刻提醒我做第二次验收',45,'做第二次验收'],
 ['提醒我明天下午三点一刻钟检查报告',15,'检查报告'],
 ['明天下午三点一刻提醒我检查代码',15,'检查代码'],
 ['提醒我明天下午三点半看报告',30,'看报告'],
 ['提醒我明天下午三点15分整理资料',15,'整理资料'],
 ['提醒我明天15:45 查资料',45,'查资料'],
 ['提醒我明天15:45 3D打印',45,'3D打印']
 ]){
  const dueAt=new Date(2026,11,27,15,minute).getTime();
  const cmd=parseTaskCommand(input,now);
  assert.deepEqual(cmd,{kind:'create-at',dueAt,text:title},input);
  const result=store.createAt(cmd.text,cmd.dueAt);
  assert.ok(result.ok,input);
  assert.equal(written.at(-1).tasks.at(-1).dueAt,dueAt);
  assert.equal(written.at(-1).tasks.at(-1).text,title);
  assert.ok(formatTaskResult(cmd,result).includes(title+'（'+new Date(dueAt).toLocaleString('zh-CN')+'）'),input);
 }
 assert.equal(written.length,8);
});
test('malformed or incomplete absolute clocks never produce partial reminder writes',()=>{
 const now=new Date(2026,11,26,19,26).getTime();
 assert.equal(parseTaskCommand('明天15:45不要提醒我做验收',now),null);
 assert.equal(parseTaskCommand('明天15:45开会',now),null);
 for(const input of [
 '提醒我明天8:599做验收','明天8:599提醒我做验收','提醒我明天8:5做验收',
 '提醒我明天下午三点二刻做验收','明天下午三点二刻提醒我做验收',
 '提醒我明天下午三点15','提醒我明天15:45','明天15:45提醒我',
 '提醒我明天下午三点159做验收','提醒我明天下午三点一刻','提醒我明天下午三点半5做验收'
 ]){
  const cmd=parseTaskCommand(input,now);
  assert.deepEqual(cmd,{kind:'need-time'},input);
  assert.match(formatTaskResult(cmd,null),/多久/,input);
 }
});

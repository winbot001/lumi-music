'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {AgentTasks,parseTaskCommand,formatTaskResult}=require('../lib/agent-tasks');
function setup(t){const dir=fs.mkdtempSync(path.join(os.tmpdir(),'lumi-agent-task-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));let now=1000;return {dir,set:(v)=>{now=v},make:()=>new AgentTasks({dir,now:()=>now})}}
test('only explicit relative reminders and task list/cancel parse',()=>{
  assert.deepEqual(parseTaskCommand('10分钟后提醒我喝水'),{kind:'create',minutes:10,text:'喝水'});
  assert.deepEqual(parseTaskCommand('提醒我2小时后休息'),{kind:'create',minutes:120,text:'休息'});
  assert.deepEqual(parseTaskCommand('查看提醒'),{kind:'list'});
  assert.deepEqual(parseTaskCommand('取消提醒：喝水'),{kind:'cancel',text:'喝水'});
  assert.deepEqual(parseTaskCommand('提醒我喝水'),{kind:'need-time'});
  assert.equal(parseTaskCommand('不要提醒我喝水'),null);
});
test('local reminders survive restart, transition once, defer during DND and claim once',t=>{
  const {make,set}=setup(t);let store=make();const task=store.create('喝水',1).task;
  assert.equal(task.dueAt,61000);
  set(61001);store=make();
  assert.equal(store.poll().changed,true);
  assert.equal(store.list().tasks[0].status,'due');
  assert.equal(store.claimNext(false),null);
  assert.equal(store.claimNext(true).id,task.id);
  assert.equal(store.claimNext(true),null);
  store=make();assert.equal(store.claimNext(true),null);
  assert.equal(store.markDelivery(task.id,'shown'),true);
  assert.equal(store.change(task.id,'completed').ok,true);
  assert.equal(make().list().tasks[0].status,'completed');
});
test('cancel by exact unique title only; invalid and secrets rejected',t=>{
  const {make}=setup(t);const store=make();
  assert.equal(store.create('喝水',0).ok,false);
  assert.equal(store.create('API key',1).ok,false);
  const a=store.create('喝水',1).task;store.create('喝水',2);
  assert.equal(store.cancelText('喝水').reason,'ambiguous');
  assert.equal(store.change(a.id,'cancelled').ok,true);
  assert.equal(store.cancelText('喝水').ok,true);
  assert.equal(store.nextDelay(true),null);
  assert.match(formatTaskResult({kind:'need-time'},null),/多久/);
});
test('unreadable file is preserved, notification attempts are never automatically reissued',t=>{
  const {dir,make,set}=setup(t);const file=path.join(dir,'agent-tasks.json');
  fs.writeFileSync(file,'{bad');
  assert.equal(make().create('喝水',1).reason,'unreadable');assert.equal(fs.readFileSync(file,'utf8'),'{bad');
  fs.unlinkSync(file);let store=make();const task=store.create('休息',1).task;set(61000);
  store.poll();store.claimNext(true);store=make();
  assert.equal(store.list().tasks[0].delivery,'unknown');
  assert.equal(store.claimNext(true),null);
  assert.equal(store.list().tasks[0].id,task.id);
});

test('a system toast cannot consume a due reminder during cooldown; retry once, preserving DND and durable claim',t=>{
  const {make,set}=setup(t);
  const {runReminderTick}=require('../lib/agent-tasks');
  const {createNotificationPolicy,evaluateNotification,DEFAULT_SETTINGS}=require('../lib/system-shell');
  const policy=createNotificationPolicy();
  let now=1000,store=make(),quiet=false,dispatches=0;
  const step=v=>{now=v;set(v);return runReminderTick({
    tasks:store,canAnnounce:!quiet,
    preflight:()=>evaluateNotification({kind:'system',settings:DEFAULT_SETTINGS,now,lastAt:policy.lastNotifiedAt('system'),cooldownMs:policy.cooldownMs}),
    present:task=>{assert.equal(store.list().tasks.find(x=>x.id===task.id).attemptedAt,now);assert.equal(policy.shouldNotify({kind:'system',settings:DEFAULT_SETTINGS,now}),true);dispatches++;return {shown:true};}
  });};
  const first=store.createAt('测试提醒',2000).task;
  assert.equal(policy.shouldNotify({kind:'system',settings:DEFAULT_SETTINGS,now}),true);
  assert.equal(step(2000),2000);
  assert.equal(store.list().tasks.find(x=>x.id===first.id).attemptedAt,null);
  assert.equal(policy.lastNotifiedAt('system'),1000);
  assert.equal(dispatches,0);
  assert.equal(step(3999),20);quiet=true;
  assert.equal(step(4000),null);assert.equal(dispatches,0);
  quiet=false;assert.equal(step(5000),null);assert.equal(dispatches,1);
  store=make();assert.equal(step(9000),null);assert.equal(dispatches,1);
  assert.equal(store.list().tasks[0].delivery,'shown');
  const cancelled=store.createAt('取消测试',10000).task;
  assert.equal(policy.shouldNotify({kind:'system',settings:DEFAULT_SETTINGS,now:9000}),true);
  assert.equal(step(10000),2000);
  assert.equal(store.change(cancelled.id,'cancelled').ok,true);
  assert.equal(step(12000),null);assert.equal(dispatches,1);
});

test('overlapping pending time wins over cooldown retry and an already claimed reminder is not replayed',t=>{
  const {make,set}=setup(t);const {runReminderTick}=require('../lib/agent-tasks');let store=make();
  store.createAt('第一项',2000);store.createAt('第二项',2500);
  set(2000);
  const blocked=()=>({notify:false,reason:'cooldown',retryInMs:1800});
  assert.equal(runReminderTick({tasks:store,canAnnounce:true,preflight:blocked,present:()=>assert.fail('cooldown dispatch')}),500);
  const claimed=store.claimNext(true);assert.ok(claimed);store=make();
  assert.equal(runReminderTick({tasks:store,canAnnounce:true,preflight:()=>({notify:true}),present:()=>assert.fail('replayed claim')}),500);
});
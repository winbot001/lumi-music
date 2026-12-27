'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {preference,recall,createPreferenceCapture}=require('../lib/agent-preference-capture');
test('recognizes only explicit ordinary preference statements and local recall questions',()=>{
 assert.equal(preference('我喜欢爵士乐').domain,'music');
 assert.equal(preference('我平时喜欢音量35%').domain,'volume');
 for(const s of ['我喜欢音乐，手机号12345678','我喜欢音乐而且密码abc','我喜欢音乐吗？','我不确定是否喜欢摇滚','如果我喜欢摇滚','我喜欢你','我喜欢音乐\n密码test'])assert.equal(preference(s),null,s);
 assert.equal(recall('你记得我喜欢什么音乐吗？').key,'music');
});
test('candidate is not durable without exact current approval and recall stays local',()=>{
 let entries=[],writes=0,clock=10,n=0;const memory={list:()=>({ok:true,entries}),isForgotten:()=>false,remember:text=>{writes++;entries.push({text});return {ok:true};}};
 const a=createPreferenceCapture({getMemory:()=>memory,now:()=>clock,makeId:()=>String(++n)});
 const first=a.handle('我喜欢爵士乐');assert.equal(writes,0);assert.equal(first.proposal.id,'1');
 a.handle('你好');assert.match(a.handle('确认偏好 1').reply,/过期/);assert.equal(writes,0);
 const second=a.handle('我喜欢爵士乐');assert.equal(a.handle('确认偏好 '+second.proposal.id).changed,true);assert.equal(writes,1);
 assert.match(a.handle('你记得我喜欢什么音乐吗？').reply,/爵士乐/);assert.equal(a.handle('我喜欢爵士乐').proposal,undefined);
 const third=a.handle('我喜欢音量35%');clock+=300000;assert.match(a.handle('确认偏好 '+third.proposal.id).reply,/过期/);assert.equal(writes,1);
});
test('forgotten and full memories never suggest automatic resurrection',()=>{
 const m={list:()=>({ok:true,entries:[]}),isForgotten:()=>true,remember:()=>{throw Error('not allowed');}};
 const a=createPreferenceCapture({getMemory:()=>m});
 assert.equal(a.handle('我喜欢爵士乐').proposal,undefined);
});

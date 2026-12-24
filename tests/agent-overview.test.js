'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {buildOverview}=require('../lib/agent-overview');
test('overview only includes local status metadata, paused on revoked scope, no private args',()=>{
 const v=buildOverview({web:{ok:true,records:[{id:'a',url:'https://example.com/',status:'active',lastOutcome:'changed',changeCount:1,nextAt:100}]},file:{ok:true,records:[{id:'b',scope:'private-root',relative:'note.txt',status:'active',lastOutcome:'baseline',lastHash:'secret-hash',nextAt:200}]},routines:{ok:true,tasks:[{id:'c',kind:'computer-status',status:'active',schedule:{type:'event'},lastStatus:'never'}]},plan:{id:'p',state:'awaiting-confirmation',steps:[{args:{secret:'private args'}}],receipts:[],goal:'private goal'},journal:{ok:true,entries:[]},scope:null,notifications:true,dnd:true});
 assert.equal(v.active,3);assert.equal(v.notifications,'勿扰开启');const f=v.rows.find(r=>r.type==='file');assert.match(f.state,/暂停/);assert.equal(f.next,null);assert.doesNotMatch(JSON.stringify(v),/private-root|secret-hash|private args|private goal/);assert.equal(v.plan.total,1);
});
test('unavailable store reported separately and old entries not described as active',()=>{
 const v=buildOverview({web:{ok:false,records:[]},file:{ok:true,records:[{id:'a',scope:'x',relative:'a.md',status:'cancelled',lastOutcome:'changed',changeCount:1,nextAt:100}]},routines:{ok:false,tasks:[]},notifications:false});assert.equal(v.active,0);assert.equal(v.notifications,'通知关闭');assert.deepEqual(v.unavailable,['网页监控','定时检查']);assert.equal(v.rows[0].next,null);
});
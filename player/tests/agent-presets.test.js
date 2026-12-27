'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {AgentPresets,parsePreset}=require('../lib/agent-presets');
function temp(t){const d=fs.mkdtempSync(path.join(os.tmpdir(),'lumi-presets-'));t.after(()=>{const p=path.resolve(d);assert.equal(path.dirname(p),path.resolve(os.tmpdir()));assert.ok(path.basename(p).startsWith('lumi-presets-'));fs.rmSync(p,{recursive:true,force:true});});return d;}
test('explicit safe presets persist only normalized allowlisted steps, no raw goals or receipts',t=>{
 const dir=temp(t),p=new AgentPresets({dir,makeId:()=> 'preset'}),plan={state:'awaiting-confirmation',goal:'private goal',steps:[{tool:'player-action',args:{action:'volume-set',args:{volume:.45},ignored:'private extra'}},{tool:'player-query',args:{query:'volume'}}],receipts:[{message:'private receipt'}]};
 assert.deepEqual(parsePreset('保存当前计划：工作模式'),{kind:'save',name:'工作模式'});
 assert.equal(p.add('工作模式',plan).ok,true);assert.equal(p.add('工作模式',plan).reason,'already-exists');
 const raw=fs.readFileSync(path.join(dir,'agent-presets.json'),'utf8');assert.doesNotMatch(raw,/private|goal|receipts|ignored/);
 const q=new AgentPresets({dir});assert.deepEqual(q.use('工作模式').steps,[{tool:'player-action',args:{action:'volume-set',args:{volume:.45}}},{tool:'player-query',args:{query:'volume'}}]);assert.deepEqual(q.list().presets[0].labels,['设置音量 45%','查询播放器音量']);
 assert.ok(q.delete('工作模式'));assert.equal(q.use('工作模式'),null);
});
test('no file, browser, arbitrary, unsafe or running plans may be saved; cannot inject via persisted schema',t=>{
 const dir=temp(t),p=new AgentPresets({dir});assert.equal(p.add('bad',{state:'running',steps:[{tool:'computer-status',args:{}}]}).ok,false);
 for(const step of [{tool:'file-read',args:{relative:'private.md'}},{tool:'web-read',args:{url:'https://example.com/'}},{tool:'shell',args:{cmd:'fixture'}},{tool:'player-action',args:{action:'volume-set',args:{volume:2}}}])assert.equal(p.add('bad',{state:'completed',steps:[step]}).reason,'unsupported-step');
 assert.equal(p.add('password fixture',{state:'completed',steps:[{tool:'computer-status',args:{}}]}).ok,false);
 fs.writeFileSync(path.join(dir,'agent-presets.json'),JSON.stringify({version:1,records:[{id:'x',name:'bad',steps:[{tool:'shell',args:{cmd:'fixture'}}]}]}));
 const q=new AgentPresets({dir});assert.equal(q.list().ok,false);assert.equal(q.use('bad'),null);
});
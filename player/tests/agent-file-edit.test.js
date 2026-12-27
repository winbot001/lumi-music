'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {FileUndoStore,digest}=require('../lib/agent-file-undo');
const {createWorkspaceReader}=require('../lib/agent-workspace');
const {createPlanEngine}=require('../lib/agent-plan');
const {buildTools,localPlan}=require('../lib/agent-capabilities');
function fixture(t){
 const base=fs.mkdtempSync(path.join(os.tmpdir(),'lumi-file-edit-'));t.after(()=>{const p=path.resolve(base);assert.equal(path.dirname(p),path.resolve(os.tmpdir()));assert.ok(path.basename(p).startsWith('lumi-file-edit-'));fs.rmSync(p,{recursive:true,force:true});});
 const root=path.join(base,'workspace'),profile=path.join(base,'profile');fs.mkdirSync(root);fs.mkdirSync(profile);
 const key=crypto.randomBytes(32);
 const protect=s=>{const iv=crypto.randomBytes(12),c=crypto.createCipheriv('aes-256-gcm',key,iv),data=Buffer.concat([c.update(s,'utf8'),c.final()]);return Buffer.concat([iv,c.getAuthTag(),data]).toString('base64');};
 const unprotect=s=>{const b=Buffer.from(s,'base64'),d=crypto.createDecipheriv('aes-256-gcm',key,b.subarray(0,12));d.setAuthTag(b.subarray(12,28));return Buffer.concat([d.update(b.subarray(28)),d.final()]).toString('utf8');};
 const store=()=>new FileUndoStore({dir:profile,protect,unprotect});
 let writes=0;
 // Synthetic test adapter only; packaged Windows helper is separately tested.
 const workspace=createWorkspaceReader({replaceNative:async r=>{if(digest(fs.readFileSync(r.target))!==r.expectedHash)return {ok:false,reason:'file-changed'};writes++;fs.writeFileSync(r.target,r.bytes);return {ok:true,reason:'readback-confirmed'};}});
 workspace.grant(root);return {root,profile,workspace,store,writes:()=>writes};
}
test('preview, approval, exact append, encrypted reversible backup and restoration after reload',async t=>{
 const f=fixture(t),undo=f.store(),target=path.join(f.root,'note.txt');const original=Buffer.from('\uFEFF合成内容\r\n第二行','utf8');fs.writeFileSync(target,original);
 const p=f.workspace.prepareEdit('note.txt','append','','新增文字');
 assert.equal(p.ok,true);assert.equal(p.preview.after,"\r\n新增文字");assert.equal(p.expectedHash,digest(original));assert.equal(f.writes(),0);
 const e=createPlanEngine({makeId:()=> 'abcdef12',tools:buildTools({workspace:f.workspace,getUndoStore:()=>undo})});
 const goal='追加文件 note.txt：新增文字';assert.ok(e.propose(goal,localPlan(goal)).ok);assert.equal(f.writes(),0);
 const r=await e.confirm();assert.equal(r.ok,true);assert.equal(f.writes(),1);assert.equal(fs.readFileSync(target,'utf8'),original.toString('utf8')+'\r\n新增文字');
 const raw=fs.readFileSync(path.join(f.profile,'agent-file-undo.json'),'utf8');assert.doesNotMatch(raw,/合成内容|新增文字/);assert.ok(!raw.includes(original.toString('base64')));
 const reload=f.store();const id=reload.list().entries[0].id;const u=f.workspace.prepareUndo(id,reload);assert.equal(u.ok,true);const reversed=await f.workspace.applyUndo(u,reload);assert.equal(reversed.ok,true);assert.deepEqual(fs.readFileSync(target),original);assert.equal(reload.get(id),null);
});
test('stale file hash and changed location never overwrite user changes; ambiguous replace denied',async t=>{
 const f=fixture(t),undo=f.store(),target=path.join(f.root,'note.md');fs.writeFileSync(target,'two two');
 assert.equal(f.workspace.prepareEdit('note.md','replace','two','one').ok,false);
 fs.writeFileSync(target,'unique');const p=f.workspace.prepareEdit('note.md','replace','unique','revised');assert.equal(p.ok,true);
 fs.writeFileSync(target,'external change');const stale=await f.workspace.applyEdit(p,undo);assert.equal(stale.ok,false);assert.equal(stale.reason,'file-changed');assert.equal(f.writes(),0);assert.equal(undo.list().entries.length,0);assert.equal(fs.readFileSync(target,'utf8'),'external change');
 const p2=f.workspace.prepareEdit('note.md','append','','new');f.workspace.revoke();assert.equal((await f.workspace.applyEdit(p2,undo)).ok,false);
 f.workspace.grant(f.root);const good=await f.workspace.applyEdit(p2,undo);assert.equal(good.ok,true);
 fs.writeFileSync(target,'someone changed again');assert.equal(f.workspace.prepareUndo(good.undoId,undo).ok,false);assert.equal(fs.readFileSync(target,'utf8'),'someone changed again');
});
test('encrypted backup must be available before mutation; exact replace then undo preserves bytes',async t=>{
 const f=fixture(t),target=path.join(f.root,'note.txt');fs.writeFileSync(target,'old text');
 const p=f.workspace.prepareEdit('note.txt','replace','old','new');
 const blocked=new FileUndoStore({dir:f.profile,protect:s=>s,unprotect:s=>s});
 assert.equal((await f.workspace.applyEdit(p,blocked)).ok,false);assert.equal(f.writes(),0);
 const r=await f.workspace.applyEdit(p,f.store());assert.equal(r.ok,true);assert.equal(fs.readFileSync(target,'utf8'),'new text');
});
test('no overwrite when undo precondition changes after preview, journal clear needs exact goal',async t=>{
 const f=fixture(t),u=f.store();const target=path.join(f.root,'note.txt');fs.writeFileSync(target,'old');
 const a=await f.workspace.applyEdit(f.workspace.prepareEdit('note.txt','append','','new'),u);const plan=f.workspace.prepareUndo(a.undoId,u);assert.ok(plan.ok);
 fs.writeFileSync(target,'different');assert.equal((await f.workspace.applyUndo(plan,u)).ok,false);assert.equal(fs.readFileSync(target,'utf8'),'different');
 const engine=createPlanEngine({makeId:()=> 'id',tools:buildTools({workspace:f.workspace,getUndoStore:()=>u})});
 assert.equal(engine.propose('some other task',[{tool:'file-undo-clear',args:{}}]).ok,false);
 assert.equal(engine.propose('清除文件撤销记录',localPlan('清除文件撤销记录')).ok,true);assert.equal(u.list().entries.length,1);
 assert.equal((await engine.confirm()).ok,true);assert.equal(u.list().entries.length,0);
});

test('partial edit + web workflow records completed write, stopped read and resumes only read without duplicate append',async t=>{
 const f=fixture(t),undo=f.store(),target=path.join(f.root,'note.txt');fs.writeFileSync(target,'base');let requests=0,seq=0;
 const engine=createPlanEngine({makeId:()=>String(++seq),tools:buildTools({workspace:f.workspace,getUndoStore:()=>undo,readWeb:async()=>++requests===1?{ok:false,reason:'synthetic-failure'}:{ok:true,text:'Recovered page'}})});
 const goal='追加文件 note.txt：one line；读取网页 https://example.com/';
 assert.ok(engine.propose(goal,localPlan(goal)).ok);assert.equal(f.writes(),0);
 const partial=await engine.confirm();assert.equal(partial.plan.state,'stopped');assert.deepEqual(partial.plan.receipts.map(r=>r.status),['completed','failed']);assert.equal(fs.readFileSync(target,'utf8'),'base\none line');
 const resumed=engine.resume();assert.equal(resumed.plan.steps.length,1);assert.equal(resumed.plan.steps[0].tool,'web-read');assert.equal(f.writes(),1);
 const done=await engine.confirm();assert.equal(done.ok,true);assert.equal(requests,2);assert.equal(f.writes(),1);assert.equal(fs.readFileSync(target,'utf8'),'base\none line');
 const plan=f.workspace.prepareUndo(undo.list().entries[0].id,undo);assert.ok(plan.ok);assert.ok((await f.workspace.applyUndo(plan,undo)).ok);assert.equal(fs.readFileSync(target,'utf8'),'base');
});

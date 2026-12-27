'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {createWorkspaceReader}=require('../lib/agent-workspace'),{localPlan,buildTools,directGoal}=require('../lib/agent-capabilities');
function temp(t){const d=fs.mkdtempSync(path.join(os.tmpdir(),'lumi-search-'));t.after(()=>{const a=path.resolve(d);assert.equal(path.dirname(a),path.resolve(os.tmpdir()));assert.ok(path.basename(a).startsWith('lumi-search-'));fs.rmSync(a,{recursive:true,force:true});});return d;}
test('bounded local literal search returns only paths and lines, respects hidden, large, hardlinks and depth',t=>{
 const dir=temp(t),w=createWorkspaceReader();assert.equal(w.search('needle').ok,false);assert.ok(w.grant(dir));
 fs.writeFileSync(path.join(dir,'a.txt'),'needle secret fixture\nother\nNEEDLE');
 fs.mkdirSync(path.join(dir,'one','two','three'),{recursive:true});fs.writeFileSync(path.join(dir,'one','two','b.md'),'needle');fs.writeFileSync(path.join(dir,'one','two','three','deep.md'),'needle');
 fs.mkdirSync(path.join(dir,'node_modules'));fs.writeFileSync(path.join(dir,'node_modules','hidden.md'),'needle');
 fs.writeFileSync(path.join(dir,'.hidden.txt'),'needle');fs.writeFileSync(path.join(dir,'password.txt'),'needle');fs.writeFileSync(path.join(dir,'large.txt'),'needle'.repeat(3000));fs.writeFileSync(path.join(dir,'binary.txt'),Buffer.from([0,1]));
 fs.writeFileSync(path.join(dir,'outside.log'),'needle');try{fs.linkSync(path.join(dir,'a.txt'),path.join(dir,'linked.txt'));fs.unlinkSync(path.join(dir,'linked.txt'));}catch{}
 fs.writeFileSync(path.join(dir,'hard-origin.log'),'needle');try{fs.linkSync(path.join(dir,'hard-origin.log'),path.join(dir,'hard.txt'));}catch{}
 const r=w.search('needle');assert.ok(r.ok);assert.deepEqual(r.matches.map(m=>m.relative).sort(),['a.txt','one/two/b.md']);assert.deepEqual(r.matches.find(m=>m.relative==='a.txt').lines,[1,3]);assert.doesNotMatch(JSON.stringify(r),/secret fixture|hidden\.txt|password\.txt/);assert.ok(r.truncated);assert.ok(r.skipped>=2);
 assert.equal(w.search('password').ok,false);w.revoke();assert.equal(w.search('needle').ok,false);
});
test('search cap is explicit and invalid query never becomes a model planner request',t=>{
 const dir=temp(t),w=createWorkspaceReader();w.grant(dir);for(let i=0;i<25;i++)fs.writeFileSync(path.join(dir,'file-'+i+'.txt'),'needle');
 const r=w.search('needle');assert.equal(r.matches.length,10);assert.ok(r.truncated);
 assert.equal(directGoal('搜索工作目录：然后'),'搜索工作目录：然后');assert.deepEqual(localPlan('搜索工作目录：然后'),[{tool:'file-search',args:{query:'然后'}}]);assert.deepEqual(localPlan('搜索工作目录'),[{tool:'file-search',args:{query:''}}]);
});
test('plan validation binds user-specified literal query and authorized scope; revoke blocks execution',async t=>{
 const dir=temp(t),w=createWorkspaceReader();w.grant(dir);fs.writeFileSync(path.join(dir,'a.md'),'fixture alpha');
 const tool=buildTools({workspace:w}).find(x=>x.name==='file-search');assert.equal(tool.validate({query:'alpha'},{goal:'搜索工作目录：beta'}),null);const args=tool.validate({query:'alpha'},{goal:'搜索工作目录：alpha'});assert.ok(args);
 const result=await tool.run(args);assert.equal(result.status,'completed');assert.match(result.message,/a\.md/);assert.doesNotMatch(result.message,/fixture alpha/);
 w.revoke();assert.equal((await tool.run(args)).status,'failed');
});
test('ordinary file read also refuses hard links and non-UTF8 text',t=>{
 const dir=temp(t),w=createWorkspaceReader();w.grant(dir);fs.writeFileSync(path.join(dir,'broken.txt'),Buffer.from([0xc3,0x28]));assert.equal(w.read('broken.txt').ok,false);
 const original=path.join(dir,'original.txt'),link=path.join(dir,'linked.txt');fs.writeFileSync(original,'fixture');try{fs.linkSync(original,link);}catch{t.skip('hard links not supported');return;}
 assert.equal(w.read('linked.txt').ok,false);assert.equal(w.read('original.txt').ok,false);fs.unlinkSync(link);assert.equal(w.read('original.txt').text,'fixture');
});
test('result selection is scoped, tokenized and expires; newer search invalidates old selection',async t=>{
 const dir=temp(t),w=createWorkspaceReader();w.grant(dir);fs.writeFileSync(path.join(dir,'a.md'),'fixture alpha');let now=1,i=0;const {createReadSession}=require('../lib/agent-read-session');const session=createReadSession({now:()=>now,makeId:()=>String(++i)});
 const tools=buildTools({workspace:w,readSession:session});const search=tools.find(x=>x.name==='file-search'),follow=tools.find(x=>x.name==='file-follow');
 await search.run(search.validate({query:'alpha'},{goal:'搜索工作目录：alpha'}));const token=session.getSearch(w.scope()).token;
 const args=follow.validate({index:1,token},{goal:'读取搜索结果 1 '+token});assert.ok(args);assert.equal((await follow.run(args)).status,'completed');assert.match(session.get('file').text,/fixture alpha/);
 await search.run(search.validate({query:'fixture'},{goal:'搜索工作目录：fixture'}));assert.equal(follow.validate({index:1,token},{goal:'读取搜索结果 1 '+token}),null);assert.equal((await follow.run(args)).status,'failed');
 const active=session.getSearch(w.scope());now+=601000;assert.equal(session.getSearch(w.scope()),null);assert.equal(follow.validate({index:1,token:active.token},{goal:'读取搜索结果 1 '+active.token}),null);
});
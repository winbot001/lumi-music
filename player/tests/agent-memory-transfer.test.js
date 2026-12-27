'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {AgentMemory}=require('../lib/agent-memory'),{createMemoryTransfer,FORMAT,readExport}=require('../lib/agent-memory-transfer');
function temp(t){const d=fs.mkdtempSync(path.join(os.tmpdir(),'lumi-memory-transfer-'));t.after(()=>{const p=path.resolve(d);assert.equal(path.dirname(p),path.resolve(os.tmpdir()));assert.ok(path.basename(p).startsWith('lumi-memory-transfer-'));fs.rmSync(p,{recursive:true,force:true});});return d;}
function fixture(file,texts){fs.writeFileSync(file,JSON.stringify({format:FORMAT,version:1,entries:texts.map(text=>({text,ignored:'untrusted-extra'}))}),'utf8');}
test('explicit memory export uses exclusive local plaintext format, no IDs or other data',t=>{
 const dir=temp(t),memory=new AgentMemory({dir});memory.remember('我喜欢低音量');const transfer=createMemoryTransfer({memory});const out=path.join(dir,'export.json');
 assert.deepEqual(transfer.exportTo(out),{ok:true,count:1});const raw=fs.readFileSync(out,'utf8');assert.deepEqual(JSON.parse(raw),{format:FORMAT,version:1,entries:[{text:'我喜欢低音量'}]});assert.doesNotMatch(raw,/createdAt|apiKey|password/);
 memory.remember('我喜欢深色');assert.equal(transfer.exportTo(out).reason,'already-exists');assert.equal(fs.readFileSync(out,'utf8'),raw);
});
test('import preview excludes credentials, deduplicates, stale/cancelled plans cannot write, merge atomic',t=>{
 const dir=temp(t),memory=new AgentMemory({dir});memory.remember('我喜欢低音量');let now=100;const transfer=createMemoryTransfer({memory,now:()=>now,makeId:()=>String(now)});const input=path.join(dir,'input.json');fixture(input,['我喜欢低音量','我喜欢深色','password 1234','我喜欢深色']);
 const p=transfer.preview(input);assert.equal(p.count,1);assert.equal(p.duplicates,2);assert.equal(p.skipped,1);assert.deepEqual(p.proposal.texts,['我喜欢深色']);assert.equal(memory.list().entries.length,1);
 transfer.cancel();assert.equal(transfer.confirm(p.proposal.id).reason,'expired');assert.equal(memory.list().entries.length,1);
 now++;const stale=transfer.preview(input);memory.remember('我喜欢专注');assert.equal(transfer.confirm(stale.proposal.id).reason,'memory-changed');assert.equal(memory.list().entries.length,2);
 now++;const valid=transfer.preview(input);assert.deepEqual(transfer.confirm(valid.proposal.id),{ok:true,count:1});assert.equal(memory.list().entries.length,3);assert.equal(transfer.confirm(valid.proposal.id).reason,'expired');assert.doesNotMatch(JSON.stringify(memory.list()),/password|ignored/);
});
test('malformed oversized or wrong format cannot import; capacity never partly imports',t=>{
 const dir=temp(t),memory=new AgentMemory({dir}),transfer=createMemoryTransfer({memory});const file=path.join(dir,'input.json');
 fs.writeFileSync(file,'{"entries":[{"text":"hello"}]}');assert.equal(readExport(file),null);
 fs.writeFileSync(file,'x'.repeat(33000));assert.equal(readExport(file),null);
 for(let i=0;i<49;i++)assert.ok(memory.remember('普通记录 '+i).ok);
 fixture(file,['新的第一条','新的第二条']);assert.equal(transfer.preview(file).reason,'capacity');assert.equal(memory.list().entries.length,49);
});
test('explicitly selected legacy agent-memory.json can migrate only text, not older identifiers or fields',t=>{
 const dir=temp(t),memory=new AgentMemory({dir});const legacy=path.join(dir,'legacy');fs.mkdirSync(legacy);const file=path.join(legacy,'agent-memory.json');
 const data={version:1,entries:[{id:'old-id',text:'我喜欢专注',kind:'preference',createdAt:123},{id:'old-secret',text:'password fixture',kind:'fact',createdAt:123}]};
 fs.writeFileSync(file,JSON.stringify(data));const tr=createMemoryTransfer({memory}),p=tr.preview(file);assert.equal(p.count,1);assert.equal(p.skipped,1);assert.ok(tr.confirm(p.proposal.id).ok);const entries=memory.list().entries;assert.equal(entries.length,1);assert.equal(entries[0].text,'我喜欢专注');assert.notEqual(entries[0].id,'old-id');assert.equal(fs.readFileSync(file,'utf8'),JSON.stringify(data));
 const wrong=path.join(legacy,'other.json');fs.writeFileSync(wrong,JSON.stringify(data));assert.equal(readExport(wrong),null);
});
test('forgotten preference does not return from stale backup, new fact survives restart, explicit teaching works',async t=>{
 const dir=temp(t),old='我喜欢音量 35%',fresh='项目 Lumi 使用文本记录',file=path.join(dir,'backup.json');
 let memory=new AgentMemory({dir});memory.remember(old);const tr=createMemoryTransfer({memory});assert.equal(tr.exportTo(file).count,1);
 assert.ok(memory.forgetText(old).ok);assert.ok(memory.remember('我喜欢音量 45%').ok);assert.ok(memory.forgetText('我喜欢音量 45%').ok);
 fixture(file,[old,fresh,old]);memory=new AgentMemory({dir});const transfer=createMemoryTransfer({memory}),p=transfer.preview(file);
 assert.equal(p.forgotten,2);assert.deepEqual(p.proposal.texts,[fresh]);assert.equal(transfer.confirm(p.proposal.id).count,1);
 memory=new AgentMemory({dir});assert.deepEqual(memory.list().entries.map(x=>x.text),[fresh]);assert.equal(memory.search('音量').entries.length,0);
 const {createMemoryPlanner}=require('../lib/agent-memory-planner');const plan=createMemoryPlanner({getMemory:()=>memory.list(),getConfig:()=>{throw Error('must not use model')}});
 assert.equal((await plan('按我喜欢的音量设置')).reason,'no-relevant-memory');
 const stored=fs.readFileSync(path.join(dir,'agent-memory.json'),'utf8');assert.ok(!stored.includes(old)&&!stored.includes('我喜欢音量 45%'));assert.equal(memory.importBatch([old]).ok,false);
 const backup=path.join(dir,'fresh-export.json');assert.ok(createMemoryTransfer({memory}).exportTo(backup).ok);assert.deepEqual(JSON.parse(fs.readFileSync(backup,'utf8')).entries,[{text:fresh}]);
 assert.ok(memory.remember(old).ok);memory=new AgentMemory({dir});assert.equal(memory.isForgotten(old),false);assert.equal((await plan('按我喜欢的音量设置')).calls[0].args.args.volume,.35);
 assert.equal(createMemoryTransfer({memory}).preview(file).count,0);
});
test('fresh profile cannot infer deletions and malformed guard fails closed',t=>{
 const dir=temp(t),file=path.join(dir,'backup.json');fixture(file,['我喜欢音量 35%']);
 let memory=new AgentMemory({dir});assert.equal(createMemoryTransfer({memory}).preview(file).count,1);
 const broken={version:1,entries:[],importGuard:{salt:'invalid',fingerprints:[],overflow:false}};fs.writeFileSync(path.join(dir,'agent-memory.json'),JSON.stringify(broken));memory=new AgentMemory({dir});
 assert.equal(memory.list().ok,false);assert.equal(createMemoryTransfer({memory}).preview(file).reason,'unavailable');
});
test('bounded deletion history never silently drops protection; explicit remember/forget remain available',t=>{
 const dir=temp(t),crypto=require('node:crypto'),file=path.join(dir,'agent-memory.json'),input=path.join(dir,'backup.json');
 const fingerprints=Array.from({length:256},(_,i)=>crypto.createHash('sha256').update(String(i)).digest('hex'));
 fs.writeFileSync(file,JSON.stringify({version:1,entries:[{id:'fixture',text:'需要忘记的合成偏好',kind:'preference'}],importGuard:{salt:'a'.repeat(64),fingerprints,overflow:false}}));
 let m=new AgentMemory({dir});assert.ok(m.forgetId('fixture').ok);assert.ok(m.remember('明确记录的新事实').ok);
 m=new AgentMemory({dir});fixture(input,['需要忘记的合成偏好']);assert.equal(createMemoryTransfer({memory:m}).preview(input).reason,'forgotten-history-full');
 assert.deepEqual(m.list().entries.map(e=>e.text),['明确记录的新事实']);assert.ok(m.forgetText('明确记录的新事实').ok);
});
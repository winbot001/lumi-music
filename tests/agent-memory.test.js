'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { AgentMemory, parseMemoryCommand, formatMemoryResult } = require('../lib/agent-memory');
function temp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'lumi-agent-memory-'));
  t.after(()=>{const resolved=path.resolve(dir);assert.equal(path.dirname(resolved),path.resolve(os.tmpdir()));assert.ok(path.basename(resolved).startsWith('lumi-agent-memory-'));fs.rmSync(resolved,{recursive:true,force:true});});
  return dir;
}
test('only explicit memory commands are parsed', () => {
  assert.deepEqual(parseMemoryCommand('记住我喜欢爵士乐'),{kind:'remember',text:'我喜欢爵士乐'});
  assert.deepEqual(parseMemoryCommand('查看记忆'),{kind:'list'});
  assert.deepEqual(parseMemoryCommand('忘记：我喜欢爵士乐'),{kind:'forget',text:'我喜欢爵士乐'});
  assert.equal(parseMemoryCommand('你觉得我会喜欢爵士乐吗'),null);
  assert.equal(parseMemoryCommand('不要记住这个'),null);
});
test('explicit memory persists across restart, deduplicates and supports exact deletion', (t) => {
  const dir = temp(t), m = new AgentMemory({dir});
  assert.equal(m.remember('我喜欢爵士乐').ok,true);
  assert.equal(m.remember('我喜欢爵士乐').reason,'already-remembered');
  const restored = new AgentMemory({dir});
  assert.equal(restored.list().entries.length,1);
  assert.equal(restored.list().entries[0].kind,'preference');
  assert.equal(restored.forgetText('爵士乐').ok,false);
  assert.equal(restored.forgetText('我喜欢爵士乐').ok,true);
  assert.equal(new AgentMemory({dir}).list().entries.length,0);
});
test('does not persist secrets or oversized text, and reports truthful failures', (t) => {
  const m = new AgentMemory({dir:temp(t)});
  assert.equal(m.remember('API Key sk-abcdefghijk').reason,'sensitive');
  assert.equal(m.remember('密码是test').reason,'sensitive');
  assert.equal(m.remember('a'.repeat(161)).reason,'invalid-length');
  assert.equal(m.list().entries.length,0);
  assert.match(formatMemoryResult({kind:'remember'},{ok:false,reason:'sensitive'}),/不会/);
});
test('unreadable existing memory is preserved rather than overwritten', (t) => {
  const dir = temp(t), file = path.join(dir,'agent-memory.json');
  fs.writeFileSync(file,'{bad','utf8');
  const m = new AgentMemory({dir});
  assert.equal(m.list().ok,false);
  assert.equal(m.remember('我喜欢爵士乐').reason,'unreadable');
  assert.equal(fs.readFileSync(file,'utf8'),'{bad');
});

test('memory retrieves matching explicit work facts locally and avoids credential lookup',t=>{
 const m=new AgentMemory({dir:temp(t)});
 m.remember('Lumi Agent 项目重点是回归验收');
 m.remember('我喜欢爵士乐');
 const r=m.search('Lumi Agent');assert.equal(r.entries.length,1);assert.match(r.entries[0].text,/回归验收/);
 assert.equal(m.search('不存在').entries.length,0);assert.equal(m.search('API Key').ok,false);
});

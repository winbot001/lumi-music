'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {runtimeDiagnostic}=require('../lib/agent-runtime-diagnostic');
test('runtime diagnostics accurately distinguish pinned local/eval and never include input secrets',()=>{
 const a=runtimeDiagnostic({electron:'37.10.3',node:'24.22.3',platform:'win32',arch:'x64',profileIsolated:true,packaged:false,key:'private-key',path:'private-root'});
 assert.equal(a.flavor,'electron37-local-lab');assert.equal(a.status,'preflight-ok');assert.doesNotMatch(JSON.stringify(a),/private/);
 const b=runtimeDiagnostic({electron:'45.8.2',profileIsolated:false});assert.equal(b.flavor,'electron45-eval');assert.equal(b.status,'profile-isolation-failed');
 const c=runtimeDiagnostic({electron:'bad data',node:'secret',platform:'invalid',arch:'invalid'});assert.equal(c.flavor,'unverified-runtime');assert.equal(c.runtime,'unknown');assert.equal(c.node,'unknown');
});
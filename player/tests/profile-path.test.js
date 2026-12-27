'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),path=require('node:path');
const {resolveProfile}=require('../lib/profile-path');
test('3.0 defaults to its own profile and never aliases old data',()=>{
  const appData='C:\\Users\\demo\\AppData\\Roaming';
  assert.equal(resolveProfile(appData,null,'win32',path.win32),appData+'\\Lumi Music 3.0');
  for(const name of ['Lumi Music 2.1 Motion','Lumi Music 2.1 Motion Studio','Lumi Music 2.1 Motion Studio 45']){
    assert.throws(()=>resolveProfile(appData,path.win32.join(appData,name),'win32',path.win32));
    assert.throws(()=>resolveProfile(appData,path.win32.join(appData,name.toLowerCase(),'child'),'win32',path.win32,'45.8.2'));
    for(const alias of [name+'.',name+' ',name+':alternate']) {
      assert.throws(()=>resolveProfile(appData,path.win32.join(appData,alias,'child'),'win32',path.win32));
    }
    assert.throws(()=>resolveProfile(appData,'\\\\?\\'+path.win32.join(appData,name),'win32',path.win32));
  }
  for (const name of ['Lumi Music 2.1 Agent Performance Lab','Lumi Music 2.1 Agent Performance Lab Electron45 Eval']) {
    assert.throws(()=>resolveProfile(appData,path.win32.join(appData,name),'win32',path.win32,'45.8.2'));
  }
  assert.equal(resolveProfile(appData,'F:\\LumiMusic-2.1-dev\\.agent-progress\\qa','win32',path.win32),'F:\\LumiMusic-2.1-dev\\.agent-progress\\qa');
  assert.throws(()=>resolveProfile(appData,appData+'\\LUMI MUSIC','win32',path.win32));
  assert.throws(()=>resolveProfile(appData,appData+'\\lumi-music\\child','win32',path.win32));
  assert.throws(()=>resolveProfile(appData,appData+'\\Lumi Music 2.1','win32',path.win32));
  assert.throws(()=>resolveProfile(appData,appData+'\\Lumi Music 2.1 Electron45 Eval','win32',path.win32));
  assert.throws(()=>resolveProfile(appData,appData+'\\Lumi Music 2.1 Agent Lab','win32',path.win32));
  assert.throws(()=>resolveProfile(appData,appData+'\\Lumi Music 2.1 Agent Lab Next','win32',path.win32));
  assert.throws(()=>resolveProfile(appData,appData+'\\Lumi Music 2.1 Agent Tasks Lab','win32',path.win32));
  assert.throws(()=>resolveProfile(appData,appData+'\\Lumi Music 2.1 Agent Proactive Lab','win32',path.win32));
  assert.throws(()=>resolveProfile(appData,appData+'\\Lumi Music 2.1 Agent Interactive Lab','win32',path.win32));
  assert.throws(()=>resolveProfile(appData,appData+'\\Lumi Music 2.1 Agent Workflow Lab','win32',path.win32));
  assert.throws(()=>resolveProfile(appData,appData+'\\Lumi Music 2.1 Agent Acceptance Lab','win32',path.win32));
  assert.throws(()=>resolveProfile(appData,appData+'\\Lumi Music 2.1 Agent Reliability Lab','win32',path.win32));
  assert.throws(()=>resolveProfile(appData,appData+'\\Lumi Music 2.1 Agent Control Lab','win32',path.win32));
  assert.throws(()=>resolveProfile(appData,appData+'\\Lumi Music 2.1 Agent Autonomy Lab','win32',path.win32));
  assert.equal(resolveProfile(appData,null,'win32',path.win32,'45.8.2'),appData+'\\Lumi Music 3.0');
  assert.throws(()=>resolveProfile(appData,appData+'\\Lumi Music 2.1 Agent Observation Lab R6 Electron45 Eval','win32',path.win32,'37.10.3'));
  assert.throws(()=>resolveProfile(appData,appData+'\\Lumi Music 2.1 Agent Observation Lab R6','win32',path.win32,'45.8.2'));
  for(const name of ['Lumi Music 2.1 Agent Continuity Lab','Lumi Music 2.1 Agent Continuity Lab Electron45 Eval','Lumi Music 2.1 Agent Safety Lab','Lumi Music 2.1 Agent Safety Lab Electron45 Eval','Lumi Music 2.1 Agent Decision Lab','Lumi Music 2.1 Agent Decision Lab Electron45 Eval','Lumi Music 2.1 Agent Observation Lab','Lumi Music 2.1 Agent Observation Lab Electron45 Eval','Lumi Music 2.1 Agent Observation Lab R2','Lumi Music 2.1 Agent Observation Lab R2 Electron45 Eval','Lumi Music 2.1 Agent Observation Lab R3','Lumi Music 2.1 Agent Observation Lab R3 Electron45 Eval','Lumi Music 2.1 Agent Observation Lab R4','Lumi Music 2.1 Agent Observation Lab R4 Electron45 Eval','Lumi Music 2.1 Agent Observation Lab R5','Lumi Music 2.1 Agent Observation Lab R5 Electron45 Eval','Lumi Music 2.1 Agent Observation Lab R6','Lumi Music 2.1 Agent Observation Lab R6 Electron45 Eval','Lumi Music 2.1 Agent Motion Lab','Lumi Music 2.1 Agent Motion Lab Electron45 Eval'])
    assert.throws(()=>resolveProfile(appData,path.win32.join(appData,name),'win32',path.win32));
  assert.throws(()=>resolveProfile('relative',null,'win32',path.win32));
});

test('profile override rejects broad directories and relative paths',()=>{
 const a='C:\\Users\\demo\\AppData\\Roaming';
 for(const p of ['C:\\','C:\\Users\\demo',a,'relative\\test'])assert.throws(()=>resolveProfile(a,p,'win32',path.win32));
 // Deterministic 8.3 simulation even on machines whose NTFS volume disables short names.
 const {assertIsolatedProfile}=require('../lib/profile-path');
 const stat=()=>({isDirectory:()=>true});
 const realpathSync=p=>p;
 realpathSync.native=p=>p.replace('MOTION~1','Lumi Music 2.1 Motion Studio 45').replace('TESTUS~1','testuser');
 const api={lstatSync:stat,realpathSync,statSync:stat};
 assert.throws(()=>assertIsolatedProfile(a,a+'\\MOTION~1\\alias','win32',path.win32,'',api),/existing release/);
 assert.ok(assertIsolatedProfile(a,'C:\\Users\\TESTUS~1\\Temp\\qa','win32',path.win32,'',api));
});
test('real path guard rejects junction/symlink aliases into older profiles and unrelated redirected targets',t=>{
 const fs=require('node:fs'),os=require('node:os'),{assertIsolatedProfile}=require('../lib/profile-path');
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'lumi-profile-guard-'));t.after(()=>{const p=path.resolve(dir);assert.equal(path.dirname(p),path.resolve(os.tmpdir()));assert.ok(path.basename(p).startsWith('lumi-profile-guard-'));fs.rmSync(p,{recursive:true,force:true});});
 const appData=path.join(dir,'appdata'),old=path.join(appData,'Lumi Music 2.1'),fresh=path.join(dir,'fresh'),other=path.join(dir,'other');
 fs.mkdirSync(old,{recursive:true});fs.mkdirSync(fresh);fs.mkdirSync(other);assert.ok(assertIsolatedProfile(appData,path.join(fresh,'qa')));
 const alias=path.join(dir,'alias'),unrelated=path.join(dir,'unrelated');
 try{fs.symlinkSync(old,alias,process.platform==='win32'?'junction':'dir');fs.symlinkSync(other,unrelated,process.platform==='win32'?'junction':'dir');}catch{t.skip('directory links unavailable');return;}
 assert.throws(()=>assertIsolatedProfile(appData,alias),/existing release profile|redirected/);
 assert.throws(()=>assertIsolatedProfile(appData,path.join(alias,'future')),/existing release profile|redirected/);
 assert.throws(()=>assertIsolatedProfile(appData,unrelated),/redirected/);
});
test('canonical AppData redirection itself is allowed, redirected child is not',t=>{
 const fs=require('node:fs'),os=require('node:os'),{assertIsolatedProfile}=require('../lib/profile-path');
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'lumi-profile-guard-'));t.after(()=>{const p=path.resolve(dir);assert.equal(path.dirname(p),path.resolve(os.tmpdir()));assert.ok(path.basename(p).startsWith('lumi-profile-guard-'));fs.rmSync(p,{recursive:true,force:true});});
 const real=path.join(dir,'actual-appdata'),alias=path.join(dir,'appdata');fs.mkdirSync(real);
 try{fs.symlinkSync(real,alias,process.platform==='win32'?'junction':'dir');}catch{t.skip('directory links unavailable');return;}
 assert.ok(assertIsolatedProfile(alias,resolveProfile(alias,null)));
});

'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {EventEmitter}=require('node:events'),{PassThrough}=require('node:stream');
const {createWorkspaceReader}=require('../lib/agent-workspace');
const {createPlanEngine}=require('../lib/agent-plan');
const {buildTools,localPlan}=require('../lib/agent-capabilities');
const {publicIPv4,readPublicPage}=require('../lib/agent-web-read');
const {makeEyeGate}=require('../lib/agent-eyes');
const {createOneShot}=require('../renderer/agent-eyes-ui');
const {visionMessages,isSafeImage}=require('../lib/agent-vision');
const {buildChatRequest}=require('../lib/pet-companion');
function temp(t){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'lumi-eyes-qa-'));t.after(()=>{const p=path.resolve(root);assert.equal(path.dirname(p),path.resolve(os.tmpdir()));assert.ok(path.basename(p).startsWith('lumi-eyes-qa-'));fs.rmSync(p,{recursive:true,force:true});});return root;
}
test('confirmed file creation is exclusive, read-back verified, scope changes invalidate prior plan',async t=>{
 const dir=temp(t),a=path.join(dir,'a'),b=path.join(dir,'b');fs.mkdirSync(a);fs.mkdirSync(b);
 const w=createWorkspaceReader();w.grant(a);const e=createPlanEngine({makeId:()=> 'id',tools:buildTools({workspace:w})});
 const steps=localPlan('新建文本文件 note.txt：hello');assert.equal(steps[0].tool,'file-create');
 assert.equal(e.propose('write',steps).ok,true);assert.equal(fs.existsSync(path.join(a,'note.txt')),false);
 w.grant(b);assert.equal((await e.confirm()).ok,false);assert.equal(fs.existsSync(path.join(b,'note.txt')),false);
 w.grant(a);e.propose('write',steps);assert.equal((await e.confirm()).ok,true);assert.equal(fs.readFileSync(path.join(a,'note.txt'),'utf8'),'hello');
 assert.equal(w.createText('note.txt','replacement').reason,'already-exists');assert.equal(fs.readFileSync(path.join(a,'note.txt'),'utf8'),'hello');
 assert.equal(w.createText('../out.txt','not allowed').ok,false);assert.equal(w.createText('shell.ps1','no').ok,false);
});
function fakeRequest(status,headers,body,onOptions=()=>{}){
 return (options,cb)=>{onOptions(options);const req=new EventEmitter();req.destroy=()=>{};req.end=()=>setImmediate(()=>{const r=new PassThrough();r.statusCode=status;r.headers=headers;cb(r);if(!r.destroyed)r.end(body);});return req;};
}
const lookup=async()=>[{address:'93.184.216.34',family:4}];
test('public reader pins DNS, only text, rejects redirects, credentials or private networks',async()=>{
 assert.equal(publicIPv4('10.1.2.3'),false);assert.equal(publicIPv4('127.0.0.1'),false);assert.equal(publicIPv4('169.254.169.254'),false);assert.equal(publicIPv4('93.184.216.34'),true);
 let requests=0;
 const req=fakeRequest(200,{'content-type':'text/html; charset=utf-8'},'<title>Example</title><script>danger</script><p>Hello web</p>',opts=>{
  requests++;assert.equal(opts.hostname,'example.com');assert.equal(opts.headers.Cookie,undefined);assert.equal(opts.headers.Authorization,undefined);
  opts.lookup('example.com',{},(e,ip)=>{assert.ifError(e);assert.equal(ip,'93.184.216.34');});
 });
 const r=await readPublicPage('https://example.com/',{lookup,request:req});assert.equal(r.ok,true);assert.match(r.text,/Hello web/);assert.doesNotMatch(r.text,/danger/);
 assert.equal((await readPublicPage('https://example.com/',{lookup:async()=>[{address:'127.0.0.1'}],request:req})).reason,'non-public-address');
 assert.equal(requests,1);
 assert.equal((await readPublicPage('https://example.com/',{lookup,request:fakeRequest(302,{'location':'https://other.com/'},'')})).reason,'redirect-not-followed');
 assert.equal((await readPublicPage('https://example.com/music',{lookup,request:fakeRequest(200,{'content-type':'audio/mpeg'},'not read')})).reason,'not-text');
 assert.equal((await readPublicPage('https://u:p@example.com/',{lookup,request:req})).reason,'invalid-url');
});
test('window gate requires exact owner, fresh user selection, user gesture and no audio; only once',async()=>{
 const frame={},owner={mainFrame:frame};let now=1;
 const list=[{id:'window:1:0',name:'Synthetic editor'},{id:'screen:1:0',name:'Screen'}];
 const gate=makeEyeGate({getOwner:()=>owner,getSources:async()=>list,now:()=>now});
 assert.equal((await gate.list({})).ok,false);assert.equal((await gate.list(owner)).windows.length,1);
 assert.equal(gate.authorize(owner,'screen:1:0').ok,false);
 assert.equal(gate.authorize(owner,'window:1:0').ok,true);
 assert.equal(await gate.consume({frame,videoRequested:true,audioRequested:true,userGesture:true}),null);
 assert.equal(gate.allowDisplay(owner),false);
 gate.authorize(owner,'window:1:0');assert.equal(await gate.consume({frame,videoRequested:true,audioRequested:false,userGesture:false}),null);
 gate.authorize(owner,'window:1:0');const result=await gate.consume({frame,videoRequested:true,audioRequested:false,userGesture:true});assert.equal(result.id,'window:1:0');
 assert.equal(await gate.consume({frame,videoRequested:true,audioRequested:false,userGesture:true}),null);
 gate.authorize(owner,'window:1:0');now=10000;assert.equal(await gate.consume({frame,videoRequested:true,audioRequested:false,userGesture:true}),null);
});
test('deferred window selection revoked during source discovery cannot restore permission',async()=>{
 const owner={mainFrame:{}};let resolve;const gate=makeEyeGate({getOwner:()=>owner,getSources:()=>new Promise(r=>{resolve=r;})});
 const pending=gate.list(owner);gate.revoke();resolve([{id:'window:1:0',name:'Fake'}]);assert.equal((await pending).ok,false);
 assert.equal(gate.authorize(owner,'window:1:0').ok,false);
});
test('single frame controller stops tracks on success, failure, and cancellation of late stream',async()=>{
 let stops=0;const track={stop:()=>{stops++;}};const stream={getTracks:()=>[track],getVideoTracks:()=>[track],getAudioTracks:()=>[]};
 let requested=null;let revoke=0;
 const capture=createOneShot({authorize:async()=>({ok:true,name:'Fake'}),getDisplayMedia:async c=>{requested=c;return stream;},frame:async()=> 'data:image/png;base64,AAAA',revoke:async()=>{revoke++;}});
 const r=await capture.capture('one');assert.equal(r.ok,true);assert.equal(requested.audio,false);assert.equal(stops,1);assert.equal(revoke,1);
 const fail=createOneShot({authorize:async()=>({ok:true}),getDisplayMedia:async()=>stream,frame:async()=>{throw Error('no frame');},revoke:async()=>{}});
 assert.equal((await fail.capture('one')).ok,false);assert.equal(stops,2);
 let release;const late=createOneShot({authorize:async()=>({ok:true}),getDisplayMedia:()=>new Promise(r=>release=r),frame:async()=> 'data:image/png;base64,AAAA',revoke:async()=>{}});
 const pending=late.capture('one');await new Promise(setImmediate);late.cancel();release(stream);assert.equal((await pending).ok,false);assert.equal(stops,3);
});
test('image content is accepted only in explicit multimodal request; no remote image URLs',()=>{
 const png=Buffer.alloc(33);Buffer.from([137,80,78,71,13,10,26,10]).copy(png);png.writeUInt32BE(13,8);png.write('IHDR',12);png.writeUInt32BE(10,16);png.writeUInt32BE(10,20);
 const image='data:image/png;base64,'+png.toString('base64');assert.equal(isSafeImage(image),true);assert.equal(isSafeImage('https://example.com/image.png'),false);
 const messages=visionMessages(image,'describe');assert.equal(messages.length,2);
 const plain=buildChatRequest({baseUrl:'https://api.example.com/v1',messages});assert.doesNotMatch(JSON.stringify(plain.body),/data:image/);
 const visual=buildChatRequest({baseUrl:'https://api.example.com/v1',messages,allowVision:true});assert.equal(visual.body.messages[1].content[1].image_url.url,image);
});

test('goal tool observes current state, changes only if needed and verifies final value',async()=>{
 let volume=60,writes=0;const e=createPlanEngine({makeId:()=> 'id',tools:buildTools({workspace:createWorkspaceReader(),playerRead:async()=>({status:'completed',data:{volume}}),playerAction:async(a)=>{writes++;volume=Math.round(a.args.volume*100);return {status:'completed'};}})});
 const goal='确保音量至少70%';assert.equal(e.propose(goal,localPlan(goal)).ok,true);assert.equal(writes,0);
 const r=await e.confirm();assert.equal(r.ok,true);assert.equal(writes,1);assert.equal(volume,70);
 const second='确保音量至少65%';e.propose(second,localPlan(second));const skip=await e.confirm();assert.equal(skip.ok,true);assert.equal(writes,1);assert.match(skip.plan.receipts[0].message,/无需修改/);
});

test('selected window tools require fresh unique identity and sanitize controls',async()=>{
 const {parseHandle,createWindowAdapter}=require('../lib/agent-window-tools');
 assert.equal(parseHandle('screen:1:0'),null);assert.equal(parseHandle('window:0:0'),null);assert.equal(parseHandle('window:1234:0'),'1234');
 const owner={};let valid=true,calls=0;
 const a=createWindowAdapter({resolveSelection:async(o,id)=>o===owner&&valid?{id,rawName:'Editor'}:null,invoke:async(mode,h,title)=>{calls++;assert.equal(h,'1234');assert.equal(title,'Editor');return {ok:true,reason:mode==='focus'?'foreground-confirmed':'controls-read',controls:[{kind:'Button',name:'Example',enabled:true},{kind:'Edit',name:'private value'}]};}});
 assert.equal((await a.run('inspect',{},'window:1234:0')).ok,false);assert.equal(calls,0);
 const r=await a.run('inspect',owner,'window:1234:0');assert.equal(r.ok,true);assert.deepEqual(r.controls,[{kind:'Button',name:'Example',enabled:true}]);
 assert.equal((await a.run('focus',owner,'window:1234:0')).reason,'foreground-confirmed');
 valid=false;assert.equal((await a.run('focus',owner,'window:1234:0')).ok,false);assert.equal(calls,2);
 assert.equal((await a.run('shell',owner,'window:1234:0')).ok,false);
});
test('window plan uses user-exact title and confirmation, changed window does not execute',async()=>{
 const catalog=buildTools({workspace:createWorkspaceReader(),matchWindow:title=>title==='Synthetic editor'?{id:'window:1234:0',name:title}:null,runWindow:async()=>({ok:true,reason:'foreground-confirmed',controls:[]})});
 const e=createPlanEngine({makeId:()=> 'id',tools:catalog});
 const goal='切换到窗口：Synthetic editor';assert.equal(e.propose('open arbitrary window',localPlan(goal)).ok,false);
 assert.equal(e.propose(goal,localPlan(goal)).ok,true);assert.equal((await e.confirm()).ok,true);
});
test('window metadata selection expires, rechecks exact full title, denies ambiguous titles',async()=>{
 const owner={mainFrame:{}};let now=1,list=[{id:'window:100:0',name:'Editor'}];
 const gate=makeEyeGate({getOwner:()=>owner,getSources:async()=>list,now:()=>now});
 await gate.list(owner);assert.equal(gate.match(owner,'Editor').id,'window:100:0');
 assert.equal((await gate.resolveSelection(owner,'window:100:0')).rawName,'Editor');
 list=[{id:'window:100:0',name:'Different editor'}];assert.equal(await gate.resolveSelection(owner,'window:100:0'),null);
 list=[{id:'window:100:0',name:'Editor'},{id:'window:101:0',name:'Editor'}];await gate.list(owner);assert.equal(gate.match(owner,'Editor'),null);assert.equal(gate.authorize(owner,'window:100:0').ok,false);
});

test('tab selection is limited to validated TabItem runtime ID and exact name; no arbitrary click',async()=>{
 const {createWindowAdapter,validTab}=require('../lib/agent-window-tools');const owner={};let invoked=0;
 const a=createWindowAdapter({resolveSelection:async(o,id)=>o===owner?{id,name:'Fixture',rawName:'Fixture'}:null,invoke:async(mode,handle,title,signal,detail)=>{invoked++;assert.equal(mode,'select-tab');assert.equal(handle,'1234');assert.equal(title,'Fixture');assert.deepEqual(detail,{controlId:'42,-3,7',name:'Second'});return {ok:true,reason:'tab-selected-confirmed'};}});
 assert.equal(validTab({controlId:'x; arbitrary',name:'Second'}),false);
 assert.equal((await a.run('select-tab',owner,'window:1234:0',undefined,{controlId:'wrong',name:'Second'})).ok,false);
 assert.equal((await a.run('click',owner,'window:1234:0')).ok,false);
 assert.equal(invoked,0);
 const done=await a.run('select-tab',owner,'window:1234:0',undefined,{controlId:'42,-3,7',name:'Second'});
 assert.equal(done.reason,'tab-selected-confirmed');assert.equal(invoked,1);
});

test('window observation distinguishes empty and incomplete trees without exposing provider contents',async()=>{
 const {createWindowAdapter}=require('../lib/agent-window-tools');const owner={};let incomplete=false;
 const a=createWindowAdapter({resolveSelection:async(o,id)=>o===owner?{id,name:'Fixture',rawName:'Fixture'}:null,invoke:async()=>({ok:!incomplete,reason:incomplete?'accessibility-query-incomplete':'no-supported-controls',diagnostics:{visited:999,readErrors:incomplete?1:0,walkErrors:0,truncated:false,raw:'private fixture text'},controls:[]})});
 const empty=await a.run('inspect',owner,'window:1234:0');assert.equal(empty.ok,true);assert.equal(empty.reason,'no-supported-controls');assert.deepEqual(empty.diagnostics,{visited:160,readErrors:0,walkErrors:0,truncated:false});assert.doesNotMatch(JSON.stringify(empty),/private fixture/);
 incomplete=true;const r=await a.run('inspect',owner,'window:1234:0');assert.equal(r.ok,false);assert.equal(r.reason,'accessibility-query-incomplete');assert.equal(r.diagnostics.readErrors,1);
});
test('one-shot release and explicit window revoke use separate IPC channels',()=>{
 const fs=require('node:fs'),path=require('node:path'),root=path.resolve(__dirname,'..');
 const pre=fs.readFileSync(path.join(root,'preload.js'),'utf8'),main=fs.readFileSync(path.join(root,'main.js'),'utf8'),renderer=fs.readFileSync(path.join(root,'renderer/app.js'),'utf8');
 assert.match(pre,/eyesRelease:token=>ipcRenderer\.invoke\('agent-eyes:release',token\)/);
 assert.match(renderer,/revoke:token=>window\.lumi\.eyesRelease\(token\)/);
 const release=main.split("ipcMain.handle('agent-eyes:release'")[1].split('\n')[0];
 assert.match(release,/revokeEyeTools\(event.sender,previewToken\)/);assert.doesNotMatch(release,/sendToMain|agent-eyes:clear/);
 const explicit=main.split("ipcMain.handle('agent-eyes:revoke'")[1].split('\n')[0];
 assert.match(explicit,/agent-eyes:clear/);
});
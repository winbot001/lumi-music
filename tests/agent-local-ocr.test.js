'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {pngBuffer,cleanResult,createOcrPreview}=require('../lib/agent-local-ocr');
const owner={};
function image(width=10,height=10){const b=Buffer.alloc(33);b.writeUInt32BE(13,8);Buffer.from([137,80,78,71,13,10,26,10]).copy(b);b.write('IHDR',12);b.writeUInt32BE(width,16);b.writeUInt32BE(height,20);return 'data:image/png;base64,'+b.toString('base64');}
test('rejects non-PNG, noncanonical encoding and oversize; caps OCR results and language',()=>{
 assert.equal(pngBuffer('file:///C:/secret.png'),null);assert.equal(pngBuffer(image(1281,20)),null);assert.ok(pngBuffer(image()));assert.equal(cleanResult({ok:true,language:'zh-Hans-CN',text:'中 文 识 别  123\n第二行'},'zh-Hans-CN').text,'中文识别  123\n第二行');
 assert.equal(cleanResult({ok:true,text:'a',language:'other'},'zh-Hans-CN').ok,false);
 const r=cleanResult({ok:true,language:'en-US',text:'A'.repeat(5000)},'en-US');assert.equal(r.text.length,4000);assert.equal(r.truncated,true);
});
test('OCR requires actually consumed and released matching capture, one read and explicit exact clipboard copy',async()=>{
 let runs=0,copied=[];const o=createOcrPreview({getOwner:()=>owner,makeId:()=> 'ticket',recognize:async(bytes,lang)=>{runs++;return {ok:true,language:lang,text:'fixture only'};},copy:t=>{copied.push(t);return true;}});
 const payload={token:'ticket',image:image(),language:'en-US'};
 assert.equal((await o.run(owner,payload)).ok,false);
 const token=o.start(owner,'window:1:0');assert.equal(token,'ticket');assert.equal(o.release(owner,token),false);assert.equal(runs,0);
 o.start(owner,'window:1:0');assert.equal(o.consumed(owner,'window:2:0'),false);assert.equal(o.consumed(owner,'window:1:0'),true);assert.equal(o.release(owner,token),true);
 assert.equal((await o.run({},payload)).ok,false);assert.equal((await o.run(owner,{...payload,language:'unknown'})).ok,false);
 assert.equal(o.copyResult(owner,token).ok,false);assert.equal((await o.run(owner,payload)).text,'fixture only');assert.equal(runs,1);
 assert.equal((await o.run(owner,payload)).ok,false);assert.equal(o.copyResult(owner,token).ok,true);assert.deepEqual(copied,['fixture only']);
 o.clear();assert.equal(o.copyResult(owner,token).ok,false);
});
test('late OCR after revoke or expiry is discarded and not copied',async()=>{
 let release,now=1;const o=createOcrPreview({getOwner:()=>owner,makeId:()=> 'ticket',now:()=>now,recognize:()=>new Promise(r=>release=r),copy:()=>{throw Error('must not copy');}});
 o.start(owner,'window:1:0');o.consumed(owner,'window:1:0');o.release(owner,'ticket');
 const pending=o.run(owner,{token:'ticket',image:image(),language:'zh-Hans-CN'});o.clear();release({ok:true,text:'late',language:'zh-Hans-CN'});assert.equal((await pending).ok,false);assert.equal(o.copyResult(owner,'ticket').ok,false);
 o.start(owner,'window:1:0');o.consumed(owner,'window:1:0');o.release(owner,'ticket');now+=121000;assert.equal((await o.run(owner,{token:'ticket',image:image(),language:'zh-Hans-CN'})).ok,false);o.clear();
});

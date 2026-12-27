'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {createOcrAnalysis}=require('../lib/agent-ocr-analysis');
const {createModelRouter}=require('../lib/pet-companion');
const owner={},other={},full='合成文字 Synthetic excerpt 123\nPRIVATE WINDOW';
function fixture(){
 let now=1,session='a',text=full,cfg={enabled:true,configured:true,baseUrl:'https://api.deepseek.example/v1',model:'deepseek-chat',apiKey:'fixture',requiresApiKey:true},calls=[],pending,mode='ok';
 const router=createModelRouter({fetchImpl:async (url,init)=>{calls.push({url,body:JSON.parse(init.body),redirect:init.redirect});if(mode==='pending')return new Promise(r=>pending=()=>r({ok:true,json:async()=>({choices:[{message:{content:'late'}}]})}));if(mode==='timeout')throw Object.assign(Error('timeout'),{name:'AbortError'});return {ok:true,json:async()=>({choices:[{message:{content:'suggestion'}}]})};}});
 const a=createOcrAnalysis({getOwner:()=>owner,getText:(o,t)=>o===owner&&t==='ticket'?text:null,getSession:()=>session,getConfig:()=>cfg,complete:router.complete,now:()=>now});
 const prepare=(patch={})=>a.prepare(owner,{token:'ticket',mode:'selection',text:'合成文字 Synthetic excerpt 123',question:'概括',...patch});
 return {a,calls,prepare,session:v=>session=v,text:v=>text=v,now:v=>now=v,config:v=>cfg={...cfg,...v},mode:v=>mode=v,release:()=>pending()};
}
test('local OCR text exact reviewed selection only, one send, no images/context/tools or redirect',async()=>{
 const f=fixture(),r=f.prepare();assert.equal(r.ok,true);assert.equal(r.model,'deepseek-chat');assert.equal(r.origin,'https://api.deepseek.example');assert.equal(f.calls.length,0);assert.equal(await f.a.send(other,r.id).then(x=>x.ok),false);
 const p=f.a.send(owner,r.id);assert.equal((await f.a.send(owner,r.id)).ok,false);assert.deepEqual(await p,{ok:true,text:'suggestion'});assert.equal(f.calls.length,1);
 const {body,redirect}=f.calls[0];assert.equal(redirect,'error');assert.equal(body.messages.length,2);assert.equal(body.model,'deepseek-chat');assert.deepEqual(JSON.parse(body.messages[1].content),{question:'概括',ocrText:r.text});assert.equal(body.stream,false);assert.equal(body.tools,undefined);assert.ok(!JSON.stringify(body).includes('PRIVATE WINDOW'));assert.ok(!JSON.stringify(body).includes('fixture'));assert.ok(!JSON.stringify(body).includes('image_url'));f.a.clear();
});
test('exact current excerpt and explicit all only; sensitive content/question blocked, invalid destination blocked',()=>{
 const f=fixture();assert.equal(f.prepare({text:'edited'}).reason,'invalid-selection');assert.equal(f.prepare({mode:'unknown'}).ok,false);assert.equal(f.prepare({question:'password: example'}).reason,'sensitive');f.text('测试 sk-fixture12345678');assert.equal(f.prepare({mode:'all'}).reason,'sensitive');f.text(full);assert.equal(f.prepare({mode:'all'}).text,full);f.config({baseUrl:'http://example.com/v1'});assert.equal(f.prepare().reason,'unconfigured');assert.equal(f.calls.length,0);f.a.clear();
});
test('replacement, cancellation, expiry, OCR clear, chat switch, model config change deny prior consent',async()=>{
 const f=fixture();let r=f.prepare(),newer=f.prepare();assert.equal((await f.a.send(owner,r.id)).ok,false);f.a.cancel(owner);assert.equal((await f.a.send(owner,newer.id)).ok,false);
 r=f.prepare();f.session('b');assert.equal((await f.a.send(owner,r.id)).ok,false);
 r=f.prepare();f.config({model:'changed'});assert.equal((await f.a.send(owner,r.id)).ok,false);
 r=f.prepare();f.now(61000);assert.equal((await f.a.send(owner,r.id)).ok,false);
 r=f.prepare();f.text(null);assert.equal((await f.a.send(owner,r.id)).ok,false);assert.equal(f.calls.length,0);f.a.clear();
});
test('late response discarded after clear and timeout cannot resend consumed consent',async()=>{
 const f=fixture();f.mode('pending');let r=f.prepare();const p=f.a.send(owner,r.id);f.a.clear();f.release();assert.equal((await p).ok,false);assert.equal(f.calls.length,1);
 f.mode('timeout');r=f.prepare();assert.equal((await f.a.send(owner,r.id)).ok,false);assert.equal((await f.a.send(owner,r.id)).ok,false);assert.equal(f.calls.length,2);f.a.clear();
});

'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {createVoiceConfig}=require('../lib/agent-voice-config');
const {createVoiceSession}=require('../lib/agent-voice');
function mock(initial,options={}){
 const writes=[],sealed=new Map();let next=0,fail=!!options.fail;
 const config=createVoiceConfig({initial,protect:value=>{if(options.noEncryption)return '';const token='v1:fake-sealed-'+(++next);sealed.set(token,value);return token;},unprotect:token=>sealed.get(token)||options.restored||'',save:value=>{if(fail)return false;writes.push({...value});return true;}});
 return {config,writes,fail:()=>{fail=true}};
}
test('independent speech config never retrieves or stores a dialogue key',()=>{
 const {config,writes}=mock({companion:{apiKey:'text-fixture-secret',preset:'deepseek'}});
 assert.equal(config.publicConfig().preset,'openai');assert.equal(config.publicConfig().configured,false);
 assert.equal(config.effective(true).apiKey,'');
 const r=config.update({preset:'custom',baseUrl:'https://speech.example.test/v1',model:'voice-model-v2',apiKey:'voice-fixture-key'});
 assert.equal(r.ok,true);assert.equal(r.config.configured,true);assert.equal(config.effective(true).apiKey,'voice-fixture-key');
 assert.equal(writes[0].apiKeyOrigin,'https://speech.example.test');
 assert.doesNotMatch(JSON.stringify(r),/voice-fixture-key|fake-sealed|text-fixture-secret/);
 assert.doesNotMatch(JSON.stringify(writes),/voice-fixture-key|text-fixture-secret/);
 assert.equal(config.update({baseUrl:'https://other.example.test/v1'}).ok,true);
 assert.equal(config.publicConfig().configured,false);assert.equal(config.effective(true).apiKey,'');
 assert.equal(config.update({baseUrl:'https://speech.example.test/v1'}).config.configured,true);
 assert.equal(config.update({clearApiKey:true}).config.hasApiKey,false);assert.equal(writes.at(-1).apiKeyEnc,'');
});
test('invalid origin/model, unavailable encryption and failed write leave previous configuration intact',()=>{
 const {config,writes,fail}=mock(null);
 assert.equal(config.update({preset:'custom',baseUrl:'http://192.168.1.2/v1'}).reason,'invalid-address');
 assert.equal(config.update({preset:'openai',baseUrl:'https://else.invalid/v1'}).reason,'invalid-address');
 assert.equal(config.update({model:'bad model'}).reason,'invalid-model');
 assert.equal(config.update({preset:'custom',baseUrl:'http://127.0.0.1:8000/v1',model:'local-asr'}).ok,true);
 const old=config.publicConfig();fail();assert.equal(config.update({model:'other-asr'}).reason,'save-failed');assert.deepEqual(config.publicConfig(),old);assert.equal(writes.length,1);
 const no=mock(null,{noEncryption:true});assert.equal(no.config.update({apiKey:'voice-key'}).reason,'encryption-unavailable');assert.equal(no.writes.length,0);
 const missing=mock({preset:'openai',baseUrl:'https://api.openai.com/v1',apiKeyEnc:'v1:fake',apiKeyOrigin:'https://other.invalid'},{restored:'voice-token'});
 assert.equal(missing.config.effective(true).apiKey,'');
});
test('changing separate speech model invalidates existing ticket, and mock upload only uses bound speech key',async()=>{
 const {config}=mock(null);const owner={};let enabled=true,calls=[];
 config.update({preset:'custom',baseUrl:'https://speech.example.test/v1',model:'voice-A',apiKey:'voice-only'});
 const session=createVoiceSession({getOwner:()=>owner,getConfig:()=>config.effective(enabled),makeId:()=>String(Math.random()),fetchImpl:async(url,req)=>{calls.push({url,auth:req.headers.Authorization,model:req.body.get('model')});return Response.json({text:'fixture draft'})}});
 let ticket=session.begin(owner);assert.equal(ticket.ok,true);
 config.update({model:'voice-B'});assert.equal(session.allowMedia(owner,['audio']),false);assert.equal((await session.transcribe(owner,{id:ticket.id,mime:'audio/webm',audio:new Uint8Array([1])})).reason,'expired-or-changed');
 assert.equal(calls.length,0);ticket=session.begin(owner);assert.equal((await session.transcribe(owner,{id:ticket.id,mime:'audio/webm',audio:new Uint8Array([1])})).ok,true);
 assert.deepEqual(calls,[{url:'https://speech.example.test/v1/audio/transcriptions',auth:'Bearer voice-only',model:'voice-B'}]);enabled=false;assert.equal(session.begin(owner).ok,false);
});
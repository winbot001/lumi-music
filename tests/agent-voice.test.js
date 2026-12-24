'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {selectProvider,createVoiceSession,MAX_BYTES}=require('../lib/agent-voice');

test('voice provider is opt-in, secure and explicit; official model is current',()=>{
  assert.equal(selectProvider({enabled:false,preset:'openai',baseUrl:'https://api.openai.com/v1',apiKey:'test'}),null);
  assert.equal(selectProvider({enabled:true,preset:'deepseek',baseUrl:'https://example.com',apiKey:'x'}),null);
  assert.equal(selectProvider({enabled:true,preset:'openai',baseUrl:'https://other.invalid/v1',apiKey:'x'}),null);
  assert.equal(selectProvider({enabled:true,preset:'custom',baseUrl:'http://192.168.1.2/v1',apiKey:'x'}),null);
  const official=selectProvider({enabled:true,preset:'openai',baseUrl:'https://api.openai.com/v1',apiKey:'test'});
  assert.equal(official.endpoint,'https://api.openai.com/v1/audio/transcriptions');
  assert.equal(official.model,'gpt-transcribe');
  assert.equal(selectProvider({enabled:true,preset:'custom',baseUrl:'http://localhost:8000/v1'}).model,'whisper-1');
});
function setup(){
  const owner={};let enabled=true,now=1234,id=0;const fetches=[];
  const session=createVoiceSession({getOwner:()=>owner,getConfig:()=>({enabled,preset:'openai',baseUrl:'https://api.openai.com/v1',apiKey:'test-secret'}),now:()=>now,makeId:()=>String(++id),fetchImpl:async(url,req)=>{fetches.push({url,req});return Response.json({text:'下一首'})}});
  return {session,owner,fetches,disable:()=>{enabled=false},advance:()=>{now+=61000}};
}
test('only exact owner and explicit recording ticket authorize audio-only permission',async()=>{
  const {session,owner,fetches}=setup();
  assert.equal(session.allowMedia(owner,['audio']),false);
  assert.equal(session.begin({}).ok,false);
  const ticket=session.begin(owner);assert.equal(ticket.ok,true);
  assert.equal(JSON.stringify(ticket).includes('test-secret'),false);
  assert.equal(session.allowMedia(owner,['audio']),true);
  assert.equal(session.allowMedia(owner,['audio','video']),false);
  assert.equal((await session.transcribe({}, {id:ticket.id,audio:new Uint8Array([1]),mime:'audio/webm'})).ok,false);
  const result=await session.transcribe(owner,{id:ticket.id,audio:new Uint8Array([1,2,3]),mime:'audio/webm;codecs=opus'});
  assert.deepEqual(result,{ok:true,text:'下一首',truncated:false});
  assert.equal(fetches.length,1);
  assert.equal(fetches[0].req.body.get('model'),'gpt-transcribe');
  assert.equal(fetches[0].req.body.get('file').name,'recording.webm');
  assert.equal(fetches[0].req.redirect,'error');
  assert.equal((await session.transcribe(owner,{id:ticket.id,audio:new Uint8Array([1]),mime:'audio/webm'})).ok,false);
  assert.equal(fetches.length,1);
});
test('invalid, disabled, expired or cancelled recordings never upload',async()=>{
  const {session,owner,fetches,advance,disable}=setup();
  let ticket=session.begin(owner);
  assert.equal((await session.transcribe(owner,{id:ticket.id,audio:new Uint8Array([1]),mime:'video/mp4'})).reason,'invalid-audio');
  ticket=session.begin(owner);
  assert.equal((await session.transcribe(owner,{id:ticket.id,audio:new Uint8Array(MAX_BYTES+1),mime:'audio/webm'})).reason,'invalid-audio');
  ticket=session.begin(owner);advance();
  assert.equal((await session.transcribe(owner,{id:ticket.id,audio:new Uint8Array([1]),mime:'audio/webm'})).reason,'expired-or-changed');
  ticket=session.begin(owner);assert.equal(session.cancel(owner,ticket.id),true);
  assert.equal((await session.transcribe(owner,{id:ticket.id,audio:new Uint8Array([1]),mime:'audio/webm'})).ok,false);
  ticket=session.begin(owner);disable();
  assert.equal(session.allowMedia(owner,['audio']),false);
  assert.equal((await session.transcribe(owner,{id:ticket.id,audio:new Uint8Array([1]),mime:'audio/webm'})).reason,'expired-or-changed');
  assert.equal(fetches.length,0);
});

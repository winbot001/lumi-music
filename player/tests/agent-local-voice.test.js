'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {Readable}=require('node:stream');
const {readDeepSeekStartupKey}=require('../lib/agent-bootstrap');
const {encodePcmWave}=require('../renderer/voice-input');
const {validLocalWave,invokeLocalVoice}=require('../lib/agent-local-voice');
const {createVoiceSession,selectProvider}=require('../lib/agent-voice');
const {createVoiceConfig}=require('../lib/agent-voice-config');
test('startup configuration accepts only a bounded non-tty explicit credential pipe',async()=>{
 const fake='sk-fixture-only-not-a-real-credential';
 assert.equal(await readDeepSeekStartupKey(Readable.from([fake+'\n'])),fake);
 assert.equal(await readDeepSeekStartupKey(Readable.from(['invalid'])), '');
 assert.equal(await readDeepSeekStartupKey(Readable.from(['sk-'+ 'x'.repeat(400)])), '');
 const tty=Readable.from([fake]);tty.isTTY=true;assert.equal(await readDeepSeekStartupKey(tty),'');
});
test('bounded WAV conversion accepts existing sample buffers and rejects oversized or malformed input',()=>{
 const buffer=encodePcmWave([Float32Array.from([0,.25,-.25]),Float32Array.from([0,.25,-.25])],16000);
 assert.equal(validLocalWave(Buffer.from(buffer)),true);
 assert.throws(()=>encodePcmWave([new Float32Array(480001)],16000),/invalid-audio/);
 assert.equal(validLocalWave(Buffer.from([1,2,3])),false);
 assert.equal(validLocalWave({}),false);
});
test('local Windows voice service is only available after probe and does not reuse or send API credentials',async()=>{
 let localReady=false,saveState;let localCalls=0,cloudCalls=0;
 const cfg=createVoiceConfig({initial:null,protect:()=>{throw Error('no local key permitted')},unprotect:()=>'',save:s=>{saveState=s;return true},localAvailable:()=>localReady});
 const chosen=cfg.update({preset:'windows',baseUrl:'',model:'zh-CN'});
 assert.equal(chosen.ok,true);assert.equal(chosen.config.configured,false);assert.equal(saveState.apiKeyEnc,'');
 assert.equal(selectProvider(cfg.effective(true)),null);
 assert.equal(cfg.update({apiKey:'voice-fake'}).ok,false);localReady=true;
 const owner={};const session=createVoiceSession({getOwner:()=>owner,getConfig:()=>cfg.effective(true),makeId:()=>String(Math.random()),fetchImpl:async()=>{cloudCalls++;throw Error('network forbidden')},localTranscribe:async(bytes,signal)=>{localCalls++;assert.equal(validLocalWave(bytes),true);return {ok:true,text:'合成测试草稿'};}});
 const ticket=session.begin(owner);assert.equal(ticket.format,'wav');assert.match(ticket.origin,/本机/);
 const wav=encodePcmWave([new Float32Array(16)],16000);
 const result=await session.transcribe(owner,{id:ticket.id,mime:'audio/wav',audio:wav});
 assert.equal(result.ok,true);assert.equal(result.text,'合成测试草稿');assert.equal(cloudCalls,0);assert.equal(localCalls,1);
 assert.equal((await invokeLocalVoice({platform:'linux',mode:'probe'})).ok,false);
 localReady=false;assert.equal(session.begin(owner).ok,false);
});
test('Windows Electron untyped anonymous pipe is accepted, disk and terminal descriptors are rejected',()=>{
 const {readDeepSeekStartupFd}=require('../lib/agent-bootstrap');
 const fake='sk-fixture-only-not-a-real-credential';
 const mock=(type,value)=>{const bytes=Buffer.from(value+'\n');let pos=0;
  return {fstatSync:()=>({isFIFO:()=>type==='pipe',isSocket:()=>false,isFile:()=>type==='file',isDirectory:()=>false,isCharacterDevice:()=>type==='tty',isBlockDevice:()=>false,isSymbolicLink:()=>false}),readSync:(fd,buf,off,len)=>{const n=Math.min(len,bytes.length-pos);bytes.copy(buf,off,pos,pos+n);pos+=n;return n;}};
 };
 assert.equal(readDeepSeekStartupFd(0,mock('unknown',fake),'win32'),fake);
 assert.equal(readDeepSeekStartupFd(0,mock('unknown',fake),'linux'),'');
 assert.equal(readDeepSeekStartupFd(0,mock('file',fake),'win32'),'');
 assert.equal(readDeepSeekStartupFd(0,mock('tty',fake),'win32'),'');
 assert.equal(readDeepSeekStartupFd(0,mock('unknown','sk-'+'x'.repeat(400)),'win32'),'');
});
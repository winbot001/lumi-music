'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {makeChatSessions}=require('../lib/agent-chat-sessions');
const crypto=require('node:crypto');
const key=crypto.randomBytes(32);
const protect=text=>{const iv=crypto.randomBytes(12),c=crypto.createCipheriv('aes-256-gcm',key,iv);const ct=Buffer.concat([c.update(text,'utf8'),c.final()]);return Buffer.concat([iv,c.getAuthTag(),ct]).toString('base64');};
const unprotect=sealed=>{const b=Buffer.from(sealed,'base64'),d=crypto.createDecipheriv('aes-256-gcm',key,b.subarray(0,12));d.setAuthTag(b.subarray(12,28));return Buffer.concat([d.update(b.subarray(28)),d.final()]).toString('utf8');};
function fixture(t){const dir=fs.mkdtempSync(path.join(os.tmpdir(),'lumi-chat-book-'));t.after(()=>{assert.equal(path.dirname(path.resolve(dir)),path.resolve(os.tmpdir()));assert.ok(path.basename(dir).startsWith('lumi-chat-book-'));fs.rmSync(dir,{recursive:true,force:true});});return {dir,protect,unprotect};}
const turn=(question,reply,ordinary=true)=>({question,reply,ordinary,sources:[{title:'demo',url:'https://example.com/'},{title:'token',url:'https://example.com/?token=x'}]});
test('new and switch isolate context, keep prior transcript, reject stale record',t=>{
 const opts=fixture(t),book=makeChatSessions(opts),a=book.meta().activeId;
 assert.equal(book.record(a,turn('你好','第一条')),true);let b=book.create().activeId;assert.notEqual(a,b);assert.deepEqual(book.context(),[]);
 assert.equal(book.record(a,turn('迟到','不可写')),false);book.record(b,turn('第二会话','第二条'));assert.equal(book.select(a).turns[0].reply,'第一条');assert.equal(book.context()[0].content,'你好');assert.equal(fs.existsSync(path.join(opts.dir,'chat-sessions.enc.json')),false);
});
test('opt-in encryption persists ordinary safe chat only; startup creates empty context and explicit selection restores',t=>{
 const opts=fixture(t),book=makeChatSessions(opts),a=book.meta().activeId;
 book.record(a,turn('第一条普通对话','普通回复'));book.record(a,turn('密码 abc','敏感内容'));book.record(a,turn('本地文件','真实局部任务回执',false));
 assert.equal(book.persistence(true).ok,true);const raw=fs.readFileSync(path.join(opts.dir,'chat-sessions.enc.json'),'utf8');assert.doesNotMatch(raw,/第一条普通对话|敏感内容|真实局部任务回执/);
 const restart=makeChatSessions(opts);assert.equal(restart.meta().enabled,true);assert.equal(restart.snapshot().turns.length,0);assert.equal(restart.context().length,0);
 const history=restart.select(a).turns;assert.equal(history.length,1);assert.equal(history[0].sources.length,1);assert.equal(restart.context()[0].content,'第一条普通对话');
 assert.equal(restart.persistence(false).ok,true);assert.equal(fs.existsSync(path.join(opts.dir,'chat-sessions.enc.json')),false);
});
test('failed encryption never writes plaintext; unreadable existing data stays intact until explicit removal',t=>{
 const opts=fixture(t),book=makeChatSessions({...opts,protect:()=>{throw Error('not available');}});book.record(book.meta().activeId,turn('普通','对话'));
 assert.equal(book.persistence(true).ok,false);assert.equal(fs.existsSync(path.join(opts.dir,'chat-sessions.enc.json')),false);
 fs.writeFileSync(path.join(opts.dir,'chat-sessions.enc.json'),'old-encrypted-data');const corrupt=makeChatSessions(opts);assert.equal(corrupt.meta().error,'unreadable');assert.equal(corrupt.persistence(true).ok,false);assert.equal(fs.readFileSync(path.join(opts.dir,'chat-sessions.enc.json'),'utf8'),'old-encrypted-data');
 assert.equal(corrupt.persistence(false).ok,true);
});
test('failed deletion write preserves all existing sessions',t=>{
 const opts=fixture(t);let allow=true;const book=makeChatSessions({...opts,write:()=>allow});const a=book.meta().activeId;book.record(a,turn('你好','保留我'));assert.equal(book.persistence(true).ok,true);allow=false;
 const deleted=book.deleteActive(a);assert.equal(deleted.ok,false);assert.equal(book.meta().activeId,a);assert.equal(book.snapshot().turns[0].reply,'保留我');
});

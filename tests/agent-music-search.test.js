'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const m=require('../renderer/agent-music-search');
const {createExecutor}=require('../renderer/agent-player-actions');
const {createPlayerBridge}=require('../lib/agent-player-bridge');
const local=(id,title,artist,album='')=>({id:'local-'+id,kind:'local',title,artist,album,path:'fixture.wav',stream:'lumi://file/fixture.wav'});
const library=[local('one','合成测试甲','测试歌手甲'),local('two','合成测试甲','测试歌手乙'),local('three','合成测试乙','测试歌手甲'),{...local('external','合成测试甲','测试歌手甲'),stream:'https://example.invalid/track'},{...local('online','合成测试甲','测试歌手甲'),kind:'online'}];
test('explicit search and play intents are distinguished from transport and multitask commands',()=>{
assert.equal(m.parse('搜索歌曲：合成测试甲').kind,'search');assert.equal(m.parse('播放链接 https://test.invalid/song.wav').kind,'link');assert.equal(m.parse('请帮我播放《合成测试乙》').kind,'play');assert.equal(m.parse('在线搜索歌曲：合成测试乙').kind,'search');
for(const q of ['播放下一首','播放下一首歌','播放音乐','音量调到45%','播放歌曲甲，然后调音量'])assert.equal(m.parse(q),null);
assert.equal(m.parse('播放测试歌手甲的《合成测试乙》').artist,'测试歌手甲');
});
test('only authorized local library matches, duplicate titles never auto-select',()=>{
let r=m.find(library,m.parse('播放《合成测试甲》'));assert.equal(r.total,2);assert.equal(r.exactId,null);
r=m.find(library,m.parse('播放测试歌手甲的合成测试乙'));assert.equal(r.exactId,'local-three');assert.equal(r.total,1);assert.equal(m.sanitize(r).exactId,'local-three');
r=m.find(library,m.parse('播放测试歌手甲的歌'));assert.equal(r.total,2);assert.equal(r.exactId,null);
assert.ok(!JSON.stringify(r).includes('fixture.wav'));assert.ok(!JSON.stringify(r).includes('stream'));
});
test('discovery produces only fixed official page/search origins and encoded user keyword',()=>{
const items=m.links('a&http://evil.invalid/#x');
assert.equal(items.length,4);assert.deepEqual(items.map(x=>new URL(x.url).hostname),['music.163.com','y.qq.com','www.kugou.com','www.bing.com']);
assert.ok(items.every(x=>x.url.includes('a%26http%3A%2F%2Fevil.invalid%2F%23x')));assert.equal(m.links('','domestic').length,0);
assert.equal(m.sanitize({matches:[{id:'https://evil',title:'x'}],total:1,exactId:null}),null);
});
test('bridge + executor return sanitized local results; playback confirms exact selected track and does not retry',async()=>{
const owner={};let calls=0;let state={trackId:'',paused:true,playing:false};let bridge;
const exec=createExecutor({snapshot:()=>({...state}),operations:{'library-find':q=>m.find(library,q),'library-play':id=>{calls++;state={trackId:id,paused:false,playing:true};return true;}}});
bridge=createPlayerBridge({getOwner:()=>owner,send:(o,cmd)=>{exec.execute(cmd).then(r=>bridge.receive(o,r));return true;},makeId:(()=>{let n=0;return ()=>String(++n);})()});
const found=await bridge.run('library-find',m.parse('搜索歌曲：合成测试乙'));assert.equal(found.data.exactId,'local-three');assert.equal(calls,0);
assert.equal((await bridge.run('library-play',{id:'https://evil.invalid/song'})).status,'failed');assert.equal(calls,0);
assert.equal((await bridge.run('library-play',{id:found.data.exactId})).status,'completed');assert.equal(calls,1);
const stale=createExecutor({snapshot:()=>state,operations:{'library-play':()=>false}});
assert.equal((await stale.execute({id:'stale',action:'library-play',args:{id:'local-three'}})).ok,false);
const skipped=createExecutor({snapshot:()=>({trackId:'local-other',paused:false,playing:true}),operations:{'library-play':()=>true}});
assert.equal((await skipped.execute({id:'skip',action:'library-play',args:{id:'local-three'}})).ok,false);
});
test('catalog result allowlist rejects audio, unknown hosts, duplicates and disguised URLs',()=>{
const rows=[
{title:'网易云测试',url:'https://music.163.com/#/song?id=123'},
{title:'QQ测试',url:'https://y.qq.com/n/ryqq/songDetail/abc'},
{title:'酷狗测试',url:'https://www.kugou.com/song/#hash=abc'},
{title:'创作者',url:'https://example.bandcamp.com/track/test'},
{title:'重复',url:'https://example.bandcamp.com/track/test'},
{title:'音频',url:'https://www.kugou.com/song/test.mp3'},
{title:'伪造',url:'https://music.163.com.evil.invalid/song?id=123'},
{title:'未知',url:'https://example.invalid/download/test'},
{title:'凭据',url:'https://user:pass@y.qq.com/n/ryqq/songDetail/abc'}];
assert.deepEqual(m.pageResults(rows).map(r=>r.source),['网易云音乐','QQ 音乐','酷狗音乐','Bandcamp']);
assert.equal(m.pageResults(m.pageResults(rows)).length,4);
});

test('verified public catalog patterns include mobile NetEase, QQ v2 and Kugou mixsong/versioned pages',()=>{
const rows=[{title:'示例',url:'https://music.163.com/m/song?id=123'},{title:'示例',url:'https://y.qq.com/n/ryqq_v2/songDetail/test'},{title:'示例',url:'https://www.kugou.com/mixsong/test.html'},{title:'示例',url:'https://www.kugou.com/song-36/test.html'}];
assert.deepEqual(m.pageResults(rows).map(r=>r.source),['网易云音乐','QQ 音乐','酷狗音乐','酷狗音乐']);
assert.equal(m.catalogQueries('测试').length,4);
assert.deepEqual(m.weaveResults([{results:rows.slice(0,1)},{results:rows.slice(1,2)},{results:rows.slice(2)}]).map(r=>r.source),['网易云音乐','QQ 音乐','酷狗音乐','酷狗音乐']);
});

test('catalog diagnosis distinguishes disabled, failed, empty and matched without claiming playback',()=>{
 const disabled=m.discoveryOutcome(false,[{ok:true,results:[{title:'fixture',url:'https://music.163.com/song?id=123'}]}]);
 assert.equal(disabled.mode,'disabled');assert.equal(disabled.results.length,0);assert.match(m.discoveryMessage(disabled),/已关闭/);
 const timeout=m.discoveryOutcome(true,[{ok:false,reason:'timeout'},{ok:false,reason:'network'}]);
 assert.equal(timeout.mode,'unavailable');assert.match(m.discoveryMessage(timeout),/暂不可用/);
 const empty=m.discoveryOutcome(true,[{ok:false,reason:'empty'},{ok:false,reason:'timeout'}]);
 assert.equal(empty.mode,'empty');assert.equal(empty.responded,1);assert.equal(empty.failed,1);assert.match(m.discoveryMessage(empty),/没有匹配曲目.*部分搜索/);
 const match=m.discoveryOutcome(true,[{ok:true,results:[{title:'fixture',url:'https://music.163.com/song?id=123'}]},{ok:false,reason:'network'}]);
 assert.equal(match.mode,'matched');assert.equal(match.results.length,1);assert.equal(match.failed,1);assert.match(m.discoveryMessage(match),/暂无可直接在 Lumi 播放的在线音源/); assert.match(m.discoveryMessage(match,true),/网页结果并非播放音源/);
 const filtered=m.discoveryOutcome(true,[{ok:true,results:[{title:'fixture',url:'https://example.invalid/nope'}]}]);
 assert.equal(filtered.mode,'empty');assert.equal(filtered.results.length,0);
});
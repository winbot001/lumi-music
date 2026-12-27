'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const lyrics = require('../lib/lyrics-source');

const META_LINES = ['作词：方文山', '作曲：周杰伦', '编曲：钟兴民', '制作人：周杰伦'];
const PLAIN_TEXT = [
  '故事的小黄花',
  '从出生那年就飘着',
  '童年的荡秋千',
  '随记忆一直晃到现在',
].join('\n');

function jsonResponse(data, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => data };
}

function lrcTimes(text) {
  const re = /\[(\d{1,3}):(\d{2})(?:\.(\d{2}))?\]/g;
  const times = [];
  let match;
  while ((match = re.exec(text)) !== null) {
    times.push(Number(match[1]) * 60 + Number(match[2]) + Number(match[3] || 0) / 100);
  }
  return times;
}

test('歌词：LRCLIB 命中 syncedLyrics 直接采用，且带 UA、不再请求备源', async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    return jsonResponse({
      id: 1,
      trackName: '晴天',
      artistName: '周杰伦',
      duration: 269,
      syncedLyrics: '[00:12.00] 故事的小黄花\n[00:18.50] 从出生那年就飘着',
      plainLyrics: PLAIN_TEXT,
    });
  };

  const result = await lyrics.resolveLyrics({ title: '晴天', artist: '周杰伦', duration: 269, fetchImpl });

  assert.equal(result.ok, true);
  assert.equal(result.source, 'lrclib');
  assert.match(result.syncedLrc, /\[00:12\.00\] 故事的小黄花/);
  assert.match(result.syncedLrc, /\[00:18\.50\] 从出生那年就飘着/);
  assert.equal(calls.length, 1, '命中 syncedLyrics 后不应再请求 lyrics.ovh');
  assert.equal(calls[0].init.headers['User-Agent'], 'LumiMusic/2.0');
  assert.match(calls[0].url, /^https:\/\/lrclib\.net\/api\/get\?/);
  assert.match(calls[0].url, /track_name=%E6%99%B4%E5%A4%A9/);
  assert.match(calls[0].url, /duration=269/);
});

test('歌词：LRCLIB 只有 plainLyrics 时按字符权重合成单调递增时间轴', async () => {
  const fetchImpl = async () => jsonResponse({
    trackName: '晴天',
    artistName: '周杰伦',
    duration: 240,
    syncedLyrics: null,
    plainLyrics: `${META_LINES.join('\n')}\n\n${PLAIN_TEXT}\n\n未经许可不得翻唱`,
  });

  const result = await lyrics.resolveLyrics({
    title: '晴天',
    artist: '周杰伦',
    duration: 240,
    fetchImpl,
  });

  assert.equal(result.ok, true);
  assert.equal(result.source, 'lrclib');
  const lines = result.syncedLrc.split('\n');
  assert.equal(lines.length, 4, '作词/作曲/版权/空行都应被剥离');
  const times = lrcTimes(result.syncedLrc);
  assert.equal(times.length, 4);
  for (let i = 1; i < times.length; i += 1) assert.ok(times[i] > times[i - 1], '时间戳必须严格递增');
  assert.ok(times[0] >= 240 * 0.06 - 0.01);
  assert.ok(times[times.length - 1] <= 240 * 0.94 + 0.01);
});

test('歌词：LRCLIB 未命中时 lyrics.ovh 兜底并合成时间轴', async () => {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    if (url.startsWith('https://lrclib.net')) return jsonResponse({ error: 'Not Found' }, 404);
    return jsonResponse({ lyrics: PLAIN_TEXT });
  };

  const result = await lyrics.resolveLyrics({ title: '晴天', artist: '周杰伦', duration: 120, fetchImpl });

  assert.equal(result.ok, true);
  assert.equal(result.source, 'lyricsovh');
  assert.equal(calls.length, 2);
  assert.match(calls[1], /^https:\/\/api\.lyrics\.ovh\/v1\//);
  assert.equal(result.syncedLrc.split('\n').length, 4);
});

test('歌词：两源都失败 / 网络异常 / 超时都返回 none，绝不抛错', async () => {
  const fail = await lyrics.resolveLyrics({
    title: '晴天',
    artist: '周杰伦',
    duration: 200,
    fetchImpl: async () => jsonResponse({}, 500),
  });
  assert.deepEqual(fail, { ok: false, source: 'none', syncedLrc: '', reason: 'http' });

  const thrown = await lyrics.resolveLyrics({
    title: '晴天',
    artist: '周杰伦',
    fetchImpl: async () => {
      throw new Error('offline');
    },
  });
  assert.equal(thrown.ok, false);
  assert.equal(thrown.source, 'none');
  assert.equal(thrown.reason, 'network');

  const timeoutFetch = (url, init) => new Promise((resolve, reject) => {
    if (!init || !init.signal) return;
    init.signal.addEventListener('abort', () => {
      const err = new Error('aborted');
      err.name = 'AbortError';
      reject(err);
    }, { once: true });
  });
  const timedOut = await lyrics.resolveLyrics({
    title: '晴天',
    artist: '周杰伦',
    fetchImpl: timeoutFetch,
    timeoutMs: 20,
  });
  assert.equal(timedOut.ok, false);
  assert.equal(timedOut.source, 'none');
  assert.equal(timedOut.reason, 'timeout');
});

test('歌词：标题 / 歌手相似度校验拒绝明显不匹配的结果', () => {
  const query = { title: '晴天', artist: '周杰伦' };
  assert.equal(lyrics.pickBestCandidate([{ trackName: 'Night', artistName: 'Muse' }], query), null);
  assert.equal(
    lyrics.pickBestCandidate([{ trackName: '晴天', artistName: '蔡依林' }], query),
    null,
    '同名但歌手完全不同的版本也不能采用'
  );

  const hit = lyrics.pickBestCandidate([{ trackName: '晴天 (Live)', artistName: '周杰伦' }], query);
  assert.ok(hit);
  assert.equal(hit.titleScore, 1);

  assert.equal(lyrics.normalizeForMatch('晴天 (Live) [Remastered 2011] feat. 张三'), '晴天');
  assert.equal(lyrics.normalizeForMatch('Song - Remastered 2011'), 'song');
  assert.equal(lyrics.normalizeForMatch('  Hello, World!  '), 'helloworld');
});

test('歌词：formatLrcTime 输出标准 mm:ss.xx，负数安全归零', () => {
  assert.equal(lyrics.formatLrcTime(0), '[00:00.00]');
  assert.equal(lyrics.formatLrcTime(65.239), '[01:05.24]');
  assert.equal(lyrics.formatLrcTime(600), '[10:00.00]');
  assert.equal(lyrics.formatLrcTime(-3), '[00:00.00]');
  assert.equal(lyrics.formatLrcTime('nope'), '[00:00.00]');
});

test('歌词：buildLrcFromPlain 行数、单调性、覆盖区间与超短时长都安全', () => {
  const built = lyrics.buildLrcFromPlain({ text: `${META_LINES.join('\n')}\n${PLAIN_TEXT}`, durationSec: 200 });
  const lines = built.split('\n');
  assert.equal(lines.length, 4);
  assert.deepEqual(lines.map((line) => line.replace(/^\[[^\]]+\]\s*/, '')), PLAIN_TEXT.split('\n'));

  const times = lrcTimes(built);
  for (let i = 1; i < times.length; i += 1) assert.ok(times[i] > times[i - 1]);
  assert.ok(times[0] >= 200 * 0.06 - 0.01 && times[0] < 200 * 0.1);
  assert.ok(times[times.length - 1] <= 200 * 0.94 + 0.01);

  // 字符越多的行停留越久：第二行（8 字）的间隔应大于第一行（6 字）。
  const gapAfterFirst = times[1] - times[0];
  const gapAfterSecond = times[2] - times[1];
  assert.ok(gapAfterSecond > gapAfterFirst);

  // 超短时长：20 行也要严格递增，不出现 NaN / 重复时间戳。
  const tiny = lyrics.buildLrcFromPlain({ text: Array.from({ length: 20 }, (_, i) => `第${i}行`).join('\n'), durationSec: 1 });
  const tinyTimes = lrcTimes(tiny);
  assert.equal(tinyTimes.length, 20);
  for (let i = 1; i < tinyTimes.length; i += 1) assert.ok(tinyTimes[i] > tinyTimes[i - 1]);

  assert.equal(lyrics.buildLrcFromPlain({ text: '作词：某人\n\n未经许可', durationSec: 60 }), '');
});

test('歌词：extractLrc 从大模型输出里剥离代码围栏与解释文字', () => {
  const raw = [
    '好的，以下是歌词：',
    '```lrc',
    '[00:01] 第一句',
    '[00:12.5] 第二句',
    '```',
    '希望你喜欢。',
  ].join('\n');
  const cleaned = lyrics.extractLrc(raw);
  assert.equal(cleaned, '[00:01.00] 第一句\n[00:12.50] 第二句');
});

test('歌词缓存：写入 / 命中 / 新实例读回 / 损坏文件自动重建', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumi-lyrics-cache-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const filePath = path.join(dir, 'lyrics-cache.json');
  const query = { title: '晴天', artist: '周杰伦', duration: 269 };

  const empty = new lyrics.LyricsCache({ filePath });
  assert.equal(empty.get(query), null);
  assert.equal(empty.size, 0);

  const written = empty.set(query, { source: 'lrclib', lrc: '[00:01.00] hi', at: 1 });
  assert.equal(written.source, 'lrclib');
  assert.equal(empty.get(query).lrc, '[00:01.00] hi');

  const reopened = new lyrics.LyricsCache({ filePath });
  assert.deepEqual(reopened.get(query), empty.get(query));
  assert.equal(lyrics.cacheKey({ title: '晴天 (Live)', artist: '周杰伦', duration: 269 }), lyrics.cacheKey(query));

  fs.writeFileSync(filePath, '{broken json', 'utf8');
  const rebuilt = new lyrics.LyricsCache({ filePath });
  assert.equal(rebuilt.size, 0);
  assert.doesNotThrow(() => JSON.parse(fs.readFileSync(filePath, 'utf8')));

  // duration 参与键：同歌不同时长会分开缓存。
  rebuilt.set({ ...query, duration: 180 }, { source: 'lyricsovh', lrc: '[00:02.00] other' });
  assert.equal(rebuilt.get(query), null);
  assert.equal(rebuilt.get({ ...query, duration: 180 }).source, 'lyricsovh');
});

test('歌词缓存：超过 500 条按 at 淘汰最旧', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumi-lyrics-cache-max-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const filePath = path.join(dir, 'lyrics-cache.json');
  assert.equal(lyrics.CACHE_MAX_ENTRIES, 500);

  let clock = 1000;
  const cache = new lyrics.LyricsCache({ filePath, now: () => (clock += 1) });
  for (let i = 0; i < 501; i += 1) {
    cache.set({ title: `Track ${i}`, artist: 'Artist', duration: 200 }, { source: 'lrclib', lrc: `[00:01.00] ${i}` });
  }
  assert.equal(cache.size, 500);
  assert.equal(cache.get({ title: 'Track 0', artist: 'Artist', duration: 200 }), null, '最旧的一条应被淘汰');
  assert.ok(cache.get({ title: 'Track 500', artist: 'Artist', duration: 200 }), '最新的一条必须保留');

  const reopened = new lyrics.LyricsCache({ filePath });
  assert.equal(reopened.size, 500);
});
test('legacy AI-cache provenance is never usable; reading leaves disk entries untouched',t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'lumi-lyric-provenance-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const filePath=path.join(dir,'lyrics-cache.json');
  const ai={title:'Fixture A',artist:'Fixture Artist',duration:30},valid={title:'Fixture B',artist:'Fixture Artist',duration:30};
  const data={
    [lyrics.cacheKey(ai)]:{source:'ai',lrc:'[00:01.00] synthetic legacy marker',at:1},
    [lyrics.cacheKey(valid)]:{source:'lrclib',lrc:'[00:02.00] synthetic sourced marker',at:2}
  };
  fs.writeFileSync(filePath,JSON.stringify(data));
  const cache=new lyrics.LyricsCache({filePath});
  assert.equal(cache.get(ai),null);
  assert.equal(cache.get(valid).source,'lrclib');
  assert.equal(cache.set(ai,{source:'ai',lrc:'[00:01.00] synthetic generated marker'}),null);
  assert.deepEqual(JSON.parse(fs.readFileSync(filePath,'utf8')),data);
  cache.set(ai,{source:'lrclib',lrc:'[00:03.00] synthetic replacement marker'});
  assert.equal(cache.get(ai).source,'lrclib');
  assert.equal(cache.get(valid).lrc,data[lyrics.cacheKey(valid)].lrc);
});

test('actual renderer ignores generated lyrics/cache, prefers matching sidecar and suppresses delayed responses',async()=>{
  const vm=require('node:vm'),playerUi=require('../renderer/player-ui-logic.js');
  const source=fs.readFileSync(path.join(__dirname,'../renderer/app.js'),'utf8');
  const slice=(start,end)=>{const a=source.indexOf(start),b=source.indexOf(end,a+start.length);assert.ok(a>=0&&b>a,start);return source.slice(a,b);};
  const A={id:'a',title:'Fixture A',artist:'Fixture Artist',kind:'local',path:'fixture-a.wav',duration:30};
  const B={id:'b',title:'Fixture B',artist:'Fixture Artist',kind:'local',path:'fixture-b.wav',duration:30};
  const state={systemSettings:{lyricsAutoFetch:true,lyricsAiGenerate:true}};
  const calls=[],badges=[{dataset:{},textContent:'',hidden:true}];
  let localText='',fetch=async()=>({ok:false}),modelCalls=0;
  const ctx=vm.createContext({state,playerUi,audio:{currentTime:0},$$:()=>badges,renderLyrics(){},
    window:{lumi:{readLyrics:async()=>localText,lyricsFetch:async q=>{calls.push(q.title);return fetch(q);},lyricsAiGenerate:async()=>{modelCalls++;throw Error('retired route invoked');}}}});
  vm.runInContext(slice('const lyricsCache = new Map();','// --------------------------------------------------------------- Phase 7 · 桌面歌词推送')+
    slice('function parseLrc(raw) {','function buildFallbackLyrics(t) {')+
    slice('async function loadTrackLyrics(t) {','function renderNowPlaying() {')+
    '\nfunction buildFallbackLyrics(t){return playerUi.buildFallbackLyrics(t);}',ctx);
  const run=code=>vm.runInContext(code,ctx);
  const load=t=>{ctx.track=t;return run('loadTrackLyrics(track)');};
  const status=()=>run('({source:lyricsState.source,trackId:lyricsState.trackId,synced:lyricsState.synced,text:lyricsState.lines.map(x=>x.text).join(" ")})');
  const seed=(id,kind)=>{ctx.id=id;ctx.kind=kind;run('lyricsCache.set(id,{source:kind,synced:true,lines:[{time:1,text:"legacy synthetic marker"}]})');};
  seed('a','ai');localText='[00:01.00] synthetic sidecar marker';await load(A);
  assert.equal(status().source,'local');assert.match(status().text,/sidecar/);assert.deepEqual(calls,[]);
  seed('a','ai');localText='';fetch=async()=>({ok:true,source:'ai',syncedLrc:'[00:01.00] synthetic generated marker'});
  await load(A);assert.equal(status().synced,false);assert.equal(status().source,'');assert.doesNotMatch(status().text,/generated|legacy/);
  seed('a','network');state.systemSettings.lyricsAutoFetch=false;await load(A);
  assert.equal(status().source,'');assert.equal(status().synced,false);assert.equal(calls.length,1);
  state.systemSettings.lyricsAutoFetch=true;fetch=async()=>({ok:true,source:'lrclib',syncedLrc:'[00:02.00] synthetic network marker'});
  run('lyricsCache.delete("a")');await load(A);assert.equal(status().source,'network');assert.match(status().text,/network marker/);
  run('lyricsCache.delete("a")');let release;fetch=()=>new Promise(resolve=>{release=resolve;});
  const pending=load(A);await new Promise(resolve=>setImmediate(resolve));assert.equal(typeof release,'function');
  localText='[00:03.00] synthetic B marker';await load(B);
  release({ok:true,source:'lrclib',syncedLrc:'[00:05.00] stale A marker'});await pending;
  assert.equal(status().trackId,'b');assert.equal(status().source,'local');assert.match(status().text,/B marker/);
  localText='';let release2;fetch=()=>new Promise(resolve=>{release2=resolve;});
  const pending2=load(A);await new Promise(resolve=>setImmediate(resolve));
  state.systemSettings.lyricsAutoFetch=false;await load(A);
  release2({ok:true,source:'lrclib',syncedLrc:'[00:05.00] stale after disable'});await pending2;
  assert.equal(status().synced,false);assert.equal(status().source,'');assert.doesNotMatch(status().text,/stale/);
  assert.equal(modelCalls,0);
});

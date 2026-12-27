'use strict';

/* ---------------------------------------------------------------
   Phase 9 · 窄屏 / 播放页 UI 纯逻辑单测

   覆盖三块可测契约（不启动 Electron、不建 DOM）：
   1. buildFallbackLyrics：没有 LRC 时只给两行低调解说占位（歌名 / 歌手由右列常驻块负责）；
   2. computeLyricsShift：同步歌词向上滚动的位移只算不画，永远 <= 0 且夹在首尾内；
   3. matchFrequentTracks：常听 Top 列表按歌名/歌手匹配本地曲库、去重、保留红心。
--------------------------------------------------------------- */

const test = require('node:test');
const assert = require('node:assert/strict');

const ui = require('../renderer/player-ui-logic.js');

// ---------------------------------------------------------------- 1. 歌词回退

test('fallback lyrics: 未播放时只给两条引导行', () => {
  const lines = ui.buildFallbackLyrics(null);
  assert.equal(lines.length, 2);
  assert.equal(lines[0].text, '选择一首歌曲开始聆听');
  assert.equal(lines[0].time, null);
  assert.equal(lines[0].muted, false);
  assert.equal(lines[1].muted, true);
});

test('fallback lyrics: 无 LRC 时只给两行占位，不再重复歌名 / 歌手', () => {
  const track = {
    id: 't1',
    title: '夜航星',
    artist: '不才',
    album: '夜航星专辑',
    duration: 245,
    kind: 'local',
    path: 'D:/music/yehangxing.mp3',
  };
  const lines = ui.buildFallbackLyrics(track);
  assert.equal(lines.length, 2, '歌词区给两行低调解说占位');
  assert.deepEqual(lines, [
    { time: null, text: '暂时没有同步歌词', muted: true },
    { time: null, text: '可换一首歌，或稍后重放再试', muted: true },
  ]);

  const joined = lines.map((line) => line.text).join(' | ');
  // 歌名 / 歌手由右列常驻信息块负责，歌词区不能再出现同一行。
  assert.doesNotMatch(joined, /夜航星|不才/, '歌词区不再重复歌名与歌手');
  assert.doesNotMatch(joined, /MP3|本地音频|AAC|FLAC/i, '不能再出现音频格式胶囊');
  assert.doesNotMatch(joined, /夜航星专辑/, '不能再出现专辑名');
  assert.doesNotMatch(joined, /\d+:\d{2}/, '不能再出现时长');
});

test('fallback lyrics: 缺歌名 / 歌手时同样只给占位', () => {
  const lines = ui.buildFallbackLyrics({ id: 'x' });
  assert.deepEqual(lines, [
    { time: null, text: '暂时没有同步歌词', muted: true },
    { time: null, text: '可换一首歌，或稍后重放再试', muted: true },
  ]);
});

test('fallback lyrics: 非法入参也稳定返回两条引导行', () => {
  for (const bad of [undefined, 'track', 42, []]) {
    const lines = ui.buildFallbackLyrics(bad);
    assert.equal(lines.length, 2);
    assert.equal(lines[0].muted, false);
    assert.equal(lines[1].muted, true);
  }
});

test('fallback lyrics: demoLyrics 保持原样且全部高亮', () => {
  const lines = ui.buildFallbackLyrics({ title: 'demo', demoLyrics: ['第一句', '第二句'] });
  assert.deepEqual(lines, [
    { time: null, text: '第一句', muted: false },
    { time: null, text: '第二句', muted: false },
  ]);
});

// ---------------------------------------------------------------- 2. 同步歌词滚动

function uniformMetrics(count, height = 20, start = 0) {
  return Array.from({ length: count }, (_, i) => ({ top: start + i * height, height }));
}

test('lyrics shift: 没有几何数据或视口为 0 时位移为 0', () => {
  assert.equal(ui.computeLyricsShift({}), 0);
  assert.equal(ui.computeLyricsShift({ metrics: [], viewportHeight: 150 }), 0);
  assert.equal(ui.computeLyricsShift({ metrics: uniformMetrics(8), viewportHeight: 0 }), 0);
  assert.equal(ui.computeLyricsShift(null), 0);
});

test('lyrics shift: 首行不向上滚，位移恒为 0', () => {
  const shift = ui.computeLyricsShift({ metrics: uniformMetrics(20), viewportHeight: 150, activeIdx: 0 });
  assert.equal(shift, 0);
});

test('lyrics shift: 位移永远 <= 0（只向上，不把歌词往下推）', () => {
  const metrics = uniformMetrics(30);
  for (let idx = 0; idx < 30; idx++) {
    const shift = ui.computeLyricsShift({ metrics, viewportHeight: 150, activeIdx: idx });
    assert.ok(shift <= 0, `activeIdx=${idx} 的位移 ${shift} 不应为正`);
  }
});

test('lyrics shift: 随行号递增单调向上（非严格递减）', () => {
  const metrics = uniformMetrics(40);
  let previous = 0;
  for (let idx = 0; idx < 40; idx++) {
    const shift = ui.computeLyricsShift({ metrics, viewportHeight: 160, activeIdx: idx });
    assert.ok(shift <= previous, `activeIdx=${idx}: ${shift} 应 <= 上一行 ${previous}`);
    previous = shift;
  }
  assert.ok(previous < 0, '滚到最后应该确实产生向上位移');
});

test('lyrics shift: 当前行正好停在 42% 的视觉焦点位', () => {
  const metrics = uniformMetrics(20);
  const viewportHeight = 150;
  const ratio = ui.LYRICS_FOCUS_RATIO;
  const activeIdx = 12;
  const shift = ui.computeLyricsShift({ metrics, viewportHeight, activeIdx });
  const center = metrics[activeIdx].top + metrics[activeIdx].height / 2;
  assert.ok(Math.abs(shift + center - viewportHeight * ratio) < 0.01);
});

test('lyrics shift: 内容不足一屏时不滚动', () => {
  const metrics = uniformMetrics(3, 20);
  for (let idx = 0; idx < 3; idx++) {
    assert.equal(ui.computeLyricsShift({ metrics, viewportHeight: 200, activeIdx: idx }), 0);
  }
});

test('lyrics shift: 末尾不会滚过头（夹在轨道 + 尾部留白内）', () => {
  const metrics = uniformMetrics(12);
  const viewportHeight = 150;
  const contentHeight = metrics[11].top + metrics[11].height;
  const minShift = Math.min(0, viewportHeight - (contentHeight + viewportHeight * (1 - ui.LYRICS_FOCUS_RATIO)));
  const shift = ui.computeLyricsShift({ metrics, viewportHeight, activeIdx: 11 });
  assert.ok(shift >= minShift - 0.01, `${shift} 不应小于下限 ${minShift}`);
  assert.ok(shift <= 0);
});

test('lyrics shift: 越界的 activeIdx 会被夹回合法范围', () => {
  const metrics = uniformMetrics(10);
  const last = ui.computeLyricsShift({ metrics, viewportHeight: 150, activeIdx: 9 });
  assert.equal(ui.computeLyricsShift({ metrics, viewportHeight: 150, activeIdx: 99 }), last);
  assert.equal(ui.computeLyricsShift({ metrics, viewportHeight: 150, activeIdx: -5 }), 0);
});

test('lyrics shift: 焦点位越高，同一行需要上移得越多', () => {
  const metrics = uniformMetrics(20);
  const low = ui.computeLyricsShift({ metrics, viewportHeight: 150, activeIdx: 10, focusRatio: 0.3 });
  const high = ui.computeLyricsShift({ metrics, viewportHeight: 150, activeIdx: 10, focusRatio: 0.7 });
  assert.ok(low < high, '焦点位在 30% 时需要比 70% 上移更多（位移更负）');
});

test('lyrics shift: 滚动过渡只用 compositor 属性与柔和贝塞尔', () => {
  assert.match(ui.LYRICS_SCROLL_TRANSITION, /transform 0\.42s cubic-bezier\(0\.22, 0\.8, 0\.36, 1\)/);
});

// ---------------------------------------------------------------- 3. 常听曲目匹配

const LIBRARY = [
  { id: 'a', title: '夜航星', artist: '不才' },
  { id: 'b', title: '海底', artist: '一支榴莲' },
  { id: 'c', title: '漠河舞厅', artist: '柳爽' },
  { id: 'd', title: '平凡之路', artist: '朴树' },
];

test('frequent tracks: 按播放次数降序匹配本地曲库', () => {
  const result = ui.matchFrequentTracks({
    topTracks: [
      { name: '海底', artist: '一支榴莲', count: 4 },
      { name: '夜航星', artist: '不才', count: 11 },
      { name: '漠河舞厅', artist: '柳爽', count: 7 },
    ],
    library: LIBRARY,
    liked: {},
  });
  assert.deepEqual(result.map((item) => item.track.id), ['a', 'c', 'b']);
  assert.deepEqual(result.map((item) => item.count), [11, 7, 4]);
  assert.deepEqual(result.map((item) => item.title), ['夜航星', '漠河舞厅', '海底']);
});

test('frequent tracks: 曲库里没有的歌名直接跳过', () => {
  const result = ui.matchFrequentTracks({
    topTracks: [
      { name: '不存在的歌', artist: '某人', count: 99 },
      { name: '平凡之路', artist: '朴树', count: 1 },
    ],
    library: LIBRARY,
    liked: {},
  });
  assert.equal(result.length, 1);
  assert.equal(result[0].track.id, 'd');
});

test('frequent tracks: 歌手对不上时不匹配', () => {
  const result = ui.matchFrequentTracks({
    topTracks: [{ name: '夜航星', artist: '别人翻唱', count: 9 }],
    library: LIBRARY,
    liked: {},
  });
  assert.equal(result.length, 0);
});

test('frequent tracks: 任一侧缺歌手时只按歌名匹配', () => {
  const noArtistTop = ui.matchFrequentTracks({
    topTracks: [{ name: '夜航星', count: 3 }],
    library: LIBRARY,
    liked: {},
  });
  assert.equal(noArtistTop.length, 1);
  const libraryNoArtist = ui.matchFrequentTracks({
    topTracks: [{ name: '夜航星', artist: '不才', count: 3 }],
    library: [{ id: 'z', title: '夜航星' }],
    liked: {},
  });
  assert.equal(libraryNoArtist.length, 1);
  assert.equal(libraryNoArtist[0].track.id, 'z');
});

test('frequent tracks: 重复的常听记录只出现一次（按名字去重）', () => {
  const result = ui.matchFrequentTracks({
    topTracks: [
      { name: '夜航星', artist: '不才', count: 11 },
      { name: '夜航星', artist: '不才', count: 11 },
      { name: '夜航星', artist: '不才', count: 3 },
    ],
    library: LIBRARY,
    liked: {},
  });
  assert.equal(result.length, 1);
  assert.equal(result[0].count, 11);
});

test('frequent tracks: 曲库重复歌曲也去重', () => {
  const result = ui.matchFrequentTracks({
    topTracks: [{ name: '夜航星', artist: '不才', count: 5 }],
    library: [
      { id: 'a', title: '夜航星', artist: '不才' },
      { id: 'a2', title: '夜航星', artist: '不才' },
    ],
    liked: {},
  });
  assert.equal(result.length, 1);
  assert.equal(result[0].track.id, 'a');
});

test('frequent tracks: 保留红心状态', () => {
  const result = ui.matchFrequentTracks({
    topTracks: [
      { name: '夜航星', artist: '不才', count: 8 },
      { name: '海底', artist: '一支榴莲', count: 2 },
    ],
    library: LIBRARY,
    liked: { b: true },
  });
  assert.equal(result[0].liked, false);
  assert.equal(result[1].liked, true);
});

test('frequent tracks: 最多 10 条，limit 可覆盖', () => {
  const library = Array.from({ length: 14 }, (_, i) => ({ id: 't' + i, title: '歌' + i, artist: '歌手' }));
  const topTracks = library.map((t, i) => ({ name: t.title, artist: t.artist, count: i + 1 }));
  const all = ui.matchFrequentTracks({ topTracks, library, liked: {} });
  assert.equal(all.length, ui.FREQUENT_TRACK_LIMIT);
  assert.equal(all.length, 10);
  const two = ui.matchFrequentTracks({ topTracks, library, liked: {}, limit: 2 });
  assert.equal(two.length, 2);
  // limit 最大的是播放次数最高的两首
  assert.deepEqual(two.map((item) => item.track.id), ['t13', 't12']);
});

test('frequent tracks: 歌名匹配忽略大小写、空白与音频扩展名', () => {
  const result = ui.matchFrequentTracks({
    topTracks: [{ name: '  YEHANGXING.MP3 ', artist: ' 不才 ', count: 6 }],
    library: [{ id: 'k', title: 'yehangxing', artist: '不才' }],
    liked: {},
  });
  assert.equal(result.length, 1);
  assert.equal(result[0].track.id, 'k');
});

test('frequent tracks: 次数为 0 或非法的记录被忽略', () => {
  const result = ui.matchFrequentTracks({
    topTracks: [
      { name: '夜航星', artist: '不才', count: 0 },
      { name: '海底', artist: '一支榴莲', count: 'abc' },
      { name: '', artist: '不才', count: 5 },
      { name: '平凡之路', artist: '朴树', count: 2 },
    ],
    library: LIBRARY,
    liked: {},
  });
  assert.deepEqual(result.map((item) => item.track.id), ['d']);
});

test('frequent tracks: 空数据 / 缺字段都安全返回空数组', () => {
  assert.deepEqual(ui.matchFrequentTracks({}), []);
  assert.deepEqual(ui.matchFrequentTracks(null), []);
  assert.deepEqual(ui.matchFrequentTracks({ topTracks: [], library: [] }), []);
  assert.deepEqual(ui.matchFrequentTracks({ topTracks: [null, 3, 'x'], library: LIBRARY }), []);
  assert.deepEqual(ui.matchFrequentTracks({ topTracks: [{ name: '夜航星', count: 2 }], library: [null, {}] }), []);
});

test('旧曲库兼容缺标题与重复项，保留路径和其他元数据', () => {
  const local = { id: 'a', path: 'C:\\Fixtures\\sample.ext', album: 12, duration: 60 };
  const result = ui.validTracks([null, {}, local, { ...local, title: '重复' }]);
  assert.deepEqual(result, [{ ...local, title: 'sample.ext', album: '12', artist: '' }]);
  assert.equal(local.title, undefined);
});

test('导入返回后再次核对路径和 id，过滤跨批及本批重复', () => {
  const existing = [{ id: 'a', path: 'D:\\Demo\\One.ext' }];
  const fresh = { id: 'b', path: 'D:/Demo/Two.ext' };
  const result = ui.newLocalTracks(existing, [
    { id: 'x', path: 'd:/demo/./temp/../ONE.ext' },
    { id: 'a', path: 'D:/Demo/Other.ext' },
    fresh,
    { id: 'y', path: 'd:\\demo\\two.ext' },
  ]);
  assert.deepEqual(result, [fresh]);
});

test('恢复队列兼容缺失字段、显式空、混排与旧 id，清理失效项', () => {
  const a = { id: 'a', path: 'D:/Demo/a', stream: 'mock:a' };
  const b = { id: 'b', path: 'D:/Demo/b', stream: 'mock:b' };
  const web = { id: 'web', kind: 'online', title: '样例', stream: 'mock:web' };
  const library = [a, { id: 'bad', stream: '' }, b];
  assert.deepEqual(ui.restoreQueue(library), [a, b]);
  assert.deepEqual(ui.restoreQueue(library, []), []);
  const queue = ui.restoreQueue(library, [
    { id: 'old', path: 'd:\\DEMO\\B', stream: 'stale' },
    null, web, 'a', 'b', { id: 'bad' }, { id: 'removed', stream: 'mock:gone' },
    { id: 'lost', kind: 'online' },
  ]);
  assert.deepEqual(queue.map((track) => track.id), ['b', 'web', 'a']);
  assert.equal(queue[0], b);
});

test('排在当前之后会移动已有项，无当前时插到队首', () => {
  const [a, b, c, d] = LIBRARY;
  assert.deepEqual(ui.queueNext([a, b, c], b, a), [b, a, c]);
  assert.deepEqual(ui.queueNext([a, b, c], b, d), [a, b, d, c]);
  assert.deepEqual(ui.queueNext([a, b], null, b), [b, a]);
  assert.deepEqual(ui.queueNext([a, b], b, b), [a, b]);
});


test('metadata search matches all spaced terms across artist/title/album and keeps separate recording variants', () => {
  const tracks = [
    {id:'studio', title:'挪威的森林', artist:'伍佰', album:'爱情的尽头'},
    {id:'live', title:'挪威的森林 (Live)', artist:'伍佰', album:'现场专辑'},
    {id:'other-title', title:'别的歌', artist:'伍佰', album:'另一张专辑'},
    {id:'other-artist', title:'挪威的森林', artist:'其他歌手', album:'翻唱专辑'},
    {id:'english', title:'A Little Story', artist:'Example Artist', album:'Example Album'},
    {id:'missing'}
  ];
  const find = query => tracks.filter(ui.createTrackSearchPredicate(query)).map(t => t.id);
  const cases = [
    ['伍佰 挪威的森林',['studio','live']],
    ['挪威的森林 伍佰',['studio','live']],
    ['伍佰　挪威的森林',['studio','live']],
    ['  伍佰  挪威的森林  ',['studio','live']],
    ['伍佰 挪威的森林 live',['live']],
    ['伍佰 挪威的森林 爱情的尽头',['studio']],
    ['挪威的森林',['studio','live','other-artist']],
    ['伍佰',['studio','live','other-title']],
    ['爱情的尽头',['studio']],
    ['LITTLE STORY',['english']],
    ['example  story',['english']],
    ['伍佰 挪威的森林 无匹配',[]],
    ['　',tracks.map(t=>t.id)]
  ];
  for (const [query,expected] of cases) assert.deepEqual(find(query),expected,query);
});

test('library and Ctrl+K find the local song by combined metadata, remain passive until explicit selection and preserve IME Enter',()=>{
  const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
  const source=fs.readFileSync(path.join(__dirname,'../renderer/app.js'),'utf8');
  const segment=(start,end)=>{
    const from=source.indexOf(start),to=source.indexOf(end,from+start.length);
    assert.ok(from>=0&&to>from,start);
    return source.slice(from,to);
  };
  const studio={id:'studio',title:'挪威的森林',artist:'伍佰',album:'爱情的尽头',kind:'local'};
  const live={id:'live',title:'挪威的森林 (Live)',artist:'伍佰',album:'现场专辑',kind:'local'};
  const distractor={id:'other',title:'挪威的森林',artist:'其他歌手',kind:'local'};
  const fields={'#libSearch':{value:'',matches:()=>false},'#cmdInput':{value:'',matches:()=>false},'#onlineSearch':{value:''}};
  const calls=[],libVirtual={items:[]};
  const state={library:[studio,live,distractor],onlineItems:[],cmdOpen:true,cmdIdx:0};
  let keydown;
  const ctx=vm.createContext({playerUi:ui,state,libVirtual,CURATED_SKINS:[],
    $:selector=>fields[selector],confirmModal:{open:false},phase7:{barOpen:false},activePanel:null,
    currentCmds:[],closeCmdPalette:()=>{},switchTab:tab=>calls.push(['tab',tab]),
    doSearch:()=>calls.push(['search']),playTrack:(track,queue)=>calls.push(['play',track.id,Array.from(queue,t=>t.id)]),
    window:{addEventListener:(type,fn)=>{if(type==='keydown')keydown=fn;}}
  });
  vm.runInContext(segment('function filteredLibrary()','// --------------------------------------------------------------- playback')+
    segment('function buildCommands(query)','function renderCmdList()')+
    segment("window.addEventListener('keydown', (event) => {",'// --------------------------------------------------------------- library import & actions')+
    segment("$('#libSearch').onkeydown = (event) => {","$('#clearFilter').onclick"),ctx);
  function build(query) {
    fields['#libSearch'].value=fields['#cmdInput'].value=query;
    libVirtual.items=vm.runInContext('filteredLibrary()',ctx);
    ctx.currentCmds=vm.runInContext('buildCommands($("#cmdInput").value)',ctx);
    return {rows:Array.from(libVirtual.items,t=>t.id),local:Array.from(ctx.currentCmds.filter(c=>c.hint==='曲库'),c=>c.label)};
  }
  for (const q of ['伍佰 挪威的森林','挪威的森林 伍佰','伍佰　挪威的森林']) {
    const found=build(q);
    assert.deepEqual(found.rows,['studio','live'],q);
    assert.equal(found.local.length,2);
    assert.match(found.local[0],/挪威的森林 — 伍佰/);
    assert.equal(ctx.currentCmds[0].hint,'曲库');
    assert.match(ctx.currentCmds.at(-1).label,/在线搜索/);
  }
  assert.deepEqual(build('伍佰 挪威的森林 live').rows,['live']);
  assert.deepEqual(build('没有匹配的查询').rows,[]);
  assert.equal(ctx.currentCmds.length,1);
  assert.match(ctx.currentCmds[0].label,/在线搜索/);
  build('伍佰 挪威的森林');
  assert.deepEqual(calls,[]);
  const trigger=(handler,target,extra={})=>handler({key:'Enter',target,preventDefault(){},...extra});
  for (const extra of [{isComposing:true},{keyCode:229}]) {
    trigger(fields['#libSearch'].onkeydown,fields['#libSearch'],extra);
    trigger(keydown,fields['#cmdInput'],extra);
  }
  assert.deepEqual(calls,[]);
  trigger(fields['#libSearch'].onkeydown,fields['#libSearch']);
  trigger(keydown,fields['#cmdInput']);
  assert.deepEqual(calls,[['play','studio',['studio','live']],['play','studio',['studio','live','other']]]);
});


test('listening progress credits only complete same-track intervals, not timer boundaries, stalls, seek jumps or failures',()=>{
  const p=ui.createListenProgress();
  const A={id:'a',title:'A',artist:'Artist A'}, B={id:'b',title:'B',artist:'Artist B'};
  let now=0,epoch=1,position=0,track=A,active=true;
  const results=[];
  const sample=()=>{const r=p.sample({track,epoch,now,position,active,rate:1});if(r)results.push(r);};
  const advance=(duration,movement=duration)=>{for(let i=0;i<duration;i++){now+=1000;position+=movement/duration;sample();}};
  sample();advance(29);track=B;epoch++;position=0;sample();advance(2);
  assert.deepEqual(results,[]);
  active=false;sample();advance(60,0);assert.deepEqual(results,[]);
  active=true;sample();advance(60,0);assert.deepEqual(results,[]);
  // Skip after a failed source; neither B's stalled time nor A's partial unit is transferred.
  p.resetBaseline();track={id:'c',title:'C',artist:'Artist C'};epoch++;position=0;sample();
  advance(90);assert.equal(results.length,3);assert.ok(results.every(r=>r.title==='C'&&r.seconds===30));
  // Seeking ahead and back is not listening; resume measures only newly heard time.
  p.resetBaseline();position=500;sample();advance(10);
  p.resetBaseline();position=0;sample();advance(19);
  assert.equal(results.length,3);advance(1);assert.equal(results.length,4);
  // Even missing media events cannot turn a large discontinuity into 30 seconds.
  now+=1000;position+=100;sample();advance(29);assert.equal(results.length,4);
  advance(1);assert.equal(results.length,5);
  // Short, genuinely listened parts of A may accumulate only to A.
  track=A;epoch++;position=0;sample();advance(1);assert.equal(results.at(-1).title,'A');
  p.clear();sample();advance(29);assert.equal(results.length,6);
  advance(1);assert.equal(results.length,7);assert.equal(results.at(-1).title,'A');
});

test('actual renderer listening handlers use observed media time, reset discontinuities and send only 30-second units',()=>{
  const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
  const source=fs.readFileSync(path.join(__dirname,'../renderer/app.js'),'utf8');
  const from=source.indexOf('const memoryListenProgress = '),to=source.indexOf('bindMemoryPanel();',from);
  assert.ok(from>=0&&to>from);
  const handlers=new Map(),records=[];let now=0;
  const A={id:'a',title:'A',artist:'Artist A'},B={id:'b',title:'B',artist:'Artist B'};
  const state={current:A,playing:true};
  const audio={paused:false,seeking:false,ended:false,error:null,readyState:4,currentTime:0,playbackRate:1,addEventListener:(event,fn)=>{const a=handlers.get(event)||[];a.push(fn);handlers.set(event,a);}};
  const ctx=vm.createContext({audio,state,mediaEpoch:1,playerUi:ui,performance:{now:()=>now},window:{lumi:{memoryRecord:r=>{records.push(r);}}}});
  vm.runInContext(source.slice(from,to)+'\nstartMemoryListenReporting();',ctx);
  const fire=event=>{for(const f of handlers.get(event)||[])f();};
  const advance=(seconds,moving=true)=>{for(let i=0;i<seconds;i++){now+=1000;if(moving)audio.currentTime++;fire('timeupdate');}};
  fire('playing');advance(29);state.current=B;ctx.mediaEpoch++;audio.currentTime=0;fire('playing');advance(2);
  audio.paused=true;fire('pause');advance(30,false);assert.deepEqual(records,[]);
  audio.paused=false;fire('playing');advance(60,false);assert.deepEqual(records,[]);
  audio.seeking=true;fire('seeking');audio.currentTime=100;fire('timeupdate');audio.seeking=false;fire('seeked');
  advance(28);assert.deepEqual(records,[{kind:'listen',seconds:30,title:'B',artist:'Artist B'}]);
  audio.error={code:3};fire('error');advance(60,false);assert.equal(records.length,1);
  // New track can only get its own verified movement.
  state.current={id:'c',title:'C'};ctx.mediaEpoch++;audio.currentTime=0;audio.error=null;fire('playing');advance(90);
  assert.equal(records.length,4);assert.ok(records.slice(1).every(r=>r.title==='C'&&r.seconds===30));
});


test('restart preserves saved zero under mute; the first relative volume step is five points, not a jump',()=>{
  const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
  const source=fs.readFileSync(path.join(__dirname,'../renderer/app.js'),'utf8');
  const segment=(start,end)=>{const a=source.indexOf(start),b=source.indexOf(end,a+start.length);assert.ok(a>=0&&b>a,start);return source.slice(a,b);};
  const boot=segment('    state.volume = Number.isFinite(saved.volume)','    state.shuffle = !!saved.shuffle;');
  const audioBoot=segment('  audio.volume = state.volume;\n  audio.muted = state.muted;\n  playerStateReady = true;','  renderSkinSwatches();');
  const volume=segment('function applyVolumeDelta(delta, silent = false) {','function applyVolumeCap(percent)');
  const mute=segment('function toggleMute() {','// Internal focus commands never touch volume');
  function fixture(saved) {
    const state={volume:.85,muted:false,lastVolume:.85},audio={volume:1,muted:false};
    const ctx=vm.createContext({saved,state,audio,playerUi:ui,playerStateReady:false,
      paintVolume:()=>{audio.volume=state.volume;audio.muted=state.muted;},persistSoon(){},toast(){}});
    vm.runInContext(boot+audioBoot+volume+mute,ctx);
    const check=(value,muted,last)=>{
      assert.equal(state.volume,value);assert.equal(audio.volume,value);
      assert.equal(state.muted,muted);assert.equal(audio.muted,muted);
      assert.equal(state.lastVolume,last);
    };
    return {check,run:expression=>vm.runInContext(expression,ctx)};
  }
  const capped=fixture({volume:0,muted:true,lastVolume:.8});
  capped.check(0,true,.8);
  assert.equal(capped.run('applyVolumeDelta(.05,true)'),5);
  capped.check(.05,false,.05);
  const explicit=fixture({volume:0,muted:true,lastVolume:.8});
  explicit.check(0,true,.8);explicit.run('toggleMute()');explicit.check(.8,false,.8);
  const zero=fixture({volume:0,muted:false,lastVolume:.8});
  zero.check(0,false,.8);zero.run('applyVolumeDelta(.05,true)');zero.check(.05,false,.05);
  const positive=fixture({volume:.3,muted:true,lastVolume:.8});
  positive.check(.3,true,.8);positive.run('toggleMute()');positive.check(.3,false,.8);
  fixture({muted:true}).check(.85,true,.85);
  fixture({volume:'invalid',muted:false,lastVolume:0}).check(.85,false,.85);
});

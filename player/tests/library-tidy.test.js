'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const tidy = require('../lib/library-tidy');

const COVER_A = 'cover-0123456789abcdef.jpg';
const COVER_B = 'cover-fedcba9876543210.png';

function makeTemp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumi-tidy-'));
  t.after(() => {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  });
  return dir;
}

function writeFile(file, content = 'x') {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
  return file;
}

function localTrack(id, file, extra = {}) {
  return {
    id,
    kind: 'local',
    path: file,
    stream: 'lumi://file/' + encodeURIComponent(file),
    title: '曲目 ' + id,
    cover: '',
    ...extra,
  };
}

test('在线曲目一律保留：kind / online: 前缀 / http 流', () => {
  assert.equal(tidy.isOnlineTrack({ kind: 'online', path: '' }), true);
  assert.equal(tidy.isOnlineTrack({ id: 'online:123', path: 'C:/nope.mp3' }), true);
  assert.equal(tidy.isOnlineTrack({ stream: 'https://example.com/a.mp3' }), true);
  assert.equal(tidy.isOnlineTrack({ stream: 'online:abc' }), true);
  assert.equal(tidy.isOnlineTrack({ kind: 'local', path: 'C:/music/a.mp3' }), false);
  // 没有 path 的演示曲目 / 脏数据不是「本地文件曲目」，必须保留。
  assert.equal(tidy.isLocalFileTrack({ kind: 'local', path: '' }), false);
  assert.equal(tidy.isLocalFileTrack({ kind: 'local', path: 'relative/a.mp3' }), false);
  assert.equal(tidy.isLocalFileTrack({ kind: 'local', path: 'C:/music/a.mp3' }), true);
});

test('失效曲目清理：只移除硬盘上确实不存在的本地条目', () => {
  const existing = path.join(os.tmpdir(), 'lumi-existing-' + process.pid + '.mp3');
  const missing = path.join(os.tmpdir(), 'lumi-missing-' + process.pid + '.mp3');
  const tracks = [
    localTrack('a', existing),
    localTrack('b', missing),
    { id: 'itunes-1', kind: 'online', path: 'C:/gone.mp3', stream: 'https://x/y.mp3', cover: '' },
    { id: 'demo', kind: 'local', path: '', title: '演示曲目' },
    { id: 'online-prefix', path: 'online:42', stream: 'online:42' },
    null,
    'not-a-track',
  ];
  const result = tidy.filterTracks(tracks, (filePath) => filePath === existing);
  assert.deepEqual(
    result.kept.map((item) => item.id),
    ['a', 'itunes-1', 'demo', 'online-prefix']
  );
  assert.deepEqual(
    result.removed.map((item) => item.id),
    ['b']
  );
  assert.deepEqual(
    tidy.findMissingTracks(tracks, (filePath) => filePath === existing).map((item) => item.id),
    ['b']
  );
  // 存在性检查抛错时保守保留，避免误删。
  const safe = tidy.filterTracks([localTrack('c', missing)], () => {
    throw new Error('EACCES');
  });
  assert.equal(safe.kept.length, 1);
  assert.equal(safe.removed.length, 0);
});

test('整理曲库时保留临时无权限或整盘离线的条目，同一路径只检查一次', () => {
  const file = path.join(os.tmpdir(), 'sample.mp3');
  const item = localTrack('sample', file);
  for (const code of ['EACCES', 'ENOENT']) {
    let checks = 0;
    const result = tidy.tidyLibrary({
      data: { library: [item], queue: [item] },
      fs: {
        existsSync: () => false,
        statSync(target) {
          if (target === file) checks++;
          throw Object.assign(new Error(code), { code });
        },
      },
    });
    assert.deepEqual(result.library, [item]);
    assert.deepEqual(result.queue, [item]);
    assert.equal(checks, 1);
  }
});

test('封面命名与引用解析：只认本程序生成的缓存', () => {
  assert.equal(tidy.coverKey('lumi://cover/' + COVER_A), COVER_A);
  assert.equal(tidy.coverKey('lumi://cover/cover-a%2Db.png'), 'cover-a-b.png');
  assert.equal(tidy.coverKey('lumi://cover/cover-a.b.png'), '');
  assert.equal(tidy.coverKey('https://example.com/art.jpg'), '');
  assert.equal(tidy.coverKey('C:/music/user-cover.jpg'), '');
  assert.equal(tidy.coverKey('lumi://cover/../evil.jpg'), '');
  assert.equal(tidy.coverKey(''), '');

  const refs = tidy.collectCoverRefs([
    { cover: 'lumi://cover/' + COVER_A },
    { coverUrl: 'lumi://cover/' + COVER_B },
    { cover: '' },
  ]);
  assert.deepEqual(Array.from(refs).sort(), [COVER_A, COVER_B].sort());
});

test('孤立封面清理计划：被引用 / 非缓存文件一律保留', () => {
  const files = [
    { name: COVER_A, size: 100 },
    { name: COVER_B, size: 2048 },
    { name: 'cover-orphan.webp', size: 30 },
    { name: '用户封面.jpg', size: 10 },
  ];
  const plan = tidy.planCoverCleanup({ files, refs: new Set([COVER_A]) });
  assert.deepEqual(
    plan.remove.map((item) => item.name),
    [COVER_B, 'cover-orphan.webp']
  );
  assert.equal(plan.bytes, 2048 + 30);
  assert.deepEqual(
    plan.keep.map((item) => item.name),
    [COVER_A, '用户封面.jpg']
  );
});

test('路径闸门：拒绝穿越与非法命名的删除请求', () => {
  const dir = path.join(os.tmpdir(), 'lumi-covers');
  assert.equal(tidy.safeCoverPath(dir, COVER_A), path.join(dir, COVER_A));
  assert.equal(tidy.safeCoverPath(dir, '../evil.jpg'), '');
  assert.equal(tidy.safeCoverPath(dir, '..\\evil.jpg'), '');
  assert.equal(tidy.safeCoverPath(dir, 'sub/' + COVER_A), '');
  assert.equal(tidy.safeCoverPath(dir, 'user-music.mp3'), '');
  assert.equal(tidy.safeCoverPath(dir, ''), '');
});

test('端到端：清元数据 + 清孤立缓存，但绝不碰任何音乐文件', (t) => {
  const root = makeTemp(t);
  const musicDir = path.join(root, 'music');
  const coversDir = path.join(root, 'covers');
  const alive = writeFile(path.join(musicDir, 'alive.mp3'), 'real-music');
  const alsoAlive = writeFile(path.join(musicDir, 'also.flac'), 'real-flac');
  const missing = path.join(musicDir, 'deleted.mp3');
  const coverA = writeFile(path.join(coversDir, COVER_A), 'a'.repeat(100));
  const coverB = writeFile(path.join(coversDir, COVER_B), 'b'.repeat(2048));
  const userNote = writeFile(path.join(coversDir, 'user-note.txt'), 'do-not-touch');
  const nested = writeFile(path.join(coversDir, 'keep', COVER_B), 'nested');

  const data = {
    library: [
      localTrack('alive', alive, { cover: 'lumi://cover/' + COVER_A }),
      localTrack('gone', missing),
      { id: 'itunes-9', kind: 'online', cover: 'https://example.com/art.jpg', stream: 'https://e/x.mp3' },
    ],
    queue: [localTrack('alive', alive), localTrack('gone', missing), { id: 'online:7', stream: 'online:7' }],
  };

  const unlinked = [];
  const spyFs = {
    ...fs,
    unlinkSync(filePath) {
      unlinked.push(filePath);
      return fs.unlinkSync(filePath);
    },
  };

  const result = tidy.tidyLibrary({ data, coverDir: coversDir, fs: spyFs });
  assert.equal(result.ok, true);
  assert.deepEqual(
    result.library.map((item) => item.id),
    ['alive', 'itunes-9']
  );
  assert.deepEqual(
    result.queue.map((item) => item.id),
    ['alive', 'online:7']
  );
  assert.equal(result.removedFromLibrary, 1);
  assert.equal(result.removedFromQueue, 1);
  assert.equal(result.removedTracks, 1);
  assert.deepEqual(result.removedIds, ['gone']);
  assert.deepEqual(result.removedPaths, [missing]);
  // 只删了孤立封面 COVER_B（covers 根目录），嵌套目录里的同名文件不算。
  assert.equal(result.removedCovers, 1);
  assert.deepEqual(result.removedCoverNames, [COVER_B]);
  assert.equal(result.freedBytes, 2048);
  assert.equal(result.scannedCovers, 2);
  assert.equal(result.deletedMusicFiles, 0);
  assert.equal(result.changed, true);
  assert.match(result.message, /音乐文件/);

  assert.equal(fs.existsSync(coverA), true, '被引用的封面必须保留');
  assert.equal(fs.existsSync(coverB), false, '孤立封面应该被清理');
  assert.equal(fs.existsSync(userNote), true, '用户文件必须保留');
  assert.equal(fs.existsSync(nested), true, '嵌套目录不能被递归清理');
  assert.equal(fs.existsSync(alive), true, '真实音乐文件必须保留');
  assert.equal(fs.existsSync(alsoAlive), true, '未被引用的音乐文件也必须保留');
  // 删除调用只发生在 covers 根目录内的封面缓存上。
  for (const filePath of unlinked) {
    assert.equal(path.dirname(filePath), coversDir);
    assert.match(path.basename(filePath), tidy.COVER_NAME_RE);
  }
  assert.deepEqual(unlinked, [coverB]);
});

test('端到端：曲库很干净时零删除并给出友好摘要', (t) => {
  const root = makeTemp(t);
  const coversDir = path.join(root, 'covers');
  const alive = writeFile(path.join(root, 'music', 'a.mp3'));
  writeFile(path.join(coversDir, COVER_A), 'x');
  const result = tidy.tidyLibrary({
    data: {
      library: [localTrack('a', alive, { cover: 'lumi://cover/' + COVER_A })],
      queue: [],
    },
    coverDir: coversDir,
  });
  assert.equal(result.changed, false);
  assert.equal(result.removedTracks, 0);
  assert.equal(result.removedCovers, 0);
  assert.equal(result.freedBytes, 0);
  assert.match(result.message, /曲库很干净/);
  assert.equal(fs.existsSync(path.join(coversDir, COVER_A)), true);
});

test('端到端：covers 目录不存在 / 空数据也不崩', () => {
  const result = tidy.tidyLibrary({
    data: null,
    coverDir: path.join(os.tmpdir(), 'lumi-cover-does-not-exist-' + process.pid),
  });
  assert.equal(result.ok, true);
  assert.deepEqual(result.library, []);
  assert.deepEqual(result.queue, []);
  assert.equal(result.removedCovers, 0);
  assert.equal(result.scannedCovers, 0);
  // 输入对象不会被就地修改。
  const source = { library: [localTrack('x', path.join(os.tmpdir(), 'nope.mp3'))] };
  const before = JSON.stringify(source);
  tidy.tidyLibrary({ data: source, coverDir: os.tmpdir() });
  assert.equal(JSON.stringify(source), before);
});

test('摘要格式化：B / KB / MB 与计数', () => {
  assert.equal(tidy.formatBytes(0), '0 B');
  assert.equal(tidy.formatBytes(1024), '1.0 KB');
  assert.equal(tidy.formatBytes(1024 * 1024 * 3), '3.0 MB');
  assert.match(
    tidy.formatTidySummary({ removedTracks: 2, removedFromLibrary: 2, removedFromQueue: 0 }),
    /移除 2 首失效曲目/
  );
  assert.match(
    tidy.formatTidySummary({ removedCovers: 2, freedBytes: 2048 }),
    /清理 2 个孤立封面缓存（2\.0 KB）/
  );
});

test('曲库源目录暂时消失或切换到空目录时保留曲库、队列顺序与封面引用', () => {
  const folder = path.join(path.parse(os.tmpdir()).root,'fixture-music','album');
  const first=localTrack('first',path.join(folder,'first.wav'),{cover:'lumi://cover/'+COVER_A});
  const second=localTrack('second',path.join(folder,'second.wav'),{cover:'lumi://cover/'+COVER_B});
  for (const folderExists of [false,true]) {
    const covers=path.join(path.parse(os.tmpdir()).root,'fixture-covers');
    const calls=[];
    const result=tidy.tidyLibrary({
      data:{library:[first,second],queue:[second,first]},coverDir:covers,
      fs:{
        statSync(file){
          if(file===folder && folderExists)return {isDirectory:()=>true};
          if(file===path.parse(folder).root)return {isDirectory:()=>true};
          if(path.dirname(file)===covers)return {size:1,isFile:()=>true};
          throw Object.assign(new Error('missing'),{code:'ENOENT'});
        },
        readdirSync:()=>[COVER_A,COVER_B].map(name=>({name,isFile:()=>true})),
        unlinkSync:file=>calls.push(file)
      }
    });
    assert.deepEqual(result.library,[first,second]);assert.deepEqual(result.queue,[second,first]);
    assert.equal(result.deferredTracks,2);assert.equal(result.removedTracks,0);
    assert.equal(result.removedCovers,0);assert.deepEqual(calls,[]);assert.match(result.message,/暂时保留 2 首/);
  }
});

test('确认同一目录的真实曲目仍可读时才移除单个缺失项；其他目录仍保留',()=>{
  const root=path.join(path.parse(os.tmpdir()).root,'fixture-music');
  const folder=path.join(root,'album');
  const alive=localTrack('alive',path.join(folder,'alive.wav'));
  const missing=localTrack('missing',path.join(folder,'gone.wav'));
  const offline=localTrack('offline',path.join(root,'other-album','gone.wav'));
  for (const online of [true,false]) {
    const result=tidy.tidyLibrary({data:{library:[alive,missing,offline],queue:[offline,missing,alive]},fs:{
      statSync(file){
        if(file===alive.path)return {isFile:()=>true};
        if(file===folder && online)return {isDirectory:()=>true};
        throw Object.assign(new Error('missing'),{code:'ENOENT'});
      },
      readdirSync:()=>[]
    }});
    assert.deepEqual(result.library.map(t=>t.id),online?['alive','offline']:['alive','missing','offline']);
    assert.deepEqual(result.queue.map(t=>t.id),online?['offline','alive']:['offline','missing','alive']);
    assert.deepEqual(result.removedIds,online?['missing']:[]);
    assert.equal(result.deferredTracks,online?1:2);
  }
});
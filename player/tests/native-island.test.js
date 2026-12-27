'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { spawn } = require('node:child_process');
const { PassThrough } = require('node:stream');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { compileFunction } = require('node:vm');
const { NativeIsland, readCommand, commandReader, probeIsland, stateFrame, localArtwork } = require('../lib/native-island');
const { normalizeLyricsUpdate } = require('../lib/overlay');
const { resolveProfile, assertIsolatedProfile } = require('../lib/profile-path');
const levels = require('../renderer/island-levels');

function workspace(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumi-island-test-'));
  t.after(() => {
    assert.equal(path.dirname(dir), path.resolve(os.tmpdir()));
    assert.ok(path.basename(dir).startsWith('lumi-island-test-'));
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

test('3.0 refuses a 2.1 Motion Studio 45 junction alias even via a nested override', t => {
  const dir = workspace(t);
  const old = path.join(dir, 'Lumi Music 2.1 Motion Studio 45');
  const current = resolveProfile(dir);
  fs.mkdirSync(old);
  fs.symlinkSync(old, current, process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(() => assertIsolatedProfile(dir, current), /existing release profile|redirected/);
  assert.throws(() => assertIsolatedProfile(dir, path.join(current, 'test')), /existing release profile|redirected/);
});

test('island art is restricted to the trusted local cache and cannot traverse a junction', t => {
  const profile = workspace(t);
  const dir = path.join(profile, 'covers');
  const name = 'cover-a0123456789bbccd.png';
  const cover = 'lumi://cover/' + name;
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, name), 'synthetic');
  const disk = path.join(fs.realpathSync.native(profile), 'covers', name);
  assert.equal(localArtwork(profile, cover), disk);
  for (const input of ['file:///' + disk, disk, 'https://example.test/media.png', 'lumi://cover/../' + name,
    'lumi://cover/' + name + '?read=1', 'lumi://cover/secret.png', cover + '.exe', null]) {
    assert.equal(localArtwork(profile, input), '');
  }
  const other = path.join(profile, 'redirect');
  fs.renameSync(dir, other);
  fs.symlinkSync(other, dir, process.platform === 'win32' ? 'junction' : 'dir');
  assert.equal(localArtwork(profile, cover), '');
});

test('state v1 carries only playback, lyrics and timer metadata, suppressing stale lyrics and paused levels', () => {
  const player = {
    playing: true, hasTrack: true, title: '长标题'.repeat(21), artist: 'A', liked: true,
    duration: 60, position: 80, secret: 'never send', path: 'private.mp3',
  };
  const lyrics = normalizeLyricsUpdate({ ...player, line: '合成示例一', nextLine: '合成示例二' });
  const src = {
    player, lyrics, focus: { phase: 'focusing', remainingMs: 1999 },
    bands: [-1, 2, NaN, 0.75, 0.125],
  };
  const frame = stateFrame(src);
  assert.deepEqual(frame, {
    type: 'state', version: 1, title: player.title, artist: 'A', hasTrack: true,
    playing: true, liked: true, art: '', duration: 60, position: 60,
    lyric: lyrics.line, nextLyric: lyrics.nextLine, focusPhase: 'focusing', focusLeft: 2,
    bands: [0, 1, 0, 0.75, 0.125],
  });
  player.playing = false;
  player.artist = 'B';
  assert.equal(stateFrame(src).lyric, '');
  assert.deepEqual(stateFrame(src).bands, [0, 0, 0, 0, 0]);
  player.hasTrack = false;
  assert.equal(stateFrame(src).liked, false);
  assert.equal(stateFrame(src).title, '');
});

test('five bands follow the existing FFT bins at different sample rates and cannot alter vinyl samples', () => {
  for (const rate of [44100, 48000, 96000]) {
    const bins = new Uint8Array(1024);
    assert.deepEqual(levels(bins, rate), [0, 0, 0, 0, 0]);
    [100, 300, 800, 2400, 7200].forEach((hz, i) => {
      bins.fill(0);
      bins[Math.round(hz * 2048 / rate)] = 255;
      const before = bins.slice();
      const bands = levels(bins, rate);
      assert.equal(bands.length, 5);
      assert.ok(bands.every((v, j) => j === i ? v > 0 && v <= 1 : v === 0));
      assert.deepEqual(bins, before);
    });
  }
});

test('command stream ignores malformed, unknown, unreviewed and oversized records and resynchronizes', () => {
  const seen = [];
  const receive = commandReader(cmd => seen.push(cmd));
  const line = (action, fields) => JSON.stringify({ type: 'command', action, ...fields }) + '\r\n';
  receive('bad json\nnull\n' + line('__proto__') + line('execute') + line('draft', { text: ' ' }));
  receive(line('next', { text: 'execute' }) + line('draft', { text: 'x'.repeat(1001) }));
  receive(' '.repeat(8100));
  receive(' '.repeat(101) + line('next') + line('ready') + '{"type":"com');
  receive('mand","action":"draft","text":"下一首\\n请确认"}\n' + line('hide'));
  assert.deepEqual(seen, [{ action: 'ready' }, { action: 'draft', text: '下一首 请确认' }, { action: 'hide' }]);
  for (const action of ['toggle', 'prev', 'next', 'like', 'open', 'lyrics', 'focus',
    'pause', 'resume', 'focus-start', 'focus-pause', 'focus-resume']) {
    assert.deepEqual(readCommand(line(action)), { action });
  }
});

test('probe performs an offline JSONL handshake and requires the child to read shutdown before exiting', async () => {
  const success = await probeIsland(process.execPath, (exe, args, opts) => {
    assert.deepEqual(args, ['--stdio', '--probe']);
    assert.equal(opts.windowsHide, true);
    assert.equal(opts.shell, false);
    assert.equal(Object.keys(opts.env).some(k => /key|token|secret/i.test(k)), false);
    // Use an isolated Node child as an executable protocol peer, with no GUI
    // and no access to Electron's IPC or any music or speech service.
    const script = [
      "let gotState = false, shutdown = false;",
      "const lines = require('node:readline').createInterface({input: process.stdin});",
      "lines.on('line', line => {",
      "  const msg = JSON.parse(line);",
      "  if (msg.type === 'state' && msg.version === 1 && msg.title === '离线探针') {",
      "    gotState = true;",
      "    console.log(JSON.stringify({type:'command',action:'ready'}));",
      "  }",
      "  if (msg.type === 'shutdown') shutdown = gotState;",
      "});",
      "lines.on('close', () => { process.exitCode = shutdown ? 0 : 7; });",
    ].join('\n');
    return spawn(exe, ['-e', script], opts);
  });
  assert.equal(success, true);
  assert.equal(await probeIsland(''), false);
  assert.equal(await probeIsland(process.execPath, () => { throw new Error('offline'); }), false);
});

test('bridge coalesces backpressure and ignores stale, pre-ready and post-shutdown child messages', async () => {
  const seen = [], commands = [], writes = [];
  let title = 'initial';
  const bridge = new NativeIsland({
    executable: process.execPath,
    snapshot: () => ({ player: { hasTrack: true, title, playing: true } }),
    onStatus: ({ state }) => seen.push(state), onCommand: cmd => commands.push(cmd),
    launch: () => {
      const child = Object.assign(new EventEmitter(), {
        stdout: new PassThrough(), stdin: new PassThrough(), exitCode: null,
      });
      child.stdin.write = data => { writes.push(JSON.parse(data)); return writes.length > 1; };
      child.stdin.end = data => { writes.push(JSON.parse(data)); child.emit('close', 0); };
      return child;
    },
  });
  bridge.start();
  const first = bridge.child;
  const send = (child, action) => child.stdout.write(JSON.stringify({ type: 'command', action }) + '\n');
  send(first, 'toggle');
  send(first, 'ready');
  bridge.start();
  assert.strictEqual(bridge.child, first);
  for (let i = 0; i < 250; i++) {
    title = String(i);
    bridge.sync();
    bridge.levels([1, 0, 1, 0, 1]);
  }
  assert.equal(writes.length, 1);
  first.stdin.emit('drain');
  assert.equal(writes.length, 2);
  assert.equal(writes[1].title, '249');
  assert.deepEqual(writes[1].bands, [1, 0, 1, 0, 1]);
  send(first, 'like');
  assert.equal(await bridge.stop(), true);
  assert.deepEqual(writes.at(-1), { type: 'shutdown' });
  bridge.start();
  send(bridge.child, 'ready');
  send(first, 'prev');
  bridge.child.stdin.emit('error', new Error('pipe lost'));
  assert.deepEqual(commands, [{ action: 'like' }]);
  assert.deepEqual(seen, ['starting', 'active', 'off', 'starting', 'active', 'failed']);
  assert.equal(bridge.child, null);
});

test('reviewed speech appends to an editable draft without sending, evaluating or erasing existing text', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'app.js'), 'utf8');
  const start = source.indexOf('window.lumi.onIslandDraft?.(');
  const end = source.indexOf('\n});', start);
  assert.ok(start > 0 && end > start);
  const input = { value: '保留', maxLength: 1000, focus() {} };
  let receive, opened = false;
  const lumi = { onIslandDraft(fn) { receive = fn; } };
  compileFunction(source.slice(start, end + 4), ['window', '$', 'openCompanionBar', 'toast'])(
    { lumi }, () => input, () => { opened = true; }, () => {}
  );
  receive('下一首 <img src=x>');
  assert.equal(input.value, '保留 下一首 <img src=x>');
  assert.equal(opened, true);
  receive('x'.repeat(1000));
  assert.equal(input.value, '保留 下一首 <img src=x>');
});

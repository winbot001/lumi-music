// SPDX-License-Identifier: MIT
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const path = require('node:path');
const { Studio, Sentences, suggest } = require('../lib/voice-studio');
const { Pipe, Synthesis, timbres } = require('../lib/voice-worker');

// No subprocess, media device, user directory or model is needed. Exercise the
// real JSONL framing and invoke the same callbacks as the production workers.
const root = path.resolve('synthetic voice package');
function fakeWorker() {
  const children = [];
  function launch(exe, args, options) {
    const p = Object.assign(new EventEmitter(), {
      exe, args, options, writes: [], stdout: new EventEmitter(),
      kill() { this.killed = true; },
      reply(msg) { this.stdout.emit('data', Buffer.from(JSON.stringify(msg) + '\n')); },
    });
    p.stdin = Object.assign(new EventEmitter(), {
      writableLength: 0,
      write(line) {
        assert.equal(line.split('\n').length, 2);
        p.writes.push(JSON.parse(line));
        return true;
      },
      end() { this.ended = true; },
    });
    children.push(p);
    return p;
  }
  return { children, launch, current: () => children.at(-1) };
}

function session(t) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  const worker = fakeWorker(), speaker = fakeWorker();
  const main = [], pet = [], island = [], confirmed = [], recording = [];
  const owner = {}, options = {
    enabled: true, blocked: false, allowed: true, island: true, pet: true, name: timbres[0],
  };
  const studio = new Studio({
    root, available: true, cosy: true,
    owner: () => owner, name: () => options.name,
    inputEnabled: () => options.enabled, blocked: () => options.blocked,
    allowed: () => options.allowed, islandActive: () => options.island,
    main: (type, data) => main.push({ type, data }),
    pet: (type, data) => { pet.push({ type, data }); return options.pet; },
    island: s => island.push(s),
    confirm: m => confirmed.push(m),
    record: (id, active) => recording.push({ id, active }),
  });
  studio.pipe.launch = worker.launch;
  studio.tts.pipe.launch = speaker.launch;
  t.after(() => studio.close());
  const mic = () => main.filter(m => m.type === 'studio:mic').map(m => m.data);
  const begin = (source = 'main', op = 'press') => {
    assert.equal(studio.action(op, source), true);
    const { cmd, id } = mic().at(-1);
    assert.equal(cmd, 'start');
    assert.equal(typeof id, 'string');
    return id;
  };
  return { studio, worker, speaker, owner, options, mic, pet, island, recording, confirmed, begin };
}

test('voice permissions require an active, unexpired audio-only ticket owned by this window', t => {
  const { studio, owner, options, begin, worker } = session(t);
  const allow = () => studio.allow(owner, ['audio']);
  assert.equal(allow(), false);
  for (const [field, value] of [['enabled', false], ['allowed', false], ['blocked', true]]) {
    options[field] = value;
    assert.equal(studio.action('press'), false);
    options[field] = !value;
  }
  assert.equal(worker.children.length, 0);
  const id = begin();
  assert.equal(allow(), true);
  assert.equal(studio.allow({}, ['audio']), false);
  for (const types of [[], ['video'], ['audio', 'video'], 'audio', null]) {
    assert.equal(studio.allow(owner, types), false);
  }
  options.allowed = false;
  assert.equal(allow(), false);
  options.allowed = true;
  t.mock.timers.tick(12000);
  assert.equal(allow(), false);
  studio.action('cancel');
  const next = begin();
  assert.notEqual(next, id);
  studio.input(owner, { id, kind: 'started' });
  assert.equal(allow(), true);
  studio.input(owner, { id: next, kind: 'started' });
  assert.equal(allow(), false);
});

test('audio accepts only bounded even PCM from the owner, flushes once and rejects late packets', t => {
  const { studio, worker, begin, owner, mic } = session(t);
  const id = begin('island'), p = worker.current();
  assert.deepEqual(p.writes, [{ cmd: 'begin', id }]);
  for (const pcm of [new Uint8Array(), new Uint8Array(1), new Uint8Array(4098), [0, 1], null]) {
    studio.input(owner, { id, pcm });
  }
  const pcm = Uint8Array.of(0, 8, 0, 8);
  studio.input({}, { id, pcm });
  studio.input(owner, { id: 'old', pcm });
  assert.equal(p.writes.length, 1);
  studio.input(owner, { id, pcm });
  assert.deepEqual(p.writes.at(-1), { id, cmd: 'pcm', pcm: Buffer.from(pcm).toString('base64') });
  assert.equal(studio.snapshot().level, 0.5);
  studio.action('release', 'island');
  studio.action('release', 'island');
  assert.equal(studio.phase, 'transcribing');
  assert.equal(studio.snapshot().level, 0);
  studio.input(owner, { id, kind: 'flushed' });
  studio.input(owner, { id, kind: 'flushed' });
  studio.input(owner, { id, pcm });
  t.mock.timers.tick(500);
  assert.deepEqual(mic().map(x => x.cmd), ['start', 'flush', 'stop']);
  assert.deepEqual(p.writes.map(x => x.cmd), ['begin', 'pcm', 'finish']);
});

test('an automatic endpoint keeps the partial text, and final recognition only previews a command', t => {
  const { studio, worker, begin, mic, confirmed, island } = session(t);
  const id = begin('island'), p = worker.current();
  p.reply({ id, kind: 'partial', text: '开始' });
  assert.equal(island.at(-1).text, '开始');
  assert.equal(studio.action('confirm', 'island'), false);
  p.reply({ id, kind: 'decoding' });
  studio.action('release', 'island');
  assert.deepEqual(mic().map(x => x.cmd), ['start', 'stop']);
  assert.equal(studio.snapshot().text, '开始');
  p.reply({ id, kind: 'final', text: ' 开始专注！ ' });
  assert.equal(studio.phase, 'preview');
  assert.equal(studio.busy, false);
  assert.equal(studio.snapshot().action, 'focus-start');
  assert.deepEqual(confirmed, []);
  assert.equal(studio.action('confirm', 'island'), true);
  assert.equal(studio.action('confirm', 'island'), false);
  assert.deepEqual(confirmed, [{ action: 'focus-start' }]);
  assert.equal(studio.snapshot().text, '');
});

test('command matching requires a complete phrase and everything else stays an editable draft', t => {
  for (const [text, expected] of [
    ['下一首歌', 'next'], ['上一首。', 'prev'], ['暂停播放', 'pause'], ['继续音乐', 'resume'],
    ['开始专注', 'focus-start'], ['暂停专注', 'focus-pause'], ['继续专注', 'focus-resume'],
    ['打开主窗口', 'open'], ['不要暂停播放', 'draft'], ['先上一首再下一首', 'draft'],
  ]) assert.equal(suggest(text), expected);
  const { studio, worker, begin, options, confirmed } = session(t);
  const id = begin();
  worker.current().reply({ id, kind: 'final', text: '  今天\n不想暂停播放  ' });
  assert.equal(studio.action('confirm', 'island'), false);
  options.allowed = false;
  assert.equal(studio.action('confirm'), false);
  assert.deepEqual(confirmed, []);
  options.allowed = true;
  assert.equal(studio.action('confirm'), true);
  assert.deepEqual(confirmed, [{ action: 'draft', text: '今天 不想暂停播放' }]);
});

test('an island press cannot read, confirm or dismiss the main window preview', t => {
  const { studio, worker, begin, island, confirmed } = session(t);
  const id = begin();
  worker.current().reply({ id, kind: 'final', text: '主窗口测试文字' });
  assert.equal(studio.action('press', 'island'), false);
  assert.equal(island.at(-1).phase, 'idle');
  assert.equal(island.at(-1).text, '');
  assert.ok(island.at(-1).error);
  assert.equal(studio.action('cancel', 'island'), false);
  assert.equal(studio.action('confirm', 'island'), false);
  assert.equal(studio.snapshot().text, '主窗口测试文字');
  assert.deepEqual(confirmed, []);
});

test('cancel invalidates results from earlier turns even if the same worker is reused', t => {
  const { studio, worker, begin, owner, confirmed } = session(t);
  const old = begin(), p = worker.current();
  studio.action('cancel');
  assert.deepEqual(p.writes.at(-1), { cmd: 'cancel', id: old });
  const id = begin();
  assert.equal(worker.current(), p);
  studio.input(owner, { id: old, kind: 'fault' });
  for (const kind of ['partial', 'final', 'decoding', 'error']) p.reply({ id: old, kind, text: '下一首' });
  assert.equal(studio.phase, 'listening');
  assert.equal(studio.snapshot().text, '');
  p.reply({ id, kind: 'final', text: '新的内容' });
  studio.action('cancel');
  assert.equal(studio.action('confirm'), false);
  assert.deepEqual(confirmed, []);
});

test('wake listening remains private, switches to the active surface and rearms after review', t => {
  const { studio, worker, begin, recording, confirmed, island, options } = session(t);
  const id = begin('main', 'wake'), p = worker.current();
  assert.deepEqual(p.writes[0], { cmd: 'wake', id });
  for (const kind of ['partial', 'decoding', 'final']) p.reply({ id, kind, text: '上一首' });
  assert.equal(studio.mode, 'wake');
  assert.equal(studio.snapshot().text, '');
  assert.equal(studio.action('confirm'), false);
  assert.equal(island.length, 0);
  assert.equal(recording.some(x => x.active), false);
  p.reply({ id, kind: 'awake' });
  assert.equal(studio.mode, 'island');
  assert.equal(island.at(-1).phase, 'listening');
  assert.deepEqual(recording[0], { id, active: true });
  p.reply({ id, kind: 'final', text: '暂停音乐' });
  assert.deepEqual(confirmed, []);
  studio.action('confirm', 'island');
  assert.deepEqual(confirmed, [{ action: 'pause' }]);
  const next = p.writes.at(-1);
  assert.equal(next.cmd, 'wake');
  assert.notEqual(next.id, id);
  options.island = false;
  p.reply({ id: next.id, kind: 'awake' });
  assert.equal(studio.mode, 'main');
  studio.action('wake');
  assert.equal(studio.snapshot().wake, false);
  studio.action('cancel');
  assert.equal(studio.busy, false);
});

test('wake timeout stops capture and a manual island press replaces a pending wake ticket', t => {
  const { studio, worker, begin, mic } = session(t);
  const wake = begin('main', 'wake');
  const id = begin('island');
  assert.notEqual(wake, id);
  const p = worker.current();
  assert.deepEqual(p.writes.slice(0, 3).map(x => x.cmd), ['wake', 'cancel', 'begin']);
  p.reply({ id: wake, kind: 'awake' });
  assert.equal(studio.mode, 'island');
  studio.action('cancel', 'island');
  assert.equal(studio.mode, 'wake');
  t.mock.timers.tick(900000);
  assert.equal(studio.snapshot().wake, false);
  assert.equal(studio.busy, false);
  assert.equal(mic().at(-1).cmd, 'stop');
});

test('recording, flush and decoding have independent deadlines with no late confirmation', t => {
  const { studio, worker, begin, mic, confirmed } = session(t);
  const id = begin(), p = worker.current();
  t.mock.timers.tick(32000);
  assert.equal(mic().at(-1).cmd, 'flush');
  t.mock.timers.tick(400);
  assert.equal(mic().at(-1).cmd, 'stop');
  assert.deepEqual(p.writes.at(-1), { id, cmd: 'finish' });
  t.mock.timers.tick(30000);
  assert.equal(studio.phase, 'idle');
  assert.ok(studio.snapshot().error);
  assert.equal(p.killed, true);
  p.reply({ id, kind: 'final', text: '上一首' });
  assert.deepEqual(confirmed, []);
});

test('device failure, empty recognition and worker failure all release the capture ticket', t => {
  const { studio, worker, begin, owner, mic } = session(t);
  for (const kind of ['fault', 'empty', 'error', 'close']) {
    const id = begin();
    const p = worker.current();
    if (kind === 'fault') studio.input(owner, { id, kind });
    else if (kind === 'close') p.emit('close', 1);
    else p.reply({ id, kind });
    assert.equal(studio.busy, false);
    assert.equal(studio.phase, 'idle');
    assert.ok(studio.snapshot().error);
    assert.equal(mic().at(-1).cmd, 'stop');
    assert.equal(p.killed, true);
  }
});

test('missing assets and synchronous worker startup errors never start the microphone', t => {
  const { studio, worker, mic, begin } = session(t);
  studio.asr = false;
  assert.equal(studio.action('press', 'island'), false);
  assert.ok(studio.snapshot().error);
  assert.equal(worker.children.length, 0);
  studio.asr = true;
  studio.pipe.launch = () => { throw new Error('simulated worker unavailable'); };
  assert.equal(studio.action('wake'), false);
  assert.equal(studio.snapshot().wake, false);
  assert.equal(studio.busy, false);
  assert.ok(!mic().some(m => m.cmd === 'start'));
  studio.pipe.launch = worker.launch;
  begin();
  assert.equal(studio.snapshot().error, '');
});

test('PCM size cap and permission revocation terminate capture independently of the timer', t => {
  const { studio, begin, worker, owner, mic, options } = session(t);
  const id = begin(), p = worker.current();
  const pcm = new Uint8Array(4000);
  for (let n = 0; n < 240; n++) studio.input(owner, { id, pcm });
  assert.equal(studio.phase, 'listening');
  studio.input(owner, { id, pcm });
  assert.equal(mic().at(-1).cmd, 'flush');
  assert.equal(p.writes.filter(m => m.cmd === 'pcm').length, 240);
  studio.action('cancel');
  const next = begin();
  options.allowed = false;
  studio.input(owner, { id: next, pcm });
  assert.equal(studio.busy, false);
  assert.equal(mic().at(-1).cmd, 'stop');
  assert.deepEqual(p.writes.at(-1), { id: next, cmd: 'cancel' });
});

test('preview and pet share the selected timbre, including stop and retry after failure', t => {
  const { studio, worker, begin, options, pet, island, confirmed } = session(t);
  const id = begin('island');
  worker.current().reply({ id, kind: 'final', text: '你好' });
  for (const name of timbres) {
    options.name = name;
    assert.equal(studio.action('speak', 'island'), true);
    assert.equal(island.at(-1).voiceName, name);
    assert.deepEqual(pet.at(-1), { type: 'studio:audition', data: { text: '你好', name } });
    assert.equal(studio.action('confirm', 'island'), false);
    assert.equal(studio.action('stop', 'island'), true);
    assert.equal(pet.at(-1).type, 'pet:voice-stop');
    assert.equal(studio.phase, 'preview');
    assert.equal(studio.snapshot().error, '');
  }
  options.pet = false;
  studio.action('speak', 'island');
  assert.equal(studio.phase, 'preview');
  assert.ok(studio.snapshot().error);
  assert.equal(studio.snapshot().text, '你好');
  assert.deepEqual(confirmed, []);
});

test('streamed sentences preserve order, flush tails and reset between replies', () => {
  const said = [];
  const flow = new Sentences((id, text) => { said.push([id, text]); return true; });
  assert.equal(flow.push(1, '第一'), false);
  assert.equal(flow.push(1, '句。第二'), true);
  flow.push(1, '句！最后一句', true);
  flow.push(1, '', true);
  flow.push(1, '不会串到下一轮');
  flow.push(2, '下一轮', true);
  assert.deepEqual(said, [[1, '第一句。'], [1, '第二句！'], [1, '最后一句'], [2, '下一轮']]);
  flow.clear();
  assert.equal(flow.push(2, '', true), false);
});

test('spoken text has bounded chunks and stops before code, credentials or split URLs', () => {
  const said = [];
  const flow = new Sentences((id, text) => { said.push(text); return true; });
  flow.push(1, '一句。后半句 http');
  flow.push(1, 's://example.invalid/请勿播报。', true);
  flow.push(2, '简短结果。' + String.fromCharCode(96) + '代码', true);
  flow.push(3, '公开内容。sk-' + 'x', true);
  assert.deepEqual(said, ['一句。', '后半句', '简短结果。', '公开内容。']);
  said.length = 0;
  flow.push(4, '字'.repeat(950), true);
  assert.ok(said.every(s => s.length <= 72));
  assert.equal(said.join('').length, 600);
});

test('an unterminated speech chunk waits for lookahead at the 72-character boundary', () => {
  const said = [];
  const flow = new Sentences((id, text) => { said.push(text); return true; });
  flow.push(1, '字'.repeat(79));
  assert.deepEqual(said, []);
  flow.push(1, '句');
  assert.deepEqual(said, ['字'.repeat(72)]);
  flow.push(1, '', true);
  assert.equal(said[1], '字'.repeat(7) + '句');
  for (const [prefix, suffix] of [['sk-', 'x'], ['ghp_', 'a'], ['https:/', '/example.invalid']]) {
    const publicText = '字'.repeat(72 - prefix.length);
    said.length = 0;
    flow.push(prefix, publicText + prefix);
    flow.push(prefix, suffix + '不能读出。', true);
    assert.deepEqual(said, [publicText]);
  }
});

test('Pipe uses isolated offline workers and reassembles split UTF-8 across JSONL reads', () => {
  const worker = fakeWorker(), messages = [];
  let faults = 0;
  const pipe = new Pipe(root, 'asr', msg => messages.push(msg), () => faults++, worker.launch);
  assert.equal(pipe.send({ cmd: 'begin', id: 'one' }), true);
  const p = worker.current();
  assert.equal(p.options.shell, false);
  assert.equal(p.options.windowsHide, true);
  assert.equal(p.options.cwd, root);
  assert.equal(p.options.env.PYTHONPATH, undefined);
  assert.equal(p.options.env.HF_HUB_OFFLINE, '1');
  assert.equal(p.options.env.TRANSFORMERS_OFFLINE, '1');
  assert.ok(p.args.includes('-I'));
  const part = Buffer.from('{"id":"one","text":"中文"}\n{"id":"two"}\n');
  const split = part.indexOf(Buffer.from('中')) + 1;
  p.stdout.emit('data', part.subarray(0, split));
  assert.deepEqual(messages, []);
  p.stdout.emit('data', part.subarray(split));
  assert.deepEqual(messages, [{ id: 'one', text: '中文' }, { id: 'two' }]);
  p.reply({ id: 'z'.repeat(65) });
  assert.equal(messages.length, 2);
  pipe.stop();
  p.emit('close', 0);
  assert.equal(faults, 0);
});

test('Pipe isolates dead worker output, malformed JSON, oversized buffers and write pressure', () => {
  const worker = fakeWorker(), received = [];
  let faults = 0;
  const pipe = new Pipe(root, 'asr', m => received.push(m), () => faults++, worker.launch);
  pipe.send({ id: 'one' });
  const first = worker.current();
  first.stdout.emit('data', Buffer.from('{bad}\n'));
  first.emit('close', 1);
  assert.equal(faults, 1);
  pipe.send({ id: 'two' });
  first.reply({ id: 'one' });
  const second = worker.current();
  second.stdin.writableLength = 524289;
  assert.equal(pipe.send({ id: 'too-much' }), false);
  assert.equal(second.killed, true);
  assert.equal(faults, 2);
  pipe.send({ id: 'three' });
  worker.current().stdout.emit('data', Buffer.alloc(4194305, 65));
  assert.equal(faults, 3);
  pipe.send({ id: 'four' });
  worker.current().reply({ id: 'four', text: 'x'.repeat(4194305) });
  assert.equal(faults, 4);
  assert.deepEqual(received, []);
});

test('CosyVoice validates and forwards PCM only for the current token, then idles the process', t => {
  const { studio, speaker, pet } = session(t);
  const synth = studio.tts;
  for (const args of [[1, '', timbres[0]], [1, '测试', 'unknown'], [2, '字'.repeat(641), timbres[0]], [0.5, '测试', timbres[1]]]) {
    assert.equal(synth.begin(...args), false);
  }
  assert.equal(speaker.children.length, 0);
  assert.equal(synth.begin(1, ' 第一段 ', timbres[0]), true);
  const first = speaker.current();
  assert.equal(first.writes[0].text, '第一段');
  assert.equal(first.writes[0].voice, timbres[0].split(' · ')[1]);
  assert.equal(synth.begin(2, '第二段', timbres[1]), true);
  assert.equal(first.killed, true);
  const next = speaker.current(), id = next.writes[0].id;
  const pcm = Buffer.from([0, 0, 8, 0]).toString('base64');
  first.reply({ id: first.writes[0].id, pcm, rate: 22050 });
  next.reply({ id: first.writes[0].id, pcm, rate: 22050 });
  synth.cancel(1);
  assert.deepEqual(pet, []);
  next.reply({ id, pcm, rate: 22050 });
  next.reply({ id, done: true });
  assert.deepEqual(pet, [
    { type: 'studio:pcm', data: { token: 2, pcm: Uint8Array.of(0, 0, 8, 0), rate: 22050 } },
    { type: 'studio:pcm', data: { token: 2, done: true } },
  ]);
  assert.ok(!next.killed);
  t.mock.timers.tick(120000);
  assert.equal(next.killed, true);
});

test('synthesis fails closed on bad rates, odd PCM, empty completion, timeout and worker exit', t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  const out = [], worker = fakeWorker();
  const synth = new Synthesis(root, event => out.push(event));
  synth.pipe.launch = worker.launch;
  t.after(() => synth.close());
  const cases = [{ pcm: 'AAA=', rate: 1 }, { pcm: 'AA==', rate: 16000 }, { done: true }, 'timeout', 'exit'];
  for (const [i, event] of cases.entries()) {
    assert.equal(synth.begin(i, '测试', timbres[0]), true);
    const p = worker.current();
    if (event === 'timeout') t.mock.timers.tick(150000);
    else if (event === 'exit') p.emit('close', 1);
    else p.reply({ id: p.writes[0].id, ...event });
    assert.deepEqual(out.at(-1), { token: i, error: true });
    assert.equal(out.length, i + 1);
    assert.equal(p.killed, true);
  }
});

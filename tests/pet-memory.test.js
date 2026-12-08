'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  PetMemory,
  VERSION,
  AFFINITY_TIERS,
  POKE_FLOOR,
  WOODEN_FISH_MAX,
  affinityTier,
} = require('../lib/pet-memory.js');
const lines = require('../renderer/pet-lines.js');
const { createSpeechEngine } = require('../renderer/pet-speech.js');

const CONTRACT_KEYS = [
  'version',
  'displayName',
  'firstSeenDate',
  'seenDays',
  'lastOpenDate',
  'lastCloseHour',
  'previousCloseHour',
  'totalListenSec',
  'artistCounts',
  'trackCounts',
  'topArtists',
  'topTracks',
  'pokeCountToday',
  'focusCompletedTotal',
  'woodenFishCount',
  'affinity',
];

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'lumi-memory-'));
}

function at(year, month, day, hour = 12, minute = 0) {
  return new Date(year, month - 1, day, hour, minute, 0, 0).getTime();
}

function readFile(mem) {
  return JSON.parse(fs.readFileSync(mem.file, 'utf8'));
}

test('initialises the version-1 contract atomically in userData', () => {
  const dir = tempDir();
  const now = at(2026, 3, 1, 10, 30);
  const mem = new PetMemory({ dir, now });

  assert.ok(fs.existsSync(mem.file), 'pet-memory.json should be created');
  assert.equal(fs.existsSync(mem.file + '.tmp'), false, 'tmp file must be renamed away');

  const raw = readFile(mem);
  assert.deepEqual(Object.keys(raw).sort(), CONTRACT_KEYS.slice().sort());
  assert.equal(raw.version, VERSION);
  assert.equal(raw.displayName, 'Lumi');
  assert.equal(raw.firstSeenDate, '2026-03-01');
  assert.equal(raw.lastOpenDate, '2026-03-01');
  assert.equal(raw.seenDays, 1);
  assert.equal(raw.lastCloseHour, null);
  assert.equal(raw.previousCloseHour, null);
  assert.equal(raw.totalListenSec, 0);
  assert.deepEqual(raw.artistCounts, {});
  assert.deepEqual(raw.trackCounts, {});
  assert.deepEqual(raw.topArtists, []);
  assert.deepEqual(raw.topTracks, []);
  assert.equal(raw.pokeCountToday, 0);
  assert.equal(raw.focusCompletedTotal, 0);
  assert.equal(raw.woodenFishCount, 0);
  assert.equal(raw.affinity, 30);
});

test('cross-day open rolls seenDays, previousCloseHour and pokeCountToday', () => {
  const dir = tempDir();
  const day1 = at(2026, 3, 1, 10);
  const day2 = at(2026, 3, 2, 9);
  const mem = new PetMemory({ dir, now: day1 });

  for (let i = 0; i < 3; i += 1) mem.recordInteraction({ kind: 'poke' });
  assert.equal(mem.data.pokeCountToday, 3);
  assert.deepEqual(mem.onAppClose(at(2026, 3, 1, 2)), { lastCloseHour: 2 });

  const opened = mem.onAppOpen(day2);
  assert.equal(opened.isNewDay, true);
  assert.equal(opened.seenDays, 2);
  assert.equal(opened.previousCloseHour, 2);
  assert.equal(opened.affinity, 33, 'a new day must not punish affinity');
  assert.equal(mem.data.pokeCountToday, 0);

  const raw = readFile(mem);
  assert.equal(raw.lastOpenDate, '2026-03-02');
  assert.equal(raw.seenDays, 2);
  assert.equal(raw.previousCloseHour, 2);

  // Same-day re-open is a no-op for the counters.
  const again = mem.onAppOpen(at(2026, 3, 2, 21));
  assert.equal(again.isNewDay, false);
  assert.equal(again.seenDays, 2);
  assert.equal(again.previousCloseHour, 2);
});

test('a first-ever open has no previous-day context', () => {
  const dir = tempDir();
  const mem = new PetMemory({ dir, now: at(2026, 3, 5, 8) });
  const opened = mem.onAppOpen(at(2026, 3, 5, 9));
  assert.equal(opened.isNewDay, false);
  assert.equal(opened.seenDays, 1);
  assert.equal(opened.previousCloseHour, null);
  assert.equal(opened.topArtist, '');
  assert.equal(opened.topTrack, '');
});

test('recordListen accumulates seconds and ranks Top5 artists / tracks', () => {
  const dir = tempDir();
  const mem = new PetMemory({ dir, now: at(2026, 3, 1, 9) });

  const plays = [
    ['A', 'a1'],
    ['A', 'a1'],
    ['A', 'a2'],
    ['B', 'b1'],
    ['B', 'b1'],
    ['B', 'b1'],
    ['B', 'b1'],
    ['B', 'b1'],
    ['C', 'c1'],
    ['C', 'c1'],
    ['D', 'd1'],
    ['D', 'd1'],
    ['D', 'd1'],
    ['D', 'd1'],
    ['E', 'e1'],
    ['F', 'f1'],
    ['F', 'f1'],
  ];
  for (const [artist, title] of plays) {
    mem.recordListen({ seconds: 30, title, artist });
  }
  // Noise must never enter the ranking (listening time still counts).
  mem.recordListen({ seconds: 30, title: '   ', artist: '未知歌手' });
  mem.recordListen({ seconds: 0, title: '', artist: '' });

  assert.equal(mem.data.totalListenSec, 18 * 30);
  assert.deepEqual(
    mem.data.topArtists.map((entry) => entry.name),
    ['B', 'D', 'A', 'C', 'F']
  );
  assert.equal(mem.data.topArtists.length, 5);
  assert.equal(mem.data.topArtists[0].count, 5);
  assert.equal(mem.data.topTracks.length, 5);
  assert.equal(mem.data.topTracks[0].name, 'b1');
  assert.equal(mem.data.topTracks[0].artist, 'B');
  assert.deepEqual(
    mem.data.topTracks.map((entry) => entry.name),
    ['b1', 'd1', 'a1', 'c1', 'f1']
  );

  const raw = readFile(mem);
  assert.equal(raw.totalListenSec, 540);
  assert.equal(raw.topArtists.length, 5);
  assert.equal('未知歌手' in raw.artistCounts, false);
  assert.equal(raw.artistCounts.B, 5);

  // Persisted ranks survive a restart.
  const reopened = new PetMemory({ dir, now: at(2026, 3, 1, 11) });
  assert.deepEqual(
    reopened.data.topArtists.map((entry) => entry.name),
    ['B', 'D', 'A', 'C', 'F']
  );
});

test('affinity has bounds, a friendly poke floor and no daily decay', () => {
  const dir = tempDir();
  const mem = new PetMemory({ dir, now: at(2026, 3, 1, 9) });

  assert.deepEqual(
    [0, 34, 35, 69, 70, 100].map((value) => affinityTier(value)),
    ['newcomer', 'newcomer', 'familiar', 'familiar', 'close', 'close']
  );
  assert.equal(affinityTier(NaN), 'newcomer');
  assert.deepEqual(
    [AFFINITY_TIERS.newcomer.min, AFFINITY_TIERS.newcomer.max],
    [0, 34]
  );

  const stroke = mem.recordInteraction({ kind: 'head' });
  assert.equal(stroke.affinity, 32);
  assert.equal(stroke.tier, 'newcomer');

  for (let i = 0; i < 100; i += 1) mem.recordInteraction({ kind: 'stroke' });
  assert.equal(mem.data.affinity, 100, 'affinity caps at 100');

  const memDown = new PetMemory({ dir: tempDir(), now: at(2026, 3, 1, 9) });
  for (let i = 0; i < 200; i += 1) memDown.recordInteraction({ kind: 'poke' });
  assert.ok(memDown.data.affinity >= POKE_FLOOR, 'poking must never crash affinity');
  assert.equal(memDown.data.pokeCountToday, 200);

  const atFloor = memDown.recordInteraction({ kind: 'poke' });
  assert.ok(atFloor.affinity >= POKE_FLOOR);

  // A new day does not decay the relationship.
  const before = mem.data.affinity;
  mem.onAppOpen(at(2026, 3, 2, 8));
  assert.equal(mem.data.affinity, before);
});

test('corrupt file is backed up and replaced by safe defaults', () => {
  const dir = tempDir();
  const now = at(2026, 3, 1, 9);
  const mem = new PetMemory({ dir, now });
  mem.recordListen({ seconds: 60, title: '夜曲', artist: '周杰伦' });

  fs.writeFileSync(mem.file, '{"version":1,"seenDays":', 'utf8');
  fs.writeFileSync(mem.file + '.tmp', 'stale tmp', 'utf8');

  const healed = new PetMemory({ dir, now });
  assert.equal(healed.data.seenDays, 1);
  assert.equal(healed.data.totalListenSec, 0);
  assert.ok(fs.existsSync(mem.corruptFile), 'corrupt copy should be kept for inspection');
  assert.match(fs.readFileSync(mem.corruptFile, 'utf8'), /"seenDays":/);
  assert.doesNotThrow(() => JSON.parse(fs.readFileSync(mem.file, 'utf8')));
  assert.equal(fs.existsSync(mem.file + '.tmp'), false);
});

test('clear wipes every memory and restores the starting relationship', () => {
  const dir = tempDir();
  const now = at(2026, 3, 1, 9);
  const mem = new PetMemory({ dir, now });
  mem.recordListen({ seconds: 120, title: '晴天', artist: '周杰伦' });
  mem.recordInteraction({ kind: 'stroke' });
  mem.recordFocusCompleted();
  fs.writeFileSync(mem.corruptFile, 'old corrupt copy', 'utf8');

  const cleared = mem.clear(at(2026, 3, 3, 8));
  assert.equal(cleared.affinity, 30);
  assert.equal(cleared.seenDays, 1);
  assert.equal(cleared.totalListenSec, 0);
  assert.deepEqual(cleared.topArtists, []);
  assert.deepEqual(cleared.topTracks, []);
  assert.equal(cleared.pokeCountToday, 0);
  assert.equal(cleared.focusCompletedTotal, 0);
  assert.equal(cleared.firstSeenDate, '2026-03-03');
  assert.equal(fs.existsSync(mem.corruptFile), false, 'clear also removes the corrupt backup');

  const raw = readFile(mem);
  assert.deepEqual(raw, cleared);
});

test('exportJson is readable, local-only and contains no machine paths', () => {
  const dir = tempDir();
  const mem = new PetMemory({ dir, now: at(2026, 3, 1, 9) });
  mem.recordListen({ seconds: 90, title: 'Moss & Brass', artist: '坂本龙一' });
  const exported = mem.exportJson(at(2026, 3, 2, 9));

  assert.equal(exported.format, 'lumi-pet-memory');
  assert.equal(exported.version, VERSION);
  assert.equal(exported.privacy.network, false);
  assert.equal(exported.privacy.telemetry, false);
  assert.equal(exported.privacy.localOnly, true);
  assert.equal(exported.summary.totalListenMinutes, 2);
  assert.equal(exported.memory.totalListenSec, 90);
  const text = JSON.stringify(exported);
  assert.equal(text.includes(dir), false, 'export must not leak the userData path');
});

test('next_day bank covers every remembered context', () => {
  assert.ok(lines.sceneSize('next_day') >= 20, 'next_day needs >= 20 lines');
  const all = lines.getPool('next_day');
  const subCounts = Object.fromEntries(
    lines.SCENE_DEFS.next_day.subs.map((sub) => [sub, lines.getPool('next_day', sub).length])
  );
  for (const [sub, count] of Object.entries(subCounts)) {
    assert.ok(count >= 5, sub + ' needs >= 5 lines, got ' + count);
  }
  const joined = all.map((line) => line.text).join('\n');
  assert.match(joined, /\{topArtist\}/);
  assert.match(joined, /\{topTrack\}/);
  assert.match(joined, /\{seenDays\}/);
  assert.match(joined, /\{closeHour\}/);

  const ctx = {
    displayName: 'Lumi',
    topArtist: '周杰伦',
    topTrack: '夜曲',
    seenDays: 4,
    closeHour: '2',
  };
  for (const line of all) {
    const text = lines.renderLine(line.text, ctx);
    assert.doesNotMatch(text, /\{|\}|undefined|null|NaN/, line.id);
  }

  assert.equal(lines.pickNextDaySub({ previousCloseHour: 2 }), 'yesterday_close');
  assert.equal(lines.pickNextDaySub({ previousCloseHour: 23 }), 'yesterday_close');
  assert.equal(
    lines.pickNextDaySub({ previousCloseHour: 18, topTrack: '夜曲', topArtist: '周杰伦', seenDays: 3 }, () => 0),
    'top_track'
  );
  assert.equal(
    lines.pickNextDaySub({ previousCloseHour: 18, topArtist: '周杰伦', seenDays: 3 }, () => 0),
    'top_artist'
  );
  assert.equal(
    lines.pickNextDaySub({ previousCloseHour: 18, seenDays: 3 }, () => 0),
    'streak'
  );
  assert.equal(
    lines.pickNextDaySub({ previousCloseHour: 18, seenDays: 1 }, () => 0),
    'general'
  );
  assert.equal(
    lines.pickNextDaySub({ previousCloseHour: 18, topTrack: '夜曲', topArtist: '周杰伦', seenDays: 3 }, () => 0.99),
    'general'
  );
});

test('night-mode window is exactly 23:00 through 04:59', () => {
  const expected = new Map([
    [23, true],
    [0, true],
    [3, true],
    [4, true],
    [4.99, true],
    [5, false],
    [12, false],
    [22, false],
  ]);
  for (const [hour, wanted] of expected) {
    assert.equal(lines.isNightModeHour(hour), wanted, 'hour ' + hour);
  }
  assert.equal(lines.isNightModeHour(Number('23')), true);
  assert.equal(lines.isNightModeHour(null), false);
  assert.equal(lines.isNightModeHour('nope'), false);
});

test('relationship tier filters out the wrong tone without emptying a pool', () => {
  const pool = lines.getPool('boot', 'morning');
  assert.ok(pool.some((line) => line.tone === 'close'));
  assert.ok(pool.some((line) => line.tone === 'reserved'));

  const newcomer = lines.filterPoolForTier(pool, 'newcomer');
  const familiar = lines.filterPoolForTier(pool, 'familiar');
  const close = lines.filterPoolForTier(pool, 'close');
  assert.equal(newcomer.some((line) => line.tone === 'close'), false);
  assert.equal(close.some((line) => line.tone === 'reserved'), false);
  assert.equal(familiar.length, pool.length);
  assert.ok(newcomer.length > 0 && close.length > 0);

  const untagged = lines.filterPoolForTier(lines.getPool('rapid_skip'), 'close');
  assert.equal(untagged.length, lines.getPool('rapid_skip').length);

  const nextDayClose = lines.filterPoolForTier(lines.getPool('next_day', 'top_artist'), 'close');
  assert.equal(nextDayClose.some((line) => line.tone === 'reserved'), false);
});

test('speech engine exposes and applies the affinity tier', () => {
  const fixed = at(2026, 3, 2, 8);
  const engine = createSpeechEngine({ bank: lines, now: () => fixed, random: () => 0, dedupeWindowMs: 0 });
  assert.deepEqual(engine.getAffinity(), { affinity: 30, tier: 'newcomer' });
  assert.equal(engine.setAffinity(55).tier, 'familiar');
  assert.equal(engine.setAffinity(90).tier, 'close');
  assert.equal(engine.setAffinity(2).tier, 'newcomer');
  assert.equal(engine.getState().affinityTier, 'newcomer');

  const result = engine.trigger(
    'next_day',
    { sub: 'top_artist', topArtist: '周杰伦', topTrack: '夜曲', seenDays: 4 },
    { force: true }
  );
  assert.equal(result.spoken, true);
  assert.equal(result.scene, 'next_day');
  assert.ok(result.text.length > 0);
  assert.doesNotMatch(result.text, /\{|\}/);
});

test('speech engine never picks an opposite-tone line for the tier', () => {
  const fixed = at(2026, 3, 2, 8);
  for (let i = 0; i < 10; i += 1) {
    const seed = i / 10;
    const newcomer = createSpeechEngine({
      bank: lines,
      now: () => fixed,
      random: () => seed,
      dedupeWindowMs: 0,
    });
    newcomer.setAffinity(0);
    const newcomerLine = newcomer.trigger('boot', { bucket: 'morning' }, { force: true });
    assert.equal(newcomerLine.spoken, true);
    assert.notEqual(lines.getLine(newcomerLine.id).tone, 'close');

    const close = createSpeechEngine({
      bank: lines,
      now: () => fixed,
      random: () => seed,
      dedupeWindowMs: 0,
    });
    close.setAffinity(100);
    const closeLine = close.trigger('boot', { bucket: 'morning' }, { force: true });
    assert.equal(closeLine.spoken, true);
    assert.notEqual(lines.getLine(closeLine.id).tone, 'reserved');
  }
});

test('memory + line bank produce a real next-day opening context', () => {
  const dir = tempDir();
  const mem = new PetMemory({ dir, now: at(2026, 3, 1, 10) });
  for (let i = 0; i < 4; i += 1) {
    mem.recordListen({ seconds: 30, title: '夜曲', artist: '周杰伦' });
  }
  mem.recordListen({ seconds: 30, title: '晴天', artist: '周杰伦' });
  mem.recordInteraction({ kind: 'stroke' });
  mem.onAppClose(at(2026, 3, 2, 2, 15));

  const opened = mem.onAppOpen(at(2026, 3, 2, 9));
  assert.equal(opened.isNewDay, true);
  assert.equal(opened.seenDays, 2);
  assert.equal(opened.previousCloseHour, 2);
  assert.equal(opened.topArtist, '周杰伦');
  assert.equal(opened.topTrack, '夜曲');
  assert.equal(opened.tier, 'newcomer');

  const sub = lines.pickNextDaySub(opened);
  assert.equal(sub, 'yesterday_close');
  const line = lines.getPool('next_day', sub)[0];
  const text = lines.renderLine(line.text, opened);
  assert.match(text, /2/);
  assert.doesNotMatch(text, /\{|topTrack|topArtist|seenDays|closeHour/);
});
test('Pack A: wooden fish taps persist, upgrade old memory files and stay capped', () => {
  const dir = tempDir();
  const now = at(2026, 3, 1, 9);
  fs.mkdirSync(dir, { recursive: true });
  // 旧版 pet-memory.json 没有 woodenFishCount：升级只补默认 0，绝不丢老数据。
  const old = {
    version: 1,
    displayName: 'Lumi',
    firstSeenDate: '2026-02-01',
    lastOpenDate: '2026-03-01',
    seenDays: 5,
    lastCloseHour: 1,
    previousCloseHour: 2,
    totalListenSec: 120,
    artistCounts: { A: 2 },
    trackCounts: {},
    pokeCountToday: 1,
    focusCompletedTotal: 2,
    affinity: 44,
  };
  fs.writeFileSync(path.join(dir, 'pet-memory.json'), JSON.stringify(old), 'utf8');

  const mem = new PetMemory({ dir, now });
  assert.equal(mem.data.woodenFishCount, 0);
  assert.equal(mem.data.seenDays, 5, 'upgrade keeps the old counters');
  assert.equal(mem.data.totalListenSec, 120);
  assert.equal(mem.data.affinity, 44);

  const before = mem.data.affinity;
  const first = mem.recordInteraction({ kind: 'wooden_fish' });
  assert.equal(first.woodenFishCount, 1);
  assert.equal(mem.data.affinity, Math.min(100, before + 1), 'one gentle +1');
  assert.equal(readFile(mem).woodenFishCount, 1, 'count is flushed to disk');

  for (let i = 0; i < 400; i += 1) mem.recordInteraction({ kind: 'wooden_fish' });
  assert.equal(mem.data.woodenFishCount, 401);
  assert.equal(mem.data.affinity, 100, 'affinity is capped at 100');
  assert.equal(mem.summary().woodenFishCount, 401);
  assert.equal(mem.openResult(false).woodenFishCount, 401);

  const reopened = new PetMemory({ dir, now });
  assert.equal(reopened.data.woodenFishCount, 401, 'count survives a restart');

  // 脏值：负数归零，天文数字收敛到上限。
  fs.writeFileSync(mem.file, JSON.stringify({ ...reopened.snapshot(), woodenFishCount: -9 }), 'utf8');
  assert.equal(new PetMemory({ dir, now }).data.woodenFishCount, 0);
  fs.writeFileSync(mem.file, JSON.stringify({ ...reopened.snapshot(), woodenFishCount: 1e12 }), 'utf8');
  assert.equal(new PetMemory({ dir, now }).data.woodenFishCount, WOODEN_FISH_MAX);

  const cleared = new PetMemory({ dir, now }).clear(now);
  assert.equal(cleared.woodenFishCount, 0);
});

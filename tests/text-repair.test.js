'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { repairText, repairTrack, repairTracks } = require('../lib/text-repair');

test('repairs Windows-1252 and UTF-8 mojibake while preserving clean names', () => {
  assert.equal(repairText('æ™¨å…‰é‡Œçš„å’–å•¡é¦†'), '晨光里的咖啡馆');
  assert.equal(repairText('Ã©'), 'é');
  assert.equal(repairText('Nightdrive'), 'Nightdrive');
  assert.equal(repairText('VHS Dreams'), 'VHS Dreams');
  assert.equal(repairText('Déjeuner'), 'Déjeuner');
  assert.equal(repairText('晨光里的咖啡馆'), '晨光里的咖啡馆');
  assert.equal(repairText('Ð¡ÓÉÐ´Á¿É°×ó'), 'Ð¡ÓÉÐ´Á¿É°×ó');
});

test('repair is idempotent', () => {
  const once = repairText('æ™¨å…‰é‡Œçš„å’–å•¡é¦†');
  assert.equal(repairText(once), once);
});

test('keeps legitimate international titles unchanged', () => {
  ['夜に駆ける', 'Björk', 'Café del Mar', 'São Paulo', 'Ødegaard'].forEach((title) => {
    assert.equal(repairText(title), title);
  });
});

test('repairTrack does not mutate its input and preserves all fields', () => {
  const track = {
    id: 'local-1',
    path: 'F:\\Music\\demo.mp3',
    stream: 'lumi://file/demo.mp3',
    cover: 'lumi://cover/demo.jpg',
    title: 'æ™¨å…‰é‡Œçš„å’–å•¡é¦†',
    artist: 'Ã©',
    album: 'VHS Dreams',
  };
  const original = structuredClone(track);
  const repaired = repairTrack(track);

  assert.notEqual(repaired, track);
  assert.deepEqual(track, original);
  assert.equal(repaired.title, '晨光里的咖啡馆');
  assert.equal(repaired.artist, 'é');
  assert.equal(repaired.album, 'VHS Dreams');
  assert.equal(repaired.id, track.id);
  assert.equal(repaired.path, track.path);
  assert.equal(repaired.stream, track.stream);
  assert.equal(repaired.cover, track.cover);
});

test('repairTrack keeps the same reference when no repair is needed', () => {
  const track = { title: 'Nightdrive', artist: 'VHS Dreams', album: 'Déjeuner' };
  assert.equal(repairTrack(track), track);
});

test('repairTrack supplies stable fallbacks without changing source fields', () => {
  const track = { path: 'F:\\Music\\01 - 晨光里的咖啡馆.mp3', title: '', artist: '' };
  const repaired = repairTrack(track);

  assert.equal(repaired.title, '01 - 晨光里的咖啡馆');
  assert.equal(repaired.artist, '未知艺术家');
  assert.equal(track.title, '');
  assert.equal(track.artist, '');
});

test('repairTrack replaces unrecoverable tag mojibake with readable fallbacks', () => {
  const track = {
    path: 'F:\\Music\\正常歌曲名.mp3',
    title: 'Ð¡ÓÉÐ´Á¿É°×ó',
    artist: '»ãüëµãÀû',
  };
  const repaired = repairTrack(track);

  assert.equal(repaired.title, '正常歌曲名');
  assert.equal(repaired.artist, '未知艺术家');
  assert.equal(track.title, 'Ð¡ÓÉÐ´Á¿É°×ó');
  assert.equal(track.artist, '»ãüëµãÀû');
});

test('repairTracks handles arrays and rejects non-arrays', () => {
  const clean = { title: 'Nightdrive', artist: 'VHS Dreams', album: '' };
  const tracks = repairTracks([clean]);
  assert.equal(tracks[0], clean);
  assert.deepEqual(repairTracks(null), []);
  assert.deepEqual(repairTracks({}), []);
});

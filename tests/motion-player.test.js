'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createRuns, searchBusy, art, install } = require('../renderer/motion-player');

function animation() {
  let finish;
  const finished = new Promise(resolve => { finish = resolve; });
  return { finished, finish, cancel() { this.cancelled = true; finish(); } };
}

test('replacing a track reveal leaves exactly the newest one even after earlier promises settle', async () => {
  const runs = createRuns();
  const attached = new Set();
  const render = key => {
    const item = animation();
    runs.start(key, run => {
      run.add({ appendChild: el => attached.add(el) }, { remove() { attached.delete(this); } });
      run.animate({ animate: () => item }, [], { duration: 90 });
    });
    return item;
  };
  const like = render('like');
  const first = render('track');
  for (let i = 0; i < 32; i++) render('track');
  const last = render('track');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(first.cancelled, true);
  assert.equal(attached.size, 2);
  assert.ok(!like.cancelled && !last.cancelled);
  last.finish();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(attached.size, 1);
  runs.stop();
  assert.equal(attached.size, 0);
});

test('a failed animation construction immediately releases temporary SVG layers', () => {
  const runs = createRuns();
  let removed = 0;
  assert.throws(() => runs.start('track', run => {
    run.add({ appendChild() {} }, { remove() { removed++; } });
    throw new Error('unsupported attribute');
  }), /unsupported attribute/);
  assert.equal(removed, 1);
});

test('both the skeleton list and the public-link discovery path report active searches', () => {
  assert.equal(searchBusy({ getAttribute: () => 'true' }), true);
  assert.equal(searchBusy(null, { textContent: '正在检索公开音乐来源…' }), true);
  assert.equal(searchBusy({ getAttribute: () => 'false' }, { textContent: '搜索失败，请重试' }), false);
  assert.equal(searchBusy(null, { textContent: '没有找到结果，换个关键词试试' }), false);
});

test('play and pause halves can interpolate and the editable artwork contains the runtime paths', () => {
  for (let i = 0; i < 2; i++) {
    assert.deepEqual(art.play[i].match(/[A-Z]/g), art.pause[i].match(/[A-Z]/g));
  }
  for (const [file, parts] of [
    ['transport', [...art.play, ...art.pause, ...art.bars, art.ring, art.star]],
    ['cover-trail', [...art.cover, art.note, art.star]],
    ['vinyl-trail', [...art.vinyl, art.note, art.star]]
  ]) {
    const xml = fs.readFileSync(path.resolve(__dirname, '../art/player', file + '.svg'), 'utf8');
    for (const d of parts) assert.ok(xml.includes('d="' + d + '"'), file + ' does not match ' + d);
  }
});

// A small test double for WAAPI lifecycle and DOM signals. Electron validates pixels.
function fixture() {
  const observers = [], handlers = {}, nodes = new Map(), layers = new Set();
  const reduce = { matches: false, addEventListener(_, fn) { handlers.reduce = fn; } };
  class Element {
    constructor(id) {
      this.id = id;
      this.isConnected = true;
      this.attrs = {};
      this.tokens = new Set();
      this.classList = { contains: name => this.tokens.has(name) };
      this.textContent = '';
    }
    getAttribute(key) { return this.attrs[key]; }
    setAttribute(key, value) { this.attrs[key] = value; }
    checkVisibility() { return !this.invisible; }
    appendChild(el) {
      if (this.id) layers.add(el);
      this.firstElementChild ||= el;
      el.parent = this;
      return el;
    }
    remove() { layers.delete(this); }
    querySelector() { return this; }
    closest() { return this; }
    animate() { return animation(); }
    getTotalLength() { return 123; }
    getPointAtLength(n) { return { x: n, y: n }; }
  }
  const get = id => {
    if (!nodes.has(id)) nodes.set(id, new Element(id));
    return nodes.get(id);
  };
  const document = {
    hidden: false, getElementById: get, querySelector: get,
    createElementNS: () => new Element(), createElement: () => new Element(),
    addEventListener: (type, listener) => { handlers[type] = listener; }
  };
  const api = install({
    document, Element, matchMedia: () => reduce, addEventListener() {},
    MutationObserver: class {
      constructor(fn) { observers.push(fn); }
      observe() {}
    }
  });
  const state = (...ids) => observers[0](ids.map(id => ({ target: get(id) })));
  const layout = (id, oldValue) => observers[1]([{ target: get(id), oldValue }]);
  const found = cls => [...layers].find(el => el.attrs.class === 'lmp-' + cls);
  return { get, api, document, reduce, handlers, state, layout, found, layers };
}

test('all nine isolated previews are cancellable and preserve playback and favorite state', () => {
  const { api, get, layers } = fixture();
  const play = get('btnPlay'), like = get('btnLike');
  play.attrs.href = '#i-play';
  like.attrs['aria-pressed'] = 'false';
  for (const kind of ['play','pause','prev','next','like','unlike','loading','search','track']) {
    assert.equal(api.demo(kind), true, kind);
    api.stop();
    assert.equal(layers.size, 0);
  }
  assert.equal(api.demo('invalid'), false);
  assert.deepEqual(play.attrs, { href: '#i-play' });
  assert.deepEqual(like.attrs, { 'aria-pressed': 'false' });
});

test('switching to a favorite track does not fake a like and a play notification keeps the reveal', () => {
  const { get, api, state, layout, found } = fixture();
  get('.stage-track-meta').tokens.add('swapping');
  get('btnLike').attrs['aria-pressed'] = 'true';
  get('btnPlay').attrs.href = '#i-pause';
  state('.stage-track-meta', 'btnLike', 'btnPlay');
  assert.equal(found('burst'), undefined);
  assert.equal(found('trail').parent.id, 'artFrame');
  assert.equal(found('morph').parent.id, 'btnPlay');
  get('vinylStage').tokens.add('playing');
  layout('vinylStage', 'disc-wrap');
  assert.ok(found('trail'));
  get('artFrame').invisible = true;
  get('vinylStage').tokens.add('hidden');
  layout('vinylStage', 'disc-wrap playing');
  assert.equal(found('trail'), undefined);
  state('.stage-track-meta');
  assert.equal(found('trail').parent.id, 'art3dCard');
  get('immersiveOverlay').tokens.add('open');
  layout('immersiveOverlay', 'immersive-overlay');
  state('.stage-track-meta');
  assert.equal(found('trail').parent.id, 'immCoverCard');
  api.stop();
});

test('visibility and reduced motion stop transient and looping effects, restoring only live indicators', () => {
  const { get, api, state, document, reduce, handlers, layers, found } = fixture();
  get('btnPlay').attrs['aria-busy'] = 'true';
  get('onlineList').attrs['aria-busy'] = 'true';
  state('btnPlay', 'onlineList');
  api.demo('like');
  assert.ok(found('loading') && found('search') && found('burst'));
  document.hidden = true;
  handlers.visibilitychange();
  assert.equal(layers.size, 0);
  assert.equal(api.demo('track'), false);
  document.hidden = false;
  handlers.visibilitychange();
  assert.ok(found('search') && found('loading') && !found('burst'));
  reduce.matches = true;
  handlers.reduce();
  assert.equal(api.demo('search'), false);
  assert.equal(layers.size, 0);
  get('btnPlay').attrs['aria-busy'] = 'false';
  get('onlineList').attrs['aria-busy'] = 'false';
  reduce.matches = false;
  handlers.reduce();
  assert.equal(layers.size, 0);
});

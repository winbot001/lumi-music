'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const theme = require('../renderer/material-theme');
test('material presets supply four independent modes and retain Classic baseline', () => {
  assert.deepEqual(Object.keys(theme.PRESETS), ['classic','crystal','aurora','midnight']);
  assert.equal(theme.normalize().mode, 'aurora');
  assert.equal(theme.tokens(theme.select('classic'))['--material-pane-alpha'], '0.48');
  assert.equal(theme.tokens(theme.select('classic'))['--material-dock-alpha'], '0.78');
  assert.equal(theme.tokens(theme.select('classic'))['--material-blur'], '18px');
  assert.equal(theme.wantsNative('crystal'), true);
  assert.equal(theme.wantsNative('aurora'), false);
});
test('persisted material preferences are constrained to harmless known numeric ranges', () => {
  assert.deepEqual(theme.normalize({ mode:'__proto__', opacity:-999, blur:1000, edge:NaN }), {mode:'aurora',opacity:20,blur:40,edge:22});
  assert.equal(theme.normalize({mode:'classic',opacity:'50'}).opacity,48);
  const tokens = theme.tokens({mode:'crystal',opacity:80,blur:40,edge:45});
  assert.ok(Number(tokens['--material-dock-alpha']) <= 1);
  assert.ok(Number(tokens['--material-drawer-alpha']) <= 1);
});

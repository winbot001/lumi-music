'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { supportsAcrylic, applyWindowMaterial } = require('../lib/window-material');
test('native material is requested only on Windows 11 supported builds and Crystal mode', () => {
  const calls = [], window = { setBackgroundMaterial: (v) => calls.push(['material',v]), setBackgroundColor: (v) => calls.push(['color',v]) };
  assert.equal(supportsAcrylic('win32','10.0.22621',window),true);
  assert.equal(supportsAcrylic('win32','10.0.19045',window),false);
  let result = applyWindowMaterial(window,'crystal','win32','10.0.22621');
  assert.equal(result.nativeRequested,true);
  assert.deepEqual(calls,[['material','acrylic'],['color','#00000000']]);
  calls.length=0;
  result=applyWindowMaterial(window,'aurora','win32','10.0.22621');
  assert.equal(result.nativeRequested,false);
  assert.deepEqual(calls,[['material','none'],['color','#0d0c12']]);
});
test('native API failure falls back to opaque window; unsupported systems never call material API', () => {
  const calls=[], window={setBackgroundMaterial:(v)=>{calls.push(v);if(v==='acrylic')throw Error('not supported')},setBackgroundColor:(v)=>calls.push(v)};
  assert.equal(applyWindowMaterial(window,'crystal','win32','10.0.26300').nativeRequested,false);
  assert.deepEqual(calls,['acrylic','none','#0d0c12']);
  calls.length=0;
  assert.equal(applyWindowMaterial(window,'crystal','darwin','23.0.0').supported,false);
  assert.deepEqual(calls,['#0d0c12']);
});

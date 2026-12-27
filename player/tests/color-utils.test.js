'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  WHITE,
  DEFAULT_THEME,
  contrastRatio,
  deriveThemeFromPixels,
  deriveThemeFromRgb,
} = require('../renderer/color-utils');

test('default and sampled button colors keep white glyphs readable in both states', () => {
  const themes = [DEFAULT_THEME];
  for (const r of [0, 64, 128, 192, 255]) {
    for (const g of [0, 64, 128, 192, 255]) {
      for (const b of [0, 64, 128, 192, 255]) {
        themes.push(deriveThemeFromRgb([r, g, b]));
      }
    }
  }
  for (const { accent, accentHover } of themes) {
    assert.ok(contrastRatio(accent, WHITE) >= 4.5);
    assert.ok(contrastRatio(accentHover, WHITE) >= 4.5);
  }
});

test('transparent cover pixels do not alter the derived theme', () => {
  const opaque = [251, 227, 177, 255];
  assert.deepEqual(deriveThemeFromPixels([...opaque, 0, 255, 0, 0]), deriveThemeFromPixels(opaque));
  assert.deepEqual(deriveThemeFromPixels([0, 0, 0, 0]), DEFAULT_THEME);
});

'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const forms = require('../renderer/product-forms');
test('音乐空间和工作台共享导航，但记住工作台最后视图', () => {
  let state = forms.initialize('now');
  assert.equal(forms.active(state), 'space');
  state = forms.onTab(state,'liked');
  assert.equal(forms.active(state),'workbench');
  state = forms.onTab(state,'now');
  assert.equal(forms.active(state),'space');
  assert.deepEqual(forms.destination(state,'workbench'),{type:'tab',tab:'liked'});
  state = forms.onTab(state,'settings');
  assert.equal(forms.active(state),'space');
});
test('桌宠进入与返回只改变窗口形态，不重置工作台位置', () => {
  let state = forms.initialize('online');
  state = forms.onWindowMode(state,'mini');
  assert.equal(forms.active(state),'companion');
  state = forms.onWindowMode(state,'normal');
  assert.equal(forms.active(state),'workbench');
  assert.deepEqual(forms.destination(state,'workbench'),{type:'tab',tab:'online'});
  assert.deepEqual(forms.destination(state,'companion'),{type:'window',mode:'mini'});
});
test('异常持久状态安全回退，无额外动作或窗口操作', () => {
  assert.deepEqual(forms.initialize('invalid','invalid'),{desktopForm:'space',workbenchTab:'library',companion:false});
  assert.equal(forms.destination({},'unknown'),null);
  assert.deepEqual(forms.destination({},'workbench'),{type:'tab',tab:'library'});
});

test('small workbench grids balance two rows but large libraries retain virtualized density', () => {
  const width = 795, min = 140, gap = 14; // five-column capacity
  assert.equal(forms.balancedGridColumns(width,min,gap,6),4);
  assert.equal(forms.balancedGridColumns(width,min,gap,7),4);
  assert.equal(forms.balancedGridColumns(width,min,gap,1200),5);
  assert.equal(forms.balancedGridColumns(width,min,gap,1),5);
  assert.equal(forms.balancedGridColumns(340,min,gap,6),2);
});

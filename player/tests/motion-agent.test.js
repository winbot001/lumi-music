'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const { icon, names, effective, completedFraction, outcome } = require('../renderer/motion-agent');
test('agent visuals use eight local, fixed SVG geometries', () => {
  assert.equal(new Set(names.map(icon)).size,8);
  assert.equal(icon('<img>'),icon('idle'));
  for (const key of names) {
    const source = fs.readFileSync(path.join(__dirname,'..','art','assistant',key+'.svg'),'utf8');
    assert.match(source,/<svg /); assert.doesNotMatch(source,/<script|<image|href=/i);
  }
});
test('listening requires actual recording; scan and voice release the existing chat state', () => {
  assert.equal(effective('thinking','requesting',false),'thinking');
  assert.equal(effective('idle','requesting',false),'idle');
  assert.equal(effective('searching','recording',true),'listening');
  assert.equal(effective('searching','transcribing',true),'thinking');
  assert.equal(effective('searching','idle',true),'scanning');
  assert.equal(effective('searching','idle',false),'searching');
  assert.equal(effective('done','idle',false),'idle');
});
test('only settled execution receipts may show success', () => {
  const receipts=[{status:'completed'},{status:'completed'}];
  const ok={ok:true,plan:{state:'completed',steps:[{},{}],receipts}};
  assert.equal(outcome(ok,true),'success');
  assert.equal(outcome(ok,false),'idle');
  assert.equal(outcome({ok:true,reply:'done'}),'idle');
  assert.equal(outcome({ok:true,actionReceipts:receipts}),'success');
  assert.equal(outcome({ok:true,actionReceipts:[{status:'dispatched'}]}),'idle');
  assert.equal(outcome({...ok,aborted:true},true),'idle');
  assert.equal(outcome({...ok,plan:{...ok.plan,receipts:receipts.slice(1)}},true),'idle');
  assert.equal(outcome({ok:true,plan:{state:'stopped',receipts:[{status:'failed'}]}},true),'failed');
  assert.equal(outcome({ok:true,actionReceipts:[{status:'blocked'}]}),'failed');
  assert.equal(outcome({ok:true,plan:{state:'awaiting-confirmation',receipts:[]}},true),'idle');
});
test('a running step never lights up as completed',()=>{
  assert.equal(completedFraction({step:2,total:3}),1/3);
  for (const p of [null,{step:2,total:1},{step:1,total:6},{step:3,total:7},{step:2.5,total:4}])
    assert.equal(completedFraction(p),0);
});

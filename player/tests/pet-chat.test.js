'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

// Execute the renderer's actual chat handlers without loading Electron or the player.
const source = fs.readFileSync(path.join(__dirname, '../renderer/app.js'), 'utf8');
function section(start, end) {
  const from = source.indexOf(start);
  const to = source.indexOf(end, from);
  assert.ok(from >= 0 && to > from);
  return source.slice(from, to);
}

function chat(voiceBusy = false, planPending = false) {
  const requests = [];
  const elements = new Map();
  function $(selector) {
    if (!elements.has(selector)) {
      elements.set(selector, {
        value: '',
        classList: { toggle() {} },
        dataset: {},
        children: [],
        replaceChildren(...items) { this.children=items; },
        append(...items) { this.children.push(...items); },
        cloneNode() { return { ...this, removeAttribute(){}, querySelectorAll(){return [];} }; },
        removeAttribute() {}, querySelectorAll(){return [];},
        setAttribute() {},
        focus() {},
        addEventListener(type, handler) { this[type] = handler; },
      });
    }
    return elements.get(selector);
  }
  const window = {
    addEventListener() {},
    cancelAnimationFrame() {},
    lumi: {
      companionAsk(text) {
        return new Promise((resolve, reject) => requests.push({ text, resolve, reject }));
      },
      companionAbort: async () => ({ ok: true, requestId: requests.length, planPending }),
    },
  };
  const context = vm.createContext({
    $, window, document: { createElement(){return {children:[],append(...items){this.children.push(...items);},addEventListener(type,fn){this[type]=fn;}};} }, requests,
    voiceCapture: { busy: () => voiceBusy },
    renderCompanionSources: () => 0,
    renderCompanionBody: (text) => { $('#companionCardBody').textContent = text; },
    companionModelLabel: () => '示例模型',
    updateCompanionLatest() {},
  });
  const api = vm.runInContext([
    section('const phase7 =', 'function applyLyricsState'),
    section('function atCompanionEnd(', 'function updateCompanionLatest('),
    section('function setCompanionCardState(', 'function updateCompanionWebPill('),
    section('function acceptsCompanionEvent(', 'function scheduleCompanionRender('),
    section('function renderAgentControls(', 'function renderCompanionBody('),
    section('function finishCompanionRequest(', 'function openCompanionSettings('),
    section('async function submitCompanionText(', 'async function newCompanionChat('),
    section("$('#companionInput')?.addEventListener('compositionstart'", "if (typeof window.lumi.onCompanionOpenInput"),
    'phase7.barOpen = true;',
    '({ phase7, atCompanionEnd, acceptsCompanionEvent, abortCompanionGeneration, submitCompanionText })',
  ].join('\n'), context);
  const input = $('#companionInput');
  function key(key, opts = {}) {
    $('#companionBar').keydown({
      key, target: input, stopPropagation() {}, preventDefault() {}, ...opts,
    });
  }
  return { ...api, $, input, key, requests };
}

test('IME confirmation, autorepeat and Enter during an answer preserve the next draft', () => {
  const { input, requests, key, phase7 } = chat();
  input.value = '测试';
  input.compositionstart();
  key('Enter');
  key('Escape');
  input.compositionend();
  key('Enter', { keyCode: 229 });
  key('Enter', { isComposing: true });
  key('Enter', { repeat: true });
  assert.equal(requests.length, 0);
  key('Enter');
  input.value = '下一条';
  key('Enter');
  assert.equal(requests.length, 1);
  assert.equal(requests[0].text, '测试');
  assert.equal(phase7.request.stopping, false);
  assert.equal(input.value, '下一条');
});

test('cancel keeps partial text and a late result cannot overwrite the next request', async () => {
  const { $, requests, phase7, acceptsCompanionEvent, submitCompanionText, abortCompanionGeneration } = chat();
  const first = submitCompanionText('一');
  assert.equal(acceptsCompanionEvent({ requestId: 1 }), true);
  phase7.streamRaw = '片段';
  await abortCompanionGeneration();
  assert.equal($('#companionCardBody').textContent, '片段');
  const second = submitCompanionText('二');
  assert.equal(acceptsCompanionEvent({ requestId: 1 }), false);
  assert.equal(acceptsCompanionEvent({ requestId: 2 }), true);
  assert.equal(acceptsCompanionEvent({ requestId: 3 }), false);
  requests[0].resolve({ ok: true, requestId: 1, reply: '迟到的回答' });
  await first;
  assert.equal(phase7.sending, true);
  requests[1].resolve({ ok: true, requestId: 2, reply: '当前回答' });
  await second;
  assert.equal($('#companionCardBody').textContent, '当前回答');
  assert.equal(phase7.sending, false);
});

test('abort before first delta retires its ID even if that ask later rejects', async () => {
  const { requests, phase7, acceptsCompanionEvent, submitCompanionText, abortCompanionGeneration } = chat();
  const first = submitCompanionText('一');
  await abortCompanionGeneration();
  const second = submitCompanionText('二');
  assert.equal(acceptsCompanionEvent({ requestId: 1, phase: 'done', aborted: true }), false);
  assert.equal(acceptsCompanionEvent({ requestId: 1, content: '旧片段' }), false);
  assert.equal(acceptsCompanionEvent({ requestId: 2, phase: 'thinking' }), true);
  requests[0].reject(new Error('late error'));
  await first;
  assert.equal(phase7.sending, true);
  assert.equal(phase7.cardNotice, null);
  assert.equal(phase7.lastQuestion, '二');
  requests[1].resolve({ ok: true, requestId: 2, reply: '当前回答' });
  await second;
  assert.equal(phase7.lastResult.requestId, 2);
});

test('a rejected request offers retry and resets the send guard', async () => {
  const { requests, phase7, submitCompanionText } = chat();
  const pending = submitCompanionText('重试示例');
  requests[0].reject(new Error('mock'));
  await pending;
  assert.equal(phase7.cardNotice.action, 'retry');
  assert.equal(phase7.lastQuestion, '重试示例');
  assert.equal(phase7.sending, false);
});

test('follow streaming only near the bottom, including fractional scroll positions', () => {
  const { atCompanionEnd } = chat();
  const body = { scrollHeight: 900, clientHeight: 260, scrollTop: 639.5 };
  assert.equal(atCompanionEnd(body), true);
  body.scrollTop = 75;
  assert.equal(atCompanionEnd(body), false);
});

test('recording/transcription guard preserves text draft and blocks automatic companion execution', async () => {
  const {input,requests,key,submitCompanionText}=chat(true);
  input.value='下一首';
  key('Enter');
  await submitCompanionText('下一首');
  assert.equal(requests.length,0);
  assert.equal(input.value,'下一首');
});

test('structured plan confirmation renders explicit buttons and clicking sends one exact approval',async()=>{
 const { $,requests,submitCompanionText,phase7 }=chat();
 const pending=submitCompanionText('计划：测试');
 requests[0].resolve({ok:true,requestId:1,reply:'预览',route:'full-agent-plan',plan:{state:'awaiting-confirmation',id:'abc123'}});
 await pending;
 const controls=$('#companionAgentControls');assert.equal(controls.hidden,false);assert.equal(controls.children.length,2);
 assert.equal(controls.children[0].textContent,'确认并依次执行');
 const confirm=controls.children[0];confirm.click();confirm.click();
 assert.equal(requests.length,2);assert.equal(requests[1].text,'确认计划 abc123');assert.equal(controls.hidden,true);
 requests[1].resolve({ok:true,requestId:2,reply:'执行完成',route:'full-agent-plan',plan:{state:'completed',id:'abc123'}});
 await new Promise(setImmediate);assert.equal(controls.hidden,true);assert.equal(phase7.sending,false);
});

test('successive conversations archive readable previous question and answer without confirmation controls',async()=>{
 const {$,requests,submitCompanionText}=chat();
 const a=submitCompanionText('第一条');
 requests[0].resolve({ok:true,requestId:1,reply:'第一条回答',route:'full-agent-plan',plan:{state:'awaiting-confirmation',id:'abc'}});
 await a;
 const b=submitCompanionText('第二条');
 const archive=$('#companionHistory').children[0];
 assert.equal(archive.children[0].children[0].textContent,'第一条');
 assert.equal(archive.children[1].textContent,'第一条回答');
 assert.equal(archive.children.length,3);
 assert.equal($('#companionAgentControls').hidden,true);
 requests[1].resolve({ok:true,requestId:2,reply:'第二条回答'});
 await b;
 assert.equal($('#companionCardBody').textContent,'第二条回答');
});

test('stopping a tool plan preserves the final verified receipts and blocks the next request until settled',async()=>{
 const { $, requests, phase7, submitCompanionText, abortCompanionGeneration }=chat(false,true);
 const pending=submitCompanionText('确认计划 abc');
 await abortCompanionGeneration();assert.equal(phase7.sending,true);assert.equal(phase7.request.stopping,true);
 await submitCompanionText('下一条');assert.equal(requests.length,1);
 requests[0].resolve({ok:true,aborted:true,requestId:1,reply:'第1步已完成；第2步已取消',plan:{state:'cancelled',receipts:[{status:'completed'},{status:'cancelled'}]},route:'full-agent-plan'});
 await pending;assert.equal(phase7.sending,false);assert.equal(phase7.lastResult.plan.receipts[0].status,'completed');assert.match($('#companionCardBody').textContent,/已完成/);
});

#!/usr/bin/env node
'use strict';

const [, , urlSuffix = '/pet.html', ...expressionParts] = process.argv;
const expression = expressionParts.join(' ');

async function main() {
  if (!expression) throw new Error('Usage: node tools/cdp-eval.js <url-suffix> <javascript-expression>');

  const targets = await (await fetch('http://127.0.0.1:9222/json')).json();
  const target = targets.find((entry) => entry.url.endsWith(urlSuffix));
  if (!target) throw new Error(`No DevTools target ending with ${urlSuffix}`);

  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true });
    socket.addEventListener('error', reject, { once: true });
  });

  let nextId = 0;
  const pending = new Map();
  socket.addEventListener('message', (event) => {
    const message = JSON.parse(event.data);
    const resolve = pending.get(message.id);
    if (!resolve) return;
    pending.delete(message.id);
    resolve(message);
  });

  const send = (method, params = {}) =>
    new Promise((resolve) => {
      const id = ++nextId;
      pending.set(id, resolve);
      socket.send(JSON.stringify({ id, method, params }));
    });

  const response = await send('Runtime.evaluate', {
    expression,
    returnByValue: true,
    awaitPromise: true,
  });
  if (response.result && response.result.exceptionDetails) {
    const details = response.result.exceptionDetails;
    const message =
      details.exception?.description ||
      details.exception?.value ||
      details.text ||
      'Evaluation failed';
    socket.close();
    throw new Error(message);
  }
  console.log(JSON.stringify(response.result.result.value, null, 2));
  socket.close();
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

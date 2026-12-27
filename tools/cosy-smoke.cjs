// SPDX-License-Identifier: MIT
// A real, silent synthesis check. Reads only the selected voice resource tree.
'use strict';

const path = require('node:path');
const assert = require('node:assert/strict');
const { Synthesis, timbres, installed } = require('../player/lib/voice-worker.js');

const samples = [
  ['CosyVoice · 中文女', '请打开音乐播放器。'],
  ['CosyVoice · 中文男', '现在开始专注。'],
  ['CosyVoice · 中文女', '你好，今天是星期五。请打开音乐播放器。']
];

async function smoke(root, onSample) {
  assert.ok(installed(root, 'cosy'), 'Missing CosyVoice assets');
  let receiver;
  const synth = new Synthesis(root, msg => receiver?.(msg));
  try {
    for (const [token, [voice, text]] of samples.entries()) {
      assert.ok(timbres.includes(voice), 'Voice identifier mismatch');
      const frames = [];
      const start = Date.now();
      let first;
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          reject(Error('Timed out waiting for worker'));
        }, 155000);
        receiver = message => {
          try {
            assert.equal(message.token, token);
            assert.ok(!message.error, 'Worker failed for sample ' + token);
            if (message.pcm) {
              assert.equal(message.rate, 22050);
              assert.ok(message.pcm.length > 0 && message.pcm.length <= 4410);
              assert.equal(message.pcm.length % 2, 0);
              if (!frames.length) first = Date.now() - start;
              frames.push(Buffer.from(message.pcm));
            }
            if (message.done) {
              clearTimeout(timer);
              resolve();
            }
          } catch (error) {
            clearTimeout(timer);
            reject(error);
          }
        };
        if (!synth.begin(token, text, voice)) {
          clearTimeout(timer);
          reject(Error('Speech request rejected'));
        }
      });
      const pcm = Buffer.concat(frames);
      const seconds = pcm.length / 44100;
      let power = 0;
      for (let i = 0; i < pcm.length; i += 2) {
        power += Math.pow(pcm.readInt16LE(i) / 32768, 2);
      }
      const rms = Math.sqrt(power * 2 / pcm.length);
      assert.ok(seconds > 0.25 && seconds < 40, 'Unexpected duration');
      assert.ok(rms > 0.0001 && rms < 0.8, 'Empty or saturated waveform');
      const metrics = {
        token, voice, firstMs: first, totalMs: Date.now() - start,
        frames: frames.length, seconds: +seconds.toFixed(3), rms: +rms.toFixed(5)
      };
      if (onSample) await onSample({ ...metrics, text, rate: 22050, pcm });
      console.log(JSON.stringify(metrics));
    }
  } finally {
    receiver = null;
    synth.close();
  }
}

if (require.main === module) {
  smoke(path.resolve(process.argv[2] || path.join(__dirname, '..'))).catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
module.exports = { smoke };

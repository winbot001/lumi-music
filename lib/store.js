'use strict';

const fs = require('node:fs');
const path = require('node:path');

/**
 * 极简 JSON 持久化：写入 temp 再 rename，避免中途崩溃写坏文件。
 */
class Store {
  constructor(dir, name = 'state.json') {
    this.file = path.join(dir, name);
    this.dir = dir;
    this.data = {};
    this.load();
  }

  load() {
    try {
      const raw = fs.readFileSync(this.file, 'utf8');
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') this.data = parsed;
    } catch {
      this.data = {};
    }
    return this.data;
  }

  get(key, fallback) {
    return Object.prototype.hasOwnProperty.call(this.data, key) ? this.data[key] : fallback;
  }

  set(key, value) {
    this.data[key] = value;
    this.flush();
  }

  merge(patch) {
    Object.assign(this.data, patch);
    this.flush();
  }

  flush() {
    try {
      fs.mkdirSync(this.dir, { recursive: true });
      const tmp = this.file + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(this.data), 'utf8');
      fs.renameSync(tmp, this.file);
    } catch (err) {
      console.error('[store] flush failed', err);
    }
  }
}

module.exports = { Store };

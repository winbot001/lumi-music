'use strict';

const fs = require('node:fs');
const path = require('node:path');

function readState(file) {
  const raw = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
  const data = JSON.parse(raw);
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('Invalid state');
  return data;
}

/**
 * 极简 JSON 持久化：写入 temp 再 rename，避免中途崩溃写坏文件。
 */
class Store {
  constructor(dir, name = 'state.json') {
    this.file = path.join(dir, name);
    this.backupFile = this.file + '.bak';
    this.dir = dir;
    this.data = {};
    this.pendingTimer = null;
    this.dirty = false;
    this.load();
  }

  load() {
    try {
      this.data = readState(this.file);
      // 仅用验证过的状态替换备份，复制中断仍可读上一份。
      try {
        const tmp = this.backupFile + '.tmp';
        fs.copyFileSync(this.file, tmp);
        fs.renameSync(tmp, this.backupFile);
      } catch {
        /* 备份失败不影响启动 */
      }
    } catch {
      // 文件损坏时先尝试备份，避免用户上千首的资料库被下一次保存直接覆盖。
      try {
        this.data = readState(this.backupFile);
        console.warn('[store] recovered from backup');
        return this.data;
      } catch {
        /* 没有可用备份 */
      }
      this.data = {};
    }
    return this.data;
  }

  get(key, fallback) {
    return Object.prototype.hasOwnProperty.call(this.data, key) ? this.data[key] : fallback;
  }

  set(key, value) {
    this.data[key] = value;
    return this.flush();
  }

  /**
   * 高频但可以延后的写入（例如拖动窗口时保存位置）。
   * 只更新内存，攒一小段时间再落盘，避免每帧同步写整个 JSON。
   */
  setDeferred(key, value, delay = 400) {
    this.data[key] = value;
    this.dirty = true;
    clearTimeout(this.pendingTimer);
    this.pendingTimer = setTimeout(() => {
      this.pendingTimer = null;
      this.flush();
    }, delay);
  }

  merge(patch) {
    Object.assign(this.data, patch);
    return this.flush();
  }

  flush() {
    clearTimeout(this.pendingTimer);
    this.pendingTimer = null;
    try {
      fs.mkdirSync(this.dir, { recursive: true });
      const tmp = this.file + '.tmp';
      const json = JSON.stringify(this.data);
      fs.writeFileSync(tmp, json, 'utf8');
      fs.renameSync(tmp, this.file);
      this.dirty = false;
      return true;
    } catch (err) {
      this.dirty = true;
      console.error('[store] flush failed', err);
      return false;
    }
  }

  /** 退出前把还没落盘的改动写掉。 */
  flushNow() {
    return this.flush();
  }
}

module.exports = { Store };

'use strict';

const fs = require('node:fs');
const path = require('node:path');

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
      const raw = fs.readFileSync(this.file, 'utf8');
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        this.data = parsed;
        // 启动时把这份确认可解析的数据留一份备份，之后写坏还能回到上一次正常状态。
        try {
          fs.copyFileSync(this.file, this.backupFile);
        } catch {
          /* 备份失败不影响启动 */
        }
      }
    } catch {
      // 文件损坏时先尝试备份，避免用户上千首的资料库被下一次保存直接覆盖。
      try {
        const raw = fs.readFileSync(this.backupFile, 'utf8');
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          this.data = parsed;
          console.warn('[store] recovered from backup');
          return this.data;
        }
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
    this.flush();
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
    this.flush();
  }

  flush() {
    try {
      fs.mkdirSync(this.dir, { recursive: true });
      const tmp = this.file + '.tmp';
      const json = JSON.stringify(this.data);
      fs.writeFileSync(tmp, json, 'utf8');
      fs.renameSync(tmp, this.file);
      this.dirty = false;
    } catch (err) {
      console.error('[store] flush failed', err);
    }
  }

  /** 退出前把还没落盘的改动写掉。 */
  flushNow() {
    if (this.pendingTimer) {
      clearTimeout(this.pendingTimer);
      this.pendingTimer = null;
    }
    this.flush();
  }
}

module.exports = { Store };

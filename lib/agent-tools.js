'use strict';

/**
 * Lumi Agent 2.1 · local tool execution boundary.
 * Model text is never executable. Only registered, sanitized application
 * actions can run. Completion and dispatch are deliberately distinct.
 * This module has no Electron, filesystem, network or process privileges.
 */
const STATUS = Object.freeze({
  COMPLETED: 'completed',
  DISPATCHED: 'dispatched',
  BLOCKED: 'blocked',
  FAILED: 'failed',
  SKIPPED: 'skipped',
  CANCELLED: 'cancelled',
});

const PERMISSION = Object.freeze({
  LOCAL: 'local',
  EXPLICIT: 'explicit-user-intent',
});

function normalizeToolName(value) {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

function createToolRegistry({ tools, sanitize, limit = 4 } = {}) {
  if (typeof sanitize !== 'function') throw new TypeError('sanitize required');
  const definitions = new Map();
  const max = Math.max(1, Math.min(8, Math.trunc(Number(limit)) || 4));
  for (const tool of tools || []) {
    const name = normalizeToolName(tool?.name);
    if (!/^[a-z][a-z0-9-]*$/.test(name) || definitions.has(name)) {
      throw new TypeError('invalid or duplicate tool');
    }
    if (!Object.values(PERMISSION).includes(tool.permission) || typeof tool.run !== 'function') {
      throw new TypeError('tool permission and trusted handler required');
    }
    definitions.set(name, Object.freeze({
      name, group: tool.group || 'local', permission: tool.permission, run: tool.run,
    }));
  }

  function list() {
    return [...definitions.values()].map(({ name, group, permission }) => ({ name, group, permission }));
  }

  async function executeBatch(calls, context = {}) {
    const results = [];
    const seen = new Set();
    const requested = Array.isArray(calls) ? calls.slice(0, max) : [];
    for (const [index, call] of requested.entries()) {
      const rawName = normalizeToolName(call?.action);
      const tool = definitions.get(rawName);
      const receipt = {
        action: rawName && tool ? rawName : 'none', args: {}, index,
        status: STATUS.BLOCKED, reason: 'unregistered-tool',
      };
      if (context.signal?.aborted) {
        results.push({ ...receipt, status: STATUS.CANCELLED, reason: 'aborted' });
        continue;
      }
      if (!tool) {
        results.push(receipt);
        continue;
      }
      let safe;
      try {
        safe = sanitize(rawName, call?.args);
      } catch {
        results.push({ ...receipt, reason: 'invalid-arguments' });
        continue;
      }
      if (!safe || safe.action !== rawName || !safe.args || typeof safe.args !== 'object' || Array.isArray(safe.args)) {
        results.push({ ...receipt, reason: 'invalid-arguments' });
        continue;
      }
      receipt.args = safe.args;
      // The caller, not a model tool argument, supplies explicit user intent.
      if (tool.permission === PERMISSION.EXPLICIT && context.explicitAction !== rawName) {
        results.push({ ...receipt, reason: 'explicit-user-intent-required' });
        continue;
      }
      const key = rawName + ':' + JSON.stringify(safe.args);
      if (seen.has(key)) {
        results.push({ ...receipt, status: STATUS.SKIPPED, reason: 'duplicate' });
        continue;
      }
      seen.add(key);
      try {
        const outcome = await tool.run(safe.args, { signal: context.signal });
        // No optimistic default. A handler must report a known, truthful state.
        if (!outcome || ![STATUS.COMPLETED, STATUS.DISPATCHED, STATUS.FAILED, STATUS.CANCELLED].includes(outcome.status)) {
          results.push({ ...receipt, status: STATUS.FAILED, reason: 'missing-receipt' });
          continue;
        }
        results.push({
          ...receipt,
          status: outcome.status,
          reason: ['renderer-confirmed', 'timeout-unconfirmed', 'player-unavailable', 'player-state-not-confirmed', 'player-disconnected-unconfirmed', 'aborted', 'aborted-after-dispatch'].includes(outcome.reason) ? outcome.reason : outcome.status === STATUS.FAILED ? 'execution-failed' : outcome.status === STATUS.CANCELLED ? 'aborted' : 'ok',
        });
      } catch {
        // Do not echo arbitrary exception text to the UI or conversation.
        results.push({ ...receipt, status: STATUS.FAILED, reason: 'execution-failed' });
      }
    }
    return results;
  }
  return Object.freeze({ list, executeBatch });
}

function acceptedActions(receipts) {
  return receipts
    .filter((r) => r.status === STATUS.COMPLETED || r.status === STATUS.DISPATCHED)
    .map(({ action, args }) => ({ action, args }));
}

/** Existing library cleanup can remove catalog entries and generated caches.
 * Only a narrow affirmative, direct user command authorizes this legacy tool.
 * Text that merely mentions or quotes cleanup, asks a question or negates it is
 * not authority. For any other phrasing the dedicated UI is available.
 */
function explicitLibraryIntent(text) {
  if (typeof text !== 'string') return false;
  const t = text.normalize('NFKC').trim().replace(/[。！!]+$/g, '').trim();
  return /^(?:Lumi[，,\s]*|小露[，,\s]*)?(?:请\s*|帮我\s*|给我\s*|麻烦你\s*|帮忙\s*)?(?:整理|清理|收拾)(?:一下|下)?(?:我的|我)?(?:曲库|歌单|音乐库|收藏)(?:吧)?$/i.test(t);
}

function executionNotice(receipts) {
  if (!Array.isArray(receipts) || !receipts.length) return '';
  const blocked = receipts.filter((r) => r.status === STATUS.BLOCKED);
  const failed = receipts.filter((r) => r.status === STATUS.FAILED);
  const dispatched = receipts.filter((r) => r.status === STATUS.DISPATCHED);
  if (blocked.some((r) => r.reason === 'explicit-user-intent-required')) {
    return '曲库整理未执行：请明确说“整理曲库”，或使用设置中的整理按钮。';
  }
  if (blocked.length || failed.length) {
    return '有指令未能执行，请查看操作结果或重试。';
  }
  if (dispatched.some((r) => r.reason === 'timeout-unconfirmed' || r.reason === 'player-disconnected-unconfirmed')) return '播放器未及时返回确认，不能判断指令是否已执行，请先查看当前状态。';
  if (dispatched.length) return '指令已发送到播放器或相关模块，尚未确认执行结果。';
  return '';
}

module.exports = { STATUS, PERMISSION, createToolRegistry, acceptedActions, explicitLibraryIntent, executionNotice };

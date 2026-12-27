'use strict';
const { QUERIES, sanitizeQueryData } = require('./agent-player-query');
const musicSearch=require('../renderer/agent-music-search');

/**
 * Request/ACK boundary between main process and trusted player renderer.
 * No command retry on timeout: the renderer may already have changed state.
 * Cancellation only cancels waiting and future actions, never claims rollback.
 */
function createPlayerBridge({ getOwner, send, makeId, timeoutMs = 3500, setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  if (![getOwner, send, makeId].every((fn) => typeof fn === 'function')) throw new TypeError('bridge dependencies required');
  const pending = new Map();
  const ALLOWED = new Set(['play', 'pause', 'toggle', 'next', 'prev', 'like', 'mute-toggle', 'volume-up', 'volume-down', 'volume-set', 'volume-cap', 'query-state', 'library-find', 'library-play', 'linked-play']);

  function run(action, args, signal) {
    if (!ALLOWED.has(action)) return Promise.resolve({ status: 'failed', reason: 'unregistered-tool' });
    if(action==='volume-cap'&&(!Number.isInteger(args?.percent)||args.percent<0||args.percent>100))return Promise.resolve({status:'failed',reason:'invalid-arguments'});
    if (action === 'query-state' && !QUERIES.has(args?.query)) return Promise.resolve({ status: 'failed', reason: 'invalid-arguments' });
    if(action==='library-find'&&!musicSearch.validRequest(args)||action==='library-play'&&!/^local-[a-z0-9-]{1,80}$/i.test(args?.id||''))return Promise.resolve({status:'failed',reason:'invalid-arguments'});
    if(action==='linked-play'&&(!/^linked-[a-f0-9]{32}$/.test(args?.track?.id||'')||args.track.provider!=='linked-library'||args.track.stream!=='lumi://linked/'+args.track.id.slice(7)))return Promise.resolve({status:'failed',reason:'invalid-arguments'});
    if (signal?.aborted) return Promise.resolve({ status: 'cancelled', reason: 'aborted' });
    const owner = getOwner();
    if (!owner) return Promise.resolve({ status: 'failed', reason: 'player-unavailable' });
    const id = makeId();
    if (typeof id !== 'string' || !id || pending.has(id)) return Promise.resolve({ status: 'failed', reason: 'execution-failed' });
    return new Promise((resolve) => {
      const entry = { owner, action, query: action === 'query-state' ? args.query : null, cap:action==='volume-cap'?args.percent:null, timer: null, signal, abort: null, finish: null };
      entry.finish = (result) => {
        if (pending.get(id) !== entry) return false;
        pending.delete(id);
        if (entry.timer !== null) clearTimer(entry.timer);
        if (entry.abort) signal?.removeEventListener('abort', entry.abort);
        resolve(result);
        return true;
      };
      entry.abort = () => entry.finish({ status: 'cancelled', reason: 'aborted-after-dispatch' });
      pending.set(id, entry);
      entry.timer = setTimer(() => entry.finish({ status: 'dispatched', reason: 'timeout-unconfirmed' }), action==='linked-play'?Math.max(timeoutMs,12000):timeoutMs);
      signal?.addEventListener('abort', entry.abort, { once: true });
      // Re-check after registering, before acting.
      if (signal?.aborted) { entry.finish({ status: 'cancelled', reason: 'aborted' }); return; }
      try {
        if (!send(owner, { id, action, args })) entry.finish({ status: 'failed', reason: 'player-unavailable' });
      } catch {
        entry.finish({ status: 'failed', reason: 'player-unavailable' });
      }
    });
  }

  function receive(sender, payload) {
    if (!payload || typeof payload.id !== 'string' || typeof payload.ok !== 'boolean') return false;
    const entry = pending.get(payload.id);
    if (!entry || entry.owner !== sender || getOwner() !== sender) return false;
    if(entry.action==='library-find'){const data=payload.ok?musicSearch.sanitize(payload.data):null;return entry.finish(data?{status:'completed',reason:'renderer-confirmed',data}:{status:'failed',reason:'player-state-not-confirmed'});}
    if(entry.action==='volume-cap'){
      const d=payload.data,valid=payload.ok&&Number.isInteger(d?.before)&&d.before>=0&&d.before<=100&&Number.isInteger(d?.after)&&d.after>=0&&d.after<=Math.min(d.before,entry.cap)&&typeof d.muted==='boolean';
      return entry.finish(valid?{status:'completed',reason:'renderer-confirmed',data:{before:d.before,after:d.after,muted:d.muted}}:{status:'failed',reason:'player-state-not-confirmed'});
    }    if (entry.action === 'query-state') {
      const data = payload.ok ? sanitizeQueryData(entry.query, payload.data) : null;
      return entry.finish(data
        ? { status: 'completed', reason: 'renderer-confirmed', data }
        : { status: 'failed', reason: 'player-state-not-confirmed' });
    }
    return entry.finish(payload.ok
      ? { status: 'completed', reason: 'renderer-confirmed' }
      : { status: 'failed', reason: 'player-state-not-confirmed' });
  }

  function closeOwner(owner) {
    for (const entry of [...pending.values()]) {
      if (entry.owner === owner) entry.finish({ status: 'dispatched', reason: 'player-disconnected-unconfirmed' });
    }
  }

  return Object.freeze({ run, receive, closeOwner, pendingCount: () => pending.size });
}

module.exports = { createPlayerBridge };

'use strict';

(function initAgentPlayer(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.LumiAgentPlayer = api;
})(typeof globalThis === 'object' ? globalThis : this, function buildAgentPlayer() {
  const round = (n) => Math.max(0, Math.min(1, Number(Number(n).toFixed(2))));
  const ALLOWED = new Set(['play', 'pause', 'toggle', 'next', 'prev', 'like', 'mute-toggle', 'volume-up', 'volume-down', 'volume-set', 'volume-cap', 'query-state', 'library-find', 'library-play', 'linked-play']);
  const close = (a, b) => Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) < 0.011;

  /**
   * Checks observable renderer state after a trusted local player operation.
   * No access to the DOM or shell in this module: the app injects narrow
   * callbacks. We never infer success merely from invoking a callback.
   */
  function createExecutor({ snapshot, operations, readQuery } = {}) {
    if (typeof snapshot !== 'function' || !operations) throw new TypeError('player adapter required');
    const recent = new Map();

    async function execute(command) {
      if (!command || typeof command.id !== 'string' || !command.id || !ALLOWED.has(command.action)) {
        return { id: typeof command?.id === 'string' ? command.id : '', ok: false };
      }
      if (recent.has(command.id)) {
        // Duplicate delivery is never executed again; return the original result.
        return recent.get(command.id);
      }
      const work = (async () => {
        let ok = false;
        try {
          const before = snapshot();
          const name = command.action;
          const args = command.args && typeof command.args === 'object' ? command.args : {};
          if(name==='library-find'){const data=await operations[name]?.(args);return data?{id:command.id,ok:true,data}:{id:command.id,ok:false};}
          if(name==='linked-play'){const t=args.track;if(!/^linked-[a-f0-9]{32}$/.test(t?.id||'')||t.provider!=='linked-library'||t.stream!=='lumi://linked/'+t.id.slice(7))return {id:command.id,ok:false};const accepted=await operations[name]?.(t);const after=snapshot();return {id:command.id,ok:accepted===true&&after.trackId===t.id&&!after.paused&&after.playing};}
          if(name==='library-play'){if(!/^local-[a-z0-9-]{1,80}$/i.test(args.id||''))return {id:command.id,ok:false};const accepted=await operations[name]?.(args.id);const after=snapshot();return {id:command.id,ok:accepted===true&&after.trackId===args.id&&!after.paused&&after.playing};}
          if (name === 'query-state') {
            const permitted = ['current', 'next', 'queue-count', 'progress', 'volume', 'mode'];
            if (typeof readQuery !== 'function' || !permitted.includes(args.query)) return { id: command.id, ok: false };
            const data = readQuery(args.query);
            return data && typeof data === 'object' ? { id: command.id, ok: true, data } : { id: command.id, ok: false };
          }
          const operation = operations[name];
          if (typeof operation !== 'function') return { id: command.id, ok: false };
          if (name === 'volume-up' || name === 'volume-down') {
            const delta = name === 'volume-up' ? 0.05 : -0.05;
            if (args.delta !== delta) return { id: command.id, ok: false };
            await operation(delta);
            const after = snapshot();
            ok = close(after.volume, round(before.volume + delta)) &&
              close(after.audioVolume, after.volume) && after.muted === after.audioMuted;
          } else if (name === 'volume-set') {
            if (typeof args.volume !== 'number' || !Number.isFinite(args.volume) || args.volume < 0 || args.volume > 1) {
              return { id: command.id, ok: false };
            }
            await operation(args.volume);
            const after = snapshot();
            ok = close(after.volume, round(args.volume)) && close(after.audioVolume, after.volume) && after.muted === after.audioMuted;
          } else if(name==='volume-cap'){
            if(!Number.isInteger(args.percent)||args.percent<0||args.percent>100||!Number.isFinite(before.volume)||!Number.isFinite(before.audioVolume)||before.muted!==before.audioMuted||!close(before.volume,before.audioVolume))return {id:command.id,ok:false};
            // The adapter performs an atomic comparison and only lowers volume.
            await operation(args.percent);
            const after=snapshot(),expected=Math.min(before.volume,before.audioVolume,args.percent/100);
            ok=close(after.volume,expected)&&after.volume<=before.volume+0.00001&&after.audioVolume<=before.audioVolume+0.00001&&close(after.audioVolume,after.volume)&&after.muted===before.muted&&after.audioMuted===before.audioMuted;
            return ok?{id:command.id,ok:true,data:{before:Math.round(before.audioVolume*100),after:Math.round(after.audioVolume*100),muted:after.muted}}:{id:command.id,ok:false};          } else if (name === 'mute-toggle') {
            await operation();
            const after = snapshot();
            ok = after.muted === !before.muted && after.audioMuted === after.muted;
          } else if (name === 'like') {
            if (!before.trackId) return { id: command.id, ok: false };
            await operation();
            const after = snapshot();
            ok = after.trackId === before.trackId && after.liked === !before.liked;
          } else if (name === 'pause') {
            await operation();
            const after = snapshot();
            ok = after.paused && !after.playing;
          } else if (name === 'play' || name === 'toggle') {
            const expectPause = name === 'toggle' && !!before.trackId && (before.pending || !before.paused);
            const accepted=await operation();
            const after = snapshot();
            ok = accepted!==false && (expectPause ? after.paused && !after.playing : !!after.trackId && !after.paused && after.playing);
          } else if (name === 'next' || name === 'prev') {
            if (!before.queueLength) return { id: command.id, ok: false };
            const accepted=await operation();
            const after = snapshot();
            if (name === 'prev' && before.time > 4) {
              ok = accepted!==false && before.trackId === after.trackId && after.time < 1;
            } else {
              const selected = !!after.trackId && (after.trackId !== before.trackId || before.queueLength === 1);
              ok = accepted!==false && selected && !after.paused && after.playing;
            }
          }
        } catch {
          ok = false;
        }
        return { id: command.id, ok: !!ok };
      })();
      recent.set(command.id, work);
      if (recent.size > 128) recent.delete(recent.keys().next().value);
      return work;
    }
    return Object.freeze({ execute });
  }
  return Object.freeze({ createExecutor });
});

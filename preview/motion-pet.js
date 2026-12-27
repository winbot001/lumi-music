'use strict';

(() => {
  const motion = window.lumiMotion;
  const library = window.LumiMotionLibrary;
  const clips = window.LumiPetVideoActions;
  const body = document.body;
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  let reducedAtStart = reduced.matches;
  let mood = 'starry';

  function fit() {
    const side = Math.max(1, Math.min(innerWidth, innerHeight));
    body.style.setProperty('--portrait-scale', String(side / 88));
    body.style.setProperty('--stage-scale', String(side / 98));
  }
  fit();
  window.addEventListener('resize', fit);

  // No idle director, automatic performances, OS integration, speech or microphone.
  motion.setDirectorAuto(false);
  motion.pause();
  motion.setMood(mood);
  const player = clips.createPlayer({
    video: document.getElementById('petActionVideo'),
    body,
    canPlay: () => !document.hidden,
    onActive(active) {
      motion.setVideoPerformanceActive(active);
      if (!active) motion.setMood(mood);
    },
  });

  window.addEventListener('message', event => {
    if (event.source !== window.parent || !event.data || typeof event.data !== 'object') return;
    const { lumiMood, lumiAction } = event.data;
    if (typeof lumiMood === 'string' && library.MOODS.includes(lumiMood)) {
      mood = lumiMood;
      player.stop();
      motion.setMood(mood);
    } else if (typeof lumiAction === 'string' && clips.isAction(lumiAction)) {
      reducedAtStart = reduced.matches;
      player.trigger({kind: 'manual', action: lumiAction});
    }
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) player.stop();
    else motion.setMood(mood);
  });
  reduced.addEventListener('change', event => {
    // A new manual selection can precede delivery of the media query change.
    if (event.matches && !reducedAtStart) player.stop();
    motion.setMood(mood);
  });
  window.addEventListener('pagehide', player.stop);
})();

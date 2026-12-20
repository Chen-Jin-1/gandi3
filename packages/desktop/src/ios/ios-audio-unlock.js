/* Gandi Packager iOS audio unlock. Injected into every frame (including the
 * sandboxed game frame). iOS WebKit keeps a new AudioContext suspended until a
 * user gesture; resume every context created by the page on the first touches. */
(() => {
  'use strict';
  const contexts = new Set();
  for (const name of ['AudioContext', 'webkitAudioContext']) {
    const Original = window[name];
    if (typeof Original !== 'function' || Original.__gandiUnlock) continue;
    const Wrapped = function (...args) {
      const context = new Original(...args);
      contexts.add(context);
      return context;
    };
    Wrapped.prototype = Original.prototype;
    Object.setPrototypeOf(Wrapped, Original);
    Object.defineProperty(Wrapped, '__gandiUnlock', {value: true});
    try {window[name] = Wrapped;} catch {}
  }
  const unlock = () => {
    for (const context of contexts) {
      if (context.state === 'closed') {contexts.delete(context); continue;}
      if (context.state !== 'running') {
        try {
          // A one-sample silent buffer started inside the gesture unlocks output.
          const source = context.createBufferSource();
          source.buffer = context.createBuffer(1, 1, 22050);
          source.connect(context.destination); source.start(0);
        } catch {}
        context.resume().catch(() => {});
      }
    }
  };
  for (const type of ['touchstart', 'touchend', 'pointerdown', 'pointerup', 'mousedown', 'keydown']) {
    addEventListener(type, unlock, {capture: true, passive: true});
  }
  document.addEventListener('visibilitychange', () => {if (document.visibilityState === 'visible') unlock();});
})();

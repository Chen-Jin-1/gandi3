/* Gandi Packager iOS host bridge. Injected by WKUserScript into the trusted
 * main frame only; the sandboxed game frame never receives blockDesktop. */
(() => {
  'use strict';
  if (window !== window.top) return;
  const handler = window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.blockDesktop;
  if (!handler) return;
  const call = (operation, payload = null) => handler.postMessage({operation, payload});
  Object.defineProperty(window, 'blockDesktop', {configurable: false, writable: false, value: Object.freeze({
    appState: () => call('app.state'),
    appControl: (operation, payload) => call(String(operation || ''), payload ?? null),
    onVisibility: callback => {
      const listener = event => {if (typeof event.detail === 'boolean') callback(event.detail);};
      addEventListener('block:ios-visibility', listener);
      return () => removeEventListener('block:ios-visibility', listener);
    }
  })});
})();

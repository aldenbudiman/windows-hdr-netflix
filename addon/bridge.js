// HDR button for Netflix - bridge (runs in the add-on's own space on netflix.com).
// The page part can't use the add-on's APIs, so it posts requests here. This passes them
// to the background part, and passes answers and HDR changes back to the page.
(() => {
  'use strict';
  const ALLOWED = new Set(['hello', 'set', 'own', 'log', 'win']);
  let port = null;
  let dead = false;

  const toPage = (o) => window.postMessage(Object.assign({ source: 'hdrbtn-bridge' }, o), location.origin);

  function connect() {
    if (port || dead) return port;
    try {
      port = chrome.runtime.connect({ name: 'hdrbtn' });
    } catch (e) {
      dead = true; // the add-on was reloaded or removed; the page needs a reload to use it again
      port = null;
      return null;
    }
    port.onMessage.addListener((m) => {
      if (!m) return;
      if (m.push) toPage({ push: m.push });
      else if (typeof m.id === 'number') toPage({ id: m.id, reply: m.reply });
    });
    port.onDisconnect.addListener(() => {
      void chrome.runtime.lastError;
      port = null;
      // The background part was restarted: reconnect and let the page refresh its state.
      setTimeout(() => {
        if (!port && connect()) toPage({ push: { kind: 'reconnected' } });
      }, 1000);
    });
    return port;
  }
  connect();

  window.addEventListener('message', (ev) => {
    if (ev.source !== window) return;
    const d = ev.data;
    if (!d || d.source !== 'hdrbtn-page' || typeof d.id !== 'number' || !d.msg || !ALLOWED.has(d.msg.cmd)) return;
    const p = connect();
    if (!p) { toPage({ id: d.id, reply: { ok: false, error: 'add-on not available' } }); return; }
    try {
      p.postMessage(Object.assign({}, d.msg, { id: d.id }));
    } catch (e) {
      port = null;
      toPage({ id: d.id, reply: { ok: false, error: String(e) } });
    }
  });
})();

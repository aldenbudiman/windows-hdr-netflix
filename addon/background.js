// HDR button for Netflix - background part.
// Keeps one connection to the helper program (HDRNetflixHost.exe) while Netflix is open,
// passes requests from the Netflix page to it, passes HDR changes back to the page, and
// turns HDR off when the Netflix app is closed while HDR was on because of this add-on.
'use strict';

const HOST = 'com.hdrbutton.netflix';
const CLOSE_DELAY = 8000; // a reload reconnects well within this

let native = null;
let nativeSeq = 0;
const waiting = new Map();
const pages = new Set();
let closeTimer = null;

function post(port, msg) {
  try { port.postMessage(msg); } catch (e) { /* page already gone */ }
}

function connectNative() {
  if (native) return native;
  let port;
  try { port = chrome.runtime.connectNative(HOST); } catch (e) { return null; }
  native = port;
  port.onMessage.addListener((m) => {
    if (!m) return;
    if (m.push) {
      const push = { kind: m.push, hdr: m.hdr, auto: m.auto };
      for (const p of pages) post(p, { push });
      return;
    }
    const cb = waiting.get(m.id);
    if (cb) { waiting.delete(m.id); cb(m); }
  });
  port.onDisconnect.addListener(() => {
    const error = (chrome.runtime.lastError && chrome.runtime.lastError.message) || 'helper stopped';
    if (native === port) native = null;
    const cbs = Array.from(waiting.values());
    waiting.clear();
    for (const cb of cbs) cb({ ok: false, error });
  });
  return port;
}

function toHost(msg, timeout) {
  return new Promise((resolve) => {
    const port = connectNative();
    if (!port) { resolve({ ok: false, error: 'helper not available' }); return; }
    const id = ++nativeSeq;
    const timer = setTimeout(() => {
      if (waiting.delete(id)) resolve({ ok: false, error: 'helper did not answer' });
    }, timeout || 15000);
    waiting.set(id, (r) => { clearTimeout(timer); resolve(r); });
    try { port.postMessage(Object.assign({}, msg, { id })); }
    catch (e) { waiting.delete(id); clearTimeout(timer); resolve({ ok: false, error: String(e) }); }
  });
}

// "owned" = HDR is on because this add-on turned it on. Kept in session storage so it
// survives the background part being restarted.
async function getOwned() {
  try { return !!(await chrome.storage.session.get({ owned: false })).owned; } catch (e) { return false; }
}
async function putOwned(on) {
  try { await chrome.storage.session.set({ owned: !!on }); } catch (e) { /* ignore */ }
}

async function handle(m, port) {
  switch (m.cmd) {
    case 'hello': {
      const r = await toHost({ cmd: 'status' });
      const owned = await getOwned();
      if (r.ok) toHost({ cmd: 'own', on: owned }); // a new helper process starts out not knowing
      return Object.assign({}, r, { owned });
    }
    case 'set':
      return toHost({ cmd: 'set', on: !!m.on }, 20000);
    case 'own':
      await putOwned(!!m.on);
      return toHost({ cmd: 'own', on: !!m.on });
    case 'log':
      return toHost({ cmd: 'log', line: String(m.line || '').slice(0, 600) });
    case 'win': {
      // Make the Netflix window itself full screen (or restore it). Unlike the page's own
      // full screen, this survives a reload.
      const tab = port.sender && port.sender.tab;
      const state = m.state;
      if (!tab || !['fullscreen', 'maximized', 'normal'].includes(state)) return { ok: false, error: 'bad request' };
      try {
        await chrome.windows.update(tab.windowId, { state });
        return { ok: true };
      } catch (e) {
        return { ok: false, error: String((e && e.message) || e) };
      }
    }
    default:
      return { ok: false, error: 'unknown command' };
  }
}

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== 'hdrbtn') return;
  pages.add(port);
  if (closeTimer) { clearTimeout(closeTimer); closeTimer = null; }
  port.onMessage.addListener((m) => {
    if (!m || typeof m.id !== 'number' || typeof m.cmd !== 'string') return;
    handle(m, port).then(
      (reply) => post(port, { id: m.id, reply }),
      (e) => post(port, { id: m.id, reply: { ok: false, error: String(e) } })
    );
  });
  port.onDisconnect.addListener(() => {
    void chrome.runtime.lastError;
    pages.delete(port);
    if (!pages.size && !closeTimer) closeTimer = setTimeout(allClosed, CLOSE_DELAY);
  });
});

// No Netflix page has been open for a few seconds: the app was closed.
async function allClosed() {
  closeTimer = null;
  if (pages.size) return;
  if (await getOwned()) {
    await toHost({ cmd: 'log', line: '[add-on] Netflix was closed: turning HDR off' });
    await toHost({ cmd: 'set', on: false }, 20000);
    await putOwned(false);
    await toHost({ cmd: 'own', on: false });
  }
  if (!pages.size && native) {
    try { native.disconnect(); } catch (e) { /* ignore */ }
    native = null;
  }
}

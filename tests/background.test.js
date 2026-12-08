// Offline test for background.js with fake Edge extension APIs and a fake helper program.
'use strict';
const vm = require('vm');
const fs = require('fs');
const path = require('path');
const SRC = fs.readFileSync(path.join(__dirname, '..', 'addon', 'background.js'), 'utf8');
const flush = () => new Promise((r) => setImmediate(r));
let pass = 0, fail = 0;
const check = (n, c, d) => { if (c) { pass++; console.log('  PASS ' + n); } else { fail++; console.log('  FAIL ' + n + (d !== undefined ? ' -> ' + JSON.stringify(d) : '')); } };

let t = 0; let q = []; let seq = 0;
const addT = (fn, ms) => { const id = ++seq; q.push({ id, at: t + (ms || 0), fn }); return id; };
const clearT = (id) => { q = q.filter((x) => x.id !== id); };
async function advance(ms) {
  const end = t + ms;
  await flush();
  for (;;) {
    q.sort((a, b) => a.at - b.at || a.id - b.id);
    const n = q[0];
    if (!n || n.at > end) break;
    q.shift(); t = n.at; n.fn(); await flush();
  }
  t = end; await flush();
}
const ev = () => { const l = []; return { addListener: (f) => l.push(f), fire: (...a) => l.slice().forEach((f) => f(...a)) }; };

// fake helper program
const host = { hdr: 0, auto: true, got: [], connects: 0, disconnects: 0 };
let nativePort = null;
function connectNative(name) {
  host.connects++;
  const onMessage = ev(), onDisconnect = ev();
  const port = {
    name, onMessage, onDisconnect,
    postMessage(m) {
      host.got.push(JSON.parse(JSON.stringify(m)));
      addT(() => {
        let r = { id: m.id, ok: true };
        if (m.cmd === 'status') Object.assign(r, { hdr: host.hdr, auto: host.auto });
        if (m.cmd === 'set') { host.hdr = m.on ? 1 : 0; r.hdr = host.hdr; }
        onMessage.fire(r);
      }, 50);
    },
    disconnect() { host.disconnects++; nativePort = null; }
  };
  nativePort = port;
  return port;
}
const session = {};
const winCalls = [];
const onConnect = ev();
const chrome = {
  runtime: { onConnect, connectNative, lastError: undefined },
  storage: { session: {
    get: async (defs) => Object.assign({}, defs, session),
    set: async (o) => { Object.assign(session, o); }
  } },
  windows: { update: async (id, info) => { winCalls.push([id, info.state]); return {}; } }
};
const ctx = { chrome, setTimeout: addT, clearTimeout: clearT, console };
vm.createContext(ctx);
vm.runInContext(SRC, ctx, { filename: 'background.js' });

function pagePort(windowId) {
  const onMessage = ev(), onDisconnect = ev();
  const got = [];
  const port = { name: 'hdrbtn', sender: { tab: { id: 1, windowId } }, onMessage, onDisconnect, got, postMessage: (m) => got.push(JSON.parse(JSON.stringify(m))) };
  onConnect.fire(port);
  return port;
}
const reply = (port, id) => { const m = port.got.find((x) => x.id === id); return m && m.reply; };

(async () => {
  console.log('# relay, ownership, pushes, window, close');
  let page = pagePort(7);
  page.onMessage.fire({ id: 1, cmd: 'hello' });
  await advance(500);
  const h = reply(page, 1);
  check('hello reaches the helper and answers', h && h.ok && h.hdr === 0 && h.auto === true && h.owned === false, h);
  check('syncs ownership to a new helper', host.got.some((m) => m.cmd === 'own' && m.on === false));
  page.onMessage.fire({ id: 2, cmd: 'set', on: true });
  await advance(500);
  check('switch request answered', reply(page, 2) && reply(page, 2).hdr === 1, reply(page, 2));
  page.onMessage.fire({ id: 3, cmd: 'own', on: true });
  await advance(500);
  check('ownership stored', session.owned === true);
  nativePort.onMessage.fire({ push: 'state', hdr: 0, auto: true });
  await advance(10);
  const push = page.got.find((m) => m.push);
  check('HDR changes are passed to the page', push && push.push.kind === 'state' && push.push.hdr === 0, push);
  page.onMessage.fire({ id: 4, cmd: 'win', state: 'fullscreen' });
  await advance(100);
  check('window made full screen (right window)', winCalls.length === 1 && winCalls[0][0] === 7 && winCalls[0][1] === 'fullscreen', winCalls);
  page.onMessage.fire({ id: 5, cmd: 'win', state: 'minimized' });
  await advance(100);
  check('other window states refused', reply(page, 5) && reply(page, 5).ok === false && winCalls.length === 1);
  page.onMessage.fire({ id: 6, cmd: 'nonsense' });
  await advance(100);
  check('unknown commands refused', reply(page, 6) && reply(page, 6).ok === false);

  // a reload: the page disconnects and a new one connects quickly -> nothing happens
  host.got.length = 0;
  page.onDisconnect.fire();
  await advance(2000);
  page = pagePort(7);
  await advance(10000);
  check('a reload does not turn HDR off', !host.got.some((m) => m.cmd === 'set'), host.got);

  // the app is closed: after a few seconds, HDR off (it was turned on by the add-on)
  page.onDisconnect.fire();
  await advance(7000);
  check('waits a few seconds after the app closes', !host.got.some((m) => m.cmd === 'set'));
  await advance(2000);
  const off = host.got.find((m) => m.cmd === 'set');
  check('then turns HDR off', off && off.on === false, host.got);
  check('and forgets ownership', session.owned === false);
  check('and lets the helper exit', host.disconnects === 1);

  // closed again while not owned: nothing to do
  host.got.length = 0;
  page = pagePort(7);
  page.onMessage.fire({ id: 1, cmd: 'hello' });
  await advance(500);
  page.onDisconnect.fire();
  await advance(10000);
  check('closing when HDR was not turned on by the add-on: nothing switched', !host.got.some((m) => m.cmd === 'set'), host.got);

  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})();

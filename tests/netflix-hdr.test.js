// Offline test harness for netflix-hdr.js: runs the real script in a simulated Netflix page
// (fake window, document, player, helper program and a virtual clock) and checks scenarios.
'use strict';
const vm = require('vm');
const fs = require('fs');
const path = require('path');
const SRC = fs.readFileSync(path.join(__dirname, '..', 'addon', 'netflix-hdr.js'), 'utf8');
const VERBOSE = process.argv.includes('-v');

const flush = () => new Promise((r) => setImmediate(r));
let errors = [];
let pass = 0, fail = 0;
function check(name, cond, detail) {
  if (cond) { pass++; console.log('  PASS ' + name); }
  else { fail++; console.log('  FAIL ' + name + (detail !== undefined ? '  -> ' + JSON.stringify(detail) : '')); }
}

class Clock {
  constructor() { this.t = 1765000000000; this.q = []; this.seq = 0; }
  now() { return this.t; }
  add(owner, fn, ms, every, args) {
    const id = ++this.seq;
    this.q.push({ id, owner, at: this.t + Math.max(0, Number(ms) || 0), fn, every: every || 0, args: args || [] });
    return id;
  }
  clear(id) { const i = this.q.findIndex((x) => x.id === id); if (i >= 0) this.q.splice(i, 1); }
  purge(owner) { this.q = this.q.filter((x) => x.owner !== owner); }
  async advance(ms) {
    const end = this.t + ms;
    await flush();
    for (let guard = 0; guard < 500000; guard++) {
      this.q.sort((a, b) => a.at - b.at || a.id - b.id);
      const next = this.q[0];
      if (!next || next.at > end) break;
      this.t = Math.max(this.t, next.at);
      if (next.every) next.at += next.every; else this.q.shift();
      try { next.fn(...next.args); } catch (e) { console.log('  !! timer threw: ' + ((e && e.stack) || e)); errors.push(e); }
      await flush();
    }
    this.t = end;
    await flush();
  }
}

class MemStorage {
  constructor() { this.m = new Map(); }
  getItem(k) { return this.m.has(k) ? this.m.get(k) : null; }
  setItem(k, v) { this.m.set(k, String(v)); }
  removeItem(k) { this.m.delete(k); }
}

let world;
function freshWorld() {
  if (world && world.page) world.page.unload();
  world = {
    clock: new Clock(),
    session: new MemStorage(),
    local: new MemStorage(),
    host: { hdr: 0, auto: true, owned: false, calls: [], logs: [], setDelay: 700, setFail: null },
    win: { mode: 'max', focused: true },
    winCalls: [],
    winOk: true,
    page: null,
    pageSeq: 0
  };
}
const wait = (ms) => new Promise((r) => world.clock.add('world', r, ms));

function makeEl(tag) {
  const el = {
    tagName: tag, style: {}, children: [], parentNode: null, textContent: '',
    appendChild(c) { if (c.parentNode) c.parentNode.removeChild(c); c.parentNode = el; el.children.push(c); return c; },
    removeChild(c) { el.children = el.children.filter((x) => x !== c); c.parentNode = null; return c; }
  };
  return el;
}
function dispatch(map, type, ev) {
  for (const fn of (map[type] || []).slice()) {
    try { fn(ev); } catch (e) { console.log('  !! listener threw: ' + ((e && e.stack) || e)); errors.push(e); }
  }
}
function fakeResponse(json) {
  return {
    ok: true, status: 200,
    headers: { get: () => 'application/json' },
    clone() { return fakeResponse(json); },
    json: async () => JSON.parse(JSON.stringify(json)),
    text: async () => JSON.stringify(json)
  };
}

function loadPage(pathname, opts = {}) {
  const w = world;
  if (w.page) w.page.unload();
  const owner = 'page' + (++w.pageSeq);
  const listeners = {};
  const docListeners = {};
  const page = { owner, dead: false, replaced: [], fetches: [], label: false, playerExists: false, capResult: null, respond: null };
  const ctx = {};
  ctx.window = ctx;
  ctx.self = ctx;
  ctx.console = console;
  ctx.Date = class extends Date { static now() { return w.clock.now(); } };
  ctx.setTimeout = (fn, ms, ...a) => (page.dead ? 0 : w.clock.add(owner, fn, ms, 0, a));
  ctx.clearTimeout = (id) => w.clock.clear(id);
  ctx.setInterval = (fn, ms, ...a) => (page.dead ? 0 : w.clock.add(owner, fn, ms, Math.max(1, Number(ms) || 1), a));
  ctx.clearInterval = (id) => w.clock.clear(id);
  ctx.URL = URL;
  ctx.AbortController = AbortController;
  const [p0, s0] = pathname.split('?');
  ctx.location = {
    origin: 'https://www.netflix.com', pathname: p0, search: s0 ? '?' + s0 : '',
    get href() { return this.origin + this.pathname + this.search; },
    replace(u) { page.replaced.push(u); }
  };
  const navTo = (u) => { const x = new URL(u, ctx.location.href); ctx.location.pathname = x.pathname; ctx.location.search = x.search; };
  ctx.history = { pushState(s, t, u) { navTo(u); }, replaceState(s, t, u) { if (u) navTo(u); } };
  ctx.screen = { width: 1920, height: 1080, availWidth: 1920, availHeight: 1032 };
  const geom = () => {
    const m = w.win.mode;
    if (doc.fullscreenElement || m === 'winfs') return { ow: 1920, oh: 1080, iw: 1920, ih: 1080, sx: 0, sy: 0 };
    if (m === 'max') return { ow: 1920, oh: 1032, iw: 1920, ih: 1000, sx: 0, sy: 0 };
    if (m === 'half') return { ow: 968, oh: 1040, iw: 968, ih: 1008, sx: -4, sy: 0 };
    return { ow: 157, oh: 25, iw: 1920, ih: 1000, sx: -16000, sy: -16000 }; // minimized
  };
  for (const [k, g] of [['outerWidth', 'ow'], ['outerHeight', 'oh'], ['innerWidth', 'iw'], ['innerHeight', 'ih'], ['screenX', 'sx'], ['screenY', 'sy']]) {
    Object.defineProperty(ctx, k, { get: () => geom()[g], configurable: true });
  }
  ctx.sessionStorage = w.session;
  ctx.localStorage = w.local;
  ctx.addEventListener = (type, fn) => (listeners[type] = listeners[type] || []).push(fn);
  ctx.removeEventListener = () => {};
  ctx.postMessage = (data) => {
    if (page.dead) return;
    const clone = JSON.parse(JSON.stringify(data));
    w.clock.add(owner, () => { if (!page.dead) dispatch(listeners, 'message', { source: page.G, data: clone, origin: 'https://www.netflix.com' }); }, 0);
  };
  const body = makeEl('BODY');
  const doc = {
    readyState: 'complete',
    get visibilityState() { return w.win.mode === 'min' || w.win.covered ? 'hidden' : 'visible'; },
    fullscreenElement: null,
    body,
    hasFocus: () => w.win.focused && w.win.mode !== 'min',
    createElement: (tag) => makeEl(String(tag).toUpperCase()),
    querySelector: (sel) => (page.label && /player-feature-badge-hdr/.test(sel) ? makeEl('SPAN') : null),
    addEventListener: (type, fn) => (docListeners[type] = docListeners[type] || []).push(fn),
    exitFullscreen: () => {
      page.exitFsCalls = (page.exitFsCalls || 0) + 1;
      doc.fullscreenElement = null;
      w.clock.add(owner, () => dispatch(docListeners, 'fullscreenchange', {}), 0);
      return Promise.resolve();
    }
  };
  ctx.document = doc;
  ctx.XMLHttpRequest = function () {};
  ctx.XMLHttpRequest.prototype = { open() {}, setRequestHeader() {}, send() {} };
  ctx.MSMediaKeys = {
    isTypeSupportedWithFeatures(ks, type) {
      if (!/hdr=1/.test(type)) return 'probably';
      if (page.capResult != null) return page.capResult;
      return w.host.hdr === 1 ? 'probably' : '';
    }
  };
  ctx.fetch = async function (url, init) {
    page.fetches.push({ url: String(url), body: init && init.body, headers: init && init.headers });
    const res = page.respond ? page.respond(String(url), init && init.body) : { data: {} };
    return fakeResponse(res);
  };
  const player = {
    t: 0, state: 'loading', ready: false, pi_itshdr: false, seeks: [], pauses: 0, plays: 0, snap: null,
    getCurrentTime() { return this.t; },
    isPlaying() { return this.state === 'playing'; },
    isPaused() { return this.state === 'paused'; },
    isReady() { return this.ready; },
    pause() { if (this.state === 'playing') { this.state = 'paused'; this.pauses++; } },
    play() { this.state = 'playing'; this.plays++; },
    seek(ms) { this.seeks.push(ms); this.t = this.snap ? this.snap(ms) : ms; },
    getAdditionalLogInfo() { return { playerver: 'x', pi_itshdr: this.pi_itshdr, pi_itsdv: false }; }
  };
  ctx.netflix = {
    appContext: { state: { playerApp: { getAPI: () => ({ videoPlayer: {
      getAllPlayerSessionIds: () => (page.playerExists ? ['watch-abc'] : []),
      getVideoPlayerBySessionId: () => player
    } }) } } },
    reactContext: opts.reactContext || { models: {} }
  };
  // The fake bridge + background + helper program.
  ctx.addEventListener('message', (ev) => {
    const d = ev.data;
    if (!d || d.source !== 'hdrbtn-page') return;
    hostHandle(d.msg).then((reply) => ctx.postMessage({ source: 'hdrbtn-bridge', id: d.id, reply }));
  });
  // The movie plays on.
  w.clock.add(owner, () => { if (page.playerExists && player.state === 'playing') player.t += 250; }, 250, 250);

  page.ctx = ctx;
  page.doc = doc;
  page.player = player;
  page.api = null;
  page.after = (ms, fn) => w.clock.add(owner, fn, ms);
  page.unload = () => { page.dead = true; w.clock.purge(owner); };
  page.push = () => ctx.postMessage({ source: 'hdrbtn-bridge', push: { kind: 'state', hdr: w.host.hdr, auto: w.host.auto } });
  page.setWin = (mode) => {
    const wasHidden = doc.visibilityState === 'hidden';
    w.win.mode = mode;
    dispatch(listeners, 'resize', {});
    if (wasHidden !== (doc.visibilityState === 'hidden')) dispatch(docListeners, 'visibilitychange', {});
  };
  page.focus = (on) => { w.win.focused = on; dispatch(listeners, on ? 'focus' : 'blur', {}); };
  page.enterHtmlFs = () => {
    doc.fullscreenElement = makeEl('DIV');
    body.appendChild(doc.fullscreenElement);
    dispatch(docListeners, 'fullscreenchange', {});
  };
  page.key = (key) => dispatch(listeners, 'keydown', { key });
  page.capCheck = (result) => {
    if (result !== undefined) page.capResult = result ? 'probably' : '';
    ctx.MSMediaKeys.isTypeSupportedWithFeatures('com.microsoft.playready.recommendation.3000', 'video/mp4;codecs="hvc1,mp4a";features="decode-res-x=3840,hdr=1"');
  };
  page.note = () => {
    const find = (el) => { for (const c of el.children) { if (c.children && c.children.length === 2 && c.children[1].textContent) return c.children[1].textContent; const r = find(c); if (r) return r; } return null; };
    return find(body);
  };

  ctx.__hdrButtonTest = {};
  vm.createContext(ctx);
  page.G = vm.runInContext('globalThis', ctx); // what "window" is inside the sandbox
  vm.runInContext(SRC, ctx, { filename: 'netflix-hdr.js' });
  page.api = ctx.__hdrButtonTest.api;
  w.page = page;
  return page;
}

async function hostHandle(m) {
  const h = world.host;
  h.calls.push(JSON.parse(JSON.stringify(m)));
  switch (m.cmd) {
    case 'hello': return { ok: true, hdr: h.hdr, auto: h.auto, owned: h.owned };
    case 'set':
      await wait(h.setDelay);
      if (h.setFail) return { ok: false, hdr: h.hdr, error: h.setFail };
      h.hdr = m.on ? 1 : 0;
      return { ok: true, hdr: h.hdr };
    case 'own': h.owned = !!m.on; return { ok: true };
    case 'log': h.logs.push(m.line); if (VERBOSE) console.log('      log: ' + m.line); return { ok: true };
    case 'win':
      world.winCalls.push(m.state);
      if (!world.winOk) return { ok: false, error: 'not allowed' };
      world.win.mode = m.state === 'fullscreen' ? 'winfs' : m.state === 'maximized' ? 'max' : 'half';
      return { ok: true };
    default: return { ok: false, error: 'unknown command' };
  }
}

// ---------------------------------------------------------------- helpers
const SPIDER = '82647423';
const HDR_B = ['OFFLINE_DOWNLOAD_AVAILABLE', 'VIDEO_HD', 'VIDEO_ULTRA_HD', 'VIDEO_DOLBY_VISION', 'VIDEO_HDR', 'VIDEO_HDR10_PLUS', 'AUDIO_DOLBY_ATMOS'];
const SDR_B = ['VIDEO_HD', 'VIDEO_ULTRA_HD', 'AUDIO_FIVE_DOT_ONE'];
const sets = () => world.host.calls.filter((c) => c.cmd === 'set');
const lastSet = () => { const s = sets(); return s[s.length - 1]; };
const logs = () => world.host.logs.join('\n');
const resume = () => JSON.parse(world.session.getItem('hdrbtn.resume') || 'null');
const advance = (ms) => world.clock.advance(ms);
const hoverJson = (id, badges, type) => ({ data: { unifiedEntities: [{ __typename: type || 'Movie', unifiedEntityId: 'Video:' + id, videoId: Number(id), title: 'T' + id, playbackBadges: badges }] } });
async function hover(page, id, badges) {
  page.respond = () => hoverJson(id, badges);
  await page.ctx.fetch('https://web.prod.cloud.netflix.com/graphql', {
    method: 'POST', credentials: 'include',
    headers: { 'content-type': 'application/json', 'x-netflix.context.operation-name': 'MiniModalQuery' },
    body: JSON.stringify({ operationName: 'MiniModalQuery', variables: { videoIds: [Number(id)], opaqueImageFormat: 'WEBP' }, extensions: { persistedQuery: { id: 'pq-' + 82647, version: 102 } } })
  });
  await advance(50);
}
function seedCache(extra) {
  const day = Math.floor(world.clock.now() / 864e5);
  world.local.setItem('hdrbtn.titles.v1', JSON.stringify(Object.assign({ [SPIDER]: [1, day, 0], '81000001': [0, day, 0], '83000003': [1, day, 0] }, extra || {})));
}
async function watching({ hdr = 1, can = true, t = 1000000, owned = true, mode = 'max', id = SPIDER } = {}) {
  freshWorld();
  world.host.hdr = hdr;
  world.host.owned = owned;
  world.win.mode = mode;
  seedCache();
  const p = loadPage('/watch/' + id);
  p.capCheck(can);
  p.playerExists = true; p.player.ready = true; p.player.pi_itshdr = can; p.player.t = t; p.player.state = 'playing';
  await advance(3000);
  world.host.calls.length = 0;
  return p;
}

async function scenario(name, fn) {
  console.log('\n# ' + name);
  errors = [];
  try { await fn(); } catch (e) { fail++; console.log('  FAIL threw: ' + ((e && e.stack) || e)); }
  if (errors.length) { fail++; console.log('  FAIL errors inside the script: ' + errors.length); }
}

// ---------------------------------------------------------------- scenarios
(async () => {
  await scenario('A. Press Play on an HDR title from the browse page (maximized, HDR off)', async () => {
    freshWorld();
    let p = loadPage('/browse');
    p.capCheck(); // Netflix's own check at page load, with HDR off -> no HDR
    await advance(1000);
    check('connected to the helper', p.api.S.hostOk && p.api.S.hdr === 0, p.api.S);
    await hover(p, SPIDER, HDR_B);
    await hover(p, '81000001', SDR_B);
    check('remembers Spider-Man as HDR', p.api.titleHdr(SPIDER) === true);
    check('remembers the other title as not HDR', p.api.titleHdr('81000001') === false);
    const tpl = p.api.loadTemplate();
    check('learned the hover-card request', tpl && tpl.op === 'MiniModalQuery' && tpl.id === SPIDER, tpl && { op: tpl.op, id: tpl.id });
    check('no switching on the browse page', sets().length === 0);
    await advance(3000); // browsing a little
    p.ctx.history.pushState({}, '', '/watch/' + SPIDER + '?trackId=123');
    p.after(1200, () => { p.playerExists = true; });
    p.after(2500, () => { p.player.ready = true; p.player.t = 469000; p.player.state = 'playing'; });
    await advance(300);
    check('turns HDR on right after Play', sets().length === 1 && lastSet().on === true, sets());
    await advance(3000);
    check('reloads once for the HDR stream', p.replaced.length === 1, p.replaced);
    check('reload keeps the address (no ?t=)', p.replaced[0] && !/[?&]t=/.test(p.replaced[0]) && /trackId=123/.test(p.replaced[0]), p.replaced[0]);
    check('remembers HDR was turned on by the add-on', world.host.owned === true);
    const r = resume();
    check('saved resume info (movie was starting: no position)', r && r.id === SPIDER && r.pos === null && r.wasPlaying === true, r);

    // ---- B. the page after the reload
    p = loadPage('/watch/' + SPIDER + '?trackId=123');
    p.capCheck(); // HDR is on now -> Netflix says HDR ok
    p.after(1500, () => { p.playerExists = true; p.player.ready = true; p.player.pi_itshdr = true; p.player.t = 469000; p.player.state = 'playing'; });
    await advance(8000);
    check('B: no more switching after the reload', sets().length === 1, sets());
    check('B: no second reload', p.replaced.length === 0, p.replaced);
    check('B: resume info used up', resume() === null);
    check('B: movie playing', p.player.state === 'playing');
  });

  await scenario('C. Half screen for 10 s -> normal screen + reload, resume at the spot', async () => {
    let p = await watching({ hdr: 1, can: true, t: 2000000 });
    p.setWin('half');
    await advance(9000);
    check('waits ~10 s before switching', sets().length === 0, sets());
    await advance(2000);
    check('turns HDR off', lastSet() && lastSet().on === false, sets());
    check('paused during the switch', p.player.pauses >= 1);
    await advance(2000);
    check('reloads for the normal stream', p.replaced.length === 1);
    const r = resume();
    check('saved the position', r && Math.abs(r.pos - p.player.t) < 1000 && r.wasPlaying === true && r.hdr === 0, r);
    check('no longer "owned"', world.host.owned === false);
    // after the reload, Netflix comes back 4 s early (keyframe): no jump needed
    const saved = r.pos;
    p = loadPage('/watch/' + SPIDER);
    p.capCheck();
    p.after(1500, () => { p.playerExists = true; p.player.ready = true; p.player.pi_itshdr = false; p.player.t = saved - 4000; p.player.state = 'playing'; });
    await advance(8000);
    check('no jump when Netflix is within a few seconds', p.player.seeks.length === 0, p.player.seeks);
    await advance(30000);
    check('stays in normal mode while half screen', sets().length === 1, sets());
    check('no reload loop', p.replaced.length === 0);
  });

  await scenario('C2. After a reload Netflix comes back 30 s early -> jumps to the spot', async () => {
    let p = await watching({ hdr: 1, can: true, t: 3000000 });
    p.setWin('half');
    await advance(13000);
    const r = resume();
    p = loadPage('/watch/' + SPIDER);
    p.capCheck();
    p.after(1500, () => { p.playerExists = true; p.player.ready = true; p.player.t = r.pos - 30000; p.player.state = 'playing'; });
    await advance(9000);
    check('jumped to the saved spot', p.player.seeks.length >= 1 && Math.abs(p.player.seeks[0] - r.pos) < 1, { seeks: p.player.seeks, pos: r.pos });
  });

  await scenario('D. Back to maximized from half screen -> pause, HDR on, reload', async () => {
    const p = await watching({ hdr: 0, can: false, t: 2500000, owned: false, mode: 'half' });
    p.setWin('max');
    await advance(1000);
    check('waits a moment', sets().length === 0);
    await advance(1500);
    check('turns HDR on', lastSet() && lastSet().on === true, sets());
    check('paused first', p.player.pauses === 1);
    await advance(1500);
    check('reloads for the HDR stream', p.replaced.length === 1);
    check('resume will continue playing', resume() && resume().wasPlaying === true);
  });

  await scenario('E. Minimize -> HDR off without reload; restore -> HDR on without reload', async () => {
    const p = await watching({ hdr: 1, can: true });
    p.setWin('min');
    await advance(4000);
    check('waits a few seconds', sets().length === 0);
    await advance(2000);
    check('turns HDR off', lastSet() && lastSet().on === false);
    check('no reload while minimized', p.replaced.length === 0);
    check('did not pause (she might be listening)', p.player.pauses === 0);
    p.setWin('max');
    await advance(2500);
    check('turns HDR back on', lastSet().on === true, sets());
    check('no reload (stream is still HDR)', p.replaced.length === 0);
    await advance(3500);
    check('movie continues after the blink', p.player.state === 'playing' && p.player.plays >= 1);
  });

  await scenario('E2. Covered by another app / clicked into another app -> treated like half screen', async () => {
    const p = await watching({ hdr: 1, can: true });
    p.focus(false);
    await advance(11000);
    check('turns HDR off after ~10 s in the background', lastSet() && lastSet().on === false);
    await advance(2000);
    check('reloads for the normal stream', p.replaced.length === 1);
  });

  await scenario('F. Paused for 5 minutes -> HDR off; press Play -> pause, HDR on, continue', async () => {
    const p = await watching({ hdr: 1, can: true });
    p.player.pause(); p.player.pauses = 0;
    await advance(4 * 60000);
    check('still on after 4 minutes', sets().length === 0);
    await advance(61000);
    check('HDR off after 5 minutes', lastSet() && lastSet().on === false);
    check('no reload', p.replaced.length === 0);
    p.player.play();
    await advance(700);
    check('HDR on again when she presses Play', lastSet().on === true, sets());
    check('paused for the blink', p.player.state === 'paused');
    await advance(3500);
    check('continues after the blink', p.player.state === 'playing');
    check('still no reload', p.replaced.length === 0);
  });

  await scenario('G. HDR switched by hand -> leave it, fix the picture; next title is automatic again', async () => {
    let p = await watching({ hdr: 1, can: true });
    world.host.hdr = 0; world.host.owned = true;
    p.push();
    await advance(600);
    check('remembers the manual choice for this title', JSON.parse(world.session.getItem('hdrbtn.override') || 'null').id === SPIDER);
    check('no longer owned', world.host.owned === false);
    check('does not switch HDR back', sets().length === 0);
    await advance(2000);
    check('reloads so the picture matches normal mode', p.replaced.length === 1);
    p = loadPage('/watch/' + SPIDER);
    p.capCheck();
    p.after(1500, () => { p.playerExists = true; p.player.ready = true; p.player.t = 1000000; p.player.state = 'playing'; });
    await advance(20000);
    check('same title: stays in normal mode although maximized', sets().length === 0, sets());
    p.ctx.history.pushState({}, '', '/watch/83000003');
    await advance(2500);
    check('next title: automatic again (HDR on)', lastSet() && lastSet().on === true, sets());
  });

  await scenario('H. Leaving the movie -> HDR off (no reload)', async () => {
    const p = await watching({ hdr: 1, can: true });
    p.ctx.history.pushState({}, '', '/browse');
    await advance(1500);
    check('HDR off', lastSet() && lastSet().on === false);
    check('no reload', p.replaced.length === 0);
  });

  await scenario('H2. HDR turned on by hand before the movie -> not turned off when leaving', async () => {
    const p = await watching({ hdr: 1, can: true, owned: false });
    p.ctx.history.pushState({}, '', '/browse');
    await advance(1500);
    check('left alone', sets().length === 0);
  });

  await scenario('I. Non-HDR title -> nothing happens', async () => {
    const p = await watching({ hdr: 0, can: false, owned: false, id: '81000001' });
    await advance(30000);
    check('no switching', sets().length === 0);
    check('no reload', p.replaced.length === 0);
  });

  await scenario('J. Title she never hovered -> asks Netflix with the learned request', async () => {
    freshWorld();
    let p = loadPage('/browse');
    p.capCheck();
    await advance(1000);
    await hover(p, SPIDER, HDR_B);
    p = loadPage('/browse'); // a later visit; the learned request is remembered
    p.capCheck();
    await advance(1000);
    p.respond = (url, body) => (String(body).includes('[555777]') ? hoverJson('555777', HDR_B) : { data: {} });
    p.ctx.history.pushState({}, '', '/watch/555777');
    await advance(300);
    const f = p.fetches[p.fetches.length - 1];
    check('repeated the hover request with the new id', f && String(f.body).includes('[555777]') && !String(f.body).includes(SPIDER), f && f.body);
    check('kept Netflix\'s headers', f && JSON.stringify(f.headers).includes('MiniModalQuery'));
    await advance(1500);
    check('learned it is HDR and switched on', p.api.titleHdr('555777') === true && lastSet() && lastSet().on === true, sets());
  });

  await scenario('J2. Unknown title, Netflix gives no answer -> treated as no HDR after a few seconds', async () => {
    const p = await watching({ hdr: 1, can: true, owned: true });
    p.respond = () => ({ data: {} });
    p.ctx.history.pushState({}, '', '/watch/999111');
    await advance(5000);
    check('waits for the answer first', sets().length === 0);
    await advance(5000);
    check('then turns HDR off (it turned it on)', lastSet() && lastSet().on === false, sets());
  });

  await scenario('K. Full screen: kept across the reload; Esc goes back to the window', async () => {
    let p = await watching({ hdr: 0, can: false, owned: false, mode: 'half' });
    p.enterHtmlFs();
    await advance(1800);
    check('turns HDR on in full screen', lastSet() && lastSet().on === true, sets());
    await advance(2500);
    check('made the window itself full screen before reloading', world.winCalls[0] === 'fullscreen', world.winCalls);
    check('then reloaded', p.replaced.length === 1);
    check('remembers to go back to a normal window later', JSON.parse(world.session.getItem('hdrbtn.winfs') || 'null').restore === 'normal');
    p = loadPage('/watch/' + SPIDER);
    p.capCheck();
    p.after(1500, () => { p.playerExists = true; p.player.ready = true; p.player.pi_itshdr = true; p.player.t = 1003000; p.player.state = 'playing'; });
    await advance(10000);
    check('still full screen, no more switching', world.win.mode === 'winfs' && sets().length === 1, { mode: world.win.mode, sets: sets() });
    p.key('Escape');
    await advance(200);
    check('Esc puts the window back as it was', world.winCalls[world.winCalls.length - 1] === 'normal' && world.win.mode === 'half', world.winCalls);
    await advance(20000);
    check('then switches to normal mode as usual', lastSet().on === false, sets());
  });

  await scenario('K2. Full screen, but Edge does not let the add-on keep it -> falls back to maximized', async () => {
    const p = await watching({ hdr: 0, can: false, owned: false, mode: 'half' });
    world.winOk = false;
    p.enterHtmlFs();
    await advance(5000);
    check('tried full screen, then maximized', world.winCalls.join(',') === 'fullscreen,maximized', world.winCalls);
    check('reloaded anyway', p.replaced.length === 1);
  });

  await scenario('L. Netflix refuses HDR even though HDR was on at load -> stop and go back to normal', async () => {
    freshWorld();
    world.host.hdr = 1; world.host.owned = true;
    seedCache();
    const p = loadPage('/watch/' + SPIDER);
    p.capCheck(false);
    p.after(1000, () => { p.playerExists = true; p.player.ready = true; p.player.pi_itshdr = false; p.player.t = 50000; p.player.state = 'playing'; });
    await advance(6000);
    check('gave up on this title', /stopped for title/.test(logs()));
    check('turned HDR off', lastSet() && lastSet().on === false, sets());
    check('no reload loop', p.replaced.length === 0);
  });

  await scenario('M. Windows refuses HDR (battery) -> message, no retry loop', async () => {
    const p = await watching({ hdr: 0, can: false, owned: false, mode: 'half' });
    world.host.setFail = 'Windows blocked HDR (the laptop is probably on battery)';
    p.setWin('max');
    await advance(3000);
    check('tried once', sets().length === 1);
    check('shows a message', /battery/.test(p.note() || ''), p.note());
    check('movie continues', p.player.state === 'playing');
    await advance(5 * 60000);
    check('does not keep trying', sets().length === 1, sets().length);
  });

  await scenario('N. Too many reloads -> gives up for the title, back to normal', async () => {
    const p = await watching({ hdr: 1, can: true });
    const t = world.clock.now();
    world.session.setItem('hdrbtn.reloads', JSON.stringify([t - 300000, t - 240000, t - 180000, t - 120000, t - 60000, t - 30000]));
    p.setWin('half');
    await advance(14000);
    check('no seventh reload', p.replaced.length === 0);
    check('gave up', /too many reloads/.test(logs()));
    check('HDR off', lastSet() && lastSet().on === false);
  });

  await scenario('O. "Automatic for Netflix" switched off -> hands off', async () => {
    const p = await watching({ hdr: 1, can: true });
    world.host.auto = false;
    p.push();
    await advance(600);
    check('no longer owned (won\'t turn HDR off later)', world.host.owned === false);
    p.setWin('half');
    await advance(30000);
    check('no switching', sets().length === 0);
    check('no reload', p.replaced.length === 0);
  });

  await scenario('P. Series: episodes listed under an HDR show count as HDR', async () => {
    freshWorld();
    const p = loadPage('/browse');
    await advance(1000);
    p.respond = () => ({ data: { unifiedEntities: [{
      __typename: 'Show', videoId: 800, playbackBadges: HDR_B,
      seasons: [{ __typename: 'Season', videoId: 801, episodes: [{ __typename: 'Episode', videoId: 802 }, { __typename: 'Episode', videoId: 803, playbackBadges: SDR_B }] }],
      similars: [{ __typename: 'Movie', videoId: 804 }, { __typename: 'Movie', videoId: 805, playbackBadges: SDR_B }]
    }] } });
    await p.ctx.fetch('https://web.prod.cloud.netflix.com/graphql', { method: 'POST', body: JSON.stringify({ operationName: 'DetailModal', variables: { videoId: 800 } }) });
    await advance(50);
    check('show is HDR', p.api.titleHdr('800') === true);
    check('episode without its own badges gets the show\'s answer', p.api.titleHdr('802') === true);
    check('episode with its own badges keeps them', p.api.titleHdr('803') === false);
    check('"more like this" titles don\'t inherit', p.api.titleHdr('804') === null && p.api.titleHdr('805') === false);
  });

  await scenario('R. Back on the browse page after an HDR movie (page can still show HDR)', async () => {
    const p = await watching({ hdr: 1, can: true });
    p.ctx.history.pushState({}, '', '/browse');
    p.playerExists = false;
    await advance(3000);
    check('HDR off when leaving', lastSet() && lastSet().on === false);
    // next: an HDR title, maximized -> HDR on, no reload needed (this page load can show HDR)
    p.ctx.history.pushState({}, '', '/watch/83000003');
    p.after(800, () => { p.playerExists = true; p.player.pi_itshdr = true; p.player.ready = true; p.player.t = 1000; p.player.state = 'playing'; });
    await advance(2500);
    check('HDR on for the next HDR title', lastSet().on === true, sets());
    await advance(4000);
    check('no reload needed', p.replaced.length === 0);
    // leave again, then an HDR title in a half-screen window -> needs the normal stream: reload
    p.ctx.history.pushState({}, '', '/browse');
    p.playerExists = false;
    await advance(3000);
    p.setWin('half');
    p.ctx.history.pushState({}, '', '/watch/' + SPIDER);
    p.after(800, () => { p.playerExists = true; p.player.pi_itshdr = true; p.player.ready = true; p.player.t = 1000; p.player.state = 'playing'; });
    await advance(25000);
    check('HDR title in a small window: reloads for the normal stream', p.replaced.length === 1, p.replaced);
    check('without turning HDR on', lastSet().on === false, sets());
  });

  await scenario('S. Paused by her, then half screen -> after the reload it stays paused', async () => {
    let p = await watching({ hdr: 1, can: true, t: 4000000 });
    p.player.pause();
    p.setWin('half');
    await advance(13000);
    check('switched off and reloaded', lastSet() && lastSet().on === false && p.replaced.length === 1);
    const r = resume();
    check('remembers she had paused', r && r.wasPlaying === false, r);
    p = loadPage('/watch/' + SPIDER);
    p.capCheck();
    p.after(1500, () => { p.playerExists = true; p.player.ready = true; p.player.t = r.pos - 2000; p.player.state = 'playing'; });
    await advance(6000);
    check('paused again after the reload', p.player.state === 'paused', p.player.state);
  });

  await scenario('T. Background part restarted -> the page reconnects and refreshes', async () => {
    const p = await watching({ hdr: 1, can: true, mode: 'half' });
    world.host.hdr = 0; // changed while disconnected
    p.ctx.postMessage({ source: 'hdrbtn-bridge', push: { kind: 'reconnected' } });
    await advance(1000);
    check('picked up the current HDR state', p.api.S.hdr === 0, p.api.S.hdr);
  });

  await scenario('U. HDR turned on by hand while the window is small -> picture fixed to HDR', async () => {
    const p = await watching({ hdr: 0, can: false, owned: false, mode: 'half' });
    world.host.hdr = 1;
    p.push();
    await advance(1500);
    check('treated as her choice (no switching)', sets().length === 0);
    check('reloads so the picture is HDR', p.replaced.length === 1);
  });

  await scenario('Q. Netflix app closed with no movie -> nothing to do; restart cleanup is the tray\'s job', async () => {
    const p = await watching({ hdr: 0, can: false, owned: false, id: '81000001' });
    p.unload();
    await advance(10000);
    check('no switching', sets().length === 0);
  });

  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})();

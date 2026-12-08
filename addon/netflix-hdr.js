// HDR button for Netflix - page part.
// Runs inside the Netflix app (www.netflix.com), before Netflix's own code:
//  - learns which titles have HDR from the data Netflix loads (hover card, details, top banner)
//  - watches the window: full screen / maximized, smaller, minimized or covered, in the background
//  - asks the helper program (through bridge.js and background.js) to switch Windows HDR
//  - reloads the page when Netflix needs to pick a different stream, then resumes the movie
// Nothing is sent anywhere except to the helper program on this PC. (To check a title it
// hasn't seen yet, it repeats Netflix's own title-details request, as the app does on hover.)
(() => {
  'use strict';
  if (window.__hdrButtonLoaded) return;
  window.__hdrButtonLoaded = true;
  const TEST = window.__hdrButtonTest || null; // only set by the offline test harness

  // ------------------------------------------------------------------ timings (ms)
  const T = {
    bigDelay: 1500,          // full screen or maximized, in front, this long -> HDR on
    smallDelay: 10000,       // smaller window or another app in front this long -> normal screen
    hiddenDelay: 5000,       // minimized or completely covered this long -> HDR off (no reload)
    longPause: 5 * 60000,    // paused this long -> HDR off (no reload)
    unknownWait: 8000,       // wait this long for a title's HDR answer, then treat it as "no HDR"
    settle: 2500,            // the monitor needs about this long to show a picture after a switch
    afterReloadGrace: 15000, // after a reload, give the window time to settle before switching back
    reloadGap: 12000,        // at least this long between reloads
    reloadMax: 6,            // at most this many reloads per reloadWindow, then give up on the title
    reloadWindow: 10 * 60000,
    failBackoff: 10 * 60000  // after Windows refuses a switch, wait this long before trying again
  };

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const now = () => Date.now();
  const fmt = (ms) => (typeof ms === 'number' ? (ms / 1000).toFixed(1) + 's' : '?');
  const isId = (v) => (typeof v === 'number' || typeof v === 'string') && /^\d{3,}$/.test(String(v));

  // ------------------------------------------------------------------ state
  const S = {
    hostOk: false,      // helper program reachable
    hdr: null,          // Windows HDR: -1 no HDR screen, 0 off, 1 on
    auto: true,         // "Automatic for Netflix" in the HDR button panel
    owned: false,       // HDR is on because this add-on turned it on (so it may turn it off)
    hdrAtLoad: null,    // Windows HDR when this page loaded
    capHdr: null,       // Netflix's own "can this screen show HDR?" check on this page load
    id: null,           // title on screen (/watch/<id>)
    idSince: 0,
    relatives: [],      // show/season ids of that title, from the page's start-up data
    cond: null,         // window: 'big' | 'small' | 'hidden'
    condSince: now(),
    lastWinMode: 'maximized',
    pausedSince: 0,     // when the viewer paused (the add-on's own pauses don't count)
    ourPause: false,
    busy: false,
    setInFlight: false,
    failUntil: 0,
    graceUntil: 0,
    convertingFs: false,
    lookups: new Set(),
    logCount: 0
  };

  // ------------------------------------------------------------------ talking to the add-on (bridge.js)
  const pending = new Map();
  let msgSeq = 0;
  window.addEventListener('message', (ev) => {
    if (ev.source !== window) return;
    const d = ev.data;
    if (!d || d.source !== 'hdrbtn-bridge') return;
    if (d.push) { onPush(d.push); return; }
    const cb = pending.get(d.id);
    if (cb) { pending.delete(d.id); cb(d.reply || { ok: false, error: 'empty reply' }); }
  });

  function call(cmd, args, timeout) {
    return new Promise((resolve) => {
      const id = ++msgSeq;
      pending.set(id, resolve);
      window.postMessage({ source: 'hdrbtn-page', id, msg: Object.assign({ cmd }, args) }, location.origin);
      setTimeout(() => {
        if (pending.has(id)) { pending.delete(id); resolve({ ok: false, error: 'no answer' }); }
      }, timeout || 10000);
    });
  }

  function log(text) {
    if (S.logCount++ > 300) return;
    call('log', { line: '[netflix] ' + text }, 5000);
  }
  const logErr = (where, e) => log('error in ' + where + ': ' + String((e && e.stack) || e).slice(0, 300));

  // ------------------------------------------------------------------ remembered titles
  // titles[id] = [hdr 1/0, day number, 1 if taken from the title's show]
  const CACHE_KEY = 'hdrbtn.titles.v1';
  let titles = {};
  try { titles = JSON.parse(localStorage.getItem(CACHE_KEY) || '{}') || {}; } catch (e) { titles = {}; }
  let titlesDirty = false;

  function noteTitle(id, hdr, inherited) {
    id = String(id);
    const prev = titles[id];
    if (inherited && prev && !prev[2]) return; // the title's own badges beat its show's
    const v = hdr ? 1 : 0;
    const day = Math.floor(now() / 864e5);
    if (prev && prev[0] === v && prev[1] === day && !!prev[2] === !!inherited) return;
    titles[id] = [v, day, inherited ? 1 : 0];
    titlesDirty = true;
    if (id === S.id && (!prev || prev[0] !== v)) log('title ' + id + (v ? ' has HDR' : ' has no HDR'));
  }

  function saveTitles() {
    if (!titlesDirty) return;
    titlesDirty = false;
    try {
      const keys = Object.keys(titles);
      if (keys.length > 5000) {
        keys.sort((a, b) => titles[b][1] - titles[a][1]);
        const keep = {};
        for (const k of keys.slice(0, 4000)) keep[k] = titles[k];
        titles = keep;
      }
      localStorage.setItem(CACHE_KEY, JSON.stringify(titles));
    } catch (e) { /* storage full or blocked: keep it in memory */ }
  }
  setInterval(saveTitles, 4000);
  window.addEventListener('pagehide', saveTitles);

  function titleHdr(id) {
    if (!id) return null;
    const e = titles[id];
    if (e) return e[0] === 1;
    for (const r of S.relatives) {
      const x = titles[r];
      if (x) return x[0] === 1;
    }
    return null;
  }

  // Netflix lists a title's formats in "playbackBadges", e.g. VIDEO_HDR, VIDEO_DOLBY_VISION.
  // This PC can't show Dolby Vision, so only HDR10 / HDR10+ count.
  const HDR_BADGES = ['VIDEO_HDR', 'VIDEO_HDR10_PLUS'];

  function scanBadges(node, budget, inherited, depth) {
    if (node === null || typeof node !== 'object' || budget.n-- <= 0 || depth > 40) return;
    if (Array.isArray(node)) {
      for (let i = 0; i < node.length; i++) scanBadges(node[i], budget, inherited, depth + 1);
      return;
    }
    let own = null;
    let type = '';
    try {
      type = String(node.__typename || '');
      if (Array.isArray(node.playbackBadges) && isId(node.videoId)) {
        own = node.playbackBadges.some((b) => HDR_BADGES.indexOf(String(b)) >= 0);
        noteTitle(node.videoId, own, false);
      } else if (inherited != null && isId(node.videoId) && (type === 'Episode' || type === 'Season')) {
        noteTitle(node.videoId, inherited, true); // an episode listed under its show
      }
    } catch (e) { return; }
    // Only a show's (or season's) answer passes down to its episodes - not to "more like this" titles.
    const down = own != null ? (type === 'Show' || type === 'Season' ? own : null) : inherited;
    let keys;
    try { keys = Object.keys(node); } catch (e) { return; }
    for (const k of keys) {
      let v;
      try { v = node[k]; } catch (e) { continue; }
      if (v !== null && typeof v === 'object') scanBadges(v, budget, down, depth + 1);
    }
  }

  // ------------------------------------------------------------------ watching Netflix's data requests
  // Besides reading the badges, this keeps one example of Netflix's hover-card request, so the
  // add-on can ask about a title she didn't hover over (e.g. Continue Watching, the next episode).
  const TPL_KEY = 'hdrbtn.lookup.v1';
  const idRe = (id, flags) => new RegExp('(^|[^0-9])' + id + '(?![0-9])', flags || '');
  function loadTemplate() { try { return JSON.parse(localStorage.getItem(TPL_KEY) || 'null'); } catch (e) { return null; } }
  function saveTemplate(t) { try { localStorage.setItem(TPL_KEY, JSON.stringify(t)); } catch (e) { /* ignore */ } }

  function opOf(req) {
    try {
      const q = new URL(req.url, location.href).searchParams.get('operationName');
      if (q) return q;
    } catch (e) { /* ignore */ }
    if (typeof req.body === 'string' && req.body.indexOf('operationName') >= 0) {
      try { return JSON.parse(req.body).operationName || null; } catch (e) { /* ignore */ }
    }
    return null;
  }

  function onGraphql(json, reqP) {
    scanBadges(json, { n: 300000 }, null, 0);
    const data = json && json.data;
    const ents = data && (data.unifiedEntities || data.entities);
    if (!Array.isArray(ents) || ents.length !== 1) return;
    const e = ents[0];
    if (!e || !Array.isArray(e.playbackBadges) || !isId(e.videoId)) return;
    Promise.resolve(reqP).then((req) => {
      if (!req) return;
      const id = String(e.videoId);
      if (!idRe(id).test(req.url) && !(typeof req.body === 'string' && idRe(id).test(req.body))) return;
      const op = opOf(req);
      const cur = loadTemplate();
      if (cur && cur.op === 'MiniModalQuery' && op !== 'MiniModalQuery' && cur.at) return; // prefer the hover card
      if (cur && cur.op === op && cur.at && now() - cur.at < 6 * 3600e3) return;            // refresh now and then
      saveTemplate({ url: req.url, method: req.method, headers: req.headers, body: req.body,
        credentials: req.credentials, mode: req.mode, id, op, at: now() });
    }, () => {});
  }

  function headerPairs(h) {
    const out = [];
    try {
      if (!h) return out;
      if (Array.isArray(h)) { for (const p of h) out.push([String(p[0]), String(p[1])]); }
      else if (typeof h.forEach === 'function') h.forEach((v, k) => out.push([String(k), String(v)]));
      else for (const k of Object.keys(h)) out.push([k, String(h[k])]);
    } catch (e) { /* ignore */ }
    return out;
  }

  function describeRequest(input, init, url) {
    const req = { url, method: 'GET', headers: [], body: null, credentials: 'include', mode: 'cors' };
    let bodyP = null;
    try {
      if (input && typeof input === 'object' && typeof input.clone === 'function' && 'method' in input) {
        req.method = String(input.method || 'GET').toUpperCase();
        req.credentials = input.credentials || req.credentials;
        req.mode = input.mode || req.mode;
        req.headers = headerPairs(input.headers);
        if ((!init || init.body == null) && req.method !== 'GET' && req.method !== 'HEAD') bodyP = input.clone().text();
      }
      if (init) {
        if (init.method) req.method = String(init.method).toUpperCase();
        if (init.credentials) req.credentials = init.credentials;
        if (init.mode) req.mode = init.mode;
        if (init.headers) req.headers = headerPairs(init.headers);
        if (init.body != null) {
          if (typeof init.body !== 'string') return Promise.resolve(null);
          req.body = init.body;
        }
      }
    } catch (e) { return Promise.resolve(null); }
    if (bodyP) return bodyP.then((b) => { req.body = b; return req; }, () => null);
    return Promise.resolve(req);
  }

  const origFetch = window.fetch;
  try {
    window.fetch = function (input, init) {
      const p = origFetch.apply(this === undefined ? window : this, arguments);
      try {
        const url = typeof input === 'string' ? input : (input && input.url) || String(input);
        if (/\/graphql/i.test(url)) {
          const reqP = describeRequest(input, init, url);
          p.then((resp) => {
            if (!resp || !resp.ok) return;
            resp.clone().json().then((json) => {
              try { onGraphql(json, reqP); } catch (e) { logErr('graphql', e); }
            }, () => {});
          }, () => {});
        }
      } catch (e) { /* never get in Netflix's way */ }
      return p;
    };
  } catch (e) { /* ignore */ }

  try {
    const XP = XMLHttpRequest.prototype;
    const XO = XP.open;
    const XH = XP.setRequestHeader;
    const XS = XP.send;
    XP.open = function (method, url) {
      try {
        this.__hdrbtn = /\/graphql/i.test(String(url))
          ? { url: String(url), method: String(method || 'GET').toUpperCase(), headers: [] } : null;
      } catch (e) { /* ignore */ }
      return XO.apply(this, arguments);
    };
    XP.setRequestHeader = function (k, v) {
      try { if (this.__hdrbtn) this.__hdrbtn.headers.push([String(k), String(v)]); } catch (e) { /* ignore */ }
      return XH.apply(this, arguments);
    };
    XP.send = function (body) {
      try {
        const info = this.__hdrbtn;
        if (info) {
          const req = (body == null || typeof body === 'string')
            ? { url: info.url, method: info.method, headers: info.headers, body: body == null ? null : body,
                credentials: this.withCredentials ? 'include' : 'same-origin', mode: 'cors' }
            : null;
          this.addEventListener('load', () => {
            try {
              let json = null;
              if (this.responseType === 'json') json = this.response;
              else if (this.responseType === '' || this.responseType === 'text') json = JSON.parse(this.responseText);
              if (json) onGraphql(json, req);
            } catch (e) { /* not JSON */ }
          });
        }
      } catch (e) { /* ignore */ }
      return XS.apply(this, arguments);
    };
  } catch (e) { /* ignore */ }

  // Ask Netflix about one title, by repeating its hover-card request with this title's id.
  async function lookupTitle(id) {
    const tpl = loadTemplate();
    if (!tpl) { log('title ' + id + ': not seen yet, and no hover yet to learn how to ask Netflix'); return; }
    const swap = (s) => (typeof s === 'string' ? s.replace(idRe(tpl.id, 'g'), (m, a) => a + id) : s);
    const init = { method: tpl.method || 'GET', headers: tpl.headers || [], credentials: tpl.credentials || 'include', mode: tpl.mode || 'cors' };
    if (tpl.body != null && init.method !== 'GET' && init.method !== 'HEAD') init.body = swap(tpl.body);
    let timer = 0;
    try {
      const ctl = new AbortController();
      init.signal = ctl.signal;
      timer = setTimeout(() => ctl.abort(), 10000);
    } catch (e) { /* ignore */ }
    try {
      const resp = await origFetch.call(window, swap(tpl.url), init);
      const json = await resp.json();
      scanBadges(json, { n: 200000 }, null, 0);
      const h = titleHdr(id);
      log('asked Netflix about title ' + id + ': ' + (h == null ? 'no answer' : h ? 'HDR' : 'no HDR'));
      if (h == null) { tpl.at = 0; saveTemplate(tpl); } // learn the request again on the next hover
    } catch (e) {
      log('asking Netflix about title ' + id + ' failed: ' + e);
      tpl.at = 0;
      saveTemplate(tpl);
    } finally {
      clearTimeout(timer);
    }
  }

  function maybeLookup(id) {
    if (!id || S.lookups.has(id)) return;
    S.lookups.add(id);
    lookupTitle(id).catch((e) => logErr('lookup', e));
  }

  // ------------------------------------------------------------------ Netflix's own HDR check
  // At page load Netflix asks the system whether it can play HDR; the answer sticks until a reload.
  try {
    const MK = window.MSMediaKeys;
    const desc = MK && Object.getOwnPropertyDescriptor(MK, 'isTypeSupportedWithFeatures');
    if (desc && typeof desc.value === 'function' && (desc.writable || desc.configurable)) {
      const orig = desc.value;
      const wrapped = function (keySystem, type) {
        const r = orig.apply(this, arguments);
        try {
          if (/hdr=1/i.test(String(type))) {
            if (r === 'probably' || r === 'maybe') S.capHdr = true;
            else if (S.capHdr == null) S.capHdr = false;
          }
        } catch (e) { /* ignore */ }
        return r;
      };
      Object.defineProperty(MK, 'isTypeSupportedWithFeatures', Object.assign({}, desc, { value: wrapped }));
    }
  } catch (e) { /* ignore */ }

  // ------------------------------------------------------------------ the player
  function getPlayer() {
    try {
      const app = window.netflix && window.netflix.appContext;
      const vp = app && app.state && app.state.playerApp && app.state.playerApp.getAPI && app.state.playerApp.getAPI().videoPlayer;
      if (!vp || !vp.getAllPlayerSessionIds) return null;
      const ids = vp.getAllPlayerSessionIds() || [];
      if (!ids.length) return null;
      const sid = ids.find((s) => /watch/i.test(s)) || ids[ids.length - 1];
      return vp.getVideoPlayerBySessionId(sid) || null;
    } catch (e) { return null; }
  }
  const posOf = (pl) => {
    try { const t = pl.getCurrentTime(); return typeof t === 'number' && isFinite(t) ? Math.round(t) : null; } catch (e) { return null; }
  };
  const isPlaying = (pl) => { try { return !!pl.isPlaying(); } catch (e) { return false; } };
  const isPaused = (pl) => { try { return !!pl.isPaused(); } catch (e) { return false; } };
  function pauseForSwitch(pl) {
    try { if (pl && isPlaying(pl)) { pl.pause(); S.ourPause = true; return true; } } catch (e) { /* ignore */ }
    return false;
  }
  function play(pl) { try { if (pl) pl.play(); } catch (e) { /* ignore */ } }

  // Can the movie on this page come in HDR? (decided by Netflix when the page loaded)
  function loadCanHdr() {
    const pl = getPlayer();
    if (pl) {
      try {
        let info = pl.getAdditionalLogInfo();
        if (typeof info === 'string') info = JSON.parse(info);
        if (info && typeof info.pi_itshdr === 'boolean') return info.pi_itshdr;
      } catch (e) { /* ignore */ }
    }
    if (S.capHdr != null) return S.capHdr;
    if (S.hdrAtLoad === 0 || S.hdrAtLoad === 1) return S.hdrAtLoad === 1;
    return null;
  }

  // ------------------------------------------------------------------ the window
  function bigWindow() {
    const aw = screen.availWidth || screen.width;
    const ah = screen.availHeight || screen.height;
    if (window.outerWidth >= aw * 0.9 && window.outerHeight >= ah * 0.9) return true;
    return screenFilled();
  }
  const screenFilled = () => window.innerWidth >= screen.width - 2 && window.innerHeight >= screen.height - 2;

  function windowCond() {
    if (document.visibilityState === 'hidden' || window.screenX <= -10000 || window.screenY <= -10000) return 'hidden';
    const big = !!document.fullscreenElement || bigWindow();
    return big && document.hasFocus() ? 'big' : 'small';
  }

  // ------------------------------------------------------------------ small notice on screen
  let noteEl = null;
  let noteBadge = null;
  let noteText = null;
  let noteTimer = 0;
  function note(text, ms, hdrStyle) {
    try {
      if (!document.body) return;
      if (!noteEl) {
        noteEl = document.createElement('div');
        noteEl.style.cssText = 'all:initial;position:fixed;top:28px;left:50%;transform:translateX(-50%);z-index:2147483647;' +
          'display:flex;align-items:center;gap:10px;padding:10px 20px;border-radius:999px;background:rgba(20,20,20,.9);' +
          'box-shadow:0 4px 18px rgba(0,0,0,.45);pointer-events:none;';
        noteBadge = document.createElement('span');
        noteText = document.createElement('span');
        noteText.style.cssText = 'all:initial;font:600 16px/1.3 "Segoe UI",system-ui,sans-serif;color:#fff;';
        noteEl.appendChild(noteBadge);
        noteEl.appendChild(noteText);
      }
      noteBadge.textContent = 'HDR';
      noteBadge.style.cssText = 'all:initial;font:900 12px/1 "Segoe UI Black","Segoe UI",sans-serif;padding:4px 7px;border-radius:5px;' +
        (hdrStyle ? 'background:linear-gradient(#ffd84d,#ff9100);color:#202020;' : 'border:1.5px solid #9a9a9a;color:#bdbdbd;');
      noteText.textContent = text;
      placeNote();
      clearTimeout(noteTimer);
      if (ms) noteTimer = setTimeout(hideNote, ms);
    } catch (e) { /* ignore */ }
  }
  function placeNote() {
    try {
      if (!noteEl || (!noteEl.parentNode && !noteText.textContent)) return; // nothing showing
      const fs = document.fullscreenElement;
      const parent = fs && fs.tagName !== 'VIDEO' ? fs : document.body;
      if (parent && noteEl.parentNode !== parent) parent.appendChild(noteEl);
    } catch (e) { /* ignore */ }
  }
  function hideNote() {
    clearTimeout(noteTimer);
    try {
      if (noteEl && noteEl.parentNode) noteEl.parentNode.removeChild(noteEl);
      if (noteText) noteText.textContent = '';
    } catch (e) { /* ignore */ }
  }

  // ------------------------------------------------------------------ per-tab memory (survives reloads)
  const ss = {
    get(k) { try { return JSON.parse(sessionStorage.getItem('hdrbtn.' + k) || 'null'); } catch (e) { return null; } },
    set(k, v) { try { sessionStorage.setItem('hdrbtn.' + k, JSON.stringify(v)); } catch (e) { /* ignore */ } },
    del(k) { try { sessionStorage.removeItem('hdrbtn.' + k); } catch (e) { /* ignore */ } }
  };
  // 'override': HDR was switched by hand during this title. 'gaveUp': automatic stopped for this title.
  const forTitle = (k) => { const v = ss.get(k); return !!(v && S.id && v.id === S.id); };
  function recentReloads() { const t = now(); return (ss.get('reloads') || []).filter((x) => t - x < T.reloadWindow); }
  function reloadGapOk() { const r = recentReloads(); return !r.length || now() - r[r.length - 1] >= T.reloadGap; }
  if (ss.get('resume')) S.graceUntil = now() + T.afterReloadGrace;

  // ------------------------------------------------------------------ helper program state
  async function hello() {
    for (let i = 0; i < 8; i++) {
      const r = await call('hello', {}, 8000);
      if (r && r.ok) {
        S.hostOk = true;
        if (typeof r.hdr === 'number') {
          S.hdr = r.hdr;
          if (S.hdrAtLoad == null) S.hdrAtLoad = r.hdr;
        }
        S.auto = r.auto !== false;
        S.owned = !!r.owned;
        return true;
      }
      await sleep(1500);
    }
    return false;
  }

  function setOwned(on) {
    if (S.owned === on) return;
    S.owned = on;
    call('own', { on }, 8000);
  }

  function onPush(p) {
    if (!p) return;
    if (p.kind === 'reconnected') { hello().then(() => tick()); return; }
    if (p.kind !== 'state') return;
    if (typeof p.auto === 'boolean' && p.auto !== S.auto) {
      S.auto = p.auto;
      log('automatic mode turned ' + (p.auto ? 'on' : 'off'));
      if (!p.auto) setOwned(false); // hands off: the add-on won't turn HDR off on its own now
    }
    if (typeof p.hdr === 'number' && p.hdr !== S.hdr) {
      const before = S.hdr;
      S.hdr = p.hdr;
      if (!S.setInFlight && (before === 0 || before === 1) && (p.hdr === 0 || p.hdr === 1)) {
        log('HDR was switched ' + (p.hdr ? 'on' : 'off') + ' by hand' + (S.id ? ': leaving it alone for this title' : ''));
        setOwned(false);
        if (S.id) ss.set('override', { id: S.id });
      }
    }
    tick();
  }

  // ------------------------------------------------------------------ what's on screen
  const watchId = () => { const m = /^\/watch\/(\d+)/.exec(location.pathname); return m ? m[1] : null; };

  function collectRelatives() {
    try {
      const rc = window.netflix && window.netflix.reactContext;
      const probe = rc && rc.models && rc.models.playbackStartProbe;
      if (!probe || !S.id) return;
      const found = new Set();
      let self = false;
      const walk = (n, d) => {
        if (!n || typeof n !== 'object' || d > 14) return;
        if (Array.isArray(n)) { for (const x of n) walk(x, d + 1); return; }
        const t = String(n.__typename || '');
        if (isId(n.videoId)) {
          if (String(n.videoId) === S.id) self = true;
          else if (t === 'Show' || t === 'Season') found.add(String(n.videoId));
        }
        for (const k of Object.keys(n)) walk(n[k], d + 1);
      };
      walk(probe, 0);
      if (self) S.relatives = Array.from(found); // only if this start-up data is about this title
    } catch (e) { /* ignore */ }
  }

  function onTitleChange(id) {
    S.id = id;
    S.idSince = now();
    S.pausedSince = 0;
    S.ourPause = false;
    S.relatives = [];
    for (const k of ['override', 'gaveUp']) {
      const v = ss.get(k);
      if (v && v.id !== id) ss.del(k);
    }
    if (!id) { log('left the movie'); return; }
    collectRelatives();
    const h = titleHdr(id);
    log('watching title ' + id + ': ' + (h == null ? 'HDR not known yet' : h ? 'HDR title' : 'not an HDR title') +
      '; this page can show HDR: ' + loadCanHdr() + '; Windows HDR: ' + S.hdr);
    if (h == null) maybeLookup(id);
  }

  // In HDR-capable pages, Netflix shows an "HDR" label in the player for HDR titles.
  function labelCheck() {
    if (!S.id || titleHdr(S.id) === true) return;
    try {
      if (document.querySelector('[data-uia="player-feature-badge-hdr"]')) {
        noteTitle(S.id, true, false);
        log('title ' + S.id + ': Netflix shows the HDR label');
      }
    } catch (e) { /* ignore */ }
  }

  // ------------------------------------------------------------------ deciding
  function tick() {
    try {
      const id = watchId();
      if (id !== S.id) onTitleChange(id);
      const t = now();
      const c = windowCond();
      if (c !== S.cond) { S.cond = c; S.condSince = t; }
      if (c !== 'hidden' && !document.fullscreenElement && !screenFilled()) {
        S.lastWinMode = bigWindow() ? 'maximized' : 'normal';
        if (ss.get('winfs') && !S.convertingFs) ss.del('winfs'); // she left our full screen some other way
      }
      const pl = S.id ? getPlayer() : null;
      if (pl && isPaused(pl)) {
        if (!S.ourPause && !S.pausedSince) S.pausedSince = t;
      } else {
        S.pausedSince = 0;
        if (pl && isPlaying(pl)) S.ourPause = false;
      }
      if (!S.busy) decide();
    } catch (e) { logErr('tick', e); }
  }

  function decide() {
    if (!S.hostOk || !S.auto || (S.hdr !== 0 && S.hdr !== 1)) return;
    const t = now();
    if (t < S.failUntil) return;
    const id = S.id;
    const th = titleHdr(id);

    // Not watching an HDR title: only undo what this add-on did.
    if (!id || th !== true) {
      if (id && th == null && t - S.idSince < T.unknownWait) { maybeLookup(id); return; }
      if (S.hdr === 1 && S.owned) act('off-leave');
      return;
    }

    if (forTitle('gaveUp')) {
      if (S.hdr === 1 && S.owned) act('off-keep');
      return;
    }

    const visible = S.cond !== 'hidden';
    const longPaused = !!S.pausedSince && t - S.pausedSince >= T.longPause;
    const can = loadCanHdr();

    // HDR was switched by hand during this title: leave Windows alone, only make the picture match.
    if (forTitle('override')) {
      if (visible && !longPaused && can != null && (S.hdr === 1) !== can && reloadGapOk()) act('reload');
      return;
    }

    const dur = t - S.condSince;
    let want = null;
    if (S.cond === 'hidden') { if (dur >= T.hiddenDelay) want = 'off-keep'; }
    else if (longPaused) want = 'off-keep';
    else if (S.cond === 'small') { if (dur >= T.smallDelay && t >= S.graceUntil) want = 'off'; }
    else if (S.cond === 'big') { if (dur >= T.bigDelay) want = 'on'; }

    if (want === 'on') {
      if (S.hdr !== 1) {
        if (can === true || reloadGapOk()) act('on');
      } else if (can === false) {
        if (S.hdrAtLoad === 1) giveUp('Netflix offered no HDR stream even though HDR was on when the page loaded');
        else if (reloadGapOk()) act('reload');
      }
    } else if (want === 'off') {
      if (S.hdr === 1) {
        if (can === false || reloadGapOk()) act('off');
      } else if (can === true && reloadGapOk()) act('reload');
    } else if (want === 'off-keep') {
      if (S.hdr === 1) act('off-keep');
    }
  }

  function giveUp(why) {
    if (!S.id || forTitle('gaveUp')) return;
    ss.set('gaveUp', { id: S.id });
    log('automatic HDR stopped for title ' + S.id + ': ' + why);
  }

  async function act(kind) {
    if (S.busy) return;
    S.busy = true;
    try {
      if (kind === 'on') await switchHdr(true, true);
      else if (kind === 'off') await switchHdr(false, true);
      else if (kind === 'off-keep' || kind === 'off-leave') await switchHdr(false, false);
      else if (kind === 'reload') await reloadForStream(null);
    } catch (e) {
      logErr('act ' + kind, e);
    } finally {
      S.busy = false;
    }
  }

  // matchStream: she is watching, so pause during the switch and reload if the stream must change.
  async function switchHdr(on, matchStream) {
    const pl = S.id ? getPlayer() : null;
    const visible = S.cond !== 'hidden';
    const can = loadCanHdr();
    const needReload = matchStream && !!S.id && visible && can !== on; // unknown counts as "needs it"
    const wasPlaying = pl ? isPlaying(pl) : null;
    const watching = matchStream && visible;
    const wePaused = watching ? pauseForSwitch(pl) : false;
    if (watching) note(on ? 'Turning on HDR…' : 'Switching back to the normal screen…', 0, on);

    S.setInFlight = true;
    let r;
    try { r = await call('set', { on }, 20000); } finally { S.setInFlight = false; }
    if (r && typeof r.hdr === 'number') S.hdr = r.hdr;

    if (!r || !r.ok) {
      S.failUntil = now() + T.failBackoff;
      const why = (r && r.error) || 'no answer';
      log('could not turn HDR ' + (on ? 'on' : 'off') + ': ' + why);
      if (on && watching) note('Couldn\'t turn on HDR' + (/battery/i.test(why) ? ' (is the laptop on battery?)' : ''), 6000, false);
      else hideNote();
      if (wePaused) play(getPlayer() || pl);
      return false;
    }

    setOwned(on);
    log('HDR turned ' + (on ? 'on' : 'off') + (S.id ? ' (title ' + S.id + ', window ' + S.cond + ')' : '') +
      (needReload ? '; reloading for the ' + (on ? 'HDR' : 'normal') + ' stream' : ''));
    if (needReload) {
      await reloadForStream(wasPlaying);
      return true;
    }
    if (wePaused) {
      await sleep(T.settle);
      play(getPlayer() || pl);
    }
    if (watching) note(on ? 'HDR on' : 'Normal screen', 2000, on);
    return true;
  }

  // ------------------------------------------------------------------ reload and resume
  async function reloadForStream(wasPlaying) {
    const recent = recentReloads();
    if (recent.length >= T.reloadMax) { giveUp('too many reloads'); return; }
    const pl = getPlayer();
    let pos = null;
    if (pl) {
      if (wasPlaying == null) wasPlaying = isPlaying(pl);
      let ready = true;
      try { if (typeof pl.isReady === 'function') ready = !!pl.isReady(); } catch (e) { /* ignore */ }
      const p = posOf(pl);
      if (ready && p != null && p > 2000) pos = p; // not while the movie is still starting up
      pauseForSwitch(pl);
    }
    if (wasPlaying == null) wasPlaying = true; // the movie was just starting
    recent.push(now());
    ss.set('reloads', recent);
    ss.set('resume', { id: S.id, pos, wasPlaying: !!wasPlaying, at: now(), hdr: S.hdr });
    note(S.hdr === 1 ? 'Loading the movie in HDR…' : 'Loading the movie in normal colors…', 0, S.hdr === 1);
    if (document.fullscreenElement) await keepFullScreen();
    log('reloading at ' + fmt(pos) + (wasPlaying ? '' : ' (paused)'));
    saveTitles();
    let url = location.href;
    try { const u = new URL(location.href); u.searchParams.delete('t'); url = u.href; } catch (e) { /* ignore */ }
    location.replace(url);
    await sleep(20000); // the page is going away
  }

  // A reload drops the page out of full screen. Make the window itself full screen instead,
  // which survives the reload; Esc (or Netflix's full screen button) undoes it afterwards.
  async function keepFullScreen() {
    S.convertingFs = true;
    try {
      const restore = S.lastWinMode || 'maximized';
      try { await document.exitFullscreen(); } catch (e) { /* ignore */ }
      await sleep(200);
      let r = await call('win', { state: 'fullscreen' }, 5000);
      if (r && r.ok) {
        ss.set('winfs', { restore });
      } else {
        log('could not keep full screen: ' + ((r && r.error) || 'no answer'));
        r = await call('win', { state: 'maximized' }, 5000);
      }
      await sleep(500);
    } finally {
      S.convertingFs = false;
    }
  }

  function leaveOurFullScreen() {
    const wf = ss.get('winfs');
    if (!wf) return;
    ss.del('winfs');
    call('win', { state: wf.restore === 'normal' ? 'normal' : 'maximized' }, 5000);
  }

  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !document.fullscreenElement && ss.get('winfs')) leaveOurFullScreen();
  }, true);

  document.addEventListener('fullscreenchange', () => {
    // Netflix's own full screen ended while the window was full screen because of us: end both.
    if (!document.fullscreenElement && !S.convertingFs && ss.get('winfs') && screenFilled()) leaveOurFullScreen();
    placeNote();
    tick();
  });

  async function waitForPlayback(wasPlaying, timeoutMs) {
    const t0 = now();
    let since = 0;
    let nudged = false;
    while (now() - t0 < timeoutMs) {
      const pl = getPlayer();
      const cur = pl ? posOf(pl) : null;
      if (pl && cur != null && cur > 0) {
        if (!wasPlaying) {
          if (isPlaying(pl)) { try { pl.pause(); } catch (e) { /* ignore */ } } // she had paused
          if (isPaused(pl)) return { pl };
        } else if (isPlaying(pl)) {
          if (!since) since = now();
          if (now() - since >= 1500) return { pl };
        } else {
          since = 0;
          if (!nudged && now() - t0 > 8000) { nudged = true; play(pl); }
        }
      }
      await sleep(250);
    }
    return null;
  }

  async function seekTo(ms) {
    for (let i = 0; i < 4; i++) {
      const pl = getPlayer();
      if (pl) { try { pl.seek(ms); } catch (e) { /* ignore */ } }
      await sleep(1500);
      const cur = posOf(getPlayer() || pl);
      if (cur != null && cur >= ms - 10000 && cur <= ms + 6000) return true;
    }
    log('jumping back to ' + fmt(ms) + ' did not work');
    return false;
  }

  async function resumeAfterReload() {
    const r = ss.get('resume');
    if (!r) return;
    ss.del('resume');
    if (now() - r.at > 120000 || r.id !== watchId()) return;
    S.busy = true;
    S.graceUntil = now() + T.afterReloadGrace;
    try {
      note(r.hdr === 1 ? 'Resuming in HDR…' : 'Resuming in normal colors…', 0, r.hdr === 1);
      const w = await waitForPlayback(r.wasPlaying, 45000);
      if (!w) { log('after the reload the movie did not start'); hideNote(); return; }
      if (r.pos != null) {
        const cur = posOf(w.pl);
        if (cur != null && (cur < r.pos - 10000 || cur > r.pos + 3000)) {
          log('after the reload Netflix came back at ' + fmt(cur) + ' instead of ' + fmt(r.pos) + ': jumping there');
          await seekTo(r.pos);
        } else {
          log('resumed at ' + fmt(cur) + ' (was at ' + fmt(r.pos) + ')');
        }
      }
      note(r.hdr === 1 ? 'HDR on' : 'Normal screen', 2000, r.hdr === 1);
    } catch (e) {
      logErr('resume', e);
    } finally {
      S.busy = false;
      S.graceUntil = Math.max(S.graceUntil, now() + 3000);
    }
  }

  // ------------------------------------------------------------------ start-up
  function scanStartupData() {
    try {
      const rc = window.netflix && window.netflix.reactContext;
      const g = rc && rc.models && rc.models.graphql && rc.models.graphql.data;
      if (g) scanBadges(g, { n: 300000 }, null, 0); // e.g. the title in the big banner at the top
    } catch (e) { /* ignore */ }
    collectRelatives();
  }

  function onReady() {
    scanStartupData();
    resumeAfterReload();
    tick();
  }

  for (const fn of ['pushState', 'replaceState']) {
    try {
      const orig = history[fn];
      history[fn] = function () {
        const r = orig.apply(this, arguments);
        setTimeout(tick, 0);
        return r;
      };
    } catch (e) { /* ignore */ }
  }
  window.addEventListener('popstate', () => setTimeout(tick, 0));
  document.addEventListener('visibilitychange', () => tick());
  window.addEventListener('focus', () => tick());
  window.addEventListener('blur', () => tick());
  window.addEventListener('resize', () => tick());

  hello().then((ok) => {
    if (ok) log('started on ' + location.pathname + '; Windows HDR ' + S.hdr + '; automatic ' + S.auto);
    tick();
  });
  setInterval(tick, 500);
  setInterval(labelCheck, 2000);
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', onReady, { once: true });
  else onReady();

  if (TEST) TEST.api = { S, T, titles: () => titles, titleHdr, loadCanHdr, loadTemplate, tick, decide };
})();

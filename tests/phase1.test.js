'use strict';
const fs = require('fs');
const vm = require('vm');
const path = require('path');

const htmlPath = path.join(__dirname, '..', 'app/src/main/assets/index.html');
const javaPath = path.join(__dirname, '..', 'app/src/main/java/com/timefm/tv/MainActivity.java');
const html = fs.readFileSync(htmlPath, 'utf8');
const java = fs.readFileSync(javaPath, 'utf8');

let passed = 0, failed = 0;
function check(name, cond) {
  if (cond) { passed++; console.log('  ok - ' + name); }
  else { failed++; console.log('  FAIL - ' + name); }
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

console.log('Static checks');
const blocks = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]);
check('script blocks found (' + blocks.length + ')', blocks.length >= 7);
blocks.forEach((b, i) => {
  let ok = true;
  try { new vm.Script(b); } catch (e) { ok = false; console.log('    block ' + i + ': ' + e.message); }
  check('script block ' + i + ' syntax', ok);
});
check('no airplanes.live in HTML', !html.includes('airplanes.live'));
check('no airplanes.live in Java', !java.includes('airplanes.live'));
check('no itunes.apple.com in Java allowlist', !java.includes('itunes.apple.com'));
check('adsb.lol endpoint unchanged', html.includes('https://api.adsb.lol/v2/point/40.0456/-86.0086/30'));
check('adsb.fi fallback endpoint present', html.includes('https://opendata.adsb.fi/api/v3/lat/40.0456/lon/-86.0086/dist/30'));
check('native allowlist has exactly the approved hosts',
  ['api.adsb.lol', 'opendata.adsb.fi', 'feeds.npr.org', 'www.wthr.com']
    .every(h => java.includes('"' + h + '".equals(h)')));
check('no synchronous bridge calls in HTML', !/KankanData\.(spotify|data|connect)\(/.test(html));
check('async bridge used in HTML', html.includes('spotifyAsync') && html.includes('dataAsync'));
check('async bridge implemented in Java', java.includes('spotifyAsync') && java.includes('dataAsync') && java.includes('evaluateJavascript'));
check('Spotify QR pairing replaces browser login',
  !java.includes('127.0.0.1:8888') && !java.includes('ACTION_VIEW,Uri.parse(url)') &&
  java.includes('pairingStart') && java.includes('pairingFinish') &&
  html.includes('startPairing()') && html.includes('code_challenge_method=S256'));
check('relay URL is the deployed worker constant',
  java.includes('RELAY_BASE="https://time-fm.kevin-serrano22.workers.dev"') &&
  java.includes('REDIRECT=RELAY_BASE+"/callback"'));
check('QR library inlined (offline)', html.includes('qrcode') && !/<script[^>]+src=/.test(html));
check('version badge element present', html.includes('id="version"'));
check('utf-8 charset is first in head (mojibake fix)',
  html.indexOf('<head><meta charset="utf-8">') !== -1 &&
  html.indexOf('charset="utf-8"') < html.indexOf('<style>'));
check('viewport meta present', html.includes('<meta name="viewport" content="width=device-width,initial-scale=1">'));
check('WebView default text encoding UTF-8', java.includes('setDefaultTextEncodingName("UTF-8")'));
check('bottom stack: 100vh flex column, footer in flow (no absolute overlay)',
  html.includes('body{display:flex;flex-direction:column;height:100vh;max-height:100vh}') &&
  html.includes('footer{position:static;flex:none;height:6.2vh;') &&
  html.indexOf('footer{position:static') > html.indexOf('footer{position:absolute'));
check('bottom stack: fixed-height news/IND strips, panels flex-shrink',
  html.includes('#newsboard,#indboard{flex:none;height:5.6vh;') &&
  html.includes('.panels{flex:1 1 auto;min-height:0;max-height:40vh}') &&
  html.includes('main{flex:1 1 auto;min-height:0;display:flex;flex-direction:column}'));
check('ticker clipped to its row, credit/version/Diagnostics reserved',
  html.includes('.track{flex:1 1 auto;min-width:0;overflow:hidden}') &&
  html.includes('#league,#photocredit,#version,#diagbtn{flex:none;white-space:nowrap}'));
check('bottom stack DOM order: panels, news, footer (IND strip removed v1.4)',
  html.indexOf('class="panels"') < html.indexOf('id="newsboard"') &&
  html.indexOf('id="newsboard"') < html.indexOf('<footer>') &&
  !html.includes('id="indboard"') && !html.includes('KankanInd'));
check('layout containment CSS (minmax grid, shrinkable header)',
  html.includes('grid-template-columns:minmax(0,1fr) minmax(0,.8fr) minmax(0,1fr)') &&
  html.includes('#weatherwrap{flex:0 1 auto;min-width:0'));
check('radar darkened, cropped in wrapper, home dot marked (v1.4)',
  html.includes('filter:invert(.92) hue-rotate(180deg)') &&
  html.includes('id="radarwrap"') && html.includes('id="radarhome"'));
check('dashboard version 1.5.2', html.includes("VERSION='1.5.2'"));
check('diagnostics overlay present', html.includes('id="diagnostics"') && html.includes('id="diagbtn"'));
check('pairing overlay present', html.includes('id="pairing"') && html.includes('id="pairqr"'));
check('pairing QR fits TV viewport (vh-capped canvas, contained overlay)',
  html.includes('#pairqr canvas{display:block;width:min(56vh,80vw);height:min(56vh,80vw);') &&
  html.includes('max-width:56vh;max-height:56vh;aspect-ratio:1/1') &&
  html.includes('#pairing{box-sizing:border-box;width:100vw;height:100vh;max-width:100vw;') &&
  html.includes('#pairqr{box-sizing:border-box;padding:3vh;'));
check('dawn lake theme + wallpaper (less robotic)', html.includes('--hud-cyan:#ffd9a0') && html.includes("url('data:image/jpeg;base64,") && html.includes('Kankan family dashboard'));
check('no leftover JARVIS cyan/techno colors', !html.includes('#2ec5ff') &&
  !html.includes('rgba(46,197,255') && !html.includes('rgba(25,227,194') &&
  !html.includes('JARVIS'));
check('no Orbitron / HUD brackets / spinning rings', !html.includes('Orbitron') && html.includes('.panel::before,.panel::after{content:none') && html.includes('#clockwrap::after{content:none'));
check('wallpaper credit present (public domain)', html.includes('Bonnie Moreland, public domain'));
check('keyless Esri dark basemap, attribution in diagnostics not tile (v1.5.1)',
  html.includes('server.arcgisonline.com/ArcGIS/rest/services/Canvas/') &&
  html.includes('World_Dark_Gray_Base') && html.includes('World_Dark_Gray_Reference') &&
  html.includes("'/MapServer/tile/'+z+'/'+ty+'/'+tx") &&
  !html.includes('basemaps.cartocdn.com') &&
  !html.includes('id="flightattrib"') && html.includes('Tiles © Esri'));
check('uniform-scale map (no aspect distortion)', html.includes('preserveAspectRatio') && html.includes('viewW'));
check('Spotify album art large + capped (v1.5.1)', html.includes('#art{width:min(66%,26vh)') && html.includes('aspect-ratio:1/1'));
check('Connect Spotify hidden while connected (v1.5.1)',
  html.includes("getElementById('connectbtn').style.display='none'") &&
  html.includes("getElementById('connectbtn').style.display=''"));
check('high/low prominent in header + forecast', html.includes('class="hilo"') && html.includes("' H '+") && html.includes("'° / L '"));
check('last-known-good persisted to localStorage', html.includes('localStorage') && html.includes('cacheSave') && html.includes('cacheLoad'));
check('persist/restore wired for 8 components (IND board removed v1.4)',
  (html.match(/persist:function/g) || []).length === 8 &&
  (html.match(/restore:function/g) || []).length === 8);
const gradle = fs.readFileSync(path.join(__dirname, '..', 'app/build.gradle'), 'utf8');
check('buildToolsVersion pinned 35.0.0', gradle.includes('buildToolsVersion = "35.0.0"'));
check('versionCode 10 / versionName 1.5.2', gradle.includes('versionCode 10') && gradle.includes("versionName '1.5.2'"));
const assetsDir = path.join(__dirname, '..', 'app/src/main/assets');
const wallpaper = fs.readFileSync(path.join(assetsDir, 'wallpaper.jpg'));
check('wallpaper.jpg is a sane JPEG', wallpaper[0] === 0xFF && wallpaper[1] === 0xD8 && wallpaper.length > 50000 && wallpaper.length < 1000000);
check('nunito font embedded as data URI', html.includes("font-family:'Nunito'") && html.includes("url('data:font/woff2;base64,"));
check("Grandpa's cabin temp (Alder Lake WI) wired", html.includes('id="cabintemp"') &&
  html.includes('latitude=46.0881&longitude=-89.8196') && html.includes("Grandpa's cabin") &&
  html.includes("KankanCore.component('cabin'"));

console.log('Core logic tests');
// Load the KankanCore script block (first block) in a sandbox.
const sandbox = { console, setTimeout, clearTimeout, Promise, Date, Math, Error, JSON, Object, String, Number };
sandbox.window = sandbox;
vm.createContext(sandbox);
new vm.Script(blocks[0]).runInContext(sandbox);
const core = sandbox.KankanCore;
check('KankanCore exposed', !!core);
check('version is set', typeof core.version === 'string' && core.version.length > 0);

(async () => {
  // Bridge: resolve / reject / timeout
  sandbox.KankanData = {
    spotifyAsync: (action, id) => setTimeout(() => sandbox.__kankanCallback(id, true, '{"ok":1}'), 5),
    dataAsync: (url, id) => setTimeout(() => sandbox.__kankanCallback(id, false, 'Feed returned HTTP 403'), 5)
  };
  const payload = await core.bridge('spotify', 'state');
  check('bridge resolves with payload', payload === '{"ok":1}');
  let bridgeErr = '';
  try { await core.bridge('data', 'https://api.adsb.lol/x'); } catch (e) { bridgeErr = e.message; }
  check('bridge rejects with readable error', bridgeErr === 'Feed returned HTTP 403');
  sandbox.KankanData = { spotifyAsync: () => {}, dataAsync: () => {} }; // never replies
  // (timeout is 20s in production; verify pending entry exists instead of waiting)
  const p = core.bridge('spotify', 'state');
  p.catch(() => {});
  check('bridge call pending without blocking', p instanceof Promise);

  // In-flight guard: overlapping refresh() calls run once
  let runs = 0;
  const slow = core.component('test-slow', {
    label: 'Slow', interval: 60000, retries: 0,
    run: () => { runs++; return sleep(50); }
  });
  slow.start(); slow.refresh(); slow.refresh();
  await sleep(120);
  check('in-flight guard: single execution', runs === 1);
  check('component status ok + lastOk set', slow.state.status === 'ok' && slow.state.lastOk > 0);

  // Retry with backoff, then success
  let attempts = 0;
  const flaky = core.component('test-flaky', {
    label: 'Flaky', interval: 60000, retries: 2, retryDelays: [10, 20],
    run: () => { attempts++; if (attempts < 3) return Promise.reject(new Error('Network unavailable')); }
  });
  flaky.start();
  await sleep(150);
  check('bounded retries then success (3 attempts)', attempts === 3 && flaky.state.status === 'ok');

  // Failure after success: stale, last-known-good timestamp preserved, readable error
  let shouldFail = false, staleSeen = null;
  const feed = core.component('test-feed', {
    label: 'Feed', interval: 60000, retries: 1, retryDelays: [10],
    run: () => { if (shouldFail) return Promise.reject(new Error('Feed returned HTTP 503')); },
    onStale: (err, state) => { staleSeen = { err: err.message, lastOk: state.lastOk }; }
  });
  feed.start();
  await sleep(60);
  const goodTs = feed.state.lastOk;
  check('feed initial success recorded', goodTs > 0);
  shouldFail = true;
  feed.refresh();
  await sleep(120);
  check('failure keeps last-known-good timestamp', feed.state.lastOk === goodTs);
  check('status becomes stale (not error) with last-good data', feed.state.status === 'stale');
  check('onStale received readable error + timestamp', staleSeen && staleSeen.err === 'Feed returned HTTP 503' && staleSeen.lastOk === goodTs);
  check('staleText shows Last updated time', core.staleText(goodTs).startsWith('Last updated '));
  check('staleText with no data', core.staleText(0) === 'No data yet');
  // Recovery: API comes back, next refresh succeeds, failures reset
  shouldFail = false;
  feed.refresh();
  await sleep(60);
  check('automatic recovery after outage', feed.state.status === 'ok' && feed.state.failures === 0 && feed.state.lastOk >= goodTs);

  // Crash recovery: synchronous throw in run() does not kill the component
  let crashCount = 0;
  const crasher = core.component('test-crash', {
    label: 'Crasher', interval: 40, retries: 0,
    run: () => { crashCount++; if (crashCount === 1) throw new Error('boom'); }
  });
  crasher.start();
  await sleep(200);
  check('component recovers after crash (ran again, ok)', crashCount >= 2 && crasher.state.status === 'ok');

  // Diagnostics registry shape
  const reg = core.registry['test-feed'];
  check('diagnostics registry has label/status/lastOk/lastError',
    reg && reg.label === 'Feed' && 'status' in reg && 'lastOk' in reg && 'lastError' in reg);
  check('fmtTime(0) is "never"', core.fmtTime(0) === 'never');
  check('fmtTime formats a time', /\d/.test(core.fmtTime(Date.now())));

  // --- Persistence: last-known-good survives an app restart ---
  function loadCore(storageMock) {
    const sb = { console, setTimeout, clearTimeout, Promise, Date, Math, Error, JSON, Object, String, Number, Array };
    sb.window = sb;
    if (storageMock !== undefined) sb.localStorage = storageMock;
    vm.createContext(sb);
    new vm.Script(blocks[0]).runInContext(sb);
    return sb.KankanCore;
  }
  function mockStorage() {
    const map = new Map();
    return {
      map,
      getItem: k => (map.has(k) ? map.get(k) : null),
      setItem: (k, v) => map.set(k, String(v)),
      removeItem: k => map.delete(k)
    };
  }

  // cacheSave/cacheLoad roundtrip with timestamp
  const store1 = mockStorage();
  const coreA = loadCore(store1);
  check('cacheSave succeeds', coreA.cacheSave('weather', 'Noblesville<br>72°F', 123456789) === true);
  const loaded = coreA.cacheLoad('weather');
  check('cacheLoad returns data + timestamp', loaded && loaded.data === 'Noblesville<br>72°F' && loaded.ts === 123456789);
  check('cacheLoad miss returns null', coreA.cacheLoad('nope') === null);
  check('oversized payload is not persisted', coreA.cacheSave('big', 'x'.repeat(300000), Date.now()) === false && coreA.cacheLoad('big') === null);

  // Write on success, then "restart": fresh core, same storage
  const store2 = mockStorage();
  const coreB = loadCore(store2);
  let current = { temp: 72 };
  const compB = coreB.component('test-persist', {
    label: 'Persist', interval: 60000, retries: 0,
    run: () => {},
    persist: () => current,
    restore: () => { throw new Error('nothing to restore yet'); }
  });
  compB.start();
  await sleep(60);
  const savedRaw = store2.map.get('kankan.cache.v1.test-persist');
  check('persistence written on success', !!savedRaw);
  const saved = JSON.parse(savedRaw);
  check('persisted payload + timestamp stored', saved.data.temp === 72 && saved.ts === compB.state.lastOk && saved.ts > 0);

  const coreC = loadCore(store2); // simulated app restart
  let restored = null;
  const compC = coreC.component('test-persist', {
    label: 'Persist', interval: 60000, retries: 0,
    run: () => new Promise(() => {}), // first refresh still in flight
    persist: () => current,
    restore: (data, ts) => { restored = { data, ts }; }
  });
  check('cached data restored on startup', restored && restored.data.temp === 72);
  check('restored timestamp preserved exactly', restored && restored.ts === saved.ts);
  check('restored component marked stale with lastOk = cached ts',
    compC.state.status === 'stale' && compC.state.lastOk === saved.ts);
  check('staleText shows the preserved timestamp', coreC.staleText(compC.state.lastOk) === 'Last updated ' + coreC.fmtTime(saved.ts));

  // Stale timestamp from a previous day is preserved, not refreshed
  const store3 = mockStorage();
  const oldTs = Date.now() - 86400000;
  store3.setItem('kankan.cache.v1.test-old', JSON.stringify({ ts: oldTs, data: 'yesterday' }));
  const coreD = loadCore(store3);
  let restoredOld = null;
  const compD = coreD.component('test-old', {
    label: 'Old', interval: 60000, retries: 0,
    run: () => new Promise(() => {}),
    restore: (data, ts) => { restoredOld = { data, ts }; }
  });
  check('day-old cache restored with original timestamp', restoredOld && restoredOld.data === 'yesterday' && restoredOld.ts === oldTs && compD.state.lastOk === oldTs);

  // persist() returning null must not overwrite existing cache
  const coreE = loadCore(store3);
  const compE = coreE.component('test-old', {
    label: 'Old', interval: 60000, retries: 0,
    run: () => {},
    persist: () => null,
    restore: () => {}
  });
  compE.start();
  await sleep(60);
  check('persist null leaves existing cache intact', JSON.parse(store3.map.get('kankan.cache.v1.test-old')).ts === oldTs);

  // localStorage full / throwing on write: component still succeeds
  const throwingWrite = {
    getItem: () => null,
    setItem: () => { throw new Error('QuotaExceededError'); }
  };
  const coreF = loadCore(throwingWrite);
  const compF = coreF.component('test-quota', {
    label: 'Quota', interval: 60000, retries: 0,
    run: () => {},
    persist: () => ({ x: 1 }),
    restore: () => {}
  });
  compF.start();
  await sleep(60);
  check('localStorage write failure does not crash component', compF.state.status === 'ok' && compF.state.lastOk > 0);
  check('cacheSave reports failure instead of throwing', coreF.cacheSave('x', 1, Date.now()) === false);

  // localStorage throwing on read: startup/restore does not crash
  const throwingRead = {
    getItem: () => { throw new Error('SecurityError'); },
    setItem: () => {}
  };
  let compG = null, readThrew = false;
  try {
    const coreG = loadCore(throwingRead);
    compG = coreG.component('test-noread', {
      label: 'NoRead', interval: 60000, retries: 0,
      run: () => {},
      persist: () => ({ x: 1 }),
      restore: () => { throw new Error('should not be called'); }
    });
    compG.start();
  } catch (e) { readThrew = true; }
  await sleep(60);
  check('localStorage read failure does not crash startup', !readThrew && compG && compG.state.status === 'ok');

  // Corrupted cache content is ignored
  const store4 = mockStorage();
  store4.setItem('kankan.cache.v1.test-corrupt', '{not json');
  store4.setItem('kankan.cache.v1.test-shape', JSON.stringify({ nope: true }));
  const coreH = loadCore(store4);
  check('corrupted cache JSON ignored', coreH.cacheLoad('test-corrupt') === null);
  check('wrong-shape cache ignored', coreH.cacheLoad('test-shape') === null);
  let corruptRestoreCalled = false;
  const compH = coreH.component('test-corrupt', {
    label: 'Corrupt', interval: 60000, retries: 0,
    run: () => {},
    restore: () => { corruptRestoreCalled = true; }
  });
  compH.start();
  await sleep(60);
  check('corrupted cache does not block fresh start', !corruptRestoreCalled && compH.state.status === 'ok');

  // No localStorage at all (storage unavailable): core still works
  const coreI = loadCore(undefined);
  check('missing localStorage: cacheSave false, cacheLoad null',
    coreI.cacheSave('x', 1, Date.now()) === false && coreI.cacheLoad('x') === null);


  // --- Visual patch + forecast + IND board + news + QR pairing ---
  console.log('Patch logic tests');
  function blockWith(marker) {
    const b = blocks.find(x => x.includes(marker));
    if (!b) throw new Error('block not found: ' + marker);
    return b;
  }
  function stubEl(id) {
    return {
      id: id || '', children: [], style: {}, textContent: '', innerHTML: '',
      clientWidth: 572, clientHeight: 265,
      classList: { add() {}, remove() {}, contains: () => false },
      append(c) { this.children.push(c); },
      appendChild(c) { this.children.push(c); },
      replaceChildren() { this.children = []; },
      setAttribute() {}, getAttribute: () => null, removeAttribute() {},
      addEventListener() {}, focus() {},
      getBoundingClientRect: () => ({ width: 600 }),
      getContext: () => ({ fillRect() {}, set fillStyle(v) {} })
    };
  }
  function loadDashboard(extra) {
    const els = {};
    const sb = {
      console, setTimeout, clearTimeout, setInterval: () => 0, clearInterval,
      Promise, Date, Math, Error, JSON, Object, String, Number, Array,
      encodeURIComponent, Image: function () {}
    };
    sb.window = sb;
    sb.addEventListener = () => {};
    sb.localStorage = mockStorage();
    sb.document = {
      getElementById: id => els[id] || (els[id] = stubEl(id)),
      createElement: () => stubEl(),
      createElementNS: () => stubEl(),
      addEventListener() {},
      activeElement: null
    };
    if (extra) Object.assign(sb, extra);
    vm.createContext(sb);
    new vm.Script(blocks[0]).runInContext(sb); // KankanCore
    return sb;
  }

  // Flights: altitude bands, labels, parser, fallback shape
  const sbF = loadDashboard();
  new vm.Script(blockWith('KankanFlights')).runInContext(sbF);
  const KF = sbF.KankanFlights;
  check('altitude color bands (north woods palette)', KF.altitudeColor(5000) === '#8fd6a4' &&
    KF.altitudeColor(10000) === '#8fc7d9' && KF.altitudeColor(25000) === '#8fc7d9' &&
    KF.altitudeColor(38000) === '#e0a458' && KF.altitudeColor('ground') === '#c9d2bd' &&
    KF.altitudeColor(null) === '#c9d2bd');
  check('flight label full', KF.flightLabel([0, 0, 'UAL1843', 90, 38000, 413, 0]) === 'UAL1843 · 38k ft · 413kt');
  check('flight label ground', KF.flightLabel([0, 0, 'SWA1', null, 'ground', null, null]) === 'SWA1 · GND');
  check('flight label missing parts omitted', KF.flightLabel([0, 0, 'N123', null, null, null, null]) === 'N123');
  check('flight label low altitude', KF.flightLabel([0, 0, 'DAL9', 0, 4500, 250, 0]) === 'DAL9 · 4.5k ft · 250kt');
  check('flight label short drops speed', KF.flightLabel([0, 0, 'UAL1843', 90, 38000, 413, 0], 'short') === 'UAL1843 · 38k ft');
  check('flight label callsign-only', KF.flightLabel([0, 0, 'UAL1843', 90, 38000, 413, 0], 'callsign') === 'UAL1843');
  (function () {
    const rows = Array.from({length: 14}, (_, i) => [40.0456 + i * 0.05, -86.0086, 'AC' + i, 0, 30000, 400, 0]);
    const plan = KF.labelPlan(rows);
    check('labelPlan declutters v1.4 (4 callsign, 4 soft, 6 none)',
      plan.filter(m => m === 'callsign').length === 4 &&
      plan.filter(m => m === 'callsign-soft').length === 4 &&
      plan.filter(m => m === null).length === 6);
    check('labelPlan nearest aircraft get priority', plan[0] === 'callsign' && plan[13] === null);
    const few = KF.labelPlan(rows.slice(0, 3));
    check('labelPlan nearest labeled when sky is quiet', few.every(m => m === 'callsign'));
  })();
  const parsedAc = KF.parseAircraft(JSON.stringify({ ac: [
    { lat: 39.7, lon: -86.3, flight: ' SWA347 ', track: 270, alt_baro: 3000, gs: 180, baro_rate: -1024 },
    { lat: 39.72, lon: -86.29, flight: 'FDX1', alt_baro: 'ground' },
    { flight: 'NOPOS' }
  ] }));
  check('parseAircraft trims, keeps ground, drops no-position',
    parsedAc.length === 2 && parsedAc[0][2] === 'SWA347' && parsedAc[0][4] === 3000 &&
    parsedAc[0][6] === -1024 && parsedAc[1][4] === 'ground' && parsedAc[1][3] === null);
  let parseThrew = false;
  try { KF.parseAircraft('not json'); } catch (e) { parseThrew = true; }
  check('parseAircraft rejects unreadable data (triggers fallback)', parseThrew);
  // Tile math: uniform scale — same px-per-world-px on both axes, center preserved
  (function () {
    const z = 9, n = Math.pow(2, z);
    const xy = (lat, lon) => [(lon + 180) / 360 * n, (1 - Math.asinh(Math.tan(lat * Math.PI / 180)) / Math.PI) / 2 * n];
    const VIEW_H = 512, aspect = 572 / 265, viewW = VIEW_H * aspect;
    const c = xy(39.96, -86.12);
    const originX = c[0] * 256 - viewW / 2, originY = c[1] * 256 - VIEW_H / 2;
    const scaleX = 572 / viewW, scaleY = 265 / VIEW_H;
    check('map scale uniform (no distortion)', Math.abs(scaleX - scaleY) < 1e-9);
    const ind = xy(39.7173, -86.2944);
    const mx = ind[0] * 256 - originX, my = ind[1] * 256 - originY;
    check('IND marker inside viewBox', mx > 0 && mx < viewW && my > 0 && my < VIEW_H);
    const ctr = [c[0] * 256 - originX, c[1] * 256 - originY];
    check('map center preserved', Math.abs(ctr[0] - viewW / 2) < 1e-6 && Math.abs(ctr[1] - VIEW_H / 2) < 1e-6);
  })();

  // Forecast rows
  const sbW = loadDashboard();
  new vm.Script(blockWith('KankanForecast')).runInContext(sbW);
  const rows = sbW.KankanForecast.forecastRows({ daily: {
    time: ['2026-12-10', '2026-12-11', '2026-12-12'],
    weather_code: [3, 71, 0],
    temperature_2m_max: [45.4, 38.6, 50.2],
    temperature_2m_min: [32.1, 28.4, 35.5],
    precipitation_probability_max: [20, 80, null]
  } });
  check('forecast rows: labels + hi/lo + precip',
    rows.length === 3 && rows[0][0] === 'Today' && rows[1][0] === 'Tomorrow' &&
    rows[0][2] === 45 && rows[0][3] === 32 && rows[1][4] === 80 && rows[2][4] === null);

  // Grandpa's cabin (Alder Lake, WI) temperature text
  check('cabin text: label, rounded temp, condition',
    sbW.KankanCabin.cabinText({ current: { temperature_2m: 13.9, weather_code: 45 } }) ===
      "Grandpa's cabin ☁ 14°F · foggy" &&
    sbW.KankanCabin.cabinText({ current: { temperature_2m: 72.4, weather_code: 0 } }) ===
      "Grandpa's cabin ☀ 72°F · clear");
  let cabinThrew = false;
  try { sbW.KankanCabin.cabinText({ current: {} }); } catch (e) { cabinThrew = true; }
  check('cabin text rejects unreadable data (keeps last good)', cabinThrew);

  // v1.4 split-flap board: closest flights, airline detection, header/loon/board markup
  (function () {
    const rows = [
      [40.30, -86.01, 'DAL8851', 180, 9000, 250, -500, 'a1', 'B739'],
      [40.06, -86.02, 'N6209X', 90, 3200, 110, 0, 'b2', 'C172'],
      [40.15, -85.95, 'SWA4803', 270, 35000, 450, 0, 'c3', 'B38M'],
      [39.72, -86.29, 'FDX300', null, 'ground', 0, null, 'd4', 'B77L'],
      [40.05, -86.01, '', 0, 5000, 100, 0, 'e5', '']
    ];
    const top = KF.closestFlights(rows, 3);
    check('closestFlights returns 3 nearest with callsigns, sorted',
      top.length === 3 && top[0].row[2] === 'N6209X' &&
      top[1].dist < top[2].dist && top.every(t => t.row[2]));
    check('closestFlights empty-safe', KF.closestFlights([], 3).length === 0 &&
      KF.closestFlights(null, 3).length === 0);
    check('distHomeMi sane (IND ~25mi from home)',
      KF.distHomeMi(39.7173, -86.2944) > 20 && KF.distHomeMi(39.7173, -86.2944) < 30);
    check('airline callsign detection (private excluded)',
      KF.isAirlineCallsign('DAL8851') && KF.isAirlineCallsign('SWA4803') &&
      !KF.isAirlineCallsign('N6209X') && !KF.isAirlineCallsign(''));
    check('parseAircraft keeps hex + type for board/trails',
      KF.parseAircraft(JSON.stringify({ ac: [{ lat: 40, lon: -86, flight: 'DAL1', hex: 'ABC123', t: 'B739' }] }))[0][8] === 'B739');
  })();
  check('v1.4 header: clock left, one weather card right, loon icon',
    html.includes('id="weathercard"') && html.includes('id="headleft"') &&
    html.includes('id="cabintext"') && !html.includes('🌲') && html.includes('data:image/png;base64,') &&
    html.indexOf('id="clock"') < html.indexOf('id="weathercard"') &&
    html.indexOf('id="forecast"') > html.indexOf('id="weathercard"'));
  check('v1.4 split-flap board markup (OVERHEAD title) + adsbdb enrichment + 8s cycle',
    html.includes('id="flapboard"') && html.includes('✈ OVERHEAD · CLOSEST TO HOME') && !html.includes('DEPARTURES') &&
    html.includes('api.adsbdb.com/v0/callsign/') && html.includes('flapflip') &&
    html.includes('},8000)'));
  check('native allowlist includes api.adsbdb.com', java.includes('api.adsbdb.com'));
  // v1.5.1 airline logos: ICAO->IATA map, Kiwi CDN, badge fallback
  check('airline IATA mapping (majors, cargo, regionals)',
    KF.airlineIata('AAL') === 'AA' && KF.airlineIata('DAL') === 'DL' &&
    KF.airlineIata('UAL') === 'UA' && KF.airlineIata('SWA') === 'WN' &&
    KF.airlineIata('FDX') === 'FX' && KF.airlineIata('UPS') === '5X' &&
    KF.airlineIata('RPA') === 'YX' && KF.airlineIata('ENY') === 'MQ' &&
    KF.airlineIata('SKW') === 'OO' && KF.airlineIata('JIA') === 'OH' &&
    KF.airlineIata('FFT') === 'F9' && KF.airlineIata('NKS') === 'NK' &&
    KF.airlineIata('ASA') === 'AS' && KF.airlineIata('JBU') === 'B6' &&
    KF.airlineIata('ACA') === 'AC' && KF.airlineIata('BAW') === 'BA' &&
    KF.airlineIata('DLH') === 'LH' && KF.airlineIata('GTI') === '5Y');
  check('airline IATA falls back to adsbdb airline iata, else empty',
    KF.airlineIata('XYZ', { airlineIata: 'ZZ' }) === 'ZZ' &&
    KF.airlineIata('XYZ', { airlineIata: 'bad!' }) === '' &&
    KF.airlineIata('XYZ') === '' && KF.airlineIata('N62') === '');
  check('airline logo URL is keyless Kiwi CDN pattern',
    KF.airlineLogoUrl('AA') === 'https://images.kiwi.com/airlines/64x64/AA.png');
  check('logo html: img with onerror fallback to colored badge',
    (() => { const h = KF.airlineBadgeHtml('FDX');
      return h.includes('images.kiwi.com/airlines/64x64/FX.png') &&
        h.includes('onerror="__airlineLogo(this,false)"') &&
        h.includes('class="airline-badge"') && h.includes('>FDX<'); })());
  check('unmapped airline gets badge only, no broken img',
    (() => { const h = KF.airlineBadgeHtml('XYZ');
      return !h.includes('<img') && h.includes('>XYZ<'); })());
  check('logo is plain WebView img, native allowlist untouched',
    !java.includes('images.kiwi.com') && html.includes('.airline-logo img'));

  // News: RSS fixture parse, merge/dedupe, relative time, rotation
  function fakeDoc(items) {
    return {
      querySelector: () => null,
      querySelectorAll: sel => sel === 'item' ? items.map(it => ({
        querySelector: s => s === 'title' ? { textContent: it[0] }
          : s === 'pubDate' && it[1] ? { textContent: it[1] } : null
      })) : []
    };
  }
  let fixture = [];
  const sbN = loadDashboard({
    DOMParser: function () { this.parseFromString = () => fakeDoc(fixture); }
  });
  new vm.Script(blockWith('KankanNews')).runInContext(sbN);
  const KN = sbN.KankanNews;
  fixture = [['  Local   story one ', 'Thu, 10 Dec 2026 22:09:07 +0000'],
    ['Older story', 'Thu, 10 Dec 2026 20:00:00 +0000'],
    ['No date story', null], ['', 'Thu, 10 Dec 2026 23:00:00 +0000']];
  const parsedNews = KN.parseRss('<rss/>', 'WTHR');
  check('RSS fixture parsed, titles cleaned, dateless kept last',
    parsedNews.length === 3 && parsedNews[0][0] === 'Local story one' && parsedNews[2][2] === 0);
  const merged = KN.mergeNews([parsedNews,
    [['Local story one', 'NPR', 9999999999999],
     ['National story', 'NPR', Date.parse('Thu, 10 Dec 2026 21:00:00 +0000')]]]);
  check('news merge dedupes by title, newest first',
    merged.filter(m => m[0] === 'Local story one').length === 1 && merged[0][0] === 'Local story one');
  const nowTs = Date.parse('2026-12-10T23:00:00Z');
  check('relative time formats',
    KN.relativeTime(nowTs - 30 * 60000, nowTs) === '30m ago' &&
    KN.relativeTime(nowTs - 2 * 3600000, nowTs) === '2h ago' &&
    KN.relativeTime(0, nowTs) === '');
  check('rotation index advances and wraps',
    KN.nextIndex(0, 3) === 1 && KN.nextIndex(2, 3) === 0 && KN.nextIndex(0, 0) === 0);

  // QR pairing: authorize URL + poll state machine
  const sbP = loadDashboard();
  new vm.Script(blockWith('KankanPairing')).runInContext(sbP);
  const KP = sbP.KankanPairing;
  const authUrl = KP.buildAuthorizeUrl({
    clientId: 'cid123', redirectUri: 'https://relay.example.workers.dev/callback',
    challenge: 'CHAL', state: 'pairingId22charsAAAAAA.nonce22charsBBBBBBBBBB',
    scope: 'user-read-playback-state user-read-currently-playing user-modify-playback-state'
  });
  const u = new URL(authUrl);
  check('authorize URL params correct',
    u.origin + u.pathname === 'https://accounts.spotify.com/authorize' &&
    u.searchParams.get('client_id') === 'cid123' &&
    u.searchParams.get('response_type') === 'code' &&
    u.searchParams.get('redirect_uri') === 'https://relay.example.workers.dev/callback' &&
    u.searchParams.get('code_challenge_method') === 'S256' &&
    u.searchParams.get('code_challenge') === 'CHAL' &&
    u.searchParams.get('state') === 'pairingId22charsAAAAAA.nonce22charsBBBBBBBBBB' &&
    u.searchParams.get('scope').includes('user-modify-playback-state'));
  const noSleep = () => Promise.resolve();
  // Poll: 404, 404, then code
  let pollCalls = 0;
  const pollOk = await KP.pollPairing({
    relayBase: 'https://relay.example', pairingId: 'PID', sleepFn: noSleep,
    fetchFn: () => {
      pollCalls++;
      if (pollCalls < 3) return Promise.resolve({ status: 404, ok: false });
      return Promise.resolve({ status: 200, ok: true, json: () => Promise.resolve({ code: 'CODE1', nonce: 'NONCE1' }) });
    }
  });
  check('poll succeeds after 404s', pollOk.code === 'CODE1' && pollOk.nonce === 'NONCE1' && pollCalls === 3);
  // Poll: denied
  let deniedKind = '';
  try {
    await KP.pollPairing({
      relayBase: 'https://relay.example', pairingId: 'PID', sleepFn: noSleep,
      fetchFn: () => Promise.resolve({ status: 200, ok: true, json: () => Promise.resolve({ error: 'access_denied', nonce: 'N' }) })
    });
  } catch (e) { deniedKind = e.pairingError; }
  check('poll denied surfaces clearly', deniedKind === 'denied');
  // Poll: expiry (fake clock advancing past timeout)
  let fakeNow = 0, expiredKind = '';
  try {
    await KP.pollPairing({
      relayBase: 'https://relay.example', pairingId: 'PID',
      intervalMs: 2000, timeoutMs: 5000,
      nowFn: () => fakeNow,
      sleepFn: ms => { fakeNow += ms; return Promise.resolve(); },
      fetchFn: () => Promise.resolve({ status: 404, ok: false })
    });
  } catch (e) { expiredKind = e.pairingError; }
  check('poll expires after timeout', expiredKind === 'expired');
  // Poll: transient network failures then success
  let netCalls = 0;
  const pollNet = await KP.pollPairing({
    relayBase: 'https://relay.example', pairingId: 'PID', sleepFn: noSleep,
    fetchFn: () => {
      netCalls++;
      if (netCalls < 3) return Promise.reject(new Error('offline'));
      return Promise.resolve({ status: 200, ok: true, json: () => Promise.resolve({ code: 'C2', nonce: 'N2' }) });
    }
  });
  check('poll survives transient network failures', pollNet.code === 'C2' && netCalls === 3);
  // Poll: persistent network failure -> network error at timeout
  let fakeNow2 = 0, netKind = '';
  try {
    await KP.pollPairing({
      relayBase: 'https://relay.example', pairingId: 'PID',
      intervalMs: 2000, timeoutMs: 5000,
      nowFn: () => fakeNow2,
      sleepFn: ms => { fakeNow2 += ms; return Promise.resolve(); },
      fetchFn: () => Promise.reject(new Error('offline'))
    });
  } catch (e) { netKind = e.pairingError; }
  check('poll persistent network failure reported', netKind === 'network');
  // Poll: cancellation
  let cancelKind = '';
  try {
    await KP.pollPairing({
      relayBase: 'https://relay.example', pairingId: 'PID', sleepFn: noSleep,
      isCancelled: () => true,
      fetchFn: () => Promise.resolve({ status: 404, ok: false })
    });
  } catch (e) { cancelKind = e.pairingError; }
  check('poll cancellation honored', cancelKind === 'cancelled');


  // Ring Front Door (v1.5 Layout A)
  const ringJava = fs.readFileSync(path.join(__dirname,
    '..', 'app/src/main/java/com/timefm/tv/RingManager.java'), 'utf8');
  check('Layout A: four panels, sports ticker + top stories intact',
    html.includes('grid-template-columns:minmax(0,1fr) minmax(0,.82fr) minmax(0,1.08fr) minmax(0,.95fr)') &&
    html.indexOf('id="ringpanel"') > html.indexOf('id="flapboard"') &&
    html.indexOf('id="ringpanel"') < html.indexOf('id="newsboard"') &&
    html.includes('id="ticker"') && html.includes('id="newsboard"'));
  check('Ring tile: live video, badge, caption, focusable, fullscreen',
    html.includes('id="ringvideo"') && html.includes('autoplay muted playsinline') &&
    html.includes('id="ringbadge"') && html.includes('id="ringcaption"') &&
    html.includes('tabindex="0"') && html.includes('ring-full') &&
    html.includes("ring:'Front Door'"));
  check('Ring pairing overlay + QR', html.includes('id="ringpairing"') &&
    html.includes('id="ringpairqr"') && html.includes('startRingPairing') &&
    html.includes("/ring?pair=") && !html.includes('/ring-pair/'));
  check('Ring WebRTC: werift layout (audio sendrecv first, video recvonly), watchdog, backoff',
    html.indexOf("direction:'sendrecv'") < html.indexOf("addTransceiver('video',{direction:'recvonly'})") &&
    html.includes("bundlePolicy:'max-compat'") &&
    html.includes('stun.kinesisvideo.us-east-1.amazonaws.com:443') &&
    html.includes('setCodecPreferences') && html.includes('fixAnswerSdp') &&
    html.includes('remoteIceQueue') && html.includes('new MediaStream()') &&
    html.includes('candidate-pair') && html.includes('iceState') &&
    html.includes('SESSION_CAP_MS=9*60*1000') && html.includes('STALL_MS=15000') &&
    html.includes('GRACE_MS=20000') && html.includes('getStats') &&
    html.includes('framesDecoded') && html.includes('ensurePlaying') &&
    html.includes('__kankanRingSignal') && html.includes('__kankanRingState'));
  check('Ring token never in page JS / diagnostics',
    !html.includes('ring_refresh') && !html.includes('refreshToken') &&
    html.includes('KankanRingDiag') && !html.includes('oauth.ring.com'));
  check('RingManager: OAuth rotation persisted, Front door select, snapshot',
    ringJava.includes('oauth.ring.com/oauth/token') &&
    ringJava.includes('ring_official_android') &&
    ringJava.includes('putString("ring_refresh", rotated)') &&
    ringJava.includes('"front door".equalsIgnoreCase') &&
    ringJava.includes('snapshots/image/'));
  check('RingManager: native signaling, UA header, ping/activate, OkHttp',
    ringJava.includes('api.prod.signalling.ring.devices.a2z.com') &&
    ringJava.includes('android:com.ringapp') &&
    ringJava.includes('activate_session') && ringJava.includes('stream_options') &&
    ringJava.includes('clap/ticket/request/signalsocket') &&
    gradle.includes('com.squareup.okhttp3:okhttp'));
  check('Ring bridge wired in MainActivity, lifecycle stop',
    java.includes('ringLiveStart') && java.includes('ringPairFinish') &&
    java.includes('ring.stopLive()') && java.includes('setMediaPlaybackRequiresUserGesture(false)'));
  // Backoff logic (pure helpers, no DOM)
  const sbR = { console, setTimeout, clearTimeout, Promise, Date, Math, Error, JSON, Object, String, Number };
  sbR.window = sbR;
  vm.createContext(sbR);
  new vm.Script(blockWith('Ring Front Door live tile')).runInContext(sbR);
  const KR = sbR.KankanRing;
  check('ring backoff sequence 1/2/5/10/30s with jitter bounds',
    KR.backoffDelay(0, 0, 0.5) === 1000 && KR.backoffDelay(1, 0, 0.5) === 2000 &&
    KR.backoffDelay(2, 0, 0.5) === 5000 && KR.backoffDelay(3, 0, 0.5) === 10000 &&
    KR.backoffDelay(9, 0, 0.5) === 30000);
  check('ring stall: grace period after connect, then 15s no-progress',
    KR.stallDecision(10000, 0, 0) === false &&
    KR.stallDecision(30000, 20000, 20000) === false &&
    KR.stallDecision(40000, 1000, 20000) === true &&
    KR.stallDecision(34000, 1000, 20000) === false);
  check('ring answer SDP fix: video sendrecv->sendonly, audio untouched',
    KR.fixAnswerSdp('v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=sendrecv\r\n' +
      'm=video 9 UDP/TLS/RTP/SAVPF 102\r\na=sendrecv\r\n') ===
      'v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=sendrecv\r\n' +
      'm=video 9 UDP/TLS/RTP/SAVPF 102\r\na=sendonly\r\n\r\n');
  check('ring auth failures slow to 60s after 3',
    KR.backoffDelay(0, 3, 0.5) === 60000 && KR.backoffDelay(0, 2, 0.5) === 1000);

  console.log('\n' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });

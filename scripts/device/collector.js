/*
 * Scenographist device collector (#147, #157). A same-origin snippet for any
 * browser with a console (remote Web Inspector / chrome://inspect) or as a
 * bookmarklet. It adds NO code to the app and sends nothing anywhere: results
 * stay in this tab until the operator copies them.
 *
 * Run it on `/api/health` of the fixture origin. That page loads no app
 * assets, so a cold sample stays cold. The collector signs in with the fixture
 * account through the API, then opens the route in a full-screen same-origin
 * iframe and measures:
 *   - firstEditableMs: the first frame after the viewport canvas exists and the
 *     editable object is an enabled outliner button ("outliner-button", the
 *     desktop harness definition), or, where the layout has no outliner
 *     (phones), the first frame after the scene API response ended with a
 *     canvas present ("scene-response+canvas"). Both are recorded when both occur.
 *   - contentVisibleMs (large asset): the viewport stats report the GLB triangles.
 *   - orbit: requestAnimationFrame deltas for `orbitSeconds` while the operator drags.
 *   - inputDelay: Event Timing API (processingStart - startTime), where supported.
 *   - peakJsHeapBytes: performance.memory (Chromium only), sampled every 250 ms.
 *   - resourceTiming: per-category bytes and served-from inference. This is
 *     NOT the authoritative wire figure; use the wire counter or the inspector.
 *
 * Timestamps are milliseconds from the iframe's navigation start. Usage, in the console of /api/health:
 *   SGDevice.run({ route: '/studio/<id>?workspace=advanced', editable: 'Stage', load: 'cold', sample: 1, label: 'venue',
 *                  email: '…@example.test', password: '…' })
 *   SGDevice.run({ ..., largeAsset: true, minTriangles: 980000 })
 *   SGDevice.background({ route: '/studio/<id>?workspace=advanced', editable: 'Large grid', email, password }) … SGDevice.finish()
 *   SGDevice.copy()   // all results as JSON (also shown in the panel)
 */
(function () {
  'use strict';
  if (window.SGDevice) { window.SGDevice.show(); return; }
  var VERSION = 'scenographist.device-collector/1';
  // /api/health is JSON, so it has no viewport meta: a phone would lay it (and the measured
  // frame, which fills it) out at the ~980 px desktop default instead of the device width.
  // Add the app's own viewport meta first, so the frame gets the layout the app gets.
  if (!document.querySelector('meta[name="viewport"]')) {
    var vp = document.createElement('meta'); vp.name = 'viewport'; vp.content = 'width=device-width, initial-scale=1.0'; // as client/index.html
    (document.head || document.documentElement).appendChild(vp);
  }
  // Results are also kept in this origin's localStorage, so a reloaded or discarded
  // tab loses nothing: paste the collector again and it restores them. clear() empties both.
  var STORE = 'scenographist.device-collector.results';
  var results = [];
  try { var kept = JSON.parse(localStorage.getItem(STORE) || '[]'); if (Array.isArray(kept)) results = kept; } catch (e) { /* storage unavailable: memory only */ }
  function save() { try { localStorage.setItem(STORE, JSON.stringify(results)); return true; } catch (e) { return false; } }
  var frame = null, panel = null, text = null, statusLine = null, bgState = null;

  /** A new identity for every attempt, also over plain http where crypto.randomUUID is absent. */
  function observationId() { return 'obs-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10); }
  function now(win) { return win.performance.now(); }
  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  /** Stop a sample whose frame was closed or replaced (Close frame, a second run), instead of waiting out timeoutMs. */
  function guard(win) { if (win !== window && (!frame || frame.contentWindow !== win)) throw new Error('interrupted: the measured frame was closed or replaced; re-run this sample with the same number'); }
  function nextFrame(win) {
    return new Promise(function (r, j) {
      var done = false;
      win.requestAnimationFrame(function () { done = true; r(now(win)); });
      if (win !== window) var iv = setInterval(function () { if (done) return clearInterval(iv); try { guard(win); } catch (e) { clearInterval(iv); j(e); } }, 500);
    });
  }
  function q(sorted, p) { return sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] : null; }
  function round(x) { return x === null || x === undefined ? null : Math.round(x * 10) / 10; }

  function ui() {
    if (panel) return;
    panel = document.createElement('div');
    panel.setAttribute('style', 'position:fixed;left:0;right:0;top:0;z-index:2147483647;font:12px/1.4 system-ui,sans-serif;background:rgba(0,0,0,.82);color:#fff;padding:4px 8px;pointer-events:none');
    statusLine = document.createElement('div');
    statusLine.setAttribute('role', 'status');
    var bar = document.createElement('div');
    bar.setAttribute('style', 'display:flex;gap:6px;margin-top:4px;pointer-events:auto');
    [['Copy JSON', copy], ['Show/hide results', toggle], ['Finish background', function () { finish(); }], ['Close frame', close]].forEach(function (b) {
      var btn = document.createElement('button'); btn.type = 'button'; btn.textContent = b[0];
      btn.setAttribute('style', 'font:inherit;min-height:32px;padding:2px 8px'); btn.onclick = b[1]; bar.appendChild(btn);
    });
    text = document.createElement('textarea');
    text.setAttribute('aria-label', 'Collected evidence JSON');
    text.setAttribute('style', 'display:none;width:100%;height:40vh;margin-top:4px;font:11px monospace;pointer-events:auto');
    text.readOnly = true;
    panel.appendChild(statusLine); panel.appendChild(bar); panel.appendChild(text);
    document.body.appendChild(panel);
  }
  function status(msg) { ui(); statusLine.textContent = msg; try { console.log('[SGDevice] ' + msg); } catch (e) { /* no console */ } }
  function render() { ui(); text.value = JSON.stringify({ collector: VERSION, results: results }, null, 2); }
  function toggle() { ui(); text.style.display = text.style.display === 'none' ? 'block' : 'none'; render(); }
  function copy() {
    render();
    var json = text.value;
    if (navigator.clipboard && window.isSecureContext) navigator.clipboard.writeText(json).then(function () { status('Copied ' + results.length + ' result(s).'); }, function () { text.style.display = 'block'; text.select(); });
    else { text.style.display = 'block'; text.focus(); text.select(); status('Select-all is active: copy the JSON from the box.'); }
    return json;
  }
  function close() { if (frame) { frame.remove(); frame = null; } }

  function environment() {
    var gl = null, renderer = null, vendor = null;
    try {
      gl = document.createElement('canvas').getContext('webgl2') || document.createElement('canvas').getContext('webgl');
      var ext = gl && gl.getExtension('WEBGL_debug_renderer_info');
      renderer = gl ? gl.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER) : null;
      vendor = gl ? gl.getParameter(ext ? ext.UNMASKED_VENDOR_WEBGL : gl.VENDOR) : null;
    } catch (e) { /* reported as null */ }
    var c = navigator.connection || {};
    return {
      userAgent: navigator.userAgent, viewport: innerWidth + 'x' + innerHeight, screen: screen.width + 'x' + screen.height, devicePixelRatio: devicePixelRatio,
      secureContext: !!window.isSecureContext, webgl: gl ? (typeof WebGL2RenderingContext !== 'undefined' && gl instanceof WebGL2RenderingContext ? 'webgl2' : 'webgl') : null,
      timeZone: (function () { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || null; } catch (e) { return null; } })(),
      utcOffsetMinutes: -new Date().getTimezoneOffset(),
      renderer: renderer, vendor: vendor, effectiveType: c.effectiveType || null, downlinkMbps: c.downlink || null, rttMs: c.rtt || null,
      supports: {
        eventTiming: !!(window.PerformanceObserver && PerformanceObserver.supportedEntryTypes && PerformanceObserver.supportedEntryTypes.indexOf('event') >= 0),
        longTask: !!(window.PerformanceObserver && PerformanceObserver.supportedEntryTypes && PerformanceObserver.supportedEntryTypes.indexOf('longtask') >= 0),
        jsHeap: !!(performance.memory && performance.memory.usedJSHeapSize),
      },
    };
  }

  async function signIn(o) {
    var me = await fetch('/api/auth/user', { credentials: 'same-origin' });
    if (me.ok) return 'existing-session';
    if (!o.email || !o.password) throw new Error('Not signed in: pass email and password from the fixture manifest.');
    var res = await fetch('/api/auth/login', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: o.email, password: o.password }) });
    if (!res.ok) throw new Error('Sign-in failed: HTTP ' + res.status);
    return 'signed-in';
  }

  function category(url, initiator) {
    var path = new URL(url).pathname;
    if (initiator === 'navigation') return 'document';
    if (path.indexOf('/api/assets/') === 0) return 'asset';
    if (path.indexOf('/api/') === 0) return 'api';
    if (/\.m?js$/.test(path)) return 'js';
    if (/\.css$/.test(path)) return 'css';
    if (/\.(woff2?|ttf|otf)$/.test(path)) return 'font';
    if (/\.(png|jpe?g|webp|avif|svg|gif|ico)$/.test(path)) return 'image';
    if (/\.wasm$/.test(path)) return 'wasm';
    return 'other';
  }
  /** Resource Timing per category. An inference: 'cache' (no bytes), 'revalidated' (header bytes, no body), 'network' (a body). */
  function resourceTiming(win, before) {
    var entries = win.performance.getEntriesByType('navigation').concat(win.performance.getEntriesByType('resource'));
    var out = {}, transferSizeSeen = false;
    entries.forEach(function (e) {
      if (e.name.indexOf('http') !== 0 || (before !== undefined && e.responseEnd > before)) return;
      var c = out[category(e.name, e.initiatorType)] || (out[category(e.name, e.initiatorType)] = { requests: 0, transferBytes: 0, cache: 0, revalidated: 0, network: 0, unknown: 0 });
      c.requests++;
      if (e.transferSize > 0) transferSizeSeen = true;
      c.transferBytes += e.transferSize || 0;
      if (e.deliveryType === 'cache' || (e.transferSize === 0 && e.encodedBodySize > 0)) c.cache++;
      // A 304 shows as header bytes with no body (Resource Timing reports its status as 200).
      else if (e.transferSize > 0 && e.encodedBodySize === 0) c.revalidated++;
      else if (e.transferSize > 0) c.network++;
      else c.unknown++;
    });
    var total = 0; Object.keys(out).forEach(function (k) { total += out[k].transferBytes; });
    return { totalTransferBytes: total, transferSizeExposed: transferSizeSeen, byCategory: out };
  }
  function assetRequests(win) {
    return win.performance.getEntriesByType('resource').filter(function (e) { return new URL(e.name).pathname.indexOf('/api/assets/') === 0; })
      .map(function (e) { return { startMs: Math.round(e.startTime), responseEndMs: Math.round(e.responseEnd), transferSize: e.transferSize, encodedBodySize: e.encodedBodySize, deliveryType: e.deliveryType === undefined ? null : e.deliveryType }; });
  }
  function sceneResponseEnd(win, route) {
    var id = route.split('?')[0].split('/').pop();
    var hit = win.performance.getEntriesByType('resource').filter(function (e) { return new URL(e.name).pathname === '/api/scenes/' + id; });
    return hit.length ? Math.min.apply(null, hit.map(function (e) { return e.responseEnd; })) : null;
  }
  function viewportCanvas(doc) {
    var list = doc.querySelectorAll('[aria-label="Scene viewport"] canvas');
    for (var i = 0; i < list.length; i++) if (list[i].width > 0) return list[i];
    return null;
  }
  function editableButton(doc, name) {
    var b = doc.querySelectorAll('button');
    for (var i = 0; i < b.length; i++) if (b[i].textContent.trim() === name && !b[i].disabled) return b[i];
    return null;
  }
  function triangles(doc) {
    var max = 0;
    doc.querySelectorAll('[aria-label="Scene viewport"]').forEach(function (v) {
      var m = /([\d,]+) tris/.exec(v.textContent); if (m) max = Math.max(max, Number(m[1].replace(/,/g, '')));
    });
    return max;
  }
  function openFrame(route) {
    close();
    frame = document.createElement('iframe');
    frame.title = 'Scenographist route under measurement';
    frame.setAttribute('style', 'position:fixed;inset:0;width:100vw;height:100vh;border:0;z-index:2147483646;background:#fff');
    document.body.appendChild(frame);
    frame.src = route;
    return frame;
  }
  async function committed(route, timeoutMs) {
    var path = route.split('?')[0], start = Date.now();
    while (Date.now() - start < timeoutMs) {
      try { var w = frame.contentWindow; if (w && w.location.pathname === path && w.document.readyState !== 'uninitialized') return w; } catch (e) { /* not yet */ }
      await sleep(5);
    }
    throw new Error('Route did not commit in the frame');
  }

  function heapSampler(win) {
    var peak = null, timer = setInterval(function () {
      try { var m = win.performance.memory; if (m && m.usedJSHeapSize) peak = Math.max(peak || 0, m.usedJSHeapSize); } catch (e) { /* frame gone */ }
    }, 250);
    return function () { clearInterval(timer); return peak; };
  }
  function eventTiming(win) {
    var entries = [];
    var supported = !!(win.PerformanceObserver && win.PerformanceObserver.supportedEntryTypes && win.PerformanceObserver.supportedEntryTypes.indexOf('event') >= 0);
    var observers = [];
    if (supported) {
      try {
        var o = new win.PerformanceObserver(function (l) { l.getEntries().forEach(function (e) { entries.push(e); }); });
        o.observe({ type: 'event', buffered: true, durationThreshold: 16 }); observers.push(o);
        var f = new win.PerformanceObserver(function (l) { l.getEntries().forEach(function (e) { entries.push(e); }); });
        f.observe({ type: 'first-input', buffered: true }); observers.push(f);
      } catch (e) { supported = false; }
    }
    return function () {
      observers.forEach(function (o) { o.disconnect(); });
      if (!supported) return { supported: false, source: 'Event Timing API unavailable in this browser' };
      var delays = entries.map(function (e) { return e.processingStart - e.startTime; }).filter(function (d) { return d >= 0; }).sort(function (a, b) { return a - b; });
      var durations = entries.map(function (e) { return e.duration; }).sort(function (a, b) { return a - b; });
      var types = {}; entries.forEach(function (e) { types[e.name] = (types[e.name] || 0) + 1; });
      return { supported: true, source: 'Event Timing API (entries >= 16 ms plus first-input)', count: entries.length, delayP50Ms: round(q(delays, 0.5)), delayP95Ms: round(q(delays, 0.95)), delayMaxMs: round(delays.length ? delays[delays.length - 1] : null), durationP95Ms: round(q(durations, 0.95)), types: types };
    };
  }
  /** Optional software sampling bound; fixed-window physical runs keep their default. */
  function orbitBounds(seconds, minimumFrames, maximumSeconds) {
    minimumFrames = minimumFrames === undefined ? 0 : minimumFrames;
    maximumSeconds = maximumSeconds === undefined ? seconds : maximumSeconds;
    if (!Number.isFinite(seconds) || seconds <= 0 || seconds > 120 || !Number.isInteger(minimumFrames) || minimumFrames < 0 || minimumFrames > 1000 || !Number.isFinite(maximumSeconds) || maximumSeconds < seconds || maximumSeconds > 120) throw new Error('Invalid bounded orbit sampling request');
    return { seconds: seconds, minimumFrames: minimumFrames, maximumSeconds: maximumSeconds };
  }
  function moreOrbitSamples(bounds, elapsedMs, frames) { return elapsedMs < bounds.seconds * 1000 || (frames < bounds.minimumFrames && elapsedMs < bounds.maximumSeconds * 1000); }
  async function orbit(win, seconds, minimumFrames, maximumSeconds) {
    var bounds = orbitBounds(seconds, minimumFrames, maximumSeconds);
    var frames = [], moves = 0, last = now(win), running = true;
    var count = function () { moves++; };
    win.document.addEventListener('pointermove', count, true);
    win.document.addEventListener('touchmove', count, true);
    for (var s = 3; s > 0; s--) { status('Orbit in ' + s + ' s: drag one finger across the viewport for ' + seconds + ' s.'); await sleep(1000); }
    status('ORBIT NOW: keep dragging for ' + seconds + ' s.');
    last = now(win);
    var started = last;
    (function step(t) { if (!running) return; frames.push(t - last); last = t; win.requestAnimationFrame(step); })(last);
    await sleep(seconds * 1000);
    while (bounds.minimumFrames > 0 && moreOrbitSamples(bounds, now(win) - started, frames.length - 1)) { guard(win); await sleep(100); }
    running = false;
    var elapsedMs = now(win) - started;
    guard(win);
    win.document.removeEventListener('pointermove', count, true);
    win.document.removeEventListener('touchmove', count, true);
    var f = frames.slice(1).sort(function (a, b) { return a - b; });
    status('Orbit sample complete: ' + f.length + ' frames in ' + round(elapsedMs) + ' ms.');
    return { seconds: seconds, elapsedMs: round(elapsedMs), minimumFrames: bounds.minimumFrames, maximumSeconds: bounds.maximumSeconds, frames: f.length, p50Ms: round(q(f, 0.5)), p95Ms: round(q(f, 0.95)), maxMs: round(f.length ? f[f.length - 1] : null), over50Ms: f.filter(function (x) { return x > 50; }).length, inputMoves: moves, performed: moves >= 3 }; // a slow device coalesces moves: 3 is enough to show a drag happened
  }

  /** One cold or warm sample of one route. */
  async function run(o) {
    o = Object.assign({ load: 'cold', sample: 1, orbitSeconds: 10, largeAsset: false, minTriangles: 980000, timeoutMs: 600000 }, o);
    if (!o.route) throw new Error('route is required');
    ui();
    var record = { kind: 'measurement', collector: VERSION, id: observationId(), recordedAt: new Date().toISOString(), label: o.label || o.route, route: o.route, load: o.load, sample: o.sample, environment: environment(), session: null };
    try {
      record.session = await signIn(o);
      status('Loading ' + (o.label || o.route) + ' (' + o.load + ' #' + o.sample + ')…');
      openFrame(o.route);
      var win = await committed(o.route, 60000);
      var stopHeap = heapSampler(win), stopEvents = eventTiming(win);
      // Wait for both signals; once one is seen, give the other time to appear.
      var outliner = null, fallback = null, start = Date.now(), firstHit = null;
      while (!(outliner !== null && fallback !== null) && Date.now() - start < o.timeoutMs) {
        // No outliner tree mounted (phone layouts): stop 2 s after the fallback; otherwise allow 20 s.
        guard(win);
        if (firstHit !== null && Date.now() - firstHit > (win.document.querySelector('[role="treeitem"]') ? 20000 : 2000)) break;
        var doc = win.document, canvas = viewportCanvas(doc);
        var outlinerNow = outliner === null && !!canvas && !!o.editable && !!editableButton(doc, o.editable);
        var fallbackNow = fallback === null && !!canvas && sceneResponseEnd(win, o.route) !== null;
        if (outlinerNow || fallbackNow) {
          var t = await nextFrame(win); // the same first frame for both signals when both hold
          if (outlinerNow) outliner = t;
          if (fallbackNow) fallback = t;
        }
        if (firstHit === null && (outliner !== null || fallback !== null)) firstHit = Date.now();
        await nextFrame(window);
      }
      record.firstEditable = {
        ms: round(outliner !== null ? outliner : fallback),
        method: outliner !== null ? 'outliner-button' : fallback !== null ? 'scene-response+canvas' : 'not-reached',
        outlinerButtonMs: round(outliner), sceneResponseCanvasMs: round(fallback), sceneResponseEndMs: round(sceneResponseEnd(win, o.route)),
      };
      record.resourceTimingAtFirstEditable = resourceTiming(win, record.firstEditable.ms === null ? undefined : record.firstEditable.ms);
      if (o.largeAsset) {
        var dress = null; win.document.querySelectorAll('button').forEach(function (b) { if (b.textContent.trim() === 'Dress 2' && b.offsetParent) dress = b; });
        if (dress) dress.click();
        status('Waiting for the large asset (' + o.minTriangles.toLocaleString() + ' triangles)…');
        var visible = null; start = Date.now();
        while (visible === null && Date.now() - start < o.timeoutMs) { guard(win); if (triangles(win.document) >= o.minTriangles) visible = await nextFrame(win); else await sleep(50); }
        record.contentVisibleMs = round(visible);
        record.contentVisibleMethod = 'viewport stats report >= ' + o.minTriangles + ' triangles (polled every 50 ms: an upper bound)';
        record.assetRequests = assetRequests(win);
      }
      await sleep(3000);
      record.orbit = o.orbitSeconds > 0 ? await orbit(win, o.orbitSeconds, o.minimumOrbitFrames, o.maximumOrbitSeconds) : null;
      record.inputDelay = stopEvents();
      record.peakJsHeapBytes = stopHeap();
      record.resourceTimingSettled = resourceTiming(win);
      var nav = win.performance.getEntriesByType('navigation')[0];
      record.frameViewport = win.innerWidth + 'x' + win.innerHeight; // the layout the measured route actually had
      record.navigation = nav ? { domContentLoadedMs: round(nav.domContentLoadedEventEnd), loadMs: round(nav.loadEventEnd) } : null;
      record.ok = record.firstEditable.ms !== null && (!o.largeAsset || record.contentVisibleMs !== null);
      status((record.ok ? 'Done: ' : 'INCOMPLETE: ') + record.label + ' ' + o.load + ' #' + o.sample + ' first editable ' + record.firstEditable.ms + ' ms. Copy JSON when finished.');
    } catch (e) {
      record.ok = false; record.error = String(e && e.message || e);
      status('FAILED: ' + record.error);
    }
    results.push(record); save(); render();
    return record;
  }

  /** Watch a route through OS backgrounding. Do the edit and selection by hand, background the browser, return, then Finish. */
  async function background(o) {
    o = Object.assign({ minTriangles: 0 }, o);
    await signIn(o);
    openFrame(o.route);
    var win = await committed(o.route, 60000);
    while (win.document.readyState !== 'complete') await sleep(50);
    var t0 = Date.now(), events = [], loads = 0;
    var log = function (type, extra) { events.push(Object.assign({ type: type, atMs: Date.now() - t0 }, extra || {})); render(); };
    // Any later load of the frame is a reload of the route (OS eviction or a crash recovery inside the tab).
    frame.addEventListener('load', function () { loads++; log('frame-load', { count: loads }); try { attach(frame.contentWindow); } catch (e) { /* cross-origin error page */ } });
    var attach = function (w) {
      ['visibilitychange', 'freeze', 'resume', 'pagehide', 'pageshow'].forEach(function (t) { w.document.addEventListener(t, function (e) { log(t, { visibility: w.document.visibilityState, persisted: e.persisted === undefined ? null : e.persisted }); }, true); });
      ['webglcontextlost', 'webglcontextrestored'].forEach(function (t) { w.document.addEventListener(t, function () { log(t); }, true); });
      w.addEventListener('online', function () { log('online'); }); w.addEventListener('offline', function () { log('offline'); });
    };
    attach(win);
    // The collector's own document too: some lifecycle events reach only the top frame.
    ['visibilitychange', 'freeze', 'resume', 'pagehide', 'pageshow'].forEach(function (t) { document.addEventListener(t, function (e) { log('collector-' + t, { visibility: document.visibilityState, persisted: e.persisted === undefined ? null : e.persisted }); }, true); });
    bgState = { o: o, win: win, t0: t0, events: events, record: { kind: 'background', collector: VERSION, id: observationId(), recordedAt: new Date().toISOString(), route: o.route, environment: environment() } };
    status('Background watch: select ' + (o.editable || 'the object') + ', edit x, background the browser, return, then press Finish background.');
    return bgState.record;
  }
  function finish() {
    if (!bgState) { status('No background watch is running.'); return null; }
    var w = frame && frame.contentWindow, doc = w && w.document, r = bgState.record;
    var hiddenAt = null; bgState.events.forEach(function (e) { if (hiddenAt === null && /visibilitychange/.test(e.type) && e.visibility === 'hidden') hiddenAt = e.atMs; });
    r.events = bgState.events;
    r.hiddenForMs = (function () { var h = null, total = 0; bgState.events.forEach(function (e) { if (!/visibilitychange/.test(e.type)) return; if (e.visibility === 'hidden' && h === null) h = e.atMs; if (e.visibility === 'visible' && h !== null) { total += e.atMs - h; h = null; } }); return total || null; })();
    r.afterReturn = doc ? {
      frameReloaded: bgState.events.some(function (e) { return e.type === 'frame-load'; }),
      canvasPresent: !!viewportCanvas(doc),
      resetNoticeVisible: !!doc.querySelector('[data-testid="viewport-context-lost"]'), // "The 3D view stopped after a graphics reset."
      restartControl: Array.prototype.some.call(doc.querySelectorAll('button'), function (b) { return /restart 3d view/i.test(b.textContent); }),
      trianglesShown: triangles(doc),
      assetRequestsAfterHidden: hiddenAt === null ? null : assetRequests(w).filter(function (a) { return a.startMs + (w.performance.timeOrigin - bgState.t0) >= hiddenAt; }),
      assetRequestsTotal: assetRequests(w),
    } : { framePresent: false };
    r.manual = { editKept: null, selectionKept: null, outcome: null, note: 'Operator fills: live | notice | reload | blank, and whether the edit and selection survived.' };
    results.push(r); save(); bgState = null; render();
    status('Background record saved. Fill the manual fields in the evidence file.');
    return r;
  }

  function clear() { results.length = 0; try { localStorage.removeItem(STORE); } catch (e) { /* nothing kept */ } render(); status('Cleared all results on this device.'); }

  window.SGDevice = { version: VERSION, run: run, background: background, finish: finish, copy: copy, show: function () { ui(); render(); }, close: close, clear: clear, results: results, environment: environment,
    // Pure helpers, exposed read-only for scripts/device/collector.test.mjs; calling them changes nothing.
    internals: Object.freeze({ q: q, round: round, resourceTiming: resourceTiming, orbitBounds: orbitBounds, moreOrbitSamples: moreOrbitSamples }) };
  ui(); status(results.length ? 'SGDevice ready. Restored ' + results.length + ' result(s) from before the reload; Copy JSON includes them.' : 'SGDevice ready. Call SGDevice.run({...}) from the console.');
})();

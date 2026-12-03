/* Offline Reviewer — plain JS, no build, works from file://.
   Plan: docs/07-offline-reviewer-plan.md */
(function () {
  'use strict';

  // ---------------------------------------------------------------------------
  // Storage
  // ---------------------------------------------------------------------------
  var KEYS = {
    bank: 'rv-bank-v1', files: 'rv-files-v1', progress: 'rv-progress-v1',
    prefs: 'rv-prefs-v1', setup: 'rv-setup-v1', meta: 'rv-meta-v1',
    reports: 'rv-reports-v1', daily: 'rv-daily-v1'
  };
  function load(key, fallback) {
    try { var v = localStorage.getItem(key); return v ? JSON.parse(v) : fallback; } catch (e) { return fallback; }
  }
  function save(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); return true; } catch (e) { return false; }
  }

  var bank = {};                           // id -> normalized question (persisted in IndexedDB)
  var files = load(KEYS.files, []);        // [{ name, count, at }]
  var progress = load(KEYS.progress, {});  // id -> { attempts, correct, last, lastOk, box, due }
  var meta = load(KEYS.meta, { suddenBest: 0 });
  var reports = load(KEYS.reports, {});                // id -> { id, reasons, note, at, updated, snapshot }
  var daily = Object.assign({ history: {}, today: null }, load(KEYS.daily, {})); // history: date -> { right, total }
  function saveReports() { save(KEYS.reports, reports); }
  function saveDaily() { save(KEYS.daily, daily); }
  var prefs = Object.assign({ theme: 'dark', reduceMotion: false, shuffle: true, examDate: '', passMark: 75, sound: true, haptics: true, skipReported: false }, load(KEYS.prefs, {}));

  // Question bank: IndexedDB, with localStorage as a fallback ---------------
  var DB_NAME = 'offline-reviewer', DB_STORE = 'questions';
  var db = null;
  function openDB() {
    return new Promise(function (resolve, reject) {
      if (!window.indexedDB) { reject(new Error('IndexedDB unavailable')); return; }
      var req;
      try { req = indexedDB.open(DB_NAME, 1); } catch (e) { reject(e); return; }
      req.onupgradeneeded = function () { req.result.createObjectStore(DB_STORE, { keyPath: 'id' }); };
      req.onsuccess = function () { resolve(req.result); };
      req.onerror = function () { reject(req.error); };
      req.onblocked = function () { reject(new Error('IndexedDB blocked')); };
    });
  }
  function idbAll() {
    return new Promise(function (resolve, reject) {
      var r = db.transaction(DB_STORE, 'readonly').objectStore(DB_STORE).getAll();
      r.onsuccess = function () { resolve(r.result || []); };
      r.onerror = function () { reject(r.error); };
    });
  }
  function idbWrite(fn) {
    return new Promise(function (resolve, reject) {
      var tx = db.transaction(DB_STORE, 'readwrite');
      fn(tx.objectStore(DB_STORE));
      tx.oncomplete = function () { resolve(); };
      tx.onerror = function () { reject(tx.error); };
      tx.onabort = function () { reject(tx.error); };
    });
  }
  async function loadBank() {
    try { db = await openDB(); } catch (e) { db = null; }
    var legacy = load(KEYS.bank, null);
    if (!db) { bank = legacy || {}; return; }
    try {
      if (legacy && Object.keys(legacy).length) {
        // One-time move of a bank saved by the localStorage version.
        await idbWrite(function (st) { Object.keys(legacy).forEach(function (id) { st.put(legacy[id]); }); });
        try { localStorage.removeItem(KEYS.bank); } catch (e) { /* ignore */ }
      }
      var all = await idbAll();
      bank = {};
      all.forEach(function (q) { bank[q.id] = q; });
    } catch (e) {
      db = null; bank = legacy || {};
    }
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(function () {});
  }
  function persistItems(items) {
    save(KEYS.files, files);
    if (db) {
      return idbWrite(function (st) { items.forEach(function (q) { st.put(q); }); })
        .catch(function (e) { toast('Could not save questions on this device (' + ((e && e.name) || 'error') + ')'); });
    }
    if (!save(KEYS.bank, bank)) toast('The bank is too big to keep between visits. Reload your files next time.');
    return Promise.resolve();
  }
  function persistClear() {
    save(KEYS.files, files);
    try { localStorage.removeItem(KEYS.bank); } catch (e) { /* ignore */ }
    return db ? idbWrite(function (st) { st.clear(); }).catch(function () {}) : Promise.resolve();
  }
  function saveProgress() { save(KEYS.progress, progress); }
  function savePrefs() { save(KEYS.prefs, prefs); }

  // ---------------------------------------------------------------------------
  // Constants
  // ---------------------------------------------------------------------------
  var DAY = 86400000;
  var BOX_DAYS = [0, 0, 1, 3, 7, 14];      // index = Leitner box; box 6 = cleared
  var LETTERS = 'ABCDEFGHIJ';
  var SECONDS_PER_ITEM = 60;

  var MODES = {
    daily: { label: 'Daily 10', hint: 'new set daily', role: 'summit', icon: 'calendar', verb: 'Play today\u2019s 10',
      desc: 'Ten questions, once a day. The same set all day and one attempt; a new set tomorrow.' },
    practice: { label: 'Practice', hint: 'no clock', role: 'success', icon: 'target', verb: 'Start practice',
      desc: 'Instant feedback and the rationale after every answer.' },
    mistakes: { label: 'Mistakes', hint: 'due today', role: 'at-risk', icon: 'rotate', verb: 'Clear due mistakes',
      desc: 'Missed items come back on a spaced schedule until you clear them.' },
    timed: { label: 'Timed set', hint: '1 min / item', role: 'gold', icon: 'clock', verb: 'Sit the timed set',
      desc: 'Board conditions: no feedback until you finish, scored against the pass mark.' },
    flashcards: { label: 'Flashcards', hint: 'flip & self-grade', role: 'arcane', icon: 'layers', verb: 'Deal the cards',
      desc: 'Recall the answer before you flip, then grade yourself honestly. Misses join your Mistakes queue.' },
    sudden: { label: 'Sudden death', hint: 'until you miss', role: 'destructive', icon: 'heart', verb: 'Start the run',
      desc: 'All matching questions, shuffled. One miss ends the run.' }
  };

  var ICONS = {
    flag: '<path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z"/><line x1="4" x2="4" y1="22" y2="15"/>',
    calendar: '<rect width="18" height="18" x="3" y="4" rx="2"/><path d="M16 2v4"/><path d="M8 2v4"/><path d="M3 10h18"/>',
    target: '<circle cx="12" cy="12" r="10"/><circle cx="12" cy="12" r="6"/><circle cx="12" cy="12" r="2"/>',
    rotate: '<path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/>',
    clock: '<circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/>',
    heart: '<path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z"/>',
    flame: '<path d="M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.072-2.143-.224-4.054 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.153.433-2.294 1-3a2.5 2.5 0 0 0 2.5 2.5z"/>',
    upload: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" x2="12" y1="3" y2="15"/>',
    book: '<path d="M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H20v20H6.5a2.5 2.5 0 0 1 0-5H20"/>',
    play: '<polygon points="6 3 20 12 6 21 6 3"/>',
    chart: '<path d="M3 3v18h18"/><path d="M18 17V9"/><path d="M13 17V5"/><path d="M8 17v-3"/>',
    sliders: '<line x1="4" x2="4" y1="21" y2="14"/><line x1="4" x2="4" y1="10" y2="3"/><line x1="12" x2="12" y1="21" y2="12"/><line x1="12" x2="12" y1="8" y2="3"/><line x1="20" x2="20" y1="21" y2="16"/><line x1="20" x2="20" y1="12" y2="3"/><line x1="2" x2="6" y1="14" y2="14"/><line x1="10" x2="14" y1="8" y2="8"/><line x1="18" x2="22" y1="16" y2="16"/>',
    x: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
    check: '<path d="M20 6 9 17l-5-5"/>',
    right: '<path d="M5 12h14"/><path d="m12 5 7 7-7 7"/>',
    left: '<path d="m12 19-7-7 7-7"/><path d="M19 12H5"/>',
    bulb: '<path d="M15 14c.2-1 .7-1.7 1.5-2.5 1-.9 1.5-2.2 1.5-3.5A6 6 0 0 0 6 8c0 1 .2 2.2 1.5 3.5.7.7 1.3 1.5 1.5 2.5"/><path d="M9 18h6"/><path d="M10 22h4"/>',
    file: '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/>',
    trash: '<path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/>',
    layers: '<path d="m12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83Z"/><path d="m22 17.65-9.17 4.16a2 2 0 0 1-1.66 0L2 17.65"/><path d="m22 12.65-9.17 4.16a2 2 0 0 1-1.66 0L2 12.65"/>',
    download: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" x2="12" y1="15" y2="3"/>'
  };

  // ---------------------------------------------------------------------------
  // Juice: synthesized sound (Web Audio, no files) and haptics (Vibration API)
  // ---------------------------------------------------------------------------
  var audio = null;
  function audioCtx() {
    if (!audio) {
      var AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      audio = new AC();
      audio.master = audio.createGain();
      audio.master.gain.value = 0.35;
      audio.master.connect(audio.destination);
    }
    if (audio.state === 'suspended') audio.resume().catch(function () {});
    return audio;
  }
  function tone(freq, start, dur, opts) {
    opts = opts || {};
    var t = audio.currentTime + start;
    var o = audio.createOscillator(), g = audio.createGain();
    o.type = opts.type || 'sine';
    o.frequency.setValueAtTime(freq, t);
    if (opts.to) o.frequency.exponentialRampToValueAtTime(opts.to, t + dur);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(opts.gain || 0.5, t + 0.008);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g); g.connect(audio.master);
    o.start(t); o.stop(t + dur + 0.02);
  }
  function whoosh(dur, freq, gain) {
    var t = audio.currentTime, len = Math.ceil(audio.sampleRate * dur);
    var buf = audio.createBuffer(1, len, audio.sampleRate), d = buf.getChannelData(0);
    for (var i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    var src = audio.createBufferSource(); src.buffer = buf;
    var f = audio.createBiquadFilter(); f.type = 'bandpass'; f.Q.value = 1.2;
    f.frequency.setValueAtTime(freq, t); f.frequency.exponentialRampToValueAtTime(freq * 2.5, t + dur);
    var g = audio.createGain();
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(gain, t + dur * 0.3); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(f); f.connect(g); g.connect(audio.master);
    src.start(t); src.stop(t + dur);
  }
  function arp(notes, step, last) {
    notes.forEach(function (f, i) { tone(f, i * step, i === notes.length - 1 ? last : 0.15, { type: 'triangle', gain: 0.42 }); });
  }
  var SOUNDS = {
    correct: function () { tone(784, 0, 0.12, { type: 'triangle' }); tone(1175, 0.07, 0.22, { type: 'triangle' }); },  // G5 → D6
    wrong: function () { tone(196, 0, 0.24, { type: 'square', to: 130, gain: 0.16 }); },                                 // low, short buzz
    combo: function () { arp([784, 988, 1175, 1568], 0.055, 0.22); },                                                    // the flame ignites
    select: function () { tone(1250, 0, 0.035, { gain: 0.22 }); },
    flip: function () { whoosh(0.13, 1600, 0.3); },
    pass: function () { arp([523, 659, 784, 1047], 0.09, 0.5); },                                                        // C major fanfare
    done: function () { tone(659, 0, 0.16, { type: 'triangle', gain: 0.32 }); tone(523, 0.12, 0.32, { type: 'triangle', gain: 0.28 }); },
    warn: function () { tone(880, 0, 0.09, { gain: 0.28 }); tone(880, 0.16, 0.09, { gain: 0.28 }); }
  };
  var HAPTICS = { correct: 12, wrong: [40, 50, 40], combo: [12, 40, 12, 40, 24], select: 6, flip: 10, pass: [20, 60, 20, 60, 60], done: 30, warn: [30, 80, 30] };
  var canVibrate = typeof navigator.vibrate === 'function';
  function juice(name) {
    if (prefs.sound && SOUNDS[name]) { try { if (audioCtx()) SOUNDS[name](); } catch (e) { /* audio is optional */ } }
    if (prefs.haptics && canVibrate && HAPTICS[name]) { try { navigator.vibrate(HAPTICS[name]); } catch (e) { /* ignore */ } }
  }
  // Browsers only allow audio after a user gesture: wake the context on each one.
  ['pointerdown', 'keydown'].forEach(function (type) {
    document.addEventListener(type, function () { if (prefs.sound) audioCtx(); }, true);
  });

  // ---------------------------------------------------------------------------
  // Helpers
  // ---------------------------------------------------------------------------
  // Build DOM safely: text children always go through createTextNode.
  function h(tag, attrs) {
    var el = document.createElement(tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (k) {
        var v = attrs[k];
        if (v == null || v === false) return;
        if (k === 'class') el.className = v;
        else if (k === 'svg') el.innerHTML = v; // trusted, static icon markup only
        else if (k.slice(0, 2) === 'on') el.addEventListener(k.slice(2), v);
        else if (k === 'value') el.value = v;
        else if (v === true) el.setAttribute(k, '');
        else el.setAttribute(k, v);
      });
    }
    for (var i = 2; i < arguments.length; i++) append(el, arguments[i]);
    return el;
  }
  function append(el, kid) {
    if (kid == null || kid === false) return;
    if (Array.isArray(kid)) { kid.forEach(function (k) { append(el, k); }); return; }
    el.appendChild(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  }
  // Math: split text into plain text and LaTeX, render the LaTeX with the bundled KaTeX.
  // Delimiters: $$…$$, \[…\], \begin{env}…\end{env} (display); \(…\), $…$ (inline).
  // A lone $ stays a dollar sign unless it opens and closes like math ("$x$", not "$5 and $10");
  // \$ is always a literal dollar sign. Plain text still goes through text nodes.
  function splitMath(s) {
    var out = [], buf = '', i = 0, n = s.length;
    function flush() { if (buf) { out.push({ text: buf }); buf = ''; } }
    function math(tex, display, end) { flush(); out.push({ tex: tex, display: display }); i = end; }
    while (i < n) {
      var c = s[i], rest;
      if (c === '\\' && s[i + 1] === '$') { buf += '$'; i += 2; continue; }
      if (c === '$' && s[i + 1] === '$') {
        var e = s.indexOf('$$', i + 2);
        if (e > i + 2) { math(s.slice(i + 2, e), true, e + 2); continue; }
      } else if (c === '\\' && (s[i + 1] === '[' || s[i + 1] === '(')) {
        var close = s[i + 1] === '[' ? '\\]' : '\\)', e2 = s.indexOf(close, i + 2);
        if (e2 > i + 2) { math(s.slice(i + 2, e2), s[i + 1] === '[', e2 + 2); continue; }
      } else if (c === '\\' && (rest = /^\\begin\{([a-zA-Z]+\*?)\}/.exec(s.slice(i, i + 40)))) {
        var endTag = '\\end{' + rest[1] + '}', e3 = s.indexOf(endTag, i);
        if (e3 !== -1) { math(s.slice(i, e3 + endTag.length), true, e3 + endTag.length); continue; }
      } else if (c === '$' && s[i + 1] && !/\s/.test(s[i + 1])) {
        var j = i + 1;
        while ((j = s.indexOf('$', j)) !== -1 && s[j - 1] === '\\') j++;
        if (j !== -1 && !/\s/.test(s[j - 1]) && !/[0-9]/.test(s[j + 1] || '')) { math(s.slice(i + 1, j), false, j + 1); continue; }
      }
      buf += c; i++;
    }
    flush();
    return out;
  }
  var mathCache = {};
  function renderTex(tex, display) {
    var key = (display ? 'D' : 'I') + tex;
    if (!(key in mathCache)) {
      // trust:false (the default) blocks \href, \url, \includegraphics and raw HTML.
      mathCache[key] = window.katex.renderToString(tex, { displayMode: display, throwOnError: false, strict: 'ignore', trust: false, output: 'htmlAndMathml' });
    }
    return mathCache[key];
  }
  // Returns a fragment for h(): text nodes for prose, KaTeX markup for math.
  function rich(s) {
    s = s == null ? '' : String(s);
    if (!window.katex || !/[$\\]/.test(s)) return s;
    var frag = document.createDocumentFragment(), parts = splitMath(s);
    parts.forEach(function (part, k) {
      if (part.text != null) {
        // A display equation is its own block, so drop the line break right next to it.
        var t = part.text;
        if (parts[k - 1] && parts[k - 1].display) t = t.replace(/^[ \t]*\r?\n/, '');
        if (parts[k + 1] && parts[k + 1].display) t = t.replace(/\r?\n[ \t]*$/, '');
        if (t) frag.appendChild(document.createTextNode(t));
        return;
      }
      var span = document.createElement('span');
      span.className = 'rl-math' + (part.display ? ' rl-math-display' : '');
      try { span.innerHTML = renderTex(part.tex, part.display); }
      catch (e) { span.textContent = part.tex; }
      frag.appendChild(span);
    });
    return frag;
  }
  function icon(name, cls) {
    return h('span', { class: 'icon' + (cls ? ' ' + cls : ''), 'aria-hidden': 'true',
      svg: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' + ICONS[name] + '</svg>' });
  }
  function roleStyle(role) {
    return '--role:var(--' + role + ');--role-ink:var(--' + role + '-ink);--role-fg:var(--' + role + '-foreground)';
  }
  function shuffle(arr) {
    var a = arr.slice();
    for (var i = a.length - 1; i > 0; i--) { var j = Math.floor(Math.random() * (i + 1)); var t = a[i]; a[i] = a[j]; a[j] = t; }
    return a;
  }
  function pct(a, b) { return b ? Math.round((a / b) * 1000) / 10 : 0; }
  function fmtPct(n) { return (Math.round(n * 10) / 10).toFixed(1); }
  function fmtClock(ms) {
    var s = Math.max(0, Math.ceil(ms / 1000));
    var hh = Math.floor(s / 3600), mm = Math.floor((s % 3600) / 60), ss = s % 60;
    return (hh ? hh + ':' + String(mm).padStart(2, '0') : mm) + ':' + String(ss).padStart(2, '0');
  }
  function fmtDate(ts) {
    try { return new Date(ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }); } catch (e) { return ''; }
  }
  function str(v) { return typeof v === 'string' ? v.trim() : (v == null ? '' : String(v).trim()); }
  function titleCase(s) { return s.charAt(0) + s.slice(1).toLowerCase(); }
  function bankList() { return Object.keys(bank).map(function (id) { return bank[id]; }); }
  function bankSize() { return Object.keys(bank).length; }
  function plural(n, one, many) { return n + ' ' + (n === 1 ? one : (many || one + 's')); }

  var toastTimer;
  function toast(msg, action) {
    var t = document.getElementById('toast');
    t.replaceChildren(document.createTextNode(msg));
    t.classList.toggle('actionable', !!action);
    if (action) {
      var b = document.createElement('button');
      b.type = 'button'; b.textContent = action.label;
      b.addEventListener('click', function () { t.classList.remove('show'); action.run(); });
      t.appendChild(b);
    }
    t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.classList.remove('show'); }, action ? 12000 : 2600);
  }
  function flash(ok) {
    var f = document.getElementById('flash');
    f.className = 'flash';
    void f.offsetWidth; // restart the animation
    f.className = 'flash ' + (ok ? 'flash-correct' : 'flash-wrong');
  }
  function download(name, data) { downloadText(name, JSON.stringify(data, null, 2), 'application/json'); }
  function downloadText(name, text, type) {
    var blob = new Blob([text], { type: type });
    var a = h('a', { href: URL.createObjectURL(blob), download: name });
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
  }
  function readFile(file) {
    return new Promise(function (resolve, reject) {
      var r = new FileReader();
      r.onload = function () { resolve(String(r.result)); };
      r.onerror = function () { reject(r.error); };
      r.readAsText(file);
    });
  }

  // ---------------------------------------------------------------------------
  // Import: parse, normalize, merge
  // ---------------------------------------------------------------------------
  function parseText(text) {
    text = text.replace(/^﻿/, '').trim();
    try { return JSON.parse(text); } catch (e) { /* try fallbacks */ }
    // A bare, comma-separated list of objects (e.g. copied out of an array).
    try { return JSON.parse('[' + text.replace(/,\s*$/, '') + ']'); } catch (e) { /* next */ }
    // JSON Lines.
    var lines = text.split(/\r?\n/).filter(function (l) { return l.trim(); });
    var out = [];
    for (var i = 0; i < lines.length; i++) {
      try { out.push(JSON.parse(lines[i])); } catch (e) { throw new Error('Not valid JSON'); }
    }
    return out;
  }
  function extractList(data) {
    if (Array.isArray(data)) return data;
    if (data && typeof data === 'object') {
      if (Array.isArray(data.questions)) return data.questions;
      if (Array.isArray(data.items)) return data.items;
      if (Array.isArray(data.data)) return data.data;
      return [data];
    }
    return [];
  }
  function normalize(raw) {
    if (!raw || typeof raw !== 'object') return { skip: 'Not a question object' };
    var id = str(raw.id), stem = str(raw.stem);
    if (!id) return { skip: 'Missing id' };
    if (!stem) return { skip: 'Missing stem' };
    if (raw.ngnLayout != null) return { skip: 'Next-gen (NGN) layout not supported' };
    if (raw.itemType && String(raw.itemType).toUpperCase() !== 'MCQ') return { skip: 'Item type "' + raw.itemType + '" not supported' };
    var choices = (Array.isArray(raw.choices) ? raw.choices : [])
      .filter(function (c) { return c && c.id != null && str(c.text); })
      .map(function (c) { return { id: String(c.id), text: str(c.text) }; });
    if (choices.length < 2) return { skip: 'Fewer than 2 choices' };
    var correct = Array.isArray(raw.correctChoiceIds) && raw.correctChoiceIds.length
      ? raw.correctChoiceIds.map(String)
      : (raw.correctChoiceId != null ? [String(raw.correctChoiceId)] : []);
    correct = correct.filter(function (cid, i, arr) {
      return arr.indexOf(cid) === i && choices.some(function (c) { return c.id === cid; });
    });
    if (!correct.length) return { skip: 'No valid correct answer' };
    var tags = Array.isArray(raw.tags) ? raw.tags.map(str).filter(Boolean) : [];
    return { item: {
      id: id, stem: stem, choices: choices, correct: correct,
      sata: raw.isSata === true || correct.length > 1,
      rationale: str(raw.rationale),
      subject: str(raw.subjectName) || 'Uncategorized',
      topic: str(raw.topicName) || tags[0] || 'General',
      difficulty: (str(raw.difficulty) || 'UNRATED').toUpperCase(),
      lastSeenAt: str(raw.lastSeenAt)
    } };
  }
  async function importFiles(fileList) {
    var report = { added: 0, updated: 0, unchanged: 0, skipped: 0, reasons: {}, errors: [] };
    var changed = [];
    for (var f = 0; f < fileList.length; f++) {
      var file = fileList[f];
      var data;
      try { data = parseText(await readFile(file)); }
      catch (e) { report.errors.push(file.name + ': not valid JSON'); continue; }
      var list = extractList(data), valid = 0;
      list.forEach(function (raw) {
        var n = normalize(raw);
        if (n.skip) { report.skipped++; report.reasons[n.skip] = (report.reasons[n.skip] || 0) + 1; return; }
        valid++;
        var prev = bank[n.item.id];
        if (!prev) { bank[n.item.id] = n.item; changed.push(n.item); report.added++; }
        else if ((n.item.lastSeenAt || '') >= (prev.lastSeenAt || '')) { bank[n.item.id] = n.item; changed.push(n.item); report.updated++; }
        else report.unchanged++;
      });
      files = files.filter(function (x) { return x.name !== file.name; });
      files.unshift({ name: file.name, count: valid, at: Date.now() });
    }
    await persistItems(changed);
    S.lastImport = report;
    render();
    var total = report.added + report.updated + report.unchanged;
    toast(total ? 'Loaded ' + plural(total, 'question') : 'No questions loaded');
  }

  // ---------------------------------------------------------------------------
  // Progress & spaced repetition
  // ---------------------------------------------------------------------------
  function examDateMs() {
    if (!prefs.examDate) return null;
    var t = new Date(prefs.examDate + 'T08:00:00').getTime();
    return isNaN(t) || t <= Date.now() ? null : t;
  }
  function capDue(ts) { var ex = examDateMs(); return ex ? Math.min(ts, ex) : ts; }
  function record(id, ok) {
    var p = progress[id] || { attempts: 0, correct: 0 };
    p.attempts++; if (ok) p.correct++;
    p.last = Date.now(); p.lastOk = ok;
    if (!ok) { p.box = 1; p.due = Date.now(); }                 // retrieve until correct
    else if (p.box >= 1 && p.box <= 5) {
      p.box++;
      if (p.box > 5) { p.box = 6; delete p.due; }                // cleared
      else p.due = capDue(Date.now() + BOX_DAYS[p.box] * DAY);
    }
    progress[id] = p;
    saveProgress();
  }
  function isDue(id, now) { var p = progress[id]; return !!p && p.box >= 1 && p.box <= 5 && p.due <= now; }
  function isRight(q, picked) {
    return picked.length === q.correct.length && picked.every(function (id) { return q.correct.indexOf(id) !== -1; });
  }

  // ---------------------------------------------------------------------------
  // App state
  // ---------------------------------------------------------------------------
  var S = {
    screen: 'loading',
    setup: Object.assign({ mode: 'practice', subjects: [], topic: '', difficulty: [], pool: 'all', count: 20 }, load(KEYS.setup, {})),
    run: null, results: null, reviewIdx: 0, lastImport: null
  };
  function saveSetup() { save(KEYS.setup, S.setup); }

  function go(screen) {
    S.screen = screen;
    render();
    window.scrollTo(0, 0);
  }

  // Filters ------------------------------------------------------------------
  function subjects() {
    var m = {};
    bankList().forEach(function (q) { m[q.subject] = (m[q.subject] || 0) + 1; });
    return Object.keys(m).sort().map(function (s) { return { name: s, count: m[s] }; });
  }
  function baseFiltered(ignorePool) {
    var st = S.setup;
    return bankList().filter(function (q) {
      if (prefs.skipReported && reports[q.id]) return false;
      if (st.subjects.length && st.subjects.indexOf(q.subject) === -1) return false;
      if (st.topic && q.topic !== st.topic) return false;
      if (st.difficulty.length && st.difficulty.indexOf(q.difficulty) === -1) return false;
      if (ignorePool || st.pool === 'all') return true;
      var p = progress[q.id];
      if (st.pool === 'unseen') return !p || !p.attempts;
      if (st.pool === 'missed') return !!p && p.attempts > p.correct;
      return true;
    });
  }
  // Daily 10 ----------------------------------------------------------------
  function dayKey(d) {
    d = d || new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }
  function seededRandom(seed) {
    var h = 1779033703 ^ seed.length;
    for (var i = 0; i < seed.length; i++) { h = Math.imul(h ^ seed.charCodeAt(i), 3432918353); h = (h << 13) | (h >>> 19); }
    return function () {
      h = Math.imul(h ^ (h >>> 16), 2246822507); h = Math.imul(h ^ (h >>> 13), 3266489909); h ^= h >>> 16;
      return (h >>> 0) / 4294967296;
    };
  }
  function seededShuffle(arr, rnd) {
    var a = arr.slice();
    for (var i = a.length - 1; i > 0; i--) { var j = Math.floor(rnd() * (i + 1)); var t = a[i]; a[i] = a[j]; a[j] = t; }
    return a;
  }
  // Today's set is picked once (seeded by the date) and kept, so it stays the same all day:
  // up to 3 due mistakes, then unseen questions, then the rest.
  function todaysDaily() {
    var key = dayKey();
    if (daily.today && daily.today.date === key) {
      var kept = daily.today.ids.filter(function (id) { return bank[id]; });
      if (kept.length) return kept;
    }
    var rnd = seededRandom('daily:' + key), now = Date.now();
    var all = seededShuffle(Object.keys(bank).sort(), rnd).filter(function (id) { return !(prefs.skipReported && reports[id]); });
    var taken = {};
    var due = all.filter(function (id) { return isDue(id, now); }).slice(0, 3);
    due.forEach(function (id) { taken[id] = 1; });
    var unseen = all.filter(function (id) { return !taken[id] && !(progress[id] && progress[id].attempts); });
    unseen.forEach(function (id) { taken[id] = 1; });
    var rest = all.filter(function (id) { return !taken[id]; });
    var pick = seededShuffle(due.concat(unseen, rest).slice(0, 10), rnd);
    daily.today = { date: key, ids: pick };
    saveDaily();
    return pick;
  }
  function dailyStreak() {
    var d = new Date();
    if (!daily.history[dayKey(d)]) d.setDate(d.getDate() - 1);
    var n = 0;
    while (daily.history[dayKey(d)]) { n++; d.setDate(d.getDate() - 1); }
    return n;
  }
  function runPool() {
    var mode = S.setup.mode, now = Date.now();
    if (mode === 'daily') {
      if (daily.history[dayKey()]) return [];
      return todaysDaily().map(function (id) { return bank[id]; });
    }
    if (mode === 'mistakes') {
      return baseFiltered(true).filter(function (q) { return isDue(q.id, now); })
        .sort(function (a, b) { return progress[a.id].due - progress[b.id].due; });
    }
    return shuffle(baseFiltered(false));
  }
  function plannedCount(poolLen) {
    if (S.setup.mode === 'sudden' || S.setup.mode === 'daily') return poolLen;
    return S.setup.count === 'all' ? poolLen : Math.min(poolLen, S.setup.count);
  }

  // Runs ---------------------------------------------------------------------
  var ticker = null;
  function startRun(mode, items) {
    if (!items.length) return;
    var queue = items.map(function (q) {
      var ids = q.choices.map(function (c) { return c.id; });
      return { id: q.id, order: prefs.shuffle ? shuffle(ids) : ids };
    });
    S.run = {
      mode: mode, queue: queue, idx: 0,
      picks: queue.map(function () { return []; }),
      graded: queue.map(function () { return null; }),
      revealed: false, fresh: false, flipped: false, streak: 0, best: 0, comboFresh: false,
      startAt: Date.now(), endAt: null,
      dailyDate: mode === 'daily' ? dayKey() : null,
      deadline: mode === 'timed' ? Date.now() + queue.length * SECONDS_PER_ITEM * 1000 : null
    };
    go('round');
    stopTicker();
    if (S.run.deadline) ticker = setInterval(tick, 250);
  }
  function stopTicker() { if (ticker) { clearInterval(ticker); ticker = null; } }
  function tick() {
    var r = S.run;
    if (!r || S.screen !== 'round') { stopTicker(); return; }
    var left = r.deadline - Date.now();
    var el = document.getElementById('clock');
    if (el) {
      el.textContent = fmtClock(left);
      el.classList.toggle('low', left < (r.queue.length * SECONDS_PER_ITEM * 1000) * 0.1);
    }
    if (!r.warned && left > 0 && left < r.queue.length * SECONDS_PER_ITEM * 1000 * 0.1) { r.warned = true; juice('warn'); }
    if (left <= 0) { toast('Time is up'); finish(); }
  }
  function current() { var r = S.run; return { r: r, qi: r.queue[r.idx], q: bank[r.queue[r.idx].id] }; }

  function pick(choiceId) {
    var c = current(), r = c.r;
    if (r.revealed) return;
    var picks = r.picks[r.idx];
    if (c.q.sata) {
      var at = picks.indexOf(choiceId);
      if (at === -1) picks.push(choiceId); else picks.splice(at, 1);
      juice('select');
      render();
    } else {
      r.picks[r.idx] = [choiceId];
      if (r.mode === 'timed') { juice('select'); render(); } else submit();
    }
  }
  function submit() {
    var c = current(), r = c.r;
    if (r.mode === 'timed' || r.revealed || !r.picks[r.idx].length) return;
    var ok = isRight(c.q, r.picks[r.idx]);
    r.graded[r.idx] = ok;
    r.revealed = true; r.fresh = true;
    record(c.q.id, ok);
    var before = comboMult(r.streak);
    if (ok) { r.streak++; r.best = Math.max(r.best, r.streak); } else r.streak = 0;
    r.comboFresh = ok && comboMult(r.streak) !== before;
    flash(ok);
    juice(!ok ? 'wrong' : r.comboFresh ? 'combo' : 'correct');
    render();
    var why = document.querySelector('.why, .verdict-line');
    if (why && why.scrollIntoView) why.scrollIntoView({ block: 'nearest', behavior: prefs.reduceMotion ? 'auto' : 'smooth' });
  }
  function next() {
    var r = S.run;
    if (r.mode === 'timed') {
      if (r.idx < r.queue.length - 1) { r.idx++; render(); window.scrollTo(0, 0); }
      return;
    }
    if (!r.revealed) return;
    if ((r.mode === 'sudden' && r.graded[r.idx] === false) || r.idx >= r.queue.length - 1) { finish(); return; }
    r.idx++; r.revealed = false; r.fresh = false; r.comboFresh = false;
    render(); window.scrollTo(0, 0);
  }
  function prev() {
    var r = S.run;
    if (r.mode === 'timed' && r.idx > 0) { r.idx--; render(); window.scrollTo(0, 0); }
  }
  function jump(i) { S.run.idx = i; render(); }
  function finish() {
    stopTicker();
    var r = S.run;
    if (!r || r.endAt) return;
    if (r.mode === 'timed') {
      r.queue.forEach(function (qi, i) {
        var ok = isRight(bank[qi.id], r.picks[i]);
        r.graded[i] = ok;
        record(qi.id, ok);
      });
    }
    r.endAt = Date.now();
    if (r.mode === 'daily') {
      daily.history[r.dailyDate] = {
        right: r.graded.filter(function (g) { return g === true; }).length,
        total: r.graded.filter(function (g) { return g !== null; }).length,
        at: r.endAt
      };
      saveDaily();
      r.dayStreak = dailyStreak();
    }
    if (r.mode === 'sudden') {
      var streak = r.graded.filter(function (g) { return g === true; }).length;
      r.prevBest = meta.suddenBest || 0;
      if (streak > r.prevBest) { meta.suddenBest = streak; save(KEYS.meta, meta); }
    }
    var right = r.graded.filter(function (g) { return g === true; }).length;
    var total = r.graded.filter(function (g) { return g !== null; }).length;
    var outcome;
    if (r.mode === 'timed') outcome = pct(right, total) >= (Number(prefs.passMark) || 75) ? 'pass' : 'done';
    else if (r.mode === 'sudden') outcome = right > 0 && right > (r.prevBest || 0) ? 'pass' : null; // the miss already buzzed
    else outcome = total && right === total ? 'pass' : 'done';
    if (outcome) juice(outcome);
    S.results = r; S.run = null; S.reviewIdx = 0;
    go('results');
  }
  function exitRun() {
    var r = S.run;
    var answered = r.graded.some(function (g) { return g !== null; });
    if (r.mode === 'timed') {
      if (!confirm('Leave the timed set? It will not be scored.')) return;
      stopTicker(); S.run = null; go('setup'); return;
    }
    if (answered) finish(); else { stopTicker(); S.run = null; go('setup'); }
  }
  function flip() {
    var r = S.run;
    if (r.flipped) return;
    r.flipped = true; r.fresh = true;
    juice('flip');
    render();
  }
  function gradeCard(ok) {
    var r = S.run;
    if (!r.flipped) { toast('Flip the card first'); return; }
    if (r.graded[r.idx] !== null) return;
    r.graded[r.idx] = ok;
    record(r.queue[r.idx].id, ok);
    juice(ok ? 'correct' : 'wrong');
    if (ok) { r.streak++; r.best = Math.max(r.best, r.streak); } else r.streak = 0;
    if (r.idx >= r.queue.length - 1) { finish(); return; }
    r.idx++; r.flipped = false; r.fresh = false;
    render(); window.scrollTo(0, 0);
  }
  function comboMult(streak) { return streak >= 10 ? 2.0 : streak >= 5 ? 1.5 : streak >= 3 ? 1.2 : 1; }

  // ---------------------------------------------------------------------------
  // Shared bits of UI
  // ---------------------------------------------------------------------------
  function header(eyebrow, title, lead, eyebrowStyle) {
    return h('header', null,
      h('p', { class: 'eyebrow' + (eyebrowStyle ? ' role-ink' : ''), style: eyebrowStyle || null }, eyebrow),
      h('h1', { class: 'h1' }, title),
      lead ? h('p', { class: 'lead' }, lead) : null);
  }
  function bar(value, opts) {
    opts = opts || {};
    var fill = h('div', { class: 'bar-fill' + (opts.animate === false ? '' : ' animate'), style: 'width:' + Math.max(0, Math.min(100, value)) + '%' });
    return h('div', { class: 'bar' + (opts.size ? ' ' + opts.size : ''), style: opts.role ? roleStyle(opts.role) : null,
      role: 'meter', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': String(Math.round(value)) },
      fill,
      opts.pass != null ? h('div', { class: 'pass-line', style: 'left:' + opts.pass + '%', title: 'Pass mark ' + opts.pass + '%' }) : null);
  }
  function seg(options, value, onChange, label) {
    return h('div', { class: 'seg', role: 'group', 'aria-label': label },
      options.map(function (o) {
        return h('button', { type: 'button', 'aria-pressed': String(o.value === value), onclick: function () { onChange(o.value); } }, o.label);
      }));
  }
  function switchRow(label, sub, checked, onChange, disabled) {
    return h('div', { class: 'switch-row' },
      h('div', null, h('div', { class: 'title', style: 'font-size:15px' }, label), sub ? h('div', { class: 'caption' }, sub) : null),
      h('button', { type: 'button', class: 'switch', role: 'switch', 'aria-checked': String(checked), 'aria-label': label, disabled: !!disabled,
        onclick: function () { onChange(!checked); } }));
  }
  // Current accuracy per group = share of seen items whose latest answer was correct.
  function accuracyBy(keyFn, list) {
    var groups = {};
    (list || bankList()).forEach(function (q) {
      var k = keyFn(q);
      var g = groups[k] || (groups[k] = { name: k, total: 0, seen: 0, right: 0 });
      g.total++;
      var p = progress[q.id];
      if (p && p.attempts) { g.seen++; if (p.lastOk) g.right++; }
    });
    return Object.keys(groups).sort().map(function (k) { var g = groups[k]; g.acc = pct(g.right, g.seen); return g; });
  }

  // ---------------------------------------------------------------------------
  // Screens
  // ---------------------------------------------------------------------------
  var SCREENS = {};

  SCREENS.loading = function () {
    return h('section', { class: 'screen' }, h('p', { class: 'caption', style: 'text-align:center;margin-top:30vh' }, 'Opening your question bank…'));
  };

  // Library ------------------------------------------------------------------
  SCREENS.library = function () {
    var input = h('input', { type: 'file', accept: '.json,.jsonl,application/json', multiple: true,
      onchange: function (e) { if (e.target.files.length) importFiles(Array.prototype.slice.call(e.target.files)); } });
    var zone = h('label', { class: 'dropzone' },
      input, icon('upload'),
      h('div', { class: 'title' }, 'Drop question files here'),
      h('div', { class: 'small muted' }, 'or tap to choose .json files. Several at once is fine.'));
    zone.addEventListener('dragover', function (e) { e.preventDefault(); zone.classList.add('over'); });
    zone.addEventListener('dragleave', function () { zone.classList.remove('over'); });
    zone.addEventListener('drop', function (e) {
      e.preventDefault(); zone.classList.remove('over');
      if (e.dataTransfer.files.length) importFiles(Array.prototype.slice.call(e.dataTransfer.files));
    });

    var rep = S.lastImport, report = null;
    if (rep) {
      var reasons = Object.keys(rep.reasons);
      report = h('div', { class: 'card stack' },
        h('p', { class: 'eyebrow' }, 'Last import'),
        h('div', { class: 'row wrap', style: 'gap:16px' },
          h('div', null, h('span', { class: 'mono title' }, rep.added), h('span', { class: 'small muted' }, ' new')),
          h('div', null, h('span', { class: 'mono title' }, rep.updated), h('span', { class: 'small muted' }, ' updated')),
          rep.unchanged ? h('div', null, h('span', { class: 'mono title' }, rep.unchanged), h('span', { class: 'small muted' }, ' older copies ignored')) : null,
          h('div', null, h('span', { class: 'mono title', style: rep.skipped ? 'color:var(--at-risk-ink)' : null }, rep.skipped), h('span', { class: 'small muted' }, ' skipped'))),
        reasons.length ? h('ul', { class: 'small muted', style: 'margin:0;padding-left:18px' },
          reasons.map(function (r) { return h('li', null, r + ' (' + rep.reasons[r] + ')'); })) : null,
        rep.errors.length ? h('ul', { class: 'small', style: 'margin:0;padding-left:18px;color:var(--destructive-ink)' },
          rep.errors.map(function (e) { return h('li', null, e); })) : null);
    }

    var n = bankSize();
    var subs = accuracyBy(function (q) { return q.subject; });
    return h('section', { class: 'screen' },
      header('Library', 'Your question bank', n
        ? plural(n, 'question') + ' across ' + plural(subs.length, 'subject') + '. Stored on this device only.'
        : 'Load exported question files to get started. Everything stays on this device.'),
      zone,
      installBanner(),
      report,
      n ? h('button', { class: 'btn-play', onclick: function () { go('setup'); } }, 'Start reviewing', icon('right')) : null,
      files.length ? h('div', { class: 'card stack' },
        h('h2', { class: 'section-title' }, 'Files'),
        h('div', { class: 'list' }, files.map(function (f) {
          return h('div', { class: 'list-item' },
            h('div', { class: 'file-icon' }, icon('file')),
            h('div', { class: 'grow' },
              h('div', { style: 'font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap' }, f.name),
              h('div', { class: 'caption' }, plural(f.count, 'question') + ' · loaded ' + fmtDate(f.at))));
        }))) : null,
      n ? h('div', { class: 'card stack' },
        h('h2', { class: 'section-title' }, 'Subjects'),
        subs.map(function (g) {
          return h('div', { class: 'bar-row' },
            h('span', { class: 'name' }, g.name),
            h('span', { class: 'caption mono' }, g.seen ? fmtPct(g.acc) + '% · ' + g.total : g.total + ' items'),
            bar(g.seen ? g.acc : 0, { size: 'thin', role: 'success', animate: false }));
        })) : null,
      n ? h('button', { class: 'btn btn-danger', style: 'align-self:flex-start', onclick: function () {
        if (!confirm('Remove all ' + n + ' questions from this device? Your progress is kept.')) return;
        bank = {}; files = []; S.lastImport = null; persistClear(); render(); toast('Question bank cleared');
      } }, icon('trash'), 'Remove all questions') : null);
  };

  // Setup --------------------------------------------------------------------
  SCREENS.setup = function () {
    if (!bankSize()) return emptyState();
    var st = S.setup, mode = MODES[st.mode];
    var allSubs = subjects();
    st.subjects = st.subjects.filter(function (s) { return allSubs.some(function (x) { return x.name === s; }); });
    var topicSource = bankList().filter(function (q) { return !st.subjects.length || st.subjects.indexOf(q.subject) !== -1; });
    var topics = Array.from(new Set(topicSource.map(function (q) { return q.topic; }))).sort();
    if (st.topic && topics.indexOf(st.topic) === -1) st.topic = '';
    var diffs = Array.from(new Set(bankList().map(function (q) { return q.difficulty; })));
    var order = ['EASY', 'MEDIUM', 'AVERAGE', 'HARD', 'DIFFICULT', 'UNRATED'];
    function rank(d) { var i = order.indexOf(d); return i === -1 ? 50 : i; }
    diffs.sort(function (a, b) { return rank(a) - rank(b) || a.localeCompare(b); });
    st.difficulty = st.difficulty.filter(function (d) { return diffs.indexOf(d) !== -1; });

    var pool = runPool();
    var count = plannedCount(pool.length);
    var now = Date.now();
    var dueAll = bankList().filter(function (q) { return isDue(q.id, now); }).length;
    function set(k, v) { st[k] = v; saveSetup(); render(); }
    function toggleIn(k, v) {
      var a = st[k], i = a.indexOf(v);
      if (i === -1) a.push(v); else a.splice(i, 1);
      saveSetup(); render();
    }

    var dailyDone = daily.history[dayKey()];
    var msToMidnight = new Date(new Date().setHours(24, 0, 0, 0)) - Date.now();
    var untilNext = Math.floor(msToMidnight / 3600000) + 'h ' + Math.floor((msToMidnight % 3600000) / 60000) + 'm';
    function dailyCard() {
      var streak = dailyStreak();
      var days = [];
      for (var i = 6; i >= 0; i--) {
        var d = new Date(); d.setDate(d.getDate() - i);
        var hist = daily.history[dayKey(d)];
        days.push(h('div', { class: 'day' + (hist ? ' done' : '') + (i === 0 ? ' today' : ''), title: hist ? hist.right + '/' + hist.total : '' },
          h('span', { class: 'day-l' }, d.toLocaleDateString(undefined, { weekday: 'narrow' })),
          h('span', { class: 'day-dot' }, hist ? icon('check') : null)));
      }
      return h('div', { class: 'card stack pad-lg', style: roleStyle('summit') },
        h('div', { class: 'row between' },
          h('span', { class: 'eyebrow role-ink' }, new Date().toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' })),
          streak ? h('span', { class: 'tag role' }, icon('flame'), streak + '-day streak') : null),
        dailyDone
          ? h('div', { class: 'row', style: 'align-items:flex-end;gap:14px' },
            h('div', { class: 'score' }, dailyDone.right, h('small', null, ' / ' + dailyDone.total)),
            h('p', { class: 'small muted', style: 'margin:0 0 4px' }, 'Today\u2019s set is done. Come back tomorrow!'))
          : h('p', { class: 'small muted', style: 'margin:0' },
            plural(pool.length, 'question') + ' picked for today from your whole bank: due mistakes first, then ones you haven\u2019t seen. Filters don\u2019t apply.'),
        h('div', { class: 'week', 'aria-label': 'Last 7 days' }, days));
    }

    var summary;
    if (st.mode === 'daily') summary = dailyDone ? 'New set in ' + untilNext : plural(count, 'question') + ' · one attempt today';
    else if (!pool.length) summary = st.mode === 'mistakes' ? 'Nothing due. Missed items show up here.' : 'No questions match these filters.';
    else if (st.mode === 'timed') summary = plural(count, 'item') + ' · ' + Math.round(count * SECONDS_PER_ITEM / 60) + ' min · pass mark ' + prefs.passMark + '%';
    else if (st.mode === 'sudden') summary = plural(count, 'question') + ' in the pool' + (meta.suddenBest ? ' · best run ' + meta.suddenBest : '');
    else if (st.mode === 'flashcards') summary = plural(count, 'card') + (count < pool.length ? ' of ' + pool.length + ' matching' : '');
    else summary = plural(count, 'question') + (count < pool.length ? ' of ' + pool.length + ' matching' : '');

    return h('section', { class: 'screen' },
      header('New run', 'Pick a mode'),
      h('div', { class: 'tiles' }, Object.keys(MODES).map(function (key) {
        var m = MODES[key];
        return h('button', { type: 'button', class: 'tile', style: roleStyle(m.role), 'aria-pressed': String(st.mode === key),
          onclick: function () { set('mode', key); } },
          h('span', { class: 'tile-icon' }, icon(m.icon)),
          key === 'mistakes' && dueAll ? h('span', { class: 'tile-badge', title: dueAll + ' due' }, dueAll) : null,
          h('span', null, h('div', { class: 'tile-label' }, m.label), h('div', { class: 'tile-hint' }, key === 'daily' ? dailyHint() : m.hint)));
      })),
      h('p', { class: 'small muted', style: 'margin:-6px 0 0' }, mode.desc),

      st.mode === 'daily' ? dailyCard() : h('div', { class: 'card stack pad-lg' },
        h('div', { class: 'field' },
          h('span', { class: 'field-label' }, 'Subjects'),
          h('div', { class: 'chips' },
            h('button', { type: 'button', class: 'chip', 'aria-pressed': String(!st.subjects.length), onclick: function () { st.topic = ''; set('subjects', []); } }, 'All'),
            allSubs.map(function (s) {
              return h('button', { type: 'button', class: 'chip', 'aria-pressed': String(st.subjects.indexOf(s.name) !== -1),
                onclick: function () { toggleIn('subjects', s.name); } }, s.name, h('span', { class: 'mono', style: 'opacity:.6' }, s.count));
            }))),
        topics.length > 1 ? h('div', { class: 'field' },
          h('label', { for: 'topic' }, 'Topic'),
          h('select', { id: 'topic', class: 'select', onchange: function (e) { set('topic', e.target.value); } },
            h('option', { value: '' }, 'All topics'),
            topics.map(function (t) { return h('option', { value: t, selected: t === st.topic }, t); }))) : null,
        diffs.length > 1 ? h('div', { class: 'field' },
          h('span', { class: 'field-label' }, 'Difficulty'),
          h('div', { class: 'chips' }, diffs.map(function (d) {
            return h('button', { type: 'button', class: 'chip', 'aria-pressed': String(st.difficulty.indexOf(d) !== -1),
              onclick: function () { toggleIn('difficulty', d); } }, titleCase(d));
          }))) : null,
        st.mode !== 'mistakes' ? h('div', { class: 'field' },
          h('span', { class: 'field-label' }, 'Questions'),
          seg([{ value: 'all', label: 'All' }, { value: 'unseen', label: 'Unseen' }, { value: 'missed', label: 'Missed before' }],
            st.pool, function (v) { set('pool', v); }, 'Question pool')) : null,
        st.mode !== 'sudden' ? h('div', { class: 'field' },
          h('span', { class: 'field-label' }, 'How many'),
          seg([10, 20, 50, 100, 'all'].map(function (v) { return { value: v, label: v === 'all' ? 'All' : String(v) }; }),
            st.count, function (v) { set('count', v); }, 'Number of questions')) : null),

      h('p', { class: 'mono small muted', style: 'margin:0;text-align:center' }, summary),
      h('button', { class: 'btn-play' + (pool.length ? ' pulse' : ''), disabled: !pool.length,
        onclick: function () { startRun(st.mode, pool.slice(0, count)); } },
        st.mode === 'daily' && dailyDone ? 'Come back tomorrow' : mode.verb, st.mode === 'daily' && dailyDone ? null : icon('right')));
  };
  function dailyHint() {
    var done = daily.history[dayKey()];
    if (done) return 'done · ' + done.right + '/' + done.total;
    var streak = dailyStreak();
    return streak ? streak + '-day streak' : 'new set daily';
  }
  function emptyState() {
    return h('section', { class: 'screen' },
      header('Nothing loaded', 'Load some questions first', 'Your question bank is empty. Add exported .json files in the Library.'),
      h('button', { class: 'btn-play', onclick: function () { go('library'); } }, icon('upload'), 'Open the library'));
  }

  // Round --------------------------------------------------------------------
  SCREENS.round = function () {
    if (S.run.mode === 'flashcards') return flashRound();
    var c = current(), r = c.r, q = c.q, mode = MODES[r.mode];
    var timed = r.mode === 'timed';
    var picks = r.picks[r.idx];
    var byId = {}; q.choices.forEach(function (ch) { byId[ch.id] = ch; });
    var fresh = r.fresh; r.fresh = false;
    var comboFresh = r.comboFresh; r.comboFresh = false;
    var mult = comboMult(r.streak);

    var choices = h('div', { class: 'choices', role: q.sata ? 'group' : 'radiogroup', 'aria-label': 'Choices' },
      c.qi.order.map(function (cid, i) {
        var ch = byId[cid];
        var picked = picks.indexOf(cid) !== -1, isCorrect = q.correct.indexOf(cid) !== -1;
        var state = 'idle', mark = null;
        if (r.revealed) {
          if (picked && isCorrect) { state = 'correct'; mark = icon('check', 'choice-mark'); }
          else if (picked) { state = 'wrong'; mark = icon('x', 'choice-mark'); }
          else if (isCorrect) { state = 'missed'; mark = icon('check', 'choice-mark'); }
          else state = 'dim';
        } else if (picked) state = 'selected';
        return h('button', { type: 'button', class: 'choice' + (fresh && picked ? ' fresh' : ''), 'data-state': state,
          disabled: r.revealed, 'aria-pressed': String(picked), onclick: function () { pick(cid); } },
          h('span', { class: 'letter' }, LETTERS[i]),
          h('span', { class: 'choice-text' }, rich(ch.text)),
          mark);
      }));

    var after = null;
    if (r.revealed) {
      var ok = r.graded[r.idx];
      var answerLetters = c.qi.order.map(function (cid, i) { return q.correct.indexOf(cid) !== -1 ? LETTERS[i] : null; }).filter(Boolean).join(', ');
      var last = r.idx >= r.queue.length - 1 || (r.mode === 'sudden' && !ok);
      after = [
        h('div', { class: 'verdict-line ' + (ok ? 'ok' : 'bad') + (fresh ? ' fresh' : '') },
          icon(ok ? 'check' : 'x'), ok ? 'Correct' : (r.mode === 'sudden' ? 'Run over · answer: ' : 'Not quite · answer: ') + (ok ? '' : answerLetters)),
        q.rationale ? h('div', { class: 'why' + (fresh ? ' fresh' : '') },
          h('div', { class: 'why-head' }, icon('bulb'), 'Why'),
          h('p', null, rich(q.rationale))) : null,
        h('div', { class: 'sticky-actions' },
          h('button', { class: 'btn btn-flame btn-block', style: 'height:52px;border-radius:16px;font-size:16px', onclick: next },
            last ? 'See results' : 'Next', icon('right')))
      ];
    } else if (!timed && q.sata) {
      after = h('div', { class: 'sticky-actions' },
        h('button', { class: 'btn btn-flame btn-block', style: 'height:52px;border-radius:16px;font-size:16px', disabled: !picks.length, onclick: submit },
          'Submit', h('span', { class: 'mono', style: 'opacity:.7' }, picks.length ? '(' + picks.length + ')' : '')));
    } else if (timed) {
      var answered = r.picks.filter(function (p) { return p.length; }).length;
      var lastQ = r.idx === r.queue.length - 1;
      after = [
        h('div', { class: 'card stack', style: 'padding:12px' },
          h('div', { class: 'row between' },
            h('span', { class: 'caption' }, 'Answered ', h('span', { class: 'mono' }, answered + ' / ' + r.queue.length)),
            h('button', { class: 'btn btn-ghost', style: 'height:30px;padding:0 10px;font-size:13px', onclick: confirmFinish }, 'Finish now')),
          r.queue.length <= 150 ? h('div', { class: 'dots', 'aria-label': 'Jump to question' }, r.queue.map(function (_, i) {
            return h('button', { type: 'button', class: 'dot' + (r.picks[i].length ? ' answered' : '') + (i === r.idx ? ' current' : ''),
              'aria-label': 'Question ' + (i + 1), onclick: function () { jump(i); } });
          })) : null),
        h('div', { class: 'sticky-actions' },
          h('button', { class: 'btn btn-outline', style: 'height:52px;border-radius:16px', disabled: r.idx === 0, onclick: prev, 'aria-label': 'Previous' }, icon('left')),
          lastQ
            ? h('button', { class: 'btn btn-flame btn-block', style: 'height:52px;border-radius:16px;font-size:16px', onclick: confirmFinish }, 'Finish & score')
            : h('button', { class: 'btn btn-flame btn-block', style: 'height:52px;border-radius:16px;font-size:16px', onclick: next }, 'Next', icon('right')))
      ];
    }

    return h('section', { class: 'screen', style: roleStyle(mode.role) },
      h('div', { class: 'hud' },
        h('button', { class: 'btn btn-ghost btn-icon', onclick: exitRun, 'aria-label': 'End run', title: 'End run (Esc)' }, icon('x')),
        h('span', { class: 'hud-count' }, (r.idx + 1) + ' of ' + r.queue.length),
        h('span', { class: 'grow' }),
        !timed && mult > 1 ? h('span', { class: 'combo' + (comboFresh ? ' fresh' : ''), title: r.streak + ' in a row' }, icon('flame'), '×' + mult.toFixed(1)) : null,
        !timed && r.mode !== 'sudden' && r.streak > 0 && mult === 1 ? h('span', { class: 'caption mono' }, r.streak + ' in a row') : null,
        r.mode === 'sudden' ? h('span', { class: 'tag role' }, icon('heart'), r.streak) : null,
        timed ? h('span', { id: 'clock', class: 'clock' }, fmtClock(r.deadline - Date.now())) : null,
        reportButton(q.id)),
      bar(((r.idx + (r.revealed ? 1 : 0)) / r.queue.length) * 100, { size: 'thin', role: mode.role, animate: false }),
      h('div', { class: 'row wrap', style: 'gap:8px' },
        h('p', { class: 'eyebrow' }, q.subject + ' · ' + q.topic),
        q.difficulty !== 'UNRATED' ? h('span', { class: 'tag' }, q.difficulty) : null),
      h('p', { class: 'stem' }, rich(q.stem)),
      q.sata ? h('span', { class: 'tag role', style: 'align-self:flex-start' }, 'Select all that apply') : null,
      choices,
      after,
      h('p', { class: 'kbd-hint' },
        h('span', { class: 'kbd' }, '1'), '–', h('span', { class: 'kbd' }, String(Math.min(9, q.choices.length))), ' answer · ',
        h('span', { class: 'kbd' }, 'Enter'), timed ? ' next · ' : ' submit / next · ',
        h('span', { class: 'kbd' }, 'Esc'), ' end'));
  };
  function flashRound() {
    var c = current(), r = c.r, q = c.q, mode = MODES.flashcards;
    var fresh = r.fresh; r.fresh = false;
    var answers = q.choices.filter(function (ch) { return q.correct.indexOf(ch.id) !== -1; });
    var known = r.graded.filter(function (g) { return g === true; }).length;
    var face;
    if (!r.flipped) {
      face = h('button', { type: 'button', class: 'flashcard front', onclick: flip, 'aria-label': 'Flip card' },
        h('p', { class: 'eyebrow' }, q.subject + ' · ' + q.topic),
        h('p', { class: 'stem' }, rich(q.stem)),
        h('span', { class: 'flip-hint' }, icon('rotate'), q.sata ? 'Recall every correct answer, then flip' : 'Recall the answer, then flip'));
    } else {
      face = h('div', { class: 'flashcard back' + (fresh ? ' fresh' : '') },
        h('p', { class: 'fc-stem' }, rich(q.stem)),
        h('hr', { class: 'divider' }),
        h('p', { class: 'eyebrow role-ink' }, answers.length > 1 ? 'Answers' : 'Answer'),
        h('div', { class: 'stack', style: 'gap:8px' }, answers.map(function (a) {
          return h('div', { class: 'fc-answer' }, icon('check'), h('span', null, rich(a.text)));
        })),
        q.rationale ? h('div', null, h('div', { class: 'why-head' }, icon('bulb'), 'Why'), h('p', { style: 'margin:0;white-space:pre-wrap' }, rich(q.rationale))) : null);
      // Swipe right = got it, left = missed it.
      var startX = null;
      face.addEventListener('pointerdown', function (e) { startX = e.clientX; });
      face.addEventListener('pointerup', function (e) {
        if (startX == null) return;
        var dx = e.clientX - startX; startX = null;
        if (Math.abs(dx) > 80) gradeCard(dx > 0);
      });
    }
    var actions = !r.flipped
      ? h('div', { class: 'sticky-actions' },
        h('button', { class: 'btn btn-flame btn-block', style: 'height:52px;border-radius:16px;font-size:16px', onclick: flip }, icon('rotate'), 'Flip card'))
      : h('div', { class: 'sticky-actions' },
        h('button', { class: 'btn btn-miss', style: 'height:52px;border-radius:16px;flex:1;font-size:16px', onclick: function () { gradeCard(false); } }, icon('x'), 'Missed it'),
        h('button', { class: 'btn btn-success', style: 'height:52px;border-radius:16px;flex:1;font-size:16px', onclick: function () { gradeCard(true); } }, icon('check'), 'Got it'));

    return h('section', { class: 'screen', style: roleStyle(mode.role) },
      h('div', { class: 'hud' },
        h('button', { class: 'btn btn-ghost btn-icon', onclick: exitRun, 'aria-label': 'End deck', title: 'End deck (Esc)' }, icon('x')),
        h('span', { class: 'hud-count' }, (r.idx + 1) + ' of ' + r.queue.length),
        h('span', { class: 'grow' }),
        h('span', { class: 'tag role' }, icon('check'), known + ' known'),
        reportButton(q.id)),
      bar((r.idx / r.queue.length) * 100, { size: 'thin', role: mode.role, animate: false }),
      face,
      actions,
      h('p', { class: 'kbd-hint' }, !r.flipped
        ? [h('span', { class: 'kbd' }, 'Space'), ' flip · ', h('span', { class: 'kbd' }, 'Esc'), ' end']
        : [h('span', { class: 'kbd' }, '1'), ' / ', h('span', { class: 'kbd' }, '←'), ' missed · ',
           h('span', { class: 'kbd' }, '2'), ' / ', h('span', { class: 'kbd' }, '→'), ' got it · swipe works too']));
  }
  function confirmFinish() {
    var r = S.run;
    var blank = r.picks.filter(function (p) { return !p.length; }).length;
    if (blank && !confirm(plural(blank, 'question') + ' unanswered. They count as wrong. Finish anyway?')) return;
    finish();
  }

  // Results ------------------------------------------------------------------
  function runItems(r) {
    return r.queue.map(function (qi, i) { return { qi: qi, q: bank[qi.id], picked: r.picks[i], ok: r.graded[i] }; })
      .filter(function (x) { return x.ok !== null && x.q; });
  }
  SCREENS.results = function () {
    var r = S.results; if (!r) return emptyState();
    var mode = MODES[r.mode];
    var items = runItems(r);
    var right = items.filter(function (x) { return x.ok; }).length;
    var total = items.length;
    var score = pct(right, total);
    var pass = Number(prefs.passMark) || 75;
    var passed = score >= pass;
    var missed = items.filter(function (x) { return !x.ok; }).map(function (x) { return x.q; });
    var bySub = {};
    items.forEach(function (x) { var g = bySub[x.q.subject] || (bySub[x.q.subject] = { name: x.q.subject, n: 0, r: 0 }); g.n++; if (x.ok) g.r++; });
    var subs = Object.keys(bySub).map(function (k) { var g = bySub[k]; g.acc = pct(g.r, g.n); return g; }).sort(function (a, b) { return a.acc - b.acc; });
    var weakest = subs.length > 1 && subs[0].acc < pass && subs[0].acc < subs[1].acc ? subs[0] : null;

    var title, sub;
    if (r.mode === 'sudden') {
      title = right + ' in a row';
      sub = right > (r.prevBest || 0) ? 'New best run.' : 'Best run: ' + Math.max(r.prevBest || 0, right) + '.';
    } else if (r.mode === 'daily') {
      title = total === 10 && right === 10 ? 'Perfect 10' : 'Today\u2019s 10 done';
      sub = (r.dayStreak > 1 ? r.dayStreak + '-day streak. ' : '') + 'A new set unlocks tomorrow.' +
        (missed.length ? ' ' + plural(missed.length, 'miss', 'misses') + ' went to your Mistakes queue.' : '');
    } else if (r.mode === 'flashcards') {
      title = total ? (right === total ? 'Deck cleared' : 'Deck done') : 'Deck ended';
      sub = missed.length ? plural(missed.length, 'card') + ' to go back over. They\'re in your Mistakes queue too.' : 'You knew every card.';
    } else if (r.mode === 'timed') {
      title = passed ? 'Over the line' : 'Not yet';
      sub = passed ? 'You cleared the ' + pass + '% pass mark.' : 'Below the ' + pass + '% pass mark. The gap is below.';
    } else {
      title = total ? (right === total ? 'Clean sweep' : 'Run complete') : 'Run ended';
      sub = missed.length ? plural(missed.length, 'missed item') + ' went to your Mistakes queue.' : 'Nothing missed.';
    }
    var gap = score - pass;
    var scored = r.mode !== 'sudden' && r.mode !== 'flashcards';

    return h('section', { class: 'screen', style: roleStyle(mode.role) },
      header(mode.label + ' · results', title, sub, roleStyle(mode.role)),
      h('div', { class: 'card pad-lg stack' },
        h('div', { class: 'row between', style: 'align-items:flex-end' },
          h('div', { class: 'score' }, right, h('small', null, ' / ' + total)),
          h('div', { style: 'text-align:right' },
            h('div', { class: 'mono title' }, fmtPct(score) + '%'),
            scored && total ? h('span', { class: 'gap-chip ' + (gap >= 0 ? 'ok' : 'bad') },
              gap >= 0 ? '+' + fmtPct(gap) + ' over the line' : '+' + fmtPct(-gap) + ' to go') : null)),
        scored ? bar(score, { size: 'thick', pass: pass, role: passed ? 'success' : 'at-risk' }) : null,
        h('div', { class: 'row wrap caption mono', style: 'gap:16px' },
          scored ? h('span', null, 'pass mark ' + pass + '%') : null,
          r.best > 2 ? h('span', null, 'best streak ' + r.best) : null,
          h('span', null, 'time ' + fmtClock(r.endAt - r.startAt)))),
      subs.length > 1 ? h('div', { class: 'card stack' },
        h('h2', { class: 'section-title' }, 'By subject'),
        subs.map(function (g) {
          return h('div', { class: 'bar-row' },
            h('span', { class: 'name' }, g.name),
            h('span', { class: 'caption mono' }, g.r + '/' + g.n + ' · ' + fmtPct(g.acc) + '%'),
            bar(g.acc, { pass: pass, role: g.acc >= pass ? 'success' : 'at-risk' }));
        }),
        weakest ? h('p', { class: 'callout', style: 'margin:4px 0 0' }, '↳ ', h('strong', null, weakest.name), ' is where your points are.') : null) : null,
      h('div', { class: 'stack' },
        missed.length
          ? (r.mode === 'flashcards'
            ? h('button', { class: 'btn-play', onclick: function () { startRun('flashcards', shuffle(missed)); } }, icon('layers'), 'Review ' + plural(missed.length, 'difficult card'))
            : h('button', { class: 'btn-play', onclick: function () { startRun('practice', shuffle(missed)); } }, icon('rotate'), 'Retry ' + plural(missed.length, 'missed item')))
          : h('button', { class: 'btn-play', onclick: function () { go('setup'); } }, 'Play again', icon('right')),
        total && r.mode !== 'flashcards' ? h('button', { class: 'btn btn-outline', style: 'height:48px;border-radius:16px', onclick: function () { S.reviewIdx = 0; go('review'); } }, 'Review answers') : null,
        h('button', { class: 'btn btn-ghost', onclick: function () { go('setup'); } }, 'Back to modes')));
  };

  // Review -------------------------------------------------------------------
  SCREENS.review = function () {
    var r = S.results; if (!r) return emptyState();
    var items = runItems(r);
    if (!items.length) return emptyState();
    var i = Math.max(0, Math.min(S.reviewIdx, items.length - 1));
    var x = items[i], q = x.q;
    var byId = {}; q.choices.forEach(function (ch) { byId[ch.id] = ch; });

    return h('section', { class: 'screen' },
      h('div', { class: 'hud' },
        h('button', { class: 'btn btn-ghost btn-icon', onclick: function () { go('results'); }, 'aria-label': 'Back to results' }, icon('left')),
        h('span', { class: 'hud-count' }, 'Question ' + (i + 1) + ' of ' + items.length),
        h('span', { class: 'grow' }),
        h('span', { class: 'gap-chip ' + (x.ok ? 'ok' : 'bad') }, x.ok ? 'Correct' : 'Missed'),
        reportButton(q.id)),
      h('p', { class: 'eyebrow' }, q.subject + ' · ' + q.topic),
      h('p', { class: 'stem' }, rich(q.stem)),
      h('div', { class: 'card' }, x.qi.order.map(function (cid, k) {
        var picked = x.picked.indexOf(cid) !== -1, isCorrect = q.correct.indexOf(cid) !== -1;
        var verdict = isCorrect ? 'correct' : (picked ? 'incorrect' : null);
        var note = isCorrect && picked ? 'Your answer · correct'
          : isCorrect ? 'Correct answer, you did not select it'
          : picked ? 'Your answer · incorrect' : null;
        return h('div', { class: 'opt-row' },
          h('span', { class: 'verdict-disc', 'data-verdict': verdict },
            verdict === 'correct' ? icon('check') : verdict === 'incorrect' ? icon('x') : h('span', { class: 'mono small' }, LETTERS[k])),
          h('div', { class: 'grow' },
            h('div', { style: 'white-space:pre-wrap' }, h('span', { class: 'mono muted' }, LETTERS[k] + '. '), rich(byId[cid].text)),
            note ? h('div', { class: 'opt-note', style: 'color:var(--' + (isCorrect ? 'success' : 'destructive') + '-ink)' }, note) : null));
      })),
      q.rationale ? h('div', { class: 'why' }, h('div', { class: 'why-head' }, icon('bulb'), 'Why'), h('p', null, rich(q.rationale))) : null,
      h('div', { class: 'sticky-actions' },
        h('button', { class: 'btn btn-outline', style: 'height:48px;border-radius:16px;flex:1', disabled: i === 0,
          onclick: function () { S.reviewIdx = i - 1; render(); window.scrollTo(0, 0); } }, icon('left'), 'Prev'),
        i < items.length - 1
          ? h('button', { class: 'btn btn-outline', style: 'height:48px;border-radius:16px;flex:1',
            onclick: function () { S.reviewIdx = i + 1; render(); window.scrollTo(0, 0); } }, 'Next', icon('right'))
          : h('button', { class: 'btn btn-flame', style: 'height:48px;border-radius:16px;flex:1', onclick: function () { go('results'); } }, 'Done')),
      h('p', { class: 'kbd-hint' }, h('span', { class: 'kbd' }, '←'), ' ', h('span', { class: 'kbd' }, '→'), ' move · ', h('span', { class: 'kbd' }, 'Esc'), ' back'));
  };

  // Stats --------------------------------------------------------------------
  SCREENS.stats = function () {
    if (!bankSize()) return emptyState();
    var list = bankList(), now = Date.now();
    var seen = 0, lastRight = 0, attempts = 0, correct = 0, due = 0, cleared = 0, inQueue = 0;
    list.forEach(function (q) {
      var p = progress[q.id];
      if (!p || !p.attempts) return;
      seen++; attempts += p.attempts; correct += p.correct;
      if (p.lastOk) lastRight++;
      if (p.box === 6) cleared++;
      else if (p.box >= 1) { inQueue++; if (p.due <= now) due++; }
    });
    var pass = Number(prefs.passMark) || 75;
    var subs = accuracyBy(function (q) { return q.subject; }, list);
    var seenSubs = subs.filter(function (g) { return g.seen; });
    var ranked = seenSubs.slice().sort(function (a, b) { return a.acc - b.acc; });
    var weakest = ranked.length > 1 && ranked[0].acc < ranked[1].acc ? ranked[0] : null;
    function stat(num, lbl, style) {
      return h('div', { class: 'card stat' }, h('div', { class: 'num', style: style || null }, num), h('div', { class: 'lbl' }, lbl));
    }
    return h('section', { class: 'screen' },
      header('Stats', 'How you\'re doing', seen ? null : 'Answer a few questions and your numbers show up here.'),
      h('div', { class: 'stats-grid' },
        stat(h('span', null, seen, h('span', { class: 'muted', style: 'font-size:15px' }, ' / ' + list.length)), 'Seen'),
        stat(seen ? fmtPct(pct(lastRight, seen)) + '%' : '–', 'Current accuracy'),
        stat(due, 'Mistakes due', due ? 'color:var(--at-risk-ink)' : null),
        stat(cleared, 'Cleared', cleared ? 'color:var(--success-ink)' : null)),
      due ? h('button', { class: 'btn-play', onclick: function () { S.setup.mode = 'mistakes'; saveSetup(); go('setup'); } },
        icon('rotate'), 'Clear ' + plural(due, 'due mistake')) : null,
      h('div', { class: 'card stack pad-lg' },
        h('div', { class: 'row between' }, h('h2', { class: 'section-title' }, 'By subject'), h('span', { class: 'caption' }, 'dashed line = ' + pass + '% pass mark')),
        subs.map(function (g) {
          var topics = accuracyBy(function (q) { return q.topic; }, list.filter(function (q) { return q.subject === g.name; }));
          return h('details', null,
            h('summary', { style: 'list-style:none;cursor:pointer' },
              h('div', { class: 'bar-row' },
                h('span', { class: 'name' }, g.name),
                h('span', { class: 'caption mono' }, g.seen ? fmtPct(g.acc) + '% · ' + g.seen + '/' + g.total + ' seen' : 'not started'),
                bar(g.seen ? g.acc : 0, { pass: pass, role: g.acc >= pass ? 'success' : 'at-risk' }))),
            h('div', { class: 'stack', style: 'padding:12px 0 4px 12px;border-left:2px solid var(--border);margin:10px 0 4px' },
              topics.map(function (t) {
                return h('div', { class: 'bar-row' },
                  h('span', { class: 'name', style: 'font-weight:500' }, t.name),
                  h('span', { class: 'caption mono' }, t.seen ? fmtPct(t.acc) + '% · ' + t.seen + '/' + t.total : '– · 0/' + t.total),
                  bar(t.seen ? t.acc : 0, { size: 'thin', pass: pass, role: t.acc >= pass ? 'success' : 'at-risk', animate: false }));
              })));
        }),
        weakest && weakest.acc < pass ? h('p', { class: 'callout', style: 'margin:0' }, '↳ ', h('strong', null, weakest.name), ' is where your points are.') : null),
      h('p', { class: 'caption', style: 'margin:0' },
        'Current accuracy counts each question once, by your latest answer. ' + attempts + ' answers in total, ' + fmtPct(pct(correct, attempts)) +
        '% correct overall. It\'s a study signal from this device, not a prediction of your board rating.'));
  };

  // Settings -----------------------------------------------------------------
  SCREENS.settings = function () {
    function setPref(k, v) { prefs[k] = v; savePrefs(); applyPrefs(); render(); }
    var progressInput = h('input', { type: 'file', accept: '.json,application/json', style: 'display:none',
      onchange: async function (e) {
        var f = e.target.files[0]; if (!f) return;
        try {
          var data = JSON.parse(await readFile(f));
          var incoming = data && data.progress && typeof data.progress === 'object' ? data.progress : null;
          if (!incoming) throw new Error('bad');
          Object.keys(incoming).forEach(function (id) {
            var a = progress[id], b = incoming[id];
            if (b && typeof b === 'object' && (!a || (b.last || 0) > (a.last || 0))) progress[id] = b;
          });
          if (data.meta && data.meta.suddenBest > (meta.suddenBest || 0)) { meta.suddenBest = data.meta.suddenBest; save(KEYS.meta, meta); }
          saveProgress(); render(); toast('Progress merged');
        } catch (err) { toast('That file is not a progress export'); }
      } });
    return h('section', { class: 'screen' },
      header('Settings', 'Make it yours'),
      h('div', { class: 'card stack pad-lg' },
        h('div', { class: 'field' }, h('span', { class: 'field-label' }, 'Theme'),
          seg([{ value: 'dark', label: 'Dark' }, { value: 'light', label: 'Light' }, { value: 'system', label: 'System' }], prefs.theme, function (v) { setPref('theme', v); }, 'Theme')),
        h('hr', { class: 'divider' }),
        switchRow('Shuffle choices', 'Letters are reassigned each time a question appears.', prefs.shuffle, function (v) { setPref('shuffle', v); }),
        switchRow('Reduce motion', 'Turns off pops, shakes, flashes and pulses.', prefs.reduceMotion, function (v) { setPref('reduceMotion', v); }),
        h('hr', { class: 'divider' }),
        switchRow('Sound effects', 'Short sounds for answers, combos, flips and results.', prefs.sound, function (v) { setPref('sound', v); if (v) juice('correct'); }),
        switchRow('Haptics', canVibrate ? 'A short buzz on answers and results.' : 'Not available in this browser. iPhones and most computers don\'t allow vibration from web pages.',
          prefs.haptics && canVibrate, function (v) { setPref('haptics', v); if (v) juice('correct'); }, !canVibrate)),
      h('div', { class: 'card stack pad-lg' },
        h('div', { class: 'field' },
          h('label', { for: 'exam' }, 'Exam date'),
          h('input', { id: 'exam', class: 'input', type: 'date', value: prefs.examDate, onchange: function (e) { setPref('examDate', e.target.value); } }),
          h('span', { class: 'caption' }, 'Mistake reviews are never scheduled after this date.')),
        h('div', { class: 'field' },
          h('label', { for: 'pass' }, 'Pass mark (%)'),
          h('input', { id: 'pass', class: 'input', type: 'number', min: '1', max: '100', step: '1', value: String(prefs.passMark),
            onchange: function (e) { var v = Math.max(1, Math.min(100, Math.round(Number(e.target.value) || 75))); setPref('passMark', v); } }))),
      h('div', { class: 'card stack pad-lg' },
        h('div', { class: 'row between' },
          h('h2', { class: 'section-title' }, 'Reported questions'),
          h('span', { class: 'mono caption' }, Object.keys(reports).length)),
        h('p', { class: 'small muted', style: 'margin:0' }, 'Questions you flagged, with your reasons and notes. Export them as CSV or JSON.'),
        h('button', { class: 'btn btn-outline', style: 'align-self:flex-start', onclick: function () { go('reports'); } }, icon('flag'), 'Open report list')),
      h('div', { class: 'card stack pad-lg' },
        h('h2', { class: 'section-title' }, 'Your progress'),
        h('p', { class: 'small muted', style: 'margin:0' }, 'Progress lives in this browser only. Export it to keep a backup or move it to another device.'),
        h('div', { class: 'row wrap' },
          h('button', { class: 'btn btn-outline', onclick: function () {
            download('reviewer-progress-' + dayKey() + '.json', { app: 'offline-reviewer', version: 1, exportedAt: new Date().toISOString(), progress: progress, meta: meta });
            toast('Progress exported');
          } }, icon('download'), 'Export'),
          h('button', { class: 'btn btn-outline', onclick: function () { progressInput.click(); } }, icon('upload'), 'Import'),
          progressInput,
          h('button', { class: 'btn btn-danger', onclick: function () {
            if (!confirm('Reset all progress? Your questions stay, but answers, mistakes and records are erased.')) return;
            progress = {}; meta = { suddenBest: 0 }; saveProgress(); save(KEYS.meta, meta); render(); toast('Progress reset');
          } }, icon('trash'), 'Reset'))),
      appCard(),
      h('p', { class: 'caption', style: 'margin:0;text-align:center' }, 'Offline Reviewer · works without internet · data stays on this device'));
  };
  function isServed() { return /^https?:$/.test(location.protocol); }
  function installHint() {
    var ua = navigator.userAgent;
    var ios = /iphone|ipad|ipod/i.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    if (ios) return 'Tap Share (the square with an arrow), then “Add to Home Screen”. iPhones never show an Install button.';
    if (/android/i.test(ua)) {
      if (/samsungbrowser/i.test(ua)) return 'Tap the menu (≡), then “Add page to” → “Home screen”.';
      if (/firefox/i.test(ua)) return 'Tap the menu (⋮), then “Install” or “Add to Home screen”.';
      return 'Tap Chrome’s menu (⋮), then “Install app” or “Add to Home screen”.';
    }
    if (/edg\//i.test(ua)) return 'Click the app icon at the right of the address bar, or menu (…) → Apps → “Install this site as an app”.';
    if (/firefox/i.test(ua)) return 'Firefox on computers can’t install web apps. Open this page in Chrome or Edge to install it.';
    if (/safari/i.test(ua) && !/chrome|chromium|crios/i.test(ua)) return 'In Safari on a Mac: File → “Add to Dock”.';
    if (/chrome|chromium/i.test(ua)) return 'Click the install icon at the right end of the address bar, or menu (⋮) → “Cast, save and share” → “Install page as app”.';
    return 'Look in your browser’s menu for “Install” or “Add to Home screen”.';
  }
  function doInstall() {
    var p = installPrompt; if (!p) return;
    installPrompt = null;
    p.prompt();
    p.userChoice.then(function () { render(); }, function () { render(); });
  }
  function installBanner() {
    if (!isServed() || pwa.standalone || prefs.installDismissed) return null;
    return h('div', { class: 'card row', style: 'gap:12px;align-items:flex-start' },
      h('div', { class: 'file-icon', style: 'background:var(--flame-tint);color:var(--flame-ink)' }, icon('download')),
      h('div', { class: 'grow stack', style: 'gap:6px' },
        h('div', { class: 'title', style: 'font-size:15px' }, 'Install Reviewer on this device'),
        h('div', { class: 'caption' }, installPrompt ? 'It opens in its own window and works without internet.' : installHint()),
        installPrompt ? h('button', { class: 'btn btn-outline', style: 'align-self:flex-start;height:36px', onclick: doInstall }, icon('download'), 'Install') : null),
      h('button', { class: 'btn btn-ghost btn-icon', 'aria-label': 'Dismiss', title: 'Hide (still in Settings → App)',
        onclick: function () { prefs.installDismissed = true; savePrefs(); render(); } }, icon('x')));
  }
  function appCard() {
    var served = /^https?:$/.test(location.protocol);
    var status, tone = 'muted';
    if (!served) status = 'Opened as a file. It already works offline, but to install it as an app it has to be served over http(s). See reviewer/README.md.';
    else if (!('serviceWorker' in navigator)) status = 'This browser can’t keep an offline copy.';
    else if (pwa.standalone) { status = 'Installed. Works without internet.'; tone = 'ok'; }
    else if (pwa.offlineReady) { status = 'Offline ready: this page opens without internet.'; tone = 'ok'; }
    else status = 'Saving an offline copy…';
    return h('div', { class: 'card stack pad-lg' },
      h('h2', { class: 'section-title' }, 'App'),
      h('p', { class: 'small', style: 'margin:0;' + (tone === 'ok' ? 'color:var(--success-ink)' : 'color:var(--muted-foreground)') },
        tone === 'ok' ? icon('check') : null, ' ', status),
      served && installPrompt && !pwa.standalone ? h('button', { class: 'btn btn-outline', style: 'align-self:flex-start', onclick: doInstall }, icon('download'), 'Install app') : null,
      served && !installPrompt && !pwa.standalone ? h('p', { class: 'caption', style: 'margin:0' }, h('strong', null, 'To install: '), installHint()) : null,
      served ? h('p', { class: 'caption', style: 'margin:0' }, 'Each address keeps its own data. Questions and progress saved while opened as a file, or at another address, don’t carry over: re-import the files and use Export / Import above.') : null);
  }

  // ---------------------------------------------------------------------------
  // Reports
  // ---------------------------------------------------------------------------
  var REPORT_REASONS = ['Typo or grammar', 'Unclear or confusing', 'Wrong answer key', 'Rationale wrong or missing',
    'Duplicate question', 'Off-topic for this exam', 'Image missing or broken', 'Other'];
  function snapshotOf(q) {
    return {
      subject: q.subject, topic: q.topic, stem: q.stem, rationale: q.rationale,
      choices: q.choices.map(function (c, i) { return { label: LETTERS[i], text: c.text, correct: q.correct.indexOf(c.id) !== -1 }; })
    };
  }
  function reportButton(id) {
    var on = !!reports[id];
    return h('button', { type: 'button', class: 'btn btn-ghost btn-icon' + (on ? ' flagged' : ''),
      'aria-label': on ? 'Edit your report on this question' : 'Report this question', title: on ? 'Reported · edit' : 'Report this question',
      onclick: function () { openReport(id); } }, icon('flag'));
  }
  function openReport(id) {
    var existing = reports[id];
    var q = bank[id];
    var snap = q ? snapshotOf(q) : existing && existing.snapshot;
    if (!snap) return;
    var chosen = existing ? existing.reasons.slice() : [];
    var dlg = h('dialog', { class: 'sheet', 'aria-labelledby': 'report-title' });
    var note = h('textarea', { class: 'input textarea', rows: '3', maxlength: '1000', placeholder: 'What\u2019s wrong? Required for \u201cOther\u201d.' });
    note.value = existing ? existing.note : '';
    var err = h('p', { class: 'caption', role: 'alert', style: 'margin:0;min-height:1.2em;color:var(--destructive-ink)' });
    function chip(reason) {
      var b = h('button', { type: 'button', class: 'chip', 'aria-pressed': String(chosen.indexOf(reason) !== -1) }, reason);
      b.addEventListener('click', function () {
        var i = chosen.indexOf(reason);
        if (i === -1) chosen.push(reason); else chosen.splice(i, 1);
        b.setAttribute('aria-pressed', String(i === -1));
        err.textContent = '';
      });
      return b;
    }
    function close() { dlg.close(); }
    function saveIt() {
      if (!chosen.length) { err.textContent = 'Pick at least one reason.'; return; }
      if (chosen.indexOf('Other') !== -1 && !note.value.trim()) { err.textContent = 'Add a note for \u201cOther\u201d.'; note.focus(); return; }
      reports[id] = {
        id: id,
        reasons: REPORT_REASONS.filter(function (r) { return chosen.indexOf(r) !== -1; }),
        note: note.value.trim(),
        at: existing ? existing.at : Date.now(),
        updated: Date.now(),
        snapshot: snap
      };
      saveReports(); close(); render();
      toast(existing ? 'Report updated' : 'Saved to your report list');
    }
    dlg.addEventListener('close', function () { dlg.remove(); });
    dlg.addEventListener('click', function (e) { if (e.target === dlg) close(); }); // tap outside
    append(dlg, h('div', { class: 'stack', style: 'gap:14px' },
      h('div', null,
        h('p', { class: 'eyebrow' }, existing ? 'Edit report' : 'Report this question'),
        h('h2', { id: 'report-title', class: 'report-stem' }, rich(snap.stem))),
      h('div', { class: 'chips', role: 'group', 'aria-label': 'Reasons' }, REPORT_REASONS.map(chip)),
      h('div', { class: 'field' }, h('span', { class: 'field-label' }, 'Note'), note),
      err,
      h('div', { class: 'row wrap', style: 'justify-content:flex-end' },
        existing ? h('button', { type: 'button', class: 'btn btn-danger', style: 'margin-right:auto', onclick: function () {
          delete reports[id]; saveReports(); close(); render(); toast('Report removed');
        } }, icon('trash'), 'Remove') : null,
        h('button', { type: 'button', class: 'btn btn-ghost', onclick: close }, 'Cancel'),
        h('button', { type: 'button', class: 'btn btn-flame', onclick: saveIt }, icon('flag'), existing ? 'Update report' : 'Save report'))));
    document.body.appendChild(dlg);
    dlg.showModal();
  }
  function reportList() {
    return Object.keys(reports).map(function (k) { return reports[k]; })
      .sort(function (a, b) { return (b.updated || b.at) - (a.updated || a.at); });
  }
  function reportRows() {
    return reportList().map(function (rep) {
      var q = bank[rep.id], snap = q ? snapshotOf(q) : rep.snapshot || {};
      var choices = snap.choices || [];
      return {
        questionId: rep.id, subject: snap.subject || '', topic: snap.topic || '', stem: snap.stem || '',
        choices: choices,
        correctAnswer: choices.filter(function (c) { return c.correct; }).map(function (c) { return c.label + '. ' + c.text; }).join(' | '),
        rationale: snap.rationale || '',
        reasons: rep.reasons, note: rep.note,
        reportedAt: new Date(rep.at).toISOString(), updatedAt: new Date(rep.updated || rep.at).toISOString(),
        inBank: !!q
      };
    });
  }
  function csvCell(v) {
    v = v == null ? '' : String(v);
    if (/^[=+\-@\t\r]/.test(v)) v = '\'' + v; // keep spreadsheets from treating text as a formula
    return '"' + v.replace(/"/g, '""') + '"';
  }
  function exportReports(kind) {
    var rows = reportRows(), stamp = dayKey();
    if (kind === 'json') {
      download('reviewer-reports-' + stamp + '.json', { app: 'offline-reviewer', kind: 'question-reports', version: 1,
        exportedAt: new Date().toISOString(), note: 'Choice letters follow the original order in your question file.', count: rows.length, reports: rows });
    } else {
      var cols = ['questionId', 'subject', 'topic', 'stem', 'correctAnswer', 'reasons', 'note', 'rationale', 'reportedAt', 'inBank'];
      var lines = [cols.join(',')].concat(rows.map(function (r) {
        return cols.map(function (c) { return csvCell(c === 'reasons' ? r.reasons.join('; ') : r[c]); }).join(',');
      }));
      downloadText('reviewer-reports-' + stamp + '.csv', '\uFEFF' + lines.join('\r\n'), 'text/csv');
    }
    toast('Exported ' + plural(rows.length, 'report'));
  }
  SCREENS.reports = function () {
    var list = reportList();
    return h('section', { class: 'screen' },
      h('div', { class: 'row', style: 'margin:-8px 0 -8px -8px' },
        h('button', { class: 'btn btn-ghost', onclick: function () { go('settings'); } }, icon('left'), 'Settings')),
      header('Reports', 'Reported questions', list.length
        ? plural(list.length, 'question') + ' flagged. Export the list to fix your source files.'
        : 'Nothing reported yet. Use the flag at the top of any question to add it here.'),
      list.length ? h('div', { class: 'card stack' },
        h('div', { class: 'row wrap' },
          h('button', { class: 'btn btn-outline', onclick: function () { exportReports('csv'); } }, icon('download'), 'Export CSV'),
          h('button', { class: 'btn btn-outline', onclick: function () { exportReports('json'); } }, icon('download'), 'Export JSON'),
          h('button', { class: 'btn btn-danger', onclick: function () {
            if (!confirm('Delete all ' + list.length + ' reports?')) return;
            reports = {}; saveReports(); render(); toast('Reports cleared');
          } }, icon('trash'), 'Clear all')),
        h('hr', { class: 'divider' }),
        switchRow('Skip reported questions', 'Leave flagged questions out of new runs and the Daily 10.', prefs.skipReported,
          function (v) { prefs.skipReported = v; savePrefs(); render(); })) : null,
      list.map(function (rep) {
        var q = bank[rep.id], snap = q ? snapshotOf(q) : rep.snapshot || {};
        return h('div', { class: 'card stack report-card' },
          h('p', { class: 'eyebrow' }, (snap.subject || '') + ' · ' + (snap.topic || '')),
          h('p', { class: 'report-stem clamp' }, rich(snap.stem)),
          h('div', { class: 'chips' }, rep.reasons.map(function (r) {
            return h('span', { class: 'tag', style: r === 'Wrong answer key' ? 'background:var(--destructive-tint);color:var(--destructive-ink)' : null }, r);
          })),
          rep.note ? h('p', { class: 'small', style: 'margin:0;white-space:pre-wrap' }, '\u201c' + rep.note + '\u201d') : null,
          h('div', { class: 'row between' },
            h('span', { class: 'caption' }, 'Reported ' + fmtDate(rep.at) + (q ? '' : ' · no longer in your bank')),
            h('div', { class: 'row', style: 'gap:6px' },
              h('button', { class: 'btn btn-ghost', style: 'height:32px;padding:0 10px', onclick: function () { openReport(rep.id); } }, 'Edit'),
              h('button', { class: 'btn btn-ghost', style: 'height:32px;padding:0 10px;color:var(--destructive-ink)', onclick: function () {
                delete reports[rep.id]; saveReports(); render(); toast('Report removed');
              } }, 'Remove'))));
      }));
  };

  // ---------------------------------------------------------------------------
  // Render, nav, keyboard
  // ---------------------------------------------------------------------------
  var NAV = [
    { screen: 'library', label: 'Library', icon: 'book' },
    { screen: 'setup', label: 'Play', icon: 'play' },
    { screen: 'stats', label: 'Stats', icon: 'chart' },
    { screen: 'settings', label: 'Settings', icon: 'sliders' }
  ];
  function render() {
    var app = document.getElementById('app'), nav = document.getElementById('nav');
    if (S.screen === 'round' && !S.run) S.screen = 'setup';
    var takeover = S.screen === 'round' || S.screen === 'review' || S.screen === 'loading';
    app.classList.toggle('takeover', takeover);
    app.replaceChildren(SCREENS[S.screen]());
    nav.hidden = takeover;
    var active = S.screen === 'results' ? 'setup' : S.screen === 'reports' ? 'settings' : S.screen;
    nav.replaceChildren.apply(nav, NAV.map(function (n) {
      return h('button', { type: 'button', 'aria-current': n.screen === active ? 'page' : null, 'aria-label': n.label,
        onclick: function () { go(n.screen); } }, icon(n.icon), h('span', { class: 'lbl' }, n.label));
    }));
  }
  function applyPrefs() {
    var root = document.documentElement;
    var dark = prefs.theme === 'dark' || (prefs.theme === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
    root.classList.toggle('dark', dark);
    root.style.colorScheme = dark ? 'dark' : 'light';
    root.dataset.reduceMotion = prefs.reduceMotion ? '1' : '0';
    var tc = document.querySelector('meta[name="theme-color"]');
    if (tc) tc.setAttribute('content', dark ? '#0a0a0a' : '#ffffff');
  }

  document.addEventListener('keydown', function (e) {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (document.querySelector('dialog[open]')) return; // the report sheet handles its own keys
    if (e.target.closest && e.target.closest('input, select, textarea')) return;
    if (S.screen === 'round' && S.run && S.run.mode === 'flashcards') {
      var fk = e.key;
      if ((fk === ' ' || fk === 'Enter') && !S.run.flipped) {
        if (e.target.tagName === 'BUTTON' && fk === ' ') return;
        e.preventDefault(); flip();
      } else if (fk === '1' || fk === 'ArrowLeft') { e.preventDefault(); gradeCard(false); }
      else if (fk === '2' || fk === 'ArrowRight') { e.preventDefault(); gradeCard(true); }
      else if (fk === 'Escape') exitRun();
      return;
    }
    if (S.screen === 'round' && S.run) {
      var c = current(), r = c.r, k = e.key;
      var idx = -1;
      if (/^[1-9]$/.test(k)) idx = Number(k) - 1;
      else if (/^[a-j]$/i.test(k)) idx = LETTERS.indexOf(k.toUpperCase());
      if (idx >= 0 && idx < c.qi.order.length && !r.revealed) { e.preventDefault(); pick(c.qi.order[idx]); return; }
      if (k === 'Enter' || k === ' ') {
        if (e.target.tagName === 'BUTTON' && k === ' ') return; // let the focused button act
        e.preventDefault();
        if (r.mode === 'timed') { if (r.idx === r.queue.length - 1) confirmFinish(); else next(); }
        else if (r.revealed) next(); else submit();
        return;
      }
      if (r.mode === 'timed' && k === 'ArrowRight') { next(); return; }
      if (r.mode === 'timed' && k === 'ArrowLeft') { prev(); return; }
      if (k === 'Escape') { exitRun(); }
    } else if (S.screen === 'review') {
      var n = runItems(S.results).length;
      if (e.key === 'ArrowRight' && S.reviewIdx < n - 1) { S.reviewIdx++; render(); }
      else if (e.key === 'ArrowLeft' && S.reviewIdx > 0) { S.reviewIdx--; render(); }
      else if (e.key === 'Escape') go('results');
    }
  });
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', function () { if (prefs.theme === 'system') applyPrefs(); });
  window.addEventListener('beforeunload', function (e) {
    if (S.run && S.run.mode === 'timed') { e.preventDefault(); e.returnValue = ''; }
  });

  // ---------------------------------------------------------------------------
  // PWA: offline cache, install button, update notice, open .json files
  // (service workers only run over http(s), so all of this is skipped on file://)
  // ---------------------------------------------------------------------------
  var installPrompt = null;
  var pwa = { offlineReady: false, standalone: matchMedia('(display-mode: standalone)').matches || navigator.standalone === true };
  function refreshSettings() { if (S.screen === 'settings' || S.screen === 'library') render(); }
  if ('serviceWorker' in navigator && /^https?:$/.test(location.protocol)) {
    var hadController = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.register('sw.js')
      .then(function () { return navigator.serviceWorker.ready; })
      .then(function () { pwa.offlineReady = true; refreshSettings(); })
      .catch(function () { /* offline copy is optional */ });
    navigator.serviceWorker.addEventListener('controllerchange', function () {
      if (hadController) toast('A new version is ready.', { label: 'Reload', run: function () {
        if (S.run && !confirm('Reloading ends the current run. Reload now?')) return;
        S.run = null; location.reload();
      } });
      hadController = true;
    });
  }
  window.addEventListener('beforeinstallprompt', function (e) { installPrompt = e; refreshSettings(); });
  window.addEventListener('appinstalled', function () { installPrompt = null; pwa.standalone = true; toast('Installed'); refreshSettings(); });

  applyPrefs();
  render();
  var bankReady = loadBank().then(function () {
    S.screen = bankSize() ? 'setup' : 'library';
    render();
  });
  // Installed app opened with .json files (Chrome/Edge file handling).
  if ('launchQueue' in window) {
    window.launchQueue.setConsumer(function (params) {
      if (!params.files || !params.files.length) return;
      bankReady
        .then(function () { return Promise.all(params.files.map(function (f) { return f.getFile(); })); })
        .then(function (list) { S.screen = 'library'; return importFiles(list); });
    });
  }
})();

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
    reports: 'rv-reports-v1', daily: 'rv-daily-v1', studied: 'rv-studied-v1', activity: 'rv-activity-v1'
  };
  function load(key, fallback) {
    try { var v = localStorage.getItem(key); return v ? JSON.parse(v) : fallback; } catch (e) { return fallback; }
  }
  function save(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); return true; } catch (e) { return false; }
  }

  var bank = {};                           // id -> normalized question (persisted in IndexedDB)
  var files = load(KEYS.files, []);        // [{ name, count, at }]
  // id -> { attempts, correct, last, lastOk, box, due, h, f }
  //   h: recent answers, oldest first, as a string of '1' (right) / '0' (wrong), at most HIST_MAX long
  //   f: 1 or 0, whether the very first answer was right (missing on records made before it existed)
  var progress = load(KEYS.progress, {});
  var activity = load(KEYS.activity, {});  // 'YYYY-MM-DD' -> [answers, correct]
  function saveActivity() { save(KEYS.activity, activity); }
  var meta = load(KEYS.meta, { suddenBest: 0 });
  var reports = load(KEYS.reports, {});                // id -> { id, reasons, note, at, updated, snapshot }
  var daily = Object.assign({ history: {}, today: null }, load(KEYS.daily, {})); // history: date -> { right, total }
  function saveReports() { save(KEYS.reports, reports); }
  function saveDaily() { save(KEYS.daily, daily); }
  var studied = load(KEYS.studied, {});                // id -> time marked as studied (Study mode)
  function saveStudied() { save(KEYS.studied, studied); }
  var prefs = Object.assign({ theme: 'dark', palette: '', reduceMotion: false, shuffle: true, examDate: '', passMark: 75, sound: true, haptics: true, skipReported: false }, load(KEYS.prefs, {}));
  // Colour palettes: their tokens live in styles.css under :root[data-palette="id"].
  var PALETTES = {
    blueberryCream: { name: "Blueberry Cream", dark: false, page: '#7E95F2', card: '#F6F7FF', accent: '#D04153' },
    mangoTeal: { name: "Mango & Teal", dark: false, page: '#FFC23D', card: '#FFF9EB', accent: '#0B6E6E' },
    dragonfruit: { name: "Dragonfruit", dark: false, page: '#D6246E', card: '#FFF4F8', accent: '#1F7A3A' },
    lavenderHaze: { name: "Lavender Haze", dark: false, page: '#E4DDF7', card: '#FFFFFF', accent: '#5B3FA0' },
    washi: { name: "Washi Paper", dark: false, page: '#EFE7D8', card: '#FBF8F1', accent: '#A6342A' },
    glacier: { name: "Glacier", dark: false, page: '#D5E6F2', card: '#FFFFFF', accent: '#1F55C8' },
    tomatoBasil: { name: "Tomato Basil", dark: false, page: '#2F6B45', card: '#F4FAF2', accent: '#D43D28' },
    midnightBloom: { name: "Midnight Bloom", dark: true, page: '#141024', card: '#221C38', accent: '#FF7AB8' },
    espresso: { name: "Espresso Crema", dark: true, page: '#1B1411', card: '#2A201B', accent: '#E9A867' },
    deepSea: { name: "Deep Sea", dark: true, page: '#071A22', card: '#0F2A35', accent: '#3FE0C5' },
    eclipse: { name: "Eclipse (OLED)", dark: true, page: '#000000', card: '#121212', accent: '#58C7FF' },
    clarity: { name: "Clarity", dark: false, page: '#FFFFFF', card: '#FFFFFF', accent: '#0040C0' }
  };
  if (prefs.palette && !PALETTES[prefs.palette]) prefs.palette = '';

  // Question bank: IndexedDB, with localStorage as a fallback ---------------
  var DB_NAME = 'offline-reviewer', DB_STORE = 'questions', IMG_STORE = 'images';
  var db = null;
  // Startup trouble shown on the loading screen: null, 'slow' or 'blocked'. `down` means the
  // saved bank couldn't be opened and this session runs without it.
  var dbState = { note: null, down: false, skip: null };
  function setLoadNote(kind) { dbState.note = kind; if (S.screen === 'loading') render(); }
  // Browsers can leave a file read or a database call waiting forever (a file moved or changed
  // after it was chosen, a stuck save). Everything that could hang goes through this.
  function withTimeout(p, ms, what) {
    var timer;
    return Promise.race([p, new Promise(function (_, reject) {
      timer = setTimeout(function () { var e = new Error(what + ' took too long'); e.name = 'TimeoutError'; reject(e); }, ms);
    })]).finally(function () { clearTimeout(timer); });
  }
  function openDB() {
    return new Promise(function (resolve, reject) {
      if (!window.indexedDB) { reject(new Error('IndexedDB unavailable')); return; }
      var req;
      try { req = indexedDB.open(DB_NAME, 2); } catch (e) { reject(e); return; }
      req.onupgradeneeded = function () {
        var d = req.result;
        if (!d.objectStoreNames.contains(DB_STORE)) d.createObjectStore(DB_STORE, { keyPath: 'id' });
        if (!d.objectStoreNames.contains(IMG_STORE)) d.createObjectStore(IMG_STORE, { keyPath: 'key' });
      };
      req.onsuccess = function () {
        var d = req.result;
        d.onversionchange = function () { d.close(); toast('Reviewer was updated in another tab. Reload this one.'); };
        resolve(d);
      };
      req.onerror = function () { reject(req.error); };
      // An older copy open in another tab holds the database: wait for it rather than open an empty bank.
      req.onblocked = function () { setLoadNote('blocked'); };
    });
  }
  function idbAll(store) {
    return withTimeout(new Promise(function (resolve, reject) {
      var r = db.transaction(store || DB_STORE, 'readonly').objectStore(store || DB_STORE).getAll();
      r.onsuccess = function () { resolve(r.result || []); };
      r.onerror = function () { reject(r.error); };
    }), 20000, 'Reading saved data');
  }
  function idbWrite(fn, store) {
    return withTimeout(new Promise(function (resolve, reject) {
      var tx = db.transaction(store || DB_STORE, 'readwrite');
      fn(tx.objectStore(store || DB_STORE));
      tx.oncomplete = function () { resolve(); };
      tx.onerror = function () { reject(tx.error); };
      tx.onabort = function () { reject(tx.error); };
    }), 60000, 'Saving');
  }
  async function loadBank() {
    var opening = openDB();
    var slow = setTimeout(function () { if (!dbState.note) setLoadNote('slow'); }, 5000);
    try {
      // Waits for the database, unless the person chooses to go on without it (loading screen).
      db = await Promise.race([opening, new Promise(function (resolve) { dbState.skip = function () { resolve(null); }; })]);
      if (!db) {
        dbState.down = true;
        opening.then(function (d) {
          d.close();
          toast('Your saved questions can be opened now.', { label: 'Reload', run: function () { location.reload(); } });
        }, function () {});
      }
    } catch (e) { db = null; }
    clearTimeout(slow);
    dbState.note = null; dbState.skip = null;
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
      try { (await idbAll(IMG_STORE)).forEach(function (r) { images[r.key] = r; }); } catch (e) { /* images are optional */ }
    } catch (e) {
      // The database opened but can't be read: run on what we have and say so in the Library.
      db = null; dbState.down = true; bank = legacy || {};
    }
    // Banks saved before difficulty names were merged (Average -> Medium, Difficult -> Hard).
    Object.keys(bank).forEach(function (id) { var q = bank[id]; if (q) q.difficulty = normDiff(q.difficulty); });
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(function () {});
  }
  // Resolves to '' when saved, or a short reason when not (never rejects).
  function persistItems(items) {
    save(KEYS.files, files);
    if (db) {
      return idbWrite(function (st) { items.forEach(function (q) { st.put(q); }); })
        .then(function () { return ''; }, function (e) { return (e && e.name) || 'error'; });
    }
    return Promise.resolve(save(KEYS.bank, bank) ? '' : 'too big for this browser’s small storage');
  }
  function persistRemove(ids) {
    save(KEYS.files, files);
    if (db) return idbWrite(function (st) { ids.forEach(function (id) { st.delete(id); }); }).catch(function () {});
    save(KEYS.bank, bank);
    return Promise.resolve();
  }
  function persistClear() {
    save(KEYS.files, files);
    try { localStorage.removeItem(KEYS.bank); } catch (e) { /* ignore */ }
    return db ? idbWrite(function (st) { st.clear(); }).catch(function () {}) : Promise.resolve();
  }

  // Images -------------------------------------------------------------------
  // A question refers to an image by web address, data: URI, or file name / relative path
  // ("xray-12.png", "images/xray-12.png"). Image files loaded in the Library (with the JSON, or as
  // a folder) are kept in IndexedDB under their lower-cased path, and found by full path, then by
  // the end of the path, then by file name. Web images are also saved there when their host allows.
  var images = {};      // key -> { key, name, blob, type, at }
  var imageUrls = {};   // key -> object URL (made on first use)
  var IMG_EXT = /\.(png|jpe?g|gif|webp|svg|avif|bmp|ico)$/i;
  function isImageFile(f) { return /^image\//.test(f.type || '') || IMG_EXT.test(f.name || ''); }
  function isRemote(src) { return /^https?:\/\//i.test(src); }
  function isData(src) { return /^data:image\//i.test(src); }
  // Only web, data: and plain relative references are allowed (no javascript:, file:, blob: …).
  function safeImageRef(src) {
    src = str(src);
    if (!src) return '';
    if (isRemote(src) || isData(src)) return src;
    if (/^[a-z][a-z0-9+.-]*:/i.test(src) && !/^[a-z]:[\\/]/i.test(src)) return '';
    return src;
  }
  function localKey(path) {
    var p = String(path).split(/[?#]/)[0].replace(/\\/g, '/');
    try { p = decodeURIComponent(p); } catch (e) { /* keep as written */ }
    return p.replace(/^[a-z]:\//i, '').replace(/^(\.\/|\/)+/, '').toLowerCase();
  }
  function baseName(p) { return p.slice(p.lastIndexOf('/') + 1); }
  function findImage(src) {
    if (images[src]) return images[src];
    if (isRemote(src) || isData(src)) return null;
    var k = localKey(src);
    if (images[k]) return images[k];
    var keys = Object.keys(images), tail = '/' + k, name = baseName(k), hit = null;
    for (var i = 0; i < keys.length; i++) {
      var key = keys[i];
      if (isRemote(key)) continue;
      if (key.slice(-tail.length) === tail) return images[key];
      if (!hit && baseName(key) === name) hit = images[key];
    }
    return hit;
  }
  // Returns a usable src, or '' when a local image hasn't been loaded.
  function imageSrc(src) {
    if (!src) return '';
    var rec = findImage(src);
    if (rec) {
      if (!imageUrls[rec.key]) imageUrls[rec.key] = URL.createObjectURL(rec.blob);
      return imageUrls[rec.key];
    }
    return isRemote(src) || isData(src) ? src : '';
  }
  function putImages(recs) {
    recs.forEach(function (r) {
      if (imageUrls[r.key]) { URL.revokeObjectURL(imageUrls[r.key]); delete imageUrls[r.key]; }
      images[r.key] = r;
    });
    mdCache.clear();
    // Resolves to '' when saved, or a short reason (they still show until the app is closed).
    if (!recs.length) return Promise.resolve('');
    if (!db) return Promise.resolve('no device storage');
    return idbWrite(function (st) { recs.forEach(function (r) { st.put(r); }); }, IMG_STORE)
      .then(function () { return ''; }, function (e) { return (e && e.name) || 'error'; });
  }
  var IMG_TYPES = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp',
    svg: 'image/svg+xml', avif: 'image/avif', bmp: 'image/bmp', ico: 'image/x-icon' };
  function imageType(name, type) {
    if (/^image\//.test(type || '')) return type;
    var m = IMG_EXT.exec(name || '');
    return m ? IMG_TYPES[m[1].toLowerCase()] : 'application/octet-stream';
  }
  function clearImages() {
    Object.keys(imageUrls).forEach(function (k) { URL.revokeObjectURL(imageUrls[k]); });
    images = {}; imageUrls = {}; mdCache.clear();
    return db ? idbWrite(function (st) { st.clear(); }, IMG_STORE).catch(function () {}) : Promise.resolve();
  }
  // Every image reference in a question: its own, its choices', and any in its rationales.
  var MD_IMG_REF = /!\[[^\]]*\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)|<img\b[^>]*?\bsrc\s*=\s*(["'])(.*?)\2/gi;
  function imageRefs(q) {
    var out = [];
    (q.images || []).forEach(function (im) { out.push(im.src); });
    q.choices.forEach(function (c) { if (c.image) out.push(c.image.src); });
    [q.rationale].concat(q.choices.map(function (c) { return c.why || ''; })).forEach(function (t) {
      if (!t) return;
      t.replace(MD_IMG_REF, function (_, a, q2, b) { var s = safeImageRef(a || b); if (s) out.push(s); return _; });
    });
    return out;
  }
  // Library summary: images loaded, local ones still missing, web ones not saved for offline.
  function imageStatus() {
    var missing = {}, online = {}, used = 0;
    bankList().forEach(function (q) {
      imageRefs(q).forEach(function (src) {
        used++;
        if (isData(src) || findImage(src)) return;
        if (isRemote(src)) online[src] = 1; else missing[localKey(src)] = (missing[localKey(src)] || 0) + 1;
      });
    });
    return { stored: Object.keys(images).length, used: used, missing: Object.keys(missing), online: Object.keys(online) };
  }
  // Save web images into the device store so they work offline. Hosts that don't allow it
  // (no CORS) keep working online only.
  var fetchingImages = false;
  async function saveWebImages(urls) {
    if (fetchingImages || !urls.length || !navigator.onLine) return;
    fetchingImages = true;
    var saved = 0, i = 0;
    async function worker() {
      while (i < urls.length) {
        var url = urls[i++];
        var ctl = window.AbortController ? new AbortController() : null;
        var timer = setTimeout(function () { if (ctl) ctl.abort(); }, 20000);
        try {
          var res = await withTimeout(fetch(url, { mode: 'cors', credentials: 'omit', signal: ctl ? ctl.signal : undefined }), 25000, 'Image download');
          if (!res.ok) continue;
          var blob = await withTimeout(res.blob(), 25000, 'Image download');
          var name = baseName(url.split(/[?#]/)[0]);
          if (!/^image\//.test(blob.type) && !IMG_EXT.test(name)) continue;
          var type = imageType(name, blob.type);
          if (blob.type !== type) blob = new Blob([blob], { type: type });
          if (await putImages([{ key: url, name: name, blob: blob, type: type, at: Date.now() }])) continue;
          saved++;
        } catch (e) { /* blocked, offline or too slow: stays online-only */ }
        finally { clearTimeout(timer); }
      }
    }
    try { await Promise.all([worker(), worker(), worker(), worker()]); }
    finally { fetchingImages = false; }
    if (saved) { toast('Saved ' + plural(saved, 'web image') + ' for offline use'); render(); }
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
    study: '<path d="M12 7v14"/><path d="M3 18a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h5a4 4 0 0 1 4 4 4 4 0 0 1 4-4h5a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1h-6a3 3 0 0 0-3 3 3 3 0 0 0-3-3z"/>',
    search: '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
    eye: '<path d="M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0"/><circle cx="12" cy="12" r="3"/>',
    eyeOff: '<path d="M10.733 5.076a10.744 10.744 0 0 1 11.205 6.575 1 1 0 0 1 0 .696 10.747 10.747 0 0 1-1.444 2.49"/><path d="M14.084 14.158a3 3 0 0 1-4.242-4.242"/><path d="M17.479 17.499a10.75 10.75 0 0 1-15.417-5.151 1 1 0 0 1 0-.696 10.75 10.75 0 0 1 4.446-5.143"/><path d="m2 2 20 20"/>',
    checkCircle: '<circle cx="12" cy="12" r="10"/><path d="m9 12 2 2 4-4"/>',
    circle: '<circle cx="12" cy="12" r="10"/>',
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
    down: '<path d="m6 9 6 6 6-6"/>',
    left: '<path d="m12 19-7-7 7-7"/><path d="M19 12H5"/>',
    bulb: '<path d="M15 14c.2-1 .7-1.7 1.5-2.5 1-.9 1.5-2.2 1.5-3.5A6 6 0 0 0 6 8c0 1 .2 2.2 1.5 3.5.7.7 1.3 1.5 1.5 2.5"/><path d="M9 18h6"/><path d="M10 22h4"/>',
    file: '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/>',
    image: '<rect width="18" height="18" x="3" y="3" rx="2" ry="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21"/>',
    trash: '<path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/>',
    layers: '<path d="m12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83Z"/><path d="m22 17.65-9.17 4.16a2 2 0 0 1-1.66 0L2 17.65"/><path d="m22 12.65-9.17 4.16a2 2 0 0 1-1.66 0L2 12.65"/>',
    share: '<circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><path d="m8.59 13.51 6.83 3.98"/><path d="m15.41 6.51-6.82 3.98"/>',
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
    warn: function () { tone(880, 0, 0.09, { gain: 0.28 }); tone(880, 0.16, 0.09, { gain: 0.28 }); },
    tick: function () { tone(1320, 0, 0.05, { gain: 0.2 }); },                                                          // low-clock tick
    tickFinal: function () { tone(1760, 0, 0.07, { type: 'triangle', gain: 0.26 }); }                                    // last 5 seconds
  };
  var HAPTICS = { correct: 12, wrong: [40, 50, 40], combo: [12, 40, 12, 40, 24], select: 6, flip: 10, pass: [20, 60, 20, 60, 60], done: 30, warn: [30, 80, 30], tick: 15, tickFinal: 25 };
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
  // Rationales: Markdown plus a safe subset of HTML, with LaTeX. Math is cut out first (so _ and *
  // inside it are left alone), the rest becomes HTML, and that HTML is rebuilt through an allowlist:
  // unknown tags are unwrapped, every attribute is dropped except a few checked ones, links must be
  // http(s) or mailto. Single line breaks stay line breaks; a blank line starts a new paragraph.
  var MD_ALLOWED = 'b strong i em u s del ins sub sup br p ul ol li code pre mark small kbd blockquote h1 h2 h3 h4 h5 h6 hr span div table thead tbody tr th td a img'.split(' ');
  var MD_DROP = { SCRIPT: 1, STYLE: 1, IFRAME: 1, OBJECT: 1, EMBED: 1, TEMPLATE: 1, SVG: 1, MATH: 1, NOSCRIPT: 1, TEXTAREA: 1, TITLE: 1, SELECT: 1, BUTTON: 1, FORM: 1, INPUT: 1 };
  var MD_TAG = new RegExp('<\\/?(?:' + MD_ALLOWED.join('|') + ')\\b(?:[^<>"\']|"[^"]*"|\'[^\']*\')*\\/?>', 'gi');
  var MD_BLOCK_HTML = /^<(?:p|div|ul|ol|table|blockquote|pre|h[1-6]|hr)\b/i;
  var MD_LIST = /^(\s*)([-*+•]|\d{1,3}[.)])\s+(.*)$/;
  var MD_HR = /^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/;
  var MD_HEAD = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
  var MD_TABLE_RULE = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;
  function escHtml(s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
  function mdInline(s) {
    var stash = [];
    function keep(html) { stash.push(html); return '' + (stash.length - 1) + ''; }
    s = s.replace(/(`+)([\s\S]*?[^`])\1(?!`)/g, function (_, t, code) { return keep('<code>' + escHtml(code.trim()) + '</code>'); });
    s = s.replace(/\\([\\`*_{}\[\]()#+\-.!|~<>=^])/g, function (_, c) { return keep(escHtml(c)); });
    s = s.replace(/!\[([^\]\n]*)\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g, function (_, alt, src) {
      return keep('<img src="' + escHtml(src) + '" alt="' + escHtml(alt) + '">');
    });
    s = s.replace(MD_TAG, function (tag) { return keep(tag); });
    s = s.replace(/</g, '&lt;').replace(/>/g, '&gt;');
    s = s.replace(/\[([^\]\n]+)\]\(\s*([^)\s]+)\s*\)/g, function (all, text, url) {
      return /^(https?:|mailto:)/i.test(url) ? keep('<a href="' + escHtml(url) + '">') + text + keep('</a>') : text;
    });
    s = s.replace(/\*\*(?=\S)([\s\S]*?\S)\*\*/g, '<strong>$1</strong>')
      .replace(/(^|[^\w])__(?=\S)([\s\S]*?\S)__(?!\w)/g, '$1<strong>$2</strong>')
      .replace(/(^|[^*\w])\*(?=[^\s*])([^*\n]*?[^\s*])\*(?!\*)/g, '$1<em>$2</em>')
      .replace(/(^|[^\w])_(?=[^\s_])([^_\n]*?[^\s_])_(?!\w)/g, '$1<em>$2</em>')
      .replace(/~~(?=\S)([\s\S]*?\S)~~/g, '<del>$1</del>')
      .replace(/==(?=\S)([\s\S]*?\S)==/g, '<mark>$1</mark>')
      .replace(/\n/g, '<br>');
    return s.replace(/(\d+)/g, function (_, k) { return stash[+k]; });
  }
  function mdBlocks(lines) {
    var out = [], i = 0, n = lines.length;
    function isStart(l, k) {
      return MD_HEAD.test(l) || MD_HR.test(l) || /^\s*>/.test(l) || /^\s*```/.test(l) || MD_LIST.test(l) ||
        (l.indexOf('|') !== -1 && k + 1 < n && lines[k + 1].indexOf('|') !== -1 && MD_TABLE_RULE.test(lines[k + 1]));
    }
    while (i < n) {
      var line = lines[i], m;
      if (!line.trim()) { i++; continue; }
      if (/^\s*```/.test(line)) {
        var code = []; i++;
        while (i < n && !/^\s*```/.test(lines[i])) code.push(lines[i++]);
        i++; out.push('<pre><code>' + escHtml(code.join('\n')) + '</code></pre>'); continue;
      }
      if ((m = MD_HEAD.exec(line))) { var lv = Math.min(6, m[1].length + 3); out.push('<h' + lv + '>' + mdInline(m[2]) + '</h' + lv + '>'); i++; continue; }
      if (MD_HR.test(line)) { out.push('<hr>'); i++; continue; }
      if (/^\s*>/.test(line)) {
        var quote = [];
        while (i < n && lines[i].trim() && /^\s*>/.test(lines[i])) quote.push(lines[i++].replace(/^\s*>\s?/, ''));
        out.push('<blockquote>' + mdBlocks(quote) + '</blockquote>'); continue;
      }
      if (MD_LIST.test(line)) { var list = mdList(lines, i); out.push(list.html); i = list.i; continue; }
      if (line.indexOf('|') !== -1 && i + 1 < n && lines[i + 1].indexOf('|') !== -1 && MD_TABLE_RULE.test(lines[i + 1])) {
        var t = mdTable(lines, i); out.push(t.html); i = t.i; continue;
      }
      var para = [];
      while (i < n && lines[i].trim() && !(para.length && isStart(lines[i], i))) para.push(lines[i++].trim());
      var text = para.join('\n');
      // A paragraph that opens with a block tag (<table>, <ul>…) is HTML as written; the sanitizer still applies.
      out.push(MD_BLOCK_HTML.test(text) ? text : '<p>' + mdInline(text) + '</p>');
    }
    return out.join('');
  }
  function mdList(lines, i) {
    var first = MD_LIST.exec(lines[i]), base = first[1].length, ordered = /\d/.test(first[2]);
    var items = [], n = lines.length;
    while (i < n) {
      var l = lines[i], m = MD_LIST.exec(l);
      if (!l.trim()) {
        var j = i + 1; while (j < n && !lines[j].trim()) j++;
        var mm = j < n && MD_LIST.exec(lines[j]);
        if (mm && mm[1].length >= base && /\d/.test(mm[2]) === ordered) { i = j; continue; }
        break;
      }
      if (m) {
        var ind = m[1].length;
        if (ind < base) break;
        if (ind >= base + 2 && items.length) { var sub = mdList(lines, i); items[items.length - 1].subs.push(sub.html); i = sub.i; continue; }
        if (/\d/.test(m[2]) !== ordered) break;
        items.push({ text: [m[3]], subs: [], num: parseInt(m[2], 10) }); i++; continue;
      }
      // An indented line continues the item; an unindented one ends the list.
      if (items.length && /^\s+\S/.test(l) && !MD_HEAD.test(l)) { items[items.length - 1].text.push(l.trim()); i++; continue; }
      break;
    }
    var start = ordered && items[0].num > 1 ? ' start="' + items[0].num + '"' : '';
    var tag = ordered ? 'ol' : 'ul';
    return { i: i, html: '<' + tag + start + '>' + items.map(function (it) {
      return '<li>' + mdInline(it.text.join('\n')) + it.subs.join('') + '</li>';
    }).join('') + '</' + tag + '>' };
  }
  function mdTable(lines, i) {
    function cells(l) { return l.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(function (c) { return c.trim(); }); }
    var head = cells(lines[i]), align = cells(lines[i + 1]).map(function (c) {
      return /^:-+:$/.test(c) ? 'center' : /-+:$/.test(c) ? 'right' : /^:-+/.test(c) ? 'left' : '';
    });
    function row(cs, tag) {
      return '<tr>' + head.map(function (_, k) {
        return '<' + tag + (align[k] ? ' align="' + align[k] + '"' : '') + '>' + mdInline(cs[k] || '') + '</' + tag + '>';
      }).join('') + '</tr>';
    }
    var body = []; i += 2;
    while (i < lines.length && lines[i].trim() && lines[i].indexOf('|') !== -1) body.push(row(cells(lines[i++]), 'td'));
    return { i: i, html: '<table><thead>' + row(head, 'th') + '</thead><tbody>' + body.join('') + '</tbody></table>' };
  }
  function mdSanitize(node, math) {
    Array.prototype.slice.call(node.childNodes).forEach(function (el) {
      if (el.nodeType === 3) {
        if (!/[]/.test(el.data)) return;
        var frag = document.createDocumentFragment();
        el.data.split(/([]\d+)/).forEach(function (part) {
          var mm = /^[](\d+)$/.exec(part);
          if (!mm) { if (part) frag.appendChild(document.createTextNode(part)); return; }
          var mt = math[+mm[1]], span = document.createElement('span');
          span.className = 'rl-math' + (mt.display ? ' rl-math-display' : '');
          try { span.innerHTML = renderTex(mt.tex, mt.display); } catch (e) { span.textContent = mt.tex; }
          frag.appendChild(span);
        });
        el.replaceWith(frag);
        return;
      }
      if (el.nodeType !== 1) { el.remove(); return; }
      var tag = el.tagName;
      if (MD_DROP[tag]) { el.remove(); return; }
      mdSanitize(el, math);
      if (MD_ALLOWED.indexOf(tag.toLowerCase()) === -1) { el.replaceWith.apply(el, Array.prototype.slice.call(el.childNodes)); return; }
      var imgRef = tag === 'IMG' ? safeImageRef(el.getAttribute('src') || '') : '';
      Array.prototype.slice.call(el.attributes).forEach(function (a) {
        var name = a.name.toLowerCase(), v = a.value.trim(), ok = false;
        if (tag === 'A' && name === 'href') ok = /^(https?:|mailto:)/i.test(v);
        else if (tag === 'OL' && name === 'start') ok = /^\d{1,4}$/.test(v);
        else if ((tag === 'TD' || tag === 'TH') && (name === 'colspan' || name === 'rowspan')) ok = /^\d{1,2}$/.test(v);
        else if ((tag === 'TD' || tag === 'TH') && name === 'align') ok = /^(left|center|right)$/i.test(v);
        else if (tag === 'IMG' && (name === 'alt' || name === 'width' && /^\d{1,4}$/.test(v))) ok = true;
        if (!ok) el.removeAttribute(a.name);
      });
      if (tag === 'IMG') {
        var ref = imgRef;
        var real = ref && imageSrc(ref);
        var isWeb = ref && (isRemote(ref) || isData(ref));
        if (!real) { el.replaceWith(imgMissing(ref || 'image', ref ? 'Image not loaded' : 'Image address not allowed')); return; }
        el.setAttribute('src', real); el.setAttribute('loading', 'lazy'); el.setAttribute('decoding', 'async');
        el.setAttribute('data-zoom', '1'); el.setAttribute('class', 'md-img');
        if (isWeb) el.setAttribute('data-ref', ref);
        return;
      }
      if (tag === 'A') {
        if (!el.hasAttribute('href')) { el.replaceWith.apply(el, Array.prototype.slice.call(el.childNodes)); return; }
        el.setAttribute('target', '_blank'); el.setAttribute('rel', 'noopener noreferrer');
      }
    });
  }
  var mdCache = new Map();
  function richBlock(s, cls) {
    s = s == null ? '' : String(s);
    var tpl = mdCache.get(s);
    if (!tpl) {
      var math = [], src = s;
      if (window.katex && /[$\\]/.test(s)) {
        src = splitMath(s).map(function (part) {
          if (part.text != null) return part.text;
          math.push(part);
          return (part.display ? '' : '') + (math.length - 1) + '';
        }).join('');
        // A display equation is its own block: drop a single line break right next to it.
        src = src.replace(/([^\n])[ \t]*\n[ \t]*(?=)/g, '$1').replace(/(\d+)[ \t]*\n(?![ \t]*\n)/g, '$1');
      }
      tpl = document.createElement('template');
      tpl.innerHTML = mdBlocks(src.replace(/\r\n?/g, '\n').split('\n'));
      mdSanitize(tpl.content, math);
      if (mdCache.size > 600) mdCache.clear();
      mdCache.set(s, tpl);
    }
    return h('div', { class: 'md' + (cls ? ' ' + cls : '') }, tpl.content.cloneNode(true));
  }
  // Images: spans only, so they can sit inside a choice <button>. A local image that hasn't been
  // loaded, or one that fails (offline web image), shows a labelled placeholder instead.
  function imgMissing(src, why) {
    var name = isRemote(src) ? src.replace(/^https?:\/\//i, '').split(/[?#]/)[0] : isData(src) ? 'embedded image' : src;
    return h('span', { class: 'img-missing', role: 'img', 'aria-label': why + ': ' + name },
      icon('image'), h('span', { class: 'grow' }, h('span', { class: 'img-missing-t' }, why), h('span', { class: 'img-missing-n mono' }, snippet(name, 60))));
  }
  function imgEl(im, opts) {
    opts = opts || {};
    var src = imageSrc(im.src);
    if (!src) return h('span', { class: 'q-img' + (opts.cls ? ' ' + opts.cls : '') }, imgMissing(im.src, 'Image not loaded'));
    var img = h('img', { src: src, alt: im.alt || '', loading: 'lazy', decoding: 'async', 'data-zoom': opts.zoom ? '1' : null,
      title: opts.zoom ? 'Tap to enlarge' : null });
    var wrap = h('span', { class: 'q-img' + (opts.cls ? ' ' + opts.cls : '') + (opts.zoom ? ' zoomable' : '') }, img);
    img.addEventListener('error', function () {
      wrap.replaceChildren(imgMissing(im.src, isRemote(im.src) && !navigator.onLine ? 'Image needs a connection' : 'Image couldn’t load'));
    });
    return wrap;
  }
  function imagesBlock(list, opts) {
    if (!list || !list.length) return null;
    return h('span', { class: 'q-images' }, list.map(function (im) { return imgEl(im, Object.assign({ zoom: true }, opts)); }));
  }
  function openLightbox(src, alt) {
    var dlg = h('dialog', { class: 'lightbox', 'aria-label': alt || 'Image' },
      h('img', { src: src, alt: alt || '' }),
      h('button', { type: 'button', class: 'btn btn-ghost btn-icon lightbox-x', 'aria-label': 'Close' }, icon('x')),
      alt ? h('p', { class: 'lightbox-cap' }, alt) : null);
    dlg.addEventListener('click', function () { dlg.close(); });
    dlg.addEventListener('close', function () { dlg.remove(); });
    document.body.appendChild(dlg);
    dlg.showModal();
  }
  // Tap any zoomable image (question images, rationale images) to see it full screen.
  document.addEventListener('click', function (e) {
    var img = e.target && e.target.closest && e.target.closest('img[data-zoom]');
    if (!img || img.closest('dialog.lightbox')) return;
    e.preventDefault(); e.stopPropagation();
    openLightbox(img.currentSrc || img.src, img.alt);
  }, true);
  // Rationale images come from a cached template, so their load errors are caught here.
  document.addEventListener('error', function (e) {
    var img = e.target;
    if (!img || img.tagName !== 'IMG' || !img.classList.contains('md-img')) return;
    var ref = img.getAttribute('data-ref') || '';
    img.replaceWith(imgMissing(ref || 'image', isRemote(ref) && !navigator.onLine ? 'Image needs a connection' : 'Image couldn’t load'));
  }, true);
  // The summary card shared by Practice, Review, Study and Flashcards: Bottom line (takeaway),
  // Why (rationale) and Remember this (pearl), with the strategy as a chip on the first heading.
  // Per-choice reasons are not here: each mode shows them under the choice they explain.
  // Sections without data are left out; with none at all the card is not drawn.
  function strategyText(s) {
    // "CJMM_STEP" shows as "CJMM step": known acronyms keep their capitals.
    var kind = s.kind ? s.kind.replace(/[_-]+/g, ' ').toLowerCase().replace(/^./, function (c) { return c.toUpperCase(); })
      .replace(/\b(cjmm|nclex|ngn|sata|abcs?|uap|lpn|rn)\b/gi, function (w) { return w.toUpperCase().replace(/S$/, 's'); }) : '';
    return [kind, s.label].filter(Boolean).join(' · ');
  }
  // One reference as "Author (Year). Title (ed.). Publisher. Chapter, p. Pages. Note", with the title
  // linked when there is a web address. Plain-string references are shown as written.
  // "11" → "11th ed.", "2" → "2nd ed."; any other text is shown as written.
  function editionText(e) {
    if (!/^\d+$/.test(e)) return e;
    var n = +e, suf = n % 100 >= 11 && n % 100 <= 13 ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' })[n % 10] || 'th';
    return n + suf + ' ed.';
  }
  function refNode(r) {
    if (typeof r === 'string') return document.createTextNode(r);
    var url = r.url && /^https?:\/\//i.test(r.url) ? r.url : '';
    var title = r.title ? (url ? h('a', { href: url, target: '_blank', rel: 'noopener noreferrer' }, r.title) : h('i', null, r.title))
      : url ? h('a', { href: url, target: '_blank', rel: 'noopener noreferrer' }, url) : null;
    var ed = r.edition ? ' (' + editionText(r.edition) + ')' : '';
    var head = [r.author, r.year ? '(' + r.year + ')' : ''].filter(Boolean).join(' ');
    var tail = [r.publisher, [r.chapter, r.pages ? 'p. ' + r.pages : ''].filter(Boolean).join(', '), r.note].filter(Boolean);
    return h('span', null, head ? head + '. ' : '', title, title ? ed + '.' : '', tail.length ? ' ' + tail.join('. ') + '.' : '');
  }
  function summaryCard(q, opts) {
    opts = opts || {};
    var secs = [];
    if (q.takeaway) secs.push(['Bottom line', null, richBlock(q.takeaway, 'sum-takeaway')]);
    if (q.rationale) secs.push(['Why', null, richBlock(q.rationale)]);
    if (q.pearl) secs.push(['Remember this', icon('bulb', 'sum-bulb'),
      h('aside', { class: 'sum-pearl', 'aria-label': 'Remember this' }, richBlock(q.pearl))]);
    if (q.references && q.references.length) secs.push(['Sources', null,
      h('ol', { class: 'sum-refs' }, q.references.map(function (r) { return h('li', null, refNode(r)); }))]);
    if (!secs.length) return null;
    return h('div', { class: 'sum' + (opts.flat ? ' flat' : ' why') + (opts.fresh ? ' fresh' : '') },
      secs.map(function (s, i) {
        return h('section', { class: 'sum-sec' },
          h('div', { class: 'sum-head' },
            h('h3', null, s[1], s[0]),
            i === 0 && q.strategy ? h('span', { class: 'sum-chip', title: 'Strategy' }, strategyText(q.strategy)) : null),
          s[2]);
      }));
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
  // Reads a chosen file. Rejects with name 'ReadError' when the file can't be read (moved,
  // renamed, deleted or changed after it was chosen), including when the read never finishes.
  var readStalled = 0; // after one read hangs, give the rest of the batch less time
  function readAs(file, how) {
    var p = new Promise(function (resolve, reject) {
      var r = new FileReader();
      r.onload = function () { resolve(r.result); };
      r.onerror = r.onabort = function () { reject(r.error || new Error('read failed')); };
      try { r[how](file); } catch (e) { reject(e); }
    });
    var ms = (Date.now() - readStalled < 60000 ? 4000 : 20000) + Math.round((file.size || 0) / 50000);
    return withTimeout(p, ms, 'Reading ' + file.name).then(function (v) { readStalled = 0; return v; }, function (e) {
      if (e && e.name === 'TimeoutError') readStalled = Date.now();
      var err = new Error(file.name + ' could not be read'); err.name = 'ReadError'; err.cause = e; throw err;
    });
  }
  function readFile(file) { return readAs(file, 'readAsText').then(String); }
  var READ_FAIL = ': could not be read. It was moved, renamed, deleted or changed after you chose it. Choose it again.';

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
  // 53-bit FNV-style string hash, base 36. Used for generated ids and content signatures.
  function hash(s) {
    var h1 = 0xdeadbeef, h2 = 0x41c6ce57;
    for (var i = 0; i < s.length; i++) {
      var c = s.charCodeAt(i);
      h1 = Math.imul(h1 ^ c, 2654435761); h2 = Math.imul(h2 ^ c, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
  }
  function firstOf(raw, keys) {
    for (var i = 0; i < keys.length; i++) if (raw[keys[i]] != null && raw[keys[i]] !== '') return raw[keys[i]];
    return null;
  }
  // Choices whose wording points at other choices by position, so shuffling would break them.
  var ORDER_WORDS = /\b(all|none|both|neither|either|any)\s+of\s+(the\s+)?(above|following|these|preceding|choices|options)\b/i;
  var ORDER_LETTERS = /\b(?:[Bb]oth|[Nn]either|[Ee]ither|[Oo]nly)\s+[A-H]\b|\b[A-H]\s*(?:,\s*[A-H]\s*)*,?\s*(?:and|or|AND|OR|&)\s*[A-H]\b/;
  function orderBound(text) { return ORDER_WORDS.test(text) || ORDER_LETTERS.test(text); }
  // { src, alt } from "url", { url|src|imageUrl|path, alt }, or null.
  function imageOf(v, alt) {
    if (v == null || v === '') return null;
    var src = typeof v === 'object' ? firstOf(v, ['src', 'url', 'imageUrl', 'path', 'href']) : v;
    src = safeImageRef(src);
    if (!src) return null;
    var a = str(typeof v === 'object' ? firstOf(v, ['alt', 'imageAlt', 'caption']) : null) || str(alt);
    return a ? { src: src, alt: a } : { src: src };
  }
  // Pulls <img src> tags and ![alt](src) out of plain text (stems and choices aren't formatted).
  function takeImages(text, into) {
    return String(text).replace(/<img\b[^>]*>/gi, function (tag) {
      var m = /\bsrc\s*=\s*(["'])(.*?)\1/i.exec(tag) || /\bsrc\s*=\s*([^\s>]+)/i.exec(tag);
      var a = /\balt\s*=\s*(["'])(.*?)\1/i.exec(tag);
      var im = m && imageOf(m[2] != null ? m[2] : m[1], a && a[2]);
      if (im) into.push(im);
      return '\u0007';
    }).replace(/!\[([^\]]*)\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g, function (_, a, src) {
      var im = imageOf(src, a);
      if (im) into.push(im);
      return '\u0007';
    }).replace(/[ \t]*\u0007+[ \t]*/g, ' ').trim();
  }
  var DIFF_ALIAS = { AVERAGE: 'MEDIUM', DIFFICULT: 'HARD' };
  function normDiff(d) {
    d = String(d || '').trim().toUpperCase() || 'UNRATED';
    return DIFF_ALIAS[d] || d;
  }
  // References: strings, or { title, author, year, edition, publisher, chapter, pages, url, note }.
  // Kept as plain strings and cleaned objects; anything else is dropped.
  var REF_KEYS = ['title', 'author', 'year', 'edition', 'publisher', 'chapter', 'pages', 'url', 'note'];
  function refList(v) {
    if (v == null || v === '') return [];
    return (Array.isArray(v) ? v : [v]).map(function (r) {
      if (typeof r === 'string' || typeof r === 'number') return str(r) || null;
      if (!r || typeof r !== 'object' || Array.isArray(r)) return null;
      var o = {}, any = false;
      REF_KEYS.forEach(function (k) {
        var val = k === 'author' ? firstOf(r, ['author', 'authors']) : k === 'pages' ? firstOf(r, ['pages', 'page'])
          : k === 'chapter' ? firstOf(r, ['chapter', 'section']) : r[k];
        if (Array.isArray(val)) val = val.map(str).filter(Boolean).join(', ');
        val = str(val);
        if (val) { o[k] = val; any = true; }
      });
      return any ? o : null;
    }).filter(Boolean);
  }
  function normalize(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { skip: 'Not a question object' };
    var qImages = [];
    [imageOf(raw.imageUrl, raw.imageAlt), imageOf(raw.image, raw.imageAlt)].forEach(function (im) { if (im) qImages.push(im); });
    (Array.isArray(raw.images) ? raw.images : []).forEach(function (v) { var im = imageOf(v); if (im) qImages.push(im); });
    var stem = takeImages(str(firstOf(raw, ['stem', 'question'])), qImages);
    qImages = qImages.filter(function (im, i, arr) { return arr.findIndex(function (x) { return x.src === im.src; }) === i; });
    if (!stem && qImages.length) stem = 'Refer to the image.';
    if (!stem) return { skip: 'Missing stem' };
    if (raw.ngnLayout != null) return { skip: 'Next-gen (NGN) layout not supported' };
    if (raw.itemType && String(raw.itemType).toUpperCase() !== 'MCQ') return { skip: 'Item type "' + raw.itemType + '" not supported' };

    // Choices: objects ({ id, text, rationale, correct }) or plain strings. Missing ids become A, B, C…
    // by position. Letters used in "answer" always count positions in the file as written.
    var rawChoices = Array.isArray(raw.choices) ? raw.choices : [];
    var choices = [], used = {}, byLetter = {}, flagged = [];
    rawChoices.forEach(function (c, i) {
      var o = typeof c === 'string' || typeof c === 'number' ? { text: c } : c;
      if (!o || typeof o !== 'object') return;
      var found = [];
      var text = takeImages(str(o.text), found);
      var image = imageOf(o.imageUrl, o.imageAlt) || imageOf(o.image, o.imageAlt) || found[0] || null;
      if (!text && !image) return;
      var cid = str(o.id) || str(o.label) || LETTERS[i] || String(i + 1);
      while (used[cid]) cid += '′';
      used[cid] = 1;
      var ch = { id: cid, text: text };
      if (image) ch.image = image;
      var why = str(firstOf(o, ['rationale', 'explanation', 'why']));
      if (why) ch.why = why;
      choices.push(ch);
      if (LETTERS[i]) byLetter[LETTERS[i]] = cid;
      if (o.correct === true || o.isCorrect === true) flagged.push(cid);
    });
    if (choices.length < 2) return { skip: 'Fewer than 2 choices' };

    // Correct answer, first source present wins: correctChoiceIds, correctChoiceId, answer, choice flags.
    // Each value may be a choice id, a letter (A, B…) or the exact choice text.
    function resolve(v) {
      var t = str(v);
      if (!t) return null;
      if (used[t]) return t;
      var L = t.toUpperCase().replace(/[.)]$/, '');
      if (/^[A-Z]$/.test(L) && byLetter[L]) return byLetter[L];
      var low = t.toLowerCase();
      for (var i = 0; i < choices.length; i++) if (choices[i].text.toLowerCase() === low) return choices[i].id;
      return null;
    }
    function tokens(v) {
      if (Array.isArray(v)) return v;
      var s = str(v);
      // "A, C" or "A C" or "A;C": several letters in one string.
      if (/^[A-Za-z][.)]?(\s*[,;\s]\s*[A-Za-z][.)]?)+$/.test(s)) return s.split(/[,;\s]+/).filter(Boolean);
      return [v];
    }
    var source = Array.isArray(raw.correctChoiceIds) && raw.correctChoiceIds.length ? raw.correctChoiceIds
      : raw.correctChoiceId != null && raw.correctChoiceId !== '' ? [raw.correctChoiceId]
      : firstOf(raw, ['answer', 'answers', 'correct', 'correctAnswer']);
    var correct = source != null ? tokens(source).map(resolve) : flagged;
    correct = correct.filter(function (cid, i, arr) { return cid && arr.indexOf(cid) === i; });
    if (!correct.length) return { skip: 'No valid correct answer' };

    var tags = Array.isArray(raw.tags) ? raw.tags.map(str).filter(Boolean) : (str(raw.tags) ? [str(raw.tags)] : []);
    // Keep the written order: explicit lockOrder / shuffleChoices wins, otherwise detect
    // "All of the above", "Both A and B" and the like.
    var lock = raw.lockOrder === true || raw.shuffleChoices === false ? true
      : raw.lockOrder === false || raw.shuffleChoices === true ? false
      : choices.some(function (c) { return orderBound(c.text); });
    // No id: derive one from the content, so importing the same file again updates instead of duplicating.
    var id = str(raw.id) || 'h-' + hash(stem + qImages.map(function (im) { return '\u0003' + im.src; }).join('') + '\u0001' +
      choices.map(function (c) { return c.text + (c.image ? '\u0003' + c.image.src : ''); }).join('\u0001'));
    var item = {
      id: id, stem: stem, choices: choices, correct: correct,
      sata: raw.isSata === true || correct.length > 1,
      rationale: str(firstOf(raw, ['rationale', 'explanation'])),
      subject: str(firstOf(raw, ['subjectName', 'subject'])) || 'Uncategorized',
      topic: str(firstOf(raw, ['topicName', 'topic'])) || tags[0] || 'General',
      difficulty: normDiff(str(raw.difficulty)),
      lastSeenAt: str(raw.lastSeenAt),
      images: qImages,
      lock: lock
    };
    // Optional extras for the reveal: a one-line bottom line, a memory pearl and a strategy chip.
    var takeaway = str(firstOf(raw, ['takeaway', 'bottomLine', 'bottom_line']));
    if (takeaway) item.takeaway = takeaway;
    var pearl = str(firstOf(raw, ['pearl', 'rememberThis', 'mnemonic']));
    if (pearl) item.pearl = pearl;
    var strat = raw.strategy;
    if (strat && typeof strat === 'object') {
      var sk = str(strat.kind), sl = str(strat.label);
      if (sk || sl) item.strategy = { kind: sk, label: sl };
    } else if (str(strat)) item.strategy = { kind: '', label: str(strat) };
    var refs = refList(firstOf(raw, ['references', 'sources', 'refs']));
    if (refs.length) item.references = refs;
    return { item: item };
  }
  // Two copies count as the same question if the stem or the set of choices still matches
  // (so a fixed typo, a new rationale or a changed key is an update, not a clash).
  function normText(s) { return String(s).toLowerCase().replace(/\s+/g, ' ').trim(); }
  function stemSig(q) { return normText(q.stem) + (q.images || []).map(function (im) { return '\u0003' + im.src; }).join(''); }
  function choiceSig(q) { return q.choices.map(function (c) { return normText(c.text) + (c.image ? '\u0003' + c.image.src : ''); }).sort().join('\u0001'); }
  function sameQuestion(a, b) { return stemSig(a) === stemSig(b) || choiceSig(a) === choiceSig(b); }
  function snippet(s, n) { s = String(s).replace(/\s+/g, ' ').trim(); return s.length > (n || 90) ? s.slice(0, (n || 90) - 1) + '…' : s; }
  // Imports run one after another, so a second drop waits for the first instead of mixing with it.
  var importQueue = Promise.resolve();
  function importFiles(fileList) {
    var run = importQueue.then(function () { return importNow(fileList); });
    importQueue = run.catch(function () {});
    return run;
  }
  async function importNow(fileList) {
    var report = { added: 0, updated: 0, unchanged: 0, skipped: 0, reasons: {}, errors: [],
      clashes: [], repeats: 0, lookalikes: [], images: 0, same: 0, gone: [] };
    var changed = [];
    var busy = setTimeout(function () { toast('Reading ' + plural(fileList.length, 'file') + '…'); }, 400);
    try {
      await importInto(fileList, report, changed);
    } catch (e) {
      report.errors.push('The import stopped early: ' + ((e && e.message) || e) + '. Whatever was read before that is kept.');
    } finally { clearTimeout(busy); }
    var saveFail = changed.length ? await persistItems(changed) : '';
    if (saveFail) report.errors.push('The questions could not be saved on this device (' + saveFail + '). They work until you close the app; load the files again next time.');
    S.lastImport = report;
    render();
    var total = report.added + report.updated + report.unchanged + report.same;
    var imgNote = report.images ? plural(report.images, 'image') : '';
    var problems = report.errors.length ? ' · ' + plural(report.errors.length, 'problem') + ', see Last import' : '';
    toast((!total ? (imgNote ? 'Added ' + imgNote : 'No questions loaded')
      : report.clashes.length ? 'Loaded ' + plural(total, 'question') + ' · ' + plural(report.clashes.length, 'id clash', 'id clashes') + (problems ? '' : ', see Last import')
      : 'Loaded ' + plural(total, 'question') + (imgNote ? ' and ' + imgNote : '')) + problems);
    // Save the web images these questions use, so they show offline too.
    var web = {};
    changed.forEach(function (q) { imageRefs(q).forEach(function (src) { if (isRemote(src) && !images[src]) web[src] = 1; }); });
    fileList.forEach(function (f) { (f.preload || []).forEach(function (src) { if (!images[src]) web[src] = 1; }); });
    saveWebImages(Object.keys(web));
    return report;
  }
  // Same question, same content (where it came from aside): nothing to save.
  function contentKey(q) { var o = Object.assign({}, q); delete o.source; return JSON.stringify(o); }
  async function importInto(fileList, report, changed) {
    // Image files first, so the questions that use them find them. Each is copied into memory
    // now: a file that's moved or changed later can't break the saved copy.
    var imgFiles = [], dataFiles = [];
    fileList.forEach(function (f) { (isImageFile(f) ? imgFiles : dataFiles).push(f); });
    var recs = [];
    for (var k = 0; k < imgFiles.length; k++) {
      var im = imgFiles[k];
      try {
        var type = imageType(im.name, im.type);
        var blob = new Blob([await readAs(im, 'readAsArrayBuffer')], { type: type });
        recs.push({ key: localKey(im.relPath || im.webkitRelativePath || im.name), name: im.name, blob: blob, type: type, at: Date.now() });
      } catch (e) { report.errors.push((im.relPath || im.webkitRelativePath || im.name) + READ_FAIL); }
    }
    if (recs.length) {
      var imgFail = await putImages(recs);
      if (imgFail) report.errors.push(plural(recs.length, 'image') + ' could not be saved on this device (' + imgFail + '). They show until you close the app.');
      report.images = recs.length;
    }
    fileList = dataFiles;
    var seen = {};
    // Lookalikes: same stem and same choices as a question already loaded under another id.
    var bySig = {};
    bankList().forEach(function (q) { bySig[stemSig(q) + '\u0002' + choiceSig(q)] = q.id; });
    for (var f = 0; f < fileList.length; f++) {
      var file = fileList[f];
      var data, text;
      try { text = await readFile(file); }
      catch (e) { report.errors.push(file.name + READ_FAIL); continue; }
      try { data = parseText(text); }
      catch (e) { report.errors.push(file.name + ': not valid JSON'); continue; }
      if (isSet(data)) { report.errors.push(file.name + ': this is a set file (a list of question files). Load it from its link in “From a link or pasted text” so its files can be fetched.'); continue; }
      var list = extractList(data), valid = 0, inFile = {};
      list.forEach(function (raw, pos) {
        var n = normalize(raw);
        if (n.skip) { report.skipped++; report.reasons[n.skip] = (report.reasons[n.skip] || 0) + 1; return; }
        valid++;
        var item = n.item, prev = bank[item.id];
        var base = raw && typeof raw.__base === 'string' ? raw.__base : file.baseUrl;
        if (base) rebaseItem(item, base);
        item.source = file.name;
        var where = file.name + ' #' + (pos + 1);
        if (seen[item.id]) report.repeats++;
        inFile[item.id] = 1;
        // Same id, different question: one of them is about to be lost.
        if (prev && !sameQuestion(prev, item)) {
          var keepNew = (item.lastSeenAt || '') >= (prev.lastSeenAt || '');
          report.clashes.push({ id: item.id, kept: keepNew ? where : (seen[item.id] || prev.source || 'earlier import'),
            lost: keepNew ? (seen[item.id] || prev.source || 'earlier import') : where,
            keptStem: snippet(keepNew ? item.stem : prev.stem), lostStem: snippet(keepNew ? prev.stem : item.stem) });
        }
        seen[item.id] = where;
        var sig = stemSig(item) + '\u0002' + choiceSig(item);
        if (bySig[sig] && bySig[sig] !== item.id && report.lookalikes.length < 50)
          report.lookalikes.push({ id: item.id, other: bySig[sig], where: where, stem: snippet(item.stem) });
        if (!prev) { bank[item.id] = item; changed.push(item); report.added++; }
        else if (contentKey(prev) === contentKey(item)) report.same++;
        else if ((item.lastSeenAt || '') >= (prev.lastSeenAt || '')) { bank[item.id] = item; changed.push(item); report.updated++; }
        else report.unchanged++;
        bySig[stemSig(bank[item.id]) + '\u0002' + choiceSig(bank[item.id])] = item.id;
      });
      // A linked file checked again: questions it no longer has are listed (kept until removed).
      if (file.srcUrl && valid) {
        var gone = bankList().filter(function (q) { return q.source === file.name && !inFile[q.id]; }).map(function (q) { return q.id; });
        if (gone.length) report.gone.push({ file: file.name, ids: gone });
      }
      // A linked file that now has nothing usable keeps its old record, so it's checked again later.
      if (file.srcUrl && !valid) { report.errors.push(file.name + ': no usable questions in it now. Nothing was changed.'); continue; }
      files = files.filter(function (x) { return x.name !== file.name; });
      var entry = file.srcUrl ? { name: file.name, count: valid, at: Date.now(), url: file.srcUrl, hash: hash(text), checked: Date.now() }
        : { name: file.name, count: valid, at: Date.now() };
      if (file.setTitle) entry.title = file.setTitle;
      if (file.partCount) entry.parts = file.partCount;
      files.unshift(entry);
    }
  }
  // Files dropped as a folder: walk it, keeping each file's path inside the folder.
  async function filesFromDrop(dt) {
    var items = dt.items ? Array.prototype.slice.call(dt.items) : [];
    var entries = items.map(function (it) { return it.webkitGetAsEntry ? it.webkitGetAsEntry() : null; }).filter(Boolean);
    if (!entries.length || !entries.some(function (e) { return e.isDirectory; })) return Array.prototype.slice.call(dt.files);
    var out = [];
    async function walk(entry, prefix) {
      if (entry.isFile) {
        var f = await withTimeout(new Promise(function (res, rej) { entry.file(res, rej); }), 10000, 'Opening a file').catch(function () { return null; });
        if (f && (isImageFile(f) || /\.(json|jsonl)$/i.test(f.name))) { f.relPath = prefix + f.name; out.push(f); }
        return;
      }
      if (!entry.isDirectory) return;
      var reader = entry.createReader(), batch;
      do {
        batch = await withTimeout(new Promise(function (res) { reader.readEntries(res, function () { res([]); }); }), 10000, 'Opening a folder')
          .catch(function () { return []; });
        for (var i = 0; i < batch.length; i++) await walk(batch[i], prefix + entry.name + '/');
      } while (batch.length);
    }
    for (var i = 0; i < entries.length; i++) await walk(entries[i], '');
    return out;
  }

  // Import from a link or pasted text ---------------------------------------------
  // A link is fetched in the browser, so the host must allow it (CORS). Share-page links from
  // common hosts are turned into their raw-file form first.
  var PASTE_HOSTS = /(^|\.)(pastebin\.com|hastebin\.com|toptal\.com|paste\.ee|rentry\.co|rentry\.org|dpaste\.org|dpaste\.com|controlc\.com|justpaste\.it)$/i;
  function rawUrl(input) {
    var u;
    try { u = new URL(str(input)); } catch (e) { return null; }
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    var host = u.hostname.replace(/^www\./i, '').toLowerCase(), p = u.pathname, m;
    // pastebin.com/AbCd1234 -> pastebin.com/raw/AbCd1234
    if (host === 'pastebin.com' && (m = /^\/([A-Za-z0-9]{4,})\/?$/.exec(p))) return 'https://pastebin.com/raw/' + m[1];
    // github.com/user/repo/blob/branch/path -> raw.githubusercontent.com/user/repo/branch/path
    if (host === 'github.com' && (m = /^\/([^/]+)\/([^/]+)\/(?:blob|raw)\/(.+)$/.exec(p))) return 'https://raw.githubusercontent.com/' + m[1] + '/' + m[2] + '/' + m[3];
    // gist.github.com/user/id -> its first file, raw
    if (host === 'gist.github.com' && (m = /^\/([^/]+)\/([0-9a-f]+)\/?$/i.exec(p))) return 'https://gist.githubusercontent.com/' + m[1] + '/' + m[2] + '/raw';
    if (host === 'rentry.co' || host === 'rentry.org') { if ((m = /^\/([^/]+)\/?$/.exec(p)) && m[1] !== 'raw') return 'https://' + host + '/' + m[1] + '/raw'; }
    if (host === 'dropbox.com' || host === 'dl.dropboxusercontent.com') { u.searchParams.set('dl', '1'); return u.href; }
    return u.href;
  }
  // Relative image paths in a linked file point next to that file ("images/a.png" in
  // https://host/sets/q.json -> https://host/sets/images/a.png). Not for paste sites, whose
  // addresses aren't folders: there they stay file names, matched to images loaded here.
  function rebaseRef(src, base) {
    if (!src || isRemote(src) || isData(src) || /^[a-z]:[\\/]/i.test(src) || /^[a-z][a-z0-9+.-]*:/i.test(src)) return src;
    try { var abs = new URL(src, base).href; return isRemote(abs) ? abs : src; } catch (e) { return src; }
  }
  function rebaseText(t, base) {
    if (!t) return t;
    return t.replace(/(!\[[^\]]*\]\(\s*<?)([^)\s>]+)/g, function (_, pre, src) { return pre + rebaseRef(src, base); })
      .replace(/(<img\b[^>]*?\bsrc\s*=\s*(["']))(.*?)\2/gi, function (_, pre, q, src) { return pre + rebaseRef(src, base) + q; });
  }
  function rebaseItem(item, base) {
    item.images = item.images.map(function (im) { return Object.assign({}, im, { src: rebaseRef(im.src, base) }); });
    item.choices.forEach(function (c) {
      if (c.image) c.image = Object.assign({}, c.image, { src: rebaseRef(c.image.src, base) });
      if (c.why) c.why = rebaseText(c.why, base);
    });
    item.rationale = rebaseText(item.rationale, base);
  }
  function linkName(url) {
    var s = url.replace(/^https?:\/\//i, '');
    try { s = decodeURIComponent(s); } catch (e) { /* keep */ }
    return s;
  }
  var MAX_FETCH = 30 * 1024 * 1024, MAX_PARTS = 50;
  function checkLink(url) {
    if (!url) throw new Error('That isn’t a web address. It should start with https://');
    if (/^http:/i.test(url) && location.protocol === 'https:') throw new Error('Use an https:// link. This app can’t open plain http:// addresses.');
    if (!navigator.onLine) throw new Error('You’re offline. Connect to the internet to load a link.');
  }
  // Downloads a raw link: { blob, finalUrl }. Throws an Error whose message is ready to show.
  async function fetchLink(url) {
    var ctl = window.AbortController ? new AbortController() : null;
    var timer = setTimeout(function () { if (ctl) ctl.abort(); }, 30000);
    var res, blob;
    try {
      try { res = await withTimeout(fetch(url, { mode: 'cors', credentials: 'omit', signal: ctl ? ctl.signal : undefined }), 32000, 'Loading the link'); }
      catch (e) {
        if (e && (e.name === 'TimeoutError' || e.name === 'AbortError')) throw new Error('The link took too long to answer. Try again.');
        if (/(^|\.)pastebin\.com$/i.test(new URL(url).hostname)) throw new Error('Pastebin doesn’t let apps read its pastes. Open the paste, copy all its text and paste it here instead, or put the file on a GitHub Gist or rentry.co.');
        throw new Error(new URL(url).hostname + ' doesn’t let apps read its files, or couldn’t be reached. Use a raw-file link (GitHub, a Gist, your own site) or copy the text and paste it here instead.');
      }
      if (!res.ok) throw new Error('The link answered “' + res.status + (res.statusText ? ' ' + res.statusText : '') + '”. Check that it’s right and public.');
      var len = +res.headers.get('content-length');
      if (len > MAX_FETCH) throw new Error('That file is too big (over 30 MB).');
      blob = await withTimeout(res.blob(), 60000, 'Downloading the link');
    } finally { clearTimeout(timer); }
    if (blob.size > MAX_FETCH) throw new Error('That file is too big (over 30 MB).');
    return { blob: blob, finalUrl: res.url || url };
  }
  function urlFileName(url) {
    var name = baseName(url.split(/[?#]/)[0]);
    try { name = decodeURIComponent(name); } catch (e) { /* keep */ }
    return name;
  }
  function isImageBlob(blob, url) { return /^image\//.test(blob.type) || IMG_EXT.test(urlFileName(url)); }
  async function blobText(blob) {
    var text = await blob.text();
    if (/^\s*</.test(text)) throw new Error('That link opened a web page, not a question file. Use the link to the raw .json file.');
    return text;
  }
  // Fetches a link and returns a File for importFiles: a question file, an image, or a set
  // (see setFile). Throws an Error whose message is ready to show.
  async function fetchAsFile(input) {
    var url = rawUrl(input);
    checkLink(url);
    var got = await fetchLink(url), blob = got.blob, finalUrl = got.finalUrl;
    if (isImageBlob(blob, finalUrl)) {
      var name = urlFileName(finalUrl);
      if (!IMG_EXT.test(name)) name = (name || 'image') + '.' + (blob.type.split('/')[1] || 'png').replace('jpeg', 'jpg').replace(/\+.*/, '');
      var img = new File([blob], name, { type: imageType(name, blob.type) });
      img.relPath = name; // matched by file name, like an image chosen from the device
      return img;
    }
    var text = await blobText(blob), data = null;
    try { data = parseText(text); } catch (e) { /* the importer reports it */ }
    if (isSet(data)) return setFile(data, url, finalUrl);
    var file = new File([text], linkName(url), { type: 'application/json' });
    file.srcUrl = url;
    if (!PASTE_HOSTS.test(new URL(finalUrl).hostname)) file.baseUrl = finalUrl;
    return file;
  }
  // A set: { "title", "files": [question files…], "images": [images to save for offline] }.
  // Entries are addresses, relative to the set file or full https:// links.
  function isSet(data) {
    return !!data && typeof data === 'object' && !Array.isArray(data) && Array.isArray(data.files) &&
      !Array.isArray(data.questions) && !Array.isArray(data.items) && !Array.isArray(data.data);
  }
  function setEntry(v) { return str(v && typeof v === 'object' ? firstOf(v, ['url', 'src', 'path', 'href', 'file']) : v); }
  // Fetches every file a set lists and returns them as one question file, so the set loads,
  // shares and updates as a whole. Each question remembers its own file's address (__base),
  // so relative images resolve next to the file that uses them. Any part failing fails the set
  // (a partial set would make an update look like questions were removed).
  async function setFile(set, srcUrl, base) {
    function resolve(entry) {
      var abs;
      if (isRemote(entry)) abs = entry;
      else if (base) { try { abs = new URL(entry, base).href; } catch (e) { abs = ''; } }
      else throw new Error('“' + entry + '” needs a full https:// address: a pasted set has no address of its own to start from.');
      abs = rawUrl(abs);
      if (!abs) throw new Error('“' + entry + '” isn’t a usable address.');
      return abs;
    }
    var entries = set.files.map(setEntry).filter(Boolean);
    if (!entries.length) throw new Error('That set file doesn’t list any files.');
    if (entries.length > MAX_PARTS) throw new Error('That set lists ' + entries.length + ' files; the most is ' + MAX_PARTS + '.');
    var preload = (Array.isArray(set.images) ? set.images : []).map(setEntry).filter(Boolean).map(resolve);
    var parts = [], questions = [], seen = {};
    for (var i = 0; i < entries.length; i++) {
      var url = resolve(entries[i]);
      if (seen[url]) continue;
      seen[url] = 1;
      if (IMG_EXT.test(urlFileName(url))) { preload.push(url); continue; }
      var label = urlFileName(url) || entries[i];
      try {
        checkLink(url);
        var got = await fetchLink(url);
        if (isImageBlob(got.blob, got.finalUrl)) { preload.push(url); continue; }
        var data;
        try { data = parseText(await blobText(got.blob)); } catch (e) { throw /JSON/.test(e.message) ? new Error('not valid JSON') : e; }
        if (isSet(data)) throw new Error('it’s a set file itself; sets can’t list other sets');
        var partBase = PASTE_HOSTS.test(new URL(got.finalUrl).hostname) ? '' : got.finalUrl;
        extractList(data).forEach(function (raw) {
          if (partBase && raw && typeof raw === 'object' && !Array.isArray(raw)) raw.__base = partBase;
          questions.push(raw);
        });
        parts.push(label);
      } catch (e) {
        throw new Error('The set’s file “' + label + '” couldn’t be loaded: ' + ((e && e.message) || 'error').replace(/^./, function (c) { return c.toLowerCase(); }));
      }
    }
    if (!parts.length) throw new Error('That set doesn’t list any question files.');
    var file = new File([JSON.stringify({ questions: questions, images: preload })],
      srcUrl ? linkName(srcUrl) : pastedFile('').name.replace(/^Pasted/, 'Pasted set'), { type: 'application/json' });
    if (srcUrl) file.srcUrl = srcUrl;
    file.setTitle = str(set.title);
    file.partCount = parts.length;
    file.preload = preload.filter(isRemote);
    return file;
  }
  function pastedFile(text) {
    var d = new Date();
    return new File([text], 'Pasted ' + d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) + ', ' +
      d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }), { type: 'application/json' });
  }
  // The Library box takes either a link or the questions themselves.
  async function importFromBox() {
    var text = str(S.paste.text);
    if (!text || S.paste.busy) return;
    S.paste.error = '';
    var isLink = /^https?:\/\/\S+$/i.test(text);
    var pasted;
    if (!isLink) {
      try { pasted = parseText(text); } catch (e) { S.paste.error = 'That isn’t valid JSON, or a link. Check that the whole text was copied.'; render(); return; }
      if (!isSet(pasted)) {
        S.paste.text = '';
        await importFiles([pastedFile(text)]);
        return;
      }
    }
    S.paste.busy = true; render();
    var file;
    try { file = pasted ? await setFile(pasted, null, null) : await fetchAsFile(text); }
    catch (e) { S.paste.error = (e && e.message) || 'The link couldn’t be loaded.'; }
    S.paste.busy = false;
    if (!file) { render(); return; }
    S.paste.text = '';
    await importFiles([file]);
  }

  // Share links -------------------------------------------------------------------
  // <app address>?import=<link to a .json or image>. Opening one fetches the file and asks
  // before importing anything; the address is cleaned up so a reload doesn't ask again.
  function shareLink(url) { return location.origin + location.pathname + '?import=' + encodeURIComponent(url); }
  function shareFileLink(f) {
    var link = shareLink(f.url), title = f.name.replace(/^.*\//, '') || 'Questions';
    if (navigator.share) {
      navigator.share({ title: title, text: 'Questions for Reviewer: ' + title, url: link }).catch(function (e) {
        if (e && e.name !== 'AbortError') copyLink(link);
      });
    } else copyLink(link);
  }
  function copyLink(link) {
    var done = function () { toast('Share link copied'); };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(link).then(done, function () { prompt('Copy this share link:', link); });
    } else prompt('Copy this share link:', link);
  }
  function takeShareParam() {
    var q = new URLSearchParams(location.search), url = q.get('import');
    if (url == null) return null;
    q.delete('import');
    var rest = q.toString();
    try { history.replaceState(null, '', location.pathname + (rest ? '?' + rest : '') + location.hash); } catch (e) { /* ignore */ }
    return str(url);
  }
  async function openShareLink(url) {
    var host = '';
    try { host = new URL(rawUrl(url) || url).hostname; } catch (e) { /* shown as the link itself */ }
    S.incoming = { url: url, host: host, busy: true };
    S.screen = 'library';
    render();
    try {
      var file = await fetchAsFile(url), inc = S.incoming;
      if (!inc || inc.url !== url) return; // dismissed meanwhile
      inc.file = file;
      inc.title = file.setTitle || ''; inc.parts = file.partCount || 0;
      if (isImageFile(file)) inc.images = 1;
      else {
        var list = extractList(parseText(await readFile(file)));
        inc.count = list.filter(function (raw) { return !normalize(raw).skip; }).length;
        inc.skipped = list.length - inc.count;
        if (!inc.count) inc.error = list.length ? 'None of the ' + plural(list.length, 'item') + ' in that file could be used as a question.' : 'That file has no questions in it.';
      }
    } catch (e) {
      if (S.incoming && S.incoming.url === url) S.incoming.error = /JSON/.test((e && e.message) || '') ? 'That link isn’t a question file (not valid JSON).' : ((e && e.message) || 'The link couldn’t be loaded.');
    }
    if (S.incoming && S.incoming.url === url) { S.incoming.busy = false; render(); }
  }
  function incomingCard() {
    var inc = S.incoming;
    if (!inc) return null;
    var dismiss = function () { S.incoming = null; render(); };
    var what = inc.busy ? 'Checking the link…' : inc.error ? 'This shared link couldn’t be loaded'
      : inc.images ? 'Add a shared image?' : 'Add ' + plural(inc.count, 'shared question') + '?';
    return h('div', { class: 'card stack incoming', role: 'region', 'aria-label': 'Shared link' },
      h('p', { class: 'eyebrow' }, 'Shared link'),
      h('h2', { class: 'section-title', style: 'margin:0' }, what),
      inc.title || inc.parts > 1 ? h('p', { class: 'small', style: 'margin:0;font-weight:600' },
        (inc.title ? '“' + inc.title + '”' : '') + (inc.title && inc.parts > 1 ? ' · ' : '') + (inc.parts > 1 ? 'a set of ' + inc.parts + ' files' : '')) : null,
      h('p', { class: 'small muted mono', style: 'margin:0;word-break:break-all' }, (inc.host ? 'From ' + inc.host + ': ' : 'Link: ') + snippet(linkName(inc.url), 140)),
      inc.error ? h('p', { class: 'small', role: 'alert', style: 'margin:0;color:var(--destructive-ink)' }, inc.error) : null,
      !inc.busy && !inc.error ? h('p', { class: 'caption', style: 'margin:0' },
        (inc.skipped ? plural(inc.skipped, 'item') + ' in it can’t be used and will be skipped. ' : '')
        + (inc.images ? 'It’s saved on this device for the questions that use it.' : 'Questions you already have are updated, and your progress is kept.')
        + ' Only add files from people you trust.') : null,
      h('div', { class: 'row wrap', style: 'gap:10px' },
        !inc.busy && !inc.error ? h('button', { type: 'button', class: 'btn btn-flame', onclick: function () {
          var file = inc.file;
          S.incoming = null;
          importFiles([file]);
        } }, icon('download'), inc.images ? 'Add image' : 'Add questions') : null,
        inc.error && !inc.busy && rawUrl(inc.url) ? h('button', { type: 'button', class: 'btn btn-outline', onclick: function () { openShareLink(inc.url); } }, 'Try again') : null,
        h('button', { type: 'button', class: 'btn btn-ghost', onclick: dismiss }, inc.busy || inc.error ? 'Dismiss' : 'Not now')));
  }

  // Updates for linked files ----------------------------------------------------
  // Each linked file keeps a fingerprint of its text. Checking fetches the link again and
  // imports only when the text changed. On open, linked files not checked for 12 hours are
  // checked in the background and only marked; nothing changes until "Update" is tapped.
  var checking = {};          // file name -> true while its check runs
  var checkErrors = {};       // file name -> last error (this session only)
  var UPDATE_EVERY = 12 * 3600000;
  function linkedFiles() { return files.filter(function (f) { return f.url; }); }
  function fileByName(name) { return files.filter(function (f) { return f.name === name; })[0]; }
  // Resolves to 'same', 'updated' (apply) / 'available' (only marked), or 'error'.
  async function checkFile(name, apply) {
    var f = fileByName(name);
    if (!f || !f.url || checking[name]) return 'busy';
    checking[name] = true; delete checkErrors[name];
    if (apply) render();
    try {
      var file = await fetchAsFile(f.url);
      if (isImageFile(file)) throw new Error('The link now points to an image, not a question file.');
      var text = await readFile(file);
      f = fileByName(name);
      if (!f) return 'busy'; // removed meanwhile
      f.checked = Date.now();
      if (f.hash === hash(text)) { delete f.update; save(KEYS.files, files); return 'same'; }
      if (!apply) { f.update = true; save(KEYS.files, files); return 'available'; }
      var report = await importFiles([file]);
      if (!report || !(report.added + report.updated + report.unchanged + report.same)) {
        throw new Error((report && report.errors[0]) || 'The new version has no usable questions. Nothing was changed.');
      }
      return 'updated';
    } catch (e) {
      checkErrors[name] = (e && e.message) || 'The link couldn’t be loaded.';
      return 'error';
    } finally {
      delete checking[name];
      if (apply) render();
    }
  }
  async function updateOne(name) {
    var r = await checkFile(name, true);
    if (r === 'same') toast('Already up to date');
    else if (r === 'error') toast('Couldn’t check ' + snippet(baseName(name), 40) + ', see Files');
  }
  async function updateAll() {
    var list = linkedFiles().map(function (f) { return f.name; }), res = { same: 0, updated: 0, error: 0 };
    if (!list.length) return;
    S.checkingAll = true; render();
    try {
      for (var i = 0; i < list.length; i++) {
        var r = await checkFile(list[i], true);
        if (res[r] != null) res[r]++;
      }
    } finally { S.checkingAll = false; render(); }
    // A single updated file already showed its own import message.
    if (res.updated && list.length === 1) return;
    var parts = [];
    if (res.updated) parts.push(plural(res.updated, 'file') + ' updated');
    if (res.same) parts.push(res.same + ' up to date');
    if (res.error) parts.push(plural(res.error, 'file') + ' couldn’t be checked');
    toast(parts.join(' · ') || 'Nothing to check');
  }
  async function backgroundCheck() {
    if (!navigator.onLine) return;
    var due = linkedFiles().filter(function (f) { return !f.update && Date.now() - (f.checked || f.at || 0) > UPDATE_EVERY; })
      .map(function (f) { return f.name; });
    var found = 0;
    for (var i = 0; i < due.length; i++) if (await checkFile(due[i], false) === 'available') found++;
    var waiting = linkedFiles().filter(function (f) { return f.update; }).length;
    if (found) {
      if (S.screen === 'library') render();
      if (S.run && S.screen !== 'library') return; // don't interrupt a session; the Library shows it
      toast(waiting === 1 ? 'A linked question file has an update' : waiting + ' linked question files have updates',
        { label: 'View', run: function () { go('library'); } });
    }
  }
  function removeGone(entry) {
    var ids = entry.ids.filter(function (id) { return bank[id]; });
    if (!ids.length) return;
    if (!confirm('Remove ' + plural(ids.length, 'question') + ' that ' + (ids.length === 1 ? 'is' : 'are') + ' no longer in ' + baseName(entry.file) + '? Your progress on them is kept.')) return;
    ids.forEach(function (id) { delete bank[id]; });
    var f = fileByName(entry.file);
    if (f) f.count = bankList().filter(function (q) { return q.source === entry.file; }).length;
    if (S.lastImport) S.lastImport.gone = S.lastImport.gone.filter(function (g) { return g !== entry; });
    persistRemove(ids).then(function () { render(); toast('Removed ' + plural(ids.length, 'question')); });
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
    if (!p.attempts) p.f = ok ? 1 : 0;
    p.h = (histOf(p) + (ok ? '1' : '0')).slice(-HIST_MAX);
    p.attempts++; if (ok) p.correct++;
    logActivity(ok);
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

  // Answer history, mastery and activity ------------------------------------
  var HIST_MAX = 20;
  // Recent answers, oldest first. Records saved before `h` existed get one rebuilt from their
  // totals: misses first, then hits, ending on the latest answer.
  function histOf(p) {
    if (!p || !p.attempts) return '';
    if (typeof p.h === 'string' && p.h) return p.h;
    var n = Math.min(p.attempts, HIST_MAX);
    var right = Math.max(0, Math.min(p.correct || 0, n)), miss = n - right;
    if (p.lastOk === false && miss) return '0'.repeat(miss - 1) + '1'.repeat(right) + '0';
    var s = '0'.repeat(miss) + '1'.repeat(right);
    if (p.lastOk === false) s = s.slice(0, -1) + '0';
    return s;
  }
  // Was the first answer right? true / false, or null when an old record can't tell.
  function firstTry(p) {
    if (!p || !p.attempts) return null;
    if (p.f === 1 || p.f === 0) return p.f === 1;
    if (p.correct === p.attempts) return true;
    if (!p.correct) return false;
    return null;
  }
  // Levels, lowest first. Index 0 = never answered.
  var LEVELS = [
    { key: 'new', label: 'New', role: null, desc: 'Not answered yet' },
    { key: 'struggling', label: 'Struggling', role: 'destructive', desc: 'Missed more often than not lately' },
    { key: 'learning', label: 'Learning', role: 'at-risk', desc: 'Getting there, not yet reliable' },
    { key: 'proficient', label: 'Proficient', role: 'summit', desc: 'Mostly right, 2+ answers, latest right' },
    { key: 'mastered', label: 'Mastered', role: 'success', desc: '85%+ recent, 3+ answers, latest right' }
  ];
  var MASTERED = 4;
  // Mastery looks at the last 8 answers, each worth 0.75 of the one after it, so recent answers
  // count most. It rises with repeated correct answers and drops again after a miss:
  //   right ×3 → Mastered · wrong, then right ×4 → Mastered · Mastered, then a miss → Learning
  function masteryOf(id) {
    var p = progress[id], hist = histOf(p);
    if (!hist) return { level: 0, score: 0, n: 0 };
    var recent = hist.slice(-8), w = 1, got = 0, tot = 0;
    for (var i = recent.length - 1; i >= 0; i--) { tot += w; if (recent[i] === '1') got += w; w *= 0.75; }
    var score = got / tot, n = p.attempts, lastOk = hist.charAt(hist.length - 1) === '1';
    var level = score >= 0.85 && n >= 3 && lastOk ? 4
      : score >= 0.7 && n >= 2 && lastOk ? 3
      : score >= 0.5 ? 2 : 1;
    return { level: level, score: Math.round(score * 100), n: n };
  }
  function logActivity(ok) {
    var k = dayKey(), d = activity[k] || (activity[k] = [0, 0]);
    d[0]++; if (ok) d[1]++;
    var keys = Object.keys(activity);
    if (keys.length > 400) keys.sort().slice(0, keys.length - 400).forEach(function (old) { delete activity[old]; });
    saveActivity();
  }
  // Consecutive days with at least one answer, ending today (or yesterday, if not yet today).
  function studyStreak() {
    var d = new Date();
    if (!activity[dayKey(d)]) d.setDate(d.getDate() - 1);
    var n = 0;
    while (activity[dayKey(d)]) { n++; d.setDate(d.getDate() - 1); }
    return n;
  }
  function activitySum(fromDaysAgo, toDaysAgo) {
    var a = 0, c = 0, d = new Date();
    for (var i = 0; i <= toDaysAgo; i++) {
      if (i >= fromDaysAgo) { var e = activity[dayKey(d)]; if (e) { a += e[0]; c += e[1]; } }
      d.setDate(d.getDate() - 1);
    }
    return { answers: a, correct: c };
  }

  // ---------------------------------------------------------------------------
  // App state
  // ---------------------------------------------------------------------------
  var S = {
    screen: 'loading',
    setup: Object.assign({ mode: 'practice', subjects: [], topics: [], difficulty: [], pool: 'all', studied: 'any', count: 20, secsPerItem: SECONDS_PER_ITEM }, load(KEYS.setup, {})),
    run: null, results: null, reviewIdx: 0, lastImport: null,
    paste: { text: '', error: '', busy: false },
    incoming: null // share link being confirmed: { url, host, busy, file, count, images, error }
  };
  // Older saves had a single `topic` string (from the dropdown).
  if (S.setup.topic && !S.setup.topics.length) S.setup.topics = [S.setup.topic];
  if (!Array.isArray(S.setup.topics)) S.setup.topics = [];
  delete S.setup.topic;
  if (S.setup.count !== 'all' && !(S.setup.count >= 1)) S.setup.count = 20;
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
      if (st.topics.length && st.topics.indexOf(q.topic) === -1) return false;
      if (st.difficulty.length && st.difficulty.indexOf(q.difficulty) === -1) return false;
      if (st.studied === 'studied' && !studied[q.id]) return false;
      if (st.studied === 'unstudied' && studied[q.id]) return false;
      if (ignorePool || st.pool === 'all') return true;
      var p = progress[q.id];
      if (st.pool === 'unseen') return !p || !p.attempts;
      if (st.pool === 'missed') return !!p && p.attempts > p.correct;
      if (st.pool === 'weak') return masteryOf(q.id).level < MASTERED;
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
      // Questions imported before lockOrder existed have no lock field: detect it now.
      var lock = q.lock != null ? q.lock : q.choices.some(function (ch) { return orderBound(ch.text); });
      return { id: q.id, order: prefs.shuffle && !lock ? shuffle(ids) : ids };
    });
    S.run = {
      mode: mode, queue: queue, idx: 0,
      picks: queue.map(function () { return []; }),
      graded: queue.map(function () { return null; }),
      revealed: false, fresh: false, flipped: false, streak: 0, best: 0, comboFresh: false,
      startAt: Date.now(), endAt: null,
      dailyDate: mode === 'daily' ? dayKey() : null,
      levelsBefore: queue.reduce(function (m, qi) { m[qi.id] = masteryOf(qi.id).level; return m; }, {}),
      secsPerItem: secsPerItem(),
      deadline: mode === 'timed' ? Date.now() + queue.length * secsPerItem() * 1000 : null
    };
    go('round');
    stopTicker();
    if (S.run.deadline) ticker = setInterval(tick, 250);
  }
  function secsPerItem() {
    var v = Math.round((Number(S.setup.secsPerItem) || SECONDS_PER_ITEM) / 15) * 15;
    return Math.max(30, Math.min(120, v));
  }
  // Low-clock beeps speed up as time runs out: every 15 s at most, down to once a second.
  function lowBeepGap(left) { return Math.max(1000, Math.min(15000, left / 8)); }
  function stopTicker() { if (ticker) { clearInterval(ticker); ticker = null; } }
  function tick() {
    var r = S.run;
    if (!r || S.screen !== 'round') { stopTicker(); return; }
    var now = Date.now(), left = r.deadline - now;
    var low = left < r.queue.length * r.secsPerItem * 1000 * 0.1;
    var el = document.getElementById('clock');
    if (el) {
      el.textContent = fmtClock(left);
      el.classList.toggle('low', low);
    }
    if (low && left > 0) {
      if (!r.warned) { r.warned = true; juice('warn'); r.nextBeep = now + lowBeepGap(left); }
      else if (now >= r.nextBeep) { juice(left <= 5000 ? 'tickFinal' : 'tick'); r.nextBeep = now + lowBeepGap(left); }
    }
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
  // Accuracy per group = correct answers / all answers, so every miss keeps counting even after
  // a later retry gets it right. `levels` counts questions at each mastery level (see LEVELS).
  function accuracyBy(keyFn, list) {
    var groups = {};
    (list || bankList()).forEach(function (q) {
      var k = keyFn(q);
      var g = groups[k] || (groups[k] = { name: k, total: 0, seen: 0, attempts: 0, correct: 0, levels: [0, 0, 0, 0, 0] });
      g.total++;
      var p = progress[q.id];
      if (p && p.attempts) { g.seen++; g.attempts += p.attempts; g.correct += Math.min(p.correct || 0, p.attempts); }
      g.levels[masteryOf(q.id).level]++;
    });
    return Object.keys(groups).sort().map(function (k) { var g = groups[k]; g.acc = pct(g.correct, g.attempts); return g; });
  }
  // One bar split by mastery level, New last (as unfilled track).
  function masteryBar(levels, opts) {
    opts = opts || {};
    var total = levels.reduce(function (a, b) { return a + b; }, 0);
    var order = [4, 3, 2, 1, 0];
    return h('div', { class: 'mbar' + (opts.size ? ' ' + opts.size : ''), role: 'img',
      'aria-label': order.filter(function (i) { return levels[i]; }).map(function (i) { return levels[i] + ' ' + LEVELS[i].label.toLowerCase(); }).join(', ') || 'No questions' },
      order.map(function (i) {
        if (!levels[i]) return null;
        return h('span', { class: 'mbar-seg', title: LEVELS[i].label + ': ' + levels[i] + ' (' + fmtPct(pct(levels[i], total)) + '%)',
          style: 'flex-grow:' + levels[i] + ';' + (LEVELS[i].role ? 'background:var(--' + LEVELS[i].role + ')' : 'background:var(--track)') });
      }));
  }

  // ---------------------------------------------------------------------------
  // Screens
  // ---------------------------------------------------------------------------
  var SCREENS = {};

  SCREENS.loading = function () {
    var note = dbState.note;
    var help = note === 'blocked'
      ? 'Another Reviewer tab or window is still open with an older version, and it is holding your saved questions. Close it (on a phone, close the app from the recent-apps list) and this continues by itself.'
      : note === 'slow'
      ? 'This is taking longer than usual. If it doesn’t finish, close every Reviewer tab or window (on a phone, close the app from the recent-apps list) and open it again.'
      : null;
    return h('section', { class: 'screen stack', style: 'align-items:center;text-align:center;margin-top:24vh' },
      h('p', { class: 'caption', style: 'margin:0' }, 'Opening your question bank…'),
      help ? h('p', { class: 'small muted', style: 'margin:0;max-width:420px' }, help) : null,
      help ? h('div', { class: 'row wrap', style: 'gap:10px;justify-content:center' },
        h('button', { type: 'button', class: 'btn btn-outline', onclick: function () { location.reload(); } }, 'Reload'),
        h('button', { type: 'button', class: 'btn btn-ghost', onclick: function () {
          if (dbState.skip && confirm('Open without your saved questions? Nothing you load now is kept after you close the app, unless the saved questions come back first.')) dbState.skip();
        } }, 'Open without saved questions')) : null);
  };
  function dbWarning() {
    if (!dbState.down) return null;
    return h('div', { class: 'card import-warn' },
      h('p', { class: 'small', style: 'margin:0;font-weight:700;color:var(--at-risk-ink)' }, 'Your saved questions couldn’t be opened'),
      h('p', { class: 'small', style: 'margin:0' }, 'They are not deleted. Close every Reviewer tab or window (on a phone, close the app from the recent-apps list), then open it again. Until then, files you load here are only kept in a small backup store.'),
      h('button', { type: 'button', class: 'btn btn-outline', style: 'align-self:flex-start;height:32px;font-size:13px', onclick: function () { location.reload(); } }, 'Reload'));
  }

  // Library ------------------------------------------------------------------
  SCREENS.library = function () {
    var input = h('input', { type: 'file', accept: '.json,.jsonl,application/json,image/*', multiple: true,
      onchange: function (e) {
        var list = Array.prototype.slice.call(e.target.files);
        e.target.value = ''; // so choosing the same file again (after editing it) still imports
        if (list.length) importFiles(list);
      } });
    var folderInput = h('input', { type: 'file', webkitdirectory: '', multiple: true, hidden: true,
      onchange: function (e) {
        var list = Array.prototype.slice.call(e.target.files).filter(function (f) { return isImageFile(f) || /\.(json|jsonl)$/i.test(f.name); });
        if (list.length) importFiles(list); else toast('No .json or image files in that folder');
        e.target.value = '';
      } });
    var zone = h('label', { class: 'dropzone' },
      input, icon('upload'),
      h('div', { class: 'title' }, 'Drop question files here'),
      h('div', { class: 'small muted' }, 'or tap to choose .json files and their images. Several at once, or a whole folder, is fine.'));
    zone.addEventListener('dragover', function (e) { e.preventDefault(); zone.classList.add('over'); });
    zone.addEventListener('dragleave', function () { zone.classList.remove('over'); });
    zone.addEventListener('drop', function (e) {
      e.preventDefault(); zone.classList.remove('over');
      filesFromDrop(e.dataTransfer).then(function (list) {
        if (list.length) importFiles(list); else toast('No .json or image files in what you dropped');
      }, function () { toast('Those files could not be opened. Try choosing them instead.'); });
    });
    var folderBtn = 'webkitdirectory' in folderInput ? h('button', { type: 'button', class: 'btn btn-outline', style: 'align-self:flex-start',
      onclick: function () { folderInput.click(); } }, icon('upload'), 'Choose a folder (questions + images)') : null;
    var pasteArea = h('textarea', { class: 'input paste-box', rows: 3, spellcheck: 'false', autocapitalize: 'off', autocomplete: 'off',
      placeholder: 'https://… link to a .json file or image, or paste the questions’ JSON here', value: S.paste.text,
      'aria-label': 'Link or pasted questions', disabled: S.paste.busy,
      oninput: function (e) { S.paste.text = e.target.value; },
      onkeydown: function (e) { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); importFromBox(); } } });
    var pasteCard = h('div', { class: 'card stack' },
      h('h2', { class: 'section-title' }, 'From a link or pasted text'),
      pasteArea,
      S.paste.error ? h('p', { class: 'small', role: 'alert', style: 'margin:0;color:var(--destructive-ink)' }, S.paste.error) : null,
      h('div', { class: 'row wrap', style: 'gap:10px;align-items:center' },
        h('button', { type: 'button', class: 'btn btn-outline', disabled: S.paste.busy, onclick: importFromBox },
          icon('upload'), S.paste.busy ? 'Loading…' : 'Load'),
        h('p', { class: 'caption', style: 'margin:0;flex:1 1 220px' },
          'Links work from hosts that let apps read them: GitHub files, Gists, rentry.co, your own site. Pastebin doesn’t, so paste its text instead. '
          + 'Images next to a linked .json (like images/x.png) load from the same place.')));
    var imgs = imageStatus();
    var imageCard = imgs.used || imgs.stored ? h('div', { class: 'card stack' },
      h('h2', { class: 'section-title' }, 'Images'),
      h('p', { class: 'small muted', style: 'margin:0' },
        plural(imgs.stored, 'image') + ' saved on this device' + (imgs.used ? ' · ' + plural(imgs.used, 'image reference') + ' in your questions' : '') + '.'),
      imgs.missing.length ? h('div', { class: 'import-warn' },
        h('p', { class: 'small', style: 'margin:0;font-weight:700;color:var(--at-risk-ink)' },
          plural(imgs.missing.length, 'image file is', 'image files are') + ' missing. Add them above (or the folder that holds them):'),
        h('ul', { class: 'small mono', style: 'margin:0;padding-left:18px' }, imgs.missing.slice(0, 15).map(function (m) { return h('li', null, m); })),
        imgs.missing.length > 15 ? h('p', { class: 'caption', style: 'margin:0' }, '…and ' + (imgs.missing.length - 15) + ' more.') : null) : null,
      imgs.online.length ? h('div', { class: 'row wrap', style: 'gap:10px' },
        h('p', { class: 'caption', style: 'margin:0;flex:1 1 220px' }, plural(imgs.online.length, 'web image') + ' will only show with a connection: '
          + 'the host didn’t allow saving a copy, or you were offline. Save the files and add them above to use them offline.'),
        h('button', { type: 'button', class: 'btn btn-ghost', style: 'height:32px;font-size:13px', disabled: fetchingImages,
          onclick: function () { saveWebImages(imgs.online).then(render); } }, 'Try again')) : null,
      imgs.stored ? h('button', { type: 'button', class: 'btn btn-ghost', style: 'align-self:flex-start;height:32px;font-size:13px', onclick: function () {
        if (!confirm('Remove all ' + imgs.stored + ' saved images from this device? Questions stay.')) return;
        clearImages().then(function () { render(); toast('Images removed'); });
      } }, icon('trash'), 'Remove saved images') : null) : null;

    var rep = S.lastImport, report = null;
    if (rep) {
      var reasons = Object.keys(rep.reasons);
      report = h('div', { class: 'card stack' },
        h('p', { class: 'eyebrow' }, 'Last import'),
        h('div', { class: 'row wrap', style: 'gap:16px' },
          h('div', null, h('span', { class: 'mono title' }, rep.added), h('span', { class: 'small muted' }, ' new')),
          h('div', null, h('span', { class: 'mono title' }, rep.updated), h('span', { class: 'small muted' }, ' updated')),
          rep.images ? h('div', null, h('span', { class: 'mono title' }, rep.images), h('span', { class: 'small muted' }, rep.images === 1 ? ' image' : ' images')) : null,
          rep.same ? h('div', null, h('span', { class: 'mono title' }, rep.same), h('span', { class: 'small muted' }, ' already up to date')) : null,
          rep.unchanged ? h('div', null, h('span', { class: 'mono title' }, rep.unchanged), h('span', { class: 'small muted' }, ' older copies ignored')) : null,
          h('div', null, h('span', { class: 'mono title', style: rep.skipped ? 'color:var(--at-risk-ink)' : null }, rep.skipped), h('span', { class: 'small muted' }, ' skipped'))),
        reasons.length ? h('ul', { class: 'small muted', style: 'margin:0;padding-left:18px' },
          reasons.map(function (r) { return h('li', null, r + ' (' + rep.reasons[r] + ')'); })) : null,
        rep.errors.length ? h('ul', { class: 'small', style: 'margin:0;padding-left:18px;color:var(--destructive-ink)' },
          rep.errors.map(function (e) { return h('li', null, e); })) : null,
        rep.clashes && rep.clashes.length ? h('div', { class: 'import-warn' },
          h('p', { class: 'small', style: 'margin:0;font-weight:700;color:var(--at-risk-ink)' },
            plural(rep.clashes.length, 'id was', 'ids were') + ' used for a different question. Only one copy of each is kept:'),
          h('ul', { class: 'small', style: 'margin:0;padding-left:18px' }, rep.clashes.slice(0, 20).map(function (c) {
            return h('li', null, h('span', { class: 'mono' }, c.id), ': kept “', c.keptStem, '” (', c.kept, '), dropped “', c.lostStem, '” (', c.lost, ')');
          })),
          rep.clashes.length > 20 ? h('p', { class: 'caption', style: 'margin:0' }, '…and ' + (rep.clashes.length - 20) + ' more.') : null,
          h('p', { class: 'caption', style: 'margin:0' }, 'Give each question its own id, or leave id out and one is made from the question text.')) : null,
        rep.lookalikes && rep.lookalikes.length ? h('div', { class: 'import-warn' },
          h('p', { class: 'small', style: 'margin:0;font-weight:700' },
            plural(rep.lookalikes.length, 'question looks', 'questions look') + ' like a copy of one already loaded under another id:'),
          h('ul', { class: 'small muted', style: 'margin:0;padding-left:18px' }, rep.lookalikes.slice(0, 20).map(function (c) {
            return h('li', null, '“', c.stem, '” (', c.where, '): ', h('span', { class: 'mono' }, c.id), ' = ', h('span', { class: 'mono' }, c.other));
          }))) : null,
        (rep.gone || []).map(function (g) {
          var left = g.ids.filter(function (id) { return bank[id]; });
          if (!left.length) return null;
          return h('div', { class: 'import-warn' },
            h('p', { class: 'small', style: 'margin:0;font-weight:700' },
              plural(left.length, 'question is', 'questions are') + ' no longer in ' + baseName(g.file) + '. You still have ' + (left.length === 1 ? 'it' : 'them') + ':'),
            h('ul', { class: 'small muted', style: 'margin:0;padding-left:18px' }, left.slice(0, 10).map(function (id) {
              return h('li', null, '“', snippet(bank[id].stem), '” ', h('span', { class: 'mono' }, id));
            })),
            left.length > 10 ? h('p', { class: 'caption', style: 'margin:0' }, '…and ' + (left.length - 10) + ' more.') : null,
            h('button', { type: 'button', class: 'btn btn-ghost', style: 'align-self:flex-start;height:32px;font-size:13px', onclick: function () { removeGone(g); } },
              icon('trash'), left.length === 1 ? 'Remove it' : 'Remove them'));
        }),
        rep.repeats ? h('p', { class: 'caption', style: 'margin:0' },
          plural(rep.repeats, 'question', 'questions') + ' appeared more than once in this import and counted once.') : null);
    }

    var n = bankSize();
    var subs = accuracyBy(function (q) { return q.subject; });
    return h('section', { class: 'screen' },
      header('Library', 'Your question bank', n
        ? plural(n, 'question') + ' across ' + plural(subs.length, 'subject') + '. Stored on this device only.'
        : 'Load exported question files to get started. Everything stays on this device.'),
      dbWarning(),
      incomingCard(),
      zone,
      folderBtn, folderInput,
      pasteCard,
      installBanner(),
      report,
      n ? h('button', { class: 'btn-play', onclick: function () { go('setup'); } }, 'Start reviewing', icon('right')) : null,
      files.length ? h('div', { class: 'card stack' },
        h('div', { class: 'row', style: 'gap:10px;align-items:center;justify-content:space-between' },
          h('h2', { class: 'section-title', style: 'margin:0' }, 'Files'),
          linkedFiles().length ? h('button', { type: 'button', class: 'btn btn-ghost', style: 'height:32px;font-size:13px',
            disabled: S.checkingAll || !navigator.onLine, title: navigator.onLine ? null : 'Needs a connection', onclick: updateAll },
            icon('rotate'), S.checkingAll ? 'Checking…' : linkedFiles().length === 1 ? 'Check for updates' : 'Check all for updates') : null),
        h('div', { class: 'list' }, files.map(function (f) {
          var busy = !!checking[f.name], err = checkErrors[f.name];
          return h('div', { class: 'list-item' },
            h('div', { class: 'file-icon' }, icon('file')),
            h('div', { class: 'grow', style: 'min-width:0' },
              h('div', { style: 'font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap', title: f.url || null }, f.title || f.name),
              f.title ? h('div', { class: 'caption mono', style: 'overflow:hidden;text-overflow:ellipsis;white-space:nowrap' }, f.name) : null,
              h('div', { class: 'caption' }, plural(f.count, 'question') + (f.parts ? ' in ' + plural(f.parts, 'file') : '') + ' · loaded ' + fmtDate(f.at)
                + (f.url && f.checked && fmtDate(f.checked) !== fmtDate(f.at) ? ' · checked ' + fmtDate(f.checked) : '')),
              busy ? h('div', { class: 'caption' }, 'Checking for updates…')
                : err ? h('div', { class: 'caption', style: 'color:var(--destructive-ink)' }, err)
                : f.update ? h('div', { class: 'caption', style: 'color:var(--flame-ink);font-weight:700' }, 'Update available') : null),
            f.url && f.update && !busy ? h('button', { type: 'button', class: 'btn btn-flame', style: 'height:32px;font-size:13px;flex:none;padding:0 12px',
              onclick: function () { updateOne(f.name); } }, 'Update') : null,
            f.url && !f.update ? h('button', { type: 'button', class: 'btn btn-ghost btn-icon', style: 'height:32px;width:32px;flex:none',
              disabled: busy || S.checkingAll, 'aria-label': 'Check ' + f.name + ' for updates', title: 'Check for updates',
              onclick: function () { updateOne(f.name); } }, icon('rotate')) : null,
            f.url ? h('button', { type: 'button', class: 'btn btn-ghost btn-icon', style: 'height:32px;width:32px;flex:none',
              'aria-label': 'Share ' + f.name, title: 'Share a link that adds this file', onclick: function () { shareFileLink(f); } },
              icon('share')) : null);
        }))) : null,
      n ? h('div', { class: 'card stack' },
        h('h2', { class: 'section-title' }, 'Subjects'),
        subs.map(function (g) {
          return h('div', { class: 'bar-row' },
            h('span', { class: 'name' }, g.name),
            h('span', { class: 'caption mono' }, g.seen ? fmtPct(g.acc) + '% · ' + g.total : g.total + ' items'),
            bar(g.seen ? g.acc : 0, { size: 'thin', role: 'success', animate: false }));
        })) : null,
      imageCard,
      n ? h('button', { class: 'btn btn-danger', style: 'align-self:flex-start', onclick: function () {
        if (!confirm('Remove all ' + n + ' questions' + (imgs.stored ? ' and ' + plural(imgs.stored, 'saved image') : '') + ' from this device? Your progress is kept.')) return;
        bank = {}; files = []; S.lastImport = null; persistClear(); clearImages(); render(); toast('Question bank cleared');
      } }, icon('trash'), 'Remove all questions') : null);
  };

  // Setup --------------------------------------------------------------------
  SCREENS.setup = function () {
    if (!bankSize()) return emptyState();
    var st = S.setup, mode = MODES[st.mode];
    var allSubs = subjects();
    st.subjects = st.subjects.filter(function (s) { return allSubs.some(function (x) { return x.name === s; }); });
    var topicSource = bankList().filter(function (q) { return !st.subjects.length || st.subjects.indexOf(q.subject) !== -1; });
    var topicCounts = {};
    topicSource.forEach(function (q) { topicCounts[q.topic] = (topicCounts[q.topic] || 0) + 1; });
    var topics = Object.keys(topicCounts).sort();
    // Topics outside the chosen subjects drop out of the selection.
    var keptTopics = st.topics.filter(function (t) { return topicCounts[t]; });
    if (keptTopics.length !== st.topics.length) { st.topics = keptTopics; saveSetup(); }
    // Difficulty counts follow the chosen subjects and topics, like in Study.
    var diffCounts = {};
    topicSource.forEach(function (q) {
      if (st.topics.length && st.topics.indexOf(q.topic) === -1) return;
      diffCounts[q.difficulty] = (diffCounts[q.difficulty] || 0) + 1;
    });
    var diffs = sortDiffs(Object.keys(diffCounts));
    var keptDiffs = st.difficulty.map(normDiff).filter(function (d, i, a) { return diffCounts[d] && a.indexOf(d) === i; });
    if (keptDiffs.join() !== st.difficulty.join()) { st.difficulty = keptDiffs; saveSetup(); }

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

    function summaryFor(count) {
      if (st.mode === 'daily') return dailyDone ? 'New set in ' + untilNext : plural(count, 'question') + ' · one attempt today';
      if (!pool.length) return st.mode === 'mistakes' ? 'Nothing due. Missed items show up here.' : 'No questions match these filters.';
      if (st.mode === 'timed') return plural(count, 'item') + ' · ' + fmtDuration(count * secsPerItem()) + ' · pass mark ' + prefs.passMark + '%';
      if (st.mode === 'sudden') return plural(count, 'question') + ' in the pool' + (meta.suddenBest ? ' · best run ' + meta.suddenBest : '');
      if (st.mode === 'flashcards') return plural(count, 'card') + (count < pool.length ? ' of ' + pool.length + ' matching' : '');
      return plural(count, 'question') + (count < pool.length ? ' of ' + pool.length + ' matching' : '');
    }
    var summaryEl = h('p', { class: 'mono small muted', style: 'margin:0;text-align:center' }, summaryFor(count));

    // Topics: toggle chips like Subjects. With many topics, a search box filters the chips in place.
    function topicField() {
      if (topics.length < 2) return null;
      var box = h('div', { class: 'chips' + (topics.length > 12 ? ' chips-scroll' : '') },
        h('button', { type: 'button', class: 'chip', 'aria-pressed': String(!st.topics.length), onclick: function () { set('topics', []); } }, 'All'),
        topics.map(function (t) {
          return h('button', { type: 'button', class: 'chip', 'data-name': t.toLowerCase(), 'aria-pressed': String(st.topics.indexOf(t) !== -1),
            onclick: function () { toggleIn('topics', t); } }, t, h('span', { class: 'mono', style: 'opacity:.6' }, topicCounts[t]));
        }));
      var search = topics.length > 12 ? h('input', { class: 'input input-sm', type: 'search', placeholder: 'Find a topic', 'aria-label': 'Find a topic',
        oninput: function (e) {
          var q = e.target.value.trim().toLowerCase();
          box.querySelectorAll('[data-name]').forEach(function (b) { b.hidden = !!q && b.dataset.name.indexOf(q) === -1; });
        } }) : null;
      return h('div', { class: 'field' },
        h('div', { class: 'row between' },
          h('span', { class: 'field-label' }, 'Topics'),
          st.topics.length ? h('span', { class: 'caption' }, st.topics.length + ' of ' + topics.length + ' selected') : null),
        search, box);
    }

    // How many: slider and number box, both capped at the matching pool. Max means "All".
    function countField() {
      var cap = pool.length;
      if (!cap) return null;
      var presets = [10, 20, 50, 100].filter(function (v) { return v < cap; }).concat(['all']);
      var presetBtns = [];
      var slider = h('input', { type: 'range', class: 'range', min: 1, max: cap, step: 1, value: count, 'aria-label': 'Number of questions',
        disabled: cap === 1, oninput: function (e) { apply(+e.target.value, true); } });
      var num = h('input', { type: 'number', class: 'input input-num', min: 1, max: cap, step: 1, value: count, inputmode: 'numeric', 'aria-label': 'Number of questions',
        oninput: function (e) { var v = parseInt(e.target.value, 10); if (v >= 1) apply(Math.min(v, cap), false); },
        onchange: function () { apply(clamp(parseInt(num.value, 10)), true); },
        onkeydown: function (e) { if (e.key === 'Enter') num.blur(); } });
      function clamp(v) { return isNaN(v) ? plannedCount(cap) : Math.max(1, Math.min(cap, v)); }
      function fill() { slider.style.setProperty('--fill', (cap > 1 ? (slider.value - 1) / (cap - 1) * 100 : 100) + '%'); }
      function apply(n, writeBox) {
        st.count = n >= cap ? 'all' : n;
        saveSetup();
        slider.value = n; fill();
        if (writeBox) num.value = n;
        presetBtns.forEach(function (b) { b.setAttribute('aria-pressed', String(b._v === st.count)); });
        summaryEl.textContent = summaryFor(n);
      }
      presets.forEach(function (v) {
        var b = h('button', { type: 'button', class: 'chip', 'aria-pressed': String(v === (count >= cap ? 'all' : st.count)),
          onclick: function () { apply(v === 'all' ? cap : v, true); } }, v === 'all' ? 'All ' + cap : String(v));
        b._v = v; presetBtns.push(b);
      });
      fill();
      return h('div', { class: 'field' },
        h('span', { class: 'field-label' }, 'How many'),
        h('div', { class: 'count-row' }, slider, h('div', { class: 'count-box' }, num, h('span', { class: 'caption' }, 'of ' + cap))),
        h('div', { class: 'chips' }, presetBtns));
    }

    // Time per item (Timed set): 30-120 s in 15 s steps. Updates in place so dragging isn't interrupted.
    function timeField() {
      var MIN = 30, MAX = 120, STEP = 15;
      var cur = secsPerItem();
      var readout = h('span', { class: 'mono' }, cur + 's');
      var slider = h('input', { type: 'range', class: 'range', min: MIN, max: MAX, step: STEP, value: cur, 'aria-label': 'Time per item in seconds',
        oninput: function (e) { apply(+e.target.value); } });
      function fill() { slider.style.setProperty('--fill', (slider.value - MIN) / (MAX - MIN) * 100 + '%'); }
      function apply(v) {
        st.secsPerItem = v; saveSetup(); fill();
        readout.textContent = v + 's';
        var hint = document.getElementById('timed-hint');
        if (hint) hint.textContent = v + 's / item';
        summaryEl.textContent = summaryFor(plannedCount(pool.length));
      }
      fill();
      return h('div', { class: 'field' },
        h('div', { class: 'row between' }, h('span', { class: 'field-label' }, 'Time per item'), readout),
        h('div', { class: 'count-row' }, slider));
    }

    return h('section', { class: 'screen' },
      header('New run', 'Pick a mode'),
      h('div', { class: 'tiles' }, Object.keys(MODES).map(function (key) {
        var m = MODES[key];
        return h('button', { type: 'button', class: 'tile', style: roleStyle(m.role), 'aria-pressed': String(st.mode === key),
          onclick: function () { set('mode', key); } },
          h('span', { class: 'tile-icon' }, icon(m.icon)),
          key === 'mistakes' && dueAll ? h('span', { class: 'tile-badge', title: dueAll + ' due' }, dueAll) : null,
          h('span', null, h('div', { class: 'tile-label' }, m.label), h('div', { class: 'tile-hint', id: key === 'timed' ? 'timed-hint' : null }, key === 'daily' ? dailyHint() : key === 'timed' ? secsPerItem() + 's / item' : m.hint)));
      })),
      h('p', { class: 'small muted', style: 'margin:-6px 0 0' }, mode.desc),

      st.mode === 'daily' ? dailyCard() : h('div', { class: 'card stack pad-lg' },
        h('div', { class: 'field' },
          h('span', { class: 'field-label' }, 'Subjects'),
          h('div', { class: 'chips' },
            h('button', { type: 'button', class: 'chip', 'aria-pressed': String(!st.subjects.length), onclick: function () { set('subjects', []); } }, 'All'),
            allSubs.map(function (s) {
              return h('button', { type: 'button', class: 'chip', 'aria-pressed': String(st.subjects.indexOf(s.name) !== -1),
                onclick: function () { toggleIn('subjects', s.name); } }, s.name, h('span', { class: 'mono', style: 'opacity:.6' }, s.count));
            }))),
        topicField(),
        diffs.length > 1 ? h('div', { class: 'field' },
          h('span', { class: 'field-label' }, 'Difficulty'),
          h('div', { class: 'chips' }, diffs.map(function (d) {
            return h('button', { type: 'button', class: 'chip', 'aria-pressed': String(st.difficulty.indexOf(d) !== -1),
              onclick: function () { toggleIn('difficulty', d); } }, titleCase(d), h('span', { class: 'mono', style: 'opacity:.6' }, diffCounts[d]));
          }))) : null,
        st.mode !== 'mistakes' ? h('div', { class: 'field' },
          h('span', { class: 'field-label' }, 'Questions'),
          seg([{ value: 'all', label: 'All' }, { value: 'unseen', label: 'Unseen' }, { value: 'missed', label: 'Missed before' }, { value: 'weak', label: 'Not mastered' }],
            st.pool, function (v) { set('pool', v); }, 'Question pool')) : null,
        h('div', { class: 'field' },
          h('div', { class: 'row between' }, h('span', { class: 'field-label' }, 'Studied'),
            h('span', { class: 'caption' }, plural(Object.keys(studied).filter(function (id) { return bank[id]; }).length, 'question') + ' marked in Study')),
          seg([{ value: 'any', label: 'Any' }, { value: 'studied', label: 'Studied' }, { value: 'unstudied', label: 'Not studied' }],
            st.studied, function (v) { set('studied', v); }, 'Studied filter')),
        st.mode === 'timed' ? timeField() : null,
        st.mode !== 'sudden' ? countField() : null),

      summaryEl,
      h('button', { class: 'btn-play' + (pool.length ? ' pulse' : ''), disabled: !pool.length,
        onclick: function () { startRun(st.mode, pool.slice(0, plannedCount(pool.length))); } },
        st.mode === 'daily' && dailyDone ? 'Come back tomorrow' : mode.verb, st.mode === 'daily' && dailyDone ? null : icon('right')));
  };
  // Always "1h 12m 30s" style; zero parts are left out (e.g. "20m", "45s").
  function fmtDuration(secs) {
    var hr = Math.floor(secs / 3600), m = Math.floor(secs % 3600 / 60), s = secs % 60, out = [];
    if (hr) out.push(hr + 'h');
    if (m) out.push(m + 'm');
    if (s || !out.length) out.push(s + 's');
    return out.join(' ');
  }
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

    // After the reveal each choice carries its own reason. Your pick and the correct answer show theirs
    // at once; the rest wait behind "Show N more reasons".
    var extraWhys = [];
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
        var whyEl = null;
        if (r.revealed && ch.why) {
          whyEl = richBlock(ch.why, 'choice-why');
          if (!picked && !isCorrect) { whyEl.hidden = true; extraWhys.push(whyEl); }
        }
        return h('button', { type: 'button', class: 'choice' + (fresh && picked ? ' fresh' : ''), 'data-state': state,
          disabled: r.revealed, 'aria-pressed': String(picked), onclick: function () { pick(cid); } },
          h('span', { class: 'letter' }, LETTERS[i]),
          h('span', { class: 'choice-text' }, rich(ch.text), ch.image ? imgEl(ch.image, { cls: 'choice-img' }) : null, whyEl),
          mark);
      }));
    var moreReasons = null;
    if (extraWhys.length) {
      var moreLabel = 'Show ' + plural(extraWhys.length, 'more reason');
      moreReasons = h('button', { type: 'button', class: 'more-reasons', 'aria-expanded': 'false',
        onclick: function () {
          var open = moreReasons.getAttribute('aria-expanded') !== 'true';
          extraWhys.forEach(function (el) { el.hidden = !open; });
          moreReasons.setAttribute('aria-expanded', String(open));
          moreReasons.lastChild.textContent = open ? 'Hide other reasons' : moreLabel;
        } }, icon('down'), h('span', null, moreLabel));
    }

    var after = null;
    if (r.revealed) {
      var ok = r.graded[r.idx];
      var answerLetters = c.qi.order.map(function (cid, i) { return q.correct.indexOf(cid) !== -1 ? LETTERS[i] : null; }).filter(Boolean).join(', ');
      var last = r.idx >= r.queue.length - 1 || (r.mode === 'sudden' && !ok);
      after = [
        moreReasons,
        h('div', { class: 'verdict-line ' + (ok ? 'ok' : 'bad') + (fresh ? ' fresh' : '') },
          icon(ok ? 'check' : 'x'), ok ? 'Correct' : (r.mode === 'sudden' ? 'Run over · answer: ' : 'Not quite · answer: ') + (ok ? '' : answerLetters)),
        summaryCard(q, { fresh: fresh }),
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
      imagesBlock(q.images),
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
        imagesBlock(q.images, { zoom: false }),
        h('span', { class: 'flip-hint' }, icon('rotate'), q.sata ? 'Recall every correct answer, then flip' : 'Recall the answer, then flip'));
    } else {
      face = h('div', { class: 'flashcard back' + (fresh ? ' fresh' : '') },
        h('p', { class: 'fc-stem' }, rich(q.stem)),
        imagesBlock(q.images, { cls: 'small-img' }),
        h('hr', { class: 'divider' }),
        h('p', { class: 'eyebrow role-ink', style: roleStyle(mode.role) }, answers.length > 1 ? 'Answers' : 'Answer'),
        h('div', { class: 'stack', style: 'gap:8px' }, answers.map(function (a) {
          return h('div', { class: 'fc-answer' }, icon('check'), h('div', { class: 'grow' }, h('span', null, rich(a.text)),
            a.image ? imgEl(a.image, { cls: 'choice-img', zoom: true }) : null,
            a.why ? richBlock(a.why, 'opt-why') : null));
        })),
        summaryCard(q, { flat: true }));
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
    // How this run moved mastery levels (runs from before the snapshot existed have none).
    var ups = 0, downs = 0, nowMastered = 0;
    if (r.levelsBefore) items.forEach(function (x) {
      var was = r.levelsBefore[x.q.id] || 0, is = masteryOf(x.q.id).level;
      if (is > was) { ups++; if (is === MASTERED) nowMastered++; } else if (is < was) downs++;
    });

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
          h('span', null, 'time ' + fmtClock(r.endAt - r.startAt))),
        ups || downs ? h('div', { class: 'row wrap small', style: 'gap:6px 16px' },
          h('span', { class: 'muted' }, 'Mastery:'),
          ups ? h('span', { style: 'color:var(--success-ink);font-weight:600' }, '▲ ' + plural(ups, 'question') + ' up a level') : null,
          nowMastered ? h('span', { style: 'font-weight:600' }, '★ ' + nowMastered + ' newly mastered') : null,
          downs ? h('span', { style: 'color:var(--at-risk-ink);font-weight:600' }, '▼ ' + downs + ' slipped') : null) : null),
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
      imagesBlock(q.images),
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
            byId[cid].image ? imgEl(byId[cid].image, { cls: 'choice-img', zoom: true }) : null,
            note ? h('div', { class: 'opt-note', style: 'color:var(--' + (isCorrect ? 'success' : 'destructive') + '-ink)' }, note) : null,
            byId[cid].why ? richBlock(byId[cid].why, 'opt-why') : null));
      })),
      summaryCard(q),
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
    var seen = 0, attempts = 0, correct = 0, due = 0, firstKnown = 0, firstRight = 0;
    var levels = [0, 0, 0, 0, 0], weak = [];
    list.forEach(function (q) {
      var m = masteryOf(q.id);
      levels[m.level]++;
      var p = progress[q.id];
      if (!p || !p.attempts) return;
      seen++; attempts += p.attempts; correct += Math.min(p.correct || 0, p.attempts);
      if (p.box >= 1 && p.box <= 5 && p.due <= now) due++;
      var ft = firstTry(p);
      if (ft !== null) { firstKnown++; if (ft) firstRight++; }
      if (m.level <= 2) weak.push({ q: q, p: p, m: m });
    });
    weak.sort(function (a, b) {
      return a.m.score - b.m.score || (b.p.attempts - b.p.correct) - (a.p.attempts - a.p.correct) || (b.p.last || 0) - (a.p.last || 0);
    });
    var pass = Number(prefs.passMark) || 75;
    var acc = pct(correct, attempts);
    var subs = accuracyBy(function (q) { return q.subject; }, list);
    var ranked = subs.filter(function (g) { return g.attempts; }).sort(function (a, b) { return a.acc - b.acc; });
    var weakest = ranked.length > 1 && ranked[0].acc < ranked[1].acc ? ranked[0] : null;
    var streak = studyStreak();

    function stat(num, lbl, sub, style) {
      return h('div', { class: 'card stat' },
        h('div', { class: 'lbl' }, lbl),
        h('div', { class: 'num', style: style || null }, num),
        sub ? h('div', { class: 'caption' }, sub) : null);
    }
    function outOf(n, total) { return h('span', null, n, h('span', { class: 'muted', style: 'font-size:15px' }, ' / ' + total)); }

    // Mastery overview -------------------------------------------------------
    var masteryCard = h('div', { class: 'card stack pad-lg' },
      h('div', { class: 'row between' },
        h('h2', { class: 'section-title' }, 'Mastery'),
        h('span', { class: 'caption mono' }, fmtPct(pct(levels[MASTERED], list.length)) + '% mastered')),
      masteryBar(levels, { size: 'thick' }),
      h('div', { class: 'legend' }, [4, 3, 2, 1, 0].map(function (i) {
        return h('div', { class: 'legend-item', title: LEVELS[i].desc },
          h('span', { class: 'swatch', style: 'background:var(--' + (LEVELS[i].role || 'track') + ')' }),
          h('span', null, LEVELS[i].label),
          h('span', { class: 'mono muted' }, levels[i]));
      })),
      h('p', { class: 'caption', style: 'margin:0' },
        'Each question\u2019s level comes from its last 8 answers, the newest counting most. Answer it right again and again to raise it; a miss drops it back. ',
        'Mastered needs 3+ answers, 85%+ recently and the latest one right.'));

    // Activity: last 14 days ---------------------------------------------------
    var days = [], maxA = 0, d0 = new Date();
    for (var i = 13; i >= 0; i--) {
      var dd = new Date(d0); dd.setDate(d0.getDate() - i);
      var e = activity[dayKey(dd)] || [0, 0];
      days.push({ date: dd, a: e[0], c: e[1] }); maxA = Math.max(maxA, e[0]);
    }
    var wk = activitySum(0, 6), prevWk = activitySum(7, 13);
    var trend = null;
    if (wk.answers && prevWk.answers) {
      var diff = Math.round(pct(wk.correct, wk.answers) - pct(prevWk.correct, prevWk.answers));
      trend = diff > 0 ? { txt: '▲ ' + diff + ' pts vs the week before', style: 'color:var(--success-ink)' }
        : diff < 0 ? { txt: '▼ ' + (-diff) + ' pts vs the week before', style: 'color:var(--at-risk-ink)' }
        : { txt: 'same as the week before', style: null };
    }
    var hasActivity = Object.keys(activity).length > 0;
    var activityCard = h('div', { class: 'card stack pad-lg' },
      h('div', { class: 'row between' },
        h('h2', { class: 'section-title' }, 'Last 14 days'),
        h('div', { class: 'legend' },
          h('div', { class: 'legend-item' }, h('span', { class: 'swatch', style: 'background:var(--success)' }), 'Right'),
          h('div', { class: 'legend-item' }, h('span', { class: 'swatch', style: 'background:var(--at-risk)' }), 'Missed'))),
      hasActivity ? h('div', { class: 'cols', role: 'img', 'aria-label': 'Answers per day for the last 14 days' }, days.map(function (x, idx) {
        var label = x.date.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' }) + ': ' +
          (x.a ? plural(x.a, 'answer') + ', ' + x.c + ' right (' + Math.round(pct(x.c, x.a)) + '%)' : 'no answers');
        var hPct = maxA ? x.a / maxA * 100 : 0;
        return h('div', { class: 'col' + (idx === 13 ? ' today' : ''), title: label },
          h('div', { class: 'col-area' },
            h('div', { class: 'col-stack', style: 'height:' + Math.max(x.a ? 4 : 0, hPct) + '%' },
              x.a - x.c ? h('span', { style: 'flex-grow:' + (x.a - x.c) + ';background:var(--at-risk)' }) : null,
              x.c ? h('span', { style: 'flex-grow:' + x.c + ';background:var(--success)' }) : null)),
          h('span', { class: 'col-lbl' }, x.date.toLocaleDateString(undefined, { weekday: 'narrow' })));
      })) : h('p', { class: 'small muted', style: 'margin:0' }, 'Answers from now on show up here, day by day.'),
      hasActivity ? h('div', { class: 'row wrap small', style: 'gap:4px 16px' },
        h('span', null, h('strong', null, 'This week: '), wk.answers ? plural(wk.answers, 'answer') + ', ' + fmtPct(pct(wk.correct, wk.answers)) + '% right' : 'no answers yet'),
        trend ? h('span', { style: trend.style }, trend.txt) : null) : null);

    // Needs attention ----------------------------------------------------------
    var attention = weak.length ? h('div', { class: 'card stack pad-lg' },
      h('div', { class: 'row between' },
        h('h2', { class: 'section-title' }, 'Needs attention'),
        h('span', { class: 'caption mono' }, plural(weak.length, 'question'))),
      h('div', { class: 'list' }, weak.slice(0, 5).map(function (x) {
        var lv = LEVELS[x.m.level];
        return h('div', { class: 'list-item', style: 'align-items:flex-start' },
          h('span', { class: 'tag role', style: roleStyle(lv.role) + ';flex:none' }, lv.label),
          h('div', { class: 'grow', style: 'min-width:0' },
            h('div', { class: 'small', style: 'font-weight:600' }, snippet(x.q.stem, 110)),
            h('div', { class: 'caption' }, x.q.subject + (x.q.topic ? ' · ' + x.q.topic : '') + ' · ' +
              x.p.correct + '/' + x.p.attempts + ' right' + (x.p.lastOk ? '' : ' · missed last time'))));
      })),
      h('button', { class: 'btn btn-outline', style: 'align-self:flex-start', onclick: function () {
        startRun('practice', shuffle(weak.slice(0, 20).map(function (x) { return x.q; })));
      } }, icon('target'), 'Practice the weakest ' + Math.min(20, weak.length))) : null;

    return h('section', { class: 'screen' },
      header('Stats', 'How you\'re doing', seen ? null : 'Answer a few questions and your numbers show up here.'),
      h('div', { class: 'stats-grid' },
        stat(attempts ? fmtPct(acc) + '%' : '–', 'Accuracy', attempts ? correct + ' of ' + plural(attempts, 'answer') + ' right' : 'every answer counts',
          attempts ? 'color:var(--' + (acc >= pass ? 'success' : 'at-risk') + '-ink)' : null),
        stat(firstKnown ? fmtPct(pct(firstRight, firstKnown)) + '%' : '–', 'First try', firstKnown ? firstRight + ' of ' + plural(firstKnown, 'question') + ' right first time' : 'right on the first go'),
        stat(outOf(levels[MASTERED], list.length), 'Mastered', levels[MASTERED] ? null : 'right 3+ times lately', levels[MASTERED] ? 'color:var(--success-ink)' : null),
        stat(outOf(seen, list.length), 'Seen', seen < list.length ? plural(list.length - seen, 'question') + ' still new' : 'every question'),
        stat(due, 'Mistakes due', due ? 'come back today' : 'nothing due', due ? 'color:var(--at-risk-ink)' : null),
        stat(streak ? h('span', null, icon('flame'), ' ', streak) : 0, 'Study streak', streak ? (streak === 1 ? 'day' : 'days in a row') : 'answer one today', streak ? 'color:var(--gold-ink)' : null)),
      due ? h('button', { class: 'btn-play', onclick: function () { S.setup.mode = 'mistakes'; saveSetup(); go('setup'); } },
        icon('rotate'), 'Clear ' + plural(due, 'due mistake')) : null,
      masteryCard,
      activityCard,
      attention,
      h('div', { class: 'card stack pad-lg' },
        h('div', { class: 'row between' }, h('h2', { class: 'section-title' }, 'By subject'), h('span', { class: 'caption' }, 'dashed line = ' + pass + '% pass mark')),
        subs.map(function (g) {
          var topics = accuracyBy(function (q) { return q.topic; }, list.filter(function (q) { return q.subject === g.name; }));
          return h('details', null,
            h('summary', { style: 'list-style:none;cursor:pointer' },
              h('div', { class: 'bar-row' },
                h('span', { class: 'name' }, g.name),
                h('span', { class: 'caption mono' }, g.attempts ? fmtPct(g.acc) + '% · ' + g.levels[MASTERED] + '/' + g.total + ' mastered' : 'not started · ' + g.total),
                bar(g.attempts ? g.acc : 0, { pass: pass, role: g.acc >= pass ? 'success' : 'at-risk' }),
                masteryBar(g.levels, { size: 'thin' }))),
            h('div', { class: 'stack', style: 'padding:12px 0 4px 12px;border-left:2px solid var(--border);margin:10px 0 4px' },
              topics.map(function (t) {
                return h('div', { class: 'bar-row' },
                  h('span', { class: 'name', style: 'font-weight:500' }, t.name),
                  h('span', { class: 'caption mono' }, t.attempts ? fmtPct(t.acc) + '% · ' + t.levels[MASTERED] + '/' + t.total + ' mastered' : '– · 0/' + t.total),
                  bar(t.attempts ? t.acc : 0, { size: 'thin', pass: pass, role: t.acc >= pass ? 'success' : 'at-risk', animate: false }));
              })));
        }),
        h('p', { class: 'caption', style: 'margin:0' }, 'Top bar: accuracy. Thin bar: mastery mix. Tap a subject for its topics.'),
        weakest && weakest.acc < pass ? h('p', { class: 'callout', style: 'margin:0' }, '↳ ', h('strong', null, weakest.name), ' is where your points are.') : null),
      h('p', { class: 'caption', style: 'margin:0' },
        'Accuracy counts every answer you\u2019ve given, so a miss still counts after you get the question right on a retry. ',
        'First try counts only each question\u2019s first answer. These are study signals from this device, not a prediction of your board rating.'));
  };

  // Settings -----------------------------------------------------------------
  SCREENS.settings = function () {
    function setPref(k, v) { prefs[k] = v; savePrefs(); applyPrefs(); render(); }
    var progressInput = h('input', { type: 'file', accept: '.json,application/json', style: 'display:none',
      onchange: async function (e) {
        var f = e.target.files[0]; if (!f) return;
        e.target.value = '';
        try {
          var data = JSON.parse(await readFile(f));
          var incoming = data && data.progress && typeof data.progress === 'object' ? data.progress : null;
          if (!incoming) throw new Error('bad');
          Object.keys(incoming).forEach(function (id) {
            var a = progress[id], b = incoming[id];
            if (b && typeof b === 'object' && (!a || (b.last || 0) > (a.last || 0))) progress[id] = b;
          });
          if (data.studied && typeof data.studied === 'object') {
            Object.keys(data.studied).forEach(function (id) { if (!studied[id]) studied[id] = data.studied[id]; });
            saveStudied();
          }
          if (data.activity && typeof data.activity === 'object') {
            // Days on both devices: keep the larger count (the same answers may be in both).
            Object.keys(data.activity).forEach(function (k) {
              var b = data.activity[k], a = activity[k];
              if (Array.isArray(b) && b.length === 2 && (!a || b[0] > a[0])) activity[k] = [Number(b[0]) || 0, Number(b[1]) || 0];
            });
            saveActivity();
          }
          if (data.meta && data.meta.suddenBest > (meta.suddenBest || 0)) { meta.suddenBest = data.meta.suddenBest; save(KEYS.meta, meta); }
          saveProgress(); render(); toast('Progress merged');
        } catch (err) { toast(err && err.name === 'ReadError' ? f.name + READ_FAIL : 'That file is not a progress export'); }
      } });
    return h('section', { class: 'screen' },
      header('Settings', 'Make it yours'),
      h('div', { class: 'card stack pad-lg' },
        h('div', { class: 'field' }, h('span', { class: 'field-label' }, 'Colour theme'),
          h('div', { class: 'palettes', role: 'group', 'aria-label': 'Colour theme' },
            [['', { name: 'Classic', page: '#0a0a0a', card: '#ffffff', accent: '#f67300' }]].concat(Object.keys(PALETTES).map(function (id) { return [id, PALETTES[id]]; }))
              .map(function (e) {
                var p = e[1];
                return h('button', { type: 'button', class: 'palette', 'aria-pressed': String(prefs.palette === e[0]), onclick: function () { setPref('palette', e[0]); } },
                  h('span', { class: 'palette-sw', style: 'background:' + p.page + ';--sw-card:' + p.card + ';--sw-accent:' + p.accent }),
                  h('span', null, p.name));
              }))),
        prefs.palette ? null : h('div', { class: 'field' }, h('span', { class: 'field-label' }, 'Classic mode'),
          seg([{ value: 'dark', label: 'Dark' }, { value: 'light', label: 'Light' }, { value: 'system', label: 'System' }], prefs.theme, function (v) { setPref('theme', v); }, 'Classic mode')),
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
            download('reviewer-progress-' + dayKey() + '.json', { app: 'offline-reviewer', version: 1, exportedAt: new Date().toISOString(), progress: progress, meta: meta, studied: studied, activity: activity });
            toast('Progress exported');
          } }, icon('download'), 'Export'),
          h('button', { class: 'btn btn-outline', onclick: function () { progressInput.click(); } }, icon('upload'), 'Import'),
          progressInput,
          h('button', { class: 'btn btn-danger', onclick: function () {
            if (!confirm('Reset all progress? Your questions stay, but answers, mistakes and records are erased.')) return;
            progress = {}; meta = { suddenBest: 0 }; activity = {}; saveProgress(); saveActivity(); save(KEYS.meta, meta); render(); toast('Progress reset');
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
      choices: q.choices.map(function (c, i) {
        var o = { label: LETTERS[i], text: c.text, correct: q.correct.indexOf(c.id) !== -1 };
        if (c.why) o.rationale = c.why;
        if (c.image) o.imageUrl = c.image.src;
        return o;
      }),
      images: (q.images || []).map(function (im) { return im.src; })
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
  // ---------------------------------------------------------------------------
  // Study: browse the bank, reveal answers one at a time, mark questions studied
  // ---------------------------------------------------------------------------
  var STUDY_PAGE = 20;
  var DIFF_ORDER = ['EASY', 'MEDIUM', 'HARD', 'UNRATED'];
  function sortDiffs(arr) {
    function rank(d) { var i = DIFF_ORDER.indexOf(d); return i === -1 ? 50 : i; }
    return arr.sort(function (a, b) { return rank(a) - rank(b) || a.localeCompare(b); });
  }
  S.study = { subjects: [], topics: [], difficulty: [], q: '', status: 'all', revealAll: false, open: {}, limit: STUDY_PAGE };
  var searchCache = new WeakMap(); // question object -> lowercased stem + choices + rationale
  function searchText(q) {
    var t = searchCache.get(q);
    if (t == null) { t = [q.stem, q.rationale].concat(q.choices.map(function (c) { return c.why ? c.text + ' \n ' + c.why : c.text; })).join(' \n ').toLowerCase(); searchCache.set(q, t); }
    return t;
  }
  function studyMatches() {
    var st = S.study, terms = st.q.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return bankList().filter(function (q) {
      if (st.subjects.length && st.subjects.indexOf(q.subject) === -1) return false;
      if (st.topics.length && st.topics.indexOf(q.topic) === -1) return false;
      if (st.difficulty.length && st.difficulty.indexOf(q.difficulty) === -1) return false;
      if (st.status === 'studied' && !studied[q.id]) return false;
      if (st.status === 'unstudied' && studied[q.id]) return false;
      if (terms.length) { var t = searchText(q); if (!terms.every(function (w) { return t.indexOf(w) !== -1; })) return false; }
      return true;
    }).sort(function (a, b) {
      return a.subject.localeCompare(b.subject) || a.topic.localeCompare(b.topic) || a.stem.localeCompare(b.stem);
    });
  }
  function chipField(label, items, selected, counts, onAll, onToggle, searchable, fmt) {
    var box = h('div', { class: 'chips' + (searchable && items.length > 12 ? ' chips-scroll' : '') },
      h('button', { type: 'button', class: 'chip', 'aria-pressed': String(!selected.length), onclick: onAll }, 'All'),
      items.map(function (t) {
        return h('button', { type: 'button', class: 'chip', 'data-name': t.toLowerCase(), 'aria-pressed': String(selected.indexOf(t) !== -1),
          onclick: function () { onToggle(t); } }, fmt ? fmt(t) : t, h('span', { class: 'mono', style: 'opacity:.6' }, counts[t]));
      }));
    var find = searchable && items.length > 12 ? h('input', { class: 'input input-sm', type: 'search', placeholder: 'Find a ' + label.toLowerCase().replace(/s$/, ''), 'aria-label': 'Find a topic',
      oninput: function (e) {
        var v = e.target.value.trim().toLowerCase();
        box.querySelectorAll('[data-name]').forEach(function (b) { b.hidden = !!v && b.dataset.name.indexOf(v) === -1; });
      } }) : null;
    return h('div', { class: 'field' },
      h('div', { class: 'row between' }, h('span', { class: 'field-label' }, label),
        selected.length ? h('span', { class: 'caption' }, selected.length + ' of ' + items.length + ' selected') : null),
      find, box);
  }

  SCREENS.study = function () {
    if (!bankSize()) return emptyState();
    var st = S.study, all = bankList();
    var subCounts = {}, topicCounts = {};
    all.forEach(function (q) { subCounts[q.subject] = (subCounts[q.subject] || 0) + 1; });
    st.subjects = st.subjects.filter(function (s) { return subCounts[s]; });
    all.forEach(function (q) { if (!st.subjects.length || st.subjects.indexOf(q.subject) !== -1) topicCounts[q.topic] = (topicCounts[q.topic] || 0) + 1; });
    st.topics = st.topics.filter(function (t) { return topicCounts[t]; });
    var subs = Object.keys(subCounts).sort(), topics = Object.keys(topicCounts).sort();
    var diffCounts = {};
    all.forEach(function (q) {
      if (st.subjects.length && st.subjects.indexOf(q.subject) === -1) return;
      if (st.topics.length && st.topics.indexOf(q.topic) === -1) return;
      diffCounts[q.difficulty] = (diffCounts[q.difficulty] || 0) + 1;
    });
    if (!st.difficulty) st.difficulty = [];
    st.difficulty = st.difficulty.filter(function (d) { return diffCounts[d]; });
    var diffs = sortDiffs(Object.keys(diffCounts));
    function toggle(arr, v) { var i = arr.indexOf(v); if (i === -1) arr.push(v); else arr.splice(i, 1); st.limit = STUDY_PAGE; render(); }

    var progressEl = h('div');
    function drawProgress() {
      var done = all.filter(function (q) { return studied[q.id]; }).length;
      progressEl.replaceChildren(h('div', { class: 'card stack' },
        h('div', { class: 'row between' },
          h('span', { class: 'title', style: 'font-size:15px' }, done + ' of ' + all.length + ' studied'),
          h('span', { class: 'mono small muted' }, Math.round(done / all.length * 100) + '%')),
        bar(done / all.length * 100, { animate: false })));
    }

    var listEl = h('div', { class: 'stack' }), countEl = h('p', { class: 'mono small muted', style: 'margin:0' });
    function drawList() {
      var items = studyMatches(), shown = items.slice(0, st.limit);
      countEl.textContent = plural(items.length, 'question') + (st.q.trim() ? (items.length === 1 ? ' matches “' : ' match “') + st.q.trim() + '”' : '');
      listEl.replaceChildren.apply(listEl, shown.map(studyCard).concat(
        !items.length ? [h('div', { class: 'card', style: 'text-align:center' }, h('p', { class: 'muted', style: 'margin:0' },
          st.status === 'unstudied' && !st.q ? 'Everything here is studied. Nice work.' : 'No questions match. Try fewer filters or another word.'))] : [],
        items.length > shown.length ? [h('button', { class: 'btn btn-outline', style: 'height:44px',
          onclick: function () { st.limit += STUDY_PAGE; drawList(); } }, 'Show ' + Math.min(STUDY_PAGE, items.length - shown.length) + ' more · ' + (items.length - shown.length) + ' left')] : []));
    }

    function studyCard(q) {
      var open = st.revealAll || !!st.open[q.id], done = !!studied[q.id];
      var el = h('article', { class: 'card stack study-card' + (done ? ' is-studied' : ''), 'data-id': q.id },
        h('div', { class: 'row between', style: 'align-items:flex-start' },
          h('p', { class: 'eyebrow', style: 'margin:0' }, q.subject + ' · ' + q.topic,
            q.sata ? h('span', { class: 'tag', style: 'margin-left:6px' }, 'SATA') : null),
          reportButton(q.id)),
        h('p', { class: 'stem', style: 'font-size:16px' }, rich(q.stem)),
        imagesBlock(q.images),
        h('div', null, q.choices.map(function (ch, k) {
          var right = open && q.correct.indexOf(ch.id) !== -1;
          return h('div', { class: 'opt-row' + (open && !right ? ' dim' : '') },
            h('span', { class: 'verdict-disc', 'data-verdict': right ? 'correct' : null }, right ? icon('check') : h('span', { class: 'mono small' }, LETTERS[k])),
            h('div', { class: 'grow', style: 'padding-top:3px' }, h('div', { style: 'white-space:pre-wrap' }, rich(ch.text)),
              ch.image ? imgEl(ch.image, { cls: 'choice-img', zoom: true }) : null,
              right ? h('div', { class: 'opt-note', style: 'color:var(--success-ink)' }, 'Correct answer') : null,
              open && ch.why ? richBlock(ch.why, 'opt-why') : null));
        })),
        open ? summaryCard(q) : null,
        open && !q.rationale && !q.takeaway && !q.pearl && !q.choices.some(function (ch) { return ch.why; }) ? h('p', { class: 'caption', style: 'margin:0' }, 'No rationale in the file for this one.') : null,
        h('div', { class: 'row study-actions' },
          st.revealAll ? null : h('button', { type: 'button', class: 'btn btn-outline', 'aria-expanded': String(open),
            onclick: function () { if (open) delete st.open[q.id]; else st.open[q.id] = 1; juice('flip'); redraw(); } },
            icon(open ? 'eyeOff' : 'eye'), open ? 'Hide answer' : 'Show answer'),
          h('button', { type: 'button', class: 'btn ' + (done ? 'btn-success' : 'btn-outline'), 'aria-pressed': String(done),
            onclick: function () {
              if (done) delete studied[q.id]; else { studied[q.id] = Date.now(); juice('select'); }
              saveStudied(); redraw(); drawProgress();
            } }, icon(done ? 'checkCircle' : 'circle'), done ? 'Studied' : 'Mark studied')));
      function redraw() { el.replaceWith(studyCard(q)); }
      return el;
    }

    var timer = null;
    var search = h('div', { class: 'search-box' }, icon('search'),
      h('input', { class: 'input', type: 'search', value: st.q, placeholder: 'Search questions, choices, rationales', 'aria-label': 'Search questions',
        oninput: function (e) { var v = e.target.value; clearTimeout(timer); timer = setTimeout(function () { st.q = v; st.limit = STUDY_PAGE; drawList(); }, 150); } }));

    drawProgress(); drawList();
    return h('section', { class: 'screen' },
      header('Study', 'Browse your bank', 'Read through questions at your own pace. Reveal an answer when you’re ready.'),
      progressEl,
      h('div', { class: 'card stack pad-lg' },
        search,
        subs.length > 1 ? chipField('Subjects', subs, st.subjects, subCounts,
          function () { st.subjects = []; st.limit = STUDY_PAGE; render(); }, function (v) { toggle(st.subjects, v); }) : null,
        topics.length > 1 ? chipField('Topics', topics, st.topics, topicCounts,
          function () { st.topics = []; st.limit = STUDY_PAGE; render(); }, function (v) { toggle(st.topics, v); }, true) : null,
        diffs.length > 1 ? chipField('Difficulty', diffs, st.difficulty, diffCounts,
          function () { st.difficulty = []; st.limit = STUDY_PAGE; render(); }, function (v) { toggle(st.difficulty, v); }, false, titleCase) : null,
        h('div', { class: 'field' }, h('span', { class: 'field-label' }, 'Show'),
          seg([{ value: 'all', label: 'All' }, { value: 'unstudied', label: 'Not studied' }, { value: 'studied', label: 'Studied' }],
            st.status, function (v) { st.status = v; st.limit = STUDY_PAGE; render(); }, 'Studied filter')),
        switchRow('Show all answers', 'Reveal every answer and rationale at once', st.revealAll, function (v) { st.revealAll = v; render(); })),
      countEl,
      listEl);
  };

  var NAV = [
    { screen: 'library', label: 'Library', icon: 'book' },
    { screen: 'setup', label: 'Play', icon: 'play' },
    { screen: 'study', label: 'Study', icon: 'study' },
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
    var pal = PALETTES[prefs.palette];
    var dark = pal ? pal.dark : prefs.theme === 'dark' || (prefs.theme === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
    if (pal) root.dataset.palette = prefs.palette; else delete root.dataset.palette;
    root.classList.toggle('dark', dark);
    root.style.colorScheme = dark ? 'dark' : 'light';
    root.dataset.reduceMotion = prefs.reduceMotion ? '1' : '0';
    var tc = document.querySelector('meta[name="theme-color"]');
    if (tc) tc.setAttribute('content', pal ? pal.page : dark ? '#0a0a0a' : '#ffffff');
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
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', function () { if (prefs.theme === 'system' && !prefs.palette) applyPrefs(); });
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
  // Whatever happens while opening the bank, leave the loading screen.
  var sharedUrl = takeShareParam();
  var bankReady = loadBank().catch(function () { dbState.down = true; }).then(function () {
    S.screen = bankSize() && !dbState.down ? 'setup' : 'library';
    render();
    if (sharedUrl) openShareLink(sharedUrl);
    // Quietly look for updates to linked files a little after opening.
    if (!dbState.down) setTimeout(backgroundCheck, 4000);
  });
  // Installed app opened with .json files (Chrome/Edge file handling).
  if ('launchQueue' in window) {
    window.launchQueue.setConsumer(function (params) {
      if (!params.files || !params.files.length) return;
      bankReady
        .then(function () {
          // A file that was moved or deleted since can't be opened: skip it and say so.
          return Promise.all(params.files.map(function (f) {
            return withTimeout(f.getFile(), 10000, 'Opening ' + f.name).catch(function () { return null; });
          }));
        })
        .then(function (list) {
          var ok = list.filter(Boolean), lost = list.length - ok.length;
          S.screen = 'library';
          if (!ok.length) { render(); toast((lost === 1 ? 'That file' : 'Those files') + ' could not be opened. It may have been moved or deleted.'); return; }
          return importFiles(ok).then(function () {
            if (lost) toast(plural(lost, 'file') + ' could not be opened (moved or deleted?). The rest loaded.');
          });
        });
    });
  }
})();

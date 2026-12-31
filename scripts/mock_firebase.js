/* ==========================================================================
   Windows Manual For Developers — scripts/mock_firebase.js
   UI E2E tests ONLY: an in-memory fake Firebase compat SDK (browser side).
   Real Firebase network access: ZERO.

   · Realtime Database(mock) + Cloud Firestore(mock) both evaluate the REAL
     rules files (database.rules.json / firestore.rules) through
     window.WMRuleEngine / window.WMFirestoreRuleEngine.
   · Denied operations reject with PERMISSION_DENIED (code 'permission-denied'
     for Firestore) and are recorded in window.__mockDenied.
   · window.__WM_MOCK_SEED = { db: {...rtdb...}, fs: { 'posts/p1': {...}, ... }, accounts: { uid: {email, password} } }
   · window.__WM_MOCK_RULES = { rtdb: {...parsed json...}, firestore: '...text...' }
   ========================================================================== */
(function () {
  'use strict';
  if (window.firebase) return;

  const SEED = window.__WM_MOCK_SEED || {};
  const DB_KEY = '__wm_mock_rtdb_v1';
  const FS_KEY = '__wm_mock_fs_v1';
  const ACC_KEY = '__wm_mock_accounts_v1';
  const AUTH_KEY = '__wm_mock_auth_user';

  const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));

  let DB;
  try { const s = sessionStorage.getItem(DB_KEY); DB = s ? JSON.parse(s) : clone(SEED.db || {}); }
  catch (e) { DB = clone(SEED.db || {}); }
  function saveDb() { try { sessionStorage.setItem(DB_KEY, JSON.stringify(DB)); } catch (e) {} }

  let FS;
  try { const s = sessionStorage.getItem(FS_KEY); FS = s ? JSON.parse(s) : clone(SEED.fs || {}); }
  catch (e) { FS = clone(SEED.fs || {}); }
  function saveFs() { try { sessionStorage.setItem(FS_KEY, JSON.stringify(FS)); } catch (e) {} }

  const accounts = (function () {
    try { const s = sessionStorage.getItem(ACC_KEY); if (s) return JSON.parse(s); } catch (e) {}
    return clone(SEED.accounts || {});
  })();
  function saveAccounts() { try { sessionStorage.setItem(ACC_KEY, JSON.stringify(accounts)); } catch (e) {} }

  window.__mockOps = [];
  window.__mockReads = [];
  window.__mockDenied = [];
  window.__mockFsOps = [];
  window.__mockRuleChecks = 0;
  window.__mockDocAccessMax = 0;

  /* ── rule engines ── */
  const RULES = window.__WM_MOCK_RULES || null;
  const RTDB_ENGINE = (window.WMRuleEngine && RULES && RULES.rtdb) ? window.WMRuleEngine.createEngine(RULES.rtdb) : null;
  const FS_ENGINE = (window.WMFirestoreRuleEngine && RULES && RULES.firestore) ? window.WMFirestoreRuleEngine.createEngine(RULES.firestore) : null;
  if (!RTDB_ENGINE || !FS_ENGINE) {
    console.error('[mock_firebase] rule engines/rules missing — refusing to run unenforced');
    throw new Error('mock_firebase: WMRuleEngine, WMFirestoreRuleEngine and __WM_MOCK_RULES are required');
  }

  /* ── auth ── */
  let currentUser = null;
  let authListeners = [];
  function makeUser(uid, email, displayName) {
    return {
      uid: uid, email: email || '', displayName: displayName || '',
      updateProfile(p) {
        if (p && typeof p.displayName === 'string') this.displayName = p.displayName;
        return Promise.resolve();
      },
      reauthenticateWithCredential(cred) {
        return new Promise((resolve, reject) => {
          const acc = accounts[uid];
          const pw = cred && typeof cred.password === 'string' ? cred.password : '';
          if (!acc || String(acc.email).toLowerCase() !== String(email || '').toLowerCase() || String(acc.password) !== pw) {
            const e = new Error('Firebase: Error (auth/invalid-credential).'); e.code = 'auth/invalid-credential'; reject(e); return;
          }
          resolve({ user: currentUser });
        });
      },
      updatePassword(newPw) {
        return new Promise((resolve, reject) => {
          if (!accounts[uid] || String(newPw || '').length < 6) {
            const e = new Error('Firebase: Error (auth/weak-password).'); e.code = 'auth/weak-password'; reject(e); return;
          }
          accounts[uid].password = String(newPw); saveAccounts(); resolve();
        });
      },
    };
  }
  (function restoreAuth() {
    try {
      const saved = sessionStorage.getItem(AUTH_KEY);
      if (saved) {
        const o = JSON.parse(saved);
        if (o && o.uid && accounts[o.uid]) { currentUser = makeUser(o.uid, accounts[o.uid].email, o.displayName || ''); return; }
      }
    } catch (e) {}
    if (window.__MOCK_AUTH_UID && accounts[window.__MOCK_AUTH_UID]) {
      currentUser = makeUser(window.__MOCK_AUTH_UID, accounts[window.__MOCK_AUTH_UID].email, accounts[window.__MOCK_AUTH_UID].displayName || '');
    }
  })();
  function persistAuth() {
    try {
      if (currentUser) sessionStorage.setItem(AUTH_KEY, JSON.stringify({ uid: currentUser.uid, email: currentUser.email, displayName: currentUser.displayName || '' }));
      else sessionStorage.removeItem(AUTH_KEY);
    } catch (e) {}
  }
  function emitAuth() { persistAuth(); authListeners.slice().forEach((cb) => setTimeout(() => { try { cb(currentUser); } catch (e) { console.error(e); } }, 0)); }
  function authCtx() {
    if (!currentUser) return null;
    return { uid: currentUser.uid, token: { email: currentUser.email || '' } };
  }
  function authError(code) { const e = new Error('Firebase: Error (' + code + ').'); e.code = code; return e; }
  const authObj = {
    get currentUser() { return currentUser; },
    onAuthStateChanged(cb) { authListeners.push(cb); const u = currentUser; setTimeout(() => { try { cb(u); } catch (e) { console.error(e); } }, 0); return () => { authListeners = authListeners.filter((x) => x !== cb); }; },
    signInWithEmailAndPassword(email, pw) {
      return new Promise((resolve, reject) => {
        const ent = Object.keys(accounts).map((uid) => [uid, accounts[uid]]).find(([, a]) => a.email.toLowerCase() === String(email).toLowerCase());
        if (!ent || ent[1].password !== String(pw)) { reject(authError('auth/invalid-credential')); return; }
        currentUser = makeUser(ent[0], ent[1].email, ent[1].displayName || '');
        emitAuth();
        resolve({ user: currentUser });
      });
    },
    createUserWithEmailAndPassword(email, pw) {
      return new Promise((resolve, reject) => {
        if (Object.keys(accounts).some((uid) => accounts[uid].email.toLowerCase() === String(email).toLowerCase())) { reject(authError('auth/email-already-in-use')); return; }
        const spw = String(pw == null ? '' : pw);
        if (spw.length < 6) { reject(authError('auth/weak-password')); return; }
        let uid = 'uid-new' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
        while (accounts[uid] || (DB.users && DB.users[uid])) uid = 'uid-new' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
        accounts[uid] = { email: String(email), password: String(pw), displayName: '' };
        saveAccounts();
        currentUser = makeUser(uid, String(email), '');
        emitAuth();
        resolve({ user: currentUser });
      });
    },
    sendPasswordResetEmail() { return Promise.resolve(); },
    signOut() { currentUser = null; emitAuth(); return Promise.resolve(); },
  };

  /* ══════════════════════════════════════════════════════════════════════
     Realtime Database mock (rules-enforced via WMRuleEngine)
     ══════════════════════════════════════════════════════════════════════ */
  let listeners = [];
  let pushSeq = 0;
  const stripEmpty = (window.WMRuleEngine && typeof window.WMRuleEngine.stripEmptyObjects === 'function')
    ? window.WMRuleEngine.stripEmptyObjects
    : function (v) { return v; };
  function resolveTs(v, now) {
    if (v && typeof v === 'object') {
      if (v['.sv'] === 'timestamp') return now;
      const out = Array.isArray(v) ? [] : {};
      Object.keys(v).forEach((k) => { const r = resolveTs(v[k], now); if (r !== undefined) out[k] = r; });
      return out;
    }
    return v;
  }
  function normPath(p) { return String(p || '').split('/').filter(Boolean).join('/'); }
  const INVALID_PATH_CHARS_RE = /[.#$\[\]\u0000-\u001F\u007F]/;
  function validatePathArg(p) {
    if (typeof p !== 'string' || p.trim() === '' || INVALID_PATH_CHARS_RE.test(p)) {
      throw new Error('child failed: path argument was an invalid path = "' + String(p) + '".');
    }
  }
  function getPath(path) {
    const segs = normPath(path).split('/').filter(Boolean);
    let cur = DB;
    for (const s of segs) { if (cur == null || typeof cur !== 'object') return null; cur = cur[s]; }
    return cur === undefined ? null : clone(cur);
  }
  function applySet(rootObj, path, val) {
    const clean = stripEmpty(val);
    const segs = normPath(path).split('/').filter(Boolean);
    if (!segs.length) { Object.keys(rootObj).forEach((k) => delete rootObj[k]); if (clean && typeof clean === 'object') Object.keys(clean).forEach((k) => { rootObj[k] = clone(clean[k]); }); return rootObj; }
    let cur = rootObj;
    for (let i = 0; i < segs.length - 1; i++) { if (cur[segs[i]] == null || typeof cur[segs[i]] !== 'object') cur[segs[i]] = {}; cur = cur[segs[i]]; }
    if (clean === null) delete cur[segs[segs.length - 1]]; else cur[segs[segs.length - 1]] = clone(clean);
    return rootObj;
  }
  function setPath(path, val) {
    const segs = normPath(path).split('/').filter(Boolean);
    if (!segs.length) { const clean = cleanRoot(val); Object.keys(DB).forEach((k) => delete DB[k]); Object.keys(clean).forEach((k) => { DB[k] = clean[k]; }); saveDb(); return; }
    applySet(DB, path, val); saveDb();
  }
  function cleanRoot(v) { const c = stripEmpty(v); return (c && typeof c === 'object') ? c : {}; }
  function permissionError(kind, path, detail) {
    const e = new Error('PERMISSION_DENIED: Permission denied (' + kind + ' ' + (path || '/') + (detail ? ' — ' + detail : '') + ')');
    e.code = 'PERMISSION_DENIED'; return e;
  }
  function recordDenied(op, path, code, detail) { window.__mockDenied.push({ op: op, path: path || '', code: code || 'DENIED', detail: detail || '' }); }
  function checkRead(path) {
    window.__mockRuleChecks++;
    const ok = RTDB_ENGINE.canRead(path, { auth: authCtx(), root: DB });
    if (!ok) recordDenied('read', path, 'READ', '');
    return ok;
  }
  function checkWrite(path, value, now) {
    window.__mockRuleChecks++;
    const res = RTDB_ENGINE.checkWrite(path, value, { auth: authCtx(), root: DB, now: now });
    if (!res.allowed) recordDenied('write', path, res.code, res.detail || res.path || '');
    return res;
  }
  function recordOp(op, path, value) { const rec = { op: op, path: path }; if (value !== undefined) rec.value = clone(value); window.__mockOps.push(rec); }
  function makeSnap(path) { const v = getPath(path); return { key: normPath(path).split('/').pop() || null, val() { return clone(v); }, exists() { return v !== null && v !== undefined; } }; }
  function related(a, b) { return a === b || a === '' || b === '' || a.indexOf(b + '/') === 0 || b.indexOf(a + '/') === 0; }
  function notify(path) { listeners.slice().forEach((l) => { if (related(l.path, path)) { try { l.cb(makeSnap(l.path)); } catch (e) { console.error(e); } } }); }

  function makeRef(path) {
    path = normPath(path);
    return {
      key: path.split('/').pop() || null,
      child(p) { validatePathArg(p); return makeRef(path ? path + '/' + p : p); },
      once() {
        window.__mockReads.push(path);
        if (!checkRead(path)) return Promise.reject(permissionError('read', path));
        return Promise.resolve(makeSnap(path));
      },
      on(ev, cb, cancelCb) {
        if (!checkRead(path)) { if (typeof cancelCb === 'function') setTimeout(() => { try { cancelCb(permissionError('read', path)); } catch (e) {} }, 0); return cb; }
        listeners.push({ path: path, cb: cb });
        setTimeout(() => { try { cb(makeSnap(path)); } catch (e) { console.error(e); } }, 0);
        return cb;
      },
      off(ev, cb) { if (cb) listeners = listeners.filter((l) => !(l.path === path && l.cb === cb)); else listeners = listeners.filter((l) => l.path !== path); },
      set(val) {
        const now = Date.now();
        const resolved = resolveTs(val, now);
        const clean = stripEmpty(resolved === undefined ? null : resolved);
        const res = checkWrite(path, clean, now);
        if (!res.allowed) return Promise.reject(permissionError('write', path, res.code));
        recordOp('set', path, clean);
        setPath(path, clean);
        setTimeout(() => notify(path), 0);
        return Promise.resolve();
      },
      remove() {
        const now = Date.now();
        const res = checkWrite(path, null, now);
        if (!res.allowed) return Promise.reject(permissionError('write', path, res.code));
        recordOp('remove', path);
        setPath(path, null);
        setTimeout(() => notify(path), 0);
        return Promise.resolve();
      },
      update(obj) {
        const now = Date.now();
        const entries = Object.keys(obj).map((k) => [normPath((path ? path + '/' : '') + k), resolveTs(obj[k], now)]);
        const temp = clone(DB);
        for (const [p, rawVal] of entries) applySet(temp, p, rawVal === undefined ? null : rawVal);
        for (const [p, rawVal] of entries) {
          window.__mockRuleChecks++;
          const res = RTDB_ENGINE.checkWrite(p, rawVal === undefined ? null : rawVal, { auth: authCtx(), root: DB, postRoot: temp, now: now });
          if (!res.allowed) { recordDenied('write', p, res.code, res.detail || res.path || ''); return Promise.reject(permissionError('write', p, res.code)); }
        }
        DB = temp; saveDb();
        if (!path) entries.forEach(([p, rawVal]) => recordOp('set', p, rawVal)); else recordOp('set', path, getPath(path));
        setTimeout(() => notify(path), 0);
        return Promise.resolve();
      },
    };
  }
  const dbObj = {
    ref(path) { if (path === undefined) return makeRef(''); validatePathArg(path); return makeRef(path); },
    ServerValue: { TIMESTAMP: { '.sv': 'timestamp' } },
  };

  /* ══════════════════════════════════════════════════════════════════════
     Cloud Firestore mock (rules-enforced via WMFirestoreRuleEngine)
     ══════════════════════════════════════════════════════════════════════ */
  function fsDenied(op, docPath) {
    recordDenied(op, docPath, 'PERMISSION_DENIED', 'firestore');
    const e = new Error('Firestore: PERMISSION_DENIED (' + op + ' ' + docPath + ')');
    e.code = 'permission-denied';
    return e;
  }
  function fsCtx() { return { auth: authCtx(), now: Date.now(), docs: FS }; }
  function docsInCollection(colPath) {
    const prefix = colPath + '/';
    return Object.keys(FS).filter((p) => p.indexOf(prefix) === 0 && p.slice(prefix.length).indexOf('/') < 0);
  }
  function fsDocRef(docPath) {
    return {
      id: docPath.split('/').pop(),
      path: docPath,
      get() {
        window.__mockReads.push('fs:' + docPath);
        const res = FS_ENGINE.checkGet(docPath, fsCtx());
        if (!res.allowed) return Promise.reject(fsDenied('get', docPath));
        if (!Object.prototype.hasOwnProperty.call(FS, docPath)) return Promise.resolve({ id: docPath.split('/').pop(), exists: false, data: () => undefined });
        return Promise.resolve({ id: docPath.split('/').pop(), exists: true, data: () => clone(FS[docPath]) });
      },
      set(data) {
        const clean = clone(data || {});
        const exists = Object.prototype.hasOwnProperty.call(FS, docPath);
        const res = exists ? FS_ENGINE.checkUpdate(docPath, FS[docPath], clean, fsCtx()) : FS_ENGINE.checkCreate(docPath, clean, fsCtx());
        if (!res.allowed) return Promise.reject(fsDenied(exists ? 'update' : 'create', docPath));
        FS[docPath] = clean; saveFs();
        window.__mockFsOps.push({ op: exists ? 'update' : 'create', path: docPath });
        return Promise.resolve({ id: docPath.split('/').pop(), exists: true, data: () => clone(clean) });
      },
      update(patch) {
        if (!Object.prototype.hasOwnProperty.call(FS, docPath)) return Promise.reject(fsDenied('update', docPath));
        const before = FS[docPath];
        const after = clone(before);
        Object.keys(patch || {}).forEach((k) => { after[k] = clone(patch[k]); });
        const res = FS_ENGINE.checkUpdate(docPath, before, after, fsCtx());
        if (!res.allowed) return Promise.reject(fsDenied('update', docPath));
        FS[docPath] = after; saveFs();
        window.__mockFsOps.push({ op: 'update', path: docPath, fields: Object.keys(patch || {}) });
        return Promise.resolve();
      },
      delete() {
        if (!Object.prototype.hasOwnProperty.call(FS, docPath)) return Promise.reject(fsDenied('delete', docPath));
        const res = FS_ENGINE.checkDelete(docPath, FS[docPath], fsCtx());
        if (!res.allowed) return Promise.reject(fsDenied('delete', docPath));
        delete FS[docPath]; saveFs();
        window.__mockFsOps.push({ op: 'delete', path: docPath });
        return Promise.resolve();
      },
      collection(sub) { return fsCollection(docPath + '/' + sub); },
    };
  }
  function fsCollection(colPath) {
    colPath = String(colPath).split('/').filter(Boolean).join('/');
    const col = {
      id: colPath.split('/').pop(),
      path: colPath,
      doc(id) {
        if (id === undefined) { pushSeq++; id = 'auto' + Date.now().toString(36) + pushSeq.toString(36) + Math.random().toString(36).slice(2, 6); }
        return fsDocRef(colPath + '/' + id);
      },
      add(data) {
        pushSeq++;
        const id = 'auto' + Date.now().toString(36) + pushSeq.toString(36) + Math.random().toString(36).slice(2, 6);
        return fsDocRef(colPath + '/' + id).set(data).then(() => fsDocRef(colPath + '/' + id));
      },
      where(field, op, value) { return makeQuery(colPath, [{ field: field, op: op, value: value }], null, null); },
      orderBy(field, dir) { return makeQuery(colPath, [], { field: field, dir: dir || 'asc' }, null); },
      limit(n) { return makeQuery(colPath, [], null, n); },
      get() { return runQuery(colPath, [], null, null); },
    };
    return col;
  }
  function makeQuery(colPath, filters, orderBy, limit) {
    return {
      where(field, op, value) { return makeQuery(colPath, filters.concat([{ field: field, op: op, value: value }]), orderBy, limit); },
      orderBy(field, dir) { return makeQuery(colPath, filters, { field: field, dir: dir || 'asc' }, limit); },
      limit(n) { return makeQuery(colPath, filters, orderBy, n); },
      get() { return runQuery(colPath, filters, orderBy, limit); },
    };
  }
  function cmpVal(a, b) { if (a === b) return 0; if (a === undefined || a === null) return -1; if (b === undefined || b === null) return 1; return a < b ? -1 : 1; }
  function matchFilter(data, f) {
    const v = data[f.field];
    if (f.op === '==') return v === f.value;
    if (f.op === '!=') return v !== f.value;
    if (f.op === '<') return v < f.value;
    if (f.op === '<=') return v <= f.value;
    if (f.op === '>') return v > f.value;
    if (f.op === '>=') return v >= f.value;
    if (f.op === 'in') return Array.isArray(f.value) && f.value.indexOf(v) >= 0;
    if (f.op === 'array-contains') return Array.isArray(v) && v.indexOf(f.value) >= 0;
    return false;
  }
  function runQuery(colPath, filters, orderBy, limit) {
    window.__mockReads.push('fs-list:' + colPath);
    const keys = docsInCollection(colPath).filter((p) => {
      const data = FS[p];
      return filters.every((f) => matchFilter(data, f));
    });
    const docs = keys.map((p) => ({ __id: p.split('/').pop(), data: FS[p] }));
    const res = FS_ENGINE.checkList(colPath, docs.map((d) => ({ __id: d.__id, data: d.data })), fsCtx());
    if (!res.allowed) return Promise.reject(fsDenied('list', colPath));
    let out = keys.map((p) => ({ id: p.split('/').pop(), path: p, data: clone(FS[p]) }));
    if (orderBy) {
      out.sort((a, b) => { const c = cmpVal(a.data[orderBy.field], b.data[orderBy.field]); return orderBy.dir === 'desc' ? -c : c; });
    }
    if (limit) out = out.slice(0, limit);
    const snapDocs = out.map((d) => ({ id: d.id, exists: true, data: () => clone(d.data), ref: fsDocRef(d.path) }));
    return Promise.resolve({
      docs: snapDocs, empty: snapDocs.length === 0, size: snapDocs.length,
      forEach(cb) { snapDocs.forEach(cb); },
    });
  }

  /* ── firebase namespace ── */
  const appObj = { name: '[DEFAULT]' };
  const firestoreObj = {
    collection(pathStr) { return fsCollection(pathStr); },
    doc(pathStr) { return fsDocRef(String(pathStr).split('/').filter(Boolean).join('/')); },
  };
  const firebase = {
    apps: [],
    initializeApp() { if (!firebase.apps.length) firebase.apps.push(appObj); return appObj; },
    app() { return appObj; },
    auth() { return authObj; },
    database() { return dbObj; },
    firestore() { return firestoreObj; },
  };
  firebase.auth.EmailAuthProvider = {
    credential(email, password) { return { providerId: 'password', email: String(email || ''), password: String(password || '') }; },
  };
  firebase.database.ServerValue = dbObj.ServerValue;
  firebase.firestore.FieldValue = {
    serverTimestamp() { return { __serverTs: true }; },
    increment(n) { return { __increment: n }; },
  };
  window.firebase = firebase;

  /* ── test helpers (console-side changes bypass rules; listeners fire) ── */
  window.__mockUpdate = function (path, value) { setPath(path, clone(value)); notify(normPath(path)); };
  window.__mockGet = function (path) { return getPath(path); };
  window.__mockDump = function () { return clone(DB); };
  window.__mockFsGet = function (docPath) { return Object.prototype.hasOwnProperty.call(FS, docPath) ? clone(FS[docPath]) : null; };
  window.__mockFsDump = function () { return clone(FS); };
  window.__mockFsSet = function (docPath, data) { FS[docPath] = clone(data); saveFs(); };
  window.__mockFsDelete = function (docPath) { delete FS[docPath]; saveFs(); };
  window.__mockClearOps = function () { window.__mockOps.length = 0; window.__mockReads.length = 0; window.__mockDenied.length = 0; window.__mockFsOps.length = 0; };
})();

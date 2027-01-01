/* ==========================================================================
   Windows Manual For Developers — scripts/mock_firebase.js
   UI E2E tests ONLY: an in-memory fake Firebase compat SDK (browser side).
   Real Firebase network access: ZERO.

   · Cloud Firestore only (no Realtime Database mock at all).
   · Every Firestore get/list/create/update/delete evaluates the REAL
     firestore.rules text (window.__WM_MOCK_RULES.firestore) through
     window.WMFirestoreRuleEngine.
   · Denied operations reject with code 'permission-denied' and are recorded
     in window.__mockDenied.
   · window.__WM_MOCK_SEED = { fs: { 'posts/p1': {...}, ... }, accounts: { uid: {email, password} } }
   ========================================================================== */
(function () {
  'use strict';
  if (window.firebase) return;

  const SEED = window.__WM_MOCK_SEED || {};
  const FS_KEY = '__wm_mock_fs_v1';
  const ACC_KEY = '__wm_mock_accounts_v1';
  const AUTH_KEY = '__wm_mock_auth_user';

  const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));

  /* Persist only the docs changed since the seeded snapshot (an overlay) instead of the whole
     store: with 944 seed posts the full snapshot (~6 MB) exceeds Chromium's 5 MiB sessionStorage
     quota (5,242,240 chars), so saveFs() silently failed and every navigation reset the mock. */
  const SEED_FS = SEED.fs || {};
  let FS;
  let OV = {};   // path -> doc, or null for "deleted relative to the seed"
  try {
    const s = sessionStorage.getItem(FS_KEY);
    const saved = s ? JSON.parse(s) : null;
    FS = clone(SEED_FS);
    if (saved && saved.__overlay) {
      const ov = saved.ov || {};
      Object.keys(ov).forEach((k) => { if (ov[k] === null) delete FS[k]; else FS[k] = ov[k]; });
      OV = ov;
    } else if (saved) {
      // Legacy full snapshot from an older session: keep it and derive the overlay from it.
      FS = saved;
      Object.keys(SEED_FS).forEach((k) => { if (!Object.prototype.hasOwnProperty.call(FS, k)) OV[k] = null; });
      Object.keys(FS).forEach((k) => { if (!Object.prototype.hasOwnProperty.call(SEED_FS, k) || JSON.stringify(FS[k]) !== JSON.stringify(SEED_FS[k])) OV[k] = FS[k]; });
    }
  } catch (e) { FS = clone(SEED_FS); OV = {}; }
  function saveFs() { try { sessionStorage.setItem(FS_KEY, JSON.stringify({ __overlay: 1, ov: OV })); } catch (e) {} }
  function markOv(docPath) {
    if (!Object.prototype.hasOwnProperty.call(FS, docPath)) OV[docPath] = null;
    else if (Object.prototype.hasOwnProperty.call(SEED_FS, docPath) && JSON.stringify(FS[docPath]) === JSON.stringify(SEED_FS[docPath])) delete OV[docPath];
    else OV[docPath] = FS[docPath];
  }
  function persistDoc(docPath) { markOv(docPath); saveFs(); }

  const accounts = (function () {
    try { const s = sessionStorage.getItem(ACC_KEY); if (s) return JSON.parse(s); } catch (e) {}
    return clone(SEED.accounts || {});
  })();
  function saveAccounts() { try { sessionStorage.setItem(ACC_KEY, JSON.stringify(accounts)); } catch (e) {} }

  window.__mockReads = [];
  window.__mockDenied = [];
  window.__mockFsOps = [];
  window.__mockRuleChecks = 0;
  window.__mockBatchCommits = 0;
  window.__mockEventLog = [];
  window.__mockSnapDelays = window.__mockSnapDelays || {};   // { 'roles/uid-admin': 250 } — simulate listener race
  window.__mockListFailure = window.__mockListFailure || {}; // { posts: { once:true, code:'permission-denied', message:'...' } }

  /* ── rule engine (Firestore only) ── */
  const RULES = window.__WM_MOCK_RULES || null;
  const FS_ENGINE = (window.WMFirestoreRuleEngine && RULES && RULES.firestore)
    ? window.WMFirestoreRuleEngine.createEngine(RULES.firestore) : null;
  if (!FS_ENGINE) {
    console.error('[mock_firebase] Firestore rule engine/rules missing — refusing to run unenforced');
    throw new Error('mock_firebase: WMFirestoreRuleEngine and __WM_MOCK_RULES.firestore are required');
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
        while (accounts[uid]) uid = 'uid-new' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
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
     Cloud Firestore mock (rules-enforced via WMFirestoreRuleEngine)
     ══════════════════════════════════════════════════════════════════════ */
  function fsDenied(op, docPath) {
    recordDenied(op, docPath, 'PERMISSION_DENIED', 'firestore');
    const e = new Error('Firestore: PERMISSION_DENIED (' + op + ' ' + docPath + ')');
    e.code = 'permission-denied';
    return e;
  }
  function recordDenied(op, path, code, detail) { window.__mockDenied.push({ op: op, path: path || '', code: code || 'DENIED', detail: detail || '' }); }
  function fsCtx() { return { auth: authCtx(), now: Date.now(), docs: FS }; }
  function docsInCollection(colPath) {
    const prefix = colPath + '/';
    return Object.keys(FS).filter((p) => p.indexOf(prefix) === 0 && p.slice(prefix.length).indexOf('/') < 0);
  }
  function resolveSentinels(v, now) {
    if (v && typeof v === 'object') {
      if (v.__serverTs === true) return now;
      if (typeof v.__increment === 'number') return v.__increment; // handled by caller normally
      if (Array.isArray(v)) return v.map((x) => resolveSentinels(x, now));
      const out = {};
      Object.keys(v).forEach((k) => { out[k] = resolveSentinels(v[k], now); });
      return out;
    }
    return v;
  }

  /* ── onSnapshot listeners ── */
  let fsListeners = [];
  let listenerSeq = 0;
  function addFsListener(desc) {
    desc._id = ++listenerSeq;
    fsListeners.push(desc);
    const delay = (desc.kind === 'doc' && window.__mockSnapDelays && typeof window.__mockSnapDelays[desc.path] === 'number') ? window.__mockSnapDelays[desc.path] : 0;
    setTimeout(() => { try { desc.emit(); } catch (e) { /* ignore */ } }, delay);
    return function unsubscribe() { fsListeners = fsListeners.filter((l) => l._id !== desc._id); };
  }
  function notifyFsListeners(changedPath) {
    fsListeners.slice().forEach((l) => {
      const hit = l.kind === 'doc' ? l.path === changedPath : (String(changedPath || '').indexOf(l.colPath + '/') === 0);
      if (!hit) return;
      setTimeout(() => { try { l.emit(); } catch (e) { /* ignore */ } }, 0);
    });
  }

  function fsDocRef(docPath) {
    const id = docPath.split('/').pop();
    const snapOf = () => {
      const exists = Object.prototype.hasOwnProperty.call(FS, docPath);
      return { id: id, ref: ref, exists: exists, data: () => (exists ? clone(FS[docPath]) : undefined) };
    };
    const ref = {
      id: id,
      path: docPath,
      get() {
        window.__mockReads.push('fs:' + docPath);
        window.__mockRuleChecks++;
        const res = FS_ENGINE.checkGet(docPath, fsCtx());
        if (!res.allowed) return Promise.reject(fsDenied('get', docPath));
        return Promise.resolve(snapOf());
      },
      onSnapshot(cb, errCb) {
        return addFsListener({
          kind: 'doc', path: docPath,
          emit: () => {
            window.__mockReads.push('fs-snap:' + docPath);
            window.__mockEventLog.push({ type: 'snap', path: docPath, ts: Date.now() });
            window.__mockRuleChecks++;
            const res = FS_ENGINE.checkGet(docPath, fsCtx());
            if (!res.allowed) { if (typeof errCb === 'function') errCb(fsDenied('get', docPath)); return; }
            cb(snapOf());
          },
        });
      },
      set(data) {
        const clean = resolveSentinels(clone(data || {}), Date.now());
        const exists = Object.prototype.hasOwnProperty.call(FS, docPath);
        window.__mockRuleChecks++;
        const res = exists ? FS_ENGINE.checkUpdate(docPath, FS[docPath], clean, fsCtx()) : FS_ENGINE.checkCreate(docPath, clean, fsCtx());
        if (!res.allowed) return Promise.reject(fsDenied(exists ? 'update' : 'create', docPath));
        FS[docPath] = clean; persistDoc(docPath);
        window.__mockFsOps.push({ op: exists ? 'update' : 'create', path: docPath });
        notifyFsListeners(docPath);
        return Promise.resolve(snapOf());
      },
      update(patch) {
        if (!Object.prototype.hasOwnProperty.call(FS, docPath)) return Promise.reject(fsDenied('update', docPath));
        const before = FS[docPath];
        const after = clone(before);
        const now = Date.now();
        Object.keys(patch || {}).forEach((k) => {
          const pv = patch[k];
          if (pv && typeof pv === 'object' && typeof pv.__increment === 'number') after[k] = Number(after[k] || 0) + pv.__increment;
          else after[k] = resolveSentinels(clone(pv), now);
        });
        window.__mockRuleChecks++;
        const res = FS_ENGINE.checkUpdate(docPath, before, after, fsCtx());
        if (!res.allowed) return Promise.reject(fsDenied('update', docPath));
        FS[docPath] = after; persistDoc(docPath);
        window.__mockFsOps.push({ op: 'update', path: docPath, fields: Object.keys(patch || {}) });
        notifyFsListeners(docPath);
        return Promise.resolve();
      },
      delete() {
        if (!Object.prototype.hasOwnProperty.call(FS, docPath)) return Promise.reject(fsDenied('delete', docPath));
        window.__mockRuleChecks++;
        const res = FS_ENGINE.checkDelete(docPath, FS[docPath], fsCtx());
        if (!res.allowed) return Promise.reject(fsDenied('delete', docPath));
        delete FS[docPath]; persistDoc(docPath);
        window.__mockFsOps.push({ op: 'delete', path: docPath });
        notifyFsListeners(docPath);
        return Promise.resolve();
      },
      collection(sub) { return fsCollection(docPath + '/' + sub); },
    };
    return ref;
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
  function queryDocs(colPath, filters, orderBy, limit) {
    const keys = docsInCollection(colPath).filter((p) => filters.every((f) => matchFilter(FS[p], f)));
    let out = keys.map((p) => ({ id: p.split('/').pop(), path: p, data: clone(FS[p]) }));
    if (orderBy) out.sort((a, b) => { const c = cmpVal(a.data[orderBy.field], b.data[orderBy.field]); return orderBy.dir === 'desc' ? -c : c; });
    if (limit) out = out.slice(0, limit);
    return out;
  }
  function querySnap(colPath, out) {
    const snapDocs = out.map((d) => ({ id: d.id, exists: true, data: () => clone(d.data), ref: fsDocRef(d.path) }));
    return {
      docs: snapDocs, empty: snapDocs.length === 0, size: snapDocs.length,
      forEach(cb) { snapDocs.forEach(cb); },
    };
  }
  function queryFieldCount(filters) {
    const fields = [];
    filters.forEach((f) => { if (fields.indexOf(f.field) < 0) fields.push(f.field); });
    return fields;
  }
  function compositeIndexCovers(colPath, fields) {
    const group = colPath.split('/').pop();
    return (window.__WM_MOCK_INDEXES || []).some((ix) => {
      const cg = ix.collectionGroup || ix.collection || '';
      if (cg && cg !== group) return false;
      const names = (ix.fields || []).map((f) => f.fieldPath);
      return fields.every((f) => names.indexOf(f) >= 0);
    });
  }
  // Returns an Error when a query would be rejected BEFORE rules evaluation (missing index or forced failure).
  function queryPreError(colPath, filters) {
    if (window.__WM_MOCK_INDEX_MODE === 'strict') {
      const fields = queryFieldCount(filters);
      if (fields.length >= 2 && !compositeIndexCovers(colPath, fields)) {
        const e = new Error('The query requires an index. You can create it here: https://console.firebase.google.com/v1/r/project/windows-manual-for-developers/firestore/indexes?create_composite=' + encodeURIComponent(colPath + ':' + fields.join(',')));
        e.code = 'failed-precondition';
        return e;
      }
    }
    const forced = window.__mockListFailure && window.__mockListFailure[colPath];
    if (forced) {
      if (forced.once) delete window.__mockListFailure[colPath];
      const e = new Error(forced.message || ('Firestore: PERMISSION_DENIED (list ' + colPath + ')'));
      e.code = forced.code || 'permission-denied';
      return e;
    }
    return null;
  }
  function queryListAllowed(colPath, filters, out) {
    window.__mockRuleChecks++;
    const res = FS_ENGINE.checkListQuery
      ? FS_ENGINE.checkListQuery(colPath, filters, fsCtx())
      : FS_ENGINE.checkList(colPath, out.map((d) => ({ __id: d.id, data: d.data })), fsCtx());
    return !!res.allowed;
  }
  function runQuery(colPath, filters, orderBy, limit) {
    window.__mockReads.push('fs-list:' + colPath);
    window.__mockEventLog.push({ type: 'list', colPath: colPath, filters: filters.map((f) => ({ field: f.field, op: f.op, value: f.value })), ts: Date.now() });
    const preErr = queryPreError(colPath, filters);
    if (preErr) return Promise.reject(preErr);
    const out = queryDocs(colPath, filters, orderBy, limit);
    if (!queryListAllowed(colPath, filters, out)) return Promise.reject(fsDenied('list', colPath));
    return Promise.resolve(querySnap(colPath, out));
  }
  function makeQuery(colPath, filters, orderBy, limit) {
    return {
      where(field, op, value) { return makeQuery(colPath, filters.concat([{ field: field, op: op, value: value }]), orderBy, limit); },
      orderBy(field, dir) { return makeQuery(colPath, filters, { field: field, dir: dir || 'asc' }, limit); },
      limit(n) { return makeQuery(colPath, filters, orderBy, n); },
      get() { return runQuery(colPath, filters, orderBy, limit); },
      onSnapshot(cb, errCb) {
        return addFsListener({
          kind: 'query', colPath: colPath,
          emit: () => {
            window.__mockReads.push('fs-list-snap:' + colPath);
            window.__mockEventLog.push({ type: 'snap-query', colPath: colPath, ts: Date.now() });
            const preErr = queryPreError(colPath, filters);
            if (preErr) { if (typeof errCb === 'function') errCb(preErr); return; }
            const out = queryDocs(colPath, filters, orderBy, limit);
            if (!queryListAllowed(colPath, filters, out)) { if (typeof errCb === 'function') errCb(fsDenied('list', colPath)); return; }
            cb(querySnap(colPath, out));
          },
        });
      },
    };
  }
  function fsCollection(colPath) {
    colPath = String(colPath).split('/').filter(Boolean).join('/');
    const col = {
      id: colPath.split('/').pop(),
      path: colPath,
      doc(id) {
        if (id === undefined) id = 'auto' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
        return fsDocRef(colPath + '/' + id);
      },
      add(data) {
        const id = 'auto' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
        return fsDocRef(colPath + '/' + id).set(data).then(() => fsDocRef(colPath + '/' + id));
      },
      where(field, op, value) { return makeQuery(colPath, [{ field: field, op: op, value: value }], null, null); },
      orderBy(field, dir) { return makeQuery(colPath, [], { field: field, dir: dir || 'asc' }, null); },
      limit(n) { return makeQuery(colPath, [], null, n); },
      get() { return runQuery(colPath, [], null, null); },
      onSnapshot(cb, errCb) { return makeQuery(colPath, [], null, null).onSnapshot(cb, errCb); },
    };
    return col;
  }

  /* ── Firestore write batch (atomic, rules-evaluated like individual writes) ── */
  function makeBatch() {
    const ops = [];
    const batch = {
      set(ref, data) { ops.push({ type: 'set', ref: ref, data: data }); return batch; },
      update(ref, patch) { ops.push({ type: 'update', ref: ref, patch: patch }); return batch; },
      delete(ref) { ops.push({ type: 'delete', ref: ref }); return batch; },
      commit() {
        if (!ops.length) return Promise.resolve();
        // Evaluate every write against a working copy first (Firestore batches are atomic).
        const work = clone(FS);
        const stampedAt = Date.now();
        const ctxFor = () => ({ auth: authCtx(), now: stampedAt, docs: work });
        const log = [];
        for (let i = 0; i < ops.length; i++) {
          const op = ops[i];
          const docPath = String(op.ref.path || '');
          const exists = Object.prototype.hasOwnProperty.call(work, docPath);
          window.__mockRuleChecks++;
          if (op.type === 'set') {
            const clean = resolveSentinels(clone(op.data || {}), stampedAt);
            const res = exists ? FS_ENGINE.checkUpdate(docPath, work[docPath], clean, ctxFor()) : FS_ENGINE.checkCreate(docPath, clean, ctxFor());
            if (!res.allowed) return Promise.reject(fsDenied(exists ? 'update' : 'create', docPath));
            work[docPath] = clean;
            log.push({ op: exists ? 'update' : 'create', path: docPath });
          } else if (op.type === 'update') {
            if (!exists) return Promise.reject(fsDenied('update', docPath));
            const after = clone(work[docPath]);
            Object.keys(op.patch || {}).forEach((k) => {
              const pv = op.patch[k];
              if (pv && typeof pv === 'object' && typeof pv.__increment === 'number') after[k] = Number(after[k] || 0) + pv.__increment;
              else after[k] = resolveSentinels(clone(pv), stampedAt);
            });
            const res = FS_ENGINE.checkUpdate(docPath, work[docPath], after, ctxFor());
            if (!res.allowed) return Promise.reject(fsDenied('update', docPath));
            work[docPath] = after;
            log.push({ op: 'update', path: docPath, fields: Object.keys(op.patch || {}) });
          } else if (op.type === 'delete') {
            if (!exists) return Promise.reject(fsDenied('delete', docPath));
            const res = FS_ENGINE.checkDelete(docPath, work[docPath], ctxFor());
            if (!res.allowed) return Promise.reject(fsDenied('delete', docPath));
            delete work[docPath];
            log.push({ op: 'delete', path: docPath });
          }
        }
        // All writes allowed → apply them to the live mock store, then notify listeners once.
        log.forEach((entry) => {
          if (entry.op === 'delete') delete FS[entry.path];
          else FS[entry.path] = work[entry.path];
          markOv(entry.path);
          window.__mockFsOps.push(entry);
          notifyFsListeners(entry.path);
        });
        saveFs();
        window.__mockBatchCommits++;
        return Promise.resolve();
      },
    };
    return batch;
  }

  /* ── firebase namespace (Auth + Firestore only — no database()) ── */
  const appObj = { name: '[DEFAULT]' };
  const firestoreObj = {
    collection(pathStr) { return fsCollection(pathStr); },
    doc(pathStr) { return fsDocRef(String(pathStr).split('/').filter(Boolean).join('/')); },
    batch() { return makeBatch(); },
  };
  const firebase = {
    apps: [],
    initializeApp() { if (!firebase.apps.length) firebase.apps.push(appObj); return appObj; },
    app() { return appObj; },
    auth() { return authObj; },
    firestore() { return firestoreObj; },
  };
  firebase.auth.EmailAuthProvider = {
    credential(email, password) { return { providerId: 'password', email: String(email || ''), password: String(password || '') }; },
  };
  firebase.firestore.FieldValue = {
    serverTimestamp() { return { __serverTs: true }; },
    increment(n) { return { __increment: n }; },
  };
  window.firebase = firebase;

  /* ── test helpers (console-side changes bypass rules; listeners fire) ── */
  window.__mockFsGet = function (docPath) { return Object.prototype.hasOwnProperty.call(FS, docPath) ? clone(FS[docPath]) : null; };
  window.__mockFsDump = function (prefix) {
    if (!prefix) return clone(FS);
    const out = {};
    Object.keys(FS).forEach(function (k) { if (k.indexOf(prefix) === 0) out[k] = clone(FS[k]); });
    return out;
  };
  window.__mockFsSet = function (docPath, data) { FS[docPath] = clone(data); persistDoc(docPath); notifyFsListeners(docPath); };
  window.__mockFsDelete = function (docPath) { delete FS[docPath]; persistDoc(docPath); notifyFsListeners(docPath); };
  window.__mockClearOps = function () { window.__mockReads.length = 0; window.__mockDenied.length = 0; window.__mockFsOps.length = 0; };
})();

#!/usr/bin/env node
/* ==========================================================================
   Windows Manual For Developers — scripts/check_rules.js
   규칙 파일 문법/구조 검사 + 역할별 시뮬레이션 (RTDB + Cloud Firestore).
   · 규칙 파일은 저장소에 포함하지 않는다(비공개 보관). 기본 경로:
       ../../downloads/winmanual-database.rules.json
       ../../downloads/winmanual-firestore.rules
     WM_RULES_DIR 환경변수 또는 --rtdb / --firestore 인자로 바꿀 수 있다.
   · 실제 Firebase 접근 0 — 로컬 엔진(rule_engine.js, firestore_rule_engine.js)으로 평가.
   사용: node scripts/check_rules.js [--json-out PATH]
   ========================================================================== */
'use strict';

const fs = require('fs');
const path = require('path');

const HERE = __dirname;
const WORKSPACE = path.resolve(HERE, '..', '..', '..');
const RULES_DIR = process.env.WM_RULES_DIR || path.join(WORKSPACE, 'downloads');

const args = process.argv.slice(2);
function argVal(flag) { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] : null; }
const RTDB_PATH = argVal('--rtdb') || path.join(RULES_DIR, 'winmanual-database.rules.json');
const FS_PATH = argVal('--firestore') || path.join(RULES_DIR, 'winmanual-firestore.rules');
const JSON_OUT = argVal('--json-out');

const RTDB = require('./rule_engine.js');
const FS = require('./firestore_rule_engine.js');

const NOW = Date.now();
const T0 = NOW - 3 * 24 * 3600 * 1000;
const FUTURE = NOW + 3600 * 1000;
const TODAY = new Date(NOW).toISOString().slice(0, 10);

/* ─────────────────────────── 결과 집계 ─────────────────────────── */
const groups = {};
let totalPass = 0, totalFail = 0;
const failures = [];
let currentGroup = 'general';
function setGroup(g) { currentGroup = g; if (!groups[g]) groups[g] = { pass: 0, fail: 0 }; }
function check(name, cond, extra) {
  if (!groups[currentGroup]) groups[currentGroup] = { pass: 0, fail: 0 };
  if (cond) { groups[currentGroup].pass++; totalPass++; }
  else {
    groups[currentGroup].fail++; totalFail++;
    const msg = '[' + currentGroup + '] ' + name + (extra ? ' :: ' + extra : '');
    failures.push(msg);
    console.log('  FAIL ' + msg);
  }
  return !!cond;
}

function clone(v) { return JSON.parse(JSON.stringify(v)); }

/* ═══════════════════════════════════════════════════════════════════════
   PART 1. RTDB 규칙 문법/구조 검사
   ═══════════════════════════════════════════════════════════════════════ */
function scanDuplicateJsonKeys(text) {
  // 간단한 JSON 토큰 스캐너: 객체 범위마다 키 집합을 추적해 중복 키를 찾는다.
  const dups = [];
  let i = 0; const n = text.length;
  const stack = [];
  function readString() {
    let s = ''; i++;
    while (i < n && text[i] !== '"') {
      if (text[i] === '\\') { s += text[i] + (text[i + 1] || ''); i += 2; } else { s += text[i]; i++; }
    }
    i++; return s;
  }
  while (i < n) {
    const c = text[i];
    if (c === '{') { stack.push({ keys: new Set(), expectKey: true }); i++; continue; }
    if (c === '}') { stack.pop(); i++; continue; }
    if (c === '[') { stack.push({ array: true }); i++; continue; }
    if (c === ']') { stack.pop(); i++; continue; }
    if (c === ',') { const top = stack[stack.length - 1]; if (top && top.expectKey !== undefined) top.expectKey = true; i++; continue; }
    if (c === ':') { const top = stack[stack.length - 1]; if (top) top.expectKey = false; i++; continue; }
    if (c === '"') {
      const start = i;
      const s = readString();
      const top = stack[stack.length - 1];
      if (top && top.keys && top.expectKey) {
        if (top.keys.has(s)) dups.push(s);
        top.keys.add(s);
      }
      // skip rest of value is handled by loop
      i = i; // noop
      if (top && top.expectKey) { /* value follows */ }
      continue;
    }
    i++;
  }
  return dups;
}

function checkRtdbGrammar(rtdbRaw) {
  setGroup('grammar:rtdb');
  const size = Buffer.byteLength(rtdbRaw, 'utf8');
  check('RTDB rules file exists and is non-empty', rtdbRaw.length > 100, String(rtdbRaw.length));
  check('RTDB rules size < 256 KiB', size < 256 * 1024, size + ' bytes');
  let json = null;
  try { json = JSON.parse(rtdbRaw); check('RTDB rules is valid JSON', true); }
  catch (e) { check('RTDB rules is valid JSON', false, e.message); }
  if (!json) return { size, parsed: null };
  check('RTDB rules has top-level "rules" object', json && typeof json.rules === 'object' && json.rules !== null);

  const dupes = scanDuplicateJsonKeys(rtdbRaw);
  check('RTDB rules has zero duplicate JSON keys', dupes.length === 0, JSON.stringify(dupes.slice(0, 5)));

  const roots = json.rules || {};
  check('RTDB root .read is false', roots['.read'] === false, JSON.stringify(roots['.read']));
  check('RTDB root .write is false', roots['.write'] === false, JSON.stringify(roots['.write']));

  const ALLOWED_DOT = ['.read', '.write', '.validate', '.indexOn'];
  const wildcards = new Set();
  const errors = [];
  let nodeCount = 0;
  (function walk(node, p) {
    if (node === null || typeof node !== 'object' || Array.isArray(node)) { errors.push('non-object rule node at ' + (p || '/')); return; }
    nodeCount++;
    const wl = Object.keys(node).filter((k) => k.charAt(0) === '$');
    if (wl.length > 1) errors.push('multiple $wildcards (' + wl.join(', ') + ') at ' + (p || '/'));
    wl.forEach((w) => wildcards.add(w));
    Object.keys(node).forEach((k) => {
      if (k.charAt(0) === '.') {
        if (ALLOWED_DOT.indexOf(k) < 0) errors.push('unknown rule key "' + k + '" at ' + (p || '/'));
        const v = node[k];
        const okType = typeof v === 'boolean' || typeof v === 'string' || (k === '.indexOn' && Array.isArray(v));
        if (!okType) errors.push('bad value type for ' + k + ' at ' + (p || '/'));
        if (k !== '.indexOn' && typeof v === 'string') {
          if (v.trim() === '') errors.push('empty expression for ' + k + ' at ' + (p || '/'));
          if (/[\u0000-\u001F]/.test(v)) errors.push('control character in expression for ' + k + ' at ' + (p || '/'));
        }
        if ((k === '.read' || k === '.write') && v === true && (p || '') !== '' && p !== 'siteControl' && p !== 'shareLinks') {
          errors.push('unexpected unconditional ' + k + ' = true at ' + (p || '/'));
        }
      } else {
        if (k.charAt(0) === '$') { if (!/^\$[A-Za-z_][A-Za-z0-9_]*$/.test(k)) errors.push('invalid wildcard key "' + k + '" at ' + (p || '/')); }
        else if (/[.#$\[\]\s]/.test(k)) errors.push('invalid path key "' + k + '" at ' + (p || '/'));
        walk(node[k], (p ? p + '/' : '') + k);
      }
    });
  })(roots, '');

  check('RTDB rule tree structure valid', errors.length === 0, errors.slice(0, 5).join(' | '));
  check('RTDB rule nodes > 10', nodeCount > 10, String(nodeCount));

  // compile every expression with the RTDB engine compiler
  const wcList = Array.from(wildcards);
  let compileErrors = [];
  let exprCount = 0;
  (function walkExpr(node, p) {
    Object.keys(node).forEach((k) => {
      if (k.charAt(0) === '.') {
        const v = node[k];
        if ((k === '.read' || k === '.write' || k === '.validate') && typeof v === 'string') {
          exprCount++;
          const fn = RTDB.compileExpression(v, wcList);
          if (fn.__compileError) compileErrors.push((p || '/') + ' ' + k + ': ' + fn.__compileError.message);
          // every $wildcard referenced in the expression must exist in the rules
          const refs = v.match(/\$[A-Za-z_][A-Za-z0-9_]*/g) || [];
          refs.forEach((r) => { if (wildcards.has(r) === false) compileErrors.push((p || '/') + ' ' + k + ': undeclared wildcard ' + r); });
        }
      } else if (typeof node[k] === 'object' && node[k] !== null) walkExpr(node[k], (p ? p + '/' : '') + k);
    });
  })(roots, '');
  check('RTDB expressions compile (' + exprCount + ')', compileErrors.length === 0, compileErrors.slice(0, 5).join(' | '));

  // structural guarantees
  check('RTDB roles/$uid .write is false (Console-only)', roots.roles && roots.roles.$uid && roots.roles.$uid['.write'] === false, JSON.stringify(roots.roles && roots.roles.$uid && roots.roles.$uid['.write']));
  check('RTDB no .write: true anywhere', !/"\.write"\s*:\s*true/.test(rtdbRaw));
  check('RTDB siteControl .read is true (live banners)', roots.siteControl && roots.siteControl['.read'] === true);
  check('RTDB users has $other validate false', roots.users && roots.users.$uid && roots.users.$uid.$other && roots.users.$uid.$other['.validate'] === false);
  check('RTDB shareLinks $other validate false', roots.shareLinks && roots.shareLinks.$shareId && roots.shareLinks.$shareId.$other && roots.shareLinks.$shareId.$other['.validate'] === false);

  return { size, parsed: json, exprCount, nodeCount, wildcards: wcList };
}

/* ═══════════════════════════════════════════════════════════════════════
   PART 2. Cloud Firestore 규칙 문법/구조 검사
   ═══════════════════════════════════════════════════════════════════════ */
function checkFirestoreGrammar(fsRaw) {
  setGroup('grammar:firestore');
  const size = Buffer.byteLength(fsRaw, 'utf8');
  check('Firestore rules file exists and is non-empty', fsRaw.length > 100, String(fsRaw.length));
  check('Firestore rules size < 256 KiB', size < 256 * 1024, size + ' bytes');
  check('Firestore rules starts with rules_version 2', /^\s*rules_version\s*=\s*'2'\s*;/.test(fsRaw));
  check('Firestore rules declares service cloud.firestore', /service\s+cloud\.firestore\s*\{/.test(fsRaw));
  check('Firestore rules has no "allow ...: if true"', !/allow\s+[a-z,\s]+:\s*if\s+true\s*;/.test(fsRaw));
  let engine = null;
  try {
    engine = FS.createEngine(fsRaw);
    check('Firestore rules parse + compile', true);
  } catch (e) {
    check('Firestore rules parse + compile', false, e.message);
    return { size, engine: null };
  }
  const v = engine.validate();
  check('Firestore static validation zero errors', v.errors.length === 0, v.errors.slice(0, 8).join(' | '));
  check('Firestore functions > 10', v.functions > 10, String(v.functions));
  check('Firestore allow rules > 15', v.allows > 15, String(v.allows));
  check('Firestore match blocks >= 8', v.matches >= 8, String(v.matches));
  // no recursive functions (already rejected by engine) + no client-writable role mirror
  check('Firestore firestoreRoles is never client-writable', /match\s+\/firestoreRoles\/\{uid\}\s*\{[^}]*allow\s+create,\s*update,\s+delete:\s*if\s+false/s.test(fsRaw));
  check('Firestore logs are immutable (update/delete false)', /match\s+\/logs\/\{logId\}\s*\{[\s\S]*?allow\s+update,\s+delete:\s*if\s+false/.test(fsRaw));
  return { size, engine, stats: v };
}

/* ═══════════════════════════════════════════════════════════════════════
   PART 3. RTDB 역할별 시뮬레이션
   ═══════════════════════════════════════════════════════════════════════ */
function buildRtdbSeed() {
  const mkUser = (uid, email, name, extra) => Object.assign({
    email: email, displayName: name, status: 'approved', lang: 'en',
    restrictions: { canCreate: true, canShare: true, canEditOwn: true, banned: false, timeoutUntil: 0 },
    createdAt: T0, lastSeenAt: T0, lastUserAgent: 'Mozilla/5.0 Test',
    statusUpdatedAt: T0, statusUpdatedBy: 'uid-admin',
  }, extra || {});
  return {
    siteControl: { readOnly: false, lockdown: false, autoApproveSignup: false, dailyShareLimit: 3, maintenanceMessage: '' },
    roles: { 'uid-admin': 'admin', 'uid-sub': 'subadmin', 'uid-user': 'user', 'uid-banned': 'user', 'uid-noperm': 'user', 'uid-timed': 'user' },
    users: {
      'uid-admin': mkUser('uid-admin', 'admin@wm.test', 'Admin'),
      'uid-sub': mkUser('uid-sub', 'sub@wm.test', 'Sub'),
      'uid-user': mkUser('uid-user', 'user@wm.test', 'User'),
      'uid-banned': mkUser('uid-banned', 'banned@wm.test', 'Banned', { restrictions: { canCreate: true, canShare: true, canEditOwn: true, banned: true, timeoutUntil: 0 } }),
      'uid-noperm': mkUser('uid-noperm', 'noperm@wm.test', 'NoPerm', { restrictions: { canCreate: false, canShare: false, canEditOwn: false, banned: false, timeoutUntil: 0 } }),
      'uid-timed': mkUser('uid-timed', 'timed@wm.test', 'Timed', { restrictions: { canCreate: true, canShare: true, canEditOwn: true, banned: false, timeoutUntil: FUTURE } }),
      'uid-pending': mkUser('uid-pending', 'pending@wm.test', 'Pending', { status: 'pending' }),
    },
    shareQuota: { 'uid-user': { [TODAY]: 1 } },
    shareLinks: {
      sh_active_0001: { creatorUid: 'uid-user', postId: 'p1', createdAt: T0, deleted: false, deletedAt: 0, deletedBy: '', clickCount: 3, quotaDate: TODAY },
      sh_deleted_0002: { creatorUid: 'uid-user', postId: 'p1', createdAt: T0, deleted: true, deletedAt: T0, deletedBy: 'uid-admin', clickCount: 0, quotaDate: TODAY },
      sh_other_0003: { creatorUid: 'uid-banned', postId: 'p2', createdAt: T0, deleted: false, deletedAt: 0, deletedBy: '', clickCount: 0, quotaDate: TODAY },
    },
  };
}

function runRtdbSimulation(parsed) {
  const engine = RTDB.createEngine(parsed);
  const SEED = buildRtdbSeed();
  const EMAILS = {
    'uid-admin': 'admin@wm.test', 'uid-sub': 'sub@wm.test', 'uid-user': 'user@wm.test',
    'uid-banned': 'banned@wm.test', 'uid-noperm': 'noperm@wm.test', 'uid-timed': 'timed@wm.test', 'uid-pending': 'pending@wm.test',
  };
  const AUTH = {
    anon: null,
    pending: { uid: 'uid-pending', token: { email: EMAILS['uid-pending'] } },
    user: { uid: 'uid-user', token: { email: EMAILS['uid-user'] } },
    subadmin: { uid: 'uid-sub', token: { email: EMAILS['uid-sub'] } },
    admin: { uid: 'uid-admin', token: { email: EMAILS['uid-admin'] } },
  };
  const roleOfAuth = (roleKey) => roleKey;

  function read(roleKey, p, dbOverride) {
    const db = dbOverride || SEED;
    return engine.canRead(p, { auth: AUTH[roleKey], root: db, now: NOW });
  }
  function write(roleKey, p, val, dbOverride, opts) {
    const db = dbOverride || SEED;
    const ctx = { auth: AUTH[roleKey], root: db, now: NOW };
    if (opts && opts.postRoot) ctx.postRoot = opts.postRoot;
    return engine.checkWrite(p, val, ctx).allowed;
  }
  function expect(roleKey, name, actual, expected) {
    check(name, actual === expected, 'expected ' + expected + ' got ' + actual);
  }
  const edit = (obj, patch) => Object.assign({}, clone(obj), patch);

  const S = SEED;

  // ── anon ────────────────────────────────────────────────────────────
  setGroup('rtdb:anon');
  expect('anon', 'read siteControl', read('anon', 'siteControl'), true);
  expect('anon', 'read shareLinks (public share resolution)', read('anon', 'shareLinks/sh_active_0001'), true);
  expect('anon', 'read users denied', read('anon', 'users/uid-user'), false);
  expect('anon', 'read roles denied', read('anon', 'roles/uid-user'), false);
  expect('anon', 'read shareQuota denied', read('anon', 'shareQuota/uid-user/' + TODAY), false);
  expect('anon', 'write siteControl denied', write('anon', 'siteControl/readOnly', true), false);
  expect('anon', 'create user denied', write('anon', 'users/uid-new', S.users['uid-user']), false);
  expect('anon', 'create shareLink denied', write('anon', 'shareLinks/sh_anon_0001', { creatorUid: 'uid-user', postId: 'p1', createdAt: NOW, deleted: false, deletedAt: 0, deletedBy: '', clickCount: 0, quotaDate: TODAY }), false);
  expect('anon', 'increment clickCount on link allowed', write('anon', 'shareLinks/sh_active_0001', edit(S.shareLinks.sh_active_0001, { clickCount: 4 })), true);
  expect('anon', 'increment clickCount on deleted link denied', write('anon', 'shareLinks/sh_deleted_0002', edit(S.shareLinks.sh_deleted_0002, { clickCount: 1 })), false);
  expect('anon', 'increment clickCount by 2 denied', write('anon', 'shareLinks/sh_active_0001', edit(S.shareLinks.sh_active_0001, { clickCount: 5 })), false);
  expect('anon', 'increment clickCount on deleted link (1st on deleted) denied', write('anon', 'shareLinks/sh_deleted_0002', edit(S.shareLinks.sh_deleted_0002, { clickCount: 1 })), false);
  expect('anon', 'soft delete link denied', write('anon', 'shareLinks/sh_active_0001', edit(S.shareLinks.sh_active_0001, { deleted: true, deletedAt: NOW, deletedBy: 'uid-user' })), false);
  expect('anon', 'write shareQuota denied', write('anon', 'shareQuota/uid-user/' + TODAY, 2), false);
  expect('anon', 'write user lang denied', write('anon', 'users/uid-user/lang', 'ko'), false);

  // ── pending ─────────────────────────────────────────────────────────
  setGroup('rtdb:pending');
  const pend = S.users['uid-pending'];
  expect('pending', 'read own profile', read('pending', 'users/uid-pending'), true);
  expect('pending', 'read another profile denied', read('pending', 'users/uid-user'), false);
  expect('pending', 'read siteControl', read('pending', 'siteControl'), true);
  expect('pending', 'read own shareQuota', read('pending', 'shareQuota/uid-pending/' + TODAY), true);
  expect('pending', 'read other shareQuota denied', read('pending', 'shareQuota/uid-user/' + TODAY), false);
  expect('pending', 'read roles denied (no entry)', read('pending', 'roles/uid-admin'), false);
  expect('pending', 'self approve denied (write status approved)', write('pending', 'users/uid-pending', edit(pend, { status: 'approved' })), false);
  expect('pending', 'own lang change allowed while pending', write('pending', 'users/uid-pending', edit(pend, { lang: 'ko' })), true);
  expect('pending', 'create shareLink denied while pending', write('pending', 'shareLinks/sh_pend_0001', { creatorUid: 'uid-pending', postId: 'p1', createdAt: NOW, deleted: false, deletedAt: 0, deletedBy: '', clickCount: 0, quotaDate: TODAY }), false);
  expect('pending', 'shareQuota increment denied while pending', write('pending', 'shareQuota/uid-pending/' + TODAY, 1), false);

  // ── user ────────────────────────────────────────────────────────────
  setGroup('rtdb:user');
  const user = S.users['uid-user'];
  expect('user', 'read own profile', read('user', 'users/uid-user'), true);
  expect('user', 'read other profile denied', read('user', 'users/uid-banned'), false);
  expect('user', 'read own role', read('user', 'roles/uid-user'), true);
  expect('user', 'read admin role denied', read('user', 'roles/uid-admin'), false);
  expect('user', 'read own quota', read('user', 'shareQuota/uid-user/' + TODAY), true);
  expect('user', 'read shareLinks', read('user', 'shareLinks/sh_active_0001'), true);
  expect('user', 'write own lang allowed', write('user', 'users/uid-user', edit(user, { lang: 'ko' })), true);
  expect('user', 'write own lastSeenAt allowed', write('user', 'users/uid-user', edit(user, { lastSeenAt: NOW })), true);
  expect('user', 'change own email denied', write('user', 'users/uid-user', edit(user, { email: 'hacker@evil.test' })), false);
  expect('user', 'change own createdAt denied', write('user', 'users/uid-user', edit(user, { createdAt: T0 - 1 })), false);
  expect('user', 'self reject denied (status change)', write('user', 'users/uid-user', edit(user, { status: 'rejected' })), false);
  expect('user', 'self reject denied', write('user', 'users/uid-user', edit(user, { status: 'rejected' })), false);
  expect('user', 'self grant restriction change denied', write('user', 'users/uid-user', edit(user, { restrictions: { canCreate: false, canShare: true, canEditOwn: true, banned: false, timeoutUntil: 0 } })), false);
  expect('user', 'write another user profile denied', write('user', 'users/uid-banned', edit(S.users['uid-banned'], { status: 'approved' })), false);
  expect('user', 'write roles denied (Console-only)', write('user', 'roles/uid-user', 'admin'), false);
  expect('user', 'write siteControl denied', write('user', 'siteControl/readOnly', true), false);
  expect('user', 'write siteControl full object denied', write('user', 'siteControl', edit(S.siteControl, { dailyShareLimit: 99 })), false);
  expect('user', 'quota increment 1→2 allowed (limit 3)', write('user', 'shareQuota/uid-user/' + TODAY, 2), true);
  expect('user', 'quota increment 2→3 allowed (reaches limit 3)', write('user', 'shareQuota/uid-user/' + TODAY, 3, Object.assign({}, S, { shareQuota: { 'uid-user': { [TODAY]: 2 } } })), true);
  expect('user', 'quota increment 1→4 over limit denied', write('user', 'shareQuota/uid-user/' + TODAY, 4), false);
  expect('user', 'quota first write 0→1 allowed (new date)', write('user', 'shareQuota/uid-user/2099-01-01', 1), true);
  expect('user', 'quota first write starting at 2 denied', write('user', 'shareQuota/uid-user/2099-01-01', 2), false);
  expect('user', 'quota skip 1→3 denied', write('user', 'shareQuota/uid-user/' + TODAY, 3), false);
  expect('user', 'user cannot write other quota', write('user', 'shareQuota/uid-banned/' + TODAY, 1), false);
  expect('user', 'create shareLink allowed', write('user', 'shareLinks/sh_user_0001', { creatorUid: 'uid-user', postId: 'p1', createdAt: NOW, deleted: false, deletedAt: 0, deletedBy: '', clickCount: 0, quotaDate: TODAY }), true);
  expect('user', 'create shareLink with spoofed creatorUid denied', write('user', 'shareLinks/sh_user_0002', { creatorUid: 'uid-admin', postId: 'p1', createdAt: NOW, deleted: false, deletedAt: 0, deletedBy: '', clickCount: 0, quotaDate: TODAY }), false);
  expect('user', 'create shareLink with clickCount 5 denied', write('user', 'shareLinks/sh_user_0003', { creatorUid: 'uid-user', postId: 'p1', createdAt: NOW, deleted: false, deletedAt: 0, deletedBy: '', clickCount: 5, quotaDate: TODAY }), false);
  expect('user', 'create shareLink deleted=true denied', write('user', 'shareLinks/sh_user_0004', { creatorUid: 'uid-user', postId: 'p1', createdAt: NOW, deleted: true, deletedAt: 0, deletedBy: '', clickCount: 0, quotaDate: TODAY }), false);
  expect('user', 'create shareLink missing fields denied', write('user', 'shareLinks/sh_user_0005', { creatorUid: 'uid-user', postId: 'p1', createdAt: NOW }), false);
  expect('user', 'create shareLink bad id key denied', write('user', 'shareLinks/ab', { creatorUid: 'uid-user', postId: 'p1', createdAt: NOW, deleted: false, deletedAt: 0, deletedBy: '', clickCount: 0, quotaDate: TODAY }), false);
  expect('user', 'soft delete own shareLink allowed', write('user', 'shareLinks/sh_active_0001', edit(S.shareLinks.sh_active_0001, { deleted: true, deletedAt: NOW, deletedBy: 'uid-user' })), true);
  expect('user', 'soft delete other user link denied', write('user', 'shareLinks/sh_other_0003', edit(S.shareLinks.sh_other_0003, { deleted: true, deletedAt: NOW, deletedBy: 'uid-user' })), false);
  expect('user', 'restore own link allowed', write('user', 'shareLinks/sh_deleted_0002', edit(S.shareLinks.sh_deleted_0002, { deleted: false, deletedAt: 0, deletedBy: '' })), true);
  expect('user', 'restore other user link denied', write('user', 'shareLinks/sh_other_0003', edit(S.shareLinks.sh_other_0003, { deleted: false, deletedAt: 0, deletedBy: '' }), Object.assign({}, S, { shareLinks: Object.assign({}, S.shareLinks, { sh_other_0003: edit(S.shareLinks.sh_other_0003, { deleted: true, deletedAt: T0, deletedBy: 'uid-admin' }) }) })), false);
  expect('user', 'hard delete shareLink denied', write('user', 'shareLinks/sh_active_0001', null), false);
  expect('user', 'click increment while editing creatorUid denied', write('user', 'shareLinks/sh_active_0001', edit(S.shareLinks.sh_active_0001, { clickCount: 4, creatorUid: 'uid-user2' })), false);

  // restricted user variants
  setGroup('rtdb:user');
  const bannedAuth = { uid: 'uid-banned', token: { email: EMAILS['uid-banned'] } };
  const nopermAuth = { uid: 'uid-noperm', token: { email: EMAILS['uid-noperm'] } };
  const timedAuth = { uid: 'uid-timed', token: { email: EMAILS['uid-timed'] } };
  expect('user', 'banned user quota increment denied', engine.checkWrite('shareQuota/uid-banned/' + TODAY, 1, { auth: bannedAuth, root: S, now: NOW }).allowed, false);
  expect('user', 'banned user create shareLink denied', engine.checkWrite('shareLinks/sh_banned_0001', { creatorUid: 'uid-banned', postId: 'p1', createdAt: NOW, deleted: false, deletedAt: 0, deletedBy: '', clickCount: 0, quotaDate: TODAY }, { auth: bannedAuth, root: S, now: NOW }).allowed, false);
  expect('user', 'canShare=false user quota increment denied', engine.checkWrite('shareQuota/uid-noperm/' + TODAY, 1, { auth: nopermAuth, root: S, now: NOW }).allowed, false);
  expect('user', 'canShare=false user create shareLink denied', engine.checkWrite('shareLinks/sh_noperm_0001', { creatorUid: 'uid-noperm', postId: 'p1', createdAt: NOW, deleted: false, deletedAt: 0, deletedBy: '', clickCount: 0, quotaDate: TODAY }, { auth: nopermAuth, root: S, now: NOW }).allowed, false);
  expect('user', 'timed-out user quota increment denied', engine.checkWrite('shareQuota/uid-timed/' + TODAY, 1, { auth: timedAuth, root: S, now: NOW }).allowed, false);
  expect('user', 'readOnly blocks quota increment', engine.checkWrite('shareQuota/uid-user/' + TODAY, 2, { auth: AUTH.user, root: Object.assign({}, S, { siteControl: edit(S.siteControl, { readOnly: true }) }), now: NOW }).allowed, false);
  expect('user', 'lockdown blocks quota increment', engine.checkWrite('shareQuota/uid-user/' + TODAY, 2, { auth: AUTH.user, root: Object.assign({}, S, { siteControl: edit(S.siteControl, { lockdown: true }) }), now: NOW }).allowed, false);
  expect('user', 'readOnly blocks shareLink create', engine.checkWrite('shareLinks/sh_user_0006', { creatorUid: 'uid-user', postId: 'p1', createdAt: NOW, deleted: false, deletedAt: 0, deletedBy: '', clickCount: 0, quotaDate: TODAY }, { auth: AUTH.user, root: Object.assign({}, S, { siteControl: edit(S.siteControl, { readOnly: true }) }), now: NOW }).allowed, false);
  expect('user', 'lockdown blocks shareLink create', engine.checkWrite('shareLinks/sh_user_0007', { creatorUid: 'uid-user', postId: 'p1', createdAt: NOW, deleted: false, deletedAt: 0, deletedBy: '', clickCount: 0, quotaDate: TODAY }, { auth: AUTH.user, root: Object.assign({}, S, { siteControl: edit(S.siteControl, { lockdown: true }) }), now: NOW }).allowed, false);
  expect('user', 'lockdown blocks anon click increment', engine.checkWrite('shareLinks/sh_active_0001', edit(S.shareLinks.sh_active_0001, { clickCount: 4 }), { auth: null, root: Object.assign({}, S, { siteControl: edit(S.siteControl, { lockdown: true }) }), now: NOW }).allowed, false);

  // signup rules (roles/user self-create)
  setGroup('rtdb:user');
  const signup = (uid, email, patch) => edit({
    email: email, displayName: 'New Kid', status: 'pending', lang: 'en',
    restrictions: { canCreate: true, canShare: true, canEditOwn: true, banned: false, timeoutUntil: 0 },
    createdAt: NOW, lastSeenAt: NOW, lastUserAgent: 'Mozilla/5.0 Test',
  }, patch || {});
  const newAuth = { uid: 'uid-new', token: { email: 'new@wm.test' } };
  expect('user', 'signup: self create pending allowed', engine.checkWrite('users/uid-new', signup('uid-new', 'new@wm.test'), { auth: newAuth, root: S, now: NOW }).allowed, true);
  expect('user', 'signup: self create approved denied (autoApprove off)', engine.checkWrite('users/uid-new', signup('uid-new', 'new@wm.test', { status: 'approved' }), { auth: newAuth, root: S, now: NOW }).allowed, false);
  const S_AUTO = Object.assign({}, S, { siteControl: edit(S.siteControl, { autoApproveSignup: true }) });
  expect('user', 'signup: self create approved allowed when autoApprove on', engine.checkWrite('users/uid-new', signup('uid-new', 'new@wm.test', { status: 'approved' }), { auth: newAuth, root: S_AUTO, now: NOW }).allowed, true);
  expect('user', 'signup: create for another uid denied', engine.checkWrite('users/uid-other', signup('uid-other', 'new@wm.test'), { auth: newAuth, root: S, now: NOW }).allowed, false);
  expect('user', 'signup: email mismatch denied', engine.checkWrite('users/uid-new', signup('uid-new', 'other@wm.test'), { auth: newAuth, root: S, now: NOW }).allowed, false);
  expect('user', 'signup: self-granted restrictions denied', engine.checkWrite('users/uid-new', signup('uid-new', 'new@wm.test', { restrictions: { canCreate: false, canShare: true, canEditOwn: true, banned: false, timeoutUntil: 0 } }), { auth: newAuth, root: S, now: NOW }).allowed, false);
  expect('user', 'signup: extra unknown field denied', engine.checkWrite('users/uid-new', Object.assign(signup('uid-new', 'new@wm.test'), { role: 'admin' }), { auth: newAuth, root: S, now: NOW }).allowed, false);

  // ── subadmin ────────────────────────────────────────────────────────
  setGroup('rtdb:subadmin');
  expect('subadmin', 'read all users', read('subadmin', 'users'), true);
  expect('subadmin', 'read all roles', read('subadmin', 'roles'), true);
  expect('subadmin', 'read all quotas', read('subadmin', 'shareQuota'), true);
  expect('subadmin', 'read siteControl', read('subadmin', 'siteControl'), true);
  expect('subadmin', 'approve pending user allowed', write('subadmin', 'users/uid-pending', edit(S.users['uid-pending'], { status: 'approved', statusUpdatedAt: NOW, statusUpdatedBy: 'uid-sub' })), true);
  expect('subadmin', 'reject pending user allowed', write('subadmin', 'users/uid-pending', edit(S.users['uid-pending'], { status: 'rejected', statusUpdatedAt: NOW, statusUpdatedBy: 'uid-sub' })), true);
  expect('subadmin', 'restrict plain user (ban) allowed', write('subadmin', 'users/uid-user', edit(S.users['uid-user'], { restrictions: { canCreate: true, canShare: true, canEditOwn: true, banned: true, timeoutUntil: 0 } })), true);
  expect('subadmin', 'change email of user denied', write('subadmin', 'users/uid-user', edit(S.users['uid-user'], { email: 'x@evil.test' })), false);
  expect('subadmin', 'change displayName of user denied', write('subadmin', 'users/uid-user', edit(S.users['uid-user'], { displayName: 'Renamed' })), false);
  expect('subadmin', 'modify admin account denied', write('subadmin', 'users/uid-admin', edit(S.users['uid-admin'], { status: 'rejected' })), false);
  expect('subadmin', 'ban admin account denied', write('subadmin', 'users/uid-admin', edit(S.users['uid-admin'], { restrictions: { canCreate: false, canShare: false, canEditOwn: false, banned: true, timeoutUntil: 0 } })), false);
  expect('subadmin', 'modify another subadmin denied', write('subadmin', 'users/uid-sub', edit(S.users['uid-sub'], { status: 'rejected' })), true === false ? true : false);
  expect('subadmin', 'write own role denied', write('subadmin', 'roles/uid-sub', 'admin'), false);
  expect('subadmin', 'write siteControl denied', write('subadmin', 'siteControl/readOnly', true), false);
  expect('subadmin', 'write siteControl full denied', write('subadmin', 'siteControl', edit(S.siteControl, { dailyShareLimit: 50 })), false);
  expect('subadmin', 'write dailyShareLimit denied', write('subadmin', 'siteControl/dailyShareLimit', 50), false);
  expect('subadmin', 'increment other user quota denied', write('subadmin', 'shareQuota/uid-user/' + TODAY, 2), false);
  expect('subadmin', 'soft delete any shareLink allowed', write('subadmin', 'shareLinks/sh_other_0003', edit(S.shareLinks.sh_other_0003, { deleted: true, deletedAt: NOW, deletedBy: 'uid-sub' })), true);
  expect('subadmin', 'restore shareLink allowed', write('subadmin', 'shareLinks/sh_deleted_0002', edit(S.shareLinks.sh_deleted_0002, { deleted: false, deletedAt: 0, deletedBy: '' })), true);
  expect('subadmin', 'hard delete shareLink denied', write('subadmin', 'shareLinks/sh_active_0001', null), false);
  expect('subadmin', 'create shareLink allowed (approved, canShare)', write('subadmin', 'shareLinks/sh_sub_0001', { creatorUid: 'uid-sub', postId: 'p1', createdAt: NOW, deleted: false, deletedAt: 0, deletedBy: '', clickCount: 0, quotaDate: TODAY }), true);

  // ── admin ───────────────────────────────────────────────────────────
  setGroup('rtdb:admin');
  expect('admin', 'read all users', read('admin', 'users'), true);
  expect('admin', 'read all roles', read('admin', 'roles'), true);
  expect('admin', 'read all quotas', read('admin', 'shareQuota'), true);
  expect('admin', 'write siteControl allowed', write('admin', 'siteControl', edit(S.siteControl, { readOnly: true, dailyShareLimit: 10 })), true);
  expect('admin', 'write siteControl dailyShareLimit allowed', write('admin', 'siteControl/dailyShareLimit', 10), true);
  expect('admin', 'write siteControl invalid dailyShareLimit 999 denied', write('admin', 'siteControl/dailyShareLimit', 999), false);
  expect('admin', 'write siteControl invalid type denied', write('admin', 'siteControl/lockdown', 'yes'), false);
  expect('admin', 'write siteControl unknown field denied', write('admin', 'siteControl', Object.assign(edit(S.siteControl, {}), { hacked: true })), false);
  expect('admin', 'toggle autoApproveSignup allowed', write('admin', 'siteControl/autoApproveSignup', true), true);
  expect('admin', 'write maintenanceMessage allowed', write('admin', 'siteControl/maintenanceMessage', 'Under maintenance'), true);
  expect('admin', 'write maintenanceMessage too long denied', write('admin', 'siteControl/maintenanceMessage', 'x'.repeat(501)), false);
  expect('admin', 'write roles denied (Console-only even for admin)', write('admin', 'roles/uid-user', 'admin'), false);
  expect('admin', 'approve any user allowed', write('admin', 'users/uid-pending', edit(S.users['uid-pending'], { status: 'approved', statusUpdatedAt: NOW, statusUpdatedBy: 'uid-admin' })), true);
  expect('admin', 'modify admin account allowed', write('admin', 'users/uid-admin', edit(S.users['uid-admin'], { displayName: 'Head Admin' })), true);
  expect('admin', 'admin invalid status value denied (validate)', write('admin', 'users/uid-user', edit(S.users['uid-user'], { status: 'superuser' })), false);
  expect('admin', 'admin unknown user field denied (validate)', write('admin', 'users/uid-user', Object.assign(edit(S.users['uid-user'], {}), { superPower: true })), false);
  expect('admin', 'reset own quota allowed', write('admin', 'shareQuota/uid-user/' + TODAY, 0), true);
  expect('admin', 'hard delete shareLink allowed', write('admin', 'shareLinks/sh_active_0001', null), true);
  expect('admin', 'read shareLinks', read('admin', 'shareLinks'), true);

  // quotas
  const allExpected = Object.values(groups).reduce((acc, g) => acc + g.pass + g.fail, 0);
  return allExpected;
}

/* ═══════════════════════════════════════════════════════════════════════
   PART 4. Cloud Firestore 역할별 시뮬레이션
   ═══════════════════════════════════════════════════════════════════════ */
function buildFsSeed() {
  const mkState = (extra) => Object.assign({ status: 'approved', canCreate: true, canShare: true, canEditOwn: true, banned: false, timeoutUntil: 0, updatedAt: T0, updatedBy: 'uid-admin' }, extra || {});
  const mkPost = (authorUid, extra) => Object.assign({
    authorUid: authorUid, authorName: 'Jeong Jae Yun', category: 'bcd', shell: 'cmd', tags: ['bcdedit'],
    title_en: 'Title EN', title_ko: '제목 KO', summary_en: 'Summary', summary_ko: '요약',
    body_en: 'Body EN text', body_ko: '본문 KO', codeBlocks: [], toolLinks: [], confer: [], qa: [],
    viewCount: 0, copyCount: 0, deleted: false, deletedAt: 0, deletedBy: '', createdAt: T0, updatedAt: T0,
  }, extra || {});
  return {
    docs: {
      'firestoreRoles/uid-admin': { role: 'admin' },
      'firestoreRoles/uid-sub': { role: 'subadmin' },
      'firestoreRoles/uid-user': { role: 'user' },
      'firestoreRoles/uid-other': { role: 'user' },
      'firestoreRoles/uid-banned': { role: 'user' },
      'firestoreRoles/uid-noperm': { role: 'user' },
      'firestoreRoles/uid-timed': { role: 'user' },
      'userStates/uid-admin': mkState(),
      'userStates/uid-sub': mkState(),
      'userStates/uid-user': mkState(),
      'userStates/uid-other': mkState(),
      'userStates/uid-banned': mkState({ banned: true }),
      'userStates/uid-noperm': mkState({ canCreate: false, canShare: false, canEditOwn: false }),
      'userStates/uid-timed': mkState({ timeoutUntil: FUTURE }),
      'userStates/uid-pending': mkState({ status: 'pending' }),
      'siteControl/state': { readOnly: false, lockdown: false, autoApproveSignup: false, dailyShareLimit: 3, maintenanceMessage: '', updatedAt: T0, updatedBy: 'uid-admin' },
      'posts/p1': mkPost('uid-user', { viewCount: 2 }),
      'posts/p2-del': mkPost('uid-user', { deleted: true, deletedAt: T0, deletedBy: 'uid-admin', updatedAt: T0 }),
      'posts/p3-other': mkPost('uid-other'),
    },
  };
}

function runFsSimulation(fsEngine) {
  const SEED = buildFsSeed();
  const NOW2 = Date.now();
  const EMAILS = {
    'uid-admin': 'admin@wm.test', 'uid-sub': 'sub@wm.test', 'uid-user': 'user@wm.test', 'uid-other': 'other@wm.test',
    'uid-banned': 'banned@wm.test', 'uid-noperm': 'noperm@wm.test', 'uid-timed': 'timed@wm.test', 'uid-pending': 'pending@wm.test',
  };
  const AUTH = {
    anon: null,
    pending: { uid: 'uid-pending', token: { email: EMAILS['uid-pending'] } },
    user: { uid: 'uid-user', token: { email: EMAILS['uid-user'] } },
    other: { uid: 'uid-other', token: { email: EMAILS['uid-other'] } },
    banned: { uid: 'uid-banned', token: { email: EMAILS['uid-banned'] } },
    noperm: { uid: 'uid-noperm', token: { email: EMAILS['uid-noperm'] } },
    timed: { uid: 'uid-timed', token: { email: EMAILS['uid-timed'] } },
    subadmin: { uid: 'uid-sub', token: { email: EMAILS['uid-sub'] } },
    admin: { uid: 'uid-admin', token: { email: EMAILS['uid-admin'] } },
  };
  const ctx = (roleKey, docsOverride) => ({ auth: AUTH[roleKey], now: NOW2, docs: docsOverride || SEED.docs });
  const get = (roleKey, p, docs) => fsEngine.checkGet(p, ctx(roleKey, docs)).allowed;
  const create = (roleKey, p, data, docs) => fsEngine.checkCreate(p, data, ctx(roleKey, docs)).allowed;
  const update = (roleKey, p, after, docs) => {
    const d = docs || SEED.docs;
    return fsEngine.checkUpdate(p, d[p], after, ctx(roleKey, d)).allowed;
  };
  const del = (roleKey, p, docs) => {
    const d = docs || SEED.docs;
    return fsEngine.checkDelete(p, d[p], ctx(roleKey, d)).allowed;
  };
  function expect(roleKey, name, actual, expected) {
    check(name, actual === expected, 'expected ' + expected + ' got ' + actual);
  }
  const edit = (obj, patch) => Object.assign({}, clone(obj), patch);
  const D = SEED.docs;

  const mkPost = (authorUid, extra) => edit(D['posts/p1'], Object.assign({
    authorUid: authorUid, authorName: 'Tester', viewCount: 0, copyCount: 0,
    createdAt: NOW2, updatedAt: NOW2,
  }, extra || {}));
  const mkCodeLog = (extra) => Object.assign({
    postId: 'p1', postTitle: 'Title', code: 'bcdedit /enum', shell: 'cmd',
    recoveryOption: 'recoverable', recoveryCode: 'bcdedit /deletevalue {current} safeboot',
    copiedAt: NOW2, userAgent: 'Mozilla/5.0 Test', cookieId: 'cookie-abc-12345',
  }, extra || {});
  const mkViewLog = (extra) => Object.assign({
    postId: 'p1', postTitle: 'Title', shareId: '', viewedAt: NOW2,
    userAgent: 'Mozilla/5.0 Test', cookieId: 'cookie-abc-12345',
  }, extra || {});
  const mkVisit = (visitorUid, extra) => Object.assign({
    shareId: 'sh_active_0001', postId: 'p1', creatorUid: 'uid-user', visitorUid: visitorUid,
    cookieId: 'cookie-abc-12345', visitedAt: NOW2, userAgent: 'Mozilla/5.0 Test', referrer: '',
  }, extra || {});
  const mkLog = (uid, email, role, action, extra) => Object.assign({
    actorUid: uid, actorEmail: email, actorRole: role, action: action,
    targetType: 'post', targetId: 'p1', meta: '{}', userAgent: 'Mozilla/5.0 Test',
    cookieId: 'cookie-abc-12345', createdAt: NOW2,
  }, extra || {});
  const mkState = (extra) => Object.assign({
    status: 'approved', canCreate: true, canShare: true, canEditOwn: true, banned: false,
    timeoutUntil: 0, updatedAt: NOW2, updatedBy: 'uid-admin',
  }, extra || {});
  const mkControl = (extra) => Object.assign({
    readOnly: false, lockdown: false, autoApproveSignup: false, dailyShareLimit: 5,
    maintenanceMessage: '', updatedAt: NOW2, updatedBy: 'uid-admin',
  }, extra || {});

  /* ── anon ── */
  setGroup('fs:anon');
  expect('anon', 'get live post', get('anon', 'posts/p1'), true);
  expect('anon', 'get soft-deleted post denied', get('anon', 'posts/p2-del'), false);
  expect('anon', 'get post during lockdown denied', get('anon', 'posts/p1', edit(D, { 'siteControl/state': mkControl({ lockdown: true }) })), false);
  expect('anon', 'create post denied', create('anon', 'posts/p-new', mkPost('uid-user')), false);
  expect('anon', 'update post viewCount denied', update('anon', 'posts/p1', edit(D['posts/p1'], { viewCount: 3 })), false);
  expect('anon', 'delete post denied', del('anon', 'posts/p1'), false);
  expect('anon', 'read logs denied', get('anon', 'logs/l1', Object.assign({}, D, { 'logs/l1': mkLog('', '', 'anon', 'auth.signin_failed') })), false);
  expect('anon', 'read firestoreRoles denied', get('anon', 'firestoreRoles/uid-user'), false);
  expect('anon', 'read userStates denied', get('anon', 'userStates/uid-user'), false);
  expect('anon', 'read siteControl state denied', get('anon', 'siteControl/state'), false);
  expect('anon', 'write siteControl state denied', create('anon', 'siteControl/state', mkControl()), false);
  expect('anon', 'create shareVisit as anon allowed', create('anon', 'shareVisits/v-anon-1', mkVisit('')), true);
  expect('anon', 'create shareVisit with spoofed visitorUid denied', create('anon', 'shareVisits/v-anon-2', mkVisit('uid-user')), false);
  expect('anon', 'create shareVisit during lockdown denied', create('anon', 'shareVisits/v-anon-3', mkVisit(''), edit(D, { 'siteControl/state': mkControl({ lockdown: true }) })), false);
  expect('anon', 'create auth.signin_failed log allowed', create('anon', 'logs/l-anon-1', mkLog('', '', 'anon', 'auth.signin_failed')), true);
  expect('anon', 'create auth.signin_failed log with actorUid denied', create('anon', 'logs/l-anon-2', mkLog('uid-user', '', 'anon', 'auth.signin_failed')), false);
  expect('anon', 'create admin.action log denied', create('anon', 'logs/l-anon-3', mkLog('', '', 'anon', 'admin.lockdown')), false);
  expect('anon', 'create activity log denied', create('anon', 'users/uid-user/activity_views/v1', mkViewLog()), false);
  expect('anon', 'read userStates via get denied (activity read path)', get('anon', 'users/uid-user/activity_views/v1'), false);

  /* ── pending ── */
  setGroup('fs:pending');
  expect('pending', 'get live post', get('pending', 'posts/p1'), true);
  expect('pending', 'create post denied', create('pending', 'posts/p-new', mkPost('uid-pending')), false);
  expect('pending', 'update own viewCount allowed (signed-in counter)', update('pending', 'posts/p1', edit(D['posts/p1'], { viewCount: 3 })), true);
  expect('pending', 'read own userStates', get('pending', 'userStates/uid-pending'), true);
  expect('pending', 'read another userStates denied', get('pending', 'userStates/uid-user'), false);
  expect('pending', 'read own firestoreRoles (uid match)', get('pending', 'firestoreRoles/uid-pending'), true);
  expect('pending', 'create own activity_views allowed', create('pending', 'users/uid-pending/activity_views/v1', mkViewLog()), true);
  expect('pending', 'create activity_views for someone else denied', create('pending', 'users/uid-user/activity_views/v2', mkViewLog()), false);
  expect('pending', 'create log as role user allowed', create('pending', 'logs/l-p-1', mkLog('uid-pending', EMAILS['uid-pending'], 'user', 'auth.signin')), true);
  expect('pending', 'create log claiming actorRole admin denied', create('pending', 'logs/l-p-2', mkLog('uid-pending', EMAILS['uid-pending'], 'admin', 'admin.lockdown')), false);
  expect('pending', 'create shareVisit as pending signed-in allowed', create('pending', 'shareVisits/v-p-1', mkVisit('uid-pending')), true);
  expect('pending', 'create shareVisit for another visitorUid denied', create('pending', 'shareVisits/v-p-2', mkVisit('uid-user')), false);

  /* ── user ── */
  setGroup('fs:user');
  expect('user', 'get live post', get('user', 'posts/p1'), true);
  expect('user', 'get soft-deleted post denied', get('user', 'posts/p2-del'), false);
  expect('user', 'get post during lockdown denied', get('user', 'posts/p1', edit(D, { 'siteControl/state': mkControl({ lockdown: true }) })), false);
  expect('user', 'create own valid post allowed', create('user', 'posts/p-new', mkPost('uid-user')), true);
  expect('user', 'create post with spoofed authorUid denied', create('user', 'posts/p-new', mkPost('uid-other')), false);
  expect('user', 'create post with invalid shell denied', create('user', 'posts/p-new', mkPost('uid-user', { shell: 'bash' })), false);
  expect('user', 'create post with empty title_ko denied', create('user', 'posts/p-new', mkPost('uid-user', { title_ko: '' })), false);
  expect('user', 'create post with deleted=true denied', create('user', 'posts/p-new', mkPost('uid-user', { deleted: true })), false);
  expect('user', 'create post with viewCount 5 denied', create('user', 'posts/p-new', mkPost('uid-user', { viewCount: 5 })), false);
  expect('user', 'create post missing field denied', create('user', 'posts/p-new', (() => { const p = mkPost('uid-user'); delete p.qa; return p; })()), false);
  expect('user', 'create post with extra field denied', create('user', 'posts/p-new', mkPost('uid-user', { hacked: 1 })), false);
  expect('user', 'create post with >20 codeBlocks denied', create('user', 'posts/p-new', mkPost('uid-user', { codeBlocks: new Array(21).fill({}) })), false);
  expect('user', 'create post during readOnly denied', create('user', 'posts/p-new', mkPost('uid-user'), edit(D, { 'siteControl/state': mkControl({ readOnly: true }) })), false);
  expect('user', 'create post during lockdown denied', create('user', 'posts/p-new', mkPost('uid-user'), edit(D, { 'siteControl/state': mkControl({ lockdown: true }) })), false);
  const docsNoCreate = edit(D, { 'userStates/uid-user': edit(D['userStates/uid-user'], { canCreate: false }) });
  expect('user', 'create post with canCreate=false denied', create('user', 'posts/p-new', mkPost('uid-user'), docsNoCreate), false);
  expect('user', 'create post as banned denied', create('user', 'posts/p-new', mkPost('uid-banned'), edit(D, { 'userStates/uid-banned': edit(D['userStates/uid-banned'], { banned: true }) })), false);
  expect('user', 'create post as timed-out denied', create('user', 'posts/p-new', mkPost('uid-timed')), false);
  expect('user', 'create post as noperm denied', create('user', 'posts/p-new', mkPost('uid-noperm')), false);
  expect('user', 'create own valid post allowed (uid-other)', create('other', 'posts/p-new', mkPost('uid-other')), true);
  expect('user', 'author edit own post allowed', update('user', 'posts/p1', edit(D['posts/p1'], { title_en: 'Updated', updatedAt: NOW2 })), true);
  expect('user', 'author edit during readOnly denied', update('user', 'posts/p1', edit(D['posts/p1'], { title_en: 'Updated', updatedAt: NOW2 }), edit(D, { 'siteControl/state': mkControl({ readOnly: true }) })), false);
  expect('user', 'author edit during lockdown denied', update('user', 'posts/p1', edit(D['posts/p1'], { title_en: 'Updated', updatedAt: NOW2 }), edit(D, { 'siteControl/state': mkControl({ lockdown: true }) })), false);
  expect('user', 'author edit with canEditOwn=false denied', update('user', 'posts/p1', edit(D['posts/p1'], { title_en: 'Updated', updatedAt: NOW2 }), edit(D, { 'userStates/uid-user': edit(D['userStates/uid-user'], { canEditOwn: false }) })), false);
  expect('user', 'author edit changing createdAt denied', update('user', 'posts/p1', edit(D['posts/p1'], { title_en: 'Updated', updatedAt: NOW2, createdAt: T0 - 5 })), false);
  expect('user', 'author edit changing viewCount denied (non +1)', update('user', 'posts/p1', edit(D['posts/p1'], { title_en: 'Updated', updatedAt: NOW2, viewCount: 99 })), false);
  expect('user', 'author edit of soft-deleted post denied', update('user', 'posts/p2-del', edit(D['posts/p2-del'], { title_en: 'Updated', updatedAt: NOW2 })), false);
  expect('user', 'author edit trying to undelete denied', update('user', 'posts/p2-del', edit(D['posts/p2-del'], { deleted: false, deletedAt: 0, deletedBy: '', updatedAt: NOW2 })), false);
  expect('user', 'edit another user post denied', update('user', 'posts/p3-other', edit(D['posts/p3-other'], { title_en: 'Hacked', updatedAt: NOW2 })), false);
  expect('user', 'increment viewCount +1 allowed', update('user', 'posts/p1', edit(D['posts/p1'], { viewCount: 3 })), true);
  expect('user', 'increment viewCount by 5 denied', update('user', 'posts/p1', edit(D['posts/p1'], { viewCount: 7 })), false);
  expect('user', 'increment viewCount on deleted post denied', update('user', 'posts/p2-del', edit(D['posts/p2-del'], { viewCount: 1 })), false);
  expect('user', 'author soft delete own post allowed', update('user', 'posts/p1', edit(D['posts/p1'], { deleted: true, deletedAt: NOW2, deletedBy: 'uid-user', updatedAt: NOW2 })), true);
  expect('user', 'author soft delete with spoofed deletedBy denied', update('user', 'posts/p1', edit(D['posts/p1'], { deleted: true, deletedAt: NOW2, deletedBy: 'uid-admin', updatedAt: NOW2 })), false);
  expect('user', 'author soft delete with extra changed field denied', update('user', 'posts/p1', edit(D['posts/p1'], { deleted: true, deletedAt: NOW2, deletedBy: 'uid-user', updatedAt: NOW2, title_en: 'x' })), false);
  expect('user', 'soft delete other user post denied', update('user', 'posts/p3-other', edit(D['posts/p3-other'], { deleted: true, deletedAt: NOW2, deletedBy: 'uid-user', updatedAt: NOW2 })), false);
  expect('user', 'hard delete post denied', del('user', 'posts/p1'), false);
  expect('user', 'create own activity_codes allowed', create('user', 'users/uid-user/activity_codes/c1', mkCodeLog()), true);
  expect('user', 'create activity_codes for other uid denied', create('user', 'users/uid-other/activity_codes/c2', mkCodeLog()), false);
  expect('user', 'create activity_codes recoverable without recoveryCode denied', create('user', 'users/uid-user/activity_codes/c3', mkCodeLog({ recoveryOption: 'recoverable', recoveryCode: '' })), false);
  expect('user', 'create activity_codes irreversible with empty recoveryCode allowed', create('user', 'users/uid-user/activity_codes/c4', mkCodeLog({ recoveryOption: 'irreversible', recoveryCode: '' })), true);
  expect('user', 'create activity_codes bad recoveryOption denied', create('user', 'users/uid-user/activity_codes/c5', mkCodeLog({ recoveryOption: 'maybe' })), false);
  expect('user', 'update own activity_codes denied (immutable)', update('user', 'users/uid-user/activity_codes/c1', edit(mkCodeLog(), { code: 'tamper' }), Object.assign({}, D, { 'users/uid-user/activity_codes/c1': mkCodeLog() })), false);
  expect('user', 'delete own activity_codes denied', del('user', 'users/uid-user/activity_codes/c1', Object.assign({}, D, { 'users/uid-user/activity_codes/c1': mkCodeLog() })), false);
  expect('user', 'read own activity_codes allowed', get('user', 'users/uid-user/activity_codes/c1', Object.assign({}, D, { 'users/uid-user/activity_codes/c1': mkCodeLog() })), true);
  expect('user', 'read another user activity_codes denied', get('user', 'users/uid-other/activity_codes/c1', Object.assign({}, D, { 'users/uid-other/activity_codes/c1': mkCodeLog() })), false);
  expect('user', 'create own activity_views allowed', create('user', 'users/uid-user/activity_views/v1', mkViewLog({ shareId: 'sh_active_0001' })), true);
  expect('user', 'create activity_views with bad shell? (no shell field) extra field denied', create('user', 'users/uid-user/activity_views/v2', mkViewLog({ extra: true })), false);
  expect('user', 'create shareVisit with own visitorUid allowed', create('user', 'shareVisits/v-u-1', mkVisit('uid-user')), true);
  expect('user', 'create shareVisit spoofing visitorUid denied', create('user', 'shareVisits/v-u-2', mkVisit('uid-other')), false);
  expect('user', 'read own shareVisit (creatorUid == self) allowed', get('user', 'shareVisits/v-u-1', Object.assign({}, D, { 'shareVisits/v-u-1': mkVisit('uid-user') })), true);
  expect('user', 'read shareVisit of another creator denied', get('user', 'shareVisits/v-x-1', Object.assign({}, D, { 'shareVisits/v-x-1': mkVisit('uid-other', { creatorUid: 'uid-other' }) })), false);
  expect('user', 'update shareVisit denied', update('user', 'shareVisits/v-u-1', edit(mkVisit('uid-user'), { referrer: 'evil' }), Object.assign({}, D, { 'shareVisits/v-u-1': mkVisit('uid-user') })), false);
  expect('user', 'delete shareVisit denied', del('user', 'shareVisits/v-u-1', Object.assign({}, D, { 'shareVisits/v-u-1': mkVisit('uid-user') })), false);
  expect('user', 'read logs denied', get('user', 'logs/l1', Object.assign({}, D, { 'logs/l1': mkLog('uid-user', EMAILS['uid-user'], 'user', 'post.view') })), false);
  expect('user', 'create own log allowed', create('user', 'logs/l-u-1', mkLog('uid-user', EMAILS['uid-user'], 'user', 'post.view')), true);
  expect('user', 'create log claim actorRole admin denied', create('user', 'logs/l-u-2', mkLog('uid-user', EMAILS['uid-user'], 'admin', 'admin.lockdown')), false);
  expect('user', 'create log for another actorUid denied', create('user', 'logs/l-u-3', mkLog('uid-other', EMAILS['uid-other'], 'user', 'post.view')), false);
  expect('user', 'create log with wrong email denied', create('user', 'logs/l-u-4', mkLog('uid-user', 'fake@evil.test', 'user', 'post.view')), false);
  expect('user', 'create log with invalid action format denied', create('user', 'logs/l-u-5', mkLog('uid-user', EMAILS['uid-user'], 'user', 'HACKED')), false);
  expect('user', 'update log denied (immutable)', update('user', 'logs/l-u-1', edit(mkLog('uid-user', EMAILS['uid-user'], 'user', 'post.view'), { action: 'admin.x' }), Object.assign({}, D, { 'logs/l-u-1': mkLog('uid-user', EMAILS['uid-user'], 'user', 'post.view') })), false);
  expect('user', 'delete log denied (immutable)', del('user', 'logs/l-u-1', Object.assign({}, D, { 'logs/l-u-1': mkLog('uid-user', EMAILS['uid-user'], 'user', 'post.view') })), false);
  expect('user', 'read own userStates', get('user', 'userStates/uid-user'), true);
  expect('user', 'read other userStates denied', get('user', 'userStates/uid-other'), false);
  expect('user', 'self-approve own userStates update denied', update('user', 'userStates/uid-user', mkState({ status: 'approved', updatedBy: 'uid-user' })), false);
  expect('user', 'update own userStates status rejected denied', update('user', 'userStates/uid-user', edit(D['userStates/uid-user'], { status: 'pending', updatedAt: NOW2, updatedBy: 'uid-user' })), false);
  expect('user', 'create own userStates signup pending allowed', create('user', 'userStates/uid-new-s', mkState({ status: 'pending', updatedAt: NOW2, updatedBy: 'uid-new-s' }), Object.assign({}, D, { 'firestoreRoles/uid-new-s': { role: 'user' } })), false);
  expect('user', 'read own firestoreRoles', get('user', 'firestoreRoles/uid-user'), true);
  expect('user', 'read other firestoreRoles denied', get('user', 'firestoreRoles/uid-other'), false);
  expect('user', 'write own firestoreRoles denied (Console-only)', update('user', 'firestoreRoles/uid-user', { role: 'admin' }), false);
  expect('user', 'write siteControl state denied', update('user', 'siteControl/state', mkControl({ lockdown: true })), false);

  // signup userStates self-create (fresh uid without existing state doc)
  setGroup('fs:user');
  const signupAuth = { uid: 'uid-fresh', token: { email: 'fresh@wm.test' } };
  const signupState = mkState({ status: 'pending', updatedAt: NOW2, updatedBy: 'uid-fresh' });
  const freshDocs = Object.assign({}, D, { 'firestoreRoles/uid-fresh': { role: 'user' } });
  expect('user', 'signup: create own pending userStates allowed', fsEngine.checkCreate('userStates/uid-fresh', signupState, { auth: signupAuth, now: NOW2, docs: freshDocs }).allowed, true);
  expect('user', 'signup: create own approved userStates denied (autoApprove off)', fsEngine.checkCreate('userStates/uid-fresh', edit(signupState, { status: 'approved' }), { auth: signupAuth, now: NOW2, docs: freshDocs }).allowed, false);
  const freshDocsAuto = Object.assign({}, D, { 'firestoreRoles/uid-fresh': { role: 'user' }, 'siteControl/state': mkControl({ autoApproveSignup: true }) });
  expect('user', 'signup: approved allowed when autoApproveSignup on', fsEngine.checkCreate('userStates/uid-fresh', edit(signupState, { status: 'approved' }), { auth: signupAuth, now: NOW2, docs: freshDocsAuto }).allowed, true);
  expect('user', 'signup: self-create with default restrictions allowed', fsEngine.checkCreate('userStates/uid-fresh', edit(signupState, { canCreate: true }), { auth: signupAuth, now: NOW2, docs: freshDocs }).allowed, true);
  expect('user', 'signup: create userStates for another uid denied', fsEngine.checkCreate('userStates/uid-other2', signupState, { auth: signupAuth, now: NOW2, docs: Object.assign({}, D, { 'firestoreRoles/uid-other2': { role: 'user' } }) }).allowed, false);
  expect('user', 'signup: create with updatedBy mismatch denied', fsEngine.checkCreate('userStates/uid-fresh', edit(signupState, { updatedBy: 'uid-admin' }), { auth: signupAuth, now: NOW2, docs: freshDocs }).allowed, false);

  /* ── subadmin ── */
  setGroup('fs:subadmin');
  expect('subadmin', 'get live post', get('subadmin', 'posts/p1'), true);
  expect('subadmin', 'get soft-deleted post allowed', get('subadmin', 'posts/p2-del'), true);
  expect('subadmin', 'get post during lockdown allowed', get('subadmin', 'posts/p1', edit(D, { 'siteControl/state': mkControl({ lockdown: true }) })), true);
  expect('subadmin', 'create post allowed (approved + canCreate)', create('subadmin', 'posts/p-sub', mkPost('uid-sub')), true);
  expect('subadmin', 'soft delete any post allowed', update('subadmin', 'posts/p3-other', edit(D['posts/p3-other'], { deleted: true, deletedAt: NOW2, deletedBy: 'uid-sub', updatedAt: NOW2 })), true);
  expect('subadmin', 'restore post allowed', update('subadmin', 'posts/p2-del', edit(D['posts/p2-del'], { deleted: false, deletedAt: 0, deletedBy: '', updatedAt: NOW2 })), true);
  expect('subadmin', 'soft delete during readOnly denied', update('subadmin', 'posts/p1', edit(D['posts/p1'], { deleted: true, deletedAt: NOW2, deletedBy: 'uid-sub', updatedAt: NOW2 }), edit(D, { 'siteControl/state': mkControl({ readOnly: true }) })), false);
  expect('subadmin', 'edit content of another user post denied', update('subadmin', 'posts/p3-other', edit(D['posts/p3-other'], { title_en: 'Edited by sub', updatedAt: NOW2 })), false);
  expect('subadmin', 'hard delete post denied', del('subadmin', 'posts/p1'), false);
  expect('subadmin', 'read logs allowed', get('subadmin', 'logs/l1', Object.assign({}, D, { 'logs/l1': mkLog('uid-user', EMAILS['uid-user'], 'user', 'post.view') })), true);
  expect('subadmin', 'create own log as subadmin allowed', create('subadmin', 'logs/l-s-1', mkLog('uid-sub', EMAILS['uid-sub'], 'subadmin', 'post.delete')), true);
  expect('subadmin', 'create log claiming admin role denied', create('subadmin', 'logs/l-s-2', mkLog('uid-sub', EMAILS['uid-sub'], 'admin', 'admin.lockdown')), false);
  expect('subadmin', 'update log denied', update('subadmin', 'logs/l1', edit(mkLog('uid-user', EMAILS['uid-user'], 'user', 'post.view'), { meta: 'x' }), Object.assign({}, D, { 'logs/l1': mkLog('uid-user', EMAILS['uid-user'], 'user', 'post.view') })), false);
  expect('subadmin', 'read another user activity allowed (staff)', get('subadmin', 'users/uid-user/activity_codes/c1', Object.assign({}, D, { 'users/uid-user/activity_codes/c1': mkCodeLog() })), true);
  expect('subadmin', 'create activity for another user denied', create('subadmin', 'users/uid-user/activity_codes/c9', mkCodeLog()), false);
  expect('subadmin', 'read all userStates allowed', get('subadmin', 'userStates/uid-admin'), true);
  expect('subadmin', 'approve plain user state allowed', update('subadmin', 'userStates/uid-pending', edit(D['userStates/uid-pending'], { status: 'approved', updatedAt: NOW2, updatedBy: 'uid-sub' })), true);
  expect('subadmin', 'reject plain user state allowed', update('subadmin', 'userStates/uid-pending', edit(D['userStates/uid-pending'], { status: 'rejected', updatedAt: NOW2, updatedBy: 'uid-sub' })), true);
  expect('subadmin', 'ban plain user state allowed', update('subadmin', 'userStates/uid-user', edit(D['userStates/uid-user'], { banned: true, updatedAt: NOW2, updatedBy: 'uid-sub' })), true);
  expect('subadmin', 'update admin userStates denied', update('subadmin', 'userStates/uid-admin', edit(D['userStates/uid-admin'], { status: 'rejected', updatedAt: NOW2, updatedBy: 'uid-sub' })), false);
  expect('subadmin', 'update own subadmin userStates denied', update('subadmin', 'userStates/uid-sub', edit(D['userStates/uid-sub'], { banned: true, updatedAt: NOW2, updatedBy: 'uid-sub' })), false);
  expect('subadmin', 'update another subadmin userStates denied', update('subadmin', 'userStates/uid-sub2', mkState({ updatedAt: NOW2, updatedBy: 'uid-sub' }), Object.assign({}, D, { 'firestoreRoles/uid-sub2': { role: 'subadmin' }, 'userStates/uid-sub2': mkState() })), false);
  expect('subadmin', 'update userStates with updatedBy spoofed denied', update('subadmin', 'userStates/uid-pending', edit(D['userStates/uid-pending'], { status: 'approved', updatedAt: NOW2, updatedBy: 'uid-admin' })), false);
  expect('subadmin', 'update userStates invalid status denied', update('subadmin', 'userStates/uid-pending', edit(D['userStates/uid-pending'], { status: 'root', updatedAt: NOW2, updatedBy: 'uid-sub' })), false);
  expect('subadmin', 'delete userStates denied', del('subadmin', 'userStates/uid-pending'), false);
  expect('subadmin', 'write firestoreRoles denied', update('subadmin', 'firestoreRoles/uid-pending', { role: 'admin' }), false);
  expect('subadmin', 'write siteControl state denied', update('subadmin', 'siteControl/state', mkControl({ dailyShareLimit: 99 })), false);
  expect('subadmin', 'read siteControl state allowed', get('subadmin', 'siteControl/state'), true);
  expect('subadmin', 'read shareVisits allowed', get('subadmin', 'shareVisits/v-u-1', Object.assign({}, D, { 'shareVisits/v-u-1': mkVisit('uid-user') })), true);
  expect('subadmin', 'delete shareVisit denied', del('subadmin', 'shareVisits/v-u-1', Object.assign({}, D, { 'shareVisits/v-u-1': mkVisit('uid-user') })), false);
  expect('subadmin', 'create shareVisit allowed', create('subadmin', 'shareVisits/v-s-1', mkVisit('uid-sub')), true);

  /* ── admin ── */
  setGroup('fs:admin');
  expect('admin', 'get live post', get('admin', 'posts/p1'), true);
  expect('admin', 'get soft-deleted post', get('admin', 'posts/p2-del'), true);
  expect('admin', 'get post during lockdown', get('admin', 'posts/p1', edit(D, { 'siteControl/state': mkControl({ lockdown: true }) })), true);
  expect('admin', 'create post with authorUid official-seed (seed)', create('admin', 'posts/p-seed', mkPost('official-seed', { authorName: 'Jeong Jae Yun' })), true);
  expect('admin', 'create post during readOnly allowed (admin bypass)', create('admin', 'posts/p-new', mkPost('uid-admin'), edit(D, { 'siteControl/state': mkControl({ readOnly: true }) })), true);
  expect('admin', 'update any post (full)', update('admin', 'posts/p3-other', edit(D['posts/p3-other'], { title_en: 'Admin edit', updatedAt: NOW2 })), true);
  expect('admin', 'hard delete any post', del('admin', 'posts/p1'), true);
  expect('admin', 'read logs', get('admin', 'logs/l1', Object.assign({}, D, { 'logs/l1': mkLog('uid-user', EMAILS['uid-user'], 'user', 'post.view') })), true);
  expect('admin', 'create own admin log', create('admin', 'logs/l-a-1', mkLog('uid-admin', EMAILS['uid-admin'], 'admin', 'admin.lockdown')), true);
  expect('admin', 'log still immutable for admin (update denied)', update('admin', 'logs/l1', edit(mkLog('uid-user', EMAILS['uid-user'], 'user', 'post.view'), { meta: 'edited' }), Object.assign({}, D, { 'logs/l1': mkLog('uid-user', EMAILS['uid-user'], 'user', 'post.view') })), false);
  expect('admin', 'log still immutable for admin (delete denied)', del('admin', 'logs/l1', Object.assign({}, D, { 'logs/l1': mkLog('uid-user', EMAILS['uid-user'], 'user', 'post.view') })), false);
  expect('admin', 'read all activity', get('admin', 'users/uid-user/activity_codes/c1', Object.assign({}, D, { 'users/uid-user/activity_codes/c1': mkCodeLog() })), true);
  expect('admin', 'read all userStates', get('admin', 'userStates/uid-sub'), true);
  expect('admin', 'update any userStates', update('admin', 'userStates/uid-admin', edit(D['userStates/uid-admin'], { status: 'approved', updatedAt: NOW2, updatedBy: 'uid-admin' })), true);
  expect('admin', 'delete userStates allowed', del('admin', 'userStates/uid-pending'), true);
  expect('admin', 'firestoreRoles still Console-only (admin write denied)', update('admin', 'firestoreRoles/uid-user', { role: 'admin' }), false);
  expect('admin', 'read firestoreRoles allowed', get('admin', 'firestoreRoles/uid-user'), true);
  expect('admin', 'write siteControl state valid allowed', update('admin', 'siteControl/state', mkControl({ readOnly: true, dailyShareLimit: 20, updatedAt: NOW2, updatedBy: 'uid-admin' })), true);
  expect('admin', 'create siteControl state allowed', create('admin', 'siteControl/state', mkControl({ updatedAt: NOW2, updatedBy: 'uid-admin' }), (() => { const dd = clone(D); delete dd['siteControl/state']; return dd; })()), true);
  expect('admin', 'write siteControl invalid dailyShareLimit 500 denied', update('admin', 'siteControl/state', mkControl({ dailyShareLimit: 500, updatedAt: NOW2, updatedBy: 'uid-admin' })), false);
  expect('admin', 'write siteControl non-integer dailyShareLimit denied', update('admin', 'siteControl/state', mkControl({ dailyShareLimit: 2.5, updatedAt: NOW2, updatedBy: 'uid-admin' })), false);
  expect('admin', 'write siteControl unknown doc denied', create('admin', 'siteControl/other-doc', mkControl()), false);
  expect('admin', 'write siteControl updatedBy mismatch denied', update('admin', 'siteControl/state', mkControl({ updatedAt: NOW2, updatedBy: 'uid-someone' })), false);
  expect('admin', 'read shareVisits', get('admin', 'shareVisits/v-u-1', Object.assign({}, D, { 'shareVisits/v-u-1': mkVisit('uid-user') })), true);
  expect('admin', 'delete shareVisit allowed', del('admin', 'shareVisits/v-u-1', Object.assign({}, D, { 'shareVisits/v-u-1': mkVisit('uid-user') })), true);
  expect('admin', 'admin above schema: invalid shell allowed (full power)', create('admin', 'posts/p-bad', mkPost('uid-admin', { shell: 'bash' })), true);
  expect('admin', 'admin above schema: missing key allowed (full power)', create('admin', 'posts/p-bad2', (() => { const p = mkPost('uid-admin'); delete p.qa; return p; })()), true);
}

/* ═══════════════════════════════════════════════════════════════════════
   MAIN
   ═══════════════════════════════════════════════════════════════════════ */
function main() {
  console.log('Windows Manual — rules grammar + role simulation');
  console.log('  RTDB      : ' + RTDB_PATH);
  console.log('  Firestore : ' + FS_PATH);

  let rtdbRaw = '';
  let fsRaw = '';
  try { rtdbRaw = fs.readFileSync(RTDB_PATH, 'utf8'); } catch (e) { console.log('!! cannot read RTDB rules: ' + e.message); }
  try { fsRaw = fs.readFileSync(FS_PATH, 'utf8'); } catch (e) { console.log('!! cannot read Firestore rules: ' + e.message); }

  const rtdbInfo = checkRtdbGrammar(rtdbRaw);
  const fsInfo = checkFirestoreGrammar(fsRaw);
  if (rtdbInfo.parsed) runRtdbSimulation(rtdbInfo.parsed);
  if (fsInfo.engine) runFsSimulation(fsInfo.engine);

  console.log('\n── Results by group ──');
  Object.keys(groups).forEach((g) => {
    const gg = groups[g];
    console.log('  ' + g.padEnd(22) + ' ' + gg.pass + '/' + (gg.pass + gg.fail) + (gg.fail ? '  FAIL ' + gg.fail : ''));
  });
  console.log('\nTOTAL: ' + totalPass + '/' + (totalPass + totalFail) + ' passed, ' + totalFail + ' failed');

  if (JSON_OUT) {
    fs.writeFileSync(JSON_OUT, JSON.stringify({
      generatedAt: new Date().toISOString(), rtdbPath: RTDB_PATH, fsPath: FS_PATH,
      rtdbBytes: rtdbInfo.size, fsBytes: fsInfo.size,
      passed: totalPass, failed: totalFail, groups, failures,
    }, null, 2));
  }
  process.exit(totalFail ? 1 : 0);
}

main();

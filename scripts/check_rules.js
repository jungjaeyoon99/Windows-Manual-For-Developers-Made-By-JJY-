#!/usr/bin/env node
/* ==========================================================================
   Windows Manual For Developers — scripts/check_rules.js
   Cloud Firestore-only rules grammar/structure check + role simulation.
   · The rules file is NOT part of this repository (stored privately):
       ../../downloads/winmanual-firestore.rules   (override: --firestore PATH / WM_RULES_DIR)
   · Zero live Firebase access — evaluated with the local engine
     (scripts/firestore_rule_engine.js).
   Usage: node scripts/check_rules.js [--firestore PATH] [--json-out PATH]
   ========================================================================== */
'use strict';

const fs = require('fs');
const path = require('path');

const HERE = __dirname;
const WORKSPACE = path.resolve(HERE, '..', '..', '..');
const RULES_DIR = process.env.WM_RULES_DIR || path.join(WORKSPACE, 'downloads');

const args = process.argv.slice(2);
function argVal(flag) { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] : null; }
const FS_PATH = argVal('--firestore') || path.join(RULES_DIR, 'winmanual-firestore.rules');
const JSON_OUT = argVal('--json-out');

const FS = require('./firestore_rule_engine.js');

const NOW = Date.now();
const T0 = NOW - 3 * 24 * 3600 * 1000;
const FUTURE = NOW + 3600 * 1000;
const TODAY = new Date(NOW).toISOString().slice(0, 10);

/* ─────────────────────────── result tally ─────────────────────────── */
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
    failures.push(msg + '\n');
    console.log('  FAIL ' + msg);
  }
  return !!cond;
}
function clone(v) { return JSON.parse(JSON.stringify(v)); }

/* ═══════════════════════════════════════════════════════════════════════
   PART 1. Firestore rules grammar / structure
   ═══════════════════════════════════════════════════════════════════════ */
function checkFirestoreGrammar(fsRaw) {
  setGroup('grammar:firestore');
  const size = Buffer.byteLength(fsRaw, 'utf8');
  check('Firestore rules file exists and is non-empty', fsRaw.length > 100, String(fsRaw.length));
  check('Firestore rules size < 256 KiB', size < 256 * 1024, size + ' bytes');
  check('Firestore rules starts with rules_version 2', /^\s*rules_version\s*=\s*'2'\s*;/.test(fsRaw));
  check('Firestore rules declares service cloud.firestore', /service\s+cloud\.firestore\s*\{/.test(fsRaw));
  check('Firestore rules has no "allow ...: if true" except public shareLinks get',
    !/allow\s+[a-z,\s]+:\s*if\s+true\s*;/.test(fsRaw.replace(/allow\s+get:\s*if\s+true\s*;/g, '')));

  // Firestore-only: no RTDB mirror collections may remain
  check('no firestoreRoles mirror match', !/match\s+\/firestoreRoles\//.test(fsRaw));
  check('no userStates mirror match', !/match\s+\/userStates\//.test(fsRaw));
  check('no Realtime Database references in comment/body', !/realtime\s+database|firebaseio|firebasedatabase/i.test(fsRaw));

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

  // ── double grammar review (2nd independent parse + compile + structural scan) ──
  let engine2 = null;
  try { engine2 = FS.createEngine(fsRaw); } catch (e2) { engine2 = null; }
  check('Double review: rules parse + compile again independently', !!engine2);
  const v2 = engine2 ? engine2.validate() : null;
  check('Double review: both passes report identical structure (functions/allows/matches/bytes)',
    !!v2 && v2.errors.length === 0 && v2.functions === v.functions && v2.allows === v.allows && v2.matches === v.matches && v2.bytes === v.bytes,
    JSON.stringify(v2));
  // brace/paren balance outside strings and comments
  (function () {
    let depth = 0, par = 0, inStr = null, lineComment = false, blockComment = false, ok = true;
    for (let i = 0; i < fsRaw.length; i++) {
      const c = fsRaw[i], n = fsRaw[i + 1];
      if (lineComment) { if (c === '\n') lineComment = false; continue; }
      if (blockComment) { if (c === '*' && n === '/') { blockComment = false; i++; } continue; }
      if (inStr) { if (c === '\\') { i++; continue; } if (c === inStr) inStr = null; continue; }
      if (c === '/' && n === '/') { lineComment = true; i++; continue; }
      if (c === '/' && n === '*') { blockComment = true; i++; continue; }
      if (c === "'" || c === '"') { inStr = c; continue; }
      if (c === '{') depth++; else if (c === '}') { depth--; if (depth < 0) ok = false; }
      else if (c === '(') par++; else if (c === ')') { par--; if (par < 0) ok = false; }
    }
    check('Double review: braces and parentheses balanced', ok && depth === 0 && par === 0 && inStr === null, JSON.stringify({ depth: depth, par: par }));
  })();
  // duplicate function names / duplicate match paths
  const fnNames = (fsRaw.match(/^\s*function\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(/gm) || []).map((s) => s.trim().split(/\s+/)[1].replace('(', ''));
  const dupFns = fnNames.filter((n, i) => fnNames.indexOf(n) !== i);
  check('Double review: zero duplicate function definitions', dupFns.length === 0, JSON.stringify(dupFns));
  const matchPaths = (fsRaw.match(/^\s*match\s+\/[^\n]*?\s*\{\s*$/gm) || []).map((s) => s.trim().replace(/\s+/g, ' '));
  const dupMatches = matchPaths.filter((n, i) => matchPaths.indexOf(n) !== i);
  check('Double review: zero duplicate match blocks', dupMatches.length === 0, JSON.stringify(dupMatches));
  check('Double review: rules file has zero tabs / control characters', !/[\t\u0000-\u0008]/.test(fsRaw));
  check('Double review: every write path is gated (no bare allow write: if true / allow read: if true)',
    !/allow\s+(write|create|update|delete|read)\s*:\s*if\s+true\s*;/.test(fsRaw));
  check('Firestore functions > 25', v.functions > 25, String(v.functions));
  check('Firestore allow rules > 25', v.allows > 25, String(v.allows));
  check('Firestore match blocks >= 10', v.matches >= 10, String(v.matches));

  // structural guarantees
  check('roles/{uid} is never client-writable (Console-only)',
    /match\s+\/roles\/\{uid\}\s*\{[^}]*allow\s+create,\s*update,\s+delete:\s*if\s+false/s.test(fsRaw));
  check('users/{uid} is the merged profile (has approvedBy/approvedAt in userKeys)',
    /function userKeys\(\)[\s\S]*?approvedBy[\s\S]*?approvedAt/.test(fsRaw));
  check('siteControl/state is publicly readable (allow get, list: if docId == state)',
    /match\s+\/siteControl\/\{docId\}[\s\S]*?allow\s+get,\s*list:\s*if\s+docId\s*==\s*'state'/.test(fsRaw));
  check('shareQuota lives at shareQuota/{uid}/days/{day}',
    /match\s+\/shareQuota\/\{uid\}\/days\/\{day\}/.test(fsRaw));
  check('shareQuota update requires count == resource.count + 1',
    /request\.resource\.data\.count\s*==\s*resource\.data\.count\s*\+\s*1/.test(fsRaw));
  check('shareQuota capped by siteControl dailyShareLimit',
    /request\.resource\.data\.count\s*<=\s*dailyLimit\(\)/.test(fsRaw));
  check('logs are immutable (update/delete false)',
    /match\s+\/logs\/\{logId\}\s*\{[\s\S]*?allow\s+update,\s+delete:\s*if\s+false/.test(fsRaw));
  check('roleOf returns user unless role is admin|subadmin',
    /function roleOf\(uid\)[\s\S]{0,400}?in \['admin', 'subadmin'\][\s\S]{0,120}?: 'user'/.test(fsRaw));
  check('admin self-approval requires approvedBy == request.auth.uid',
    /request\.resource\.data\.approvedBy\s*==\s*request\.auth\.uid/.test(fsRaw));
  check('subadmin update is restricted to roleOf(uid) == user',
    /isStaff\(\)[\s\S]{0,200}roleOf\(uid\)\s*==\s*'user'/.test(fsRaw));
  check('subadmin cannot update own doc via staff branch (request.auth.uid != uid)',
    /isStaff\(\)\s*&&\s*request\.auth\.uid\s*!=\s*uid/.test(fsRaw));

  return { size, engine, stats: v };
}

/* ═══════════════════════════════════════════════════════════════════════
   PART 2. Firestore role simulation (admin / subadmin / user / pending / anon)
   ═══════════════════════════════════════════════════════════════════════ */
function mkUser(uid, email, extra) {
  return Object.assign({
    email: email,
    displayName: 'Name ' + uid,
    status: 'approved',
    lang: 'en',
    restrictions: { canCreate: true, canShare: true, canEditOwn: true, banned: false, timeoutUntil: 0 },
    createdAt: T0,
    lastSeenAt: T0,
    lastUserAgent: 'Mozilla/5.0 Test',
    approvedBy: 'uid-admin',
    approvedAt: T0,
  }, extra || {});
}

const EMAILS = {
  'uid-admin': 'admin@wm.test', 'uid-admin2': 'admin2@wm.test', 'uid-sub': 'sub@wm.test', 'uid-sub2': 'sub2@wm.test',
  'uid-user': 'user@wm.test', 'uid-other': 'other@wm.test', 'uid-banned': 'banned@wm.test',
  'uid-noperm': 'noperm@wm.test', 'uid-timed': 'timed@wm.test', 'uid-pending': 'pending@wm.test',
  'uid-other-admin': 'otheradmin@wm.test',
};

function buildFsSeed() {
  const mkPost = (authorUid, extra) => Object.assign({
    authorUid: authorUid, authorName: 'Jeong Jae Yun', category: 'bcd', shell: 'cmd', tags: ['bcdedit'],
    title_en: 'Title EN', title_ko: '제목 KO', summary_en: 'Summary', summary_ko: '요약',
    body_en: 'Body EN text', body_ko: '본문 KO', codeBlocks: [], toolLinks: [], confer: [], qa: [],
    viewCount: 0, copyCount: 0, deleted: false, deletedAt: 0, deletedBy: '', createdAt: T0, updatedAt: T0,
  }, extra || {});
  const mkLink = (creatorUid, extra) => Object.assign({
    creatorUid: creatorUid, postId: 'p1', createdAt: T0, deleted: false, deletedAt: 0, deletedBy: '',
    clickCount: 3, quotaDate: TODAY,
  }, extra || {});
  const docs = {
    // roles — Console-only, ONLY admin/subadmin entries. A missing doc means regular 'user'.
    'roles/uid-admin': { role: 'admin' },
    'roles/uid-admin2': { role: 'admin' },
    'roles/uid-sub': { role: 'subadmin' },
    'roles/uid-sub2': { role: 'subadmin' },
    'roles/uid-other-admin': { role: 'admin' },

    // users — single merged profile document
    'users/uid-admin': mkUser('uid-admin', EMAILS['uid-admin']),
    'users/uid-admin2': mkUser('uid-admin2', EMAILS['uid-admin2'], { status: 'pending', approvedBy: '', approvedAt: 0 }),
    'users/uid-sub': mkUser('uid-sub', EMAILS['uid-sub']),
    'users/uid-sub2': mkUser('uid-sub2', EMAILS['uid-sub2']),
    'users/uid-user': mkUser('uid-user', EMAILS['uid-user']),
    'users/uid-other': mkUser('uid-other', EMAILS['uid-other']),
    'users/uid-banned': mkUser('uid-banned', EMAILS['uid-banned'], { restrictions: { canCreate: true, canShare: true, canEditOwn: true, banned: true, timeoutUntil: 0 } }),
    'users/uid-noperm': mkUser('uid-noperm', EMAILS['uid-noperm'], { restrictions: { canCreate: false, canShare: false, canEditOwn: false, banned: false, timeoutUntil: 0 } }),
    'users/uid-timed': mkUser('uid-timed', EMAILS['uid-timed'], { restrictions: { canCreate: true, canShare: true, canEditOwn: true, banned: false, timeoutUntil: FUTURE } }),
    'users/uid-pending': mkUser('uid-pending', EMAILS['uid-pending'], { status: 'pending', approvedBy: '', approvedAt: 0 }),
    'users/uid-other-admin': mkUser('uid-other-admin', EMAILS['uid-other-admin']),

    'siteControl/state': { readOnly: false, lockdown: false, autoApproveSignup: false, dailyShareLimit: 3, maintenanceMessage: '', updatedAt: T0, updatedBy: 'uid-admin' },
    ['shareQuota/uid-user/days/' + TODAY]: { count: 1 },
    ['shareQuota/uid-noperm/days/' + TODAY]: { count: 0 },
    'shareLinks/sh_active_0001': mkLink('uid-user', { clickCount: 3 }),
    'shareLinks/sh_deleted_0002': mkLink('uid-user', { deleted: true, deletedAt: T0, deletedBy: 'uid-admin', clickCount: 0 }),
    'shareLinks/sh_other_0003': mkLink('uid-banned', { clickCount: 0 }),

    'posts/p1': mkPost('uid-user', { viewCount: 2 }),
    'posts/p2-del': mkPost('uid-user', { deleted: true, deletedAt: T0, deletedBy: 'uid-admin', updatedAt: T0 }),
    'posts/p3-other': mkPost('uid-other'),
  };
  return { docs: docs };
}

function runFsSimulation(fsEngine) {
  const SEED = buildFsSeed();
  const NOW2 = Date.now();
  const AUTH = {
    anon: null,
    pending: { uid: 'uid-pending', token: { email: EMAILS['uid-pending'] } },
    user: { uid: 'uid-user', token: { email: EMAILS['uid-user'] } },
    other: { uid: 'uid-other', token: { email: EMAILS['uid-other'] } },
    banned: { uid: 'uid-banned', token: { email: EMAILS['uid-banned'] } },
    noperm: { uid: 'uid-noperm', token: { email: EMAILS['uid-noperm'] } },
    timed: { uid: 'uid-timed', token: { email: EMAILS['uid-timed'] } },
    subadmin: { uid: 'uid-sub', token: { email: EMAILS['uid-sub'] } },
    subadmin2: { uid: 'uid-sub2', token: { email: EMAILS['uid-sub2'] } },
    admin: { uid: 'uid-admin', token: { email: EMAILS['uid-admin'] } },
    admin2: { uid: 'uid-admin2', token: { email: EMAILS['uid-admin2'] } },
    otherAdmin: { uid: 'uid-other-admin', token: { email: EMAILS['uid-other-admin'] } },
  };
  const ctx = (roleKey, docsOverride) => ({ auth: AUTH[roleKey], now: NOW2, docs: docsOverride || SEED.docs });
  const get = (roleKey, p, docs) => fsEngine.checkGet(p, ctx(roleKey, docs)).allowed;
  const list = (roleKey, colPath, docs) => {
    const d = docs || SEED.docs;
    const prefix = colPath + '/';
    const keys = Object.keys(d).filter((p) => p.indexOf(prefix) === 0 && p.slice(prefix.length).indexOf('/') < 0);
    const arr = keys.map((p) => ({ __id: p.split('/').pop(), data: d[p] }));
    return fsEngine.checkList(colPath, arr, ctx(roleKey, d)).allowed;
  };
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
  const mkControl = (extra) => Object.assign({
    readOnly: false, lockdown: false, autoApproveSignup: false, dailyShareLimit: 5,
    maintenanceMessage: '', updatedAt: NOW2, updatedBy: 'uid-admin',
  }, extra || {});
  const mkLink = (creatorUid, extra) => Object.assign({
    creatorUid: creatorUid, postId: 'p1', createdAt: NOW2, deleted: false, deletedAt: 0, deletedBy: '',
    clickCount: 0, quotaDate: TODAY,
  }, extra || {});
  const mkQuota = (count) => ({ count: count });

  /* ── anon ──────────────────────────────────────────────────────────── */
  setGroup('fs:anon');
  expect('anon', 'get live post', get('anon', 'posts/p1'), true);
  expect('anon', 'list live posts allowed (deleted filtered by query)', list('anon', 'posts', (() => { const dd = clone(D); delete dd['posts/p2-del']; return dd; })()), true);
  expect('anon', 'list posts including soft-deleted denied', list('anon', 'posts'), false);
  expect('anon', 'get soft-deleted post denied', get('anon', 'posts/p2-del'), false);
  expect('anon', 'get post during lockdown denied', get('anon', 'posts/p1', edit(D, { 'siteControl/state': mkControl({ lockdown: true }) })), false);
  expect('anon', 'create post denied', create('anon', 'posts/p-new', mkPost('uid-user')), false);
  expect('anon', 'update post viewCount denied', update('anon', 'posts/p1', edit(D['posts/p1'], { viewCount: 3 })), false);
  expect('anon', 'delete post denied', del('anon', 'posts/p1'), false);
  expect('anon', 'read logs denied', get('anon', 'logs/l1', Object.assign({}, D, { 'logs/l1': mkLog('', '', 'anon', 'auth.signin_failed') })), false);
  expect('anon', 'read roles denied', get('anon', 'roles/uid-user'), false);
  expect('anon', 'list roles denied', list('anon', 'roles'), false);
  expect('anon', 'read users denied', get('anon', 'users/uid-user'), false);
  expect('anon', 'list users denied', list('anon', 'users'), false);
  // siteControl/state is public read (banners / lockdown wall for signed-out visitors)
  expect('anon', 'get siteControl/state public read allowed', get('anon', 'siteControl/state'), true);
  expect('anon', 'write siteControl/state denied', update('anon', 'siteControl/state', mkControl()), false);
  expect('anon', 'create shareVisit as anon allowed', create('anon', 'shareVisits/v-anon-1', mkVisit('')), true);
  expect('anon', 'create shareVisit with spoofed visitorUid denied', create('anon', 'shareVisits/v-anon-2', mkVisit('uid-user')), false);
  expect('anon', 'create shareVisit during lockdown denied', create('anon', 'shareVisits/v-anon-3', mkVisit(''), edit(D, { 'siteControl/state': mkControl({ lockdown: true }) })), false);
  expect('anon', 'create auth.signin_failed log allowed', create('anon', 'logs/l-anon-1', mkLog('', '', 'anon', 'auth.signin_failed')), true);
  expect('anon', 'create auth.signin_failed log with actorUid denied', create('anon', 'logs/l-anon-2', mkLog('uid-user', '', 'anon', 'auth.signin_failed')), false);
  expect('anon', 'create admin.action log denied', create('anon', 'logs/l-anon-3', mkLog('', '', 'anon', 'admin.lockdown')), false);
  expect('anon', 'create activity log denied', create('anon', 'users/uid-user/activity_views/v1', mkViewLog()), false);
  // share links: public get (share resolution) + anonymous click increment
  expect('anon', 'get shareLink public allowed', get('anon', 'shareLinks/sh_active_0001'), true);
  expect('anon', 'get deleted shareLink public allowed (deleted message)', get('anon', 'shareLinks/sh_deleted_0002'), true);
  expect('anon', 'list shareLinks denied', list('anon', 'shareLinks'), false);
  expect('anon', 'increment clickCount on link allowed', update('anon', 'shareLinks/sh_active_0001', edit(D['shareLinks/sh_active_0001'], { clickCount: 4 })), true);
  expect('anon', 'increment clickCount on deleted link denied', update('anon', 'shareLinks/sh_deleted_0002', edit(D['shareLinks/sh_deleted_0002'], { clickCount: 1 })), false);
  expect('anon', 'increment clickCount by 2 denied', update('anon', 'shareLinks/sh_active_0001', edit(D['shareLinks/sh_active_0001'], { clickCount: 5 })), false);
  expect('anon', 'increment clickCount with extra field change denied', update('anon', 'shareLinks/sh_active_0001', edit(D['shareLinks/sh_active_0001'], { clickCount: 4, creatorUid: 'uid-other' })), false);
  expect('anon', 'increment clickCount during lockdown denied', update('anon', 'shareLinks/sh_active_0001', edit(D['shareLinks/sh_active_0001'], { clickCount: 4 }), edit(D, { 'siteControl/state': mkControl({ lockdown: true }) })), false);
  expect('anon', 'soft delete shareLink denied', update('anon', 'shareLinks/sh_active_0001', edit(D['shareLinks/sh_active_0001'], { deleted: true, deletedAt: NOW2, deletedBy: 'uid-user' })), false);
  expect('anon', 'create shareLink denied', create('anon', 'shareLinks/sh_anon_0001', mkLink('uid-user')), false);
  expect('anon', 'read shareQuota denied', get('anon', 'shareQuota/uid-user/days/' + TODAY), false);
  expect('anon', 'write shareQuota denied', create('anon', 'shareQuota/uid-user/days/2099-01-01', mkQuota(1)), false);

  /* ── pending ───────────────────────────────────────────────────────── */
  setGroup('fs:pending');
  expect('pending', 'get live post', get('pending', 'posts/p1'), true);
  expect('pending', 'create post denied', create('pending', 'posts/p-new', mkPost('uid-pending')), false);
  expect('pending', 'update own viewCount allowed (signed-in counter)', update('pending', 'posts/p1', edit(D['posts/p1'], { viewCount: 3 })), true);
  expect('pending', 'read own users doc', get('pending', 'users/uid-pending'), true);
  expect('pending', 'read another users doc denied', get('pending', 'users/uid-user'), false);
  expect('pending', 'list users denied', list('pending', 'users'), false);
  expect('pending', 'read own role doc allowed', get('pending', 'roles/uid-pending'), true);
  expect('pending', 'read admin role doc denied', get('pending', 'roles/uid-admin'), false);
  expect('pending', 'read own quota allowed', get('pending', 'shareQuota/uid-pending/days/' + TODAY), true);
  expect('pending', 'read other quota denied', get('pending', 'shareQuota/uid-user/days/' + TODAY), false);
  expect('pending', 'create own activity_views allowed', create('pending', 'users/uid-pending/activity_views/v1', mkViewLog()), true);
  expect('pending', 'create activity_views for someone else denied', create('pending', 'users/uid-user/activity_views/v2', mkViewLog()), false);
  expect('pending', 'create log as role user allowed', create('pending', 'logs/l-p-1', mkLog('uid-pending', EMAILS['uid-pending'], 'user', 'auth.signin')), true);
  expect('pending', 'create log claiming actorRole admin denied', create('pending', 'logs/l-p-2', mkLog('uid-pending', EMAILS['uid-pending'], 'admin', 'admin.lockdown')), false);
  expect('pending', 'create shareVisit as pending signed-in allowed', create('pending', 'shareVisits/v-p-1', mkVisit('uid-pending')), true);
  expect('pending', 'create shareVisit for another visitorUid denied', create('pending', 'shareVisits/v-p-2', mkVisit('uid-user')), false);
  expect('pending', 'own lang change allowed while pending', update('pending', 'users/uid-pending', edit(D['users/uid-pending'], { lang: 'ko', lastSeenAt: NOW2, lastUserAgent: 'UA' })), true);
  expect('pending', 'self-approve own status denied', update('pending', 'users/uid-pending', edit(D['users/uid-pending'], { status: 'approved', approvedBy: 'uid-pending', approvedAt: NOW2 })), false);
  expect('pending', 'self-approve plus lang change denied', update('pending', 'users/uid-pending', edit(D['users/uid-pending'], { status: 'approved', approvedBy: 'uid-pending', approvedAt: NOW2, lang: 'ko' })), false);
  expect('pending', 'create shareQuota denied while pending', create('pending', 'shareQuota/uid-pending/days/' + TODAY, mkQuota(1)), false);
  expect('pending', 'create shareLink denied while pending', create('pending', 'shareLinks/sh_pend_0001', mkLink('uid-pending')), false);

  /* ── user ──────────────────────────────────────────────────────────── */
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
  const docsNoCreate = edit(D, { 'users/uid-user': edit(D['users/uid-user'], { restrictions: edit(D['users/uid-user'].restrictions, { canCreate: false }) }) });
  expect('user', 'create post with canCreate=false denied', create('user', 'posts/p-new', mkPost('uid-user'), docsNoCreate), false);
  expect('user', 'create post as banned denied', create('user', 'posts/p-new', mkPost('uid-banned'), edit(D, { 'users/uid-banned': edit(D['users/uid-banned'], { restrictions: edit(D['users/uid-banned'].restrictions, { banned: true }) }) })), false);
  expect('user', 'create post as timed-out denied', create('user', 'posts/p-new', mkPost('uid-timed')), false);
  expect('user', 'create post as noperm denied', create('user', 'posts/p-new', mkPost('uid-noperm')), false);
  expect('user', 'create own valid post allowed (uid-other)', create('other', 'posts/p-new', mkPost('uid-other')), true);
  expect('user', 'author edit own post allowed', update('user', 'posts/p1', edit(D['posts/p1'], { title_en: 'Updated', updatedAt: NOW2 })), true);
  expect('user', 'author edit during readOnly denied', update('user', 'posts/p1', edit(D['posts/p1'], { title_en: 'Updated', updatedAt: NOW2 }), edit(D, { 'siteControl/state': mkControl({ readOnly: true }) })), false);
  expect('user', 'author edit during lockdown denied', update('user', 'posts/p1', edit(D['posts/p1'], { title_en: 'Updated', updatedAt: NOW2 }), edit(D, { 'siteControl/state': mkControl({ lockdown: true }) })), false);
  expect('user', 'author edit with canEditOwn=false denied', update('user', 'posts/p1', edit(D['posts/p1'], { title_en: 'Updated', updatedAt: NOW2 }), edit(D, { 'users/uid-user': edit(D['users/uid-user'], { restrictions: edit(D['users/uid-user'].restrictions, { canEditOwn: false }) }) })), false);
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

  // profile (users/{uid})
  expect('user', 'read own users doc', get('user', 'users/uid-user'), true);
  expect('user', 'read other users doc denied', get('user', 'users/uid-other'), false);
  expect('user', 'list users denied', list('user', 'users'), false);
  expect('user', 'self update lang allowed', update('user', 'users/uid-user', edit(D['users/uid-user'], { lang: 'ko' })), true);
  expect('user', 'self update lastSeenAt allowed', update('user', 'users/uid-user', edit(D['users/uid-user'], { lastSeenAt: NOW2, lastUserAgent: 'Mozilla/5.0 New' })), true);
  expect('user', 'self update lastSeenAt going backwards denied', update('user', 'users/uid-user', edit(D['users/uid-user'], { lastSeenAt: T0 - 1 })), false);
  expect('user', 'self update lastSeenAt in the future denied', update('user', 'users/uid-user', edit(D['users/uid-user'], { lastSeenAt: NOW2 + 600000 })), false);
  expect('user', 'self change email denied', update('user', 'users/uid-user', edit(D['users/uid-user'], { email: 'hacker@evil.test' })), false);
  expect('user', 'self change displayName denied', update('user', 'users/uid-user', edit(D['users/uid-user'], { displayName: 'Renamed' })), false);
  expect('user', 'self change createdAt denied', update('user', 'users/uid-user', edit(D['users/uid-user'], { createdAt: T0 - 1 })), false);
  expect('user', 'self change status to rejected denied', update('user', 'users/uid-user', edit(D['users/uid-user'], { status: 'rejected' })), false);
  expect('user', 'self-approve from pending denied', update('user', 'users/uid-user', edit(D['users/uid-user'], { status: 'approved', approvedBy: 'uid-user', approvedAt: NOW2 }), edit(D, { 'users/uid-user': edit(D['users/uid-user'], { status: 'pending', approvedBy: '', approvedAt: 0 }) })), false);
  expect('user', 'self change restrictions denied', update('user', 'users/uid-user', edit(D['users/uid-user'], { restrictions: edit(D['users/uid-user'].restrictions, { canCreate: false }) })), false);
  expect('user', 'self change approvedBy/approvedAt denied', update('user', 'users/uid-user', edit(D['users/uid-user'], { approvedBy: 'uid-user', approvedAt: NOW2 })), false);
  expect('user', 'write another user profile denied', update('user', 'users/uid-banned', edit(D['users/uid-banned'], { status: 'approved' })), false);

  // roles
  expect('user', 'missing roles doc → get own role path allowed (no doc = regular user)', get('user', 'roles/uid-user'), true);
  // missing-role = plain user pattern (extra guards)
  const roleUserDocs = edit(D, { 'roles/uid-other': { role: 'user' } });
  expect('user', 'roles doc with role="user" is still treated as plain user (no staff power)',
    update('other', 'siteControl/state', mkControl({ lockdown: true, updatedBy: 'uid-other' }), roleUserDocs), false);
  const roleRootDocs = edit(D, { 'roles/uid-other': { role: 'root' } });
  expect('user', 'roles doc with unexpected role value falls back to plain user',
    create('other', 'logs/l-root-1', mkLog('uid-other', EMAILS['uid-other'], 'admin', 'admin.lockdown'), roleRootDocs), false);
  expect('user', 'roles doc with unexpected role value → actorRole user log allowed',
    create('other', 'logs/l-root-2', mkLog('uid-other', EMAILS['uid-other'], 'user', 'post.view'), roleRootDocs), true);
  expect('user', 'missing roles doc → cannot approve another pending user (not staff)',
    update('user', 'users/uid-pending', edit(D['users/uid-pending'], { status: 'approved', approvedBy: 'uid-user', approvedAt: NOW2 })), false);
  expect('user', 'treated as regular user without roles doc: log actorRole user allowed', create('user', 'logs/l-norole-1', mkLog('uid-user', EMAILS['uid-user'], 'user', 'post.view')), true);
  expect('user', 'treated as regular user without roles doc: log actorRole subadmin denied', create('user', 'logs/l-norole-2', mkLog('uid-user', EMAILS['uid-user'], 'subadmin', 'post.view')), false);
  expect('user', 'read admin role denied', get('user', 'roles/uid-admin'), false);
  expect('user', 'list roles denied', list('user', 'roles'), false);
  expect('user', 'write roles denied (Console-only)', create('user', 'roles/uid-user', { role: 'admin' }), false);
  expect('user', 'create regular-user roles doc denied (roles holds admin/subadmin only)', create('user', 'roles/uid-user', { role: 'user' }), false);
  expect('user', 'create own admin role denied', create('user', 'roles/uid-user2', { role: 'admin' }), false);

  // site control
  expect('user', 'write siteControl/state denied', update('user', 'siteControl/state', mkControl({ lockdown: true, updatedBy: 'uid-user' })), false);

  // share quota (days/{YYYY-MM-DD})
  expect('user', 'read own quota allowed', get('user', 'shareQuota/uid-user/days/' + TODAY), true);
  expect('user', 'read other quota denied', get('user', 'shareQuota/uid-other/days/' + TODAY), false);
  expect('user', 'quota increment 1→2 allowed (limit 3)', update('user', 'shareQuota/uid-user/days/' + TODAY, mkQuota(2)), true);
  expect('user', 'quota increment 2→3 allowed (reaches limit 3)', update('user', 'shareQuota/uid-user/days/' + TODAY, mkQuota(3), edit(D, { ['shareQuota/uid-user/days/' + TODAY]: mkQuota(2) })), true);
  expect('user', 'quota increment 3→4 over limit denied', update('user', 'shareQuota/uid-user/days/' + TODAY, mkQuota(4), edit(D, { ['shareQuota/uid-user/days/' + TODAY]: mkQuota(3) })), false);
  expect('user', 'quota increment 1→3 (jump +2) denied', update('user', 'shareQuota/uid-user/days/' + TODAY, mkQuota(3)), false);
  expect('user', 'quota increment 1→0 (decrement) denied', update('user', 'shareQuota/uid-user/days/' + TODAY, mkQuota(0)), false);
  expect('user', 'quota create first write count=1 allowed (new date)', create('user', 'shareQuota/uid-user/days/2099-01-01', mkQuota(1)), true);
  expect('user', 'quota create starting at 2 denied', create('user', 'shareQuota/uid-user/days/2099-01-01', mkQuota(2)), false);
  expect('user', 'quota create with extra field denied', create('user', 'shareQuota/uid-user/days/2099-01-01', { count: 1, hacked: true }), false);
  expect('user', 'quota create with bad date key denied', create('user', 'shareQuota/uid-user/days/not-a-date', mkQuota(1)), false);
  expect('user', 'quota update with bad date key denied', update('user', 'shareQuota/uid-user/days/not-a-date', mkQuota(2), edit(D, { 'shareQuota/uid-user/days/not-a-date': mkQuota(1) })), false);
  expect('user', 'quota increment on other user denied', update('user', 'shareQuota/uid-other/days/' + TODAY, mkQuota(1), edit(D, { ['shareQuota/uid-other/days/' + TODAY]: mkQuota(0) })), false);
  expect('user', 'banned user quota create denied', create('banned', 'shareQuota/uid-banned/days/' + TODAY, mkQuota(1)), false);
  expect('user', 'canShare=false user quota create denied', create('noperm', 'shareQuota/uid-noperm/days/' + TODAY, mkQuota(1)), false);
  expect('user', 'timed-out user quota create denied', create('timed', 'shareQuota/uid-timed/days/' + TODAY, mkQuota(1)), false);
  expect('user', 'readOnly blocks quota create', create('user', 'shareQuota/uid-user/days/2099-01-02', mkQuota(1), edit(D, { 'siteControl/state': mkControl({ readOnly: true }) })), false);
  expect('user', 'lockdown blocks quota update', update('user', 'shareQuota/uid-user/days/' + TODAY, mkQuota(2), edit(D, { 'siteControl/state': mkControl({ lockdown: true }) })), false);
  expect('user', 'limit 0 blocks quota create', create('user', 'shareQuota/uid-user/days/2099-01-03', mkQuota(1), edit(D, { 'siteControl/state': mkControl({ dailyShareLimit: 0 }) })), false);

  // share links
  expect('user', 'list own shareLinks allowed (creatorUid == uid)', list('user', 'shareLinks', (() => { const dd = clone(D); dd['shareLinks/sh_other_0003'] = edit(dd['shareLinks/sh_other_0003'], { creatorUid: 'uid-user' }); return dd; })()), true);
  expect('user', 'list shareLinks containing other creator denied', list('user', 'shareLinks'), false);
  expect('user', 'create shareLink allowed (quota 1/3)', create('user', 'shareLinks/sh_user_0001', mkLink('uid-user')), true);
  expect('user', 'create shareLink with spoofed creatorUid denied', create('user', 'shareLinks/sh_user_0002', mkLink('uid-admin')), false);
  expect('user', 'create shareLink with clickCount 5 denied', create('user', 'shareLinks/sh_user_0003', mkLink('uid-user', { clickCount: 5 })), false);
  expect('user', 'create shareLink deleted=true denied', create('user', 'shareLinks/sh_user_0004', mkLink('uid-user', { deleted: true })), false);
  expect('user', 'create shareLink missing fields denied', create('user', 'shareLinks/sh_user_0005', { creatorUid: 'uid-user', postId: 'p1', createdAt: NOW2 }), false);
  expect('user', 'create shareLink bad id key denied', create('user', 'shareLinks/ab', mkLink('uid-user')), false);
  expect('user', 'create shareLink non-sh id denied', create('user', 'shareLinks/xuser_0001', mkLink('uid-user')), false);
  expect('user', 'create shareLink with old createdAt denied', create('user', 'shareLinks/sh_user_0006', mkLink('uid-user', { createdAt: NOW2 - 1200000 })), false);
  expect('user', 'create shareLink without quota day doc denied', create('user', 'shareLinks/sh_user_0007', mkLink('uid-user', { quotaDate: '2099-01-01' })), false);
  expect('user', 'create shareLink with quota count 0 denied', create('user', 'shareLinks/sh_user_0008', mkLink('uid-user', { quotaDate: '2098-01-01' }), edit(D, { 'shareQuota/uid-user/days/2098-01-01': mkQuota(0) })), false);
  expect('user', 'create shareLink over daily limit denied', create('user', 'shareLinks/sh_user_0009', mkLink('uid-user'), edit(D, { ['shareQuota/uid-user/days/' + TODAY]: mkQuota(4) })), false);
  expect('user', 'create shareLink during readOnly denied', create('user', 'shareLinks/sh_user_0010', mkLink('uid-user'), edit(D, { 'siteControl/state': mkControl({ readOnly: true }) })), false);
  expect('user', 'create shareLink during lockdown denied', create('user', 'shareLinks/sh_user_0011', mkLink('uid-user'), edit(D, { 'siteControl/state': mkControl({ lockdown: true }) })), false);
  expect('user', 'canShare=false user shareLink create denied', create('noperm', 'shareLinks/sh_noperm_0001', mkLink('uid-noperm'), edit(D, { ['shareQuota/uid-noperm/days/' + TODAY]: mkQuota(1) })), false);
  expect('user', 'banned user shareLink create denied', create('banned', 'shareLinks/sh_banned_0001', mkLink('uid-banned'), edit(D, { ['shareQuota/uid-banned/days/' + TODAY]: mkQuota(1) })), false);
  expect('user', 'timed-out user shareLink create denied', create('timed', 'shareLinks/sh_timed_0001', mkLink('uid-timed'), edit(D, { ['shareQuota/uid-timed/days/' + TODAY]: mkQuota(1) })), false);
  expect('user', 'soft delete own shareLink allowed', update('user', 'shareLinks/sh_active_0001', edit(D['shareLinks/sh_active_0001'], { deleted: true, deletedAt: NOW2, deletedBy: 'uid-user' })), true);
  expect('user', 'soft delete own shareLink with spoofed deletedBy denied', update('user', 'shareLinks/sh_active_0001', edit(D['shareLinks/sh_active_0001'], { deleted: true, deletedAt: NOW2, deletedBy: 'uid-admin' })), false);
  expect('user', 'soft delete own shareLink during readOnly denied', update('user', 'shareLinks/sh_active_0001', edit(D['shareLinks/sh_active_0001'], { deleted: true, deletedAt: NOW2, deletedBy: 'uid-user' }), edit(D, { 'siteControl/state': mkControl({ readOnly: true }) })), false);
  expect('user', 'soft delete other user link denied', update('user', 'shareLinks/sh_other_0003', edit(D['shareLinks/sh_other_0003'], { deleted: true, deletedAt: NOW2, deletedBy: 'uid-user' })), false);
  expect('user', 'restore own link allowed', update('user', 'shareLinks/sh_deleted_0002', edit(D['shareLinks/sh_deleted_0002'], { deleted: false, deletedAt: 0, deletedBy: '' })), true);
  expect('user', 'restore own link with non-empty deletedBy denied', update('user', 'shareLinks/sh_deleted_0002', edit(D['shareLinks/sh_deleted_0002'], { deleted: false, deletedAt: 0, deletedBy: 'uid-user' })), false);
  expect('user', 'hard delete shareLink denied', del('user', 'shareLinks/sh_active_0001'), false);

  // activity / visits / logs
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
  expect('user', 'create activity_views with extra field denied', create('user', 'users/uid-user/activity_views/v2', mkViewLog({ extra: true })), false);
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

  // signup (self create of the merged users doc)
  setGroup('fs:user');
  const signupAuth = { uid: 'uid-fresh', token: { email: 'fresh@wm.test' } };
  const signupUser = (patch) => edit({
    email: 'fresh@wm.test', displayName: 'Fresh Kid', status: 'pending', lang: 'ko',
    restrictions: { canCreate: true, canShare: true, canEditOwn: true, banned: false, timeoutUntil: 0 },
    createdAt: NOW2, lastSeenAt: NOW2, lastUserAgent: 'Mozilla/5.0 Test', approvedBy: '', approvedAt: 0,
  }, patch || {});
  expect('user', 'signup: signed-in user cannot create another uid doc', create('user', 'users/uid-fresh', signupUser(), undefined), false);
  expect('user', 'signup: fresh uid creates pending users doc allowed', fsEngine.checkCreate('users/uid-fresh', signupUser(), { auth: signupAuth, now: NOW2, docs: D }).allowed, true);
  expect('user', 'signup: self create approved denied (autoApprove off)', fsEngine.checkCreate('users/uid-fresh', signupUser({ status: 'approved', approvedAt: NOW2 }), { auth: signupAuth, now: NOW2, docs: D }).allowed, false);
  const docsAuto = edit(D, { 'siteControl/state': mkControl({ autoApproveSignup: true }) });
  expect('user', 'signup: auto-approved allowed when autoApproveSignup on (approvedBy empty)', fsEngine.checkCreate('users/uid-fresh', signupUser({ status: 'approved', approvedAt: NOW2 }), { auth: signupAuth, now: NOW2, docs: docsAuto }).allowed, true);
  expect('user', 'signup: auto-approved with approvedBy self denied', fsEngine.checkCreate('users/uid-fresh', signupUser({ status: 'approved', approvedAt: NOW2, approvedBy: 'uid-fresh' }), { auth: signupAuth, now: NOW2, docs: docsAuto }).allowed, false);
  expect('user', 'signup: approved with approvedBy set denied (autoApprove off)', fsEngine.checkCreate('users/uid-fresh', signupUser({ status: 'pending', approvedBy: 'uid-fresh' }), { auth: signupAuth, now: NOW2, docs: D }).allowed, false);
  expect('user', 'signup: create for another uid denied', fsEngine.checkCreate('users/uid-other2', signupUser(), { auth: signupAuth, now: NOW2, docs: D }).allowed, false);
  expect('user', 'signup: email mismatch denied', fsEngine.checkCreate('users/uid-fresh', signupUser({ email: 'other@wm.test' }), { auth: signupAuth, now: NOW2, docs: D }).allowed, false);
  expect('user', 'signup: self-granted restrictions denied', fsEngine.checkCreate('users/uid-fresh', signupUser({ restrictions: { canCreate: false, canShare: true, canEditOwn: true, banned: false, timeoutUntil: 0 } }), { auth: signupAuth, now: NOW2, docs: D }).allowed, false);
  expect('user', 'signup: extra unknown field denied', fsEngine.checkCreate('users/uid-fresh', Object.assign(signupUser(), { role: 'admin' }), { auth: signupAuth, now: NOW2, docs: D }).allowed, false);
  expect('user', 'signup: banned true denied', fsEngine.checkCreate('users/uid-fresh', signupUser({ restrictions: { canCreate: true, canShare: true, canEditOwn: true, banned: true, timeoutUntil: 0 } }), { auth: signupAuth, now: NOW2, docs: D }).allowed, false);
  expect('user', 'signup: pending with approvedAt non-zero denied', fsEngine.checkCreate('users/uid-fresh', signupUser({ approvedAt: NOW2 }), { auth: signupAuth, now: NOW2, docs: D }).allowed, false);
  expect('user', 'signup: lastSeenAt != createdAt denied', fsEngine.checkCreate('users/uid-fresh', signupUser({ lastSeenAt: NOW2 - 1000 }), { auth: signupAuth, now: NOW2, docs: D }).allowed, false);

  /* ── subadmin ──────────────────────────────────────────────────────── */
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
  expect('subadmin', 'read all users docs allowed', get('subadmin', 'users/uid-admin'), true);
  expect('subadmin', 'list users allowed', list('subadmin', 'users'), true);
  expect('subadmin', 'list roles allowed', list('subadmin', 'roles'), true);

  // subadmin moderation on the merged users doc
  expect('subadmin', 'approve pending plain user allowed (approvedBy == self)', update('subadmin', 'users/uid-pending', edit(D['users/uid-pending'], { status: 'approved', approvedBy: 'uid-sub', approvedAt: NOW2 })), true);
  expect('subadmin', 'reject pending plain user allowed (approval fields cleared)', update('subadmin', 'users/uid-pending', edit(D['users/uid-pending'], { status: 'rejected', approvedBy: '', approvedAt: 0 })), true);
  expect('subadmin', 'approve plain user with admin-spoofed approvedBy denied', update('subadmin', 'users/uid-pending', edit(D['users/uid-pending'], { status: 'approved', approvedBy: 'uid-admin', approvedAt: NOW2 })), false);
  expect('subadmin', 'approve plain user without approvedBy denied', update('subadmin', 'users/uid-pending', edit(D['users/uid-pending'], { status: 'approved', approvedAt: NOW2 })), false);
  expect('subadmin', 'reject plain user keeping approvedBy denied', update('subadmin', 'users/uid-pending', edit(D['users/uid-pending'], { status: 'rejected', approvedBy: 'uid-sub', approvedAt: NOW2 })), false);
  expect('subadmin', 'ban plain user (restrictions only) allowed', update('subadmin', 'users/uid-user', edit(D['users/uid-user'], { restrictions: edit(D['users/uid-user'].restrictions, { banned: true }) })), true);
  expect('subadmin', 'reject + restrict a plain user in one write allowed', update('subadmin', 'users/uid-user', edit(D['users/uid-user'], { status: 'rejected', restrictions: edit(D['users/uid-user'].restrictions, { banned: true }), approvedBy: '', approvedAt: 0 })), true);
  expect('subadmin', 'change email of user denied', update('subadmin', 'users/uid-user', edit(D['users/uid-user'], { email: 'x@evil.test' })), false);
  expect('subadmin', 'change displayName of user denied', update('subadmin', 'users/uid-user', edit(D['users/uid-user'], { displayName: 'Renamed' })), false);
  expect('subadmin', 'change lang of user denied', update('subadmin', 'users/uid-user', edit(D['users/uid-user'], { lang: 'ko' })), false);
  expect('subadmin', 'modify admin account denied', update('subadmin', 'users/uid-admin', edit(D['users/uid-admin'], { status: 'rejected', approvedBy: '', approvedAt: 0 })), false);
  expect('subadmin', 'ban admin account denied', update('subadmin', 'users/uid-admin', edit(D['users/uid-admin'], { restrictions: edit(D['users/uid-admin'].restrictions, { banned: true }) })), false);
  expect('subadmin', 'modify another subadmin denied', update('subadmin', 'users/uid-sub2', edit(D['users/uid-sub2'], { status: 'rejected', approvedBy: '', approvedAt: 0 })), false);
  expect('subadmin', 'subadmin self-approve from pending denied', update('subadmin', 'users/uid-sub', edit(D['users/uid-sub'], { status: 'approved', approvedBy: 'uid-sub', approvedAt: NOW2 }), edit(D, { 'users/uid-sub': edit(D['users/uid-sub'], { status: 'pending', approvedBy: '', approvedAt: 0 }) })), false);
  expect('subadmin', 'subadmin self-restrict own doc via staff branch denied', update('subadmin', 'users/uid-sub', edit(D['users/uid-sub'], { restrictions: edit(D['users/uid-sub'].restrictions, { banned: true }) })), false);
  expect('subadmin', 'subadmin own lang change allowed (self profile branch)', update('subadmin', 'users/uid-sub', edit(D['users/uid-sub'], { lang: 'ko' })), true);
  expect('subadmin', 'subadmin approve user with invalid status value denied', update('subadmin', 'users/uid-pending', edit(D['users/uid-pending'], { status: 'root' })), false);
  expect('subadmin', 'subadmin delete users doc denied', del('subadmin', 'users/uid-pending'), false);
  expect('subadmin', 'write own role denied', update('subadmin', 'roles/uid-sub', { role: 'admin' }, edit(D, { 'roles/uid-sub': { role: 'subadmin' } })), false);
  expect('subadmin', 'create roles doc denied', create('subadmin', 'roles/uid-new', { role: 'admin' }), false);
  expect('subadmin', 'write siteControl/state denied', update('subadmin', 'siteControl/state', mkControl({ dailyShareLimit: 99, updatedBy: 'uid-sub' })), false);
  expect('subadmin', 'read siteControl/state allowed', get('subadmin', 'siteControl/state'), true);
  expect('subadmin', 'read shareVisits allowed', get('subadmin', 'shareVisits/v-u-1', Object.assign({}, D, { 'shareVisits/v-u-1': mkVisit('uid-user') })), true);
  expect('subadmin', 'delete shareVisit denied', del('subadmin', 'shareVisits/v-u-1', Object.assign({}, D, { 'shareVisits/v-u-1': mkVisit('uid-user') })), false);
  expect('subadmin', 'create shareVisit allowed', create('subadmin', 'shareVisits/v-s-1', mkVisit('uid-sub')), true);

  // subadmin share links
  expect('subadmin', 'list shareLinks allowed (staff)', list('subadmin', 'shareLinks'), true);
  expect('subadmin', 'soft delete any shareLink allowed', update('subadmin', 'shareLinks/sh_active_0001', edit(D['shareLinks/sh_active_0001'], { deleted: true, deletedAt: NOW2, deletedBy: 'uid-sub' })), true);
  expect('subadmin', 'restore shareLink allowed', update('subadmin', 'shareLinks/sh_deleted_0002', edit(D['shareLinks/sh_deleted_0002'], { deleted: false, deletedAt: 0, deletedBy: '' })), true);
  expect('subadmin', 'soft delete shareLink with spoofed deletedBy denied', update('subadmin', 'shareLinks/sh_active_0001', edit(D['shareLinks/sh_active_0001'], { deleted: true, deletedAt: NOW2, deletedBy: 'uid-admin' })), false);
  expect('subadmin', 'hard delete shareLink denied', del('subadmin', 'shareLinks/sh_active_0001'), false);
  expect('subadmin', 'edit shareLink creatorUid denied', update('subadmin', 'shareLinks/sh_active_0001', edit(D['shareLinks/sh_active_0001'], { creatorUid: 'uid-sub' })), false);
  expect('subadmin', 'create shareLink allowed (approved, canShare, quota read)', create('subadmin', 'shareLinks/sh_sub_0001', mkLink('uid-sub'), edit(D, { ['shareQuota/uid-sub/days/' + TODAY]: mkQuota(1) })), true);
  expect('subadmin', 'create shareLink without quota day doc denied', create('subadmin', 'shareLinks/sh_sub_0002', mkLink('uid-sub')), false);
  expect('subadmin', 'read all quotas allowed (staff)', get('subadmin', 'shareQuota/uid-user/days/' + TODAY), true);
  expect('subadmin', 'increment other user quota denied', update('subadmin', 'shareQuota/uid-user/days/' + TODAY, mkQuota(2)), false);
  expect('subadmin', 'list quota days allowed (staff)', list('subadmin', 'shareQuota/uid-user/days'), true);

  /* ── admin ─────────────────────────────────────────────────────────── */
  setGroup('fs:admin');
  expect('admin', 'get live post', get('admin', 'posts/p1'), true);
  expect('admin', 'get soft-deleted post', get('admin', 'posts/p2-del'), true);
  expect('admin', 'get post during lockdown', get('admin', 'posts/p1', edit(D, { 'siteControl/state': mkControl({ lockdown: true }) })), true);
  expect('admin', 'create post with authorUid official-seed (seed)', create('admin', 'posts/p-seed', mkPost('official-seed', { authorName: 'Jeong Jae Yun' })), true);
  expect('admin', 'create post during readOnly allowed (admin bypass)', create('admin', 'posts/p-new', mkPost('uid-admin'), edit(D, { 'siteControl/state': mkControl({ readOnly: true }) })), true);
  expect('admin', 'update any post (full)', update('admin', 'posts/p3-other', edit(D['posts/p3-other'], { title_en: 'Admin edit', updatedAt: NOW2 })), true);
  expect('admin', 'hard delete any post', del('admin', 'posts/p1'), true);
  expect('admin', 'admin above schema: invalid shell allowed (full power)', create('admin', 'posts/p-bad', mkPost('uid-admin', { shell: 'bash' })), true);
  expect('admin', 'admin above schema: missing key allowed (full power)', create('admin', 'posts/p-bad2', (() => { const p = mkPost('uid-admin'); delete p.qa; return p; })()), true);
  expect('admin', 'read logs', get('admin', 'logs/l1', Object.assign({}, D, { 'logs/l1': mkLog('uid-user', EMAILS['uid-user'], 'user', 'post.view') })), true);
  expect('admin', 'create own admin log', create('admin', 'logs/l-a-1', mkLog('uid-admin', EMAILS['uid-admin'], 'admin', 'admin.lockdown')), true);
  expect('admin', 'create admin.self_approve log allowed', create('admin', 'logs/l-a-2', mkLog('uid-admin', EMAILS['uid-admin'], 'admin', 'admin.self_approve')), true);
  expect('admin', 'log still immutable for admin (update denied)', update('admin', 'logs/l1', edit(mkLog('uid-user', EMAILS['uid-user'], 'user', 'post.view'), { meta: 'edited' }), Object.assign({}, D, { 'logs/l1': mkLog('uid-user', EMAILS['uid-user'], 'user', 'post.view') })), false);
  expect('admin', 'log still immutable for admin (delete denied)', del('admin', 'logs/l1', Object.assign({}, D, { 'logs/l1': mkLog('uid-user', EMAILS['uid-user'], 'user', 'post.view') })), false);
  expect('admin', 'read all activity', get('admin', 'users/uid-user/activity_codes/c1', Object.assign({}, D, { 'users/uid-user/activity_codes/c1': mkCodeLog() })), true);
  expect('admin', 'list users allowed', list('admin', 'users'), true);
  expect('admin', 'list roles allowed', list('admin', 'roles'), true);
  expect('admin', 'list shareLinks allowed', list('admin', 'shareLinks'), true);

  // admin managing other accounts (full power, schema validated)
  expect('admin', 'admin approves another pending user (approvedBy == self)', update('admin', 'users/uid-pending', edit(D['users/uid-pending'], { status: 'approved', approvedBy: 'uid-admin', approvedAt: NOW2 })), true);
  expect('admin', 'admin rejects another user', update('admin', 'users/uid-pending', edit(D['users/uid-pending'], { status: 'rejected', approvedBy: '', approvedAt: 0 })), true);
  expect('admin', 'admin edits another admin account', update('admin', 'users/uid-other-admin', edit(D['users/uid-other-admin'], { displayName: 'Head Admin' })), true);
  expect('admin', 'admin invalid status value denied (validate)', update('admin', 'users/uid-user', edit(D['users/uid-user'], { status: 'superuser' })), false);
  expect('admin', 'admin unknown user field denied (validate)', update('admin', 'users/uid-user', Object.assign(edit(D['users/uid-user'], {}), { superPower: true })), false);
  expect('admin', 'admin delete users doc allowed', del('admin', 'users/uid-pending'), true);

  // admin self-approval (new feature)
  expect('admin', 'admin self-approve pending -> approved with approvedBy == own uid allowed',
    update('admin2', 'users/uid-admin2', edit(D['users/uid-admin2'], { status: 'approved', approvedBy: 'uid-admin2', approvedAt: NOW2 })), true);
  expect('admin', 'admin self-approve with approvedBy != own uid denied',
    update('admin2', 'users/uid-admin2', edit(D['users/uid-admin2'], { status: 'approved', approvedBy: 'uid-admin', approvedAt: NOW2 })), false);
  expect('admin', 'admin self-approve with empty approvedBy denied',
    update('admin2', 'users/uid-admin2', edit(D['users/uid-admin2'], { status: 'approved', approvedBy: '', approvedAt: NOW2 })), false);
  expect('admin', 'admin self-approve with approvedAt 0 denied',
    update('admin2', 'users/uid-admin2', edit(D['users/uid-admin2'], { status: 'approved', approvedBy: 'uid-admin2', approvedAt: 0 })), false);
  expect('admin', 'admin self-approve with stale approvedAt denied',
    update('admin2', 'users/uid-admin2', edit(D['users/uid-admin2'], { status: 'approved', approvedBy: 'uid-admin2', approvedAt: NOW2 - 3600000 })), false);
  expect('admin', 'admin self-approve while also changing restrictions denied',
    update('admin2', 'users/uid-admin2', edit(D['users/uid-admin2'], { status: 'approved', approvedBy: 'uid-admin2', approvedAt: NOW2, restrictions: edit(D['users/uid-admin2'].restrictions, { canShare: false }) })), false);
  expect('admin', 'admin self status -> rejected denied (self-approve only to approved)',
    update('admin2', 'users/uid-admin2', edit(D['users/uid-admin2'], { status: 'rejected', approvedBy: '', approvedAt: 0 })), false);
  expect('admin', 'admin self restrictions update allowed',
    update('admin2', 'users/uid-admin2', edit(D['users/uid-admin2'], { restrictions: edit(D['users/uid-admin2'].restrictions, { canShare: false }) })), true);
  expect('admin', 'admin self profile lang update allowed',
    update('admin2', 'users/uid-admin2', edit(D['users/uid-admin2'], { lang: 'ko' })), true);
  expect('admin', 'admin self email change denied',
    update('admin2', 'users/uid-admin2', edit(D['users/uid-admin2'], { email: 'hack@evil.test' })), false);
  expect('admin', 'admin re-approve own already-approved doc with own uid allowed',
    update('admin', 'users/uid-admin', edit(D['users/uid-admin'], { status: 'approved', approvedBy: 'uid-admin', approvedAt: NOW2 })), true);
  expect('admin', 'admin re-approve own doc with other approver denied',
    update('admin', 'users/uid-admin', edit(D['users/uid-admin'], { status: 'approved', approvedBy: 'uid-sub', approvedAt: NOW2 })), false);
  expect('admin', 'approve via subadmin for admin account denied', update('subadmin', 'users/uid-admin2', edit(D['users/uid-admin2'], { status: 'approved', approvedBy: 'uid-sub', approvedAt: NOW2 })), false);

  // roles stay Console-only for admin
  expect('admin', 'roles still Console-only (admin write denied)', create('admin', 'roles/uid-user', { role: 'admin' }), false);
  expect('admin', 'roles create denied for admin', create('admin', 'roles/uid-new', { role: 'admin' }), false);
  expect('admin', 'roles delete denied for admin', del('admin', 'roles/uid-sub'), false);

  // site control
  expect('admin', 'write siteControl/state valid allowed', update('admin', 'siteControl/state', mkControl({ readOnly: true, dailyShareLimit: 20, updatedAt: NOW2, updatedBy: 'uid-admin' })), true);
  expect('admin', 'create siteControl/state allowed', create('admin', 'siteControl/state', mkControl({ updatedAt: NOW2, updatedBy: 'uid-admin' }), (() => { const dd = clone(D); delete dd['siteControl/state']; return dd; })()), true);
  expect('admin', 'write siteControl invalid dailyShareLimit 500 denied', update('admin', 'siteControl/state', mkControl({ dailyShareLimit: 500, updatedAt: NOW2, updatedBy: 'uid-admin' })), false);
  expect('admin', 'write siteControl non-integer dailyShareLimit denied', update('admin', 'siteControl/state', mkControl({ dailyShareLimit: 2.5, updatedAt: NOW2, updatedBy: 'uid-admin' })), false);
  expect('admin', 'write siteControl unknown doc denied', create('admin', 'siteControl/other-doc', mkControl()), false);
  expect('admin', 'write siteControl updatedBy mismatch denied', update('admin', 'siteControl/state', mkControl({ updatedAt: NOW2, updatedBy: 'uid-someone' })), false);
  expect('admin', 'write siteControl unknown field denied', update('admin', 'siteControl/state', Object.assign(mkControl({ updatedAt: NOW2, updatedBy: 'uid-admin' }), { hacked: true })), false);
  expect('admin', 'write siteControl maintenanceMessage too long denied', update('admin', 'siteControl/state', mkControl({ maintenanceMessage: 'x'.repeat(501), updatedAt: NOW2, updatedBy: 'uid-admin' })), false);

  // quota
  expect('admin', 'admin resets any quota doc allowed', update('admin', 'shareQuota/uid-user/days/' + TODAY, mkQuota(0)), true);
  expect('admin', 'admin creates quota doc for any user allowed', create('admin', 'shareQuota/uid-other/days/' + TODAY, mkQuota(5)), true);
  expect('admin', 'admin hard deletes quota doc allowed', del('admin', 'shareQuota/uid-user/days/' + TODAY), true);
  expect('admin', 'read shareVisits', get('admin', 'shareVisits/v-u-1', Object.assign({}, D, { 'shareVisits/v-u-1': mkVisit('uid-user') })), true);
  expect('admin', 'delete shareVisit allowed', del('admin', 'shareVisits/v-u-1', Object.assign({}, D, { 'shareVisits/v-u-1': mkVisit('uid-user') })), true);
  expect('admin', 'hard delete shareLink allowed', del('admin', 'shareLinks/sh_active_0001'), true);
}

/* ═══════════════════════════════════════════════════════════════════════
   MAIN
   ═══════════════════════════════════════════════════════════════════════ */
function main() {
  console.log('Windows Manual — Firestore-only rules grammar + role simulation');
  console.log('  Firestore : ' + FS_PATH);

  let fsRaw = '';
  try { fsRaw = fs.readFileSync(FS_PATH, 'utf8'); } catch (e) { console.log('!! cannot read Firestore rules: ' + e.message); }

  const fsInfo = checkFirestoreGrammar(fsRaw);
  if (fsInfo.engine) runFsSimulation(fsInfo.engine);

  console.log('\n── Results by group ──');
  Object.keys(groups).forEach((g) => {
    const gg = groups[g];
    console.log('  ' + g.padEnd(22) + ' ' + gg.pass + '/' + (gg.pass + gg.fail) + (gg.fail ? '  FAIL ' + gg.fail : ''));
  });
  console.log('\nTOTAL: ' + totalPass + '/' + (totalPass + totalFail) + ' passed, ' + totalFail + ' failed');

  if (JSON_OUT) {
    fs.writeFileSync(JSON_OUT, JSON.stringify({
      generatedAt: new Date().toISOString(), fsPath: FS_PATH, fsBytes: fsInfo.size,
      passed: totalPass, failed: totalFail, groups, failures,
    }, null, 2));
  }
  process.exit(totalFail ? 1 : 0);
}

main();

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
// Share quota day = KST midnight bucket (epoch ms aligned to +9h): same formula as js/app.js shareDayStart().
const KST_OFFSET_MS = 9 * 3600 * 1000;
const DAY_MS = 86400000;
const KST_DAY_START = Math.floor((NOW + KST_OFFSET_MS) / DAY_MS) * DAY_MS - KST_OFFSET_MS;
const KST_TODAY = new Date(NOW + KST_OFFSET_MS).toISOString().slice(0, 10);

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

/* ── Firestore static query-analyzer simulation ──
   Real Cloud Firestore proves a list rule against the query's where() constraints instead of
   reading each document ("rules are not filters"). A rule condition on a resource field is
   provable only when it is a direct field comparison (resource.data.field == / <= / ...).
   resource.data.get(...) and `!=` on resource fields can never be matched to a query filter,
   so real Firestore rejects the whole list query with permission-denied. This walks the rule
   AST of every allow list / read rule and reports those unprovable constructs. */
function analyzeListRuleAst(ast) {
  const fnMap = (ast && ast.functions) || {};
  const out = [];
  function walk(node, visit) {
    if (!node || typeof node !== 'object') return;
    visit(node);
    Object.keys(node).forEach((k) => {
      if (k === 'pos') return;
      const v = node[k];
      if (Array.isArray(v)) v.forEach((c) => { if (c && typeof c === 'object' && c.t) walk(c, visit); });
      else if (v && typeof v === 'object' && v.t) walk(v, visit);
    });
  }
  const useCache = {};
  function fnUsesResource(name) {
    if (Object.prototype.hasOwnProperty.call(useCache, name)) return useCache[name];
    const fn = fnMap[name];
    if (!fn) return false;
    let uses = false;
    const calls = {};
    function scan(node) {
      walk(node, (n) => {
        if (n.t === 'ident' && n.name === 'resource') uses = true;
        if (n.t === 'call' && n.callee && n.callee.t === 'ident' && fnMap[n.callee.name]) calls[n.callee.name] = true;
      });
    }
    fn.lets.forEach((l) => scan(l.expr));
    scan(fn.ret);
    Object.keys(calls).forEach((c) => { if (c !== name && fnUsesResource(c)) uses = true; });
    useCache[name] = uses;
    return uses;
  }
  function usesResource(node) {
    let res = false;
    walk(node, (n) => {
      if (n.t === 'ident' && n.name === 'resource') res = true;
      if (n.t === 'call' && n.callee && n.callee.t === 'ident' && fnUsesResource(n.callee.name)) res = true;
    });
    return res;
  }
  function rootedAtResource(node) {
    let cur = node;
    while (cur && (cur.t === 'member' || cur.t === 'index' || cur.t === 'call')) {
      cur = cur.t === 'call' ? cur.callee : cur.obj;
    }
    return !!(cur && cur.t === 'ident' && cur.name === 'resource');
  }
  (ast && ast.allows ? ast.allows : []).forEach((a) => {
    const methods = a.methods || [];
    if (methods.indexOf('list') < 0 && methods.indexOf('read') < 0) return;
    const label = 'allow ' + methods.join(', ') + ' @ /' + (a.template || []).map((s) => s.wild ? '{' + s.name + '}' : s.lit).join('/');
    walk(a.expr, (n) => {
      if (n.t === 'call' && n.callee && n.callee.t === 'member' && n.callee.prop === 'get' && rootedAtResource(n.callee.obj)) {
        out.push(label + ': resource.data.get(...) is not provable from a query constraint');
      }
      if (n.t === 'call' && n.callee && n.callee.t === 'ident' && fnMap[n.callee.name] && fnUsesResource(n.callee.name)) {
        out.push(label + ': helper ' + n.callee.name + '() reads resource and cannot be proven for list queries');
      }
      if (n.t === 'binary' && n.op === '!=' && (usesResource(n.left) || usesResource(n.right))) {
        out.push(label + ': != comparison on a resource field is not provable by Firestore query analyzer');
      }
      if (n.t === 'unary' && n.op === '!' && usesResource(n.arg)) {
        out.push(label + ': negated resource condition is not provable by Firestore query analyzer');
      }
      if (n.t === 'index' && rootedAtResource(n.obj)) {
        out.push(label + ': bracket/index access on resource data is not provable from a query constraint');
      }
    });
  });
  return out;
}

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
  check('Firestore rules has no "allow ...: if true" except the contentless public shareLinks get',
    !/allow\s+[a-z,\s]+:\s*if\s+true\s*;/.test(fsRaw.replace(/allow\s+get:\s*if\s+true\s*;/g, '\n')));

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
  check('shareQuota lives at the single doc shareQuota/{uid} (per-day days/{day} subcollection removed)',
    /match\s+\/shareQuota\/\{uid\}\s*\{/.test(fsRaw) && !/match\s+\/shareQuota\/\{uid\}\/days/.test(fsRaw));
  check('shareQuota update requires count == resource.count + 1',
    /request\.resource\.data\.count\s*==\s*resource\.data\.count\s*\+\s*1/.test(fsRaw));
  check('shareQuota capped by siteControl dailyShareLimit for plain users (staff ceiling 100000000)',
    /staffShareCapBypass\(\)\s*\?\s*100000000\s*:\s*dailyLimit\(\)/.test(fsRaw) &&
    /request\.resource\.data\.count\s*<=\s*dailyLimit\(\)/.test(fsRaw));
  check('logs are immutable (update/delete false)',
    /match\s+\/logs\/\{logId\}\s*\{[\s\S]*?allow\s+update,\s+delete:\s*if\s+false/.test(fsRaw));
  check('roleOf returns user unless role is admin|subadmin',
    /function roleOf\(uid\)[\s\S]{0,400}?in \['admin', 'subadmin'\][\s\S]{0,120}?: 'user'/.test(fsRaw));
  check('admin self-approval requires approvedBy == request.auth.uid',
    /after\.approvedBy == request\.auth\.uid/.test(fsRaw));
  check('subadmin update is restricted to roleOf(uid) == user (hoisted target role)',
    /let target = roleOf\(uid\)[\s\S]{0,1400}target == 'user'/.test(fsRaw));
  check('subadmin cannot update own doc via staff branch (!self; self = request.auth.uid == uid)',
    /let self = isSignedIn\(\) && request\.auth\.uid == uid;/.test(fsRaw) && /actor != 'user'[\s\S]{0,80}&& !self/.test(fsRaw));
  // ── 2027-01 admin upgrades: taxonomy + subadmin scope + status -> pending ──
  check('taxonomy entries live at taxonomy/{docId}/categories/{catId} and /shells/{shellId}',
    /match\s+\/taxonomy\/\{docId\}\/categories\/\{catId\}/.test(fsRaw) && /match\s+\/taxonomy\/\{docId\}\/shells\/\{shellId\}/.test(fsRaw));
  check('taxonomy read is public (docId == main) and write is admin-only + validated',
    /match\s+\/taxonomy\/\{docId\}\/categories\/\{catId\}\s*\{\s*allow\s+get,\s*list:\s*if\s+docId\s*==\s*'main'\s*;\s*allow\s+create,\s*update:\s*if\s+docId\s*==\s*'main'\s*&&\s*isAdmin\(\)\s*&&\s*validTaxId\(catId\)\s*&&\s*validTaxEntry/.test(fsRaw));
  check('taxonomy shell write is admin-only + validated',
    /match\s+\/taxonomy\/\{docId\}\/shells\/\{shellId\}\s*\{[\s\S]{0,220}allow\s+create,\s*update:\s*if\s+docId\s*==\s*'main'\s*&&\s*isAdmin\(\)\s*&&\s*validTaxId\(shellId\)\s*&&\s*validTaxEntry/.test(fsRaw));
  check('posts validate category/shell against admin-managed taxonomy',
    /categoryAllowed\(d\.category\)/.test(fsRaw) && /shellAllowed\(d\.shell\)/.test(fsRaw) && /validTaxId\(d\.category\)/.test(fsRaw) && /validTaxId\(d\.shell\)/.test(fsRaw));
  check('taxonomy fallback: built-in categories/shells valid while no taxonomy doc exists',
    /function\s+builtinCategory\(id\)\s*\{[\s\S]{0,200}'bcd'[\s\S]{0,120}'general'/.test(fsRaw) && /function\s+builtinShell\(id\)\s*\{[\s\S]{0,200}'cmd'[\s\S]{0,120}'tool'/.test(fsRaw));
  check('taxonomy soft-remove: deleted entry is rejected by categoryAllowed/shellAllowed',
    /get\(\/databases\/\$\(database\)\/documents\/taxonomy\/main\/categories\/\$\(id\)\)\.data\.get\('deleted', false\)\s*!=\s*true/.test(fsRaw) &&
    /get\(\/databases\/\$\(database\)\/documents\/taxonomy\/main\/shells\/\$\(id\)\)\.data\.get\('deleted', false\)\s*!=\s*true/.test(fsRaw));
  check('code activity log accepts safe custom shell ids (regex, no fixed enum)',
    /function\s+validCodeLog\(d\)[\s\S]{0,400}d\.shell is string && validTaxId\(d\.shell\)/.test(fsRaw));
  check('subadmin approval keys are ONLY status/approvedBy/approvedAt (no restrictions)',
    /actor != 'user'[\s\S]{0,300}changed\.hasOnly\(\['status', 'approvedBy', 'approvedAt'\]\)/.test(fsRaw) &&
    !/hasOnly\(\['status', 'restrictions'/.test(fsRaw));
  check('status may return to pending for non-approved transitions with approvedBy cleared',
    /status in \['pending', 'rejected'\][\s\S]{0,160}approvedBy == ''[\s\S]{0,80}approvedAt == 0/.test(fsRaw));
  check('subadmin cannot read logs (allow get, list: isAdmin only)',
    /match\s+\/logs\/\{logId\}\s*\{\s*allow\s+get,\s*list:\s*if\s+isSignedIn\(\)\s*&&\s*isAdmin\(\)/.test(fsRaw));
  check('subadmin cannot list all shareLinks (admin or creatorUid == self only, direct field for list queries)',
    /allow\s+list:\s*if\s+isSignedIn\(\)\s*&&\s*\(isAdmin\(\)\s*\|\|\s*resource\.data\.creatorUid\s*==\s*request\.auth\.uid\)/.test(fsRaw));
  check('subadmin cannot read others\' quota or activity (admin-only staff branches removed)',
    /match\s+\/shareQuota\/\{uid\}\s*\{[\s\S]{0,160}allow\s+get:\s*if\s+isSignedIn\(\)\s*&&\s*\(request\.auth\.uid == uid \|\| isAdmin\(\)\)[\s\S]{0,90}allow\s+list:\s*if\s+isSignedIn\(\)\s*&&\s*isAdmin\(\)/.test(fsRaw) &&
    /match\s+\/users\/\{uid\}\/activity_codes\/\{logId\}\s*\{\s*allow\s+get,\s*list:\s*if\s+isSignedIn\(\)\s*&&\s*\(request\.auth\.uid == uid \|\| isAdmin\(\)\)/.test(fsRaw) &&
    /match\s+\/users\/\{uid\}\/activity_views\/\{logId\}\s*\{\s*allow\s+get,\s*list:\s*if\s+isSignedIn\(\)\s*&&\s*\(request\.auth\.uid == uid \|\| isAdmin\(\)\)/.test(fsRaw));
  check('subadmin cannot read shareVisits of others (get keeps Map.get default; list uses direct creatorUid == self)',
    /match\s+\/shareVisits\/\{visitId\}\s*\{[\s\S]{0,260}allow\s+get:\s*if\s+isSignedIn\(\)\s*&&\s*\(isAdmin\(\)\s*\|\|\s*resource\.data\.get\('creatorUid', ''\)\s*==\s*request\.auth\.uid\);\s*allow\s+list:\s*if\s+isSignedIn\(\)\s*&&\s*\(isAdmin\(\)\s*\|\|\s*resource\.data\.creatorUid\s*==\s*request\.auth\.uid\);/.test(fsRaw));
  check('shareLinks update has no staff moderation branch (admin only; staff unlimited is create-only)',
    (function () {
      const m = fsRaw.match(/match\s+\/shareLinks\/\{shareId\}\s*\{[\s\S]*?\n    \}/);
      if (!m) return false;
      const u = m[0].match(/allow\s+update:[\s\S]*?(?=\n\s*allow\s+delete:)/);
      return !!u && !/isStaff\(\)/.test(u[0]);
    })());
  // ── 2027-01 #17077: admin unrestricted / staff unlimited shares / admin restrictions immutable ──
  check('admin restrictions immutable helper exists and guards users/{uid} update (canUpdateUser)',
    /function\s+adminRestrictionsImmutable\(uid\)\s*\{[\s\S]{0,220}request\.resource\.data\.restrictions\s*==\s*resource\.data\.restrictions/.test(fsRaw) &&
    /function canUpdateUser\(uid\)[\s\S]{0,700}adminRestrictionsImmutable\(uid\)/.test(fsRaw) &&
    /allow update: if canUpdateUser\(uid\);/.test(fsRaw));
  check('admin self restrictions update branch removed (no hasOnly restrictions-only branch)',
    !/affectedKeys\(\)\.hasOnly\(\['restrictions'\]\)/.test(fsRaw));
  check('staff share cap bypass helper used by shareQuota create/update and shareLinks slot authorization',
    /function\s+staffShareCapBypass\(\)\s*\{[\s\S]{0,80}return isStaff\(\);/.test(fsRaw) &&
    (fsRaw.match(/staffShareCapBypass\(\) \|\| request\.resource\.data\.count <= dailyLimit\(\)/g) || []).length >= 2 &&
    /shareSlotAuthorized\([\s\S]{0,520}staffShareCapBypass\(\) \? 100000000 : dailyLimit\(\)/.test(fsRaw) &&
    (fsRaw.match(/staffShareCapBypass\(\)/g) || []).length >= 5);
  check('shareLinks create has an isAdmin() bypass branch before eligibility/quota gates',
    /match\s+\/shareLinks\/\{shareId\}\s*\{[\s\S]*?allow\s+create:[\s\S]{0,1400}\(isAdmin\(\)\s*\|\|\s*\(request\.resource\.data\.createdAt/.test(fsRaw));
  check('admin-only activity soft delete: validActivitySoftDelete + update/delete rules on activity_codes, activity_views, activity_redirects, shareVisits',
    /function\s+validActivitySoftDelete\(before, after\)/.test(fsRaw) &&
    (fsRaw.match(/allow\s+update:\s*if\s+isAdmin\(\)\s*&&\s*validActivitySoftDelete\(resource\.data, request\.resource\.data\)/g) || []).length === 4 &&
    /match\s+\/users\/\{uid\}\/activity_redirects\/\{logId\}\s*\{[\s\S]*?allow\s+update:\s*if\s+isAdmin\(\)\s*&&\s*validActivitySoftDelete\(resource\.data, request\.resource\.data\)[\s\S]*?allow\s+delete:\s*if\s+isAdmin\(\);/.test(fsRaw) &&
    /match\s+\/shareVisits\/\{visitId\}[\s\S]*?allow\s+create:\s*if\s+\(isAdmin\(\)\s*\|\|\s*!lockdownOn\(\)\)[\s\S]*?allow\s+update:\s*if\s+isAdmin\(\)[\s\S]*?allow\s+delete:\s*if\s+isAdmin\(\);/.test(fsRaw));
  check('logs stay append-only immutable (allow update, delete: if false) even for admin',
    /match\s+\/logs\/\{logId\}\s*\{[\s\S]*?allow\s+update,\s+delete:\s*if\s+false/.test(fsRaw));

  // ── 2027-01 #17510/#17523/#17537/#17597: 10-tier grade system + post visibility + grade names ──
  check('gradeOf helper: role-derived admin=10 / subadmin=9, else users/{uid}.grade (1..8, default 1)',
    /function\s+gradeOf\(uid\)\s*\{[\s\S]{0,300}r == 'admin' \? 10 : \(r == 'subadmin' \? 9 : 0\)[\s\S]{0,300}u\.get\('grade', 1\)[\s\S]{0,160}g is int && g >= 1 && g <= 8 \? g : 1/.test(fsRaw));
  check('viewerGrade: signed-out visitors count as Grade 1',
    /function\s+viewerGrade\(\)\s*\{[\s\S]{0,90}return isSignedIn\(\) \? gradeOf\(request\.auth\.uid\) : 1;/.test(fsRaw));
  check('validUserGrade: admin=10, subadmin=9 fixed; regular target grade int 1..8 only (9/10 rejected)',
    /function\s+validUserGrade\(uid, d\)\s*\{[\s\S]{0,170}r == 'admin' \? \(g == null \|\| g == 10\)[\s\S]{0,100}r == 'subadmin' \? \(g == null \|\| g == 9\)[\s\S]{0,140}g == null \|\| \(g is int && g >= 1 && g <= 8\)/.test(fsRaw));
  check('users update validates schema + grade ONCE via validUserForUpdate(uid, before, after) inside canUpdateUser (expression budget)',
    /function canUpdateUser\(uid\)[\s\S]{0,800}validUserForUpdate\(uid, before, after\)/.test(fsRaw) &&
    (fsRaw.match(/validUserForUpdate\(uid, before, after\)/g) || []).length === 2 &&
    /allow update: if canUpdateUser\(uid\);/.test(fsRaw));
  check('stale staff grade pass-through: validUserForUpdate accepts an unchanged legacy staff grade; regular targets stay 1..8 only',
    /function validUserForUpdate\(uid, before, after\)[\s\S]{0,260}validUser\(after\)[\s\S]{0,160}validUserGrade\(uid, after\)[\s\S]{0,160}roleOf\(uid\) != 'user' && after\.get\('grade', null\) == before\.get\('grade', null\)/.test(fsRaw));
  check('users create (signup) must explicitly write grade == 1',
    /validUserGrade\(uid, request\.resource\.data\)\s*&&\s*request\.resource\.data\.get\('grade', null\) == 1/.test(fsRaw));
  check('subadmin update branch still limited to approval trio keys (cannot write grade)',
    /actor != 'user'[\s\S]{0,320}target == 'user'[\s\S]{0,160}changed\.hasOnly\(\['status', 'approvedBy', 'approvedAt'\]\)/.test(fsRaw) &&
    /validUserForUpdate\(uid, before, after\)/.test(fsRaw));
  check('posts get: keeps Map.get() defaults for legacy docs (admin bypass, lockdown/staff, deleted/staff, viewerGrade >= minGrade)',
    /match\s+\/posts\/\{postId\}\s*\{[\s\S]*?allow\s+get:\s*if\s+isAdmin\(\)\s*\|\|\s*\(\(!lockdownOn\(\) \|\| isStaff\(\)\)\s*&&\s*\(resource\.data\.get\('deleted', false\) != true \|\| isStaff\(\)\)\s*&&\s*viewerGrade\(\) >= resource\.data\.get\('minGrade', 1\)\);/.test(fsRaw));
  check('posts list: direct field comparisons only (admin || staff+minGrade || !lockdown+deleted==false+minGrade) — provable by query analyzer',
    /allow\s+list:\s*if\s+isAdmin\(\)\s*\|\|\s*\(isStaff\(\)\s*&&\s*resource\.data\.minGrade <= viewerGrade\(\)\)\s*\|\|\s*\(!lockdownOn\(\)\s*&&\s*resource\.data\.deleted == false\s*&&\s*resource\.data\.minGrade <= viewerGrade\(\)\);/.test(fsRaw));
  check('posts validate minGrade int 1..10 and postKeys includes minGrade',
    /d\.minGrade is int && d\.minGrade >= 1 && d\.minGrade <= 10/.test(fsRaw) && /'isSeed', 'minGrade'\]/.test(fsRaw));
  check('non-admin post create/update limited to minGrade <= own grade (gradeOfDoc(uid, userDoc))',
    (fsRaw.match(/(?:d|after)\.minGrade <= gradeOfDoc\(uid, u\)/g) || []).length === 2 &&
    /function gradeOfDoc\(uid, u\)\s*\{[\s\S]{0,260}r == 'admin' \? 10 : \(r == 'subadmin' \? 9 : 0\)[\s\S]{0,200}u\.get\('grade', 1\)[\s\S]{0,120}g is int && g >= 1 && g <= 8 \? g : 1/.test(fsRaw));
  check('gradeNames/main: signed-in read, admin-only validated write, delete admin-only',
    /match\s+\/gradeNames\/\{docId\}\s*\{[\s\S]{0,90}allow\s+get,\s*list:\s*if\s+docId == 'main' && isSignedIn\(\)[\s\S]{0,150}allow\s+create,\s+update:\s*if\s+docId == 'main'\s*&&\s*isAdmin\(\)\s*&&\s*validGradeNames\(request\.resource\.data\)[\s\S]{0,90}allow\s+delete:\s*if\s+docId == 'main' && isAdmin\(\);/.test(fsRaw));
  check('validGradeNames: names map has exactly the 10 grade keys, each {en, ko} <= 40 chars, updatedBy self',
    /function\s+validGradeNames\(d\)[\s\S]{0,230}d\.names\.size\(\) == 10[\s\S]{0,160}d\.names\.keys\(\)\.hasAll\(gradeNameKeys\(\)\)[\s\S]{0,900}validGradeNameEntry\(d\.names\.get\('10', null\)\)[\s\S]{0,160}d\.updatedBy == request\.auth\.uid/.test(fsRaw) &&
    /function\s+validGradeNameEntry\(e\)[\s\S]{0,240}e\.en is string && e\.en\.size\(\) <= 40[\s\S]{0,80}e\.ko is string && e\.ko\.size\(\) <= 40/.test(fsRaw));
  check('admin bypass sweep: activity_codes / activity_views create allow isAdmin()',
    /match\s+\/users\/\{uid\}\/activity_codes\/\{logId\}\s*\{[\s\S]*?allow\s+create:\s*if\s+isAdmin\(\)\s*\|\|/.test(fsRaw) &&
    /match\s+\/users\/\{uid\}\/activity_views\/\{logId\}\s*\{[\s\S]*?allow\s+create:\s*if\s+isAdmin\(\)\s*\|\|/.test(fsRaw));
  check('admin bypass sweep: every writable collection block still carries an isAdmin() path',
    ['users', 'posts', 'shareLinks', 'shareQuota', 'shareVisits', 'taxonomy', 'siteControl', 'gradeNames', 'users/{uid}/activity_codes'].every(function (k) {
      var re = new RegExp('match\\s+\\/' + k.replace(/[{}]/g, '\\$&') + '[\\/\\s][\\s\\S]*?\\n    \\}');
      var m = fsRaw.match(re);
      return !!m && /isAdmin\(\)/.test(m[0]);
    }));

  // ── 2027-01 #17825/#17837/#17848: trusted/blocked domains (AdGuard-style scopes) + redirect activity ──
  check('trustedDomains/main/hosts/{hostId}: signed-in read, admin-only validated create/update, admin-only delete',
    (function () {
      const i = fsRaw.indexOf('match /trustedDomains/{docId}/hosts/{hostId}');
      if (i < 0) return false;
      const blk = fsRaw.slice(i, fsRaw.indexOf('\n    }', i));
      return /allow get, list: if docId == 'main' && isSignedIn\(\);/.test(blk)
        && /allow create: if docId == 'main'\s*&& isAdmin\(\)\s*&& validDomainRule\(hostId, request\.resource\.data\);/.test(blk)
        && /allow update: if docId == 'main'\s*&& isAdmin\(\)\s*&& validDomainRule\(hostId, request\.resource\.data\)/.test(blk)
        && /allow delete: if docId == 'main' && isAdmin\(\);/.test(blk);
    })());
  check('validDomainHostText: normalized lowercase hostname only (no wildcard, no scheme, no slash, no ..)',
    fsRaw.indexOf('function validDomainHostText(h)') >= 0
      && fsRaw.indexOf("h.matches('^[a-z0-9][a-z0-9.-]*[.][a-z0-9][a-z0-9.-]*[a-z0-9]$')") >= 0
      && fsRaw.indexOf("!h.matches('.*[.][.].*')") >= 0);
  check('trustedDomains update keeps host/scope/addedAt/addedBy immutable (identity pinned to docId)',
    /request\.resource\.data\.host == resource\.data\.host[\s\S]{0,160}request\.resource\.data\.scope == resource\.data\.scope[\s\S]{0,200}request\.resource\.data\.addedAt == resource\.data\.addedAt[\s\S]{0,120}request\.resource\.data\.addedBy == resource\.data\.addedBy/.test(fsRaw));
  check('activity_redirects: owner/admin read; owner create validated; non-admin cannot write admin_override; admin-only soft/hard delete',
    /match\s+\/users\/\{uid\}\/activity_redirects\/\{logId\}\s*\{\s*allow\s+get,\s*list:\s*if\s+isSignedIn\(\)\s*&&\s*\(request\.auth\.uid == uid \|\| isAdmin\(\)\);/.test(fsRaw) &&
    /activity_redirects\/\{logId\}[\s\S]{0,700}request\.resource\.data\.redirectMode != 'admin_override'/.test(fsRaw));
  check('validRedirectLog: redirectMode enum direct|confirmed|blocked|admin_override + trusted/blocked/policy consistency + https? url only',
    /d\.redirectMode in \['direct', 'confirmed', 'blocked', 'admin_override'\]/.test(fsRaw) &&
    fsRaw.indexOf("d.url.matches('^https?://')") >= 0 &&
    /d\.redirectMode == 'direct'[\s\S]{0,120}d\.trusted == true && d\.blocked == false && d\.policy == 'trusted'/.test(fsRaw) &&
    /d\.redirectMode == 'admin_override'[\s\S]{0,120}d\.trusted == false && d\.blocked == true && d\.policy == 'blocked'/.test(fsRaw));
  check('logs action grammar allows link.redirect and link.redirect_blocked',
    /d\.action\.matches\('\^\(auth\|post\|code\|share\|link\|admin\|security\)\[\.\]\[a-z_\.\]\+\$'\)/.test(fsRaw));
  // ── 2027-01-03 audit-fix grammar guards (§5.1-§5.7) ──
  check('audit log actions are role-scoped (logActionAllowed) and logs create uses signedInLogAllowed',
    /function\s+logActionAllowed\(role, a\)/.test(fsRaw) &&
    /function\s+signedInLogAllowed\(\)[\s\S]{0,420}logActionAllowed\(role, d\.action\)/.test(fsRaw) &&
    /allow\s+create:\s*if\s+isSignedIn\(\)\s+&&\s+signedInLogAllowed\(\)/.test(fsRaw) &&
    /admin\.post_soft_delete', 'admin\.post_restore'\]/.test(fsRaw));
  check('shareLinks create binds to a single-use quota slot (shareSlotAuthorized) + live/deleted target gate (shareTargetAllowed)',
    /allow\s+create:[\s\S]{0,1200}shareSlotAuthorized\(request\.auth\.uid, shareId, request\.resource\.data\.quotaDate\)/.test(fsRaw) &&
    /shareTargetAllowed\(request\.resource\.data\.postId, request\.auth\.uid\)/.test(fsRaw) &&
    /function\s+shareTargetAllowed\(postId, uid\)[\s\S]{0,320}d\.get\('deleted', false\) != true/.test(fsRaw) &&
    /function\s+shareSlotAuthorized\(uid, shareId, quotaDate\)[\s\S]{0,460}shareDayStartCurrent\(q\.get\('dayStart', 0\)\)[\s\S]{0,200}q\.get\('lastShareId', ''\) == shareId/.test(fsRaw));
  check('share quota day is bound to request.time (KST-midnight aligned dayStart bucket)',
    /function\s+shareDayStartCurrent\(ds\)[\s\S]{0,240}\(ds \+ 32400000\) % 86400000 == 0[\s\S]{0,120}ds <= nowMs\(\)[\s\S]{0,80}nowMs\(\) < ds \+ 86400000/.test(fsRaw) &&
    /validShareQuota\(request\.resource\.data\)[\s\S]{0,320}shareDayStartCurrent\(request\.resource\.data\.dayStart\)/.test(fsRaw));
  check('shareVisits create requires a real, live matching share link (visitShareValid) while admin bypasses',
    /function\s+visitShareValid\(d\)[\s\S]{0,340}l\.get\('deleted', false\) != true[\s\S]{0,160}l\.get\('postId', ''\) == d\.postId[\s\S]{0,120}l\.get\('creatorUid', ''\) == d\.creatorUid/.test(fsRaw) &&
    /allow\s+create:\s*if\s+\(isAdmin\(\) \|\| !lockdownOn\(\)\)[\s\S]{0,400}validVisit\(request\.resource\.data\)\s*&&\s*\(isAdmin\(\) \|\| visitShareValid\(request\.resource\.data\)\)/.test(fsRaw));
  check('subadmin post moderation is grade-bounded (staff update branch checks resource minGrade <= viewerGrade)',
    /\(isStaff\(\)\s*&&\s*!readOnlyOn\(\)\s*&&\s*request\.resource\.data\.diff\(resource\.data\)\.affectedKeys\(\)\.hasOnly\(\['deleted', 'deletedAt', 'deletedBy', 'updatedAt'\]\)\s*&&\s*resource\.data\.get\('minGrade', 1\) <= viewerGrade\(\)/.test(fsRaw));

  // ── 2027-01 #18021: optimization/main (performance presets per level + per-tab batches + admin force event) ──
  check('optimization/main: public read (docId == main), admin-only validated create/update, admin delete',
    (function () {
      const i = fsRaw.indexOf('match /optimization/{docId}');
      if (i < 0) return false;
      const blk = fsRaw.slice(i, fsRaw.indexOf('\n    }', i));
      return /allow get, list: if docId == 'main';/.test(blk)
        && /allow create, update: if docId == 'main'\s*&& isAdmin\(\)\s*&& validOptimization\(request\.resource\.data\);/.test(blk)
        && /allow delete: if docId == 'main' && isAdmin\(\);/.test(blk);
    })());
  check('validOptimization: exact keys, version 1, defaultLevel enum, 3 flat preset levels (weak/medium/strong), force validated, updatedBy self',
    /function validOptimization\(d\)[\s\S]{0,240}d\.keys\(\)\.hasOnly\(optimizationKeys\(\)\)[\s\S]{0,140}d\.version is int && d\.version == 1[\s\S]{0,160}d\.defaultLevel is string && d\.defaultLevel in \['off', 'weak', 'medium', 'strong'\][\s\S]{0,220}d\.presets\.keys\(\)\.hasOnly\(optPresetKeys\(\)\)[\s\S]{0,320}validOptLevel\(d\.presets\.weak\)[\s\S]{0,120}validOptLevel\(d\.presets\.medium\)[\s\S]{0,120}validOptLevel\(d\.presets\.strong\)[\s\S]{0,120}validOptForce\(f\)[\s\S]{0,160}d\.updatedBy == request\.auth\.uid/.test(fsRaw) &&
    /function optPresetKeys\(\)\s*\{[\s\S]{0,100}return \['weak', 'medium', 'strong'\];/.test(fsRaw));
  check('optNum + validOptLevel: flat per-tab numbers (manual/activity/shares x initial/page) each int 1..2000, exact six keys',
    /function optNum\(v\)\s*\{[\s\S]{0,120}return v is int && v >= 1 && v <= 2000;/.test(fsRaw) &&
    /function validOptLevel\(l\)[\s\S]{0,700}optNum\(l\.manualInitial\) && optNum\(l\.manualPage\)[\s\S]{0,120}optNum\(l\.activityInitial\) && optNum\(l\.activityPage\)[\s\S]{0,120}optNum\(l\.sharesInitial\) && optNum\(l\.sharesPage\)/.test(fsRaw) &&
    !/validOptBatch|validOptTabs/.test(fsRaw));
  check('validOptForce: active bool, mode level|custom, level enum, custom empty for level mode / full level for custom, message <= 200',
    /function validOptForce\(f\)[\s\S]{0,300}f\.active is bool[\s\S]{0,120}f\.mode is string && f\.mode in \['level', 'custom'\][\s\S]{0,120}f\.level is string && f\.level in \['off', 'weak', 'medium', 'strong'\][\s\S]{0,260}f\.mode == 'custom' && validOptLevel\(f\.custom\)[\s\S]{0,140}f\.mode == 'level' && f\.custom\.keys\(\)\.size\(\) == 0[\s\S]{0,260}f\.message is string && f\.message\.size\(\) <= 200/.test(fsRaw));
  check('optimization is not part of the Console-only/locked set (no delete-lock, admin delete allowed)',
    /match\s+\/optimization\/\{docId\}\s*\{[\s\S]*?allow\s+delete:\s*if\s+docId == 'main' && isAdmin\(\);/.test(fsRaw));

  check('query analyzer: zero resource.data.get(...) / != / negated resource conditions in ALL allow list (and read) rules',
    analyzeListRuleAst(engine.getRuleAst()).length === 0, JSON.stringify(analyzeListRuleAst(engine.getRuleAst()).slice(0, 5)));
  check('shareLinks list: direct resource.data.creatorUid == request.auth.uid (no Map.get)',
    /allow\s+list:\s*if\s+isSignedIn\(\)\s*&&\s*\(isAdmin\(\)\s*\|\|\s*resource\.data\.creatorUid == request\.auth\.uid\);/.test(fsRaw));
  check('shareLinks record carries no post content (shareLinkKeys has no title/body/summary fields) and get is the only public if-true read',
    /function\s+shareLinkKeys\(\)\s*\{[\s\S]{0,240}return \['creatorUid', 'postId', 'createdAt', 'deleted', 'deletedAt', 'deletedBy', 'clickCount', 'quotaDate'\];/.test(fsRaw) &&
    /match\s+\/shareLinks\/\{shareId\}\s*\{[\s\S]{0,700}allow\s+get:\s*if\s+true;/.test(fsRaw) &&
    (fsRaw.match(/if\s+true\s*;/g) || []).length === 1);
  check('posts update checks isAdmin() FIRST in its OR chain (admin never pays for validPost)',
    /allow\s+update:\s*if\s+seedUpdateAllowed\(resource\.data, request\.resource\.data\) && isSignedIn\(\) && \(\s*isAdmin\(\)\s*\|\|\s*authorUpdateAllowed\(\)/.test(fsRaw));
  const OLD_QUERY_SNIPPET = [
    "rules_version = '2';",
    'service cloud.firestore {',
    '  match /databases/{database}/documents {',
    '    match /posts/{id} {',
    "      allow list: if resource.data.get('deleted', false) != true && resource.data.get('minGrade', 1) <= 5;",
    '    }',
    '  }',
    '}'
  ].join('\n');
  const GOOD_QUERY_SNIPPET = [
    "rules_version = '2';",
    'service cloud.firestore {',
    '  match /databases/{database}/documents {',
    '    match /posts/{id} {',
    '      allow list: if resource.data.deleted == false && resource.data.minGrade <= 5;',
    '    }',
    '  }',
    '}'
  ].join('\n');
  let oldViolations = [];
  try { oldViolations = analyzeListRuleAst(FS.createEngine(OLD_QUERY_SNIPPET).getRuleAst()); } catch (e) { oldViolations = ['engine error: ' + e.message]; }
  check('query analyzer self-test: flags resource.data.get(...) in an allow list rule', oldViolations.some((x) => /resource\.data\.get/.test(x)), JSON.stringify(oldViolations));
  check('query analyzer self-test: flags != on a resource field in an allow list rule', oldViolations.some((x) => /!=/.test(x)), JSON.stringify(oldViolations));
  let goodViolations = ['not run'];
  try { goodViolations = analyzeListRuleAst(FS.createEngine(GOOD_QUERY_SNIPPET).getRuleAst()); } catch (e) { goodViolations = ['engine error: ' + e.message]; }
  check('query analyzer self-test: direct-field == / <= list rule passes with zero violations', goodViolations.length === 0, JSON.stringify(goodViolations));

  return { size, engine, stats: v };
}

/* ═══════════════════════════════════════════════════════════════════════
   PART 2. Firestore role simulation (admin / subadmin / user / pending / anon)
   ═══════════════════════════════════════════════════════════════════════ */
/* 10-tier grade fixtures: regular users graded 2/3/5/8 (legacy users have no `grade` field). */
const GRADE_USERS = { 'uid-g2': ['g2@wm.test', 2], 'uid-g3': ['g3@wm.test', 3], 'uid-g5': ['g5@wm.test', 5], 'uid-g8': ['g8@wm.test', 8] };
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
  'uid-g2': 'g2@wm.test', 'uid-g3': 'g3@wm.test', 'uid-g5': 'g5@wm.test', 'uid-g8': 'g8@wm.test',
};

function buildFsSeed() {
  const mkPost = (authorUid, extra) => Object.assign({
    authorUid: authorUid, authorName: 'Jeong Jae Yun', category: 'bcd', shell: 'cmd', tags: ['bcdedit'],
    title_en: 'Title EN', title_ko: '제목 KO', summary_en: 'Summary', summary_ko: '요약',
    body_en: 'Body EN text', body_ko: '본문 KO', codeBlocks: [], toolLinks: [], confer: [], qa: [],
    viewCount: 0, copyCount: 0, deleted: false, deletedAt: 0, deletedBy: '', createdAt: T0, updatedAt: T0, isSeed: false, minGrade: 1,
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

    // users — single merged profile document (staff carry role grade 10/9; regular users grade 1..8)
    'users/uid-admin': mkUser('uid-admin', EMAILS['uid-admin'], { grade: 10 }),
    'users/uid-admin2': mkUser('uid-admin2', EMAILS['uid-admin2'], { status: 'pending', approvedBy: '', approvedAt: 0, grade: 10 }),
    'users/uid-sub': mkUser('uid-sub', EMAILS['uid-sub'], { grade: 9 }),
    'users/uid-sub2': mkUser('uid-sub2', EMAILS['uid-sub2'], { grade: 9 }),
    'users/uid-user': mkUser('uid-user', EMAILS['uid-user'], { grade: 1 }),
    'users/uid-other': mkUser('uid-other', EMAILS['uid-other'], { grade: 1 }),
    'users/uid-g2': mkUser('uid-g2', EMAILS['uid-g2'], { grade: 2 }),
    'users/uid-g3': mkUser('uid-g3', EMAILS['uid-g3'], { grade: 3 }),
    'users/uid-g5': mkUser('uid-g5', EMAILS['uid-g5'], { grade: 5 }),
    'users/uid-g8': mkUser('uid-g8', EMAILS['uid-g8'], { grade: 8 }),
    'users/uid-banned': mkUser('uid-banned', EMAILS['uid-banned'], { restrictions: { canCreate: true, canShare: true, canEditOwn: true, banned: true, timeoutUntil: 0 } }),
    'users/uid-noperm': mkUser('uid-noperm', EMAILS['uid-noperm'], { restrictions: { canCreate: false, canShare: false, canEditOwn: false, banned: false, timeoutUntil: 0 } }),
    'users/uid-timed': mkUser('uid-timed', EMAILS['uid-timed'], { restrictions: { canCreate: true, canShare: true, canEditOwn: true, banned: false, timeoutUntil: FUTURE } }),
    'users/uid-pending': mkUser('uid-pending', EMAILS['uid-pending'], { status: 'pending', approvedBy: '', approvedAt: 0 }),
    'users/uid-other-admin': mkUser('uid-other-admin', EMAILS['uid-other-admin'], { grade: 10 }),

    'siteControl/state': { readOnly: false, lockdown: false, autoApproveSignup: false, dailyShareLimit: 3, maintenanceMessage: '', updatedAt: T0, updatedBy: 'uid-admin' },
    'shareQuota/uid-user': { dayStart: KST_DAY_START, quotaDate: KST_TODAY, count: 1, lastShareId: 'sh_user_seed01' },
    'shareQuota/uid-noperm': { dayStart: KST_DAY_START, quotaDate: KST_TODAY, count: 0, lastShareId: 'sh_noperm_seed' },
    'shareLinks/sh_active_0001': mkLink('uid-user', { clickCount: 3 }),
    'shareLinks/sh_deleted_0002': mkLink('uid-user', { deleted: true, deletedAt: T0, deletedBy: 'uid-admin', clickCount: 0 }),
    'shareLinks/sh_other_0003': mkLink('uid-banned', { clickCount: 0 }),

    'posts/p1': mkPost('uid-user', { viewCount: 2 }),
    'posts/p2-del': mkPost('uid-user', { deleted: true, deletedAt: T0, deletedBy: 'uid-admin', updatedAt: T0 }),
    'posts/p3-other': mkPost('uid-other'),
    'posts/p-seed-admin': mkPost('uid-admin', { authorName: 'Admin', isSeed: true, viewCount: 0 }),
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
    g2: { uid: 'uid-g2', token: { email: EMAILS['uid-g2'] } },
    g3: { uid: 'uid-g3', token: { email: EMAILS['uid-g3'] } },
    g5: { uid: 'uid-g5', token: { email: EMAILS['uid-g5'] } },
    g8: { uid: 'uid-g8', token: { email: EMAILS['uid-g8'] } },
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
    clickCount: 0, quotaDate: KST_TODAY,
  }, extra || {});
  const mkQuota = (count, lastShareId, extra) => Object.assign({
    dayStart: KST_DAY_START, quotaDate: KST_TODAY, count: count, lastShareId: lastShareId || 'sh_quota_slot1',
  }, extra || {});
  // docs with a current-day quota doc for uid whose single authorised slot is `lastShareId`
  const quotaDocs = (uid, lastShareId, count, extraDocs) => {
    const dd = edit(D, extraDocs || {});
    dd['shareQuota/' + uid] = mkQuota(count === undefined ? 1 : count, lastShareId);
    return dd;
  };
  const dropQuota = (uid, extraDocs) => { const dd = edit(D, extraDocs || {}); delete dd['shareQuota/' + uid]; return dd; };
  const taxEntry = (uid, extra) => Object.assign({
    en: 'BCD & Boot', ko: 'BCD · 부팅', order: 0, deleted: false, updatedAt: NOW2, updatedBy: uid,
  }, extra || {});
  const taxSeed = (extra) => {
    const dd = clone(D);
    dd['taxonomy/main/categories/bcd'] = taxEntry('uid-admin', { en: 'BCD & Boot', ko: 'BCD · 부팅', order: 0 });
    dd['taxonomy/main/categories/drivers'] = taxEntry('uid-admin', { en: 'Drivers & Devices', ko: '드라이버 · 장치', order: 6 });
    dd['taxonomy/main/categories/compare'] = taxEntry('uid-admin', { en: 'Comparisons', ko: '비교', order: 4, deleted: true });
    dd['taxonomy/main/shells/cmd'] = taxEntry('uid-admin', { en: 'CMD', ko: 'CMD', order: 0 });
    dd['taxonomy/main/shells/bash'] = taxEntry('uid-admin', { en: 'Bash', ko: 'Bash', order: 4 });
    dd['taxonomy/main/shells/tool'] = taxEntry('uid-admin', { en: 'Tool', ko: '도구', order: 3, deleted: true });
    return Object.assign(dd, extra || {});
  };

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
  expect('anon', 'read shareQuota denied', get('anon', 'shareQuota/uid-user'), false);
  expect('anon', 'write shareQuota denied', create('anon', 'shareQuota/uid-user', mkQuota(1, 'sh_anon_0001'), dropQuota('uid-user')), false);
  // taxonomy: public read, write denied
  expect('anon', 'read taxonomy category public allowed', get('anon', 'taxonomy/main/categories/bcd', taxSeed()), true);
  expect('anon', 'list taxonomy shells public allowed', list('anon', 'taxonomy/main/shells', taxSeed()), true);
  expect('anon', 'update taxonomy category denied', update('anon', 'taxonomy/main/categories/bcd', taxEntry('uid-admin'), taxSeed()), false);
  expect('anon', 'create taxonomy shell denied', create('anon', 'taxonomy/main/shells/zsh', taxEntry('uid-admin'), taxSeed()), false);
  expect('anon', 'delete taxonomy category denied', del('anon', 'taxonomy/main/categories/drivers', taxSeed()), false);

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
  expect('pending', 'read own quota allowed', get('pending', 'shareQuota/uid-pending'), true);
  expect('pending', 'read other quota denied', get('pending', 'shareQuota/uid-user'), false);
  expect('pending', 'create own activity_views allowed', create('pending', 'users/uid-pending/activity_views/v1', mkViewLog()), true);
  expect('pending', 'create activity_views for someone else denied', create('pending', 'users/uid-user/activity_views/v2', mkViewLog()), false);
  expect('pending', 'create log as role user allowed', create('pending', 'logs/l-p-1', mkLog('uid-pending', EMAILS['uid-pending'], 'user', 'auth.signin')), true);
  expect('pending', 'create log claiming actorRole admin denied', create('pending', 'logs/l-p-2', mkLog('uid-pending', EMAILS['uid-pending'], 'admin', 'admin.lockdown')), false);
  expect('pending', 'create shareVisit as pending signed-in allowed', create('pending', 'shareVisits/v-p-1', mkVisit('uid-pending')), true);
  expect('pending', 'create shareVisit for another visitorUid denied', create('pending', 'shareVisits/v-p-2', mkVisit('uid-user')), false);
  expect('pending', 'own lang change allowed while pending', update('pending', 'users/uid-pending', edit(D['users/uid-pending'], { lang: 'ko', lastSeenAt: NOW2, lastUserAgent: 'UA' })), true);
  expect('pending', 'self-approve own status denied', update('pending', 'users/uid-pending', edit(D['users/uid-pending'], { status: 'approved', approvedBy: 'uid-pending', approvedAt: NOW2 })), false);
  expect('pending', 'self-approve plus lang change denied', update('pending', 'users/uid-pending', edit(D['users/uid-pending'], { status: 'approved', approvedBy: 'uid-pending', approvedAt: NOW2, lang: 'ko' })), false);
  expect('pending', 'create shareQuota denied while pending', create('pending', 'shareQuota/uid-pending', mkQuota(1, 'sh_pending_0001'), dropQuota('uid-pending')), false);
  expect('pending', 'read taxonomy public allowed', get('pending', 'taxonomy/main/categories/drivers', taxSeed()), true);
  expect('pending', 'write taxonomy category denied while pending', update('pending', 'taxonomy/main/categories/drivers', taxEntry('uid-pending'), taxSeed()), false);
  expect('pending', 'create taxonomy shell denied while pending', create('pending', 'taxonomy/main/shells/zsh', taxEntry('uid-pending'), taxSeed()), false);
  expect('pending', 'approve another pending-looking account denied while pending', update('pending', 'users/uid-user', edit(D['users/uid-user'], { status: 'pending', approvedBy: '', approvedAt: 0 })), false);
  expect('pending', 'create shareLink denied while pending', create('pending', 'shareLinks/sh_pend_0001', mkLink('uid-pending')), false);

  /* ── user ──────────────────────────────────────────────────────────── */
  setGroup('fs:user');
  expect('user', 'get live post', get('user', 'posts/p1'), true);
  expect('user', 'get soft-deleted post denied', get('user', 'posts/p2-del'), false);
  expect('user', 'get post during lockdown denied', get('user', 'posts/p1', edit(D, { 'siteControl/state': mkControl({ lockdown: true }) })), false);
  expect('user', 'create own valid post allowed', create('user', 'posts/p-new', mkPost('uid-user')), true);
  expect('user', 'create post with spoofed authorUid denied', create('user', 'posts/p-new', mkPost('uid-other')), false);
  expect('user', 'create post with invalid shell denied', create('user', 'posts/p-new', mkPost('uid-user', { shell: 'bash' })), false);
  expect('user', 'create post with builtin category/shell (no taxonomy docs) allowed', create('user', 'posts/p-new', mkPost('uid-user', { category: 'recovery', shell: 'both' })), true);
  expect('user', 'create post with unknown custom category denied (not in taxonomy)', create('user', 'posts/p-new', mkPost('uid-user', { category: 'drivers' })), false);
  expect('user', 'create post with taxonomy custom category allowed', create('user', 'posts/p-new', mkPost('uid-user', { category: 'drivers' }), taxSeed()), true);
  expect('user', 'create post with taxonomy custom shell allowed', create('user', 'posts/p-new', mkPost('uid-user', { shell: 'bash' }), taxSeed()), true);
  expect('user', 'create post with soft-removed category denied (deleted taxonomy entry)', create('user', 'posts/p-new', mkPost('uid-user', { category: 'compare' }), taxSeed()), false);
  expect('user', 'create post with soft-removed shell denied (tool deleted)', create('user', 'posts/p-new', mkPost('uid-user', { shell: 'tool' }), taxSeed()), false);
  expect('user', 'create post with unsafe category id denied (regex)', create('user', 'posts/p-new', mkPost('uid-user', { category: 'Bad Cat!' }), taxSeed()), false);
  expect('user', 'create post with category > 30 chars denied', create('user', 'posts/p-new', mkPost('uid-user', { category: 'a'.repeat(31) }), taxSeed()), false);
  expect('user', 'create post with builtin category soft-removed denied', create('user', 'posts/p-new', mkPost('uid-user', { category: 'bcd' }), taxSeed({ 'taxonomy/main/categories/bcd': taxEntry('uid-admin', { deleted: true }) })), false);
  expect('user', 'author edit of own post with taxonomy custom category allowed', update('user', 'posts/p1', edit(D['posts/p1'], { category: 'drivers', updatedAt: NOW2 }), taxSeed()), true);
  expect('user', 'author edit to soft-removed category denied', update('user', 'posts/p1', edit(D['posts/p1'], { category: 'compare', updatedAt: NOW2 }), taxSeed()), false);
  expect('user', 'create post with empty title_ko denied', create('user', 'posts/p-new', mkPost('uid-user', { title_ko: '' })), false);
  expect('user', 'create post with deleted=true denied', create('user', 'posts/p-new', mkPost('uid-user', { deleted: true })), false);
  expect('user', 'create post with viewCount 5 denied', create('user', 'posts/p-new', mkPost('uid-user', { viewCount: 5 })), false);
  expect('user', 'create post missing field denied', create('user', 'posts/p-new', (() => { const p = mkPost('uid-user'); delete p.qa; return p; })()), false);
  expect('user', 'create post with extra field denied', create('user', 'posts/p-new', mkPost('uid-user', { hacked: 1 })), false);
  expect('user', 'create post with isSeed true DENIED for plain user', create('user', 'posts/p-new', mkPost('uid-user', { isSeed: true })), false);
  expect('user', 'create post missing isSeed key denied', create('user', 'posts/p-new', (() => { const p = mkPost('uid-user'); delete p.isSeed; return p; })()), false);
  expect('user', 'create post with isSeed non-bool denied', create('user', 'posts/p-new', mkPost('uid-user', { isSeed: 'yes' })), false);
  expect('user', 'viewCount +1 on admin-seeded post still allowed (seedUpdateAllowed counter branch)', update('user', 'posts/p-seed-admin', edit(D['posts/p-seed-admin'], { viewCount: 1 })), true);
  expect('user', 'cannot flip own post to isSeed true', update('user', 'posts/p1', edit(D['posts/p1'], { isSeed: true, updatedAt: NOW2 })), false);
  expect('user', 'cannot rewrite admin-seeded post authorUid', update('user', 'posts/p-seed-admin', edit(D['posts/p-seed-admin'], { authorUid: 'uid-user', updatedAt: NOW2 })), false);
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
  expect('user', 'self change status to pending denied', update('user', 'users/uid-user', edit(D['users/uid-user'], { status: 'pending', approvedBy: '', approvedAt: 0 })), false);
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
  // taxonomy (public read, admin-only write)
  expect('user', 'read taxonomy public allowed', list('user', 'taxonomy/main/categories', taxSeed()), true);
  expect('user', 'write taxonomy category denied', update('user', 'taxonomy/main/categories/bcd', taxEntry('uid-user'), taxSeed()), false);
  expect('user', 'create taxonomy shell denied', create('user', 'taxonomy/main/shells/zsh', taxEntry('uid-user'), taxSeed()), false);
  expect('user', 'delete taxonomy entry denied', del('user', 'taxonomy/main/categories/drivers', taxSeed()), false);

  // share quota (one doc per user: shareQuota/{uid} = { dayStart, quotaDate, count, lastShareId })
  expect('user', 'read own quota allowed', get('user', 'shareQuota/uid-user'), true);
  expect('user', 'read other quota denied', get('user', 'shareQuota/uid-other'), false);
  expect('user', 'list shareQuota denied (admin only)', list('user', 'shareQuota'), false);
  expect('user', 'quota increment 1→2 allowed (limit 3)', update('user', 'shareQuota/uid-user', mkQuota(2, 'sh_user_0001')), true);
  expect('user', 'quota increment 2→3 allowed (reaches limit 3)', update('user', 'shareQuota/uid-user', mkQuota(3, 'sh_user_0002'), edit(D, { 'shareQuota/uid-user': mkQuota(2, 'sh_user_0001') })), true);
  expect('user', 'quota increment 3→4 over limit denied', update('user', 'shareQuota/uid-user', mkQuota(4, 'sh_user_0003'), edit(D, { 'shareQuota/uid-user': mkQuota(3, 'sh_user_0002') })), false);
  expect('user', 'quota increment 1→3 (jump +2) denied', update('user', 'shareQuota/uid-user', mkQuota(3, 'sh_user_0004')), false);
  expect('user', 'quota increment 1→1 (no +1) denied', update('user', 'shareQuota/uid-user', mkQuota(1, 'sh_user_0005')), false);
  expect('user', 'quota increment 1→0 (decrement) denied', update('user', 'shareQuota/uid-user', mkQuota(0, 'sh_user_0006')), false);
  expect('user', 'quota create first write count=1 allowed (current KST day)', create('user', 'shareQuota/uid-user', mkQuota(1, 'sh_user_new001'), dropQuota('uid-user')), true);
  expect('user', 'quota create starting at 2 denied', create('user', 'shareQuota/uid-user', mkQuota(2, 'sh_user_new002'), dropQuota('uid-user')), false);
  expect('user', 'quota create with extra field denied', create('user', 'shareQuota/uid-user', Object.assign(mkQuota(1, 'sh_user_new003'), { hacked: true }), dropQuota('uid-user')), false);
  expect('user', 'quota create with bad quotaDate denied', create('user', 'shareQuota/uid-user', mkQuota(1, 'sh_user_new004', { quotaDate: 'not-a-date' }), dropQuota('uid-user')), false);
  expect('user', 'quota create with bad lastShareId denied', create('user', 'shareQuota/uid-user', mkQuota(1, 'not-a-share-id'), dropQuota('uid-user')), false);
  expect('user', 'quota create missing lastShareId denied', create('user', 'shareQuota/uid-user', { dayStart: KST_DAY_START, quotaDate: KST_TODAY, count: 1 }, dropQuota('uid-user')), false);
  expect('user', 'quota create with fake FUTURE dayStart denied (fake date)', create('user', 'shareQuota/uid-user', mkQuota(1, 'sh_user_new005', { dayStart: KST_DAY_START + DAY_MS, quotaDate: '2099-01-01' }), dropQuota('uid-user')), false);
  expect('user', 'quota create with stale YESTERDAY dayStart denied', create('user', 'shareQuota/uid-user', mkQuota(1, 'sh_user_new006', { dayStart: KST_DAY_START - DAY_MS }), dropQuota('uid-user')), false);
  expect('user', 'quota create with unaligned dayStart (now) denied', create('user', 'shareQuota/uid-user', mkQuota(1, 'sh_user_new007', { dayStart: NOW2 }), dropQuota('uid-user')), false);
  expect('user', 'quota update with stale dayStart denied', update('user', 'shareQuota/uid-user', mkQuota(2, 'sh_user_new008'), edit(D, { 'shareQuota/uid-user': mkQuota(1, 'sh_user_seed01', { dayStart: KST_DAY_START - DAY_MS }) })), false);
  expect('user', 'quota rollover to new KST day (count resets to 1) allowed', update('user', 'shareQuota/uid-user', mkQuota(1, 'sh_user_new009'), edit(D, { 'shareQuota/uid-user': mkQuota(3, 'sh_user_seed01', { dayStart: KST_DAY_START - DAY_MS, quotaDate: '2020-01-01' }) })), true);
  expect('user', 'quota rollover jump to count 2 denied', update('user', 'shareQuota/uid-user', mkQuota(2, 'sh_user_new010'), edit(D, { 'shareQuota/uid-user': mkQuota(3, 'sh_user_seed01', { dayStart: KST_DAY_START - DAY_MS }) })), false);
  expect('user', 'quota increment on other user denied', update('user', 'shareQuota/uid-other', mkQuota(1, 'sh_other_0001'), edit(D, { 'shareQuota/uid-other': mkQuota(0, 'sh_other_seed1') })), false);
  expect('user', 'quota create on other user uid denied', create('user', 'shareQuota/uid-other', mkQuota(1, 'sh_other_0002'), dropQuota('uid-other')), false);
  expect('user', 'banned user quota create denied', create('banned', 'shareQuota/uid-banned', mkQuota(1, 'sh_banned_0001'), dropQuota('uid-banned')), false);
  expect('user', 'canShare=false user quota create denied', create('noperm', 'shareQuota/uid-noperm', mkQuota(1, 'sh_noperm_0002'), dropQuota('uid-noperm')), false);
  expect('user', 'timed-out user quota create denied', create('timed', 'shareQuota/uid-timed', mkQuota(1, 'sh_timed_0001'), dropQuota('uid-timed')), false);
  expect('user', 'readOnly blocks quota create', create('user', 'shareQuota/uid-user', mkQuota(1, 'sh_user_new011'), dropQuota('uid-user', { 'siteControl/state': mkControl({ readOnly: true }) })), false);
  expect('user', 'lockdown blocks quota update', update('user', 'shareQuota/uid-user', mkQuota(2, 'sh_user_new012'), edit(D, { 'siteControl/state': mkControl({ lockdown: true }) })), false);
  expect('user', 'limit 0 blocks quota create', create('user', 'shareQuota/uid-user', mkQuota(1, 'sh_user_new013'), dropQuota('uid-user', { 'siteControl/state': mkControl({ dailyShareLimit: 0 }) })), false);
  // the OLD per-day subcollection path is dead — no rule matches it any more (fake-date storage gone)
  expect('user', 'old shareQuota/{uid}/days/{fake-date} path denied (no match rule)', create('user', 'shareQuota/uid-user/days/2099-01-01', { count: 1 }), false);
  expect('user', 'old shareQuota/{uid}/days/{today} update denied (no match rule)', update('user', 'shareQuota/uid-user/days/' + TODAY, { count: 2 }, edit(D, { ['shareQuota/uid-user/days/' + TODAY]: { count: 1 } })), false);

  // share links
  expect('user', 'list own shareLinks allowed (creatorUid == uid)', list('user', 'shareLinks', (() => { const dd = clone(D); dd['shareLinks/sh_other_0003'] = edit(dd['shareLinks/sh_other_0003'], { creatorUid: 'uid-user' }); return dd; })()), true);
  expect('user', 'list shareLinks containing other creator denied', list('user', 'shareLinks'), false);
  expect('user', 'create shareLink allowed (quota 1/3, slot = this shareId)', create('user', 'shareLinks/sh_user_0001', mkLink('uid-user'), quotaDocs('uid-user', 'sh_user_0001')), true);
  expect('user', 'create shareLink with spoofed creatorUid denied', create('user', 'shareLinks/sh_user_0002', mkLink('uid-admin'), quotaDocs('uid-user', 'sh_user_0002')), false);
  expect('user', 'create shareLink with clickCount 5 denied', create('user', 'shareLinks/sh_user_0003', mkLink('uid-user', { clickCount: 5 }), quotaDocs('uid-user', 'sh_user_0003')), false);
  expect('user', 'create shareLink deleted=true denied', create('user', 'shareLinks/sh_user_0004', mkLink('uid-user', { deleted: true }), quotaDocs('uid-user', 'sh_user_0004')), false);
  expect('user', 'create shareLink missing fields denied', create('user', 'shareLinks/sh_user_0005', { creatorUid: 'uid-user', postId: 'p1', createdAt: NOW2 }, quotaDocs('uid-user', 'sh_user_0005')), false);
  expect('user', 'create shareLink bad id key denied', create('user', 'shareLinks/ab', mkLink('uid-user'), quotaDocs('uid-user', 'ab')), false);
  expect('user', 'create shareLink non-sh id denied', create('user', 'shareLinks/xuser_0001', mkLink('uid-user'), quotaDocs('uid-user', 'xuser_0001')), false);
  expect('user', 'create shareLink with old createdAt denied', create('user', 'shareLinks/sh_user_0006', mkLink('uid-user', { createdAt: NOW2 - 1200000 }), quotaDocs('uid-user', 'sh_user_0006')), false);
  expect('user', 'create shareLink without quota doc denied', create('user', 'shareLinks/sh_user_0007', mkLink('uid-user'), dropQuota('uid-user')), false);
  expect('user', 'create shareLink with quota count 0 denied', create('user', 'shareLinks/sh_user_0008', mkLink('uid-user'), quotaDocs('uid-user', 'sh_user_0008', 0)), false);
  expect('user', 'create shareLink with quotaDate != quota doc quotaDate denied (fake date)', create('user', 'shareLinks/sh_user_0008b', mkLink('uid-user', { quotaDate: '2099-01-01' }), quotaDocs('uid-user', 'sh_user_0008b')), false);
  expect('user', 'create shareLink when quota lastShareId is another link id denied (slot belongs to another link)', create('user', 'shareLinks/sh_user_0008c', mkLink('uid-user'), quotaDocs('uid-user', 'sh_user_0001')), false);
  expect('user', 'create shareLink against a quota doc from YESTERDAY denied (stale slot)', create('user', 'shareLinks/sh_user_0008d', mkLink('uid-user'), edit(D, { 'shareQuota/uid-user': mkQuota(1, 'sh_user_0008d', { dayStart: KST_DAY_START - DAY_MS }) })), false);
  expect('user', 'create shareLink against a quota doc with FUTURE fake dayStart denied', create('user', 'shareLinks/sh_user_0008e', mkLink('uid-user', { quotaDate: '2099-01-01' }), edit(D, { 'shareQuota/uid-user': mkQuota(1, 'sh_user_0008e', { dayStart: KST_DAY_START + DAY_MS, quotaDate: '2099-01-01' }) })), false);
  expect('user', 'create shareLink over daily limit denied', create('user', 'shareLinks/sh_user_0009', mkLink('uid-user'), quotaDocs('uid-user', 'sh_user_0009', 4)), false);
  expect('user', 'create shareLink at exactly daily limit allowed (quota 3/3)', create('user', 'shareLinks/sh_user_0009b', mkLink('uid-user'), quotaDocs('uid-user', 'sh_user_0009b', 3)), true);
  expect('user', 'quota update past daily limit denied', update('user', 'shareQuota/uid-user', mkQuota(4, 'sh_user_0009c'), edit(D, { 'shareQuota/uid-user': mkQuota(3, 'sh_user_seed01') })), false);
  // quota-slot reuse regression: after link A consumed the slot, a second link B on the same quota doc is denied
  expect('user', 'REGRESSION: second shareLink reusing an already-spent quota slot denied', create('user', 'shareLinks/sh_user_reuse2', mkLink('uid-user'), (() => { const dd = quotaDocs('uid-user', 'sh_user_reuse1', 1); dd['shareLinks/sh_user_reuse1'] = mkLink('uid-user', { createdAt: NOW2 - 1000 }); return dd; })()), false);
  expect('user', 'create shareLink for SOFT-DELETED post denied', create('user', 'shareLinks/sh_user_delpost', mkLink('uid-user', { postId: 'p2-del' }), quotaDocs('uid-user', 'sh_user_delpost')), false);
  expect('user', 'cannot modify admin restrictions (user target denied)', update('user', 'users/uid-admin', edit(D['users/uid-admin'], { restrictions: edit(D['users/uid-admin'].restrictions, { banned: true }) })), false);
  expect('user', 'create shareLink during readOnly denied', create('user', 'shareLinks/sh_user_0010', mkLink('uid-user'), quotaDocs('uid-user', 'sh_user_0010', 1, { 'siteControl/state': mkControl({ readOnly: true }) })), false);
  expect('user', 'create shareLink during lockdown denied', create('user', 'shareLinks/sh_user_0011', mkLink('uid-user'), quotaDocs('uid-user', 'sh_user_0011', 1, { 'siteControl/state': mkControl({ lockdown: true }) })), false);
  expect('user', 'canShare=false user shareLink create denied', create('noperm', 'shareLinks/sh_noperm_0001', mkLink('uid-noperm'), quotaDocs('uid-noperm', 'sh_noperm_0001')), false);
  expect('user', 'banned user shareLink create denied', create('banned', 'shareLinks/sh_banned_0001', mkLink('uid-banned'), quotaDocs('uid-banned', 'sh_banned_0001')), false);
  expect('user', 'timed-out user shareLink create denied', create('timed', 'shareLinks/sh_timed_0001', mkLink('uid-timed'), quotaDocs('uid-timed', 'sh_timed_0001')), false);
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
  expect('user', 'create activity_codes with custom shell allowed (safe id format)', create('user', 'users/uid-user/activity_codes/c6', mkCodeLog({ shell: 'bash' })), true);
  expect('user', 'create activity_codes with unsafe shell denied', create('user', 'users/uid-user/activity_codes/c7', mkCodeLog({ shell: 'Bash!' })), false);
  expect('user', 'create activity_codes with shell > 30 chars denied', create('user', 'users/uid-user/activity_codes/c8', mkCodeLog({ shell: 's'.repeat(31) })), false);
  expect('user', 'create activity_codes bad recoveryOption denied', create('user', 'users/uid-user/activity_codes/c5', mkCodeLog({ recoveryOption: 'maybe' })), false);
  expect('user', 'update own activity_codes denied (immutable)', update('user', 'users/uid-user/activity_codes/c1', edit(mkCodeLog(), { code: 'tamper' }), Object.assign({}, D, { 'users/uid-user/activity_codes/c1': mkCodeLog() })), false);
  expect('user', 'delete own activity_codes denied', del('user', 'users/uid-user/activity_codes/c1', Object.assign({}, D, { 'users/uid-user/activity_codes/c1': mkCodeLog() })), false);
  expect('user', 'read own activity_codes allowed', get('user', 'users/uid-user/activity_codes/c1', Object.assign({}, D, { 'users/uid-user/activity_codes/c1': mkCodeLog() })), true);
  expect('user', 'read another user activity_codes denied', get('user', 'users/uid-other/activity_codes/c1', Object.assign({}, D, { 'users/uid-other/activity_codes/c1': mkCodeLog() })), false);
  expect('user', 'create own activity_views allowed', create('user', 'users/uid-user/activity_views/v1', mkViewLog({ shareId: 'sh_active_0001' })), true);
  expect('user', 'create activity_views with extra field denied', create('user', 'users/uid-user/activity_views/v2', mkViewLog({ extra: true })), false);
  expect('user', 'update own activity_views denied (admin-only)', update('user', 'users/uid-user/activity_views/v1', edit(mkViewLog(), { deleted: true, deletedAt: NOW2, deletedBy: 'uid-user' }), Object.assign({}, D, { 'users/uid-user/activity_views/v1': mkViewLog() })), false);
  expect('user', 'delete own activity_views denied (admin-only)', del('user', 'users/uid-user/activity_views/v1', Object.assign({}, D, { 'users/uid-user/activity_views/v1': mkViewLog() })), false);
  expect('user', 'soft delete own shareVisit denied (admin-only)', update('user', 'shareVisits/v-u-1', edit(mkVisit('uid-user'), { deleted: true, deletedAt: NOW2, deletedBy: 'uid-user' }), Object.assign({}, D, { 'shareVisits/v-u-1': mkVisit('uid-user') })), false);
  expect('user', 'create shareVisit with own visitorUid allowed', create('user', 'shareVisits/v-u-1', mkVisit('uid-user')), true);
  expect('user', 'create shareVisit spoofing visitorUid denied', create('user', 'shareVisits/v-u-2', mkVisit('uid-other')), false);
  expect('user', 'create shareVisit for a non-existent share link denied', create('user', 'shareVisits/v-u-3', mkVisit('uid-user', { shareId: 'sh_missing_0001' })), false);
  expect('user', 'create shareVisit with mismatched postId denied', create('user', 'shareVisits/v-u-4', mkVisit('uid-user', { postId: 'p3-other' })), false);
  expect('user', 'create shareVisit with mismatched creatorUid denied', create('user', 'shareVisits/v-u-5', mkVisit('uid-user', { creatorUid: 'uid-other' })), false);
  expect('user', 'create shareVisit for a soft-deleted share link denied', create('user', 'shareVisits/v-u-6', mkVisit('uid-user', { shareId: 'sh_deleted_0002', postId: 'p1', creatorUid: 'uid-user' })), false);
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
    createdAt: NOW2, lastSeenAt: NOW2, lastUserAgent: 'Mozilla/5.0 Test', approvedBy: '', approvedAt: 0, grade: 1,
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
  // ── allowed area 1/2: Posts Moderation ──
  expect('subadmin', 'get live post', get('subadmin', 'posts/p1'), true);
  expect('subadmin', 'get soft-deleted post allowed', get('subadmin', 'posts/p2-del'), true);
  expect('subadmin', 'get post during lockdown allowed', get('subadmin', 'posts/p1', edit(D, { 'siteControl/state': mkControl({ lockdown: true }) })), true);
  expect('subadmin', 'create post allowed (approved + canCreate)', create('subadmin', 'posts/p-sub', mkPost('uid-sub')), true);
  expect('subadmin', 'create post with custom taxonomy category/shell allowed', create('subadmin', 'posts/p-sub-tax', mkPost('uid-sub', { category: 'drivers', shell: 'bash' }), taxSeed()), true);
  expect('subadmin', 'soft delete any post allowed', update('subadmin', 'posts/p3-other', edit(D['posts/p3-other'], { deleted: true, deletedAt: NOW2, deletedBy: 'uid-sub', updatedAt: NOW2 })), true);
  expect('subadmin', 'restore post allowed', update('subadmin', 'posts/p2-del', edit(D['posts/p2-del'], { deleted: false, deletedAt: 0, deletedBy: '', updatedAt: NOW2 })), true);
  expect('subadmin', 'soft delete during readOnly denied', update('subadmin', 'posts/p1', edit(D['posts/p1'], { deleted: true, deletedAt: NOW2, deletedBy: 'uid-sub', updatedAt: NOW2 }), edit(D, { 'siteControl/state': mkControl({ readOnly: true }) })), false);
  expect('subadmin', 'edit content of another user post denied', update('subadmin', 'posts/p3-other', edit(D['posts/p3-other'], { title_en: 'Edited by sub', updatedAt: NOW2 })), false);
  expect('subadmin', 'hard delete post denied', del('subadmin', 'posts/p1'), false);
  expect('subadmin', 'soft delete admin-seeded post (moderation) allowed', update('subadmin', 'posts/p-seed-admin', edit(D['posts/p-seed-admin'], { deleted: true, deletedAt: NOW2, deletedBy: 'uid-sub', updatedAt: NOW2 })), true);
  expect('subadmin', 'restore admin-seeded post (moderation) allowed', update('subadmin', 'posts/p-seed-admin', edit(D['posts/p-seed-admin'], { deleted: false, deletedAt: 0, deletedBy: '', updatedAt: NOW2 }), edit(D, { 'posts/p-seed-admin': edit(D['posts/p-seed-admin'], { deleted: true, deletedAt: T0, deletedBy: 'uid-sub' }) })), true);
  // ── seeded / official posts: ONLY a true admin (roles/{uid}.role == admin) with authorUid == own uid ──
  expect('subadmin', 'create seeded post (isSeed true) DENIED for subadmin', create('subadmin', 'posts/p-sub-seed', mkPost('uid-sub', { isSeed: true })), false);
  expect('subadmin', 'create seeded post claiming admin authorUid DENIED', create('subadmin', 'posts/p-sub-seed2', mkPost('uid-admin', { isSeed: true })), false);
  expect('subadmin', 'flip own post to isSeed true DENIED', update('subadmin', 'posts/p1', edit(D['posts/p1'], { isSeed: true, updatedAt: NOW2 })), false);
  expect('subadmin', 'rewrite seeded post authorUid DENIED', update('subadmin', 'posts/p-seed-admin', edit(D['posts/p-seed-admin'], { authorUid: 'uid-sub', updatedAt: NOW2 })), false);
  // ── allowed area 2/2: Users & Approvals (status ONLY, plain user targets only) ──
  expect('subadmin', 'read all users docs allowed', get('subadmin', 'users/uid-admin'), true);
  expect('subadmin', 'list users allowed', list('subadmin', 'users'), true);
  expect('subadmin', 'list roles allowed (to know who is admin/subadmin)', list('subadmin', 'roles'), true);
  expect('subadmin', 'approve pending plain user allowed (approvedBy == self)', update('subadmin', 'users/uid-pending', edit(D['users/uid-pending'], { status: 'approved', approvedBy: 'uid-sub', approvedAt: NOW2 })), true);
  expect('subadmin', 'reject pending plain user allowed (approval fields cleared)', update('subadmin', 'users/uid-pending', edit(D['users/uid-pending'], { status: 'rejected', approvedBy: '', approvedAt: 0 })), true);
  expect('subadmin', 'approved plain user -> pending allowed (approval fields cleared)', update('subadmin', 'users/uid-user', edit(D['users/uid-user'], { status: 'pending', approvedBy: '', approvedAt: 0 })), true);
  expect('subadmin', 'approved plain user -> rejected allowed (approval fields cleared)', update('subadmin', 'users/uid-user', edit(D['users/uid-user'], { status: 'rejected', approvedBy: '', approvedAt: 0 })), true);
  expect('subadmin', 'rejected plain user -> pending allowed', update('subadmin', 'users/uid-user', edit(D['users/uid-user'], { status: 'pending', approvedBy: '', approvedAt: 0 }), edit(D, { 'users/uid-user': edit(D['users/uid-user'], { status: 'rejected', approvedBy: '', approvedAt: 0 }) })), true);
  expect('subadmin', 'approved user -> pending keeping old approvedBy DENIED', update('subadmin', 'users/uid-user', edit(D['users/uid-user'], { status: 'pending', approvedBy: 'uid-admin', approvedAt: NOW2 })), false);
  expect('subadmin', 'approved user -> pending with approvedBy self DENIED (must be cleared)', update('subadmin', 'users/uid-user', edit(D['users/uid-user'], { status: 'pending', approvedBy: 'uid-sub', approvedAt: NOW2 })), false);
  expect('subadmin', 'approved user -> pending with non-zero approvedAt DENIED', update('subadmin', 'users/uid-user', edit(D['users/uid-user'], { status: 'pending', approvedBy: '', approvedAt: T0 })), false);
  expect('subadmin', 'approve plain user with admin-spoofed approvedBy denied', update('subadmin', 'users/uid-pending', edit(D['users/uid-pending'], { status: 'approved', approvedBy: 'uid-admin', approvedAt: NOW2 })), false);
  expect('subadmin', 'approve plain user without approvedBy denied', update('subadmin', 'users/uid-pending', edit(D['users/uid-pending'], { status: 'approved', approvedAt: NOW2 })), false);
  expect('subadmin', 'reject plain user keeping approvedBy denied', update('subadmin', 'users/uid-pending', edit(D['users/uid-pending'], { status: 'rejected', approvedBy: 'uid-sub', approvedAt: NOW2 })), false);
  expect('subadmin', 'status change + restriction change in one write DENIED', update('subadmin', 'users/uid-pending', edit(D['users/uid-pending'], { status: 'approved', approvedBy: 'uid-sub', approvedAt: NOW2, restrictions: edit(D['users/uid-pending'].restrictions, { banned: true }) })), false);
  // ── Permissions & Restrictions are OFF-LIMITS to subadmin ──
  expect('subadmin', 'ban plain user (restrictions only) DENIED', update('subadmin', 'users/uid-user', edit(D['users/uid-user'], { restrictions: edit(D['users/uid-user'].restrictions, { banned: true }) })), false);
  expect('subadmin', 'toggle canShare on plain user DENIED', update('subadmin', 'users/uid-user', edit(D['users/uid-user'], { restrictions: edit(D['users/uid-user'].restrictions, { canShare: false }) })), false);
  expect('subadmin', 'toggle canCreate on plain user DENIED', update('subadmin', 'users/uid-user', edit(D['users/uid-user'], { restrictions: edit(D['users/uid-user'].restrictions, { canCreate: false }) })), false);
  expect('subadmin', 'timeout plain user DENIED', update('subadmin', 'users/uid-user', edit(D['users/uid-user'], { restrictions: edit(D['users/uid-user'].restrictions, { timeoutUntil: FUTURE }) })), false);
  expect('subadmin', 'reject + restrict a plain user in one write DENIED', update('subadmin', 'users/uid-user', edit(D['users/uid-user'], { status: 'rejected', restrictions: edit(D['users/uid-user'].restrictions, { banned: true }), approvedBy: '', approvedAt: 0 })), false);
  expect('subadmin', 'change email of user denied', update('subadmin', 'users/uid-user', edit(D['users/uid-user'], { email: 'x@evil.test' })), false);
  expect('subadmin', 'change displayName of user denied', update('subadmin', 'users/uid-user', edit(D['users/uid-user'], { displayName: 'Renamed' })), false);
  expect('subadmin', 'change lang of user denied', update('subadmin', 'users/uid-user', edit(D['users/uid-user'], { lang: 'ko' })), false);
  expect('subadmin', 'modify admin account denied', update('subadmin', 'users/uid-admin', edit(D['users/uid-admin'], { status: 'rejected', approvedBy: '', approvedAt: 0 })), false);
  expect('subadmin', 'set admin account to pending denied', update('subadmin', 'users/uid-admin', edit(D['users/uid-admin'], { status: 'pending', approvedBy: '', approvedAt: 0 })), false);
  expect('subadmin', 'ban admin account denied', update('subadmin', 'users/uid-admin', edit(D['users/uid-admin'], { restrictions: edit(D['users/uid-admin'].restrictions, { banned: true }) })), false);
  expect('subadmin', 'modify another subadmin denied', update('subadmin', 'users/uid-sub2', edit(D['users/uid-sub2'], { status: 'rejected', approvedBy: '', approvedAt: 0 })), false);
  expect('subadmin', 'set another subadmin to pending denied', update('subadmin', 'users/uid-sub2', edit(D['users/uid-sub2'], { status: 'pending', approvedBy: '', approvedAt: 0 })), false);
  expect('subadmin', 'subadmin self-approve from pending denied', update('subadmin', 'users/uid-sub', edit(D['users/uid-sub'], { status: 'approved', approvedBy: 'uid-sub', approvedAt: NOW2 }), edit(D, { 'users/uid-sub': edit(D['users/uid-sub'], { status: 'pending', approvedBy: '', approvedAt: 0 }) })), false);
  expect('subadmin', 'subadmin self status -> pending denied', update('subadmin', 'users/uid-sub', edit(D['users/uid-sub'], { status: 'pending', approvedBy: '', approvedAt: 0 })), false);
  expect('subadmin', 'subadmin self-restrict own doc via staff branch denied', update('subadmin', 'users/uid-sub', edit(D['users/uid-sub'], { restrictions: edit(D['users/uid-sub'].restrictions, { banned: true }) })), false);
  expect('subadmin', 'subadmin own lang change allowed (self profile branch)', update('subadmin', 'users/uid-sub', edit(D['users/uid-sub'], { lang: 'ko' })), true);
  expect('subadmin', 'subadmin approve user with invalid status value denied', update('subadmin', 'users/uid-pending', edit(D['users/uid-pending'], { status: 'root' })), false);
  expect('subadmin', 'subadmin delete users doc denied', del('subadmin', 'users/uid-pending'), false);
  // ── blocked admin areas: roles, site control, taxonomy ──
  expect('subadmin', 'write own role denied', update('subadmin', 'roles/uid-sub', { role: 'admin' }, edit(D, { 'roles/uid-sub': { role: 'subadmin' } })), false);
  expect('subadmin', 'create roles doc denied', create('subadmin', 'roles/uid-new', { role: 'admin' }), false);
  expect('subadmin', 'write siteControl/state denied', update('subadmin', 'siteControl/state', mkControl({ dailyShareLimit: 99, updatedBy: 'uid-sub' })), false);
  expect('subadmin', 'read siteControl/state allowed (public banner state)', get('subadmin', 'siteControl/state'), true);
  expect('subadmin', 'write taxonomy category DENIED', update('subadmin', 'taxonomy/main/categories/bcd', taxEntry('uid-sub'), taxSeed()), false);
  expect('subadmin', 'create taxonomy shell DENIED', create('subadmin', 'taxonomy/main/shells/zsh', taxEntry('uid-sub'), taxSeed()), false);
  expect('subadmin', 'delete taxonomy entry DENIED', del('subadmin', 'taxonomy/main/categories/drivers', taxSeed()), false);
  expect('subadmin', 'read taxonomy public allowed', list('subadmin', 'taxonomy/main/categories', taxSeed()), true);
  // ── blocked admin areas: Activity & Audit Logs, Share Links & Quota, share visits ──
  const logDocs = Object.assign({}, D, { 'logs/l1': mkLog('uid-user', EMAILS['uid-user'], 'user', 'post.view') });
  expect('subadmin', 'read logs DENIED', get('subadmin', 'logs/l1', logDocs), false);
  expect('subadmin', 'list logs DENIED', list('subadmin', 'logs', logDocs), false);
  expect('subadmin', 'create own log as subadmin allowed (approval audit trail)', create('subadmin', 'logs/l-s-1', mkLog('uid-sub', EMAILS['uid-sub'], 'subadmin', 'admin.user_pending')), true);
  expect('subadmin', 'create log claiming admin role denied', create('subadmin', 'logs/l-s-2', mkLog('uid-sub', EMAILS['uid-sub'], 'admin', 'admin.lockdown')), false);
  expect('subadmin', 'update log denied', update('subadmin', 'logs/l1', edit(mkLog('uid-user', EMAILS['uid-user'], 'user', 'post.view'), { meta: 'x' }), logDocs), false);
  expect('subadmin', 'read another user activity_codes DENIED', get('subadmin', 'users/uid-user/activity_codes/c1', Object.assign({}, D, { 'users/uid-user/activity_codes/c1': mkCodeLog() })), false);
  expect('subadmin', 'list another user activity_views DENIED', list('subadmin', 'users/uid-user/activity_views', Object.assign({}, D, { 'users/uid-user/activity_views/v1': mkViewLog() })), false);
  expect('subadmin', 'read own activity_codes allowed (self)', get('subadmin', 'users/uid-sub/activity_codes/c1', Object.assign({}, D, { 'users/uid-sub/activity_codes/c1': mkCodeLog() })), true);
  expect('subadmin', 'create activity for another user denied', create('subadmin', 'users/uid-user/activity_codes/c9', mkCodeLog()), false);
  expect('subadmin', 'read another user quota DENIED', get('subadmin', 'shareQuota/uid-user'), false);
  expect('subadmin', 'list shareQuota DENIED (admin only)', list('subadmin', 'shareQuota', edit(D, { 'shareQuota/uid-user': mkQuota(1, 'sh_user_seed01') })), false);
  expect('subadmin', 'read own quota allowed (self)', get('subadmin', 'shareQuota/uid-sub', edit(D, { 'shareQuota/uid-sub': mkQuota(1, 'sh_sub_quota1') })), true);
  expect('subadmin', 'increment other user quota denied', update('subadmin', 'shareQuota/uid-user', mkQuota(2, 'sh_user_0001')), false);
  expect('subadmin', 'list all shareLinks DENIED', list('subadmin', 'shareLinks'), false);
  expect('subadmin', 'list own shareLinks allowed (creatorUid == self)', list('subadmin', 'shareLinks', Object.assign(edit(D, {}), {
    'shareLinks/sh_active_0001': mkLink('uid-sub', { clickCount: 3 }),
    'shareLinks/sh_deleted_0002': mkLink('uid-sub', { deleted: true, deletedAt: T0, deletedBy: 'uid-admin', clickCount: 0 }),
    'shareLinks/sh_other_0003': mkLink('uid-sub', { clickCount: 0 }),
  })), true);
  expect('subadmin', 'soft delete another user shareLink DENIED', update('subadmin', 'shareLinks/sh_active_0001', edit(D['shareLinks/sh_active_0001'], { deleted: true, deletedAt: NOW2, deletedBy: 'uid-sub' })), false);
  expect('subadmin', 'restore another user shareLink DENIED', update('subadmin', 'shareLinks/sh_deleted_0002', edit(D['shareLinks/sh_deleted_0002'], { deleted: false, deletedAt: 0, deletedBy: '' })), false);
  expect('subadmin', 'soft delete shareLink with spoofed deletedBy denied', update('subadmin', 'shareLinks/sh_active_0001', edit(D['shareLinks/sh_active_0001'], { deleted: true, deletedAt: NOW2, deletedBy: 'uid-admin' })), false);
  expect('subadmin', 'hard delete shareLink denied', del('subadmin', 'shareLinks/sh_active_0001'), false);
  expect('subadmin', 'edit shareLink creatorUid denied', update('subadmin', 'shareLinks/sh_active_0001', edit(D['shareLinks/sh_active_0001'], { creatorUid: 'uid-sub' })), false);
  expect('subadmin', 'soft delete own shareLink allowed (creator self)', update('subadmin', 'shareLinks/sh_sub_own1', edit(mkLink('uid-sub', { clickCount: 0 }), { deleted: true, deletedAt: NOW2, deletedBy: 'uid-sub' }), Object.assign(edit(D, { 'shareQuota/uid-sub': mkQuota(1, 'sh_sub_own1') }), { 'shareLinks/sh_sub_own1': mkLink('uid-sub', { clickCount: 0 }) })), true);
  expect('subadmin', 'create shareLink allowed (approved, canShare, quota slot)', create('subadmin', 'shareLinks/sh_sub_0001', mkLink('uid-sub'), quotaDocs('uid-sub', 'sh_sub_0001')), true);
  expect('subadmin', 'create shareLink without quota doc denied', create('subadmin', 'shareLinks/sh_sub_0002', mkLink('uid-sub')), false);
  // ── #17077: subadmin unlimited share links (dailyShareLimit bypass, still eligible) ──
  expect('subadmin', 'create shareLink over dailyShareLimit (quota 4 > limit 3) allowed', create('subadmin', 'shareLinks/sh_sub_0003', mkLink('uid-sub'), quotaDocs('uid-sub', 'sh_sub_0003', 4)), true);
  expect('subadmin', 'create shareLink when dailyShareLimit is 0 allowed', create('subadmin', 'shareLinks/sh_sub_0004', mkLink('uid-sub'), quotaDocs('uid-sub', 'sh_sub_0004', 1, { 'siteControl/state': mkControl({ dailyShareLimit: 0 }) })), true);
  expect('subadmin', 'quota update past dailyShareLimit allowed', update('subadmin', 'shareQuota/uid-sub', mkQuota(5, 'sh_sub_0005'), edit(D, { 'shareQuota/uid-sub': mkQuota(4, 'sh_sub_0004') })), true);
  expect('subadmin', 'quota create first write when dailyShareLimit 0 allowed', create('subadmin', 'shareQuota/uid-sub', mkQuota(1, 'sh_sub_new01'), dropQuota('uid-sub', { 'siteControl/state': mkControl({ dailyShareLimit: 0 }) })), true);
  // ── §5.7: staff quota is NOT capped at 1,000/day (regular users stay capped at dailyShareLimit) ──
  expect('subadmin', 'quota update past 1,000/day allowed (count 1500 -> 1501)', update('subadmin', 'shareQuota/uid-sub', mkQuota(1501, 'sh_sub_1501'), edit(D, { 'shareQuota/uid-sub': mkQuota(1500, 'sh_sub_1500') })), true);
  expect('subadmin', 'create shareLink with quota count 1500 (> old 1000 cap) allowed', create('subadmin', 'shareLinks/sh_sub_1502', mkLink('uid-sub'), quotaDocs('uid-sub', 'sh_sub_1502', 1500)), true);
  expect('subadmin', 'quota update to schema ceiling 100000000 allowed', update('subadmin', 'shareQuota/uid-sub', mkQuota(100000000, 'sh_sub_max1'), edit(D, { 'shareQuota/uid-sub': mkQuota(99999999, 'sh_sub_max0') })), true);
  expect('subadmin', 'quota update past schema ceiling 100000000 DENIED', update('subadmin', 'shareQuota/uid-sub', mkQuota(100000001, 'sh_sub_max2'), edit(D, { 'shareQuota/uid-sub': mkQuota(100000000, 'sh_sub_max1') })), false);
  expect('user', 'regular user quota at limit 100 (dailyShareLimit max) cannot exceed', update('user', 'shareQuota/uid-user', mkQuota(101, 'sh_user_0101'), edit(D, { 'siteControl/state': mkControl({ dailyShareLimit: 100 }), 'shareQuota/uid-user': mkQuota(100, 'sh_user_0100') })), false);
  expect('subadmin', 'create shareLink when canShare=false still denied (only the cap is lifted)', create('subadmin', 'shareLinks/sh_sub_0006', mkLink('uid-sub'), edit(D, { 'users/uid-sub': edit(D['users/uid-sub'], { restrictions: edit(D['users/uid-sub'].restrictions, { canShare: false }) }), 'shareQuota/uid-sub': mkQuota(1, 'sh_sub_0006') })), false);
  expect('subadmin', 'create shareLink for soft-deleted post denied', create('subadmin', 'shareLinks/sh_sub_delpost', mkLink('uid-sub', { postId: 'p2-del' }), quotaDocs('uid-sub', 'sh_sub_delpost')), false);
  expect('subadmin', 'create shareLink for minGrade-10 post denied even with a valid slot', create('subadmin', 'shareLinks/sh_sub_g10slot', mkLink('uid-sub', { postId: 'p-grade10-test' }), edit(quotaDocs('uid-sub', 'sh_sub_g10slot'), { 'posts/p-grade10-test': mkPost('uid-admin', { minGrade: 10 }) })), false);
  // ── #17091: subadmin denied activity/visit update + delete ──
  expect('subadmin', 'soft delete another user activity_codes DENIED', update('subadmin', 'users/uid-user/activity_codes/c1', Object.assign(mkCodeLog(), { deleted: true, deletedAt: NOW2, deletedBy: 'uid-sub' }), Object.assign({}, D, { 'users/uid-user/activity_codes/c1': mkCodeLog() })), false);
  expect('subadmin', 'hard delete another user activity_codes DENIED', del('subadmin', 'users/uid-user/activity_codes/c1', Object.assign({}, D, { 'users/uid-user/activity_codes/c1': mkCodeLog() })), false);
  expect('subadmin', 'soft delete another user activity_views DENIED', update('subadmin', 'users/uid-user/activity_views/v1', Object.assign(mkViewLog(), { deleted: true, deletedAt: NOW2, deletedBy: 'uid-sub' }), Object.assign({}, D, { 'users/uid-user/activity_views/v1': mkViewLog() })), false);
  expect('subadmin', 'hard delete another user activity_views DENIED', del('subadmin', 'users/uid-user/activity_views/v1', Object.assign({}, D, { 'users/uid-user/activity_views/v1': mkViewLog() })), false);
  expect('subadmin', 'soft delete shareVisit DENIED', update('subadmin', 'shareVisits/v-u-1', edit(mkVisit('uid-user'), { deleted: true, deletedAt: NOW2, deletedBy: 'uid-sub' }), Object.assign({}, D, { 'shareVisits/v-u-1': mkVisit('uid-user') })), false);
  expect('subadmin', 'list another user activity_codes DENIED', list('subadmin', 'users/uid-user/activity_codes', Object.assign({}, D, { 'users/uid-user/activity_codes/c1': mkCodeLog() })), false);
  expect('subadmin', 'read shareVisits of others DENIED', get('subadmin', 'shareVisits/v-u-1', Object.assign({}, D, { 'shareVisits/v-u-1': mkVisit('uid-user') })), false);
  expect('subadmin', 'list shareVisits DENIED', list('subadmin', 'shareVisits', Object.assign({}, D, { 'shareVisits/v-u-1': mkVisit('uid-user') })), false);
  expect('subadmin', 'read own shareVisit (creatorUid == self) allowed', get('subadmin', 'shareVisits/v-s-own', Object.assign({}, D, { 'shareVisits/v-s-own': mkVisit('uid-sub', { creatorUid: 'uid-sub' }) })), true);
  expect('subadmin', 'delete shareVisit denied', del('subadmin', 'shareVisits/v-u-1', Object.assign({}, D, { 'shareVisits/v-u-1': mkVisit('uid-user') })), false);
  expect('subadmin', 'create shareVisit allowed', create('subadmin', 'shareVisits/v-s-1', mkVisit('uid-sub')), true);

  /* ── admin ─────────────────────────────────────────────────────────── */
  setGroup('fs:admin');
  expect('admin', 'get live post', get('admin', 'posts/p1'), true);
  expect('admin', 'get soft-deleted post', get('admin', 'posts/p2-del'), true);
  expect('admin', 'get post during lockdown', get('admin', 'posts/p1', edit(D, { 'siteControl/state': mkControl({ lockdown: true }) })), true);
  expect('admin', 'create seeded post (isSeed true) with authorUid official-seed DENIED (seed author must be the admin themselves)', create('admin', 'posts/p-seed', mkPost('official-seed', { authorName: 'Jeong Jae Yun', isSeed: true })), false);
  expect('admin', 'create seeded post (isSeed true) authored by self allowed', create('admin', 'posts/p-seed-self', mkPost('uid-admin', { authorName: 'Admin', isSeed: true, createdAt: NOW2, updatedAt: NOW2 })), true);
  expect('admin', 'create seeded post isSeed true with authorUid another admin DENIED', create('admin', 'posts/p-seed-self2', mkPost('uid-admin2', { authorName: 'Admin Two', isSeed: true })), false);
  expect('admin', 'create seeded post isSeed true with empty authorUid DENIED', create('admin', 'posts/p-seed-self3', mkPost('', { authorName: 'Admin', isSeed: true })), false);
  expect('admin', 're-seed overwrite: legacy seeded post -> isSeed true authorUid == self allowed', update('admin', 'posts/p-seed-admin', edit(D['posts/p-seed-admin'], { isSeed: true, authorUid: 'uid-admin', authorName: 'Admin', title_en: 'Reseeded', updatedAt: NOW2 })), true);
  expect('admin', 'update own seeded post allowed (seedUpdateAllowed unchanged authorUid)', update('admin', 'posts/p-seed-admin', edit(D['posts/p-seed-admin'], { title_en: 'Admin edit seeded', updatedAt: NOW2 })), true);
  expect('admin', 'update seeded post changing authorUid to someone else DENIED', update('admin', 'posts/p-seed-admin', edit(D['posts/p-seed-admin'], { authorUid: 'uid-other', updatedAt: NOW2 })), false);
  expect('admin', 'flip another user post to isSeed true with authorUid == self allowed (admin full power)', update('admin', 'posts/p3-other', edit(D['posts/p3-other'], { isSeed: true, authorUid: 'uid-admin', updatedAt: NOW2 })), true);
  expect('admin', 'admin pending: sets another user back to pending (approval cleared) allowed', update('admin', 'users/uid-user', edit(D['users/uid-user'], { status: 'pending', approvedBy: '', approvedAt: 0 })), true);
  expect('admin', 'admin pending: sets another user back to pending keeping old approver allowed (admin full power)', update('admin', 'users/uid-user', edit(D['users/uid-user'], { status: 'pending' })), true);
  expect('admin', 'admin self status -> pending DENIED (self-approve to approved only)', update('admin', 'users/uid-admin', edit(D['users/uid-admin'], { status: 'pending', approvedBy: '', approvedAt: 0 })), false);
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
  expect('admin', 'admin self restrictions update DENIED (admin restrictions immutable)',
    update('admin2', 'users/uid-admin2', edit(D['users/uid-admin2'], { restrictions: edit(D['users/uid-admin2'].restrictions, { canShare: false }) })), false);
  expect('admin', 'admin self profile lang update allowed',
    update('admin2', 'users/uid-admin2', edit(D['users/uid-admin2'], { lang: 'ko' })), true);
  expect('admin', 'admin self email change denied',
    update('admin2', 'users/uid-admin2', edit(D['users/uid-admin2'], { email: 'hack@evil.test' })), false);
  expect('admin', 'admin re-approve own already-approved doc with own uid allowed',
    update('admin', 'users/uid-admin', edit(D['users/uid-admin'], { status: 'approved', approvedBy: 'uid-admin', approvedAt: NOW2 })), true);
  expect('admin', 'admin re-approve own doc with other approver denied',
    update('admin', 'users/uid-admin', edit(D['users/uid-admin'], { status: 'approved', approvedBy: 'uid-sub', approvedAt: NOW2 })), false);
  expect('admin', 'approve via subadmin for admin account denied', update('subadmin', 'users/uid-admin2', edit(D['users/uid-admin2'], { status: 'approved', approvedBy: 'uid-sub', approvedAt: NOW2 })), false);

  // admin taxonomy (admin-managed categories & shells)
  expect('admin', 'create taxonomy category valid allowed', create('admin', 'taxonomy/main/categories/drivers', taxEntry('uid-admin', { en: 'Drivers & Devices', ko: '드라이버 · 장치', order: 6 }), taxSeed()), true);
  expect('admin', 'update taxonomy category valid allowed (rename)', update('admin', 'taxonomy/main/categories/bcd', taxEntry('uid-admin', { en: 'BCD & Boot', ko: 'BCD · 부팅', order: 0 }), taxSeed()), true);
  expect('admin', 'soft-remove taxonomy category (deleted true) allowed', update('admin', 'taxonomy/main/categories/bcd', taxEntry('uid-admin', { en: 'BCD & Boot', ko: 'BCD · 부팅', order: 0, deleted: true }), taxSeed()), true);
  expect('admin', 'restore soft-removed taxonomy category allowed', update('admin', 'taxonomy/main/categories/compare', taxEntry('uid-admin', { en: 'Comparisons', ko: '비교', order: 4, deleted: false }), taxSeed()), true);
  expect('admin', 'soft-remove taxonomy shell allowed', update('admin', 'taxonomy/main/shells/bash', taxEntry('uid-admin', { en: 'Bash', ko: 'Bash', order: 4, deleted: true }), taxSeed()), true);
  expect('admin', 'create taxonomy shell valid allowed', create('admin', 'taxonomy/main/shells/zsh', taxEntry('uid-admin', { en: 'Zsh', ko: 'Zsh', order: 5 }), taxSeed()), true);
  expect('admin', 'taxonomy invalid id (uppercase) denied', create('admin', 'taxonomy/main/categories/Drivers', taxEntry('uid-admin'), taxSeed()), false);
  expect('admin', 'taxonomy invalid id (symbols) denied', create('admin', 'taxonomy/main/categories/bad!id', taxEntry('uid-admin'), taxSeed()), false);
  expect('admin', 'taxonomy id too long denied', create('admin', 'taxonomy/main/categories/' + 'a'.repeat(31), taxEntry('uid-admin'), taxSeed()), false);
  expect('admin', 'taxonomy entry missing key denied', create('admin', 'taxonomy/main/categories/x1', (() => { const e = taxEntry('uid-admin'); delete e.ko; return e; })(), taxSeed()), false);
  expect('admin', 'taxonomy entry extra key denied', create('admin', 'taxonomy/main/categories/x2', Object.assign(taxEntry('uid-admin'), { hacked: true }), taxSeed()), false);
  expect('admin', 'taxonomy entry empty en denied', create('admin', 'taxonomy/main/categories/x3', taxEntry('uid-admin', { en: '' }), taxSeed()), false);
  expect('admin', 'taxonomy entry en > 60 denied', create('admin', 'taxonomy/main/categories/x4', taxEntry('uid-admin', { en: 'e'.repeat(61) }), taxSeed()), false);
  expect('admin', 'taxonomy entry ko > 60 denied', create('admin', 'taxonomy/main/categories/x5', taxEntry('uid-admin', { ko: 'k'.repeat(61) }), taxSeed()), false);
  expect('admin', 'taxonomy entry order non-int denied', create('admin', 'taxonomy/main/categories/x6', taxEntry('uid-admin', { order: 1.5 }), taxSeed()), false);
  expect('admin', 'taxonomy entry order out of range denied', create('admin', 'taxonomy/main/categories/x7', taxEntry('uid-admin', { order: 101 }), taxSeed()), false);
  expect('admin', 'taxonomy entry deleted not bool denied', create('admin', 'taxonomy/main/categories/x8', taxEntry('uid-admin', { deleted: 'no' }), taxSeed()), false);
  expect('admin', 'taxonomy entry updatedBy mismatch denied', create('admin', 'taxonomy/main/categories/x9', taxEntry('uid-other'), taxSeed()), false);
  expect('admin', 'taxonomy entry updatedAt far future denied', create('admin', 'taxonomy/main/categories/x10', taxEntry('uid-admin', { updatedAt: NOW2 + 600000 }), taxSeed()), false);
  expect('admin', 'taxonomy write to non-main doc denied', create('admin', 'taxonomy/other/categories/x11', taxEntry('uid-admin'), taxSeed()), false);
  expect('admin', 'taxonomy read of non-main doc denied', get('admin', 'taxonomy/other/categories/x11', taxSeed()), false);
  expect('admin', 'taxonomy delete allowed (admin)', del('admin', 'taxonomy/main/categories/drivers', taxSeed()), true);
  expect('admin', 'read taxonomy category allowed', get('admin', 'taxonomy/main/categories/bcd', taxSeed()), true);
  // admin seeding as self + pending transitions on other accounts (new)
  expect('admin', 'admin creates seeded post authored by self allowed', create('admin', 'posts/p-seed-self4', mkPost('uid-admin', { authorName: 'Admin', isSeed: true, createdAt: NOW2, updatedAt: NOW2 })), true);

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
  expect('admin', 'admin resets any quota doc allowed', update('admin', 'shareQuota/uid-user', mkQuota(0, 'sh_admin_reset1')), true);
  expect('admin', 'admin creates quota doc for any user allowed', create('admin', 'shareQuota/uid-other', mkQuota(5, 'sh_admin_q0001'), dropQuota('uid-other')), true);
  expect('admin', 'admin hard deletes quota doc allowed', del('admin', 'shareQuota/uid-user'), true);
  expect('admin', 'admin quota write still schema-validated (bad lastShareId denied)', update('admin', 'shareQuota/uid-user', mkQuota(1, 'bad id!')), false);
  expect('admin', 'read shareVisits', get('admin', 'shareVisits/v-u-1', Object.assign({}, D, { 'shareVisits/v-u-1': mkVisit('uid-user') })), true);
  expect('admin', 'delete shareVisit allowed', del('admin', 'shareVisits/v-u-1', Object.assign({}, D, { 'shareVisits/v-u-1': mkVisit('uid-user') })), true);
  expect('admin', 'hard delete shareLink allowed', del('admin', 'shareLinks/sh_active_0001'), true);

  // ══ #17077: admin restrictions immutable (nobody: not self, not another admin, not subadmin/user) ══
  const restrictedAdmin = edit(D['users/uid-admin2'].restrictions, { banned: true });
  expect('admin', 'admin self restrictions change denied (immutable)', update('admin2', 'users/uid-admin2', edit(D['users/uid-admin2'], { restrictions: edit(D['users/uid-admin2'].restrictions, { banned: true }) })), false);
  expect('admin', 'admin self restrictions + status change denied', update('admin2', 'users/uid-admin2', edit(D['users/uid-admin2'], { status: 'approved', approvedBy: 'uid-admin2', approvedAt: NOW2, restrictions: edit(D['users/uid-admin2'].restrictions, { banned: true }) })), false);
  expect('admin', 'another admin changing admin restrictions denied', update('admin', 'users/uid-other-admin', edit(D['users/uid-other-admin'], { restrictions: restrictedAdmin })), false);
  expect('admin', 'another admin banning admin denied', update('admin', 'users/uid-admin2', edit(D['users/uid-admin2'], { restrictions: restrictedAdmin })), false);
  expect('admin', 'another admin setting timeout on admin denied', update('admin', 'users/uid-other-admin', edit(D['users/uid-other-admin'], { restrictions: edit(D['users/uid-other-admin'].restrictions, { timeoutUntil: FUTURE }) })), false);
  expect('admin', 'subadmin changing admin restrictions denied', update('subadmin', 'users/uid-admin', edit(D['users/uid-admin'], { restrictions: restrictedAdmin })), false);
  expect('admin', 'user changing admin restrictions denied', update('user', 'users/uid-admin', edit(D['users/uid-admin'], { restrictions: restrictedAdmin })), false);
  expect('admin', 'admin editing another admin displayName allowed (restrictions untouched)', update('admin', 'users/uid-other-admin', edit(D['users/uid-other-admin'], { displayName: 'Renamed Admin' })), true);
  expect('admin', 'admin editing another admin status allowed (restrictions untouched)', update('admin', 'users/uid-other-admin', edit(D['users/uid-other-admin'], { status: 'pending', approvedBy: '', approvedAt: 0 })), true);
  expect('admin', 'admin own displayName update allowed when restrictions untouched', update('admin', 'users/uid-admin', edit(D['users/uid-admin'], { displayName: 'Head Admin' })), true);
  expect('admin', 'admin own profile update (displayName+lang) allowed when restrictions untouched', update('admin', 'users/uid-admin', edit(D['users/uid-admin'], { displayName: 'Head Admin', lang: 'ko' })), true);
  expect('admin', 'admin own displayName update with restrictions change denied', update('admin', 'users/uid-admin', edit(D['users/uid-admin'], { displayName: 'Head Admin', restrictions: restrictedAdmin })), false);
  expect('admin', 'admin own lang/lastSeen update allowed when restrictions untouched', update('admin', 'users/uid-admin', edit(D['users/uid-admin'], { lang: 'ko', lastSeenAt: NOW2, lastUserAgent: 'UA' })), true);
  expect('admin', 'admin editing a plain user restrictions still allowed', update('admin', 'users/uid-user', edit(D['users/uid-user'], { restrictions: edit(D['users/uid-user'].restrictions, { banned: true }) })), true);
  expect('admin', 'admin self-approve own pending admin still allowed (restrictions untouched)', update('admin2', 'users/uid-admin2', edit(D['users/uid-admin2'], { status: 'approved', approvedBy: 'uid-admin2', approvedAt: NOW2 })), true);

  // ══ #17077: admin unrestricted everywhere regardless of status/flags/readOnly/lockdown/dailyShareLimit ══
  const crippledAdminDocs = (() => {
    const dd = clone(D);
    dd['users/uid-admin'] = edit(D['users/uid-admin'], {
      status: 'pending', approvedBy: '', approvedAt: 0,
      restrictions: { canCreate: false, canShare: false, canEditOwn: false, banned: true, timeoutUntil: FUTURE },
    });
    dd['siteControl/state'] = mkControl({ readOnly: true, lockdown: true, dailyShareLimit: 0, updatedAt: NOW2, updatedBy: 'uid-admin' });
    return dd;
  })();
  const CD = crippledAdminDocs;
  expect('admin', 'crippled admin (pending+banned+timeout+all flags false+readOnly+lockdown) reads live posts', get('admin', 'posts/p1', CD), true);
  expect('admin', 'crippled admin reads soft-deleted posts', get('admin', 'posts/p2-del', CD), true);
  expect('admin', 'crippled admin lists posts', list('admin', 'posts', CD), true);
  expect('admin', 'crippled admin creates post (no canCreate/readOnly/lockdown gate)', create('admin', 'posts/p-crippled', mkPost('uid-admin'), CD), true);
  expect('admin', 'crippled admin updates any post (no canEditOwn/readOnly gate)', update('admin', 'posts/p3-other', edit(D['posts/p3-other'], { title_en: 'Crippled edit', updatedAt: NOW2 }), CD), true);
  expect('admin', 'crippled admin hard deletes post', del('admin', 'posts/p1', CD), true);
  expect('admin', 'crippled admin creates share link past dailyShareLimit 0 with no quota doc', create('admin', 'shareLinks/sh_admin_crippled1', mkLink('uid-admin'), CD), true);
  expect('admin', 'crippled admin creates share link with quota over limit', create('admin', 'shareLinks/sh_admin_crippled2', mkLink('uid-admin'), edit(CD, { 'shareQuota/uid-admin': mkQuota(9, 'sh_admin_crippled2') })), true);
  expect('admin', 'crippled admin updates own quota count past limit', update('admin', 'shareQuota/uid-admin', mkQuota(10, 'sh_admin_crip3'), edit(CD, { 'shareQuota/uid-admin': mkQuota(9, 'sh_admin_crip2') })), true);
  expect('admin', 'crippled admin creates quota doc with arbitrary count/day', create('admin', 'shareQuota/uid-other', mkQuota(50, 'sh_admin_crip4', { dayStart: 1234567890000, quotaDate: '2099-05-05' }), CD), true);
  expect('admin', 'crippled admin writes siteControl during readOnly+lockdown', update('admin', 'siteControl/state', mkControl({ readOnly: false, lockdown: false, updatedAt: NOW2, updatedBy: 'uid-admin' }), CD), true);
  expect('admin', 'crippled admin writes taxonomy', create('admin', 'taxonomy/main/categories/newcat', taxEntry('uid-admin'), CD), true);
  expect('admin', 'crippled admin reads all users', list('admin', 'users', CD), true);
  expect('admin', 'crippled admin reads roles', get('admin', 'roles/uid-sub', CD), true);
  expect('admin', 'crippled admin reads another user activity_codes', get('admin', 'users/uid-user/activity_codes/c1', Object.assign(clone(CD), { 'users/uid-user/activity_codes/c1': mkCodeLog() })), true);
  expect('admin', 'crippled admin lists another user activity_codes', list('admin', 'users/uid-user/activity_codes', Object.assign(clone(CD), { 'users/uid-user/activity_codes/c1': mkCodeLog() })), true);
  expect('admin', 'crippled admin lists another user activity_views', list('admin', 'users/uid-user/activity_views', Object.assign(clone(CD), { 'users/uid-user/activity_views/v1': mkViewLog() })), true);
  expect('admin', 'crippled admin lists shareVisits', list('admin', 'shareVisits', Object.assign(clone(CD), { 'shareVisits/v-u-1': mkVisit('uid-user') })), true);
  expect('admin', 'crippled admin reads logs', get('admin', 'logs/l1', Object.assign(clone(CD), { 'logs/l1': mkLog('uid-user', EMAILS['uid-user'], 'user', 'post.view') })), true);
  expect('admin', 'crippled admin creates log', create('admin', 'logs/l-crippled', mkLog('uid-admin', EMAILS['uid-admin'], 'admin', 'admin.bypass_test')), true);
  expect('admin', 'crippled admin creates own activity_codes', create('admin', 'users/uid-admin/activity_codes/c1', mkCodeLog()), true);
  expect('admin', 'crippled admin creates own activity_views', create('admin', 'users/uid-admin/activity_views/v1', mkViewLog()), true);
  expect('admin', 'crippled admin creates shareVisit during lockdown', create('admin', 'shareVisits/v-admin-lock', mkVisit('uid-admin'), CD), true);
  expect('admin', 'crippled admin updates own lastSeen (self profile branch)', update('admin', 'users/uid-admin', edit(CD['users/uid-admin'], { lastSeenAt: NOW2, lastUserAgent: 'UA' }), CD), true);
  expect('admin', 'crippled admin cannot change own restrictions (immutability holds even now)', update('admin', 'users/uid-admin', edit(CD['users/uid-admin'], { restrictions: edit(D['users/uid-admin'].restrictions, { banned: false }) }), CD), false);

  // ══ #17091: admin reads ALL users' activity + soft delete/restore + hard delete ══
  const actDocs = (() => {
    const dd = clone(D);
    dd['users/uid-user/activity_codes/c1'] = mkCodeLog();
    dd['users/uid-user/activity_views/v1'] = mkViewLog({ shareId: 'sh_active_0001' });
    dd['users/uid-other/activity_codes/c2'] = mkCodeLog({ code: 'sfc /scannow' });
    dd['users/uid-other/activity_views/v2'] = mkViewLog({ postId: 'p3-other', shareId: '' });
    dd['shareVisits/v-u-1'] = mkVisit('uid-user');
    return dd;
  })();
  expect('admin', 'admin reads every users activity_codes (get)', get('admin', 'users/uid-user/activity_codes/c1', actDocs), true);
  expect('admin', 'admin lists every users activity_codes', list('admin', 'users/uid-user/activity_codes', actDocs) && list('admin', 'users/uid-other/activity_codes', actDocs), true);
  expect('admin', 'admin reads every users activity_views (get)', get('admin', 'users/uid-other/activity_views/v2', actDocs), true);
  expect('admin', 'admin lists every users activity_views', list('admin', 'users/uid-user/activity_views', actDocs) && list('admin', 'users/uid-other/activity_views', actDocs), true);
  expect('admin', 'admin lists all shareVisits', list('admin', 'shareVisits', actDocs), true);
  const delCode = edit(actDocs['users/uid-user/activity_codes/c1'], { deleted: true, deletedAt: NOW2, deletedBy: 'uid-admin' });
  expect('admin', 'admin soft-deletes another user activity_codes allowed', update('admin', 'users/uid-user/activity_codes/c1', delCode, actDocs), true);
  expect('admin', 'admin soft-delete activity_codes with spoofed deletedBy denied', update('admin', 'users/uid-user/activity_codes/c1', edit(actDocs['users/uid-user/activity_codes/c1'], { deleted: true, deletedAt: NOW2, deletedBy: 'uid-user' }), actDocs), false);
  expect('admin', 'admin soft-delete activity_codes with deletedAt 0 denied', update('admin', 'users/uid-user/activity_codes/c1', edit(actDocs['users/uid-user/activity_codes/c1'], { deleted: true, deletedAt: 0, deletedBy: 'uid-admin' }), actDocs), false);
  expect('admin', 'admin activity_codes update outside soft-delete fields denied (code tamper)', update('admin', 'users/uid-user/activity_codes/c1', edit(actDocs['users/uid-user/activity_codes/c1'], { code: 'tampered' }), actDocs), false);
  const codeSoftDocs = Object.assign(clone(actDocs), { 'users/uid-user/activity_codes/c1': delCode });
  expect('admin', 'admin restores soft-deleted activity_codes allowed', update('admin', 'users/uid-user/activity_codes/c1', edit(delCode, { deleted: false, deletedAt: 0, deletedBy: '' }), codeSoftDocs), true);
  expect('admin', 'admin hard deletes activity_codes allowed', del('admin', 'users/uid-user/activity_codes/c1', actDocs), true);
  const delView = edit(actDocs['users/uid-user/activity_views/v1'], { deleted: true, deletedAt: NOW2, deletedBy: 'uid-admin' });
  expect('admin', 'admin soft-deletes another user activity_views allowed', update('admin', 'users/uid-user/activity_views/v1', delView, actDocs), true);
  const viewSoftDocs = Object.assign(clone(actDocs), { 'users/uid-user/activity_views/v1': delView });
  expect('admin', 'admin restores soft-deleted activity_views allowed', update('admin', 'users/uid-user/activity_views/v1', edit(delView, { deleted: false, deletedAt: 0, deletedBy: '' }), viewSoftDocs), true);
  expect('admin', 'admin hard deletes activity_views allowed', del('admin', 'users/uid-user/activity_views/v1', actDocs), true);
  const delVisit = edit(actDocs['shareVisits/v-u-1'], { deleted: true, deletedAt: NOW2, deletedBy: 'uid-admin' });
  expect('admin', 'admin soft-deletes shareVisits allowed', update('admin', 'shareVisits/v-u-1', delVisit, actDocs), true);
  const visitSoftDocs = Object.assign(clone(actDocs), { 'shareVisits/v-u-1': delVisit });
  expect('admin', 'admin restores soft-deleted shareVisits allowed', update('admin', 'shareVisits/v-u-1', edit(delVisit, { deleted: false, deletedAt: 0, deletedBy: '' }), visitSoftDocs), true);
  expect('admin', 'admin hard deletes shareVisits allowed', del('admin', 'shareVisits/v-u-1', actDocs), true);
  expect('admin', 'admin soft-delete activity_codes with extra changed field denied', update('admin', 'users/uid-user/activity_codes/c1', edit(delCode, { postId: 'p3-other' }), actDocs), false);

  /* ══ #17825/#17837/#17848: trusted/blocked domain rules (AdGuard-style scopes) + redirect activity ══ */
  setGroup('fs:domains_redirects');
  const mkDomain = (host, scope, policy, extra) => Object.assign({
    host: host, policy: policy, scope: scope, note: '', deleted: false,
    addedAt: NOW2, addedBy: 'uid-admin', deletedAt: 0, deletedBy: '',
  }, extra || {});
  const domPath = (host, scope) => 'trustedDomains/main/hosts/' + host + '__' + scope;
  const mkRedirect = (extra) => Object.assign({
    postId: 'p1', postTitle: 'Title', url: 'https://example.com/page', host: 'example.com',
    linkKind: 'tool', linkLabel: 'Example tool', trusted: true, blocked: false, policy: 'trusted',
    redirectMode: 'direct', matchedRule: 'example.com__exact', redirectedAt: NOW2,
    userAgent: 'Mozilla/5.0 Test', cookieId: 'cookie-abc-12345',
  }, extra || {});
  const D0 = (() => {
    const dd = clone(D);
    dd[domPath('example.com', 'exact')] = mkDomain('example.com', 'exact', 'trusted');
    dd[domPath('example.com', 'subdomains_only')] = mkDomain('example.com', 'subdomains_only', 'blocked');
    dd[domPath('blocked.test', 'include_subdomains')] = mkDomain('blocked.test', 'include_subdomains', 'blocked');
    dd[domPath('docs.example.com', 'exact')] = mkDomain('docs.example.com', 'exact', 'trusted');
    dd[domPath('gone.test', 'exact')] = mkDomain('gone.test', 'exact', 'trusted', { deleted: true, deletedAt: NOW2, deletedBy: 'uid-admin' });
    dd['users/uid-user/activity_redirects/redir-user-1'] = mkRedirect();
    dd['users/uid-other/activity_redirects/redir-other-1'] = mkRedirect({ redirectMode: 'confirmed', trusted: false, policy: 'unlisted', matchedRule: '', host: 'unknown.test', url: 'https://unknown.test/x' });
    return dd;
  })();
  const dget = (roleKey, p) => get(roleKey, p, D0);
  const dlist = (roleKey, col) => list(roleKey, col, D0);
  const dcreate = (roleKey, p, data, docs) => create(roleKey, p, data, docs || D0);
  const dupdate = (roleKey, p, after, docs) => update(roleKey, p, after, docs || D0);
  const ddel = (roleKey, p, docs) => del(roleKey, p, docs || D0);
  // read access: signed-in users read the rule list (fail-safe UI), anon denied, subadmin cannot write
  expect('domains', 'anon get domain rule denied', dget('anon', domPath('example.com', 'exact')), false);
  expect('domains', 'anon list domain rules denied', dlist('anon', 'trustedDomains/main/hosts'), false);
  expect('domains', 'signed-in user get domain rule allowed', dget('user', domPath('example.com', 'exact')), true);
  expect('domains', 'signed-in user list domain rules allowed', dlist('user', 'trustedDomains/main/hosts'), true);
  expect('domains', 'pending signed-in list domain rules allowed', dlist('pending', 'trustedDomains/main/hosts'), true);
  expect('domains', 'subadmin list domain rules allowed (read only)', dlist('subadmin', 'trustedDomains/main/hosts'), true);
  expect('domains', 'admin list domain rules allowed', dlist('admin', 'trustedDomains/main/hosts'), true);
  // create: admin only + validated + coexisting scopes
  expect('domains', 'admin creates exact trusted rule allowed', dcreate('admin', domPath('learn.microsoft.com', 'exact'), mkDomain('learn.microsoft.com', 'exact', 'trusted')), true);
  expect('domains', 'admin creates subdomains_only blocked rule for SAME host allowed (coexists as separate doc id)', dcreate('admin', domPath('learn.microsoft.com', 'subdomains_only'), mkDomain('learn.microsoft.com', 'subdomains_only', 'blocked')), true);
  expect('domains', 'admin creates include_subdomains trusted rule allowed', dcreate('admin', domPath('github.com', 'include_subdomains'), mkDomain('github.com', 'include_subdomains', 'trusted')), true);
  expect('domains', 'admin create wildcard host *.example.com denied', dcreate('admin', domPath('*.example.com', 'exact'), mkDomain('*.example.com', 'exact', 'trusted')), false);
  expect('domains', 'admin create uppercase host denied', dcreate('admin', domPath('Example.com', 'exact'), mkDomain('Example.com', 'exact', 'trusted')), false);
  expect('domains', 'admin create host with scheme denied', dcreate('admin', domPath('https://example.org', 'exact'), mkDomain('https://example.org', 'exact', 'trusted')), false);
  expect('domains', 'admin create host with slash/path denied', dcreate('admin', domPath('example.org/path', 'exact'), mkDomain('example.org/path', 'exact', 'trusted')), false);
  expect('domains', 'admin create host without dot denied', dcreate('admin', domPath('localhost', 'exact'), mkDomain('localhost', 'exact', 'trusted')), false);
  expect('domains', 'admin create host with consecutive dots denied', dcreate('admin', domPath('a..b.com', 'exact'), mkDomain('a..b.com', 'exact', 'trusted')), false);
  expect('domains', 'admin create docId not matching host__scope denied', dcreate('admin', domPath('example.org', 'exact'), mkDomain('example.org', 'subdomains_only', 'trusted')), false);
  expect('domains', 'admin create bad policy allowed-value denied', dcreate('admin', domPath('example.org', 'exact'), mkDomain('example.org', 'exact', 'allow')), false);
  expect('domains', 'admin create bad scope denied', dcreate('admin', domPath('example.org', 'wildcard'), mkDomain('example.org', 'wildcard', 'trusted')), false);
  expect('domains', 'admin create note > 200 chars denied', dcreate('admin', domPath('example.org', 'exact'), mkDomain('example.org', 'exact', 'trusted', { note: 'x'.repeat(201) })), false);
  expect('domains', 'admin create extra field denied', dcreate('admin', domPath('example.org', 'exact'), mkDomain('example.org', 'exact', 'trusted', { extra: 1 })), false);
  expect('domains', 'admin create deleted=true with deletedAt 0 denied', dcreate('admin', domPath('example.org', 'exact'), mkDomain('example.org', 'exact', 'trusted', { deleted: true })), false);
  expect('domains', 'admin create with spoofed addedBy empty denied', dcreate('admin', domPath('example.org', 'exact'), mkDomain('example.org', 'exact', 'trusted', { addedBy: '' })), false);
  expect('domains', 'subadmin create domain rule denied', dcreate('subadmin', domPath('example.org', 'exact'), mkDomain('example.org', 'exact', 'trusted', { addedBy: 'uid-sub' })), false);
  expect('domains', 'user create domain rule denied', dcreate('user', domPath('example.org', 'exact'), mkDomain('example.org', 'exact', 'trusted', { addedBy: 'uid-user' })), false);
  expect('domains', 'pending create domain rule denied', dcreate('pending', domPath('example.org', 'exact'), mkDomain('example.org', 'exact', 'trusted', { addedBy: 'uid-pending' })), false);
  expect('domains', 'anon create domain rule denied', dcreate('anon', domPath('example.org', 'exact'), mkDomain('example.org', 'exact', 'trusted')), false);
  // update: policy toggle / note / soft delete / restore; identity immutable; non-admin denied
  expect('domains', 'admin toggles policy trusted->blocked allowed', dupdate('admin', domPath('example.com', 'exact'), mkDomain('example.com', 'exact', 'blocked')), true);
  expect('domains', 'admin edits note allowed', dupdate('admin', domPath('example.com', 'exact'), mkDomain('example.com', 'exact', 'trusted', { note: 'verified' })), true);
  expect('domains', 'admin soft-deletes rule allowed', dupdate('admin', domPath('example.com', 'exact'), mkDomain('example.com', 'exact', 'trusted', { deleted: true, deletedAt: NOW2, deletedBy: 'uid-admin' })), true);
  expect('domains', 'admin soft-delete with spoofed deletedBy denied', dupdate('admin', domPath('example.com', 'exact'), mkDomain('example.com', 'exact', 'trusted', { deleted: true, deletedAt: NOW2, deletedBy: 'uid-user' })), false);
  expect('domains', 'admin restore soft-deleted rule allowed', dupdate('admin', domPath('gone.test', 'exact'), mkDomain('gone.test', 'exact', 'trusted', { deleted: false, deletedAt: 0, deletedBy: '' })), true);
  expect('domains', 'admin changing host key denied (identity pinned)', dupdate('admin', domPath('example.com', 'exact'), mkDomain('other.com', 'exact', 'trusted')), false);
  expect('domains', 'admin changing scope key denied (identity pinned)', dupdate('admin', domPath('example.com', 'exact'), mkDomain('example.com', 'subdomains_only', 'trusted')), false);
  expect('domains', 'admin changing addedBy denied (identity pinned)', dupdate('admin', domPath('example.com', 'exact'), mkDomain('example.com', 'exact', 'trusted', { addedBy: 'uid-user' })), false);
  expect('domains', 'admin update bad policy denied', dupdate('admin', domPath('example.com', 'exact'), mkDomain('example.com', 'exact', 'allow')), false);
  expect('domains', 'subadmin update domain rule denied', dupdate('subadmin', domPath('example.com', 'exact'), mkDomain('example.com', 'exact', 'blocked')), false);
  expect('domains', 'user update domain rule denied', dupdate('user', domPath('example.com', 'exact'), mkDomain('example.com', 'exact', 'blocked')), false);
  expect('domains', 'anon update domain rule denied', dupdate('anon', domPath('example.com', 'exact'), mkDomain('example.com', 'exact', 'blocked')), false);
  expect('domains', 'admin hard deletes domain rule allowed', ddel('admin', domPath('example.com', 'exact')), true);
  expect('domains', 'subadmin delete domain rule denied', ddel('subadmin', domPath('example.com', 'exact')), false);
  expect('domains', 'user delete domain rule denied', ddel('user', domPath('example.com', 'exact')), false);
  expect('domains', 'anon delete domain rule denied', ddel('anon', domPath('example.com', 'exact')), false);
  // activity_redirects read/create/update/delete
  expect('redirects', 'owner reads own redirect activity allowed', dget('user', 'users/uid-user/activity_redirects/redir-user-1'), true);
  expect('redirects', 'owner lists own redirect activity allowed', dlist('user', 'users/uid-user/activity_redirects'), true);
  expect('redirects', 'user reads another users redirect activity denied', dget('user', 'users/uid-other/activity_redirects/redir-other-1'), false);
  expect('redirects', 'user lists another users redirect activity denied', dlist('user', 'users/uid-other/activity_redirects'), false);
  expect('redirects', 'subadmin cannot list another users redirect activity (not admin)', dlist('subadmin', 'users/uid-user/activity_redirects'), false);
  expect('redirects', 'admin reads any redirect activity allowed', dget('admin', 'users/uid-user/activity_redirects/redir-user-1'), true);
  expect('redirects', 'admin lists any users redirect activity allowed', dlist('admin', 'users/uid-user/activity_redirects'), true);
  expect('redirects', 'anon reads redirect activity denied', dget('anon', 'users/uid-user/activity_redirects/redir-user-1'), false);
  expect('redirects', 'anon lists redirect activity denied', dlist('anon', 'users/uid-user/activity_redirects'), false);
  expect('redirects', 'owner creates direct (trusted) redirect row allowed', create('user', 'users/uid-user/activity_redirects/r-new-1', mkRedirect(), D0), true);
  expect('redirects', 'owner creates confirmed (unlisted) redirect row allowed', create('user', 'users/uid-user/activity_redirects/r-new-2', mkRedirect({ redirectMode: 'confirmed', trusted: false, policy: 'unlisted', matchedRule: '', host: 'unknown.test', url: 'https://unknown.test/a' }), D0), true);
  expect('redirects', 'owner creates blocked attempt row allowed', create('user', 'users/uid-user/activity_redirects/r-new-3', mkRedirect({ redirectMode: 'blocked', trusted: false, blocked: true, policy: 'blocked', matchedRule: 'example.com__subdomains_only' }), D0), true);
  expect('redirects', 'user creating admin_override row denied', create('user', 'users/uid-user/activity_redirects/r-new-4', mkRedirect({ redirectMode: 'admin_override', trusted: false, blocked: true, policy: 'blocked', matchedRule: 'blocked.test__include_subdomains' }), D0), false);
  expect('redirects', 'subadmin creating admin_override row denied', create('subadmin', 'users/uid-sub/activity_redirects/r-new-5', mkRedirect({ redirectMode: 'admin_override', trusted: false, blocked: true, policy: 'blocked', matchedRule: 'blocked.test__include_subdomains' }), D0), false);
  expect('redirects', 'admin creates admin_override row for self allowed', create('admin', 'users/uid-admin/activity_redirects/r-new-6', mkRedirect({ redirectMode: 'admin_override', trusted: false, blocked: true, policy: 'blocked', matchedRule: 'blocked.test__include_subdomains' }), D0), true);
  expect('redirects', 'admin creates redirect row for another user allowed', create('admin', 'users/uid-other/activity_redirects/r-new-7', mkRedirect(), D0), true);
  expect('redirects', 'user creates redirect row for someone else denied', create('user', 'users/uid-other/activity_redirects/r-new-8', mkRedirect(), D0), false);
  expect('redirects', 'anon creates redirect row denied', create('anon', 'users/uid-user/activity_redirects/r-new-9', mkRedirect(), D0), false);
  expect('redirects', 'bad redirectMode denied', create('user', 'users/uid-user/activity_redirects/r-bad-1', mkRedirect({ redirectMode: 'auto' }), D0), false);
  expect('redirects', 'direct mode with trusted=false denied (consistency)', create('user', 'users/uid-user/activity_redirects/r-bad-2', mkRedirect({ trusted: false }), D0), false);
  expect('redirects', 'confirmed mode claiming policy trusted denied', create('user', 'users/uid-user/activity_redirects/r-bad-3', mkRedirect({ redirectMode: 'confirmed', trusted: false, policy: 'trusted' }), D0), false);
  expect('redirects', 'blocked mode without blocked=true denied', create('user', 'users/uid-user/activity_redirects/r-bad-4', mkRedirect({ redirectMode: 'blocked', trusted: false, blocked: false, policy: 'blocked' }), D0), false);
  expect('redirects', 'blocked mode without matchedRule denied', create('user', 'users/uid-user/activity_redirects/r-bad-5', mkRedirect({ redirectMode: 'blocked', trusted: false, blocked: true, policy: 'blocked', matchedRule: '' }), D0), false);
  expect('redirects', 'javascript: url denied (scheme bypass blocked)', create('user', 'users/uid-user/activity_redirects/r-bad-6', mkRedirect({ url: 'javascript:alert(1)' }), D0), false);
  expect('redirects', 'wildcard host denied', create('user', 'users/uid-user/activity_redirects/r-bad-7', mkRedirect({ host: '*.example.com' }), D0), false);
  expect('redirects', 'extra field denied', create('user', 'users/uid-user/activity_redirects/r-bad-8', mkRedirect({ extra: true }), D0), false);
  expect('redirects', 'missing field denied', create('user', 'users/uid-user/activity_redirects/r-bad-9', (() => { const r = mkRedirect(); delete r.linkKind; return r; })(), D0), false);
  expect('redirects', 'too-old redirectedAt denied', create('user', 'users/uid-user/activity_redirects/r-bad-10', mkRedirect({ redirectedAt: NOW2 - 700000 }), D0), false);
  expect('redirects', 'bad linkKind denied', create('user', 'users/uid-user/activity_redirects/r-bad-11', mkRedirect({ linkKind: 'banner' }), D0), false);
  expect('redirects', 'user cannot soft-delete own redirect row', update('user', 'users/uid-user/activity_redirects/redir-user-1', edit(D0['users/uid-user/activity_redirects/redir-user-1'], { deleted: true, deletedAt: NOW2, deletedBy: 'uid-user' }), D0), false);
  expect('redirects', 'user cannot hard-delete own redirect row', del('user', 'users/uid-user/activity_redirects/redir-user-1', D0), false);
  expect('redirects', 'subadmin cannot soft-delete redirect row', update('subadmin', 'users/uid-user/activity_redirects/redir-user-1', edit(D0['users/uid-user/activity_redirects/redir-user-1'], { deleted: true, deletedAt: NOW2, deletedBy: 'uid-sub' }), D0), false);
  expect('redirects', 'admin soft-deletes redirect row allowed', update('admin', 'users/uid-user/activity_redirects/redir-user-1', edit(D0['users/uid-user/activity_redirects/redir-user-1'], { deleted: true, deletedAt: NOW2, deletedBy: 'uid-admin' }), D0), true);
  const redirDel = edit(D0['users/uid-user/activity_redirects/redir-user-1'], { deleted: true, deletedAt: NOW2, deletedBy: 'uid-admin' });
  const redirDocs = Object.assign(clone(D0), { 'users/uid-user/activity_redirects/redir-user-1': redirDel });
  expect('redirects', 'admin restores redirect row allowed', update('admin', 'users/uid-user/activity_redirects/redir-user-1', edit(redirDel, { deleted: false, deletedAt: 0, deletedBy: '' }), redirDocs), true);
  expect('redirects', 'admin redirect soft-delete with extra field change denied', update('admin', 'users/uid-user/activity_redirects/redir-user-1', edit(redirDel, { redirectMode: 'confirmed' }), redirDocs), false);
  expect('redirects', 'admin hard-deletes redirect row allowed', del('admin', 'users/uid-user/activity_redirects/redir-user-1', D0), true);
  expect('redirects', 'subadmin hard-delete redirect row denied', del('subadmin', 'users/uid-user/activity_redirects/redir-user-1', D0), false);
  // logs grammar: link.redirect & link.redirect_blocked accepted, unknown prefixes still denied
  expect('redirects', 'logged-in user writes link.redirect log allowed', create('user', 'logs/l-link-1', mkLog('uid-user', EMAILS['uid-user'], 'user', 'link.redirect'), D0), true);
  expect('redirects', 'logged-in user writes link.redirect_blocked log allowed', create('user', 'logs/l-link-2', mkLog('uid-user', EMAILS['uid-user'], 'user', 'link.redirect_blocked'), D0), true);
  expect('redirects', 'unknown log action prefix still denied', create('user', 'logs/l-link-3', mkLog('uid-user', EMAILS['uid-user'], 'user', 'evil.doSomething'), D0), false);
  expect('redirects', 'admin writes admin.domain_add log allowed', create('admin', 'logs/l-link-4', mkLog('uid-admin', EMAILS['uid-admin'], 'admin', 'admin.domain_add'), D0), true);
}

/* ═══════════════════════════════════════════════════════════════════════
   2027-01-03 audit fixes: stale-grade staff updates (§5.1), role-scoped audit-log
   actions (§5.2), quota slot binding (§5.3), subadmin grade bound (§5.4),
   shareVisit authenticity (§5.5), deleted-post share gate (§5.6), staff quota cap (§5.7)
   ═══════════════════════════════════════════════════════════════════════ */
function runAuditFixRegressionSimulation(fsEngine) {
  setGroup('fs:audit_fixes');
  const NOWF = Date.now();
  const BASE = buildFsSeed().docs;
  const edit = (obj, patch) => Object.assign({}, clone(obj), patch);
  const D = clone(BASE);
  // Staff promoted through the Console keep the grade 1 written at signup (the app never rewrites it).
  D['users/uid-admin'] = edit(D['users/uid-admin'], { grade: 1 });
  D['users/uid-admin2'] = edit(D['users/uid-admin2'], { grade: 1, status: 'pending', approvedBy: '', approvedAt: 0 });
  D['users/uid-sub'] = edit(D['users/uid-sub'], { grade: 1 });
  const AUTH = {
    anon: null,
    user: { uid: 'uid-user', token: { email: EMAILS['uid-user'] } },
    other: { uid: 'uid-other', token: { email: EMAILS['uid-other'] } },
    pending: { uid: 'uid-pending', token: { email: EMAILS['uid-pending'] } },
    subadmin: { uid: 'uid-sub', token: { email: EMAILS['uid-sub'] } },
    admin: { uid: 'uid-admin', token: { email: EMAILS['uid-admin'] } },
    admin2: { uid: 'uid-admin2', token: { email: EMAILS['uid-admin2'] } },
  };
  const ctx = (roleKey, docsOverride) => ({ auth: AUTH[roleKey], now: NOWF, docs: docsOverride || D });
  const get = (roleKey, p, docs) => fsEngine.checkGet(p, ctx(roleKey, docs)).allowed;
  const create = (roleKey, p, data, docs) => fsEngine.checkCreate(p, data, ctx(roleKey, docs)).allowed;
  const update = (roleKey, p, after, docs) => { const d = docs || D; return fsEngine.checkUpdate(p, d[p], after, ctx(roleKey, d)).allowed; };
  const del = (roleKey, p, docs) => { const d = docs || D; return fsEngine.checkDelete(p, d[p], ctx(roleKey, d)).allowed; };
  function expect(roleKey, name, actual, expected) {
    check('[' + roleKey + '] ' + name, actual === expected, 'expected ' + expected + ' got ' + actual);
  }
  const mkLog = (uid, email, role, action, extra) => Object.assign({
    actorUid: uid, actorEmail: email, actorRole: role, action: action,
    targetType: 'post', targetId: 'p1', meta: '{}', userAgent: 'Mozilla/5.0 Test',
    cookieId: 'cookie-abc-12345', createdAt: NOWF,
  }, extra || {});
  const mkVisit = (visitorUid, extra) => Object.assign({
    shareId: 'sh_active_0001', postId: 'p1', creatorUid: 'uid-user', visitorUid: visitorUid,
    cookieId: 'cookie-abc-12345', visitedAt: NOWF, userAgent: 'Mozilla/5.0 Test', referrer: '',
  }, extra || {});
  const mkPost = (authorUid, extra) => edit(BASE['posts/p1'], Object.assign({
    authorUid: authorUid, authorName: 'Tester', viewCount: 0, copyCount: 0, createdAt: NOWF, updatedAt: NOWF,
  }, extra || {}));

  /* ── §5.1 stale stored grade on staff docs (Console promotion of a signed-up account) ── */
  const adminStale = D['users/uid-admin'];
  const adminPending = edit(adminStale, { status: 'pending', approvedBy: '', approvedAt: 0 });
  expect('admin', 'stale-grade (1) admin self-approve own pending account ALLOWED', update('admin', 'users/uid-admin', edit(adminPending, { status: 'approved', approvedBy: 'uid-admin', approvedAt: NOWF }), edit(D, { 'users/uid-admin': adminPending })), true);
  expect('admin', 'stale-grade admin self profile lang/lastSeen update ALLOWED', update('admin', 'users/uid-admin', edit(adminStale, { lang: 'ko', lastSeenAt: NOWF, lastUserAgent: 'UA New' })), true);
  expect('admin', 'stale-grade admin self displayName update ALLOWED', update('admin', 'users/uid-admin', edit(adminStale, { displayName: 'Head Admin' })), true);
  expect('admin', 'stale-grade admin edits another admin row (displayName) ALLOWED', update('admin', 'users/uid-admin2', edit(D['users/uid-admin2'], { displayName: 'Admin Two X' })), true);
  expect('admin', 'stale-grade admin edits subadmin row (displayName/restrictions) ALLOWED', update('admin', 'users/uid-sub', edit(D['users/uid-sub'], { displayName: 'Sub Renamed', restrictions: edit(D['users/uid-sub'].restrictions, { canCreate: false }) })), true);
  expect('admin', 'stale-grade admin sets subadmin legacy grade 1 -> role grade 9 ALLOWED', update('admin', 'users/uid-sub', edit(D['users/uid-sub'], { grade: 9 })), true);
  expect('admin', 'stale-grade admin sets admin legacy grade 1 -> role grade 10 ALLOWED', update('admin', 'users/uid-admin2', edit(D['users/uid-admin2'], { grade: 10 })), true);
  expect('admin', 'stale-grade admin removes subadmin grade (null-equivalent absent) — grade key drop not allowed by keys schema (control: keep 9)', update('admin', 'users/uid-sub', edit(D['users/uid-sub'], { grade: 9, lang: 'ko' })), true);
  expect('admin', 'stale-grade subadmin self lang update ALLOWED', update('subadmin', 'users/uid-sub', edit(D['users/uid-sub'], { lang: 'ko' })), true);
  expect('admin', 'stale-grade subadmin self lastSeen update ALLOWED', update('subadmin', 'users/uid-sub', edit(D['users/uid-sub'], { lastSeenAt: NOWF, lastUserAgent: 'UA' })), true);
  expect('admin', 'stale-grade subadmin approves pending plain user ALLOWED', update('subadmin', 'users/uid-pending', edit(D['users/uid-pending'], { status: 'approved', approvedBy: 'uid-sub', approvedAt: NOWF })), true);
  expect('admin', 'stale-grade admin DENIED setting subadmin grade to arbitrary 3', update('admin', 'users/uid-sub', edit(D['users/uid-sub'], { grade: 3 })), false);
  expect('admin', 'stale-grade admin DENIED setting subadmin grade to arbitrary 8', update('admin', 'users/uid-sub', edit(D['users/uid-sub'], { grade: 8 })), false);
  expect('admin', 'stale-grade admin DENIED setting subadmin grade to admin grade 10', update('admin', 'users/uid-sub', edit(D['users/uid-sub'], { grade: 10 })), false);
  expect('admin', 'stale-grade admin DENIED setting admin grade to subadmin 9', update('admin', 'users/uid-admin2', edit(D['users/uid-admin2'], { grade: 9 })), false);
  expect('admin', 'stale-grade admin DENIED setting own admin grade to arbitrary 3', update('admin', 'users/uid-admin', edit(adminStale, { grade: 3 })), false);
  expect('subadmin', 'stale-grade subadmin DENIED self-escalating own grade 1 -> 10', update('subadmin', 'users/uid-sub', edit(D['users/uid-sub'], { grade: 10 })), false);
  expect('subadmin', 'stale-grade subadmin DENIED self-escalating own grade 1 -> 9 with status change', update('subadmin', 'users/uid-sub', edit(D['users/uid-sub'], { grade: 9, lang: 'ko' })), false);
  expect('user', 'regular user still DENIED grade escalation (own 1 -> 8)', update('user', 'users/uid-user', edit(D['users/uid-user'], { grade: 8 })), false);
  expect('admin', 'admin still DENIED setting a regular user grade 9 / 10', update('admin', 'users/uid-g2', edit(D['users/uid-g2'], { grade: 9 })) || update('admin', 'users/uid-g2', edit(D['users/uid-g2'], { grade: 10 })), false);

  /* ── §5.2 role-scoped audit-log action prefixes ── */
  expect('user', 'DENIED forging admin.site_control_update log as plain user', create('user', 'logs/l-fx-1', mkLog('uid-user', EMAILS['uid-user'], 'user', 'admin.site_control_update')), false);
  expect('user', 'DENIED forging admin.user_approve log as plain user', create('user', 'logs/l-fx-2', mkLog('uid-user', EMAILS['uid-user'], 'user', 'admin.user_approve')), false);
  expect('user', 'DENIED forging admin.lockdown log as plain user', create('user', 'logs/l-fx-3', mkLog('uid-user', EMAILS['uid-user'], 'user', 'admin.lockdown')), false);
  expect('user', 'DENIED forging arbitrary security.* event as plain user', create('user', 'logs/l-fx-4', mkLog('uid-user', EMAILS['uid-user'], 'user', 'security.site_unlocked')), false);
  expect('user', 'DENIED forging security.admin_compromise event as plain user', create('user', 'logs/l-fx-5', mkLog('uid-user', EMAILS['uid-user'], 'user', 'security.admin_compromise')), false);
  expect('user', 'ALLOWED legit security.share_blocked log', create('user', 'logs/l-fx-6', mkLog('uid-user', EMAILS['uid-user'], 'user', 'security.share_blocked')), true);
  expect('user', 'ALLOWED legit security.share_quota_exceeded log', create('user', 'logs/l-fx-7', mkLog('uid-user', EMAILS['uid-user'], 'user', 'security.share_quota_exceeded')), true);
  expect('user', 'ALLOWED legit security.share_create_denied log', create('user', 'logs/l-fx-8', mkLog('uid-user', EMAILS['uid-user'], 'user', 'security.share_create_denied')), true);
  expect('user', 'ALLOWED legit security.external_link_opened log', create('user', 'logs/l-fx-9', mkLog('uid-user', EMAILS['uid-user'], 'user', 'security.external_link_opened')), true);
  expect('user', 'ALLOWED legit security.password_changed log', create('user', 'logs/l-fx-10', mkLog('uid-user', EMAILS['uid-user'], 'user', 'security.password_changed')), true);
  expect('user', 'ALLOWED legit post.create log', create('user', 'logs/l-fx-11', mkLog('uid-user', EMAILS['uid-user'], 'user', 'post.create')), true);
  expect('user', 'ALLOWED legit share.create log', create('user', 'logs/l-fx-12', mkLog('uid-user', EMAILS['uid-user'], 'user', 'share.create')), true);
  expect('user', 'ALLOWED legit auth.signin log', create('user', 'logs/l-fx-13', mkLog('uid-user', EMAILS['uid-user'], 'user', 'auth.signin')), true);
  expect('user', 'ALLOWED legit code.copy log', create('user', 'logs/l-fx-14', mkLog('uid-user', EMAILS['uid-user'], 'user', 'code.copy')), true);
  expect('user', 'ALLOWED legit link.redirect_blocked log', create('user', 'logs/l-fx-15', mkLog('uid-user', EMAILS['uid-user'], 'user', 'link.redirect_blocked')), true);
  expect('pending', 'ALLOWED pending account auth.signin log', create('pending', 'logs/l-fx-16', mkLog('uid-pending', EMAILS['uid-pending'], 'user', 'auth.signin')), true);
  expect('pending', 'DENIED pending account admin.* log', create('pending', 'logs/l-fx-17', mkLog('uid-pending', EMAILS['uid-pending'], 'user', 'admin.user_approve')), false);
  expect('subadmin', 'ALLOWED subadmin admin.user_approve log', create('subadmin', 'logs/l-fx-18', mkLog('uid-sub', EMAILS['uid-sub'], 'subadmin', 'admin.user_approve')), true);
  expect('subadmin', 'ALLOWED subadmin admin.user_reject log', create('subadmin', 'logs/l-fx-19', mkLog('uid-sub', EMAILS['uid-sub'], 'subadmin', 'admin.user_reject')), true);
  expect('subadmin', 'ALLOWED subadmin admin.user_pending log', create('subadmin', 'logs/l-fx-20', mkLog('uid-sub', EMAILS['uid-sub'], 'subadmin', 'admin.user_pending')), true);
  expect('subadmin', 'ALLOWED subadmin admin.post_soft_delete log', create('subadmin', 'logs/l-fx-21', mkLog('uid-sub', EMAILS['uid-sub'], 'subadmin', 'admin.post_soft_delete')), true);
  expect('subadmin', 'ALLOWED subadmin admin.post_restore log', create('subadmin', 'logs/l-fx-22', mkLog('uid-sub', EMAILS['uid-sub'], 'subadmin', 'admin.post_restore')), true);
  expect('subadmin', 'DENIED subadmin admin.site_control_update log', create('subadmin', 'logs/l-fx-23', mkLog('uid-sub', EMAILS['uid-sub'], 'subadmin', 'admin.site_control_update')), false);
  expect('subadmin', 'DENIED subadmin admin.bulk_user_approve log', create('subadmin', 'logs/l-fx-24', mkLog('uid-sub', EMAILS['uid-sub'], 'subadmin', 'admin.bulk_user_approve')), false);
  expect('subadmin', 'ALLOWED subadmin security.* log (staff keeps security prefix; only admin.* is narrowed)', create('subadmin', 'logs/l-fx-25', mkLog('uid-sub', EMAILS['uid-sub'], 'subadmin', 'security.site_unlocked')), true);
  expect('subadmin', 'DENIED subadmin admin.optimization_save log (admin-only action)', create('subadmin', 'logs/l-fx-25b', mkLog('uid-sub', EMAILS['uid-sub'], 'subadmin', 'admin.optimization_save')), false);
  expect('subadmin', 'ALLOWED subadmin share.create log (uses the app too)', create('subadmin', 'logs/l-fx-26', mkLog('uid-sub', EMAILS['uid-sub'], 'subadmin', 'share.create')), true);
  expect('admin', 'ALLOWED admin admin.site_control_update log', create('admin', 'logs/l-fx-27', mkLog('uid-admin', EMAILS['uid-admin'], 'admin', 'admin.site_control_update')), true);
  expect('admin', 'ALLOWED admin admin.optimization_force_start log', create('admin', 'logs/l-fx-28', mkLog('uid-admin', EMAILS['uid-admin'], 'admin', 'admin.optimization_force_start')), true);
  expect('admin', 'ALLOWED admin security.* log', create('admin', 'logs/l-fx-29', mkLog('uid-admin', EMAILS['uid-admin'], 'admin', 'security.admin_audit')), true);
  expect('user', 'DENIED unknown prefix still rejected', create('user', 'logs/l-fx-30', mkLog('uid-user', EMAILS['uid-user'], 'user', 'evil.doSomething')), false);

  /* ── §5.4 admin still unrestricted on grade-10 posts; subadmin grade bound covered in fs:subadmin ── */
  const g10Docs = edit(D, { 'posts/g10-fix': mkPost('uid-admin', { minGrade: 10 }) });
  expect('admin', 'admin still soft-deletes a minGrade-10 post (unrestricted)', update('admin', 'posts/g10-fix', edit(g10Docs['posts/g10-fix'], { deleted: true, deletedAt: NOWF, deletedBy: 'uid-admin', updatedAt: NOWF }), g10Docs), true);
  expect('subadmin', 'subadmin DENIED soft-deleting a minGrade-10 post (grade bound)', update('subadmin', 'posts/g10-fix', edit(g10Docs['posts/g10-fix'], { deleted: true, deletedAt: NOWF, deletedBy: 'uid-sub', updatedAt: NOWF }), g10Docs), false);
  expect('subadmin', 'subadmin ALLOWED soft-deleting a minGrade-9 post', update('subadmin', 'posts/g9-fix', edit(edit(D, { 'posts/g9-fix': mkPost('uid-admin', { minGrade: 9 }) })['posts/g9-fix'], { deleted: true, deletedAt: NOWF, deletedBy: 'uid-sub', updatedAt: NOWF }), edit(D, { 'posts/g9-fix': mkPost('uid-admin', { minGrade: 9 }) })), true);

  /* ── §5.5 shareVisit authenticity ── */
  expect('anon', 'anon shareVisit on a live matching link ALLOWED', create('anon', 'shareVisits/v-fx-a1', mkVisit('')), true);
  expect('anon', 'anon shareVisit for a non-existent share id DENIED', create('anon', 'shareVisits/v-fx-a2', mkVisit('', { shareId: 'sh_no_such_0001' })), false);
  expect('anon', 'anon shareVisit with mismatched postId DENIED', create('anon', 'shareVisits/v-fx-a3', mkVisit('', { postId: 'p3-other' })), false);
  expect('anon', 'anon shareVisit with mismatched creatorUid DENIED', create('anon', 'shareVisits/v-fx-a4', mkVisit('', { creatorUid: 'uid-other' })), false);
  expect('anon', 'anon shareVisit for soft-deleted link DENIED', create('anon', 'shareVisits/v-fx-a5', mkVisit('', { shareId: 'sh_deleted_0002' })), false);
  expect('user', 'user shareVisit for a spoofed shareId DENIED', create('user', 'shareVisits/v-fx-u1', mkVisit('uid-user', { shareId: 'sh_spoofed_9999' })), false);
  expect('user', 'user shareVisit matching a live link ALLOWED', create('user', 'shareVisits/v-fx-u2', mkVisit('uid-user')), true);
  expect('admin', 'admin shareVisit bypasses authenticity during lockdown', create('admin', 'shareVisits/v-fx-adm', mkVisit('uid-admin', { shareId: 'sh_whatever_1' }), edit(D, { 'siteControl/state': { readOnly: false, lockdown: true, autoApproveSignup: false, dailyShareLimit: 3, maintenanceMessage: '', updatedAt: NOWF, updatedBy: 'uid-admin' } })), true);
}

/* ═══════════════════════════════════════════════════════════════════════
   PART 3. 10-tier grades + post visibility + grade names + bulk ops (#17510/#17523/#17537/#17597)
   ═══════════════════════════════════════════════════════════════════════ */
function runGradeMatrixSimulation(fsEngine) {
  const NOWG = Date.now();
  const BASE = buildFsSeed().docs;
  const mk = (extra) => Object.assign(clone(BASE['posts/p1']), { authorUid: 'uid-admin', authorName: 'Admin', viewCount: 0, copyCount: 0, createdAt: T0, updatedAt: T0, minGrade: 1 }, extra || {});
  const D = clone(BASE);
  D['posts/g1'] = mk({ minGrade: 1 });
  D['posts/g3'] = mk({ minGrade: 3 });
  D['posts/g5'] = mk({ minGrade: 5 });
  D['posts/g8'] = mk({ minGrade: 8 });
  D['posts/g9'] = mk({ minGrade: 9 });
  D['posts/g10'] = mk({ minGrade: 10 });
  D['posts/g5-del'] = mk({ minGrade: 5, deleted: true, deletedAt: T0, deletedBy: 'uid-admin' });
  D['posts/g-legacy'] = mk({}); delete D['posts/g-legacy'].minGrade; // legacy doc without minGrade
  D['posts/auth-g3'] = mk({ authorUid: 'uid-g3', authorName: 'G3 Kid', minGrade: 3 });
  D['posts/auth-g5'] = mk({ authorUid: 'uid-g5', authorName: 'G5 Kid', minGrade: 5 });
  D['posts/auth-user'] = mk({ authorUid: 'uid-user', authorName: 'User Kid', minGrade: 1 });
  ['uid-g2', 'uid-g3', 'uid-g5', 'uid-g8', 'uid-user'].forEach((u) => { D['shareQuota/' + u] = { dayStart: KST_DAY_START, quotaDate: KST_TODAY, count: 1, lastShareId: 'sh_' + u.replace('-', '_') + '_slot' }; });
  const gQuota = (uid, lastShareId, count, extraDocs) => { const dd = edit(D, extraDocs || {}); dd['shareQuota/' + uid] = { dayStart: KST_DAY_START, quotaDate: KST_TODAY, count: count === undefined ? 1 : count, lastShareId: lastShareId }; return dd; };

  const AUTH = {
    anon: null,
    pending: { uid: 'uid-pending', token: { email: EMAILS['uid-pending'] } },
    user: { uid: 'uid-user', token: { email: EMAILS['uid-user'] } },
    banned: { uid: 'uid-banned', token: { email: EMAILS['uid-banned'] } },
    subadmin: { uid: 'uid-sub', token: { email: EMAILS['uid-sub'] } },
    subadmin2: { uid: 'uid-sub2', token: { email: EMAILS['uid-sub2'] } },
    admin: { uid: 'uid-admin', token: { email: EMAILS['uid-admin'] } },
    admin2: { uid: 'uid-admin2', token: { email: EMAILS['uid-admin2'] } },
    g2: { uid: 'uid-g2', token: { email: EMAILS['uid-g2'] } },
    g3: { uid: 'uid-g3', token: { email: EMAILS['uid-g3'] } },
    g5: { uid: 'uid-g5', token: { email: EMAILS['uid-g5'] } },
    g8: { uid: 'uid-g8', token: { email: EMAILS['uid-g8'] } },
  };
  const ctx = (roleKey, docsOverride, now) => ({ auth: AUTH[roleKey], now: now || NOWG, docs: docsOverride || D });
  const get = (roleKey, p, docs) => fsEngine.checkGet(p, ctx(roleKey, docs)).allowed;
  const list = (roleKey, colPath, docs) => {
    const d = docs || D;
    const prefix = colPath + '/';
    const keys = Object.keys(d).filter((p) => p.indexOf(prefix) === 0 && p.slice(prefix.length).indexOf('/') < 0);
    const arr = keys.map((p) => ({ __id: p.split('/').pop(), data: d[p] }));
    return fsEngine.checkList(colPath, arr, ctx(roleKey, d)).allowed;
  };
  const create = (roleKey, p, data, docs) => fsEngine.checkCreate(p, data, ctx(roleKey, docs)).allowed;
  const update = (roleKey, p, after, docs) => { const d = docs || D; return fsEngine.checkUpdate(p, d[p], after, ctx(roleKey, d)).allowed; };
  const del = (roleKey, p, docs) => { const d = docs || D; return fsEngine.checkDelete(p, d[p], ctx(roleKey, d)).allowed; };
  function expect(roleKey, name, actual, expected) {
    check('[' + roleKey + '] ' + name, actual === expected, 'expected ' + expected + ' got ' + actual);
  }
  const edit = (obj, patch) => Object.assign({}, clone(obj), patch);
  const G = D;
  const rules = () => G['siteControl/state'].updatedBy;
  void rules;
  const mkControl = (extra) => Object.assign({ readOnly: false, lockdown: false, autoApproveSignup: false, dailyShareLimit: 3, maintenanceMessage: '', updatedAt: NOWG, updatedBy: 'uid-admin' }, extra || {});
  const gnames = (uid, extra) => {
    const names = {};
    ['1', '2', '3', '4', '5', '6', '7', '8', '9', '10'].forEach((k) => { names[k] = { en: 'Level ' + k, ko: '레벨 ' + k }; });
    return Object.assign({ names: names, updatedAt: NOWG, updatedBy: uid || 'uid-admin' }, extra || {});
  };
  const gnEdit = (fn) => { const g = gnames('uid-admin', { updatedAt: NOWG + 1 }); fn(g); return g; };

  const mkPost = (authorUid, extra) => edit(G['posts/g1'], Object.assign({ authorUid: authorUid, authorName: 'Tester', viewCount: 0, copyCount: 0, createdAt: NOWG, updatedAt: NOWG, minGrade: 1 }, extra || {}));
  const mkLink = (creatorUid, extra) => Object.assign({ creatorUid: creatorUid, postId: 'g1', createdAt: NOWG, deleted: false, deletedAt: 0, deletedBy: '', clickCount: 0, quotaDate: KST_TODAY }, extra || {});
  const mkViewLog = (extra) => Object.assign({ postId: 'g1', postTitle: 'Title', shareId: '', viewedAt: NOWG, userAgent: 'Mozilla/5.0 Test', cookieId: 'cookie-abc-12345' }, extra || {});
  const mkCodeLog = (extra) => Object.assign({ postId: 'g1', postTitle: 'Title', code: 'bcdedit /enum', shell: 'cmd', recoveryOption: 'none', recoveryCode: '', copiedAt: NOWG, userAgent: 'Mozilla/5.0 Test', cookieId: 'cookie-abc-12345' }, extra || {});
  const gradeUser = (uid, grade, patch) => edit(D['users/' + uid], Object.assign({ grade: grade }, patch || {}));

  /* ── A. grade model: role-fixed 10/9, regular 1..8, only admin writes ── */
  setGroup('fs:grades:model');
  // admin sets regular user grade 1..8
  expect('admin', 'admin sets regular user grade 3', update('admin', 'users/uid-g2', gradeUser('uid-g2', 3)), true);
  expect('admin', 'admin sets regular user grade 8', update('admin', 'users/uid-g2', gradeUser('uid-g2', 8)), true);
  expect('admin', 'admin sets regular user grade 1', update('admin', 'users/uid-g2', gradeUser('uid-g2', 1)), true);
  expect('admin', 'admin sets regular user grade 9 DENIED', update('admin', 'users/uid-g2', gradeUser('uid-g2', 9)), false);
  expect('admin', 'admin sets regular user grade 10 DENIED', update('admin', 'users/uid-g2', gradeUser('uid-g2', 10)), false);
  expect('admin', 'admin sets regular user grade 0 DENIED', update('admin', 'users/uid-g2', gradeUser('uid-g2', 0)), false);
  expect('admin', 'admin sets regular user grade 11 DENIED', update('admin', 'users/uid-g2', gradeUser('uid-g2', 11)), false);
  expect('admin', 'admin sets regular user grade 1.5 (non-int) DENIED', update('admin', 'users/uid-g2', gradeUser('uid-g2', 1.5)), false);
  expect('admin', 'admin sets regular user grade "3" (string) DENIED', update('admin', 'users/uid-g2', gradeUser('uid-g2', '3')), false);
  expect('admin', 'admin sets regular user grade 4 + displayName in one write allowed', update('admin', 'users/uid-g2', edit(gradeUser('uid-g2', 4), { displayName: 'G2 Pro' })), true);
  expect('admin', 'admin sets grade on legacy user doc lacking grade (uid-pending) allowed', update('admin', 'users/uid-pending', edit(D['users/uid-pending'], { grade: 4 })), true);
  expect('admin', 'admin edits regular user displayName leaving grade unchanged allowed', update('admin', 'users/uid-g2', edit(D['users/uid-g2'], { displayName: 'Renamed Kid' })), true);
  expect('admin', 'admin create user doc with grade 5 allowed (admin full power)', create('admin', 'users/uid-newbyadmin', edit(D['users/uid-user'], { email: 'newbyadmin@wm.test', grade: 5 })), true);
  // staff grades fixed 10 / 9
  expect('admin', 'admin cannot change another admin grade 10 -> 3 DENIED', update('admin', 'users/uid-admin2', edit(D['users/uid-admin2'], { grade: 3 })), false);
  expect('admin', 'admin cannot change own admin grade 10 -> 3 DENIED', update('admin', 'users/uid-admin', edit(D['users/uid-admin'], { grade: 3 })), false);
  expect('admin', 'admin cannot set admin target grade 9 DENIED', update('admin', 'users/uid-other-admin', edit(D['users/uid-other-admin'], { grade: 9 })), false);
  expect('admin', 'admin editing admin displayName while keeping grade 10 allowed', update('admin', 'users/uid-admin2', edit(D['users/uid-admin2'], { displayName: 'Admin Two X' })), true);
  expect('admin', 'admin cannot change subadmin grade 9 -> 3 DENIED', update('admin', 'users/uid-sub', edit(D['users/uid-sub'], { grade: 3 })), false);
  expect('admin', 'admin cannot change subadmin grade 9 -> 10 DENIED', update('admin', 'users/uid-sub', edit(D['users/uid-sub'], { grade: 10 })), false);
  expect('admin', 'admin sets subadmin grade to its fixed 9 allowed (no-op)', update('admin', 'users/uid-sub', edit(D['users/uid-sub'], { grade: 9 })), true);
  expect('admin', 'admin sets subadmin grade 9 + displayName allowed', update('admin', 'users/uid-sub', edit(D['users/uid-sub'], { grade: 9, displayName: 'Sub Kid Pro' })), true);
  // subadmin can NEVER write grade (#17597: only admin changes grades)
  expect('subadmin', 'subadmin sets regular user grade 3 DENIED (only admin changes grades)', update('subadmin', 'users/uid-g2', edit(D['users/uid-g2'], { grade: 3 })), false);
  expect('subadmin', 'subadmin sets regular user grade + approve in one write DENIED', update('subadmin', 'users/uid-pending', edit(D['users/uid-pending'], { status: 'approved', approvedBy: 'uid-sub', approvedAt: NOWG, grade: 5 })), false);
  expect('subadmin', 'subadmin sets own subadmin grade 3 DENIED', update('subadmin', 'users/uid-sub', edit(D['users/uid-sub'], { grade: 3 })), false);
  expect('subadmin', 'subadmin approve regular user without touching grade still allowed', update('subadmin', 'users/uid-pending', edit(D['users/uid-pending'], { status: 'approved', approvedBy: 'uid-sub', approvedAt: NOWG })), true);
  expect('subadmin', 'subadmin sets regular user grade 9 DENIED', update('subadmin', 'users/uid-g2', edit(D['users/uid-g2'], { grade: 9 })), false);
  // regular user can never change their own grade
  expect('g2', 'user changes own grade 2 -> 8 DENIED', update('g2', 'users/uid-g2', edit(D['users/uid-g2'], { grade: 8 })), false);
  expect('g2', 'user changes own grade together with lang DENIED', update('g2', 'users/uid-g2', edit(D['users/uid-g2'], { grade: 8, lang: 'ko' })), false);
  expect('user', 'user (grade 1) changes own grade -> 8 DENIED', update('user', 'users/uid-user', edit(D['users/uid-user'], { grade: 8 })), false);
  expect('user', 'user sets someone else grade DENIED', update('user', 'users/uid-other', edit(D['users/uid-other'], { grade: 8 })), false);
  expect('g2', 'user own lang update still allowed (grade untouched)', update('g2', 'users/uid-g2', edit(D['users/uid-g2'], { lang: 'ko' })), true);
  expect('user', 'legacy user (no grade field) self lang update allowed', update('user', 'users/uid-user', edit((() => { const u = clone(D['users/uid-user']); delete u.grade; return u; })(), { lang: 'ko' }), Object.assign(clone(D), { 'users/uid-user': (() => { const u = clone(D['users/uid-user']); delete u.grade; return u; })() })), true);
  expect('pending', 'pending user cannot set own grade on signup-style update DENIED', update('pending', 'users/uid-pending', edit(D['users/uid-pending'], { grade: 8 })), false);
  // signup create forces grade 1
  const signupAuth = { uid: 'uid-fresh', token: { email: 'fresh@wm.test' } };
  const signupUser = (patch) => edit({
    email: 'fresh@wm.test', displayName: 'Fresh Kid', status: 'pending', lang: 'ko',
    restrictions: { canCreate: true, canShare: true, canEditOwn: true, banned: false, timeoutUntil: 0 },
    createdAt: NOWG, lastSeenAt: NOWG, lastUserAgent: 'Mozilla/5.0 Test', approvedBy: '', approvedAt: 0, grade: 1,
  }, patch || {});
  const signupCreate = (patch, docs) => fsEngine.checkCreate('users/uid-fresh', signupUser(patch), { auth: signupAuth, now: NOWG, docs: docs || D }).allowed;
  expect('user', 'signup create with grade 1 allowed', signupCreate(), true);
  expect('user', 'signup create with grade 3 DENIED', signupCreate({ grade: 3 }), false);
  expect('user', 'signup create with grade 8 DENIED', signupCreate({ grade: 8 }), false);
  expect('user', 'signup create with grade 9 DENIED', signupCreate({ grade: 9 }), false);
  expect('user', 'signup create with grade 10 DENIED', signupCreate({ grade: 10 }), false);
  expect('user', 'signup create with grade 0 DENIED', signupCreate({ grade: 0 }), false);
  expect('user', 'signup create with grade "1" (string) DENIED', signupCreate({ grade: '1' }), false);
  expect('user', 'signup create WITHOUT grade field DENIED', (() => { const u = signupUser(); delete u.grade; return fsEngine.checkCreate('users/uid-fresh', u, { auth: signupAuth, now: NOWG, docs: D }).allowed; })(), false);
  expect('user', 'signup create (auto-approved) with grade 1 allowed', signupCreate({ status: 'approved', approvedAt: NOWG }, edit(D, { 'siteControl/state': mkControl({ autoApproveSignup: true }) })), true);

  /* ── B. post visibility read matrix ── */
  setGroup('fs:grades:read');
  const readerGrade = { anon: 1, pending: 1, user: 1, g2: 2, g3: 3, g5: 5, g8: 8, subadmin: 9, admin: 10 };
  const postGrades = { 'posts/g1': 1, 'posts/g3': 3, 'posts/g5': 5, 'posts/g8': 8, 'posts/g9': 9, 'posts/g10': 10 };
  Object.keys(readerGrade).forEach((rk) => {
    Object.keys(postGrades).forEach((pp) => {
      const g = postGrades[pp];
      const rg = readerGrade[rk];
      const allowed = (rk === 'admin') || (rk === 'subadmin' ? rg >= g : rg >= g);
      expect(rk, 'read ' + pp + ' (minGrade ' + g + ') ' + (allowed ? 'allowed' : 'DENIED'), get(rk, pp), allowed);
    });
  });
  expect('g2', 'grade 2 reads legacy post without minGrade (default 1) allowed', get('g2', 'posts/g-legacy'), true);
  expect('anon', 'anon reads legacy post without minGrade (default 1) allowed', get('anon', 'posts/g-legacy'), true);
  expect('g5', 'grade 5 denied reading soft-deleted minGrade-5 post', get('g5', 'posts/g5-del'), false);
  expect('subadmin', 'subadmin reads soft-deleted post (moderation) allowed', get('subadmin', 'posts/g5-del'), true);
  expect('admin', 'admin reads soft-deleted minGrade-10 post allowed', get('admin', 'posts/g10'), true);
  const lockDocs = edit(D, { 'siteControl/state': mkControl({ lockdown: true }) });
  expect('g5', 'grade 5 denied reading minGrade-1 post during lockdown', get('g5', 'posts/g1', lockDocs), false);
  expect('subadmin', 'subadmin reads during lockdown allowed (existing gate)', get('subadmin', 'posts/g9', lockDocs), true);
  expect('admin', 'admin reads minGrade-10 post during lockdown allowed (bypass)', get('admin', 'posts/g10', lockDocs), true);
  // list: all docs visible to the reader passes, any higher-grade doc in the result denies
  const onlyG3 = (() => { const dd = clone(D); ['g1', 'g5', 'g8', 'g9', 'g10', 'g5-del', 'p2-del'].forEach((k) => delete dd['posts/' + k]); delete dd['posts/g-legacy']; ['auth-g5'].forEach((k) => delete dd['posts/' + k]); return dd; })();
  expect('g3', 'grade 3 lists only minGrade <= 3 posts allowed', list('g3', 'posts', onlyG3), true);
  expect('g3', 'grade 3 list including a minGrade-5 post DENIED', list('g3', 'posts', D), false);
  expect('g2', 'grade 2 list including minGrade-3 post DENIED', list('g2', 'posts', onlyG3), false);
  expect('subadmin', 'subadmin list including minGrade-9 post (no minGrade-10 / missing-minGrade legacy) allowed', list('subadmin', 'posts', (() => { const dd = clone(D); delete dd['posts/g10']; delete dd['posts/g-legacy']; return dd; })()), true);
  expect('subadmin', 'subadmin list including minGrade-10 post DENIED', list('subadmin', 'posts', D), false);
  expect('admin', 'admin lists all posts including minGrade-10 and deleted allowed (bypass)', list('admin', 'posts', D), true);
  expect('g3', 'viewCount +1 on minGrade-5 post by grade-3 user DENIED', update('g3', 'posts/g5', edit(D['posts/g5'], { viewCount: 1 })), false);
  expect('g5', 'viewCount +1 on minGrade-5 post by grade-5 user allowed', update('g5', 'posts/g5', edit(D['posts/g5'], { viewCount: 1 })), true);
  expect('admin', 'admin viewCount +1 on minGrade-10 post allowed', update('admin', 'posts/g10', edit(D['posts/g10'], { viewCount: 1 })), true);

  /* ── C. author create / edit visibility caps ── */
  setGroup('fs:grades:author');
  expect('g3', 'grade 3 creates post with minGrade 3 allowed', create('g3', 'posts/p-new', mkPost('uid-g3', { minGrade: 3 })), true);
  expect('g3', 'grade 3 creates post with minGrade 1 allowed', create('g3', 'posts/p-new', mkPost('uid-g3', { minGrade: 1 })), true);
  expect('g3', 'grade 3 creates post with minGrade 4 DENIED', create('g3', 'posts/p-new', mkPost('uid-g3', { minGrade: 4 })), false);
  expect('g3', 'grade 3 creates post with minGrade 8 DENIED', create('g3', 'posts/p-new', mkPost('uid-g3', { minGrade: 8 })), false);
  expect('g3', 'grade 3 creates post with minGrade 10 DENIED', create('g3', 'posts/p-new', mkPost('uid-g3', { minGrade: 10 })), false);
  expect('g3', 'grade 3 creates post WITHOUT minGrade DENIED (required key)', create('g3', 'posts/p-new', (() => { const p = mkPost('uid-g3'); delete p.minGrade; return p; })()), false);
  expect('g3', 'grade 3 creates post with minGrade 0 DENIED', create('g3', 'posts/p-new', mkPost('uid-g3', { minGrade: 0 })), false);
  expect('g3', 'grade 3 creates post with minGrade 11 DENIED', create('g3', 'posts/p-new', mkPost('uid-g3', { minGrade: 11 })), false);
  expect('g3', 'grade 3 creates post with minGrade 1.5 DENIED', create('g3', 'posts/p-new', mkPost('uid-g3', { minGrade: 1.5 })), false);
  expect('g3', 'grade 3 creates post with minGrade "2" DENIED', create('g3', 'posts/p-new', mkPost('uid-g3', { minGrade: '2' })), false);
  expect('user', 'grade 1 user creates post with minGrade 1 allowed', create('user', 'posts/p-new', mkPost('uid-user', { minGrade: 1 })), true);
  expect('user', 'grade 1 user creates post with minGrade 2 DENIED', create('user', 'posts/p-new', mkPost('uid-user', { minGrade: 2 })), false);
  expect('subadmin', 'subadmin author creates post with minGrade 9 allowed', create('subadmin', 'posts/p-sub', mkPost('uid-sub', { minGrade: 9 })), true);
  expect('subadmin', 'subadmin author creates post with minGrade 10 DENIED', create('subadmin', 'posts/p-sub', mkPost('uid-sub', { minGrade: 10 })), false);
  expect('admin', 'admin creates post with minGrade 10 allowed', create('admin', 'posts/p-a10', mkPost('uid-admin', { minGrade: 10 })), true);
  expect('admin', 'admin creates post WITHOUT minGrade allowed (admin bypass, full power)', create('admin', 'posts/p-a-nomg', (() => { const p = mkPost('uid-admin'); delete p.minGrade; return p; })()), true);
  // author edits own post
  expect('g3', 'author grade 3 edits own post keeping minGrade 3 allowed', update('g3', 'posts/auth-g3', edit(D['posts/auth-g3'], { title_en: 'Edited', updatedAt: NOWG })), true);
  expect('g3', 'author grade 3 lowers own post minGrade 3 -> 1 allowed', update('g3', 'posts/auth-g3', edit(D['posts/auth-g3'], { minGrade: 1, updatedAt: NOWG })), true);
  expect('g3', 'author grade 3 raises own post minGrade 3 -> 4 DENIED', update('g3', 'posts/auth-g3', edit(D['posts/auth-g3'], { minGrade: 4, updatedAt: NOWG })), false);
  expect('g3', 'author grade 3 raises own post minGrade 3 -> 10 DENIED', update('g3', 'posts/auth-g3', edit(D['posts/auth-g3'], { minGrade: 10, updatedAt: NOWG })), false);
  expect('g3', 'author grade 3 edits another user post DENIED', update('g3', 'posts/auth-user', edit(D['posts/auth-user'], { title_en: 'Hacked', updatedAt: NOWG })), false);
  expect('g3', 'author cannot change minGrade through the soft-delete branch DENIED', update('g3', 'posts/auth-g3', edit(D['posts/auth-g3'], { deleted: true, deletedAt: NOWG, deletedBy: 'uid-g3', updatedAt: NOWG, minGrade: 1 })), false);
  expect('g3', 'author soft delete own post (minGrade unchanged) allowed', update('g3', 'posts/auth-g3', edit(D['posts/auth-g3'], { deleted: true, deletedAt: NOWG, deletedBy: 'uid-g3', updatedAt: NOWG })), true);
  const g5Lowered = edit(D, { 'users/uid-g5': edit(D['users/uid-g5'], { grade: 3 }) });
  expect('g5', 'author whose grade was lowered to 3 can no longer read own minGrade-5 post', get('g5', 'posts/auth-g5', g5Lowered), false);
  expect('g5', 'author whose grade was lowered to 3 cannot edit keeping minGrade 5 DENIED', update('g5', 'posts/auth-g5', edit(D['posts/auth-g5'], { title_en: 'Still mine', updatedAt: NOWG }), g5Lowered), false);
  expect('g5', 'author whose grade was lowered can edit after lowering minGrade to 3 allowed', update('g5', 'posts/auth-g5', edit(D['posts/auth-g5'], { title_en: 'Still mine', minGrade: 3, updatedAt: NOWG }), g5Lowered), true);
  expect('subadmin', 'subadmin staff soft-delete branch cannot change minGrade DENIED', update('subadmin', 'posts/auth-user', edit(D['posts/auth-user'], { deleted: true, deletedAt: NOWG, deletedBy: 'uid-sub', updatedAt: NOWG, minGrade: 5 })), false);
  expect('subadmin', 'subadmin soft delete of another post (minGrade unchanged) allowed', update('subadmin', 'posts/g3', edit(D['posts/g3'], { deleted: true, deletedAt: NOWG, deletedBy: 'uid-sub', updatedAt: NOWG })), true);
  expect('subadmin', 'subadmin cannot edit minGrade via full update on another user post DENIED', update('subadmin', 'posts/g3', edit(D['posts/g3'], { minGrade: 1, updatedAt: NOWG })), false);
  expect('admin', 'admin sets any post minGrade 1 -> 10 allowed', update('admin', 'posts/g1', edit(D['posts/g1'], { minGrade: 10, updatedAt: NOWG })), true);
  expect('admin', 'admin sets another user post minGrade 5 allowed', update('admin', 'posts/auth-user', edit(D['posts/auth-user'], { minGrade: 5, updatedAt: NOWG })), true);
  expect('admin', 'admin sets minGrade 0 DENIED even for admin? (admin bypass allows)', update('admin', 'posts/g1', edit(D['posts/g1'], { minGrade: 0, updatedAt: NOWG })), true);
  expect('admin', 'admin batch-style update minGrade + updatedAt on read-only + lockdown still allowed', update('admin', 'posts/g5', edit(D['posts/g5'], { minGrade: 3, updatedAt: NOWG }), edit(D, { 'siteControl/state': mkControl({ readOnly: true, lockdown: true }) })), true);

  /* ── D. share links / activity follow the post's grade ── */
  setGroup('fs:grades:share_activity');
  expect('g2', 'grade 2 creates share link for minGrade-5 post DENIED', create('g2', 'shareLinks/sh_g2_0001', mkLink('uid-g2', { postId: 'g5' }), gQuota('uid-g2', 'sh_g2_0001')), false);
  expect('g2', 'grade 2 creates share link for minGrade-1 post allowed', create('g2', 'shareLinks/sh_g2_0002', mkLink('uid-g2', { postId: 'g1' }), gQuota('uid-g2', 'sh_g2_0002')), true);
  expect('g5', 'grade 5 creates share link for minGrade-5 post allowed', create('g5', 'shareLinks/sh_g5_0001', mkLink('uid-g5', { postId: 'g5' }), gQuota('uid-g5', 'sh_g5_0001')), true);
  expect('g5', 'grade 5 creates share link for minGrade-8 post DENIED', create('g5', 'shareLinks/sh_g5_0002', mkLink('uid-g5', { postId: 'g8' }), gQuota('uid-g5', 'sh_g5_0002')), false);
  expect('g5', 'grade 5 creates share link for SOFT-DELETED minGrade-5 post DENIED', create('g5', 'shareLinks/sh_g5_0003', mkLink('uid-g5', { postId: 'g5-del' }), gQuota('uid-g5', 'sh_g5_0003')), false);
  expect('subadmin', 'subadmin creates share link for minGrade-9 post allowed', create('subadmin', 'shareLinks/sh_sub_g9_1', mkLink('uid-sub', { postId: 'g9' }), gQuota('uid-sub', 'sh_sub_g9_1')), true);
  expect('subadmin', 'subadmin creates share link for minGrade-10 post DENIED', create('subadmin', 'shareLinks/sh_sub_g10_1', mkLink('uid-sub', { postId: 'g10' }), gQuota('uid-sub', 'sh_sub_g10_1')), false);
  expect('admin', 'admin creates share link for minGrade-10 post allowed (bypass, no quota doc)', create('admin', 'shareLinks/sh_admin_g10_1', mkLink('uid-admin', { postId: 'g10' })), true);
  expect('g2', 'grade 2 creates share link for missing post DENIED', create('g2', 'shareLinks/sh_g2_0003', mkLink('uid-g2', { postId: 'no-such-post' }), gQuota('uid-g2', 'sh_g2_0003')), false);
  expect('g2', 'share link resolution record stays publicly readable (contentless: no post fields)', get('anon', 'shareLinks/sh_active_0001'), true);
  // Opening a share link of a HIGHER-grade post: the resolution record itself is contentless metadata
  // (creatorUid/postId/clickCount) and stays readable so the UI can show the Grade-restricted guidance;
  // the post itself is refused by the rules (posts get minGrade gate) through this path too.
  const linkDocs = edit(D, {
    'shareLinks/sh_g5_live': mkLink('uid-g5', { postId: 'g5' }),
    'shareLinks/sh_g10_live': mkLink('uid-admin', { postId: 'g10' }),
    'shareLinks/sh_g5_deleted': mkLink('uid-g5', { postId: 'g5', deleted: true, deletedAt: NOWG, deletedBy: 'uid-g5' }),
  });
  const linkGet = (rk, id) => fsEngine.checkGet('shareLinks/' + id, ctx(rk, linkDocs)).allowed;
  expect('g2', 'grade 2 can resolve the share link record of a minGrade-5 post (metadata only)', linkGet('g2', 'sh_g5_live'), true);
  expect('anon', 'anon can resolve the share link record of a minGrade-5 post (metadata only)', linkGet('anon', 'sh_g5_live'), true);
  expect('g2', 'grade 2 is DENIED the post behind that share link (posts get minGrade gate)', fsEngine.checkGet('posts/g5', ctx('g2', linkDocs)).allowed, false);
  expect('anon', 'anon is DENIED the minGrade-5 post behind that share link (signed-out = Grade 1)', fsEngine.checkGet('posts/g5', ctx('anon', linkDocs)).allowed, false);
  expect('g2', 'grade 2 is DENIED the minGrade-10 post behind a share link', fsEngine.checkGet('posts/g10', ctx('g2', linkDocs)).allowed, false);
  expect('admin', 'admin reads the minGrade-10 post behind a share link (bypass)', fsEngine.checkGet('posts/g10', ctx('admin', linkDocs)).allowed, true);
  expect('anon', 'anon still reads a soft-deleted share link record (UI says the link was deleted)', linkGet('anon', 'sh_g5_deleted'), true);
  expect('g2', 'grade 2 shareLinks list still scoped to own links only', list('g2', 'shareLinks', linkDocs), false);
  // activity
  expect('g2', 'grade 2 creates own activity_views allowed', create('g2', 'users/uid-g2/activity_views/v1', mkViewLog({ postId: 'g5' })), true);
  expect('g2', 'grade 2 creates own activity_codes allowed', create('g2', 'users/uid-g2/activity_codes/c1', mkCodeLog({ postId: 'g5' })), true);
  expect('g2', 'grade 2 cannot create activity for another user DENIED', create('g2', 'users/uid-g5/activity_views/v1', mkViewLog()), false);
  expect('subadmin', 'subadmin cannot create activity for a regular user DENIED', create('subadmin', 'users/uid-g2/activity_views/v2', mkViewLog()), false);
  expect('admin', 'admin creates activity for another user allowed (admin bypass)', create('admin', 'users/uid-g2/activity_views/v3', mkViewLog()), true);
  expect('admin', 'admin creates activity_codes for another user allowed (admin bypass)', create('admin', 'users/uid-g2/activity_codes/c3', mkCodeLog()), true);
  expect('user', 'user cannot read another user activity (grade-independent) DENIED', get('user', 'users/uid-g2/activity_views/v1', edit(D, { 'users/uid-g2/activity_views/v1': mkViewLog() })), false);

  /* ── E. grade names (gradeNames/main) ── */
  setGroup('fs:grades:names');
  const noGn = D;
  const withGn = edit(D, { 'gradeNames/main': gnames('uid-admin') });
  expect('admin', 'admin creates gradeNames/main valid allowed', create('admin', 'gradeNames/main', gnames('uid-admin'), noGn), true);
  expect('admin', 'admin updates gradeNames/main valid allowed', update('admin', 'gradeNames/main', gnames('uid-admin', { updatedAt: NOWG + 1 }), withGn), true);
  expect('admin', 'admin update gradeNames missing grade key 10 DENIED', update('admin', 'gradeNames/main', gnEdit((g) => { delete g.names['10']; }), withGn), false);
  expect('admin', 'admin update gradeNames with 11 entries DENIED', update('admin', 'gradeNames/main', gnEdit((g) => { g.names['11'] = { en: 'X', ko: 'X' }; }), withGn), false);
  expect('admin', 'admin update gradeNames with EN name > 40 chars DENIED', update('admin', 'gradeNames/main', gnEdit((g) => { g.names['3'].en = 'e'.repeat(41); }), withGn), false);
  expect('admin', 'admin update gradeNames with KO name > 40 chars DENIED', update('admin', 'gradeNames/main', gnEdit((g) => { g.names['7'].ko = 'k'.repeat(41); }), withGn), false);
  expect('admin', 'admin update gradeNames entry missing ko DENIED', update('admin', 'gradeNames/main', gnEdit((g) => { delete g.names['4'].ko; }), withGn), false);
  expect('admin', 'admin update gradeNames entry extra key DENIED', update('admin', 'gradeNames/main', gnEdit((g) => { g.names['4'].extra = 'x'; }), withGn), false);
  expect('admin', 'admin update gradeNames extra top-level field DENIED', update('admin', 'gradeNames/main', gnEdit((g) => { g.hacked = true; }), withGn), false);
  expect('admin', 'admin update gradeNames updatedBy mismatch DENIED', update('admin', 'gradeNames/main', gnames('uid-other', { updatedAt: NOWG + 1 }), withGn), false);
  expect('admin', 'admin update gradeNames updatedAt far future DENIED', update('admin', 'gradeNames/main', gnames('uid-admin', { updatedAt: NOWG + 600000 }), withGn), false);
  expect('admin', 'admin update gradeNames names as list DENIED', update('admin', 'gradeNames/main', gnEdit((g) => { g.names = ['x']; }), withGn), false);
  expect('admin', 'admin update gradeNames entry empty strings allowed (means default label)', update('admin', 'gradeNames/main', gnEdit((g) => { g.names['1'] = { en: '', ko: '' }; }), withGn), true);
  expect('admin', 'admin create gradeNames/other DENIED (only main)', create('admin', 'gradeNames/other', gnames('uid-admin'), noGn), false);
  expect('admin', 'admin deletes gradeNames/main allowed', del('admin', 'gradeNames/main', withGn), true);
  expect('subadmin', 'subadmin create gradeNames/main DENIED', create('subadmin', 'gradeNames/main', gnames('uid-sub'), noGn), false);
  expect('subadmin', 'subadmin update gradeNames/main DENIED', update('subadmin', 'gradeNames/main', gnames('uid-sub', { updatedAt: NOWG + 1 }), withGn), false);
  expect('subadmin', 'subadmin delete gradeNames/main DENIED', del('subadmin', 'gradeNames/main', withGn), false);
  expect('user', 'regular user create gradeNames/main DENIED', create('user', 'gradeNames/main', gnames('uid-user'), noGn), false);
  expect('user', 'regular user update gradeNames/main DENIED', update('user', 'gradeNames/main', gnames('uid-user', { updatedAt: NOWG + 1 }), withGn), false);
  expect('anon', 'anon read gradeNames/main DENIED', get('anon', 'gradeNames/main', withGn), false);
  expect('user', 'signed-in user reads gradeNames/main allowed', get('user', 'gradeNames/main', withGn), true);
  expect('g2', 'signed-in grade-2 user reads gradeNames/main allowed', get('g2', 'gradeNames/main', withGn), true);
  expect('subadmin', 'subadmin reads gradeNames/main allowed', get('subadmin', 'gradeNames/main', withGn), true);
  expect('admin', 'admin reads gradeNames/main allowed', get('admin', 'gradeNames/main', withGn), true);
  expect('user', 'signed-in user lists gradeNames allowed', list('user', 'gradeNames', withGn), true);
  expect('anon', 'anon lists gradeNames DENIED', list('anon', 'gradeNames', withGn), false);

  /* ── F. admin bypass sweep over every graded surface ── */
  setGroup('fs:grades:bypass');
  const crippled = (() => {
    const dd = clone(D);
    dd['users/uid-admin'] = edit(D['users/uid-admin'], {
      status: 'pending', approvedBy: '', approvedAt: 0,
      restrictions: { canCreate: false, canShare: false, canEditOwn: false, banned: true, timeoutUntil: NOWG + 3600000 },
      grade: 10,
    });
    dd['siteControl/state'] = mkControl({ readOnly: true, lockdown: true, dailyShareLimit: 0 });
    return dd;
  })();
  expect('admin', 'crippled admin reads minGrade-10 post', get('admin', 'posts/g10', crippled), true);
  expect('admin', 'crippled admin lists all graded posts', list('admin', 'posts', crippled), true);
  expect('admin', 'crippled admin sets a user grade', update('admin', 'users/uid-g2', gradeUser('uid-g2', 6), crippled), true);
  expect('admin', 'crippled admin writes gradeNames', update('admin', 'gradeNames/main', gnames('uid-admin', { updatedAt: NOWG + 1 }), edit(crippled, { 'gradeNames/main': gnames('uid-admin') })), true);
  expect('admin', 'crippled admin creates share link for minGrade-10 post', create('admin', 'shareLinks/sh_admin_crip_g10', mkLink('uid-admin', { postId: 'g10' }), crippled), true);
  expect('admin', 'crippled admin reads gradeNames', get('admin', 'gradeNames/main', edit(crippled, { 'gradeNames/main': gnames('uid-admin') })), true);
}

/* ═══════════════════════════════════════════════════════════════════════
   Firestore static query analyzer simulation (list queries / "rules are not filters")
   ═══════════════════════════════════════════════════════════════════════ */
function runQueryProofSimulation(fsEngine) {
  setGroup('fs:query_proof');
  const NOWQ = Date.now();
  const BASE = buildFsSeed().docs;
  const D = clone(BASE);
  const edit = (obj, patch) => Object.assign({}, clone(obj), patch);
  const mkQPost = (extra) => Object.assign(clone(BASE['posts/p1']), { authorUid: 'uid-admin', authorName: 'Admin', minGrade: 1 }, extra || {});
  D['posts/q-g3'] = mkQPost({ minGrade: 3 });
  D['posts/q-g5'] = mkQPost({ minGrade: 5 });
  D['posts/q-g9'] = mkQPost({ minGrade: 9 });
  D['posts/q-g10'] = mkQPost({ minGrade: 10 });
  D['posts/q-legacy'] = mkQPost({});
  delete D['posts/q-legacy'].minGrade;
  const AUTH = {
    anon: null,
    user: { uid: 'uid-user', token: { email: EMAILS['uid-user'] } },
    g2: { uid: 'uid-g2', token: { email: EMAILS['uid-g2'] } },
    g3: { uid: 'uid-g3', token: { email: EMAILS['uid-g3'] } },
    g5: { uid: 'uid-g5', token: { email: EMAILS['uid-g5'] } },
    subadmin: { uid: 'uid-sub', token: { email: EMAILS['uid-sub'] } },
    admin: { uid: 'uid-admin', token: { email: EMAILS['uid-admin'] } },
  };
  const ctx = (roleKey, docsOverride) => ({ auth: AUTH[roleKey], now: NOWQ, docs: docsOverride || D });
  const prove = (roleKey, colPath, constraints, docs) => fsEngine.checkListQuery(colPath, constraints, ctx(roleKey, docs)).allowed;
  const EQ = (field, value) => ({ field: field, op: '==', value: value });
  const LE = (field, value) => ({ field: field, op: '<=', value: value });
  const GE = (field, value) => ({ field: field, op: '>=', value: value });
  const lockDocs = edit(D, { 'siteControl/state': Object.assign(clone(D['siteControl/state']), { lockdown: true, updatedAt: NOWQ, updatedBy: 'uid-admin' }) });
  const P = (rows) => rows.map((r) => [r[0], r[1], r[2]]);
  void P;

  // ── posts: non-admin app query = where('deleted','==',false).where('minGrade','<=',g) ──
  check('[posts list proof] user grade 1: deleted == false AND minGrade <= 1 is provable', prove('user', 'posts', [EQ('deleted', false), LE('minGrade', 1)]) === true);
  check('[posts list proof] grade 2: deleted == false AND minGrade <= 2 is provable', prove('g2', 'posts', [EQ('deleted', false), LE('minGrade', 2)]) === true);
  check('[posts list proof] grade 2 query minGrade <= 3 (above viewerGrade) DENIED', prove('g2', 'posts', [EQ('deleted', false), LE('minGrade', 3)]) === false);
  check('[posts list proof] grade 2 without deleted filter DENIED (could return soft-deleted docs)', prove('g2', 'posts', [LE('minGrade', 2)]) === false);
  check('[posts list proof] grade 2 without minGrade filter DENIED (could return higher-grade docs)', prove('g2', 'posts', [EQ('deleted', false)]) === false);
  check('[posts list proof] grade 2 with no where() filters DENIED', prove('g2', 'posts', []) === false);
  check('[posts list proof] grade 2 with wrong-direction minGrade >= 1 DENIED', prove('g2', 'posts', [EQ('deleted', false), GE('minGrade', 1)]) === false);
  check('[posts list proof] grade 2 querying deleted == true DENIED', prove('g2', 'posts', [EQ('deleted', true), LE('minGrade', 2)]) === false);
  check('[posts list proof] anon (grade 1) deleted == false AND minGrade <= 1 is provable', prove('anon', 'posts', [EQ('deleted', false), LE('minGrade', 1)]) === true);
  check('[posts list proof] anon with no where() filters DENIED', prove('anon', 'posts', []) === false);
  // admin: isAdmin() is request-level, so any list query is proven (single-field deleted query too)
  check('[posts list proof] admin: deleted == false single-field query provable', prove('admin', 'posts', [EQ('deleted', false)]) === true);
  check('[posts list proof] admin: unfiltered list provable (isAdmin bypass)', prove('admin', 'posts', []) === true);
  check('[posts list proof] admin: full app query (deleted == false + minGrade <= 10) provable', prove('admin', 'posts', [EQ('deleted', false), LE('minGrade', 10)]) === true);
  // subadmin: staff list branch needs minGrade <= 9 (viewerGrade 9)
  check('[posts list proof] subadmin: minGrade <= 9 provable (admin.js subadmin posts moderation query)', prove('subadmin', 'posts', [LE('minGrade', 9)]) === true);
  check('[posts list proof] subadmin: deleted == false AND minGrade <= 9 provable (app query)', prove('subadmin', 'posts', [EQ('deleted', false), LE('minGrade', 9)]) === true);
  check('[posts list proof] subadmin: unfiltered posts list DENIED (needs minGrade <= 9 filter)', prove('subadmin', 'posts', []) === false);
  check('[posts list proof] subadmin: minGrade <= 10 DENIED (minGrade 10 invisible to subadmin)', prove('subadmin', 'posts', [LE('minGrade', 10)]) === false);
  // lockdown
  check('[posts list proof] grade 5 during lockdown DENIED', prove('g5', 'posts', [EQ('deleted', false), LE('minGrade', 5)], lockDocs) === false);
  check('[posts list proof] subadmin during lockdown still provable via minGrade <= 9', prove('subadmin', 'posts', [LE('minGrade', 9)], lockDocs) === true);
  check('[posts list proof] admin during lockdown still provable', prove('admin', 'posts', [EQ('deleted', false)], lockDocs) === true);

  // ── shareLinks: My Shares query = where('creatorUid','==',uid) ──
  check('[shareLinks list proof] user creatorUid == self provable', prove('user', 'shareLinks', [EQ('creatorUid', 'uid-user')]) === true);
  check('[shareLinks list proof] user unfiltered list DENIED', prove('user', 'shareLinks', []) === false);
  check('[shareLinks list proof] user creatorUid == someone else DENIED', prove('user', 'shareLinks', [EQ('creatorUid', 'uid-other')]) === false);
  check('[shareLinks list proof] admin unfiltered list provable', prove('admin', 'shareLinks', []) === true);
  check('[shareLinks list proof] subadmin creatorUid == self provable', prove('subadmin', 'shareLinks', [EQ('creatorUid', 'uid-sub')]) === true);
  check('[shareLinks list proof] subadmin unfiltered list DENIED', prove('subadmin', 'shareLinks', []) === false);
  check('[shareLinks list proof] subadmin creatorUid == another user DENIED', prove('subadmin', 'shareLinks', [EQ('creatorUid', 'uid-user')]) === false);

  // ── shareVisits: list split from get, direct creatorUid ──
  check('[shareVisits list proof] user creatorUid == self provable', prove('user', 'shareVisits', [EQ('creatorUid', 'uid-user')]) === true);
  check('[shareVisits list proof] user unfiltered list DENIED', prove('user', 'shareVisits', []) === false);
  check('[shareVisits list proof] admin unfiltered list provable', prove('admin', 'shareVisits', []) === true);
  check('[shareVisits list proof] subadmin unfiltered list DENIED', prove('subadmin', 'shareVisits', []) === false);
  check('[shareVisits list proof] subadmin creatorUid == self provable', prove('subadmin', 'shareVisits', [EQ('creatorUid', 'uid-sub')]) === true);

  // ── request/path-only list rules keep working with plain queries ──
  check('[other lists] user lists own activity_codes (path uid == auth.uid) provable', prove('user', 'users/uid-user/activity_codes', []) === true);
  check('[other lists] admin lists another user activity_codes provable', prove('admin', 'users/uid-user/activity_codes', []) === true);
  check('[other lists] subadmin lists another user activity_codes DENIED', prove('subadmin', 'users/uid-user/activity_codes', []) === false);
  check('[other lists] staff lists users provable (subadmin)', prove('subadmin', 'users', []) === true);
  check('[other lists] user lists users DENIED', prove('user', 'users', []) === false);
  check('[other lists] admin lists logs provable; subadmin DENIED', prove('admin', 'logs', []) === true && prove('subadmin', 'logs', []) === false);
  check('[other lists] gradeNames is read via doc(main) not collection list: list DENIED, doc get allowed for signed-in user', prove('user', 'gradeNames', []) === false && prove('anon', 'gradeNames', []) === false && fsEngine.checkGet('gradeNames/main', ctx('user')).allowed === true);
  check('[other lists] taxonomy/main/categories public list provable (path docId == main)', prove('anon', 'taxonomy/main/categories', []) === true);
  check('[other lists] subadmin lists shareQuota DENIED (admin only)', prove('subadmin', 'shareQuota', []) === false);
  check('[other lists] plain user lists shareQuota DENIED (admin only)', prove('user', 'shareQuota', []) === false);
  check('[other lists] admin lists shareQuota provable', prove('admin', 'shareQuota', []) === true);
}

/* ═══════════════════════════════════════════════════════════════════════
   optimization/main fixture (shared by the admin sweep + optimization simulation)
   ═══════════════════════════════════════════════════════════════════════ */
function mkOptDoc(uid, now, extra) {
  // Flat preset level: the six per-tab numbers (manual/activity/shares x initial/page). Presets hold
  // weak/medium/strong only — 'off' always loads everything at once and stores no numbers.
  const lv = (i, p, ti, tp) => ({ manualInitial: i, manualPage: p, activityInitial: ti || i, activityPage: tp || p, sharesInitial: ti || i, sharesPage: tp || p });
  const base = {
    version: 1,
    defaultLevel: 'medium',
    presets: { weak: lv(120, 60, 80, 40), medium: lv(30, 20, 20, 15), strong: lv(12, 8, 8, 6) },
    force: { active: false, mode: 'level', level: 'medium', custom: {}, startedAt: 0, endedAt: 0, by: '', message: '' },
    updatedAt: now || Date.now(),
    updatedBy: uid || 'uid-admin',
  };
  return Object.assign(base, extra || {});
}

/* ═══════════════════════════════════════════════════════════════════════
   Admin full-access sweep (#17778): every collection x get/list/create/update/delete
   under the harshest global state (readOnly + lockdown + zero dailyShareLimit + crippled
   admin profile). Non-admin rules stay harsh in the same fixture.
   ═══════════════════════════════════════════════════════════════════════ */
function runAdminAccessSweep(fsEngine) {
  setGroup('fs:admin_sweep');
  const NOWA = Date.now();
  const TODAYA = new Date(NOWA).toISOString().slice(0, 10);
  const BASE = buildFsSeed().docs;
  const edit = (obj, patch) => Object.assign({}, clone(obj), patch);
  const D = clone(BASE);
  const mkPost = (extra) => edit(D['posts/p1'], Object.assign({ authorUid: 'uid-g2', authorName: 'G2 Kid', viewCount: 0, copyCount: 0, createdAt: NOWA, updatedAt: NOWA, minGrade: 1 }, extra || {}));
  D['posts/a-g10'] = mkPost({ minGrade: 10 });
  D['posts/a-g10-del'] = mkPost({ minGrade: 10, deleted: true, deletedAt: NOWA, deletedBy: 'uid-admin' });
  D['siteControl/state'] = Object.assign(clone(D['siteControl/state']), { readOnly: true, lockdown: true, autoApproveSignup: false, dailyShareLimit: 0, maintenanceMessage: 'maintenance', updatedAt: NOWA, updatedBy: 'uid-admin' });
  // crippled admin profile (role doc stays admin): pending, banned, every permission flag false, timed out
  D['users/uid-admin'] = edit(D['users/uid-admin'], { status: 'pending', approvedBy: '', approvedAt: 0, restrictions: { canCreate: false, canShare: false, canEditOwn: false, banned: true, timeoutUntil: NOWA + 3600000 }, grade: 10 });
  const mkLog = (uid, email, role, action, extra) => Object.assign({ actorUid: uid, actorEmail: email, actorRole: role, action: action, targetType: 'post', targetId: 'p1', meta: '{}', userAgent: 'UA', cookieId: 'cookie-abc-12345', createdAt: NOWA }, extra || {});
  const mkCode = (extra) => Object.assign({ postId: 'p1', postTitle: 'Title', code: 'echo hi', shell: 'cmd', recoveryOption: 'none', recoveryCode: '', copiedAt: NOWA, userAgent: 'UA', cookieId: 'cookie-abc-12345' }, extra || {});
  const mkView = (extra) => Object.assign({ postId: 'p1', postTitle: 'Title', shareId: '', viewedAt: NOWA, userAgent: 'UA', cookieId: 'cookie-abc-12345' }, extra || {});
  const mkVisit = (extra) => Object.assign({ shareId: 'sh_active_0001', postId: 'p1', creatorUid: 'uid-user', visitorUid: 'uid-user', cookieId: 'cookie-abc-12345', visitedAt: NOWA, userAgent: 'UA', referrer: '' }, extra || {});
  const mkLink = (creatorUid, extra) => Object.assign({ creatorUid: creatorUid, postId: 'p1', createdAt: NOWA, deleted: false, deletedAt: 0, deletedBy: '', clickCount: 0, quotaDate: TODAYA }, extra || {});
  const taxEntry = (uid, extra) => Object.assign({ en: 'BCD & Boot', ko: 'BCD · 부팅', order: 0, deleted: false, updatedAt: NOWA, updatedBy: uid }, extra || {});
  const gnames = (uid, extra) => {
    const names = {};
    ['1', '2', '3', '4', '5', '6', '7', '8', '9', '10'].forEach((k) => { names[k] = { en: 'Level ' + k, ko: '레벨 ' + k }; });
    return Object.assign({ names: names, updatedAt: NOWA, updatedBy: uid }, extra || {});
  };
  const ctl = (extra) => Object.assign({ readOnly: false, lockdown: false, autoApproveSignup: false, dailyShareLimit: 5, maintenanceMessage: '', updatedAt: NOWA, updatedBy: 'uid-admin' }, extra || {});
  D['logs/a-log'] = mkLog('uid-user', EMAILS['uid-user'], 'user', 'post.view');
  D['users/uid-user/activity_codes/a-code'] = mkCode();
  D['users/uid-user/activity_views/a-view'] = mkView();
  D['shareVisits/a-visit'] = mkVisit({});
  D['taxonomy/main/categories/bcd'] = taxEntry('uid-admin');
  D['taxonomy/main/shells/cmd'] = taxEntry('uid-admin');
  D['gradeNames/main'] = gnames('uid-admin');
  const mkDomainRule = (host, scope, policy, extra) => Object.assign({ host: host, policy: policy, scope: scope, note: '', deleted: false, addedAt: NOWA, addedBy: 'uid-admin', deletedAt: 0, deletedBy: '' }, extra || {});
  const mkRedirectRow = (extra) => Object.assign({ postId: 'p1', postTitle: 'Title', url: 'https://example.com/page', host: 'example.com', linkKind: 'tool', linkLabel: 'Tool', trusted: true, blocked: false, policy: 'trusted', redirectMode: 'direct', matchedRule: 'example.com__exact', redirectedAt: NOWA, userAgent: 'UA', cookieId: 'cookie-abc-12345' }, extra || {});
  D['trustedDomains/main/hosts/example.com__exact'] = mkDomainRule('example.com', 'exact', 'trusted');
  D['optimization/main'] = mkOptDoc('uid-admin', NOWA);
  D['users/uid-user/activity_redirects/a-redir'] = mkRedirectRow();
  D['shareQuota/uid-user'] = { dayStart: Math.floor((NOWA + 9 * 3600 * 1000) / 86400000) * 86400000 - 32400000, quotaDate: TODAYA, count: 5, lastShareId: 'sh_active_0001' };
  D['shareLinks/sh_active_0001'] = mkLink('uid-user', { clickCount: 3 });

  const AUTH = {
    admin: { uid: 'uid-admin', token: { email: EMAILS['uid-admin'] } },
    g2: { uid: 'uid-g2', token: { email: EMAILS['uid-g2'] } },
    subadmin: { uid: 'uid-sub', token: { email: EMAILS['uid-sub'] } },
  };
  const ctx = (roleKey, docsOverride) => ({ auth: AUTH[roleKey], now: NOWA, docs: docsOverride || D });
  const aget = (p, docs) => fsEngine.checkGet(p, ctx('admin', docs)).allowed;
  const acreate = (p, data, docs) => fsEngine.checkCreate(p, data, ctx('admin', docs)).allowed;
  const aupdate = (p, after, docs) => { const dd = docs || D; return fsEngine.checkUpdate(p, dd[p], after, ctx('admin', dd)).allowed; };
  const adel = (p, docs) => { const dd = docs || D; return fsEngine.checkDelete(p, dd[p], ctx('admin', dd)).allowed; };
  const alist = (col, cons, docs) => fsEngine.checkListQuery(col, cons || [], ctx('admin', docs)).allowed;
  const expect = (name, actual, expected) => check(name, actual === expected, 'expected ' + expected + ' got ' + actual);

  // ── GET: every collection readable by admin, even under lockdown/readOnly/minGrade10/soft-deleted ──
  expect('admin get posts/a-g10 (minGrade 10, lockdown, crippled admin) allowed', aget('posts/a-g10'), true);
  expect('admin get posts/a-g10-del (minGrade 10 + soft-deleted + lockdown) allowed', aget('posts/a-g10-del'), true);
  expect('admin get users/uid-user allowed', aget('users/uid-user'), true);
  expect('admin get roles/uid-sub allowed', aget('roles/uid-sub'), true);
  expect('admin get siteControl/state allowed', aget('siteControl/state'), true);
  expect('admin get taxonomy/main/categories/bcd allowed', aget('taxonomy/main/categories/bcd'), true);
  expect('admin get taxonomy/main/shells/cmd allowed', aget('taxonomy/main/shells/cmd'), true);
  expect('admin get gradeNames/main allowed', aget('gradeNames/main'), true);
  expect('admin get shareQuota/uid-user allowed', aget('shareQuota/uid-user'), true);
  expect('admin get shareLinks/sh_active_0001 allowed', aget('shareLinks/sh_active_0001'), true);
  expect('admin get shareVisits/a-visit allowed', aget('shareVisits/a-visit'), true);
  expect('admin get logs/a-log allowed', aget('logs/a-log'), true);
  expect('admin get users/uid-user/activity_codes/a-code allowed', aget('users/uid-user/activity_codes/a-code'), true);
  expect('admin get users/uid-user/activity_views/a-view allowed', aget('users/uid-user/activity_views/a-view'), true);
  expect('admin get trustedDomains/main/hosts/example.com__exact allowed', aget('trustedDomains/main/hosts/example.com__exact'), true);
  expect('admin get users/uid-user/activity_redirects/a-redir allowed', aget('users/uid-user/activity_redirects/a-redir'), true);
  expect('admin get optimization/main allowed', aget('optimization/main'), true);

  // ── LIST (query-proof): admin unfiltered list is provable on every list collection ──
  expect('admin list posts (no filter) allowed', alist('posts'), true);
  expect('admin list posts (app query: deleted == false) allowed', alist('posts', [{ field: 'deleted', op: '==', value: false }]), true);
  expect('admin list users allowed', alist('users'), true);
  expect('admin list roles allowed', alist('roles'), true);
  expect('admin list shareLinks allowed', alist('shareLinks'), true);
  expect('admin list shareVisits allowed', alist('shareVisits'), true);
  expect('admin list logs allowed', alist('logs'), true);
  expect('admin list users/uid-user/activity_codes allowed', alist('users/uid-user/activity_codes'), true);
  expect('admin list users/uid-user/activity_views allowed', alist('users/uid-user/activity_views'), true);
  expect('admin list trustedDomains/main/hosts allowed', alist('trustedDomains/main/hosts'), true);
  expect('admin list users/uid-user/activity_redirects allowed', alist('users/uid-user/activity_redirects'), true);
  expect('admin list shareQuota allowed', alist('shareQuota'), true);
  expect('admin list taxonomy/main/categories allowed', alist('taxonomy/main/categories'), true);
  expect('admin list taxonomy/main/shells allowed', alist('taxonomy/main/shells'), true);

  // ── CREATE: every writable collection accepts an admin write under the harshest state ──
  expect('admin create post (ordinary, readOnly+lockdown) allowed', acreate('posts/a-new', mkPost({ authorUid: 'uid-admin', authorName: 'Admin', isSeed: false })), true);
  expect('admin create seeded post authored by self (lockdown) allowed', acreate('posts/a-new-seed', mkPost({ authorUid: 'uid-admin', authorName: 'Admin', isSeed: true })), true);
  expect('admin create users/{uid} profile allowed', acreate('users/uid-new', mkUser('uid-new', 'new@wm.test', { grade: 1 })), true);
  expect('admin create shareLinks (no quota doc, dailyShareLimit 0, readOnly, lockdown) allowed', acreate('shareLinks/sh_admin_sweep1', mkLink('uid-admin')), true);
  expect('admin create shareQuota doc allowed', acreate('shareQuota/uid-other', { dayStart: 1234567890000, quotaDate: '2099-01-01', count: 1, lastShareId: 'sh_admin_sweepq' }), true);
  expect('admin create shareVisits (lockdown, visitorUid = admin uid) allowed', acreate('shareVisits/a-new-visit', mkVisit({ visitorUid: 'uid-admin' })), true);
  expect('admin create activity_codes for another user allowed', acreate('users/uid-other/activity_codes/a-new-code', mkCode()), true);
  expect('admin create activity_views for another user allowed', acreate('users/uid-other/activity_views/a-new-view', mkView()), true);
  expect('admin create domain rule allowed (harsh state)', acreate('trustedDomains/main/hosts/new.test__exact', mkDomainRule('new.test', 'exact', 'blocked')), true);
  expect('admin create redirect row for another user allowed', acreate('users/uid-other/activity_redirects/a-new-redir', mkRedirectRow()), true);
  expect('admin create taxonomy category allowed', acreate('taxonomy/main/categories/drivers2', taxEntry('uid-admin', { en: 'Drivers', ko: '드라이버', order: 6 })), true);
  expect('admin create taxonomy shell allowed', acreate('taxonomy/main/shells/zsh', taxEntry('uid-admin', { en: 'Zsh', ko: 'Zsh', order: 5 })), true);
  expect('admin create gradeNames/main allowed', acreate('gradeNames/main', gnames('uid-admin'), (() => { const dd = clone(D); delete dd['gradeNames/main']; return dd; })()), true);
  expect('admin create own admin log allowed', acreate('logs/a-new-log', mkLog('uid-admin', EMAILS['uid-admin'], 'admin', 'admin.lockdown')), true);
  expect('admin create siteControl/state allowed (fresh project)', acreate('siteControl/state', ctl(), (() => { const dd = clone(D); delete dd['siteControl/state']; return dd; })()), true);
  expect('admin create optimization/main allowed (fresh project, harsh state)', acreate('optimization/main', mkOptDoc('uid-admin', NOWA), (() => { const dd = clone(D); delete dd['optimization/main']; return dd; })()), true);

  // ── UPDATE: every updateable collection accepts an admin update under the harshest state ──
  expect('admin update any post content allowed', aupdate('posts/p3-other', edit(D['posts/p3-other'], { title_en: 'Admin sweep', updatedAt: NOWA })), true);
  expect('admin update any user profile (restrictions too) allowed', aupdate('users/uid-user', edit(D['users/uid-user'], { displayName: 'Admin edit', restrictions: edit(D['users/uid-user'].restrictions, { banned: true }) })), true);
  expect('admin update siteControl/state allowed', aupdate('siteControl/state', ctl({ readOnly: false })), true);
  expect('admin update taxonomy category allowed', aupdate('taxonomy/main/categories/bcd', taxEntry('uid-admin', { deleted: true })), true);
  expect('admin update taxonomy shell allowed', aupdate('taxonomy/main/shells/cmd', taxEntry('uid-admin', { en: 'CMD2' })), true);
  expect('admin update gradeNames/main allowed', aupdate('gradeNames/main', gnames('uid-admin', { updatedAt: NOWA + 1 })), true);
  expect('admin update shareQuota doc allowed', aupdate('shareQuota/uid-user', { dayStart: D['shareQuota/uid-user'].dayStart, quotaDate: TODAYA, count: 6, lastShareId: 'sh_active_0001' }), true);
  expect('admin update shareLinks (moderate/delete any) allowed', aupdate('shareLinks/sh_active_0001', edit(D['shareLinks/sh_active_0001'], { deleted: true, deletedAt: NOWA, deletedBy: 'uid-admin' })), true);
  expect('admin update shareVisits soft-delete allowed', aupdate('shareVisits/a-visit', edit(D['shareVisits/a-visit'], { deleted: true, deletedAt: NOWA, deletedBy: 'uid-admin' })), true);
  expect('admin update activity_codes soft-delete allowed', aupdate('users/uid-user/activity_codes/a-code', edit(D['users/uid-user/activity_codes/a-code'], { deleted: true, deletedAt: NOWA, deletedBy: 'uid-admin' })), true);
  expect('admin update activity_views soft-delete allowed', aupdate('users/uid-user/activity_views/a-view', edit(D['users/uid-user/activity_views/a-view'], { deleted: true, deletedAt: NOWA, deletedBy: 'uid-admin' })), true);
  expect('admin update domain rule policy allowed', aupdate('trustedDomains/main/hosts/example.com__exact', mkDomainRule('example.com', 'exact', 'blocked')), true);
  expect('admin update redirect row soft-delete allowed', aupdate('users/uid-user/activity_redirects/a-redir', edit(D['users/uid-user/activity_redirects/a-redir'], { deleted: true, deletedAt: NOWA, deletedBy: 'uid-admin' })), true);
  expect('admin update optimization/main allowed (force event on, harsh state)', aupdate('optimization/main', mkOptDoc('uid-admin', NOWA + 1, { force: { active: true, mode: 'level', level: 'strong', custom: {}, startedAt: NOWA, endedAt: 0, by: 'uid-admin', message: 'Exam week' } })), true);

  // ── DELETE: admin hard delete on every deletable collection ──
  expect('admin delete post allowed', adel('posts/a-g10-del'), true);
  expect('admin delete user doc allowed', adel('users/uid-pending'), true);
  expect('admin delete siteControl/state allowed', adel('siteControl/state'), true);
  expect('admin delete taxonomy entry allowed', adel('taxonomy/main/categories/bcd'), true);
  expect('admin delete gradeNames/main allowed', adel('gradeNames/main'), true);
  expect('admin delete shareQuota doc allowed', adel('shareQuota/uid-user'), true);
  expect('admin delete shareLinks allowed', adel('shareLinks/sh_active_0001'), true);
  expect('admin delete shareVisits allowed', adel('shareVisits/a-visit'), true);
  expect('admin delete activity_codes allowed', adel('users/uid-user/activity_codes/a-code'), true);
  expect('admin delete activity_views allowed', adel('users/uid-user/activity_views/a-view'), true);
  expect('admin delete domain rule allowed', adel('trustedDomains/main/hosts/example.com__exact'), true);
  expect('admin delete redirect row allowed', adel('users/uid-user/activity_redirects/a-redir'), true);
  expect('admin delete optimization/main allowed', adel('optimization/main'), true);

  // ── documented immutable / Console-only exceptions (must stay closed even for admin) ──
  expect('EXCEPTION: roles remain Console-only (admin create denied)', acreate('roles/uid-user', { role: 'admin' }), false);
  expect('EXCEPTION: roles remain Console-only (admin update denied)', aupdate('roles/uid-sub', { role: 'admin' }), false);
  expect('EXCEPTION: roles remain Console-only (admin delete denied)', adel('roles/uid-sub'), false);
  expect('EXCEPTION: logs stay immutable (admin update denied)', aupdate('logs/a-log', edit(D['logs/a-log'], { meta: 'edited' })), false);
  expect('EXCEPTION: logs stay immutable (admin delete denied)', adel('logs/a-log'), false);

  // ── non-admin harshness in the SAME harsh state (no loosening) ──
  check('harsh: grade-2 get p1 during lockdown DENIED', fsEngine.checkGet('posts/p1', ctx('g2')).allowed === false);
  check('harsh: grade-2 get minGrade-10 post DENIED', fsEngine.checkGet('posts/a-g10', ctx('g2')).allowed === false);
  check('harsh: subadmin get minGrade-10 post DENIED', fsEngine.checkGet('posts/a-g10', ctx('subadmin')).allowed === false);
  check('harsh: subadmin get soft-deleted minGrade-1 post allowed (moderation, lockdown staff bypass)', fsEngine.checkGet('posts/p1', ctx('subadmin')).allowed === true);
  check('harsh: grade-2 app posts query during lockdown DENIED by proof', fsEngine.checkListQuery('posts', [{ field: 'deleted', op: '==', value: false }, { field: 'minGrade', op: '<=', value: 2 }], ctx('g2')).allowed === false);
  check('harsh: user unfiltered shareLinks list DENIED', fsEngine.checkListQuery('shareLinks', [], ctx('g2')).allowed === false);
  check('harsh: user unfiltered shareVisits list DENIED', fsEngine.checkListQuery('shareVisits', [], ctx('g2')).allowed === false);
  check('harsh: user unfiltered users list DENIED', fsEngine.checkListQuery('users', [], ctx('g2')).allowed === false);
  check('harsh: subadmin unfiltered logs list DENIED', fsEngine.checkListQuery('logs', [], ctx('subadmin')).allowed === false);
  check('harsh: user update siteControl DENIED', fsEngine.checkUpdate('siteControl/state', D['siteControl/state'], ctl({ updatedBy: 'uid-g2' }), ctx('g2')).allowed === false);
  check('harsh: subadmin create domain rule DENIED', fsEngine.checkCreate('trustedDomains/main/hosts/evil.test__exact', mkDomainRule('evil.test', 'exact', 'blocked', { addedBy: 'uid-sub' }), ctx('subadmin')).allowed === false);
  check('harsh: subadmin update domain rule DENIED', fsEngine.checkUpdate('trustedDomains/main/hosts/example.com__exact', D['trustedDomains/main/hosts/example.com__exact'], mkDomainRule('example.com', 'exact', 'blocked'), ctx('subadmin')).allowed === false);
  check('harsh: grade-2 user create admin_override redirect row DENIED', fsEngine.checkCreate('users/uid-g2/activity_redirects/x-override', mkRedirectRow({ redirectMode: 'admin_override', trusted: false, blocked: true, policy: 'blocked', matchedRule: 'example.com__exact' }), ctx('g2')).allowed === false);
  check('harsh: subadmin reads user activity_redirects DENIED', fsEngine.checkListQuery('users/uid-g2/activity_redirects', [], ctx('subadmin')).allowed === false);
  check('harsh: anon lists trustedDomains DENIED', fsEngine.checkListQuery('trustedDomains/main/hosts', [], { auth: null, now: NOWA, docs: D }).allowed === false);
  check('harsh: grade-2 user update optimization/main DENIED', fsEngine.checkUpdate('optimization/main', D['optimization/main'], mkOptDoc('uid-g2', NOWA + 1), ctx('g2')).allowed === false);
  check('harsh: subadmin update optimization/main DENIED', fsEngine.checkUpdate('optimization/main', D['optimization/main'], mkOptDoc('uid-sub', NOWA + 1), ctx('subadmin')).allowed === false);
}

/* ═══════════════════════════════════════════════════════════════════════
   optimization/main (#18021): public read; admin-only validated write; harsh invalid shapes
   ═══════════════════════════════════════════════════════════════════════ */
function runOptimizationSimulation(fsEngine) {
  setGroup('fs:optimization');
  const NOWO = Date.now();
  const BASE = buildFsSeed().docs;
  const D = clone(BASE);
  D['optimization/main'] = mkOptDoc('uid-admin', NOWO);
  D['optimization/other'] = mkOptDoc('uid-admin', NOWO);
  const AUTH = {
    anon: null,
    admin: { uid: 'uid-admin', token: { email: EMAILS['uid-admin'] } },
    subadmin: { uid: 'uid-sub', token: { email: EMAILS['uid-sub'] } },
    user: { uid: 'uid-user', token: { email: EMAILS['uid-user'] } },
    pending: { uid: 'uid-pending', token: { email: EMAILS['uid-pending'] } },
  };
  const ctx = (roleKey, docs) => ({ auth: AUTH[roleKey], now: NOWO, docs: docs || D });
  const get = (roleKey, p, docs) => fsEngine.checkGet(p, ctx(roleKey, docs)).allowed;
  const create = (roleKey, p, data, docs) => fsEngine.checkCreate(p, data, ctx(roleKey, docs)).allowed;
  const update = (roleKey, p, after, docs) => { const dd = docs || D; return fsEngine.checkUpdate(p, dd[p], after, ctx(roleKey, dd)).allowed; };
  const del = (roleKey, p, docs) => { const dd = docs || D; return fsEngine.checkDelete(p, dd[p], ctx(roleKey, dd)).allowed; };
  const expect = (name, actual, expected) => check(name, actual === expected, 'expected ' + expected + ' got ' + actual);
  const noMain = () => { const dd = clone(D); delete dd['optimization/main']; return dd; };
  const lvl = (i, p, ti, tp) => ({ manualInitial: i, manualPage: p, activityInitial: ti || i, activityPage: tp || p, sharesInitial: ti || i, sharesPage: tp || p });
  const withPresets = (patch) => { const d = mkOptDoc('uid-admin', NOWO); Object.assign(d.presets, patch); return d; };
  const withForce = (force) => mkOptDoc('uid-admin', NOWO, { force: Object.assign(mkOptDoc('uid-admin', NOWO).force, force) });
  const editP = (patch) => { const d = mkOptDoc('uid-admin', NOWO); for (const k in patch) d.presets.medium[k] = patch[k]; return d; };
  const editForceCustom = (patch) => { const c = Object.assign(lvl(5, 3, 4, 2), patch); return withForce({ active: true, mode: 'custom', custom: c, startedAt: NOWO, by: 'uid-admin' }); };

  // ── public read (works signed out; any signed-in role incl. pending) ──
  expect('anon get optimization/main allowed (public read)', get('anon', 'optimization/main'), true);
  expect('plain user get optimization/main allowed', get('user', 'optimization/main'), true);
  expect('subadmin get optimization/main allowed', get('subadmin', 'optimization/main'), true);
  expect('pending get optimization/main allowed', get('pending', 'optimization/main'), true);
  expect('admin get optimization/main allowed', get('admin', 'optimization/main'), true);
  expect('anon get optimization/other DENIED (only docId main is readable)', get('anon', 'optimization/other'), false);

  // ── admin create / update / delete with the exact valid shape ──
  expect('admin create optimization/main (valid shape, fresh project) allowed', create('admin', 'optimization/main', mkOptDoc('uid-admin', NOWO), noMain()), true);
  expect('admin update optimization/main (valid shape) allowed', update('admin', 'optimization/main', mkOptDoc('uid-admin', NOWO + 1, { defaultLevel: 'strong' })), true);
  expect('admin update force event ON preset level allowed', update('admin', 'optimization/main', withForce({ active: true, mode: 'level', level: 'strong', startedAt: NOWO, message: 'Exam week' })), true);
  expect('admin update force event ON custom values allowed', update('admin', 'optimization/main', withForce({ active: true, mode: 'custom', custom: lvl(5, 3, 4, 2), startedAt: NOWO })), true);
  expect('admin update force event OFF (endedAt set) allowed', update('admin', 'optimization/main', withForce({ active: false, endedAt: NOWO })), true);
  expect('admin update preset bounds 1 and 2000 allowed', update('admin', 'optimization/main', withPresets({ weak: lvl(1, 1), strong: lvl(2000, 2000) })), true);
  expect('admin delete optimization/main allowed', del('admin', 'optimization/main'), true);
  expect('admin create optimization/other DENIED (docId must be main)', create('admin', 'optimization/other2', mkOptDoc('uid-admin', NOWO)), false);

  // ── exact client payloads (admin.js buildOptPayload) are accepted AND stay inside the
  //    Cloud Firestore 1,000-expression budget (this is the production save bug regression guard) ──
  const NOWP = Date.now();
  const clientPayloads = {
    'save presets (defaultLevel strong, medium 40/25, manual 35/20)': {
      version: 1, defaultLevel: 'strong',
      presets: { weak: lvl(120, 60, 80, 40), medium: { manualInitial: 35, manualPage: 20, activityInitial: 20, activityPage: 15, sharesInitial: 20, sharesPage: 15 }, strong: lvl(12, 8, 8, 6) },
      force: { active: false, mode: 'level', level: 'medium', custom: {}, startedAt: 0, endedAt: 0, by: '', message: '' },
      updatedAt: NOWP, updatedBy: 'uid-admin',
    },
    'force-start level strong': {
      version: 1, defaultLevel: 'medium', presets: mkOptDoc('uid-admin', NOWP).presets,
      force: { active: true, mode: 'level', level: 'strong', custom: {}, startedAt: NOWP, endedAt: 0, by: 'uid-admin', message: 'Exam week' },
      updatedAt: NOWP, updatedBy: 'uid-admin',
    },
    'force-start custom 5/3 (per-tab 4/2)': {
      version: 1, defaultLevel: 'medium', presets: mkOptDoc('uid-admin', NOWP).presets,
      force: { active: true, mode: 'custom', level: 'medium', custom: lvl(5, 3, 4, 2), startedAt: NOWP, endedAt: 0, by: 'uid-admin', message: 'Exam week: light mode' },
      updatedAt: NOWP, updatedBy: 'uid-admin',
    },
    'force-stop (active false, endedAt set, level/message kept)': {
      version: 1, defaultLevel: 'medium', presets: mkOptDoc('uid-admin', NOWP).presets,
      force: { active: false, mode: 'level', level: 'strong', custom: {}, startedAt: NOWP - 1000, endedAt: NOWP, by: 'uid-admin', message: 'Exam week' },
      updatedAt: NOWP, updatedBy: 'uid-admin',
    },
    'reset to built-in defaults': {
      version: 1, defaultLevel: 'medium', presets: mkOptDoc('uid-admin', NOWP).presets,
      force: { active: false, mode: 'level', level: 'medium', custom: {}, startedAt: 0, endedAt: 0, by: '', message: '' },
      updatedAt: NOWP, updatedBy: 'uid-admin',
    },
  };
  Object.keys(clientPayloads).forEach((k) => {
    const c2 = ctx('admin');
    const res = fsEngine.checkUpdate('optimization/main', D['optimization/main'], clientPayloads[k], c2);
    check('client payload ALLOWED + within expression budget — ' + k + ' (' + res.exprCount + ' expr)', res.allowed === true && res.exprCount <= 900, JSON.stringify(res));
  });
  (function () {
    const res = fsEngine.checkCreate('optimization/main', clientPayloads['reset to built-in defaults'], ctx('admin', noMain()));
    check('client payload ALLOWED on first save (set() creates optimization/main) + within expression budget (' + res.exprCount + ' expr)', res.allowed === true && res.exprCount <= 900, JSON.stringify(res));
  })();
  // after a custom force is active, a plain preset save keeps force.custom validated within budget
  (function () {
    const before = clientPayloads['force-start custom 5/3 (per-tab 4/2)'];
    const after = clone(before); after.presets.medium.manualInitial = 36; after.updatedAt = NOWP + 1;
    const res = fsEngine.checkUpdate('optimization/main', before, after, ctx('admin'));
    check('save presets while a custom force is active ALLOWED + within expression budget (' + res.exprCount + ' expr)', res.allowed === true && res.exprCount <= 900, JSON.stringify(res));
  })();

  // ── non-admin writes are all denied ──
  const validNew = mkOptDoc('uid-user', NOWO);
  expect('plain user create optimization/main DENIED', create('user', 'optimization/main', validNew, noMain()), false);
  expect('plain user update optimization/main DENIED', update('user', 'optimization/main', mkOptDoc('uid-user', NOWO + 1)), false);
  expect('plain user delete optimization/main DENIED', del('user', 'optimization/main'), false);
  expect('subadmin create optimization/main DENIED', create('subadmin', 'optimization/main', mkOptDoc('uid-sub', NOWO), noMain()), false);
  expect('subadmin update optimization/main DENIED', update('subadmin', 'optimization/main', mkOptDoc('uid-sub', NOWO + 1)), false);
  expect('subadmin delete optimization/main DENIED', del('subadmin', 'optimization/main'), false);
  expect('pending create optimization/main DENIED', create('pending', 'optimization/main', mkOptDoc('uid-pending', NOWO), noMain()), false);
  expect('anon create optimization/main DENIED', create('anon', 'optimization/main', mkOptDoc('uid-admin', NOWO), noMain()), false);
  expect('anon delete optimization/main DENIED', del('anon', 'optimization/main'), false);

  // ── invalid shapes (admin) are denied ──
  const bad = (name, doc) => expect('admin invalid write DENIED — ' + name, update('admin', 'optimization/main', doc), false);
  bad('missing force key', (() => { const d = mkOptDoc('uid-admin', NOWO); delete d.force; return d; })());
  bad('missing presets key', (() => { const d = mkOptDoc('uid-admin', NOWO); delete d.presets; return d; })());
  bad('missing version', (() => { const d = mkOptDoc('uid-admin', NOWO); delete d.version; return d; })());
  bad('extra top-level key', mkOptDoc('uid-admin', NOWO, { extra: true }));
  bad('version 2', mkOptDoc('uid-admin', NOWO, { version: 2 }));
  bad('version float 1.0 is int? (1.5 rejected)', mkOptDoc('uid-admin', NOWO, { version: 1.5 }));
  bad('defaultLevel not in enum', mkOptDoc('uid-admin', NOWO, { defaultLevel: 'turbo' }));
  bad('presets missing strong', (() => { const d = mkOptDoc('uid-admin', NOWO); delete d.presets.strong; return d; })());
  bad('presets has the removed off level', (() => { const d = mkOptDoc('uid-admin', NOWO); d.presets.off = lvl(1000, 1000); return d; })());
  bad('presets extra level', (() => { const d = mkOptDoc('uid-admin', NOWO); d.presets.ultra = clone(d.presets.strong); return d; })());
  bad('preset level not a map', withPresets({ medium: 5 }));
  bad('preset manualInitial 0', editP({ manualInitial: 0 }));
  bad('preset manualInitial 2001', editP({ manualInitial: 2001 }));
  bad('preset manualPage 0', editP({ manualPage: 0 }));
  bad('preset sharesPage 2001', editP({ sharesPage: 2001 }));
  bad('preset activityInitial string "20"', editP({ activityInitial: '20' }));
  bad('preset activityPage float 15.5', editP({ activityPage: 15.5 }));
  bad('preset missing sharesPage', (() => { const d = mkOptDoc('uid-admin', NOWO); delete d.presets.medium.sharesPage; return d; })());
  bad('preset extra key', editP({ extra: 1 }));
  bad('force missing message', (() => { const d = mkOptDoc('uid-admin', NOWO); delete d.force.message; return d; })());
  bad('force extra key', withForce({ extra: 1 }));
  bad('force active not bool', withForce({ active: 'yes' }));
  bad('force mode bad enum', withForce({ mode: 'preset' }));
  bad('force level bad enum', withForce({ level: 'turbo' }));
  bad('force message 201 chars', withForce({ message: 'x'.repeat(201) }));
  bad('force by 129 chars', withForce({ by: 'u'.repeat(129) }));
  bad('force custom mode with empty custom map', withForce({ mode: 'custom', custom: {} }));
  bad('force level mode with non-empty custom map', withForce({ mode: 'level', custom: lvl(5, 3, 4, 2) }));
  bad('force custom values out of range', editForceCustom({ manualInitial: 0 }));
  bad('force custom missing sharesPage', (() => { const c = lvl(5, 3, 4, 2); delete c.sharesPage; return withForce({ active: true, mode: 'custom', custom: c, startedAt: NOWO }); })());
  bad('force custom extra key', editForceCustom({ extra: 1 }));
  bad('force custom string value', editForceCustom({ manualPage: '3' }));
  bad('updatedBy not own uid', mkOptDoc('uid-admin2', NOWO));
  bad('updatedAt 0', mkOptDoc('uid-admin', 0, { updatedAt: 0 }));
  bad('updatedAt far future', mkOptDoc('uid-admin', NOWO, { updatedAt: NOWO + 600000 }));
  expect('admin create invalid shape DENIED', create('admin', 'optimization/main', mkOptDoc('uid-admin', NOWO, { version: 9 }), noMain()), false);
  expect('admin delete optimization/other DENIED (docId-scoped delete, only main)', del('admin', 'optimization/other'), false);
}

/* ═══════════════════════════════════════════════════════════════════════
   Expression budget (real Cloud Firestore: max 1,000 expressions per decision)
   ═══════════════════════════════════════════════════════════════════════ */
function runExpressionBudgetSimulation(fsEngine) {
  setGroup('fs:expr_budget');
  const NOWE = Date.now();
  // (a) self-test: the engine really enforces the 1,000-expression cap
  const bigChain = Array.from({ length: 260 }, (_, i) => "'" + ('k' + i) + "' == '" + ('k' + i) + "'").join(' && ');
  const smallChain = Array.from({ length: 10 }, (_, i) => "'k' == 'k'").join(' && ');
  const mkSnippet = (cond) => ["rules_version = '2';", 'service cloud.firestore {', '  match /databases/{database}/documents {', '    match /x/{id} {', '      allow create: if ' + cond + ';', '    }', '  }', '}'].join('\n');
  const rOver = FS.createEngine(mkSnippet(bigChain)).checkCreate('x/1', { a: 1 }, { auth: null, now: NOWE, docs: {} });
  check('expression-limit self-test: a condition over 1,000 expressions is DENIED with exprLimit (real Firestore behaviour)', rOver.allowed === false && rOver.exprLimit === true && rOver.exprCount > 1000, JSON.stringify(rOver));
  const rSmall = FS.createEngine(mkSnippet(smallChain)).checkCreate('x/1', { a: 1 }, { auth: null, now: NOWE, docs: {} });
  check('expression-limit self-test: a small condition is allowed and reports its expression count', rSmall.allowed === true && rSmall.exprCount > 0 && rSmall.exprCount < 100, JSON.stringify(rSmall));
  // (b) the old optimization validator shape (~1,480 expressions) would be denied — proof the fix was needed
  const OLD = [
    "rules_version = '2';", 'service cloud.firestore {', '  match /databases/{database}/documents {',
    '    function optBatch(b) { return b is map && b.keys().hasAll([\'initial\', \'page\']) && b.keys().hasOnly([\'initial\', \'page\']) && b.initial is int && b.initial >= 1 && b.initial <= 2000 && b.page is int && b.page >= 1 && b.page <= 2000; }',
    '    function optTabs(t) { return t is map && t.keys().hasAll([\'manual\', \'activity\', \'shares\']) && t.keys().hasOnly([\'manual\', \'activity\', \'shares\']) && optBatch(t.get(\'manual\', null)) && optBatch(t.get(\'activity\', null)) && optBatch(t.get(\'shares\', null)); }',
    '    function optLevel(l) { return l is map && l.keys().hasAll([\'initial\', \'page\', \'tabs\']) && l.keys().hasOnly([\'initial\', \'page\', \'tabs\']) && l.initial is int && l.initial >= 1 && l.initial <= 2000 && l.page is int && l.page >= 1 && l.page <= 2000 && optTabs(l.tabs); }',
    '    match /o/{id} { allow update: if optLevel(request.resource.data.a) && optLevel(request.resource.data.b) && optLevel(request.resource.data.c) && optLevel(request.resource.data.d); }',
    '  }', '}'
  ].join('\n');
  const mkOldLv = (i, p) => ({ initial: i, page: p, tabs: { manual: { initial: i, page: p }, activity: { initial: i, page: p }, shares: { initial: i, page: p } } });
  const rOld = FS.createEngine(OLD).checkUpdate('o/1', { a: mkOldLv(1, 1), b: mkOldLv(1, 1), c: mkOldLv(1, 1), d: mkOldLv(1, 1) }, { a: mkOldLv(1, 1), b: mkOldLv(1, 1), c: mkOldLv(1, 1), d: mkOldLv(1, 1) }, { auth: null, now: NOWE, docs: {} });
  check('expression-limit regression proof: the old 4-level x tabs optimization validator shape is denied by the cap', rOld.allowed === false && rOld.exprLimit === true, JSON.stringify({ allowed: rOld.allowed, exprCount: rOld.exprCount }));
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
  if (fsInfo.engine) {
    runFsSimulation(fsInfo.engine); runAuditFixRegressionSimulation(fsInfo.engine); runGradeMatrixSimulation(fsInfo.engine); runQueryProofSimulation(fsInfo.engine); runAdminAccessSweep(fsInfo.engine); runOptimizationSimulation(fsInfo.engine); runExpressionBudgetSimulation(fsInfo.engine);
    const ex = fsInfo.engine.exprStats();
    setGroup('fs:expr_budget');
    check('expression budget: every allowed decision in the whole simulation stayed <= 900 expressions (max ' + ex.maxAllowed + ', Cloud Firestore cap 1,000)', ex.maxAllowed <= 900, JSON.stringify(ex));
    check('expression budget: no decision in the whole simulation went past 1,000 expressions (max evaluated ' + ex.maxEvaluated + ')', ex.maxEvaluated <= 1000, JSON.stringify(ex));
  }

  console.log('\n── Results by group ──');
  Object.keys(groups).forEach((g) => {
    const gg = groups[g];
    console.log('  ' + g.padEnd(22) + ' ' + gg.pass + '/' + (gg.pass + gg.fail) + (gg.fail ? '  FAIL ' + gg.fail : ''));
  });
  console.log('\nTOTAL: ' + totalPass + '/' + (totalPass + totalFail) + ' passed, ' + totalFail + ' failed');

  if (JSON_OUT) {
    fs.writeFileSync(JSON_OUT, JSON.stringify({
      generatedAt: new Date().toISOString(), fsPath: FS_PATH, fsBytes: fsInfo.size,
      exprStats: fsInfo.engine ? fsInfo.engine.exprStats() : null,
      passed: totalPass, failed: totalFail, groups, failures,
    }, null, 2));
  }
  process.exit(totalFail ? 1 : 0);
}

main();

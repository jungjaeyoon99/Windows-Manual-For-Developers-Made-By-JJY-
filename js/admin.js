/* ==========================================================================
   Windows Manual For Developers — js/admin.js  (/admin/)
   Admin + subadmin console (vertical sidebar tabs).
   · firebaseConfig embedded inline here (no separate firebase-config.js).
   · Cloud Firestore ONLY: roles/{uid}, users/{uid}, siteControl/state,
     shareQuota/{uid}/days/{date}, shareLinks/{shareId}, posts, logs.
   · Sub-admin: minimal moderation — no hard delete, no role changes,
     no site lockdown / read-only, no daily share limit editing,
     no touching admin/sub-admin accounts, no self-approval.
   · Admin can self-approve their own pending/rejected account
     (status -> approved, approvedBy = own uid).
   ========================================================================== */
(function () {
  'use strict';

  const firebaseConfig = {
    apiKey: "AIzaSyBwHCELTBpXhR522e_a0Et4dkox_kO0nGU",
    authDomain: "windows-manual-for-developers.firebaseapp.com",
    projectId: "windows-manual-for-developers",
    storageBucket: "windows-manual-for-developers.firebasestorage.app",
    messagingSenderId: "654126643210",
    appId: "1:654126643210:web:2a10df98a1ab86eeaa87f3",
    measurementId: "G-8Y0FWE6YRE"
  };
  if (typeof firebase === 'undefined') { console.error('[WM Admin] Firebase SDK failed to load'); return; }
  if (!firebase.apps.length) firebase.initializeApp(firebaseConfig);
  const auth = firebase.auth();
  const fdb = firebase.firestore();

  const $ = (s, r) => (r || document).querySelector(s);
  const $$ = (s, r) => Array.prototype.slice.call((r || document).querySelectorAll(s));
  function esc(s) {
    return String(s === undefined || s === null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function getCookie(name) { const m = document.cookie.match(new RegExp('(?:^|; )' + name + '=([^;]*)')); return m ? decodeURIComponent(m[1]) : ''; }
  function setCookie(name, value, maxAge) { document.cookie = name + '=' + encodeURIComponent(value) + '; path=/; SameSite=Lax' + (maxAge ? '; max-age=' + maxAge : ''); }
  function localDateStr(d) { const dt = d || new Date(); return dt.getFullYear() + '-' + String(dt.getMonth() + 1).padStart(2, '0') + '-' + String(dt.getDate()).padStart(2, '0'); }
  function fmtDate(ms) { if (!ms) return '—'; try { return new Date(Number(ms)).toLocaleString(state.lang === 'ko' ? 'ko-KR' : 'en-US', { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }); } catch (e) { return String(ms); } }
  function toLocalInput(ms) {
    if (!ms) return '';
    const d = new Date(Number(ms));
    const pad = (n) => String(n).padStart(2, '0');
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + 'T' + pad(d.getHours()) + ':' + pad(d.getMinutes());
  }
  const ua400 = () => String(navigator.userAgent || '').slice(0, 400);

  /* ── i18n ── */
  const I18N = {
    en: {
      'adm.title': 'Admin Console', 'adm.signinSub': 'Sign in with an admin or sub-admin account.', 'adm.email': 'Email', 'adm.password': 'Password', 'adm.signIn': 'Sign In',
      'adm.backToManual': '← Back to Manual', 'adm.deniedTitle': 'Access denied', 'adm.deniedText': 'This console is only available to administrators and sub-admins.',
      'adm.signOut': 'Sign Out', 'adm.refresh': '⟳ Refresh',
      'adm.nav.overview': 'Overview', 'adm.nav.users': 'Users & Approvals', 'adm.nav.permissions': 'Permissions & Restrictions', 'adm.nav.posts': 'Posts Moderation',
      'adm.nav.shares': 'Share Links & Quota', 'adm.nav.sitecontrol': 'Site Control', 'adm.nav.activity': 'Activity', 'adm.nav.audit': 'Audit Logs', 'adm.nav.trash': 'Trash & Hard Delete', 'adm.nav.seed': 'Seed & Export', 'adm.nav.taxonomy': 'Categories & Shells', 'adm.nav.domains': 'Domains', 'adm.nav.optimization': 'Optimization',
      'adm.sectionDenied': 'Access denied — your role cannot open this section.',
      'adm.subadmin.usersOnly': 'Sub-admins can only review signups (Users & Approvals) and moderate posts (Posts Moderation).',
      'adm.stat.totalPosts': 'Total posts', 'adm.stat.livePosts': 'Live posts', 'adm.stat.totalUsers': 'Total users', 'adm.stat.pending': 'Pending approvals',
      'adm.stat.approved': 'Approved users', 'adm.stat.shareLinks': 'Share links', 'adm.stat.clicks': 'Share clicks', 'adm.stat.logs': 'Audit logs',
      'adm.recentLogs': 'Recent audit logs', 'adm.siteStatus': 'Site status', 'adm.readOnly': 'Read-Only', 'adm.lockdown': 'Lockdown', 'adm.autoApprove': 'Auto-approve signups', 'adm.dailyLimit': 'Daily share limit', 'adm.on': 'ON', 'adm.off': 'OFF',
      'adm.searchUsers': 'Search users by email or name…', 'adm.searchPosts': 'Search posts…', 'adm.searchLogs': 'Search logs…',
      'adm.filter.all': 'All', 'adm.filter.pending': 'Pending', 'adm.filter.approved': 'Approved', 'adm.filter.rejected': 'Rejected', 'adm.filter.live': 'Live', 'adm.filter.deleted': 'Deleted',
      'adm.col.user': 'User', 'adm.col.role': 'Role', 'adm.col.status': 'Status', 'adm.col.created': 'Created', 'adm.col.actions': 'Actions', 'adm.col.title': 'Title', 'adm.col.author': 'Author', 'adm.col.shell': 'Shell', 'adm.col.updated': 'Updated',
      'adm.approve': 'Approve', 'adm.reject': 'Reject', 'adm.pending': 'Pending', 'adm.view': 'View', 'adm.softDelete': 'Soft delete', 'adm.restore': 'Restore', 'adm.hardDelete': 'Hard delete', 'adm.copyLink': 'Copy link', 'adm.copy': 'Copy',
      'adm.userPending': 'User set back to pending.', 'adm.permLink': 'Permissions →', 'adm.view.list': 'List view', 'adm.view.excel': 'Excel edit',
      'adm.excel.title': 'Excel / Spreadsheet Edit', 'adm.excel.hint': 'Edit cells inline — Tab moves to the next cell, Enter jumps to the next row in the same column. Nothing is saved until you press Save changes.',
      'adm.excel.email': 'Email / UID', 'adm.excel.displayName': 'Display name', 'adm.excel.lang': 'Lang', 'adm.excel.restrictions': 'Restrictions', 'adm.excel.timeout': 'Timeout until',
      'adm.excel.canCreate': 'Create', 'adm.excel.canShare': 'Share', 'adm.excel.canEditOwn': 'Edit own', 'adm.excel.banned': 'Banned',
      'adm.excel.save': 'Save changes', 'adm.excel.saveN': 'Save changes ({n})', 'adm.excel.discard': 'Discard', 'adm.excel.noChanges': 'No changes to save yet.', 'adm.excel.saved': 'Saved {n} user(s).', 'adm.excel.failed': 'Saved {ok} user(s); {fail} failed.',
      'adm.excel.exportCsv': '⬇ Export CSV', 'adm.excel.pasteCsv': '📋 Paste CSV', 'adm.excel.pasteTitle': 'Paste CSV / TSV rows',
      'adm.excel.pasteHint': 'One user per line: email-or-uid, displayName, status (pending|approved|rejected), lang (en|ko), canCreate, canShare, canEditOwn, banned (true|false), timeoutUntil (YYYY-MM-DDTHH:mm or epoch ms; blank = none). Tab (Excel copy) or comma separated. Values are staged as edits — press Save changes to write them.',
      'adm.excel.pasteApply': 'Stage rows', 'adm.excel.pasteDone': 'Staged {n} row(s). Review and press Save changes.', 'adm.excel.pasteNone': 'No matching user rows found in the pasted text.',
      'adm.excel.errDisplayName': 'Display name must be 1–60 characters.', 'adm.excel.errTimeout': 'Timeout must be a valid date/time.', 'adm.excel.errStatus': 'Status must be pending, approved, or rejected.', 'adm.excel.errLang': 'Language must be en or ko.',
      'adm.excel.adminOnly': 'Restrictions, display name, language and timeout are admin-only — sub-admins can only change status of plain user accounts.', 'adm.excel.locked': 'Read-only for your role', 'adm.excel.rows': '{n} rows',
      'adm.tax.title': 'Categories & Shells', 'adm.tax.hint': 'Admin-managed taxonomy. The Manual page filter pills and the Create/Edit editor dropdowns read this list. Soft-removed entries stay in Firestore and can be restored. Built-in defaults are the fallback until you save.',
      'adm.tax.categories': 'Categories', 'adm.tax.shells': 'Shell types', 'adm.tax.id': 'ID', 'adm.tax.en': 'Label (EN)', 'adm.tax.ko': 'Label (KO)', 'adm.tax.add': '+ Add', 'adm.tax.save': 'Save taxonomy', 'adm.tax.saved': 'Saved {n} taxonomy entries.',
      'adm.tax.softRemove': 'Remove', 'adm.tax.restore': 'Restore', 'adm.tax.removed': 'removed', 'adm.tax.builtin': 'default', 'adm.tax.newId': 'new id (a-z, 0-9, -, _)', 'adm.tax.unsaved': 'Unsaved changes',
      'adm.tax.errId': 'ID must be lowercase letters, digits, “-” or “_” (1–30 chars).', 'adm.tax.errDup': 'Duplicate ID: {id}', 'adm.tax.errLabel': 'EN and KO labels are required (max 60 chars).', 'adm.tax.errNone': 'Fix the validation errors before saving.', 'adm.tax.up': 'Move up', 'adm.tax.down': 'Move down',
      'adm.seed.customTitle': 'Custom Seed Official Posts', 'adm.seed.customText': 'Pick only the official posts you want to seed. Selected posts are written to Cloud Firestore with you (the signed-in admin) as the author (authorUid = your UID). Existing posts are skipped unless Overwrite is checked.',
      'adm.seed.customButton': '🎯 Custom Seed Official Posts', 'adm.seed.selectAll': 'Select all', 'adm.seed.selectNone': 'Select none', 'adm.seed.selected': '{n} selected', 'adm.seed.run': 'Seed selected posts', 'adm.seed.noneSelected': 'Select at least one post.',
      'adm.seed.searchPh': 'Search by title, ID, category or tag…', 'adm.seed.shown': '{shown} of {total} shown',
      'adm.seed.customDone': 'Seeded {written} of {selected} selected posts, skipped {skipped}.', 'adm.seed.exists': 'exists', 'adm.seed.authorNote': 'Seeded posts are authored by the signed-in admin (authorUid = your UID, isSeed = true).',
      'adm.email': 'Email',
      'adm.noUsers': 'No users match.', 'adm.noPosts': 'No posts yet.', 'adm.noLogs': 'No logs yet.', 'adm.noLinks': 'No share links yet.', 'adm.noTrash': 'Trash is empty.',
      'adm.subadminNote': 'Sub-admin accounts cannot modify admin or sub-admin accounts.',
      'adm.perm.selectUser': 'Select user', 'adm.perm.roleNote': 'Roles are managed in Firebase Console only (Firestore roles/{uid} — only admin / subadmin entries exist; everyone else is a regular user). Clients can never write roles.',
      'adm.perm.canCreate': 'Can create posts', 'adm.perm.canShare': 'Can share links', 'adm.perm.canEditOwn': 'Can edit own posts', 'adm.perm.banned': 'Banned', 'adm.perm.timeout': 'Timeout until',
      'adm.perm.save': 'Save restrictions', 'adm.perm.saved': 'Restrictions saved.', 'adm.perm.blocked': 'You cannot modify this account.',
      'adm.shares.limitTitle': 'Daily share limit', 'adm.shares.limitHint': 'Maximum number of share links each user can create per day (0–100). Admin only. Admin and sub-admin accounts are unlimited.',
      'adm.shares.saveLimit': 'Save limit', 'adm.shares.limitSaved': 'Daily share limit saved.', 'adm.shares.subadminReadonly': 'Only admins can change the daily share limit.',
      'adm.shares.links': 'Share links', 'adm.shares.quotaToday': 'Quota used today', 'adm.shares.clicks': 'clicks', 'adm.shares.creator': 'Creator', 'adm.shares.post': 'Post',
      'adm.sc.readOnlyTitle': 'Read-Only mode', 'adm.sc.readOnlyText': 'Blocks creating, editing and sharing for everyone (UI + rules).',
      'adm.sc.lockdownTitle': 'Full Lockdown', 'adm.sc.lockdownText': 'Shows a maintenance wall to non-staff users (UI + rules). Admins keep access.',
      'adm.sc.autoTitle': 'Auto-approve signups', 'adm.sc.autoText': 'New accounts become approved immediately instead of waiting for review.',
      'adm.sc.limitTitle': 'Daily share limit', 'adm.sc.limitText': 'Share links each user may create per day.',
      'adm.sc.msgTitle': 'Maintenance message', 'adm.sc.msgText': 'Shown on the lockdown screen.',
      'adm.sc.save': 'Save site control', 'adm.sc.saved': 'Site control saved.',
      'adm.logs.action': 'Action', 'adm.logs.actor': 'Actor', 'adm.logs.target': 'Target', 'adm.logs.meta': 'Meta', 'adm.logs.cookie': 'Cookie ID',
      'adm.trash.posts': 'Deleted posts', 'adm.trash.links': 'Deleted share links',
      'adm.reauth.title': 'Confirm password to hard delete', 'adm.reauth.text': 'Permanent deletion cannot be undone. Enter your password to re-authenticate.',
      'adm.reauth.password': 'Your password', 'adm.reauth.confirm': 'Re-authenticate & hard delete', 'adm.reauth.wrong': 'Wrong password. Nothing was deleted.', 'adm.reauth.done': 'Permanently deleted.', 'adm.reauth.failed': 'Re-authentication or deletion failed.',
      'adm.seed.title': 'Seed official posts', 'adm.seed.text': 'Loads seed/initial-posts.json and writes the {n} official posts into Cloud Firestore. Existing posts are skipped unless Overwrite is checked.',
      'adm.seed.overwrite': 'Overwrite existing posts', 'adm.seed.button': '🌱 Seed Official Posts', 'adm.seed.done': 'Seeded {written} posts, skipped {skipped}.', 'adm.seed.failed': 'Seed failed.',
      'adm.export.title': 'Export data', 'adm.export.text': 'Download posts, users, logs, and activity as JSON or CSV.',
      'adm.export.posts': 'Posts', 'adm.export.users': 'Users', 'adm.export.logs': 'Audit logs', 'adm.export.activity': 'Activity',
      'adm.action.denied': 'You do not have permission for this action.', 'adm.action.failed': 'Action failed. Please try again.', 'adm.action.done': 'Done.',
      'adm.userApproved': 'User approved.', 'adm.userRejected': 'User rejected.', 'adm.postSoftDeleted': 'Post soft-deleted (restorable from Trash).', 'adm.postRestored': 'Post restored.',
      'adm.linkSoftDeleted': 'Share link soft-deleted.', 'adm.linkRestored': 'Share link restored.', 'adm.linkCopied': 'Link copied!', 'adm.deletedBadge': 'Deleted', 'adm.cancel': 'Cancel',
      'adm.self.title': 'Your admin account is not approved yet', 'adm.self.text': 'Your account status is “{status}”. As an admin you can approve your own account (approvedBy = your own UID).',
      'adm.self.button': '✓ Approve my account (self-approve)', 'adm.self.done': 'Your account is now approved (self-approved).', 'adm.self.denied': 'Only an admin can self-approve.',
      'adm.approvedBy': 'Approved by', 'adm.approvedBySelf': '(self)', 'adm.approvedByAuto': 'auto-approved', 'adm.notApproved': 'not approved', 'adm.approvedAt': 'Approved at',
      'adm.adminImmutable': 'Admin · immutable', 'adm.locked': 'Locked',
      'adm.perm.adminLocked': 'Admin accounts are immutable — restrictions are locked in Firestore rules and cannot be changed by anyone (not even yourself or another admin).',
      'adm.shares.unlimited': 'Unlimited',
      'adm.act.hint': 'Admin-only view of every user’s copied codes, viewed posts, share visits and external link redirects (activity only — system audit logs live in their own Audit Logs tab). Soft-deleted rows can be restored; hard delete requires re-authentication.',
      'adm.act.tabAll': 'All', 'adm.act.tabCodes': 'Copied codes', 'adm.act.tabViews': 'Viewed posts', 'adm.act.tabVisits': 'Share visits', 'adm.act.tabRedirects': 'Redirects',
      'adm.act.allUsers': 'All users', 'adm.act.search': 'Search code, recovery code, post title, post ID, share ID, user-agent, action…',
      'adm.act.from': 'From', 'adm.act.to': 'To', 'adm.act.clear': 'Clear filters', 'adm.act.showDeleted': 'Show deleted', 'adm.act.refresh': '⟳ Refresh activity',
      'adm.act.count': 'Showing {n} of {m} entries', 'adm.act.loading': 'Loading all users’ activity…', 'adm.act.empty': 'No activity matches the current filters.',
      'adm.act.colTime': 'Time', 'adm.act.colUser': 'User', 'adm.act.colType': 'Type', 'adm.act.colDetails': 'Details', 'adm.act.colActions': 'Actions',
      'adm.act.kindCode': 'Copied code', 'adm.act.kindView': 'Viewed post', 'adm.act.kindVisit': 'Share visit', 'adm.act.kindLog': 'Audit log', 'adm.act.kindRedirect': 'Link redirect',
      'adm.act.redirTrusted': 'Trusted · direct', 'adm.act.redirConfirmed': 'Untrusted · confirmed', 'adm.act.redirBlocked': 'Blocked', 'adm.act.redirAdminOverride': 'Admin override',
      'adm.act.redirRule': 'Matched rule', 'adm.act.redirHost': 'Host', 'adm.act.redirMode': 'Mode',
      'adm.act.deletedBadge': 'Deleted', 'adm.act.softDelete': 'Soft delete', 'adm.act.restore': 'Restore', 'adm.act.hardDelete': 'Hard delete', 'adm.act.immutable': 'Immutable',
      'adm.act.softDeleted': 'Activity entry soft-deleted (restorable with Show deleted).', 'adm.act.restored': 'Activity entry restored.',
      'adm.act.hardDeleted': 'Activity entry permanently deleted.', 'adm.act.otherUser': 'another user',
      'adm.act.recovery': 'Recovery', 'adm.act.code': 'Code', 'adm.act.visitor': 'visitor', 'adm.act.creator': 'creator', 'adm.act.filterType': 'Activity type', 'adm.act.filterUser': 'User',
      'adm.aud.hint': 'Admin-only append-only system audit log. Every entry is immutable — there are no delete controls. Activity (copied codes, viewed posts, share visits) lives in its own Activity tab.',
      'adm.aud.tabAll': 'All', 'adm.aud.tabPost': 'Posts', 'adm.aud.tabUser': 'Users', 'adm.aud.tabShare': 'Shares', 'adm.aud.tabActivity': 'Activity', 'adm.aud.tabSettings': 'Settings', 'adm.aud.tabAuth': 'Auth', 'adm.aud.tabSecurity': 'Security',
      'adm.aud.allActors': 'All actors', 'adm.aud.anon': 'Anonymous', 'adm.aud.search': 'Search action, target, meta, actor, user-agent…',
      'adm.aud.from': 'From', 'adm.aud.to': 'To', 'adm.aud.clear': 'Clear filters', 'adm.aud.refresh': '⟳ Refresh logs',
      'adm.aud.count': 'Showing {n} of {m} entries', 'adm.aud.empty': 'No audit logs match the current filters.', 'adm.aud.loading': 'Loading audit logs…',
      'adm.aud.colTime': 'Time', 'adm.aud.colActor': 'Actor', 'adm.aud.colAction': 'Action', 'adm.aud.colTarget': 'Target', 'adm.aud.colMeta': 'Meta', 'adm.aud.colActions': 'Actions',
      'adm.aud.immutable': 'Immutable', 'adm.aud.filterActor': 'Actor', 'adm.aud.filterType': 'Action category',
      'adm.nav.grades': 'Grades',
      'adm.grades.title': 'Grade System (10 tiers)', 'adm.grades.hint': 'Admin is fixed at Grade 10 and Sub-admin at Grade 9 — neither can be changed. Regular users are assigned Grades 1–8 by an admin (new signups start at Grade 1). Set the display name of each grade; it appears in the user’s account settings, the Users table, graders and posts (e.g. “Grade 3+”). Empty names fall back to the defaults.',
      'adm.grades.grade': 'Grade', 'adm.grades.en': 'Name (EN)', 'adm.grades.ko': 'Name (KO)', 'adm.grades.placeholder': 'default: {name}',
      'adm.grades.fixedAdmin': 'Admin · fixed Grade 10', 'adm.grades.fixedSubadmin': 'Sub-admin · fixed Grade 9', 'adm.grades.readOnly': '1–8 · assigned by admin',
      'adm.grades.save': 'Save names', 'adm.grades.saved': 'Saved grade names.', 'adm.grades.errLen': 'Grade names must be at most 40 characters.', 'adm.grades.unsaved': 'Unsaved changes',
      'adm.col.grade': 'Grade', 'adm.col.visibility': 'Visibility',
      'adm.grade.user': 'Grade {g} · {name}', 'adm.grade.num': '{g} · {name}',
      'adm.grade.saved': 'Grade saved: {email} → {g} · {name}', 'adm.grade.failed': 'Could not change the grade.', 'adm.grade.adminOnly': 'Only an admin can change grades.',
      'adm.grade.lockedNote': 'Admin / Sub-admin grades are fixed (10 / 9) and cannot be changed.',
      'adm.sel.count': '{n} selected', 'adm.sel.all': 'Select all visible', 'adm.sel.none': 'Clear selection',
      'adm.bulk.title': 'Bulk actions', 'adm.bulk.hint': 'Every bulk action asks for your admin password (re-auth) before it is applied.',
      'adm.bulk.setGrade': 'Set grade', 'adm.bulk.apply': 'Apply', 'adm.bulk.none': 'Select at least one row first.',
      'adm.reauth.bulkTitle': 'Confirm password to apply bulk action', 'adm.reauth.bulkText': 'Bulk changes apply to every selected item at once. Enter your admin password to re-authenticate.',
      'adm.reauth.confirmApply': 'Re-authenticate & apply', 'adm.reauth.wrongBulk': 'Wrong password. Nothing was changed.', 'adm.reauth.wrongDelete': 'Wrong password. Nothing was deleted.',
      'adm.bulk.user.statusApproved': 'Approve selected', 'adm.bulk.user.statusRejected': 'Reject selected', 'adm.bulk.user.statusPending': 'Set selected to pending',
      'adm.bulk.user.gradeDone': 'Set {n} user(s) to {g} · {name}.', 'adm.bulk.user.statusDone': 'Updated status for {n} user(s).',
      'adm.bulk.user.summaryGrade': 'Set grade → {g} · {name} · {n} user(s)', 'adm.bulk.user.summaryStatus': 'Status → {s} · {n} user(s)',
      'adm.posts.bulkGrade': 'Set visibility grade', 'adm.posts.gradeBadge': 'Grade {n}+', 'adm.posts.bulkGradeBtn': 'Apply grade',
      'adm.posts.bulkDone': 'Set visibility to Grade {g}+ for {n} post(s).', 'adm.posts.gradeSet': 'Visibility saved: Grade {g}+', 'adm.posts.gradeFailed': 'Could not change visibility.',
      'adm.posts.backfill': 'Backfill missing minGrade → 1 ({n})', 'adm.posts.backfillDone': 'Backfilled {n} post(s) to Grade 1.',
      'adm.posts.bulkSoft': 'Soft delete selected', 'adm.posts.bulkSoftDone': 'Soft-deleted {n} post(s).',
      'adm.posts.summaryGrade': 'Visibility → Grade {g}+ · {n} post(s)', 'adm.posts.summarySoft': 'Soft delete · {n} post(s)',
      'adm.posts.summaryBackfill': 'Backfill minGrade → 1 · {n} post(s)',
      'adm.trash.bulkRestore': 'Restore selected', 'adm.trash.bulkGrade': 'Set visibility grade', 'adm.trash.bulkHard': 'Hard delete selected',
      'adm.trash.bulkRestoreDone': 'Restored {n} post(s).', 'adm.trash.bulkGradeDone': 'Set visibility to Grade {g}+ for {n} trashed post(s).', 'adm.trash.bulkHardDone': 'Permanently deleted {n} post(s).',
      'adm.trash.summaryRestore': 'Restore · {n} trashed post(s)', 'adm.trash.summaryGrade': 'Visibility → Grade {g}+ · {n} trashed post(s)', 'adm.trash.summaryHard': 'PERMANENTLY DELETE · {n} trashed post(s)',
      'adm.act.bulkSoft': 'Soft delete selected', 'adm.act.bulkRestore': 'Restore selected', 'adm.act.bulkHard': 'Hard delete selected',
      'adm.act.bulkSoftDone': 'Soft-deleted {n} activity entries.', 'adm.act.bulkRestoreDone': 'Restored {n} activity entries.', 'adm.act.bulkHardDone': 'Permanently deleted {n} activity entries.',
      'adm.act.summarySoft': 'Soft delete · {n} activity entries', 'adm.act.summaryRestore': 'Restore · {n} activity entries', 'adm.act.summaryHard': 'PERMANENTLY DELETE · {n} activity entries',
      'adm.excel.errGrade': 'Grade must be an integer from 1 to 8.',
      'adm.dom.hint': 'AdGuard DNS-style allow / block rules for every external tool and reference link. Scopes: Host only = the exact hostname; Subdomains only = sub.example.com only (NOT example.com); Host + subdomains = both. Precedence: exact match beats subdomain matches → longest matching parent host wins → blocked beats trusted on a tie → otherwise the ordinary warning popup. Subdomains are never matched unless the rule scope includes them. Admin only.',
      'adm.dom.testerTitle': 'Rule tester', 'adm.dom.testerPh': 'Paste a URL or hostname (e.g. https://docs.example.com/page)…',
      'adm.dom.testerEmpty': 'Type a URL or hostname to see which rule matches and what happens.', 'adm.dom.testerInvalid': 'Enter a valid http(s) URL or hostname.',
      'adm.dom.testerDirect': 'Direct redirect (no warning)', 'adm.dom.testerBlocked': 'Blocked (regular users cannot open; admin can override)', 'adm.dom.testerWarn': 'Warning popup (“Continue anyway”)',
      'adm.dom.testerMatched': 'Matched rule {pattern} · {action} · {scope} ({why})', 'adm.dom.testerNoMatch': 'No rule matches {host} → warning popup.',
      'adm.dom.testerWhyExact': 'exact host match', 'adm.dom.testerWhySub': 'subdomain match on {parent}',
      'adm.dom.addTitle': 'Add rule', 'adm.dom.domain': 'Domain or URL', 'adm.dom.domainPh': 'example.com or https://example.com/path',
      'adm.dom.action': 'Action', 'adm.dom.actionAllow': 'Allow (Trusted)', 'adm.dom.actionBlock': 'Block', 'adm.dom.scope': 'Scope',
      'adm.dom.scopeExact': 'Host only', 'adm.dom.scopeSub': 'Subdomains only', 'adm.dom.scopeInc': 'Host + subdomains',
      'adm.dom.note': 'Note (optional)', 'adm.dom.add': 'Add rule', 'adm.dom.preview': 'Rule preview',
      'adm.dom.errWildcard': 'Wildcards are not supported — enter an exact hostname (e.g. example.com, not *.example.com) and choose a scope instead.',
      'adm.dom.errInvalid': 'Enter a valid hostname such as example.com (lowercase letters, digits, dots and hyphens; no scheme or path).',
      'adm.dom.errDup': 'A rule for {host} with scope “{scope}” already exists ({status}). Use the actions in the table instead.',
      'adm.dom.errEmpty': 'Enter a domain or URL first.',
      'adm.dom.added': 'Rule added: {pattern}', 'adm.dom.failed': 'Could not save the rule.',
      'adm.dom.colPattern': 'Rule pattern', 'adm.dom.colHost': 'Host', 'adm.dom.colAction': 'Action', 'adm.dom.colScope': 'Scope', 'adm.dom.colNote': 'Note', 'adm.dom.colAddedBy': 'Added by', 'adm.dom.colDate': 'Date', 'adm.dom.colStatus': 'Status', 'adm.dom.colActions': 'Actions',
      'adm.dom.badgeTrusted': 'TRUSTED', 'adm.dom.badgeBlocked': 'BLOCKED', 'adm.dom.live': 'Live', 'adm.dom.deleted': 'Deleted',
      'adm.dom.all': 'All', 'adm.dom.statusLive': 'Live', 'adm.dom.statusDeleted': 'Deleted', 'adm.dom.statusAll': 'All', 'adm.dom.allScopes': 'All scopes', 'adm.dom.allActions': 'All actions',
      'adm.dom.search': 'Search host, pattern, note…', 'adm.dom.count': 'Showing {n} of {m} rules', 'adm.dom.empty': 'No domain rules match the current filters.',
      'adm.dom.switchToBlock': 'Block', 'adm.dom.switchToAllow': 'Allow', 'adm.dom.remove': 'Remove', 'adm.dom.restore': 'Restore', 'adm.dom.hardDelete': 'Hard delete',
      'adm.dom.policyDone': 'Rule action changed: {pattern} → {action}.', 'adm.dom.softDeleted': 'Rule soft-deleted (restorable).', 'adm.dom.restored': 'Rule restored.',
      'adm.dom.scopeChangeDone': 'Rule moved to scope “{scope}”: {pattern}', 'adm.dom.errTargetExists': 'A rule for {host} with scope “{scope}” already exists.',
      'adm.dom.scopeChangeConfirm': 'Move this rule to scope “{scope}”? The old rule document is removed.',
      'adm.dom.hardDeleted': 'Rule permanently deleted.',
      'adm.opt.hint': 'Progressive loading for the Manual list, My Activity and Shares — users load a small first batch, then more as they scroll. Tune each preset (off / weak / medium / strong) with per-tab batch sizes, choose the default level for new users, or force one level / custom values on everyone. Every save, force and reset requires admin re-authentication. Admin only.',
      'adm.opt.statusTitle': 'Current status',
      'adm.opt.docExists': 'Saved config found (optimization/main)', 'adm.opt.docMissing': 'No saved config yet — built-in defaults are in use until you save.',
      'adm.opt.updatedAt': 'Last updated', 'adm.opt.updatedBy': 'Updated by', 'adm.opt.version': 'Version',
      'adm.opt.forceNow': 'Active force event', 'adm.opt.forceNone': 'No force event active',
      'adm.opt.forceSummary': 'Force active · preset {level}', 'adm.opt.forceSummaryCustom': 'Force active · custom values',
      'adm.opt.forceBy': 'By {uid} · started {date}', 'adm.opt.forceMsg': 'Message: {msg}',
      'adm.opt.presetsTitle': 'Performance presets',
      'adm.opt.presetsHint': 'Initial = items rendered on first load · Per scroll = items added each time you scroll (or press Load more). Every value is a whole number from 1 to 2000. Per-tab values override the level default for Manual / My Activity / Shares.',
      'adm.opt.level.off': 'Off', 'adm.opt.level.weak': 'Weak', 'adm.opt.level.medium': 'Medium', 'adm.opt.level.strong': 'Strong',
      'adm.opt.offNote': 'Off always renders every item at once — its numbers are kept for rules consistency only.',
      'adm.opt.initial': 'Initial', 'adm.opt.page': 'Per scroll',
      'adm.opt.tab.manual': 'Manual', 'adm.opt.tab.activity': 'My Activity', 'adm.opt.tab.shares': 'Shares',
      'adm.opt.colTab': 'Tab', 'adm.opt.colInitial': 'Initial', 'adm.opt.colPage': 'Per scroll',
      'adm.opt.defaultTitle': 'Default level for new users', 'adm.opt.defaultHint': 'Used when a user has not picked their own performance mode.',
      'adm.opt.forceTitle': 'Force performance for everyone',
      'adm.opt.forceHint': 'While a force event is active every user’s selector is locked and their pages use the forced level (or custom values). Stopping it returns each user to their own choice.',
      'adm.opt.forceMode': 'Force mode', 'adm.opt.forceModeOff': 'Off — no force event', 'adm.opt.forceModeLevel': 'Force a preset level', 'adm.opt.forceModeCustom': 'Force custom values',
      'adm.opt.forceLevel': 'Preset level to force', 'adm.opt.forceMessage': 'Message shown to users (optional)', 'adm.opt.forceMessagePh': 'e.g. Exam week: lighter loading until Sunday',
      'adm.opt.forceCustomNote': 'Custom values apply to every tab; per-tab values override the default.', 'adm.opt.forceCustomDefault': 'All tabs (default)',
      'adm.opt.applyForce': 'Apply force event', 'adm.opt.stopForce': 'Stop force event',
      'adm.opt.forceActiveBadge': 'FORCE ACTIVE', 'adm.opt.forceInactiveBadge': 'No force',
      'adm.opt.save': 'Save presets', 'adm.opt.reset': 'Reset to defaults', 'adm.opt.discard': 'Discard changes',
      'adm.opt.unsaved': 'Unsaved changes', 'adm.opt.savedToast': 'Saved optimization settings.', 'adm.opt.resetToast': 'Reset optimization settings to defaults.',
      'adm.opt.forceStartedToast': 'Force event started.', 'adm.opt.forceStoppedToast': 'Force event stopped.', 'adm.opt.noForceToStop': 'There is no active force event to stop.',
      'adm.opt.needForceMode': 'Choose “Force a preset level” or “Force custom values” before applying.',
      'adm.opt.reauthSaveTitle': 'Confirm password to save optimization settings', 'adm.opt.reauthSaveText': 'Performance settings apply to every visitor. Enter your admin password to re-authenticate and save.',
      'adm.opt.reauthForceTitle': 'Confirm password to force performance mode', 'adm.opt.reauthForceText': 'A force event locks every user’s performance selector until you stop it. Enter your admin password to re-authenticate and apply.',
      'adm.opt.reauthStopTitle': 'Confirm password to stop the force event', 'adm.opt.reauthStopText': 'Users will return to their own performance choice. Enter your admin password to re-authenticate and stop the force event.',
      'adm.opt.reauthResetTitle': 'Confirm password to reset optimization settings', 'adm.opt.reauthResetText': 'This restores the built-in default presets and default level and turns off any force event. Enter your admin password to re-authenticate.',
      'adm.opt.reauthConfirmSave': 'Re-authenticate & save', 'adm.opt.reauthConfirmForce': 'Re-authenticate & apply force', 'adm.opt.reauthConfirmStop': 'Re-authenticate & stop force', 'adm.opt.reauthConfirmReset': 'Re-authenticate & reset',
      'adm.opt.errRange': 'Every batch value must be a whole number from 1 to 2000.', 'adm.opt.errDefault': 'Choose a valid default level.', 'adm.opt.errForceLevel': 'Choose a valid level to force.', 'adm.opt.errCustom': 'Custom batch values must be whole numbers from 1 to 2000.', 'adm.opt.errMessage': 'The user message must be 200 characters or fewer.',
      'adm.opt.forceSummaryShort': 'preset {level}', 'adm.opt.forceSummaryCustomShort': 'custom {i}/{p}',
    },
    ko: {
      'adm.title': '관리자 콘솔', 'adm.signinSub': '관리자 또는 부관리자 계정으로 로그인하세요.', 'adm.email': '이메일', 'adm.password': '비밀번호', 'adm.signIn': '로그인',
      'adm.backToManual': '← 매뉴얼로 돌아가기', 'adm.deniedTitle': '접근 거부', 'adm.deniedText': '이 콘솔은 관리자와 부관리자만 사용할 수 있습니다.',
      'adm.signOut': '로그아웃', 'adm.refresh': '⟳ 새로고침',
      'adm.nav.overview': '개요', 'adm.nav.users': '사용자 · 승인', 'adm.nav.permissions': '권한 · 제한', 'adm.nav.posts': '게시물 관리',
      'adm.nav.shares': '공유 링크 · 할당량', 'adm.nav.sitecontrol': '사이트 제어', 'adm.nav.activity': '활동', 'adm.nav.audit': '감사 로그', 'adm.nav.trash': '휴지통 · 영구 삭제', 'adm.nav.seed': '시드 · 내보내기', 'adm.nav.taxonomy': '카테고리 · 셸', 'adm.nav.domains': '도메인 관리', 'adm.nav.optimization': '최적화',
      'adm.sectionDenied': '접근 거부 — 현재 역할로는 이 섹션을 열 수 없습니다.',
      'adm.subadmin.usersOnly': '부관리자는 가입 검토(사용자 · 승인)와 게시물 관리만 할 수 있습니다.',
      'adm.stat.totalPosts': '전체 게시물', 'adm.stat.livePosts': '게시 중', 'adm.stat.totalUsers': '전체 사용자', 'adm.stat.pending': '승인 대기',
      'adm.stat.approved': '승인된 사용자', 'adm.stat.shareLinks': '공유 링크', 'adm.stat.clicks': '공유 클릭', 'adm.stat.logs': '감사 로그',
      'adm.recentLogs': '최근 감사 로그', 'adm.siteStatus': '사이트 상태', 'adm.readOnly': '읽기 전용', 'adm.lockdown': '전체 잠금', 'adm.autoApprove': '가입 자동 승인', 'adm.dailyLimit': '일일 공유 한도', 'adm.on': '켜짐', 'adm.off': '꺼짐',
      'adm.searchUsers': '이메일 또는 이름으로 사용자 검색…', 'adm.searchPosts': '게시물 검색…', 'adm.searchLogs': '로그 검색…',
      'adm.filter.all': '전체', 'adm.filter.pending': '대기', 'adm.filter.approved': '승인', 'adm.filter.rejected': '거절', 'adm.filter.live': '게시 중', 'adm.filter.deleted': '삭제됨',
      'adm.col.user': '사용자', 'adm.col.role': '역할', 'adm.col.status': '상태', 'adm.col.created': '생성일', 'adm.col.actions': '작업', 'adm.col.title': '제목', 'adm.col.author': '작성자', 'adm.col.shell': '셸', 'adm.col.updated': '수정일',
      'adm.approve': '승인', 'adm.reject': '거절', 'adm.pending': '대기', 'adm.view': '보기', 'adm.softDelete': '소프트 삭제', 'adm.restore': '복구', 'adm.hardDelete': '영구 삭제', 'adm.copyLink': '링크 복사', 'adm.copy': '복사',
      'adm.userPending': '사용자를 대기로 되돌렸습니다.', 'adm.permLink': '권한 →', 'adm.view.list': '목록 보기', 'adm.view.excel': '엑셀 편집',
      'adm.excel.title': '엑셀 / 스프레드시트 편집', 'adm.excel.hint': '셀을 직접 편집하세요 — Tab은 다음 셀, Enter는 같은 열의 다음 행으로 이동합니다. 변경 저장을 누르기 전까지는 아무것도 기록되지 않습니다.',
      'adm.excel.email': '이메일 / UID', 'adm.excel.displayName': '표시 이름', 'adm.excel.lang': '언어', 'adm.excel.restrictions': '제한', 'adm.excel.timeout': '제한 해제 시각',
      'adm.excel.canCreate': '작성', 'adm.excel.canShare': '공유', 'adm.excel.canEditOwn': '본인 편집', 'adm.excel.banned': '정지',
      'adm.excel.save': '변경 저장', 'adm.excel.saveN': '변경 저장 ({n})', 'adm.excel.discard': '되돌리기', 'adm.excel.noChanges': '저장할 변경이 없습니다.', 'adm.excel.saved': '{n}명 저장했습니다.', 'adm.excel.failed': '{ok}명 저장, {fail}명 실패.',
      'adm.excel.exportCsv': '⬇ CSV 내보내기', 'adm.excel.pasteCsv': '📋 CSV 붙여넣기', 'adm.excel.pasteTitle': 'CSV / TSV 행 붙여넣기',
      'adm.excel.pasteHint': '한 줄에 한 사용자: 이메일 또는 uid, displayName, status (pending|approved|rejected), lang (en|ko), canCreate, canShare, canEditOwn, banned (true|false), timeoutUntil (YYYY-MM-DDTHH:mm 또는 epoch ms, 비우면 없음). 탭(엑셀 복사) 또는 쉼표 구분. 값은 편집으로만 쌓이며 변경 저장을 눌러야 기록됩니다.',
      'adm.excel.pasteApply': '행 반영', 'adm.excel.pasteDone': '{n}개 행을 편집에 반영했습니다. 확인 후 변경 저장을 누르세요.', 'adm.excel.pasteNone': '붙여넣은 텍스트에서 일치하는 사용자가 없습니다.',
      'adm.excel.errDisplayName': '표시 이름은 1–60자여야 합니다.', 'adm.excel.errTimeout': '제한 해제 시각이 올바르지 않습니다.', 'adm.excel.errStatus': '상태는 pending, approved, rejected 중 하나여야 합니다.', 'adm.excel.errLang': '언어는 en 또는 ko여야 합니다.',
      'adm.excel.adminOnly': '제한·표시 이름·언어·제한 해제 시각은 관리자 전용입니다 — 부관리자는 일반 user 계정의 상태만 변경할 수 있습니다.', 'adm.excel.locked': '현재 역할로는 수정할 수 없습니다', 'adm.excel.rows': '{n}행',
      'adm.tax.title': '카테고리 · 셸', 'adm.tax.hint': '관리자가 관리하는 분류 목록입니다. 매뉴얼 페이지의 필터와 작성/편집기의 드롭다운이 이 목록을 사용합니다. 제거한 항목은 Firestore에 남아 있으며 복구할 수 있습니다. 저장 전까지는 기본값이 대체로 사용됩니다.',
      'adm.tax.categories': '카테고리', 'adm.tax.shells': '셸 종류', 'adm.tax.id': 'ID', 'adm.tax.en': '라벨 (EN)', 'adm.tax.ko': '라벨 (KO)', 'adm.tax.add': '+ 추가', 'adm.tax.save': '분류 저장', 'adm.tax.saved': '분류 항목 {n}개를 저장했습니다.',
      'adm.tax.softRemove': '제거', 'adm.tax.restore': '복구', 'adm.tax.removed': '제거됨', 'adm.tax.builtin': '기본값', 'adm.tax.newId': '새 id (a-z, 0-9, -, _)', 'adm.tax.unsaved': '저장되지 않은 변경',
      'adm.tax.errId': 'ID는 소문자·숫자·“-”·“_”만 가능합니다 (1–30자).', 'adm.tax.errDup': '중복된 ID: {id}', 'adm.tax.errLabel': 'EN·KO 라벨은 필수입니다 (최대 60자).', 'adm.tax.errNone': '저장 전에 검증 오류를 수정하세요.', 'adm.tax.up': '위로', 'adm.tax.down': '아래로',
      'adm.seed.customTitle': '공식 게시물 선택 시드', 'adm.seed.customText': '시드할 공식 게시물만 선택하세요. 선택한 게시물은 현재 로그인한 관리자 본인을 작성자로 기록됩니다(authorUid = 내 UID). 기존 게시물은 덮어쓰기를 체크하지 않으면 건너뜁니다.',
      'adm.seed.customButton': '🎯 공식 게시물 선택 시드', 'adm.seed.selectAll': '전체 선택', 'adm.seed.selectNone': '전체 해제', 'adm.seed.selected': '{n}개 선택', 'adm.seed.run': '선택한 게시물 시드', 'adm.seed.noneSelected': '게시물을 하나 이상 선택하세요.',
      'adm.seed.searchPh': '제목 · ID · 카테고리 · 태그로 검색…', 'adm.seed.shown': '{total}개 중 {shown}개 표시',
      'adm.seed.customDone': '선택한 {selected}개 중 {written}개 기록, {skipped}개 건너뜀.', 'adm.seed.exists': '존재함', 'adm.seed.authorNote': '시드 게시물의 작성자는 로그인한 관리자입니다(authorUid = 내 UID, isSeed = true).',
      'adm.noUsers': '조건에 맞는 사용자가 없습니다.', 'adm.noPosts': '게시물이 없습니다.', 'adm.noLogs': '로그가 없습니다.', 'adm.noLinks': '공유 링크가 없습니다.', 'adm.noTrash': '휴지통이 비어 있습니다.',
      'adm.subadminNote': '부관리자 계정은 관리자·부관리자 계정을 수정할 수 없습니다.',
      'adm.perm.selectUser': '사용자 선택', 'adm.perm.roleNote': '역할은 Firebase Console에서만 관리합니다(Firestore roles/{uid} — admin/subadmin 항목만 존재하며, 없으면 일반 user입니다). 클라이언트는 역할을 쓸 수 없습니다.',
      'adm.perm.canCreate': '게시물 작성 가능', 'adm.perm.canShare': '공유 링크 생성 가능', 'adm.perm.canEditOwn': '본인 게시물 편집 가능', 'adm.perm.banned': '정지', 'adm.perm.timeout': '제한 해제 시각',
      'adm.perm.save': '제한 저장', 'adm.perm.saved': '제한을 저장했습니다.', 'adm.perm.blocked': '이 계정은 수정할 수 없습니다.',
      'adm.shares.limitTitle': '일일 공유 한도', 'adm.shares.limitHint': '사용자별 하루 공유 링크 생성 한도(0~100). 관리자 전용. 관리자·부관리자 계정은 무제한입니다.',
      'adm.shares.saveLimit': '한도 저장', 'adm.shares.limitSaved': '일일 공유 한도를 저장했습니다.', 'adm.shares.subadminReadonly': '일일 공유 한도는 관리자만 변경할 수 있습니다.',
      'adm.shares.links': '공유 링크', 'adm.shares.quotaToday': '오늘 사용한 할당량', 'adm.shares.clicks': '클릭', 'adm.shares.creator': '생성자', 'adm.shares.post': '게시물',
      'adm.sc.readOnlyTitle': '읽기 전용 모드', 'adm.sc.readOnlyText': '모든 사용자의 작성·편집·공유를 차단합니다(UI + 규칙).',
      'adm.sc.lockdownTitle': '전체 잠금', 'adm.sc.lockdownText': '일반 사용자에게 점검 화면을 표시합니다(UI + 규칙). 관리자는 계속 접근합니다.',
      'adm.sc.autoTitle': '가입 자동 승인', 'adm.sc.autoText': '새 계정을 검토 없이 즉시 승인합니다.',
      'adm.sc.limitTitle': '일일 공유 한도', 'adm.sc.limitText': '사용자별 하루 공유 링크 생성 한도.',
      'adm.sc.msgTitle': '점검 안내 문구', 'adm.sc.msgText': '잠금 화면에 표시됩니다.',
      'adm.sc.save': '사이트 제어 저장', 'adm.sc.saved': '사이트 제어를 저장했습니다.',
      'adm.logs.action': '동작', 'adm.logs.actor': '주체', 'adm.logs.target': '대상', 'adm.logs.meta': '메타', 'adm.logs.cookie': '쿠키 ID',
      'adm.trash.posts': '삭제된 게시물', 'adm.trash.links': '삭제된 공유 링크',
      'adm.reauth.title': '영구 삭제 비밀번호 확인', 'adm.reauth.text': '영구 삭제는 되돌릴 수 없습니다. 비밀번호를 입력해 다시 인증하세요.',
      'adm.reauth.password': '비밀번호', 'adm.reauth.confirm': '재인증 후 영구 삭제', 'adm.reauth.wrong': '비밀번호가 틀렸습니다. 아무것도 삭제되지 않았습니다.', 'adm.reauth.done': '영구 삭제했습니다.', 'adm.reauth.failed': '재인증 또는 삭제에 실패했습니다.',
      'adm.seed.title': '공식 게시물 시드', 'adm.seed.text': 'seed/initial-posts.json의 {n}개 공식 게시물을 Cloud Firestore에 기록합니다. 기존 게시물은 덮어쓰기를 체크하지 않으면 건너뜁니다.',
      'adm.seed.overwrite': '기존 게시물 덮어쓰기', 'adm.seed.button': '🌱 공식 게시물 시드 실행', 'adm.seed.done': '{written}개 기록, {skipped}개 건너뜀.', 'adm.seed.failed': '시드 실패.',
      'adm.export.title': '데이터 내보내기', 'adm.export.text': '게시물·사용자·로그·활동을 JSON 또는 CSV로 내려받습니다.',
      'adm.export.posts': '게시물', 'adm.export.users': '사용자', 'adm.export.logs': '감사 로그', 'adm.export.activity': '활동',
      'adm.action.denied': '이 작업을 수행할 권한이 없습니다.', 'adm.action.failed': '작업에 실패했습니다. 다시 시도하세요.', 'adm.action.done': '완료.',
      'adm.userApproved': '사용자를 승인했습니다.', 'adm.userRejected': '사용자를 거절했습니다.', 'adm.postSoftDeleted': '게시물을 소프트 삭제했습니다(휴지통에서 복구 가능).', 'adm.postRestored': '게시물을 복구했습니다.',
      'adm.linkSoftDeleted': '공유 링크를 소프트 삭제했습니다.', 'adm.linkRestored': '공유 링크를 복구했습니다.', 'adm.linkCopied': '링크가 복사되었습니다!', 'adm.deletedBadge': '삭제됨', 'adm.cancel': '취소',
      'adm.self.title': '내 관리자 계정이 아직 승인되지 않았습니다', 'adm.self.text': '현재 상태는 “{status}”입니다. 관리자는 본인 계정을 직접 승인할 수 있습니다(approvedBy = 본인 UID).',
      'adm.self.button': '✓ 내 계정 승인 (자기 승인)', 'adm.self.done': '계정이 승인되었습니다 (자기 승인).', 'adm.self.denied': '관리자만 자기 승인할 수 있습니다.',
      'adm.approvedBy': '승인자', 'adm.approvedBySelf': '(본인)', 'adm.approvedByAuto': '자동 승인', 'adm.notApproved': '미승인', 'adm.approvedAt': '승인 시각',
      'adm.adminImmutable': '관리자 · 변경 불가', 'adm.locked': '잠금',
      'adm.perm.adminLocked': '관리자 계정은 변경할 수 없습니다 — 권한·제한은 Firestore rules에서 잠겨 있어 본인이나 다른 관리자도 바꿀 수 없습니다.',
      'adm.shares.unlimited': '무제한',
      'adm.act.hint': '관리자 전용 전체 사용자 활동 보기 — 코드 복사, 게시물 열람, 공유 방문, 외부 링크 리다이렉트. 소프트 삭제한 항목은 복원할 수 있고 영구 삭제는 비밀번호 재인증이 필요합니다. 시스템 감사 로그는 별도의 감사 로그 탭에서 확인합니다.',
      'adm.act.tabAll': '전체', 'adm.act.tabCodes': '코드 복사 기록', 'adm.act.tabViews': '열람한 게시물', 'adm.act.tabVisits': '공유 방문', 'adm.act.tabRedirects': '리다이렉트',
      'adm.act.allUsers': '전체 사용자', 'adm.act.search': '코드, 복구 코드, 게시물 제목, 게시물 ID, 공유 ID, user-agent, 동작 검색…',
      'adm.act.from': '시작일', 'adm.act.to': '종료일', 'adm.act.clear': '필터 지우기', 'adm.act.showDeleted': '삭제된 항목 표시', 'adm.act.refresh': '⟳ 활동 새로고침',
      'adm.act.count': '{m}개 중 {n}개 표시', 'adm.act.loading': '전체 사용자 활동을 불러오는 중…', 'adm.act.empty': '현재 필터와 일치하는 활동이 없습니다.',
      'adm.act.colTime': '시각', 'adm.act.colUser': '사용자', 'adm.act.colType': '유형', 'adm.act.colDetails': '내용', 'adm.act.colActions': '작업',
      'adm.act.kindCode': '코드 복사', 'adm.act.kindView': '게시물 열람', 'adm.act.kindVisit': '공유 방문', 'adm.act.kindLog': '감사 로그', 'adm.act.kindRedirect': '링크 리다이렉트',
      'adm.act.redirTrusted': '신뢰 · 바로 이동', 'adm.act.redirConfirmed': '미신뢰 · 확인 후 이동', 'adm.act.redirBlocked': '차단됨', 'adm.act.redirAdminOverride': '관리자 예외',
      'adm.act.redirRule': '일치한 규칙', 'adm.act.redirHost': '호스트', 'adm.act.redirMode': '모드',
      'adm.act.deletedBadge': '삭제됨', 'adm.act.softDelete': '소프트 삭제', 'adm.act.restore': '복원', 'adm.act.hardDelete': '영구 삭제', 'adm.act.immutable': '불변',
      'adm.act.softDeleted': '활동 기록을 소프트 삭제했습니다(삭제된 항목 표시로 복원 가능).', 'adm.act.restored': '활동 기록을 복원했습니다.',
      'adm.act.hardDeleted': '활동 기록을 영구 삭제했습니다.', 'adm.act.otherUser': '다른 사용자',
      'adm.act.recovery': '복구', 'adm.act.code': '코드', 'adm.act.visitor': '방문자', 'adm.act.creator': '생성자', 'adm.act.filterType': '활동 유형', 'adm.act.filterUser': '사용자',
      'adm.aud.hint': '관리자 전용 추가 전용 시스템 감사 로그입니다. 모든 항목은 불변이며 삭제 버튼이 없습니다. 활동 기록(코드 복사, 게시물 열람, 공유 방문)은 별도의 활동 탭에 있습니다.',
      'adm.aud.tabAll': '전체', 'adm.aud.tabPost': '게시물', 'adm.aud.tabUser': '사용자', 'adm.aud.tabShare': '공유', 'adm.aud.tabActivity': '활동', 'adm.aud.tabSettings': '설정', 'adm.aud.tabAuth': '인증', 'adm.aud.tabSecurity': '보안',
      'adm.aud.allActors': '전체 행위자', 'adm.aud.anon': '익명', 'adm.aud.search': '동작, 대상, 메타, 행위자, user-agent 검색…',
      'adm.aud.from': '시작일', 'adm.aud.to': '종료일', 'adm.aud.clear': '필터 지우기', 'adm.aud.refresh': '⟳ 로그 새로고침',
      'adm.aud.count': '{m}개 중 {n}개 표시', 'adm.aud.empty': '현재 필터와 일치하는 감사 로그가 없습니다.', 'adm.aud.loading': '감사 로그를 불러오는 중…',
      'adm.aud.colTime': '시각', 'adm.aud.colActor': '행위자', 'adm.aud.colAction': '동작', 'adm.aud.colTarget': '대상', 'adm.aud.colMeta': '메타', 'adm.aud.colActions': '작업',
      'adm.aud.immutable': '불변', 'adm.aud.filterActor': '행위자', 'adm.aud.filterType': '동작 분류',
      'adm.nav.grades': '등급',
      'adm.grades.title': '10등급 체계', 'adm.grades.hint': '관리자는 10등급, 부관리자는 9등급으로 고정이며 변경할 수 없습니다. 일반 사용자는 관리자가 1~8등급을 지정합니다(신규 가입은 1등급). 각 등급의 표시 이름을 설정하면 사용자 계정 설정, 사용자 표, 게시물(예: “3등급+”)에 표시됩니다. 비워 두면 기본 이름이 사용됩니다.',
      'adm.grades.grade': '등급', 'adm.grades.en': '이름 (EN)', 'adm.grades.ko': '이름 (KO)', 'adm.grades.placeholder': '기본값: {name}',
      'adm.grades.fixedAdmin': '관리자 · 10등급 고정', 'adm.grades.fixedSubadmin': '부관리자 · 9등급 고정', 'adm.grades.readOnly': '1~8 · 관리자가 지정',
      'adm.grades.save': '이름 저장', 'adm.grades.saved': '등급 이름을 저장했습니다.', 'adm.grades.errLen': '등급 이름은 최대 40자까지 입력할 수 있습니다.', 'adm.grades.unsaved': '저장되지 않은 변경',
      'adm.col.grade': '등급', 'adm.col.visibility': '공개 범위',
      'adm.grade.user': '{g}등급 · {name}', 'adm.grade.num': '{g} · {name}',
      'adm.grade.saved': '등급 저장: {email} → {g} · {name}', 'adm.grade.failed': '등급을 변경하지 못했습니다.', 'adm.grade.adminOnly': '등급은 관리자만 변경할 수 있습니다.',
      'adm.grade.lockedNote': '관리자·부관리자 등급은 고정(10/9)이라 변경할 수 없습니다.',
      'adm.sel.count': '{n}개 선택됨', 'adm.sel.all': '표시된 항목 전체 선택', 'adm.sel.none': '선택 해제',
      'adm.bulk.title': '일괄 작업', 'adm.bulk.hint': '모든 일괄 작업은 적용 전에 관리자 비밀번호 재인증이 필요합니다.',
      'adm.bulk.setGrade': '등급 지정', 'adm.bulk.apply': '적용', 'adm.bulk.none': '먼저 하나 이상 선택하세요.',
      'adm.reauth.bulkTitle': '일괄 작업 비밀번호 확인', 'adm.reauth.bulkText': '일괄 변경은 선택한 모든 항목에 한 번에 적용됩니다. 비밀번호를 입력해 다시 인증하세요.',
      'adm.reauth.confirmApply': '재인증 후 적용', 'adm.reauth.wrongBulk': '비밀번호가 틀렸습니다. 아무것도 변경되지 않았습니다.', 'adm.reauth.wrongDelete': '비밀번호가 틀렸습니다. 아무것도 삭제되지 않았습니다.',
      'adm.bulk.user.statusApproved': '선택 승인', 'adm.bulk.user.statusRejected': '선택 거절', 'adm.bulk.user.statusPending': '선택 대기로',
      'adm.bulk.user.gradeDone': '{n}명을 {g} · {name}(으)로 설정했습니다.', 'adm.bulk.user.statusDone': '{n}명의 상태를 변경했습니다.',
      'adm.bulk.user.summaryGrade': '등급 지정 → {g} · {name} · {n}명', 'adm.bulk.user.summaryStatus': '상태 → {s} · {n}명',
      'adm.posts.bulkGrade': '공개 등급 지정', 'adm.posts.gradeBadge': '{n}등급+', 'adm.posts.bulkGradeBtn': '등급 적용',
      'adm.posts.bulkDone': '{n}개 게시물의 공개 등급을 {g}등급+로 설정했습니다.', 'adm.posts.gradeSet': '공개 범위 저장: {g}등급+', 'adm.posts.gradeFailed': '공개 범위를 변경하지 못했습니다.',
      'adm.posts.backfill': 'minGrade 없는 게시물 → 1로 채우기 ({n})', 'adm.posts.backfillDone': '{n}개 게시물에 1등급을 채웠습니다.',
      'adm.posts.bulkSoft': '선택 소프트 삭제', 'adm.posts.bulkSoftDone': '{n}개 게시물을 소프트 삭제했습니다.',
      'adm.posts.summaryGrade': '공개 범위 → {g}등급+ · {n}개 게시물', 'adm.posts.summarySoft': '소프트 삭제 · {n}개 게시물',
      'adm.posts.summaryBackfill': 'minGrade → 1 채우기 · {n}개 게시물',
      'adm.trash.bulkRestore': '선택 복구', 'adm.trash.bulkGrade': '공개 등급 지정', 'adm.trash.bulkHard': '선택 영구 삭제',
      'adm.trash.bulkRestoreDone': '{n}개 게시물을 복구했습니다.', 'adm.trash.bulkGradeDone': '휴지통 {n}개 게시물의 공개 등급을 {g}등급+로 설정했습니다.', 'adm.trash.bulkHardDone': '{n}개 게시물을 영구 삭제했습니다.',
      'adm.trash.summaryRestore': '복구 · 휴지통 게시물 {n}개', 'adm.trash.summaryGrade': '공개 범위 → {g}등급+ · 휴지통 게시물 {n}개', 'adm.trash.summaryHard': '영구 삭제 · 휴지통 게시물 {n}개',
      'adm.act.bulkSoft': '선택 소프트 삭제', 'adm.act.bulkRestore': '선택 복원', 'adm.act.bulkHard': '선택 영구 삭제',
      'adm.act.bulkSoftDone': '활동 기록 {n}개를 소프트 삭제했습니다.', 'adm.act.bulkRestoreDone': '활동 기록 {n}개를 복원했습니다.', 'adm.act.bulkHardDone': '활동 기록 {n}개를 영구 삭제했습니다.',
      'adm.act.summarySoft': '소프트 삭제 · 활동 기록 {n}개', 'adm.act.summaryRestore': '복원 · 활동 기록 {n}개', 'adm.act.summaryHard': '영구 삭제 · 활동 기록 {n}개',
      'adm.excel.errGrade': '등급은 1~8 사이의 정수여야 합니다.',
      'adm.dom.hint': '모든 외부 도구·참고 자료 링크에 적용되는 AdGuard DNS 스타일 허용/차단 규칙입니다. 범위: 호스트만 = 정확히 그 호스트, 서브도메인만 = sub.example.com만(example.com은 아님), 호스트 + 서브도메인 = 둘 다. 우선순위: 정확 일치 > 서브도메인 일치 → 더 긴 상위 호스트 우선 → 동률이면 차단 우선 → 그 외에는 일반 경고 팝업. 규칙 범위에 서브도메인이 포함되지 않으면 서브도메인은 절대 일치하지 않습니다. 관리자 전용입니다.',
      'adm.dom.testerTitle': '규칙 테스터', 'adm.dom.testerPh': 'URL 또는 호스트 입력 (예: https://docs.example.com/page)…',
      'adm.dom.testerEmpty': 'URL 또는 호스트를 입력하면 어떤 규칙이 일치하고 어떻게 동작하는지 보여줍니다.', 'adm.dom.testerInvalid': '올바른 http(s) URL 또는 호스트를 입력하세요.',
      'adm.dom.testerDirect': '바로 리다이렉트 (경고 없음)', 'adm.dom.testerBlocked': '차단됨 (일반 사용자는 열 수 없음, 관리자는 예외 가능)', 'adm.dom.testerWarn': '경고 팝업 (“그래도 이동”)',
      'adm.dom.testerMatched': '일치한 규칙 {pattern} · {action} · {scope} ({why})', 'adm.dom.testerNoMatch': '{host}와 일치하는 규칙 없음 → 경고 팝업.',
      'adm.dom.testerWhyExact': '호스트 정확 일치', 'adm.dom.testerWhySub': '{parent}의 서브도메인 일치',
      'adm.dom.addTitle': '규칙 추가', 'adm.dom.domain': '도메인 또는 URL', 'adm.dom.domainPh': 'example.com 또는 https://example.com/path',
      'adm.dom.action': '동작', 'adm.dom.actionAllow': '허용 (신뢰)', 'adm.dom.actionBlock': '차단', 'adm.dom.scope': '범위',
      'adm.dom.scopeExact': '호스트만', 'adm.dom.scopeSub': '서브도메인만', 'adm.dom.scopeInc': '호스트 + 서브도메인',
      'adm.dom.note': '메모 (선택)', 'adm.dom.add': '규칙 추가', 'adm.dom.preview': '규칙 미리보기',
      'adm.dom.errWildcard': '와일드카드는 지원하지 않습니다 — 정확한 호스트(예: example.com, *.example.com 아님)를 입력하고 범위를 선택하세요.',
      'adm.dom.errInvalid': 'example.com 같은 올바른 호스트를 입력하세요 (소문자·숫자·점·하이픈만, 스킴/경로 없음).',
      'adm.dom.errDup': '{host}의 “{scope}” 범위 규칙이 이미 있습니다 ({status}). 표의 동작 버튼을 사용하세요.',
      'adm.dom.errEmpty': '먼저 도메인 또는 URL을 입력하세요.',
      'adm.dom.added': '규칙 추가됨: {pattern}', 'adm.dom.failed': '규칙을 저장하지 못했습니다.',
      'adm.dom.colPattern': '규칙 패턴', 'adm.dom.colHost': '호스트', 'adm.dom.colAction': '동작', 'adm.dom.colScope': '범위', 'adm.dom.colNote': '메모', 'adm.dom.colAddedBy': '추가한 관리자', 'adm.dom.colDate': '날짜', 'adm.dom.colStatus': '상태', 'adm.dom.colActions': '작업',
      'adm.dom.badgeTrusted': '신뢰', 'adm.dom.badgeBlocked': '차단', 'adm.dom.live': '사용 중', 'adm.dom.deleted': '삭제됨',
      'adm.dom.all': '전체', 'adm.dom.statusLive': '사용 중', 'adm.dom.statusDeleted': '삭제됨', 'adm.dom.statusAll': '전체', 'adm.dom.allScopes': '전체 범위', 'adm.dom.allActions': '전체 동작',
      'adm.dom.search': '호스트, 패턴, 메모 검색…', 'adm.dom.count': '규칙 {m}개 중 {n}개 표시', 'adm.dom.empty': '현재 필터와 일치하는 도메인 규칙이 없습니다.',
      'adm.dom.switchToBlock': '차단', 'adm.dom.switchToAllow': '허용', 'adm.dom.remove': '제거', 'adm.dom.restore': '복구', 'adm.dom.hardDelete': '영구 삭제',
      'adm.dom.policyDone': '규칙 동작 변경: {pattern} → {action}.', 'adm.dom.softDeleted': '규칙을 소프트 삭제했습니다 (복구 가능).', 'adm.dom.restored': '규칙을 복구했습니다.',
      'adm.dom.scopeChangeDone': '규칙 범위를 “{scope}”(으)로 옮겼습니다: {pattern}', 'adm.dom.errTargetExists': '{host}의 “{scope}” 범위 규칙이 이미 있습니다.',
      'adm.dom.scopeChangeConfirm': '이 규칙을 “{scope}” 범위로 옮길까요? 기존 규칙 문서는 삭제됩니다.',
      'adm.dom.hardDeleted': '규칙을 영구 삭제했습니다.',
      'adm.opt.hint': '매뉴얼 목록, 내 활동, 공유 링크에 점진적 로딩을 적용합니다. 사용자는 처음에 작은 배치만 불러오고 스크롤하면서 더 불러옵니다. 프리셋(끄기 / 약 / 중 / 강)의 배치 값과 탭별 값을 조정하고, 신규 사용자 기본 단계를 고르거나 모든 사용자에게 특정 단계·사용자 지정 값을 강제할 수 있습니다. 저장·강제·초기화는 모두 관리자 재인증이 필요합니다. 관리자 전용입니다.',
      'adm.opt.statusTitle': '현재 상태',
      'adm.opt.docExists': '저장된 설정 있음 (optimization/main)', 'adm.opt.docMissing': '저장된 설정이 아직 없습니다 — 저장하기 전까지 기본값이 사용됩니다.',
      'adm.opt.updatedAt': '마지막 수정', 'adm.opt.updatedBy': '수정한 관리자', 'adm.opt.version': '버전',
      'adm.opt.forceNow': '활성 강제 이벤트', 'adm.opt.forceNone': '활성 강제 이벤트 없음',
      'adm.opt.forceSummary': '강제 적용 중 · {level}', 'adm.opt.forceSummaryCustom': '강제 적용 중 · 사용자 지정 값',
      'adm.opt.forceBy': '적용자 {uid} · 시작 {date}', 'adm.opt.forceMsg': '메시지: {msg}',
      'adm.opt.presetsTitle': '성능 프리셋',
      'adm.opt.presetsHint': '초기 = 처음 불러올 때 표시할 개수 · 스크롤당 = 스크롤(또는 더 불러오기)할 때마다 추가할 개수. 모든 값은 1에서 2000 사이의 정수입니다. 탭별 값은 매뉴얼 / 내 활동 / 공유 링크의 해당 단계 기본값을 덮어씁니다.',
      'adm.opt.level.off': '끄기', 'adm.opt.level.weak': '약', 'adm.opt.level.medium': '중', 'adm.opt.level.strong': '강',
      'adm.opt.offNote': '끄기는 항상 모든 항목을 한 번에 표시합니다 — 숫자는 규칙 형식 유지를 위해서만 보관됩니다.',
      'adm.opt.initial': '초기', 'adm.opt.page': '스크롤당',
      'adm.opt.tab.manual': '매뉴얼', 'adm.opt.tab.activity': '내 활동', 'adm.opt.tab.shares': '공유 링크',
      'adm.opt.colTab': '탭', 'adm.opt.colInitial': '초기', 'adm.opt.colPage': '스크롤당',
      'adm.opt.defaultTitle': '신규 사용자 기본 단계', 'adm.opt.defaultHint': '사용자가 아직 성능 모드를 고르지 않았을 때 사용됩니다.',
      'adm.opt.forceTitle': '모든 사용자에게 성능 강제 적용',
      'adm.opt.forceHint': '강제 이벤트가 활성인 동안 모든 사용자의 선택기가 잠기고 강제된 단계(또는 사용자 지정 값)가 적용됩니다. 중지하면 각 사용자의 개별 선택으로 돌아갑니다.',
      'adm.opt.forceMode': '강제 방식', 'adm.opt.forceModeOff': '끄기 — 강제 이벤트 없음', 'adm.opt.forceModeLevel': '프리셋 단계 강제', 'adm.opt.forceModeCustom': '사용자 지정 값 강제',
      'adm.opt.forceLevel': '강제할 프리셋 단계', 'adm.opt.forceMessage': '사용자에게 표시할 메시지 (선택)', 'adm.opt.forceMessagePh': '예: 시험 기간에는 일요일까지 가볍게 불러옵니다',
      'adm.opt.forceCustomNote': '사용자 지정 값은 모든 탭에 적용되며, 탭별 값이 기본값을 덮어씁니다.', 'adm.opt.forceCustomDefault': '모든 탭 (기본)',
      'adm.opt.applyForce': '강제 이벤트 적용', 'adm.opt.stopForce': '강제 이벤트 중지',
      'adm.opt.forceActiveBadge': '강제 적용 중', 'adm.opt.forceInactiveBadge': '강제 없음',
      'adm.opt.save': '프리셋 저장', 'adm.opt.reset': '기본값으로 초기화', 'adm.opt.discard': '변경 취소',
      'adm.opt.unsaved': '저장되지 않은 변경', 'adm.opt.savedToast': '최적화 설정을 저장했습니다.', 'adm.opt.resetToast': '최적화 설정을 기본값으로 초기화했습니다.',
      'adm.opt.forceStartedToast': '강제 이벤트를 시작했습니다.', 'adm.opt.forceStoppedToast': '강제 이벤트를 중지했습니다.', 'adm.opt.noForceToStop': '중지할 강제 이벤트가 없습니다.',
      'adm.opt.needForceMode': '적용 전에 “프리셋 단계 강제” 또는 “사용자 지정 값 강제”를 선택하세요.',
      'adm.opt.reauthSaveTitle': '최적화 설정 저장을 위한 비밀번호 확인', 'adm.opt.reauthSaveText': '성능 설정은 모든 방문자에게 적용됩니다. 비밀번호를 입력해 다시 인증하고 저장하세요.',
      'adm.opt.reauthForceTitle': '성능 모드 강제를 위한 비밀번호 확인', 'adm.opt.reauthForceText': '강제 이벤트는 중지할 때까지 모든 사용자의 성능 선택기를 잠급니다. 비밀번호를 입력해 다시 인증하고 적용하세요.',
      'adm.opt.reauthStopTitle': '강제 이벤트 중지를 위한 비밀번호 확인', 'adm.opt.reauthStopText': '사용자들이 각자의 성능 선택으로 돌아갑니다. 비밀번호를 입력해 다시 인증하고 중지하세요.',
      'adm.opt.reauthResetTitle': '최적화 설정 초기화를 위한 비밀번호 확인', 'adm.opt.reauthResetText': '기본 프리셋과 기본 단계를 복원하고 활성 강제 이벤트를 끕니다. 비밀번호를 입력해 다시 인증하세요.',
      'adm.opt.reauthConfirmSave': '재인증 후 저장', 'adm.opt.reauthConfirmForce': '재인증 후 강제 적용', 'adm.opt.reauthConfirmStop': '재인증 후 중지', 'adm.opt.reauthConfirmReset': '재인증 후 초기화',
      'adm.opt.errRange': '모든 배치 값은 1에서 2000 사이의 정수여야 합니다.', 'adm.opt.errDefault': '올바른 기본 단계를 선택하세요.', 'adm.opt.errForceLevel': '올바른 강제 단계를 선택하세요.', 'adm.opt.errCustom': '사용자 지정 배치 값은 1에서 2000 사이의 정수여야 합니다.', 'adm.opt.errMessage': '사용자 메시지는 200자 이하여야 합니다.',
      'adm.opt.forceSummaryShort': '프리셋 {level}', 'adm.opt.forceSummaryCustomShort': '사용자 지정 {i}/{p}',
    }
  };
  function t(key, vars) {
    const table = I18N[state.lang] || I18N.en;
    let s = table[key] !== undefined ? table[key] : (I18N.en[key] !== undefined ? I18N.en[key] : key);
    if (vars) Object.keys(vars).forEach((k) => { s = s.split('{' + k + '}').join(String(vars[k])); });
    return s;
  }

  /* ── state ── */
  const state = {
    lang: 'en',
    user: null,
    role: 'none',
    profile: null,
    section: 'overview',
    siteControl: { readOnly: false, lockdown: false, autoApproveSignup: false, dailyShareLimit: 5, maintenanceMessage: '' },
    taxonomy: { categories: {}, shells: {} },
    gradeNames: {},
    domainHosts: {},
    optimization: null,
    users: {}, roles: {}, shareLinks: {}, shareQuotaToday: {},
    posts: [], logs: [], fsLoaded: false, seedTotal: null, seedTotalLoading: false,
    activityData: { codes: [], views: [], visits: [], redirects: [], loaded: false }, activityLoading: false,
    myProfile: null, dataUnsubs: [], roleUnsub: null, profileUnsub: null, quotaTimer: null,
    ui: { userFilter: 'all', userQuery: '', postFilter: 'live', postQuery: '', logQuery: '', logPrefix: 'all', permUid: '', usersView: 'list', excelEdits: {}, excelErrors: [], taxDraft: null, taxDirty: false, taxErrors: '',
      actType: 'all', actUser: 'all', actQuery: '', actFrom: '', actTo: '', actShowDeleted: false,
      domainPolicyFilter: 'all', domainScopeFilter: 'all', domainStatusFilter: 'live', domainQuery: '',
      logActor: 'all', logFrom: '', logTo: '',
      gradeDraft: null, gradeDirty: false, gradeError: '',
      optDraft: null, optDirty: false, optError: '',
      userSel: {}, userBulkGrade: 1, postSel: {}, postBulkGrade: 1, trashSel: {}, trashBulkGrade: 1, actSel: {} },
    listenersAttached: false,
    booted: false,
    lastUid: null
  };
  const DEFAULT_SC = { readOnly: false, lockdown: false, autoApproveSignup: false, dailyShareLimit: 5, maintenanceMessage: '' };
  const DEFAULT_TAXONOMY = {
    categories: [
      { id: 'bcd', en: 'BCD & Boot', ko: 'BCD · 부팅' },
      { id: 'recovery', en: 'Recovery & Repair', ko: '복구 · 수리' },
      { id: 'system', en: 'Windows Tools', ko: 'Windows 도구' },
      { id: 'tools', en: 'External Tools', ko: '외부 도구' },
      { id: 'compare', en: 'Comparisons', ko: '비교' },
      { id: 'general', en: 'General', ko: '일반' }
    ],
    shells: [
      { id: 'cmd', en: 'CMD', ko: 'CMD' },
      { id: 'powershell', en: 'PowerShell', ko: 'PowerShell' },
      { id: 'both', en: 'CMD + PS', ko: 'CMD + PS' },
      { id: 'tool', en: 'Tool', ko: '도구' }
    ]
  };
  const ALL_SECTIONS = ['overview', 'users', 'permissions', 'posts', 'shares', 'sitecontrol', 'activity', 'audit', 'trash', 'seed', 'taxonomy', 'grades', 'domains', 'optimization'];
  const SUBADMIN_SECTIONS = ['users', 'posts'];

  /* ── taxonomy helpers (same merge rules as js/app.js) ── */
  function taxEntry(kind, id) {
    const map = (state.taxonomy && state.taxonomy[kind]) || {};
    if (Object.prototype.hasOwnProperty.call(map, id)) return map[id] || {};
    const defs = DEFAULT_TAXONOMY[kind] || [];
    const di = defs.findIndex((x) => x.id === id);
    return di >= 0 ? { en: defs[di].en, ko: defs[di].ko, deleted: false, order: di } : null;
  }
  function taxLabel(kind, id) {
    const e = taxEntry(kind, id);
    if (e) {
      const v = state.lang === 'ko' ? (e.ko || e.en) : (e.en || e.ko);
      if (v) return v;
    }
    return id;
  }
  function taxMerged(kind) {
    const map = state.taxonomy[kind] || {};
    const defs = DEFAULT_TAXONOMY[kind] || [];
    const out = [];
    const seen = {};
    defs.forEach((d, i) => {
      seen[d.id] = 1;
      const e = Object.prototype.hasOwnProperty.call(map, d.id) ? (map[d.id] || {}) : null;
      out.push(e
        ? { id: d.id, en: e.en || d.en, ko: e.ko || d.ko, order: typeof e.order === 'number' ? e.order : i, deleted: e.deleted === true, builtin: true, saved: true }
        : { id: d.id, en: d.en, ko: d.ko, order: i, deleted: false, builtin: true, saved: false });
    });
    Object.keys(map).forEach((id) => {
      if (seen[id]) return;
      const e = map[id] || {};
      out.push({ id: id, en: e.en || id, ko: e.ko || id, order: typeof e.order === 'number' ? e.order : 1000, deleted: e.deleted === true, builtin: false, saved: true });
    });
    out.sort((a, b) => (a.order - b.order) || (a.builtin === b.builtin ? 0 : a.builtin ? -1 : 1));
    out.forEach((x, i) => { x.order = i; });
    return out;
  }
  function ensureTaxDraft() {
    if (!state.ui.taxDraft || !state.ui.taxDirty) {
      state.ui.taxDraft = { categories: taxMerged('categories'), shells: taxMerged('shells') };
    }
    return state.ui.taxDraft;
  }

  /* ── 10-tier grade helpers (admin 10 / subadmin 9 fixed, regular users 1..8, missing = 1) ── */
  function defaultGradeName(n, lang) {
    const l = lang || state.lang;
    if (l === 'ko') return n === 10 ? '관리자' : n === 9 ? '부관리자' : n + '등급';
    return n === 10 ? 'Admin' : n === 9 ? 'Sub-admin' : 'Grade ' + n;
  }
  function gradeNameOf(n, lang) {
    const e = state.gradeNames && state.gradeNames[String(n)];
    const l = lang || state.lang;
    if (e && typeof e === 'object') {
      const v = l === 'ko' ? (e.ko || e.en) : (e.en || e.ko);
      if (v) return v;
    }
    return defaultGradeName(n, l);
  }
  function userGrade(u, uid) {
    const r = roleOfUid(uid);
    if (r === 'admin') return 10;
    if (r === 'subadmin') return 9;
    const raw = u ? u.grade : null;
    const g = (raw === undefined || raw === null || raw === '') ? 1 : Number(raw);
    return (Number.isInteger(g) && g >= 1 && g <= 8) ? g : 1;
  }
  function gradeOf(profile, role) {
    if (role === 'admin') return 10;
    if (role === 'subadmin') return 9;
    const raw = profile ? profile.grade : null;
    const g = (raw === undefined || raw === null || raw === '') ? 1 : Number(raw);
    return (Number.isInteger(g) && g >= 1 && g <= 8) ? g : 1;
  }
  function postMinGrade(p) {
    const raw = p ? p.minGrade : null;
    const g = (raw === undefined || raw === null || raw === '') ? 1 : Number(raw);
    return (Number.isInteger(g) && g >= 1 && g <= 10) ? g : 1;
  }
  function gradeLabel(g) { return t('adm.grade.user', { g: g, name: gradeNameOf(g) }); }
  function gradeNumLabel(g) { return t('adm.grade.num', { g: g, name: gradeNameOf(g) }); }
  function gradeOptionsHtml(from, to, cur, attrs) {
    const out = [];
    for (let n = from; n <= to; n++) out.push('<option value="' + n + '"' + (Number(cur) === n ? ' selected' : '') + '>' + esc(from === 1 && to === 10 ? t('adm.posts.gradeBadge', { n: n }) : gradeNumLabel(n)) + '</option>');
    return out.join('');
  }

  /* ── toast / modal / download ── */
  function toast(msg, kind) {
    const root = $('#toastRoot'); if (!root) return;
    const el = document.createElement('div'); el.className = 'toast' + (kind ? ' ' + kind : ''); el.textContent = msg;
    root.appendChild(el); setTimeout(() => { try { el.remove(); } catch (e) {} }, 2600);
  }
  function openModal(inner) {
    const root = $('#modalRoot');
    root.innerHTML = '<div class="modal-backdrop" data-backdrop><div class="modal" role="dialog" aria-modal="true">' + inner + '</div></div>';
    const bd = $('.modal-backdrop', root);
    bd.addEventListener('click', (e) => { if (e.target === bd) closeModal(); });
  }
  function closeModal() { const r = $('#modalRoot'); if (r) r.innerHTML = ''; }
  function downloadFile(filename, content, mime) {
    const blob = new Blob([content], { type: mime || 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = filename; a.style.display = 'none';
    document.body.appendChild(a); a.click();
    setTimeout(() => { try { a.remove(); URL.revokeObjectURL(url); } catch (e) {} }, 500);
  }
  function csvCell(v) {
    let s = v === undefined || v === null ? '' : (typeof v === 'object' ? JSON.stringify(v) : String(v));
    if (/^[=+\-@]/.test(s)) s = "'" + s; // CSV formula injection protection
    if (/[",\n\r]/.test(s)) s = '"' + s.replace(/"/g, '""') + '"';
    return s;
  }
  function toCsv(rows, cols) {
    const head = cols.map(csvCell).join(',');
    const body = rows.map((r) => cols.map((c) => csvCell(r[c])).join(',')).join('\n');
    return '\ufeff' + head + '\n' + body + '\n';
  }

  /* ── logging ── */
  function logAction(action, targetType, targetId, metaObj) {
    try {
      const roleName = state.role === 'admin' ? 'admin' : state.role === 'subadmin' ? 'subadmin' : 'user';
      const cookieId = getCookie('jjy_vid') || ('vid_admin_' + Math.random().toString(36).slice(2, 12));
      fdb.collection('logs').add({
        actorUid: state.user ? state.user.uid : '', actorEmail: state.user ? (state.user.email || '') : '', actorRole: roleName,
        action: String(action).slice(0, 60), targetType: String(targetType || '').slice(0, 40), targetId: String(targetId || '').slice(0, 128),
        meta: JSON.stringify(metaObj || {}).slice(0, 4000), userAgent: ua400(), cookieId: String(cookieId).slice(0, 64), createdAt: Date.now(),
      }).then(() => refreshLogs()).catch(() => {});
    } catch (e) { /* ignore */ }
  }
  async function refreshLogs(force) {
    try {
      const ls = await fdb.collection('logs').get();
      state.logs = ls.docs.map((d) => Object.assign({ id: d.id }, d.data())).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
      if (isAdmin() && (force || state.section === 'audit' || state.section === 'overview')) renderSection();
    } catch (e) { console.warn('[WM Admin] logs list failed — check Firestore rules:', e); }
  }

  /* ── i18n / chrome ── */
  function applyStatic() {
    document.title = t('adm.title') + ' — Windows Manual For Developers';
    $$('[data-i18n]').forEach((el) => { el.textContent = t(el.getAttribute('data-i18n')); });
    const lg = $('#admLangLabel'); if (lg) lg.textContent = state.lang === 'ko' ? 'English' : '한국어';
    if (state.user) {
      const emailEl = $('#admMeEmail'); if (emailEl) emailEl.textContent = state.user.email || '';
      const roleEl = $('#admMeRole'); if (roleEl) { roleEl.className = 'role-badge ' + (state.role === 'admin' ? 'admin' : 'subadmin'); roleEl.textContent = state.role === 'admin' ? 'admin' : 'subadmin'; }
      const top = $('#admWhoTop'); if (top) top.textContent = (state.user.email || '') + ' · ' + state.role;
    }
  }
  function toggleLang() {
    state.lang = state.lang === 'en' ? 'ko' : 'en';
    setCookie('wm_lang', state.lang, 31536000);
    try { localStorage.setItem('wm_lang', state.lang); } catch (e) {}
    applyStatic();
    renderSection();
  }

  /* ── auth & access ── */
  function showGate(id) {
    ['adminAuth', 'adminDenied', 'adminApp'].forEach((g) => { const el = document.getElementById(g); if (el) el.hidden = (g !== id); });
  }
  function detachAdminListeners() {
    if (state.roleUnsub) { try { state.roleUnsub(); } catch (e) {} state.roleUnsub = null; }
    if (state.profileUnsub) { try { state.profileUnsub(); } catch (e) {} state.profileUnsub = null; }
    state.myProfile = null;
  }
  function attachOwnProfileListener(uid) {
    if (state.profileUnsub) { try { state.profileUnsub(); } catch (e) {} state.profileUnsub = null; }
    state.profileUnsub = fdb.collection('users').doc(uid).onSnapshot((snap) => {
      state.myProfile = snap.exists ? snap.data() : null;
      if (isStaff()) renderSection();
    }, () => {});
  }
  function handleAuth(user) {
    if (!user) {
      detachAdminListeners();
      detachDataListeners();
      state.user = null; state.role = 'none'; state.profile = null;
      state.users = {}; state.roles = {}; state.shareLinks = {}; state.shareQuotaToday = {}; state.posts = []; state.logs = [];
      state.taxonomy = { categories: {}, shells: {} }; state.myProfile = null; state.gradeNames = {}; state.domainHosts = {};
      state.optimization = null; state.ui.optDraft = null; state.ui.optDirty = false; state.ui.optError = '';
      state.ui.gradeDraft = null; state.ui.gradeDirty = false; state.ui.gradeError = '';
      state.ui.userSel = {}; state.ui.postSel = {}; state.ui.trashSel = {}; state.ui.actSel = {};
      state.activityData = { codes: [], views: [], visits: [], redirects: [], loaded: false }; state.activityLoading = false;
      state.ui.excelEdits = {}; state.ui.excelErrors = []; state.ui.taxDraft = null; state.ui.taxDirty = false; state.ui.taxErrors = '';
      state.ui.actType = 'all'; state.ui.actUser = 'all'; state.ui.actQuery = ''; state.ui.actFrom = ''; state.ui.actTo = ''; state.ui.actShowDeleted = false;
      state.ui.domainPolicyFilter = 'all'; state.ui.domainScopeFilter = 'all'; state.ui.domainStatusFilter = 'live'; state.ui.domainQuery = '';
      state.ui.logQuery = ''; state.ui.logPrefix = 'all'; state.ui.logActor = 'all'; state.ui.logFrom = ''; state.ui.logTo = '';
      showGate('adminAuth');
      return;
    }
    state.user = { uid: user.uid, email: user.email || '' };
    if (state.lastUid !== user.uid) {
      // fresh sign-in (new account): start on Overview and reload Firestore data
      state.lastUid = user.uid;
      state.section = 'overview';
      state.fsLoaded = false;
      state.ui.permUid = '';
      state.ui.userFilter = 'all'; state.ui.userQuery = '';
      state.ui.usersView = 'list'; state.ui.excelEdits = {}; state.ui.excelErrors = [];
      state.ui.taxDraft = null; state.ui.taxDirty = false; state.ui.taxErrors = '';
      state.ui.actType = 'all'; state.ui.actUser = 'all'; state.ui.actQuery = ''; state.ui.actFrom = ''; state.ui.actTo = ''; state.ui.actShowDeleted = false;
      state.ui.logQuery = ''; state.ui.logPrefix = 'all'; state.ui.logActor = 'all'; state.ui.logFrom = ''; state.ui.logTo = '';
      state.ui.gradeDraft = null; state.ui.gradeDirty = false; state.ui.gradeError = '';
      state.ui.optDraft = null; state.ui.optDirty = false; state.ui.optError = '';
      state.ui.userSel = {}; state.ui.postSel = {}; state.ui.trashSel = {}; state.ui.actSel = {};
      state.ui.domainPolicyFilter = 'all'; state.ui.domainScopeFilter = 'all'; state.ui.domainStatusFilter = 'live'; state.ui.domainQuery = '';
      state.ui.userBulkGrade = 1; state.ui.postBulkGrade = 1; state.ui.trashBulkGrade = 1;
    }
    // role listener — roles/{uid} exists ONLY for admin / subadmin (Console-only); missing doc = regular user
    if (state.roleUnsub) { try { state.roleUnsub(); } catch (e) {} state.roleUnsub = null; }
    state.roleUnsub = fdb.collection('roles').doc(user.uid).onSnapshot((snap) => {
      const rv = snap.exists ? String((snap.data() || {}).role || '') : '';
      state.role = (rv === 'admin' || rv === 'subadmin') ? rv : 'user';
      applyStatic();
      if (state.role === 'admin' || state.role === 'subadmin') {
        showGate('adminApp');
        applyRoleVisibility();
        const h = parseHash();
        if (h && h.sec) { state.section = h.sec; }
        if (h && h.uid) { state.ui.permUid = h.uid; }
        attachDataListeners();
        attachOwnProfileListener(user.uid);
        if (!state.fsLoaded) loadFirestore();
        applyStatic();
        renderSection();
      } else {
        showGate('adminDenied');
        const who = $('#admDeniedWho'); if (who) who.textContent = (state.user.email || '') + ' (' + state.role + ')';
      }
    }, () => { showGate('adminDenied'); });
  }
  function isAdmin() { return state.role === 'admin'; }
  function isStaff() { return state.role === 'admin' || state.role === 'subadmin'; }
  function allowedSections() { return isAdmin() ? ALL_SECTIONS : SUBADMIN_SECTIONS; }
  function sectionAllowed(sec) { return allowedSections().indexOf(sec) >= 0; }
  function parseHash() {
    const h = String(location.hash || '').replace(/^#/, '');
    if (!h) return null;
    try {
      const p = new URLSearchParams(h);
      const out = {};
      const sec = p.get('sec'); if (sec) out.sec = sec === 'logs' ? 'activity' : sec;
      const uid = p.get('uid'); if (uid) out.uid = uid;
      return out.sec || out.uid ? out : null;
    } catch (e) { return null; }
  }
  function applyHash() {
    const h = parseHash(); if (!h || !isStaff()) return;
    if (h.sec && h.sec !== state.section) clearAllSelections();
    if (h.sec) state.section = h.sec;
    if (h.uid) state.ui.permUid = h.uid;
    renderSection();
  }
  function clearAllSelections() {
    state.ui.userSel = {}; state.ui.postSel = {}; state.ui.trashSel = {}; state.ui.actSel = {};
  }
  function updateSelCounter(prefix, map) {
    const el = document.getElementById(prefix + 'SelCount');
    if (el) el.textContent = t('adm.sel.count', { n: Object.keys(map || {}).length });
  }
  function setHash(sec, uid) {
    const h = '#sec=' + encodeURIComponent(sec || 'overview') + (uid ? '&uid=' + encodeURIComponent(uid) : '');
    try { history.replaceState(null, '', h); } catch (e) { try { location.hash = h; } catch (e2) {} }
  }
  function applyRoleVisibility() {
    // Subadmin sees exactly two tabs: Users & Approvals and Posts Moderation.
    const allow = allowedSections();
    $$('#sideNav .side-item').forEach((b) => { b.hidden = allow.indexOf(b.getAttribute('data-sec')) < 0; });
    if (ALL_SECTIONS.indexOf(state.section) < 0) state.section = isAdmin() ? 'overview' : 'users';
    if (!isAdmin() && state.section === 'overview') state.section = 'users';
  }

  function attachDataListeners() {
    if (state.listenersAttached) return;
    state.listenersAttached = true;
    state.dataUnsubs.push(fdb.collection('users').onSnapshot((snap) => {
      const map = {};
      snap.docs.forEach((d) => { map[d.id] = d.data(); });
      state.users = map;
      renderSection();
      if (isAdmin()) scheduleQuotaRefresh();
    }, () => {}));
    state.dataUnsubs.push(fdb.collection('roles').onSnapshot((snap) => {
      const map = {};
      snap.docs.forEach((d) => { const v = d.data() || {}; if (v.role === 'admin' || v.role === 'subadmin') map[d.id] = v.role; });
      state.roles = map;
      renderSection();
    }, () => {}));
    // gradeNames/main — admin-editable grade display names (signed-in read for staff)
    state.dataUnsubs.push(fdb.collection('gradeNames').doc('main').onSnapshot((snap) => {
      const v = snap.exists ? (snap.data() || {}) : {};
      state.gradeNames = (v.names && typeof v.names === 'object') ? v.names : {};
      if (state.section === 'grades' && !state.ui.gradeDirty) state.ui.gradeDraft = null;
      renderSection();
    }, () => {}));
    // trustedDomains/main/hosts — admin-managed allow / block rules (signed-in read)
    state.dataUnsubs.push(fdb.collection('trustedDomains').doc('main').collection('hosts').onSnapshot((snap) => {
      const map = {};
      snap.docs.forEach((d) => { map[d.id] = d.data() || {}; });
      state.domainHosts = map;
      if (state.section === 'domains') renderSection();
    }, () => { state.domainHosts = {}; }));
    if (isAdmin()) {
      state.dataUnsubs.push(fdb.collection('siteControl').doc('state').onSnapshot((snap) => {
        state.siteControl = Object.assign({}, DEFAULT_SC, snap.exists ? (snap.data() || {}) : {});
        renderSection();
      }, () => {}));
      // optimization/main — public performance config (presets + force event); refresh the draft unless edited
      state.dataUnsubs.push(fdb.collection('optimization').doc('main').onSnapshot((snap) => {
        state.optimization = snap.exists ? (snap.data() || {}) : null;
        if (state.section === 'optimization' && !state.ui.optDirty) { state.ui.optDraft = null; renderSection(); }
      }, () => { state.optimization = null; }));
      state.dataUnsubs.push(fdb.collection('shareLinks').onSnapshot((snap) => {
        const map = {};
        snap.docs.forEach((d) => { map[d.id] = d.data(); });
        state.shareLinks = map;
        renderSection();
      }, () => {}));
      ['categories', 'shells'].forEach((kind) => {
        state.dataUnsubs.push(fdb.collection('taxonomy').doc('main').collection(kind).onSnapshot((snap) => {
          const map = {};
          snap.docs.forEach((d) => { map[d.id] = d.data() || {}; });
          state.taxonomy[kind] = map;
          if (state.section === 'taxonomy' && !state.ui.taxDirty) { state.ui.taxDraft = null; renderSection(); }
        }, () => {}));
      });
      scheduleQuotaRefresh();
    }
  }
  function detachDataListeners() {
    (state.dataUnsubs || []).forEach((u) => { try { u(); } catch (e) {} });
    state.dataUnsubs = [];
    state.listenersAttached = false;
    clearTimeout(state.quotaTimer);
  }
  function scheduleQuotaRefresh() {
    clearTimeout(state.quotaTimer);
    state.quotaTimer = setTimeout(refreshQuotaToday, 100);
  }
  async function refreshQuotaToday() {
    const today = localDateStr();
    const uids = Object.keys(state.users || {});
    const next = {};
    for (let i = 0; i < uids.length; i++) {
      try {
        const snap = await fdb.collection('shareQuota').doc(uids[i]).collection('days').doc(today).get();
        if (snap.exists) next[uids[i]] = Number((snap.data() || {}).count || 0);
      } catch (e) { /* ignore */ }
    }
    state.shareQuotaToday = next;
    if (state.section === 'shares') renderSection();
  }
  async function loadFirestore() {
    try {
      // Admin: isAdmin() proves any list query (unfiltered posts incl. soft-deleted, all grades).
      // Subadmin: the staff list rule still requires the minGrade gate, so the query MUST carry
      // .where('minGrade','<=',9) (single-field index) — an unfiltered query is rejected by
      // Firestore's static query analyzer with permission-denied.
      const postsQuery = isAdmin() ? fdb.collection('posts') : fdb.collection('posts').where('minGrade', '<=', 9);
      const ps = await postsQuery.get();
      state.posts = ps.docs.map((d) => Object.assign({ id: d.id }, d.data())).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    } catch (e) {
      console.error('[WM Admin] posts list failed (' + ((e && e.code) || 'error') + ') — check Firestore rules:', e);
      const m = String((e && e.message) || '').match(/https:\/\/console\.firebase\.google\.com[^\s"'<>]+/);
      if (m) console.error('[WM Admin] Create the missing Firestore composite index here: ' + m[0]);
    }
    if (isAdmin()) {
      try {
        const ls = await fdb.collection('logs').get();
        state.logs = ls.docs.map((d) => Object.assign({ id: d.id }, d.data())).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
      } catch (e) { console.error('[WM Admin] logs list failed — check Firestore rules:', e); }
    } else {
      state.logs = [];
    }
    state.fsLoaded = true;
    renderSection();
  }
  function roleOfUid(uid) { const r = state.roles[uid]; return (r === 'admin' || r === 'subadmin') ? r : 'user'; }
  function userName(uid) { const u = state.users[uid]; return u ? (u.email || u.displayName || uid) : uid; }

  /* ── actions ── */
  async function setUserStatus(uid, status) {
    if (['pending', 'approved', 'rejected'].indexOf(status) < 0) return;
    const target = state.users[uid]; if (!target) return;
    const targetRole = roleOfUid(uid);
    const isSelf = !!state.user && uid === state.user.uid;
    if (!isAdmin() && (targetRole === 'admin' || targetRole === 'subadmin' || isSelf)) { toast(t('adm.action.denied'), 'red'); return; }
    if (isSelf && status !== 'approved') { toast(t('adm.action.denied'), 'red'); return; }
    const now = Date.now();
    const patch = status === 'approved'
      ? { status: 'approved', approvedBy: state.user.uid, approvedAt: now }
      : { status: status, approvedBy: '', approvedAt: 0 };
    try {
      await fdb.collection('users').doc(uid).update(patch);
    } catch (e) { toast(t('adm.action.failed'), 'red'); return; }
    const act = status === 'approved' ? 'admin.user_approve' : status === 'rejected' ? 'admin.user_reject' : 'admin.user_pending';
    logAction(act, 'user', uid, { status: status });
    toast(status === 'approved' ? t('adm.userApproved') : status === 'rejected' ? t('adm.userRejected') : t('adm.userPending'), 'green');
  }
  function openPermissionsFor(uid) {
    if (!isAdmin()) { toast(t('adm.action.denied'), 'red'); return; }
    if (!state.users[uid]) return;
    state.ui.permUid = uid;
    state.section = 'permissions';
    setHash('permissions', uid);
    renderSection();
  }
  async function selfApproveAdmin() {
    if (!state.user || state.role !== 'admin') { toast(t('adm.self.denied'), 'red'); return; }
    const uid = state.user.uid;
    const now = Date.now();
    try {
      await fdb.collection('users').doc(uid).update({ status: 'approved', approvedBy: uid, approvedAt: now });
    } catch (e) { toast(t('adm.action.failed'), 'red'); return; }
    logAction('admin.self_approve', 'user', uid, { self: true, approvedBy: uid });
    toast(t('adm.self.done'), 'green');
  }
  async function saveRestrictions(uid) {
    const target = state.users[uid]; if (!target) return;
    const targetRole = roleOfUid(uid);
    // Admin restrictions are immutable in Firestore rules — UI blocks it for everyone (self + other admins).
    if (targetRole === 'admin') { toast(t('adm.perm.adminLocked'), 'red'); return; }
    if (!isAdmin() && targetRole === 'subadmin') { toast(t('adm.perm.blocked'), 'red'); return; }
    const restrictions = {
      canCreate: !!($('#permCanCreate') || {}).checked,
      canShare: !!($('#permCanShare') || {}).checked,
      canEditOwn: !!($('#permCanEditOwn') || {}).checked,
      banned: !!($('#permBanned') || {}).checked,
      timeoutUntil: (() => { const v = ($('#permTimeout') || {}).value; if (!v) return 0; const ms = new Date(v).getTime(); return isNaN(ms) ? 0 : ms; })(),
    };
    try {
      await fdb.collection('users').doc(uid).update({ restrictions: restrictions });
    } catch (e) { toast(t('adm.action.failed'), 'red'); return; }
    logAction('admin.restrictions_update', 'user', uid, restrictions);
    toast(t('adm.perm.saved'), 'green');
  }
  async function softDeletePost(id) {
    if (!isStaff()) return;
    if (state.siteControl.readOnly) { toast(t('adm.action.failed'), 'red'); return; }
    const now = Date.now();
    try {
      await fdb.collection('posts').doc(id).update({ deleted: true, deletedAt: now, deletedBy: state.user.uid, updatedAt: now });
      const p = state.posts.find((x) => x.id === id); if (p) { p.deleted = true; p.deletedAt = now; p.deletedBy = state.user.uid; p.updatedAt = now; }
      logAction('admin.post_soft_delete', 'post', id, {});
      toast(t('adm.postSoftDeleted'), 'green');
      renderSection();
    } catch (e) { toast(t('adm.action.failed'), 'red'); }
  }
  async function restorePost(id) {
    if (!isStaff()) return;
    if (state.siteControl.readOnly) { toast(t('adm.action.failed'), 'red'); return; }
    const now = Date.now();
    try {
      await fdb.collection('posts').doc(id).update({ deleted: false, deletedAt: 0, deletedBy: '', updatedAt: now });
      const p = state.posts.find((x) => x.id === id); if (p) { p.deleted = false; p.deletedAt = 0; p.deletedBy = ''; p.updatedAt = now; }
      logAction('admin.post_restore', 'post', id, {});
      toast(t('adm.postRestored'), 'green');
      renderSection();
    } catch (e) { toast(t('adm.action.failed'), 'red'); }
  }
  async function shareLinkSoftDelete(id, restore) {
    const now = Date.now();
    try {
      if (restore) await fdb.collection('shareLinks').doc(id).update({ deleted: false, deletedAt: 0, deletedBy: '' });
      else await fdb.collection('shareLinks').doc(id).update({ deleted: true, deletedAt: now, deletedBy: state.user.uid });
      logAction(restore ? 'admin.share_restore' : 'admin.share_soft_delete', 'shareLink', id, {});
      toast(restore ? t('adm.linkRestored') : t('adm.linkSoftDeleted'), 'green');
    } catch (e) { toast(t('adm.action.failed'), 'red'); }
  }
  function shareLinkUrl(id) {
    const base = location.origin + location.pathname.replace(/admin\/(index\.html)?$/, '');
    return base + 'share?id=' + encodeURIComponent(id);
  }
  function copyTextFallback(text) {
    const ta = document.createElement('textarea'); ta.value = text; ta.style.position = 'fixed'; ta.style.top = '-1000px';
    document.body.appendChild(ta); ta.select(); let ok = false; try { ok = document.execCommand('copy'); } catch (e) {} ta.remove(); return ok;
  }
  async function copyToClipboard(text) {
    try { if (navigator.clipboard && navigator.clipboard.writeText) { await navigator.clipboard.writeText(text); return true; } } catch (e) {}
    return copyTextFallback(text);
  }
  async function saveDailyLimit() {
    if (!isAdmin()) { toast(t('adm.action.denied'), 'red'); return; }
    const input = $('#admDailyLimitInput'); if (!input) return;
    const val = Number(input.value);
    if (!Number.isInteger(val) || val < 0 || val > 100) { toast(t('adm.action.failed'), 'red'); return; }
    const cur = state.siteControl || {};
    const obj = {
      readOnly: !!cur.readOnly, lockdown: !!cur.lockdown, autoApproveSignup: !!cur.autoApproveSignup,
      dailyShareLimit: val, maintenanceMessage: String(cur.maintenanceMessage || '').slice(0, 500),
      updatedAt: Date.now(), updatedBy: state.user.uid,
    };
    try {
      await fdb.collection('siteControl').doc('state').set(obj);
      logAction('admin.daily_limit_update', 'siteControl', 'dailyShareLimit', { value: val });
      toast(t('adm.shares.limitSaved'), 'green');
    } catch (e) { toast(t('adm.action.failed'), 'red'); }
  }
  async function saveSiteControl() {
    if (!isAdmin()) { toast(t('adm.action.denied'), 'red'); return; }
    const ro = !!($('#scReadOnly') || {}).checked;
    const lk = !!($('#scLockdown') || {}).checked;
    const aa = !!($('#scAutoApprove') || {}).checked;
    const limitNum = Number(($('#scDailyLimit') || {}).value);
    const msg = String(($('#scMessage') || {}).value || '');
    if (!Number.isInteger(limitNum) || limitNum < 0 || limitNum > 100) { toast(t('adm.action.failed'), 'red'); return; }
    const obj = {
      readOnly: ro, lockdown: lk, autoApproveSignup: aa, dailyShareLimit: limitNum,
      maintenanceMessage: msg.slice(0, 500), updatedAt: Date.now(), updatedBy: state.user.uid,
    };
    try {
      await fdb.collection('siteControl').doc('state').set(obj);
    } catch (e) { toast(t('adm.action.failed'), 'red'); return; }
    logAction('admin.site_control_update', 'siteControl', 'state', { readOnly: ro, lockdown: lk, autoApproveSignup: aa, dailyShareLimit: limitNum });
    toast(t('adm.sc.saved'), 'green');
  }
  function openReauthModal(kind, id) {
    if (!isAdmin()) { toast(t('adm.action.denied'), 'red'); return; }
    openModal(
      '<div class="modal-head"><h3>⚠ ' + esc(t('adm.reauth.title')) + '</h3><button class="modal-close" type="button" data-close>✕</button></div>' +
      '<div class="modal-body">' +
      '<div class="warn-box">' + esc(t('adm.reauth.text')) + '</div>' +
      '<div class="mono" style="margin-bottom:10px">' + esc(kind) + ': ' + esc(id) + '</div>' +
      '<div class="field"><label>' + esc(t('adm.reauth.password')) + '</label><input type="password" id="reauthPassword" autocomplete="current-password" maxlength="128"></div>' +
      '<div id="reauthError" class="form-error" hidden></div>' +
      '</div>' +
      '<div class="modal-foot"><button class="btn ghost" type="button" data-close>' + esc(t('adm.cancel') || 'Cancel') + '</button>' +
      '<button class="btn danger" type="button" id="reauthConfirmBtn">' + esc(t('adm.reauth.confirm')) + '</button></div>'
    );
    const btn = $('#reauthConfirmBtn');
    if (btn) btn.addEventListener('click', async () => {
      const pw = ($('#reauthPassword') || {}).value || '';
      const errEl = $('#reauthError');
      const showErr = (m) => { if (errEl) { errEl.textContent = m; errEl.hidden = false; } };
      if (!auth.currentUser || !state.user) return;
      btn.disabled = true;
      try {
        const cred = firebase.auth.EmailAuthProvider.credential(state.user.email, pw);
        await auth.currentUser.reauthenticateWithCredential(cred);
      } catch (e) {
        showErr(t('adm.reauth.wrong'));
        btn.disabled = false;
        return;
      }
      try {
        if (kind === 'post') {
          await fdb.collection('posts').doc(id).delete();
          state.posts = state.posts.filter((p) => p.id !== id);
          logAction('admin.hard_delete_post', 'post', id, { permanent: true });
        } else if (kind === 'share') {
          await fdb.collection('shareLinks').doc(id).delete();
          logAction('admin.hard_delete_share', 'shareLink', id, { permanent: true });
        } else if (kind === 'domain') {
        const cur = (state.domainHosts || {})[id] || {};
        await fdb.collection('trustedDomains').doc('main').collection('hosts').doc(id).delete();
        logAction('admin.domain_hard_delete', 'trustedDomain', id, { permanent: true, host: cur.host || '', policy: cur.policy || '', scope: cur.scope || '' });
      } else if (kind === 'act_code' || kind === 'act_view' || kind === 'act_visit' || kind === 'act_redirect') {
          const ak = kind.slice(4);
          if (ak === 'visit') {
            await fdb.collection('shareVisits').doc(id).delete();
            logAction('admin.activity_hard_delete', 'activity_visit', id, { permanent: true, kind: ak });
          } else {
            const sp = String(id).split('/');
            const ownerUid = sp[0];
            const docId = sp.slice(1).join('/');
            const colName = ak === 'code' ? 'activity_codes' : ak === 'view' ? 'activity_views' : 'activity_redirects';
            await fdb.collection('users').doc(ownerUid).collection(colName).doc(docId).delete();
            logAction('admin.activity_hard_delete', 'activity_' + ak, docId, { permanent: true, uid: ownerUid, kind: ak });
          }
          await loadAllActivity();
        }
        closeModal();
        toast(t('adm.reauth.done'), 'green');
        renderSection();
      } catch (e) {
        showErrorToModal(t('adm.reauth.failed'));
        btn.disabled = false;
      }
    });
  }
  function showErrorToModal(m) { const errEl = $('#reauthError'); if (errEl) { errEl.textContent = m; errEl.hidden = false; } }

  /* ── generic bulk re-auth modal: EVERY bulk action requires the admin password first ── */
  function openBulkReauth(opts) {
    if (!isAdmin()) { toast(t('adm.grade.adminOnly'), 'red'); return; }
    const danger = opts.danger !== false;
    openModal(
      '<div class="modal-head"><h3>⚠ ' + esc(opts.title || t('adm.reauth.bulkTitle')) + '</h3><button class="modal-close" type="button" data-close>✕</button></div>' +
      '<div class="modal-body">' +
      '<div class="warn-box">' + esc(opts.text || t('adm.reauth.bulkText')) + '</div>' +
      (opts.summary ? '<div class="mono" id="reauthSummary">' + esc(opts.summary) + '</div>' : '') +
      '<div class="field"><label>' + esc(t('adm.reauth.password')) + '</label><input type="password" id="reauthPassword" autocomplete="current-password" maxlength="128"></div>' +
      '<div id="reauthError" class="form-error" hidden></div>' +
      '</div>' +
      '<div class="modal-foot"><button class="btn ghost" type="button" data-close>' + esc(t('adm.cancel') || 'Cancel') + '</button>' +
      '<button class="btn ' + (danger ? 'danger' : 'primary') + '" type="button" id="reauthConfirmBtn">' + esc(opts.confirmLabel || t('adm.reauth.confirmApply')) + '</button></div>'
    );
    const btn = $('#reauthConfirmBtn');
    if (btn) btn.addEventListener('click', async () => {
      const pw = ($('#reauthPassword') || {}).value || '';
      const errEl = $('#reauthError');
      const showErr = (m) => { if (errEl) { errEl.textContent = m; errEl.hidden = false; } };
      if (!auth.currentUser || !state.user) return;
      btn.disabled = true;
      try {
        const cred = firebase.auth.EmailAuthProvider.credential(state.user.email, pw);
        await auth.currentUser.reauthenticateWithCredential(cred);
      } catch (e) {
        showErr(opts.wrongMsg || t('adm.reauth.wrongBulk'));
        btn.disabled = false;
        return;
      }
      try {
        await opts.run();
        closeModal();
        renderSection();
      } catch (e) {
        console.warn('[WM Admin] bulk action failed', e);
        showErrorToModal(t('adm.action.failed'));
        btn.disabled = false;
      }
    });
  }

  /* ── single-row grade change (admin only; regular users 1..8) ── */
  async function setUserGrade(uid, grade) {
    if (!isAdmin()) { toast(t('adm.grade.adminOnly'), 'red'); renderSection(); return; }
    const u = state.users[uid]; if (!u) return;
    if (roleOfUid(uid) !== 'user') { toast(t('adm.action.denied'), 'red'); renderSection(); return; }
    const g = Number(grade);
    if (!Number.isInteger(g) || g < 1 || g > 8) { toast(t('adm.grade.failed'), 'red'); renderSection(); return; }
    const prev = userGrade(u, uid);
    try {
      await fdb.collection('users').doc(uid).update({ grade: g });
    } catch (e) { toast(t('adm.grade.failed'), 'red'); renderSection(); return; }
    logAction('admin.user_grade_update', 'user', uid, { grade: g, prev: prev });
    toast(t('adm.grade.saved', { email: u.email || uid, g: g, name: gradeNameOf(g) }), 'green');
  }
  function selectedRegularUids() {
    const sel = state.ui.userSel || {};
    return Object.keys(sel).filter((uid) => state.users[uid] && roleOfUid(uid) === 'user');
  }
  function bulkUserGrade() {
    if (!isAdmin()) { toast(t('adm.grade.adminOnly'), 'red'); return; }
    const uids = selectedRegularUids();
    if (!uids.length) { toast(t('adm.bulk.none'), 'red'); return; }
    const g = Number(state.ui.userBulkGrade);
    if (!Number.isInteger(g) || g < 1 || g > 8) { toast(t('adm.grade.failed'), 'red'); return; }
    openBulkReauth({
      title: t('adm.reauth.bulkTitle'), text: t('adm.reauth.bulkText'),
      summary: t('adm.bulk.user.summaryGrade', { g: g, name: gradeNameOf(g), n: uids.length }),
      confirmLabel: t('adm.reauth.confirmApply'), danger: false,
      run: async () => {
        const prev = {};
        uids.forEach((uid) => { prev[uid] = userGrade(state.users[uid], uid); });
        const batch = fdb.batch();
        uids.forEach((uid) => { batch.update(fdb.collection('users').doc(uid), { grade: g }); });
        await batch.commit();
        logAction('admin.bulk_user_grade_update', 'user', uids.slice(0, 2).join(','), { grade: g, count: uids.length, uids: uids.slice(0, 100), prev: prev });
        state.ui.userSel = {};
        toast(t('adm.bulk.user.gradeDone', { n: uids.length, g: g, name: gradeNameOf(g) }), 'green');
      }
    });
  }
  function bulkUserStatus(status) {
    if (!isAdmin()) { toast(t('adm.action.denied'), 'red'); return; }
    if (['pending', 'approved', 'rejected'].indexOf(status) < 0) return;
    const uids = selectedRegularUids().filter((uid) => uid !== state.user.uid);
    if (!uids.length) { toast(t('adm.bulk.none'), 'red'); return; }
    openBulkReauth({
      title: t('adm.reauth.bulkTitle'), text: t('adm.reauth.bulkText'),
      summary: t('adm.bulk.user.summaryStatus', { s: status, n: uids.length }),
      confirmLabel: t('adm.reauth.confirmApply'), danger: status === 'rejected',
      run: async () => {
        const now = Date.now();
        const batch = fdb.batch();
        uids.forEach((uid) => {
          const patch = status === 'approved'
            ? { status: 'approved', approvedBy: state.user.uid, approvedAt: now }
            : { status: status, approvedBy: '', approvedAt: 0 };
          batch.update(fdb.collection('users').doc(uid), patch);
        });
        await batch.commit();
        const act = status === 'approved' ? 'admin.bulk_user_approve' : status === 'rejected' ? 'admin.bulk_user_reject' : 'admin.bulk_user_pending';
        logAction(act, 'user', uids.slice(0, 2).join(','), { status: status, count: uids.length, uids: uids.slice(0, 100) });
        state.ui.userSel = {};
        toast(t('adm.bulk.user.statusDone', { n: uids.length }), 'green');
      }
    });
  }

  /* ── post visibility (minGrade) ── */
  async function setPostGrade(id, grade) {
    if (!isAdmin()) { toast(t('adm.grade.adminOnly'), 'red'); renderSection(); return; }
    const p = (state.posts || []).find((x) => x.id === id);
    const g = Number(grade);
    if (!p || !Number.isInteger(g) || g < 1 || g > 10) { toast(t('adm.posts.gradeFailed'), 'red'); renderSection(); return; }
    const prev = postMinGrade(p);
    const now = Date.now();
    try {
      await fdb.collection('posts').doc(id).update({ minGrade: g, updatedAt: now });
    } catch (e) { toast(t('adm.posts.gradeFailed'), 'red'); renderSection(); return; }
    p.minGrade = g; p.updatedAt = now;
    logAction('admin.post_grade_update', 'post', id, { minGrade: g, prev: prev });
    toast(t('adm.posts.gradeSet', { g: g }), 'green');
  }
  function selectedPostIds(sel, pool) {
    const out = [];
    Object.keys(sel || {}).forEach((id) => { if ((pool || state.posts).some((p) => p.id === id)) out.push(id); });
    return out;
  }
  async function batchPostsUpdate(ids, makePatch, chunkSize) {
    const size = chunkSize || 500;
    for (let i = 0; i < ids.length; i += size) {
      const chunk = ids.slice(i, i + size);
      const batch = fdb.batch();
      chunk.forEach((id, j) => { batch.update(fdb.collection('posts').doc(id), makePatch(id, i + j)); });
      await batch.commit();
    }
  }
  function bulkPostGrade() {
    if (!isAdmin()) { toast(t('adm.action.denied'), 'red'); return; }
    const ids = selectedPostIds(state.ui.postSel);
    if (!ids.length) { toast(t('adm.bulk.none'), 'red'); return; }
    const g = Number(state.ui.postBulkGrade);
    if (!Number.isInteger(g) || g < 1 || g > 10) { toast(t('adm.posts.gradeFailed'), 'red'); return; }
    openBulkReauth({
      title: t('adm.reauth.bulkTitle'), text: t('adm.reauth.bulkText'),
      summary: t('adm.posts.summaryGrade', { g: g, n: ids.length }),
      confirmLabel: t('adm.reauth.confirmApply'), danger: false,
      run: async () => {
        const now = Date.now();
        await batchPostsUpdate(ids, (id, j) => ({ minGrade: g, updatedAt: now + j }));
        ids.forEach((id) => { const p = state.posts.find((x) => x.id === id); if (p) { p.minGrade = g; p.updatedAt = now; } });
        logAction('admin.bulk_post_grade_update', 'post', ids.slice(0, 2).join(','), { minGrade: g, count: ids.length, ids: ids.slice(0, 100) });
        state.ui.postSel = {};
        toast(t('adm.posts.bulkDone', { g: g, n: ids.length }), 'green');
      }
    });
  }
  function bulkPostSoft() {
    if (!isAdmin()) { toast(t('adm.action.denied'), 'red'); return; }
    const ids = selectedPostIds(state.ui.postSel).filter((id) => { const p = state.posts.find((x) => x.id === id); return p && !p.deleted; });
    if (!ids.length) { toast(t('adm.bulk.none'), 'red'); return; }
    openBulkReauth({
      title: t('adm.reauth.bulkTitle'), text: t('adm.reauth.bulkText'),
      summary: t('adm.posts.summarySoft', { n: ids.length }),
      confirmLabel: t('adm.reauth.confirmApply'), danger: true,
      run: async () => {
        const now = Date.now();
        await batchPostsUpdate(ids, (id, j) => ({ deleted: true, deletedAt: now + j, deletedBy: state.user.uid, updatedAt: now + j }));
        ids.forEach((id) => { const p = state.posts.find((x) => x.id === id); if (p) { p.deleted = true; p.deletedAt = now; p.deletedBy = state.user.uid; p.updatedAt = now; } });
        logAction('admin.bulk_post_soft_delete', 'post', ids.slice(0, 2).join(','), { count: ids.length, ids: ids.slice(0, 100) });
        state.ui.postSel = {};
        toast(t('adm.posts.bulkSoftDone', { n: ids.length }), 'green');
      }
    });
  }
  function backfillMinGrade() {
    if (!isAdmin()) { toast(t('adm.action.denied'), 'red'); return; }
    const ids = (state.posts || []).filter((p) => p.minGrade === undefined || p.minGrade === null).map((p) => p.id);
    if (!ids.length) { toast(t('adm.posts.backfillDone', { n: 0 }), 'green'); return; }
    openBulkReauth({
      title: t('adm.reauth.bulkTitle'), text: t('adm.reauth.bulkText'),
      summary: t('adm.posts.summaryBackfill', { n: ids.length }),
      confirmLabel: t('adm.reauth.confirmApply'), danger: false,
      run: async () => {
        const now = Date.now();
        await batchPostsUpdate(ids, (id, j) => ({ minGrade: 1, updatedAt: now + j }));
        ids.forEach((id) => { const p = state.posts.find((x) => x.id === id); if (p) p.minGrade = 1; });
        logAction('admin.backfill_min_grade', 'post', 'minGrade', { minGrade: 1, count: ids.length, ids: ids.slice(0, 100) });
        state.ui.postSel = {};
        toast(t('adm.posts.backfillDone', { n: ids.length }), 'green');
      }
    });
  }
  function bulkTrashRestore() {
    if (!isAdmin()) { toast(t('adm.action.denied'), 'red'); return; }
    const ids = selectedPostIds(state.ui.trashSel).filter((id) => { const p = state.posts.find((x) => x.id === id); return p && p.deleted; });
    if (!ids.length) { toast(t('adm.bulk.none'), 'red'); return; }
    openBulkReauth({
      title: t('adm.reauth.bulkTitle'), text: t('adm.reauth.bulkText'),
      summary: t('adm.trash.summaryRestore', { n: ids.length }),
      confirmLabel: t('adm.reauth.confirmApply'), danger: false,
      run: async () => {
        const now = Date.now();
        await batchPostsUpdate(ids, (id, j) => ({ deleted: false, deletedAt: 0, deletedBy: '', updatedAt: now + j }));
        ids.forEach((id) => { const p = state.posts.find((x) => x.id === id); if (p) { p.deleted = false; p.deletedAt = 0; p.deletedBy = ''; p.updatedAt = now; } });
        logAction('admin.bulk_trash_restore', 'post', ids.slice(0, 2).join(','), { count: ids.length, ids: ids.slice(0, 100) });
        state.ui.trashSel = {};
        toast(t('adm.trash.bulkRestoreDone', { n: ids.length }), 'green');
      }
    });
  }
  function bulkTrashGrade() {
    if (!isAdmin()) { toast(t('adm.action.denied'), 'red'); return; }
    const ids = selectedPostIds(state.ui.trashSel).filter((id) => { const p = state.posts.find((x) => x.id === id); return p && p.deleted; });
    if (!ids.length) { toast(t('adm.bulk.none'), 'red'); return; }
    const g = Number(state.ui.trashBulkGrade);
    if (!Number.isInteger(g) || g < 1 || g > 10) { toast(t('adm.posts.gradeFailed'), 'red'); return; }
    openBulkReauth({
      title: t('adm.reauth.bulkTitle'), text: t('adm.reauth.bulkText'),
      summary: t('adm.trash.summaryGrade', { g: g, n: ids.length }),
      confirmLabel: t('adm.reauth.confirmApply'), danger: false,
      run: async () => {
        const now = Date.now();
        await batchPostsUpdate(ids, (id, j) => ({ minGrade: g, updatedAt: now + j }));
        ids.forEach((id) => { const p = state.posts.find((x) => x.id === id); if (p) { p.minGrade = g; p.updatedAt = now; } });
        logAction('admin.bulk_trash_grade_update', 'post', ids.slice(0, 2).join(','), { minGrade: g, count: ids.length, ids: ids.slice(0, 100) });
        state.ui.trashSel = {};
        toast(t('adm.trash.bulkGradeDone', { g: g, n: ids.length }), 'green');
      }
    });
  }
  function bulkTrashHard() {
    if (!isAdmin()) { toast(t('adm.action.denied'), 'red'); return; }
    const ids = selectedPostIds(state.ui.trashSel).filter((id) => { const p = state.posts.find((x) => x.id === id); return p && p.deleted; });
    if (!ids.length) { toast(t('adm.bulk.none'), 'red'); return; }
    openBulkReauth({
      title: t('adm.reauth.bulkTitle'), text: t('adm.reauth.bulkText'),
      summary: t('adm.trash.summaryHard', { n: ids.length }),
      confirmLabel: t('adm.reauth.confirmApply'), danger: true,
      run: async () => {
        for (let i = 0; i < ids.length; i += 500) {
          const chunk = ids.slice(i, i + 500);
          const batch = fdb.batch();
          chunk.forEach((id) => { batch.delete(fdb.collection('posts').doc(id)); });
          await batch.commit();
        }
        state.posts = state.posts.filter((p) => ids.indexOf(p.id) < 0);
        logAction('admin.bulk_trash_hard_delete', 'post', ids.slice(0, 2).join(','), { permanent: true, count: ids.length, ids: ids.slice(0, 100) });
        state.ui.trashSel = {};
        toast(t('adm.trash.bulkHardDone', { n: ids.length }), 'green');
      }
    });
  }

  /* ── activity bulk actions (soft delete / restore / hard delete, all re-auth) ── */
  function actSelKey(r) { return r.kind + '|' + (r.uid || '') + '|' + (r.id || ''); }
  function activityCollectionRef(r) { return activityCollection(r.kind, r.uid).doc(r.id); }
  function selectedActivityRows() {
    const sel = state.ui.actSel || {};
    return buildActivityRows().filter((r) => Object.prototype.hasOwnProperty.call(sel, actSelKey(r)));
  }
  function bulkActivitySoft() {
    if (!isAdmin()) { toast(t('adm.action.denied'), 'red'); return; }
    const rows = selectedActivityRows().filter((r) => !r.deleted);
    if (!rows.length) { toast(t('adm.bulk.none'), 'red'); return; }
    openBulkReauth({
      title: t('adm.reauth.bulkTitle'), text: t('adm.reauth.bulkText'),
      summary: t('adm.act.summarySoft', { n: rows.length }),
      confirmLabel: t('adm.reauth.confirmApply'), danger: true,
      run: async () => {
        const now = Date.now();
        for (let i = 0; i < rows.length; i += 500) {
          const chunk = rows.slice(i, i + 500);
          const batch = fdb.batch();
          chunk.forEach((r, j) => batch.update(activityCollectionRef(r), { deleted: true, deletedAt: now + j, deletedBy: state.user.uid }));
          await batch.commit();
        }
        logAction('admin.bulk_activity_soft_delete', 'activity', rows.slice(0, 2).map((r) => r.id).join(','), { count: rows.length, keys: rows.slice(0, 100).map(actSelKey) });
        state.ui.actSel = {};
        toast(t('adm.act.bulkSoftDone', { n: rows.length }), 'green');
        state.activityLoading = false;
        await loadAllActivity();
      }
    });
  }
  function bulkActivityRestore() {
    if (!isAdmin()) { toast(t('adm.action.denied'), 'red'); return; }
    const rows = selectedActivityRows().filter((r) => r.deleted);
    if (!rows.length) { toast(t('adm.bulk.none'), 'red'); return; }
    openBulkReauth({
      title: t('adm.reauth.bulkTitle'), text: t('adm.reauth.bulkText'),
      summary: t('adm.act.summaryRestore', { n: rows.length }),
      confirmLabel: t('adm.reauth.confirmApply'), danger: false,
      run: async () => {
        for (let i = 0; i < rows.length; i += 500) {
          const chunk = rows.slice(i, i + 500);
          const batch = fdb.batch();
          chunk.forEach((r) => batch.update(activityCollectionRef(r), { deleted: false, deletedAt: 0, deletedBy: '' }));
          await batch.commit();
        }
        logAction('admin.bulk_activity_restore', 'activity', rows.slice(0, 2).map((r) => r.id).join(','), { count: rows.length, keys: rows.slice(0, 100).map(actSelKey) });
        state.ui.actSel = {};
        toast(t('adm.act.bulkRestoreDone', { n: rows.length }), 'green');
        state.activityLoading = false;
        await loadAllActivity();
      }
    });
  }
  function bulkActivityHard() {
    if (!isAdmin()) { toast(t('adm.action.denied'), 'red'); return; }
    const rows = selectedActivityRows();
    if (!rows.length) { toast(t('adm.bulk.none'), 'red'); return; }
    openBulkReauth({
      title: t('adm.reauth.bulkTitle'), text: t('adm.reauth.bulkText'),
      summary: t('adm.act.summaryHard', { n: rows.length }),
      confirmLabel: t('adm.reauth.confirmApply'), danger: true,
      run: async () => {
        for (let i = 0; i < rows.length; i += 500) {
          const chunk = rows.slice(i, i + 500);
          const batch = fdb.batch();
          chunk.forEach((r) => batch.delete(activityCollectionRef(r)));
          await batch.commit();
        }
        logAction('admin.bulk_activity_hard_delete', 'activity', rows.slice(0, 2).map((r) => r.id).join(','), { permanent: true, count: rows.length, keys: rows.slice(0, 100).map(actSelKey) });
        state.ui.actSel = {};
        toast(t('adm.act.bulkHardDone', { n: rows.length }), 'green');
        state.activityLoading = false;
        await loadAllActivity();
      }
    });
  }

  /* ── Grades tab: admin-editable display names for the 10 grades (gradeNames/main) ── */
  function gradeDraftList() {
    if (!state.ui.gradeDraft) {
      const list = [];
      for (let n = 1; n <= 10; n++) {
        const e = (state.gradeNames || {})[String(n)] || {};
        list.push({ n: n, en: typeof e.en === 'string' ? e.en : '', ko: typeof e.ko === 'string' ? e.ko : '' });
      }
      state.ui.gradeDraft = list;
    }
    return state.ui.gradeDraft;
  }
  function renderGrades() {
    if (!isAdmin()) return '<div class="warn-box">' + esc(t('adm.action.denied')) + '</div>';
    const list = gradeDraftList();
    let h = '<div class="hint-box">' + esc(t('adm.grades.hint')) + ' <span class="badge pending" id="gradeUnsaved"' + (state.ui.gradeDirty ? '' : ' hidden') + '>' + esc(t('adm.grades.unsaved')) + '</span></div>';
    h += '<div class="form-error" id="gradeNamesError"' + (state.ui.gradeError ? '' : ' hidden') + '>⚠ ' + esc(state.ui.gradeError || '') + '</div>';
    h += '<div class="panel"><h2>' + esc(t('adm.grades.title')) + '</h2><div class="tbl-wrap"><table class="tbl" id="gradesTable"><thead><tr><th>' + esc(t('adm.grades.grade')) + '</th><th>' + esc(t('adm.grades.en')) + '</th><th>' + esc(t('adm.grades.ko')) + '</th><th>' + esc(t('adm.col.status')) + '</th></tr></thead><tbody>';
    list.forEach((e) => {
      const fixed = e.n === 10 ? t('adm.grades.fixedAdmin') : e.n === 9 ? t('adm.grades.fixedSubadmin') : t('adm.grades.readOnly');
      const fixedCls = e.n === 10 ? 'admin' : e.n === 9 ? 'subadmin' : 'user';
      h += '<tr data-grade-row="' + e.n + '"><td><b class="mono">' + e.n + '</b> <span class="badge grade">' + esc(t('adm.posts.gradeBadge', { n: e.n })) + '</span></td>' +
        '<td><input type="text" maxlength="40" data-grade-field="en" data-grade-n="' + e.n + '" value="' + escAttr(e.en) + '" placeholder="' + escAttr(t('adm.grades.placeholder', { name: defaultGradeName(e.n, 'en') })) + '"></td>' +
        '<td><input type="text" maxlength="40" data-grade-field="ko" data-grade-n="' + e.n + '" value="' + escAttr(e.ko) + '" placeholder="' + escAttr(t('adm.grades.placeholder', { name: defaultGradeName(e.n, 'ko') })) + '"></td>' +
        '<td><span class="badge ' + fixedCls + '">' + esc(fixed) + '</span></td></tr>';
    });
    h += '</tbody></table></div><div class="toolbar" style="margin-top:12px"><button class="btn primary" type="button" id="gradeNamesSaveBtn" data-act="grade-names-save">' + esc(t('adm.grades.save')) + '</button></div></div>';
    return h;
  }
  async function saveGradeNames() {
    if (!isAdmin()) { toast(t('adm.action.denied'), 'red'); return; }
    const list = gradeDraftList();
    for (let i = 0; i < list.length; i++) {
      if (String(list[i].en || '').length > 40 || String(list[i].ko || '').length > 40) {
        state.ui.gradeError = t('adm.grades.errLen'); renderSection(); return;
      }
    }
    const names = {};
    list.forEach((e) => { names[String(e.n)] = { en: String(e.en || '').trim(), ko: String(e.ko || '').trim() }; });
    const doc = { names: names, updatedAt: Date.now(), updatedBy: state.user.uid };
    try {
      await fdb.collection('gradeNames').doc('main').set(doc);
    } catch (e) { toast(t('adm.action.failed'), 'red'); return; }
    state.ui.gradeError = ''; state.ui.gradeDirty = false; state.ui.gradeDraft = null;
    logAction('admin.grade_names_update', 'gradeNames', 'main', { filled: list.filter((e) => e.en || e.ko).length });
    toast(t('adm.grades.saved'), 'green');
    renderSection();
  }

  /* ── Domains tab (#17825/#17837/#17848): AdGuard DNS-style allow / block rules ──
     trustedDomains/main/hosts/{host}__{scope}: { host, policy: 'trusted'|'blocked',
       scope: 'exact'|'subdomains_only'|'include_subdomains', note, deleted, addedAt, addedBy, deletedAt, deletedBy } */
  function domainDocId(host, scope) { return host + '__' + scope; }
  function scopeLabel(scope) {
    return t(scope === 'exact' ? 'adm.dom.scopeExact' : scope === 'subdomains_only' ? 'adm.dom.scopeSub' : 'adm.dom.scopeInc');
  }
  function actionLabel(policy) { return t(policy === 'blocked' ? 'adm.dom.actionBlock' : 'adm.dom.actionAllow'); }
  function domainRulePattern(policy, host, scope) {
    const prefix = policy === 'trusted' ? '@@' : '';
    if (scope === 'subdomains_only') return prefix + '*.' + host;
    if (scope === 'include_subdomains') return prefix + '||' + host + '^';
    return prefix + '=' + host;
  }
  function normalizeDomainInput(raw) {
    let s = String(raw === undefined || raw === null ? '' : raw).trim();
    if (!s) return { ok: false, code: 'empty' };
    if (s.indexOf('*') >= 0) return { ok: false, code: 'wildcard' };
    if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(s)) {
      try { s = new URL(s).hostname; } catch (e) { return { ok: false, code: 'invalid' }; }
    } else {
      s = s.split(/[\/?#]/)[0];
      const at = s.lastIndexOf('@'); if (at >= 0) s = s.slice(at + 1);
      s = s.replace(/:\d+$/, '');
    }
    s = s.trim().toLowerCase().replace(/\.+$/, '');
    if (!s || s.indexOf('*') >= 0) return { ok: false, code: s.indexOf('*') >= 0 ? 'wildcard' : 'invalid' };
    if (s.length < 3 || s.length > 253) return { ok: false, code: 'invalid' };
    if (!/^[a-z0-9][a-z0-9.-]*[.][a-z0-9][a-z0-9.-]*[a-z0-9]$/.test(s)) return { ok: false, code: 'invalid' };
    if (s.indexOf('..') >= 0) return { ok: false, code: 'invalid' };
    return { ok: true, host: s };
  }
  function parseDomainTest(raw) {
    let s = String(raw === undefined || raw === null ? '' : raw).trim();
    if (!s) return null;
    if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(s)) {
      try {
        const u = new URL(s);
        if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
        const host = String(u.hostname || '').toLowerCase().replace(/\.+$/, '');
        return host ? { host: host } : null;
      } catch (e) { return null; }
    }
    s = s.split(/[\/?#]/)[0].replace(/:\d+$/, '').toLowerCase().replace(/\.+$/, '');
    if (!/^[a-z0-9][a-z0-9.-]*[.][a-z0-9][a-z0-9.-]*[a-z0-9]$/.test(s) || s.indexOf('..') >= 0) return null;
    return { host: s };
  }
  // Same precedence as js/app.js resolveDomainRule(): exact > longer parent host > blocked on tie > scope order > id
  function resolveDomainRuleFor(host) {
    const rules = state.domainHosts || {};
    const rank = { exact: 0, subdomains_only: 1, include_subdomains: 2 };
    let best = null;
    Object.keys(rules).forEach((id) => {
      const r = rules[id] || {};
      if (r.deleted === true) return;
      const rh = String(r.host || '').toLowerCase();
      const scopeC = r.scope || 'exact';
      if (!rh) return;
      let matchType = '';
      if (host === rh) {
        if (scopeC === 'exact' || scopeC === 'include_subdomains') matchType = 'exact';
      } else if (host.length > rh.length && host.slice(-(rh.length + 1)) === ('.' + rh)) {
        if (scopeC === 'subdomains_only' || scopeC === 'include_subdomains') matchType = 'subdomain';
      }
      if (!matchType) return;
      const cand = { id: id, rule: r, matchType: matchType, hostLen: rh.length, policy: r.policy === 'blocked' ? 'blocked' : 'trusted', scope: scopeC };
      if (!best) { best = cand; return; }
      if (cand.matchType !== best.matchType) { if (cand.matchType === 'exact') best = cand; return; }
      if (cand.hostLen !== best.hostLen) { if (cand.hostLen > best.hostLen) best = cand; return; }
      if (cand.policy !== best.policy) { if (cand.policy === 'blocked') best = cand; return; }
      const cr = rank[cand.scope] === undefined ? 9 : rank[cand.scope];
      const br = rank[best.scope] === undefined ? 9 : rank[best.scope];
      if (cr !== br) { if (cr < br) best = cand; return; }
      if (cand.id < best.id) best = cand;
    });
    return best;
  }
  function computeDomainFormPreview() {
    const raw = ($('#domainHostInput') || {}).value || '';
    const policy = ($('#domainPolicyInput') || {}).value === 'blocked' ? 'blocked' : 'trusted';
    const scope = ($('#domainScopeInput') || {}).value || 'exact';
    const norm = normalizeDomainInput(raw);
    const host = norm.ok ? norm.host : '<host>';
    return t('adm.dom.preview') + ': ' + domainRulePattern(policy, host, scope);
  }
  function updateDomainFormPreview() {
    const el = $('#domainPatternPreview'); if (el) el.textContent = computeDomainFormPreview();
  }
  function renderDomainTester() {
    const el = $('#domainTestResult'); if (!el) return;
    const raw = ($('#domainTestInput') || {}).value || '';
    if (!String(raw).trim()) { el.textContent = t('adm.dom.testerEmpty'); el.setAttribute('data-result', 'empty'); el.removeAttribute('data-rule'); return; }
    const info = parseDomainTest(raw);
    if (!info) { el.textContent = t('adm.dom.testerInvalid'); el.setAttribute('data-result', 'invalid'); el.removeAttribute('data-rule'); return; }
    const best = resolveDomainRuleFor(info.host);
    if (!best) { el.textContent = t('adm.dom.testerNoMatch', { host: info.host }); el.setAttribute('data-result', 'none'); el.removeAttribute('data-rule'); return; }
    const pattern = domainRulePattern(best.policy, best.rule.host, best.rule.scope);
    const why = best.matchType === 'exact' ? t('adm.dom.testerWhyExact') : t('adm.dom.testerWhySub', { parent: best.rule.host });
    const outcome = best.policy === 'blocked' ? t('adm.dom.testerBlocked') : t('adm.dom.testerDirect');
    el.setAttribute('data-result', best.policy === 'blocked' ? 'blocked' : 'trusted');
    el.setAttribute('data-rule', best.id);
    el.textContent = outcome + ' — ' + t('adm.dom.testerMatched', { pattern: pattern, action: actionLabel(best.policy), scope: scopeLabel(best.rule.scope), why: why });
  }
  function scopeOptionsHtml(cur) {
    return ['exact', 'subdomains_only', 'include_subdomains'].map((s) => '<option value="' + s + '"' + (cur === s ? ' selected' : '') + '>' + esc(scopeLabel(s)) + '</option>').join('');
  }
  function renderDomains() {
    if (!isAdmin()) return '<div class="warn-box">' + esc(t('adm.action.denied')) + '</div>';
    const f = state.ui;
    const all = Object.keys(state.domainHosts || {}).map((id) => Object.assign({ id: id }, state.domainHosts[id] || {})).filter((r) => r.host && r.scope);
    let h = '<div class="hint-box" id="domainsHint">' + esc(t('adm.dom.hint')) + '</div>';
    h += '<div class="panel" id="domainTesterPanel"><h2>' + esc(t('adm.dom.testerTitle')) + '</h2>' +
      '<div class="toolbar"><input type="search" id="domainTestInput" class="domain-test-input" placeholder="' + escAttr(t('adm.dom.testerPh')) + '" autocomplete="off"></div>' +
      '<div id="domainTestResult" class="domain-test-result mono" data-result="empty">' + esc(t('adm.dom.testerEmpty')) + '</div></div>';
    h += '<div class="panel" id="domainAddPanel"><h2>' + esc(t('adm.dom.addTitle')) + '</h2>' +
      '<div class="toolbar domain-form">' +
      '<input type="text" id="domainHostInput" placeholder="' + escAttr(t('adm.dom.domainPh')) + '" autocomplete="off" maxlength="400" aria-label="' + escAttr(t('adm.dom.domain')) + '">' +
      '<select id="domainPolicyInput" aria-label="' + escAttr(t('adm.dom.action')) + '"><option value="trusted">' + esc(t('adm.dom.actionAllow')) + '</option><option value="blocked">' + esc(t('adm.dom.actionBlock')) + '</option></select>' +
      '<select id="domainScopeInput" aria-label="' + escAttr(t('adm.dom.scope')) + '">' + scopeOptionsHtml('exact') + '</select>' +
      '<input type="text" id="domainNoteInput" placeholder="' + escAttr(t('adm.dom.note')) + '" maxlength="200" autocomplete="off" aria-label="' + escAttr(t('adm.dom.note')) + '">' +
      '<button class="btn primary" type="button" data-act="domain-add" id="domainAddBtn">' + esc(t('adm.dom.add')) + '</button></div>' +
      '<div class="mono domain-pattern-preview" id="domainPatternPreview">' + esc(t('adm.dom.preview') + ': @@=<host>') + '</div>' +
      '<div class="form-error" id="domainError" hidden></div></div>';
    const polPills = [['all', t('adm.dom.allActions')], ['trusted', t('adm.dom.actionAllow')], ['blocked', t('adm.dom.actionBlock')]];
    const stPills = [['live', t('adm.dom.statusLive')], ['deleted', t('adm.dom.statusDeleted')], ['all', t('adm.dom.statusAll')]];
    const scPills = [['all', t('adm.dom.allScopes')], ['exact', t('adm.dom.scopeExact')], ['subdomains_only', t('adm.dom.scopeSub')], ['include_subdomains', t('adm.dom.scopeInc')]];
    h += '<div class="toolbar domain-filters" id="domainFilters">' +
      '<span class="mono filter-label">' + esc(t('adm.dom.colAction')) + '</span>' +
      polPills.map(([k, lbl]) => '<button class="btn small' + (f.domainPolicyFilter === k ? ' primary' : '') + '" type="button" data-act="domain-policy-filter" data-policy="' + k + '">' + esc(lbl) + '</button>').join('') +
      '<span class="mono filter-label">' + esc(t('adm.dom.colScope')) + '</span>' +
      scPills.map(([k, lbl]) => '<button class="btn small' + (f.domainScopeFilter === k ? ' primary' : '') + '" type="button" data-act="domain-scope-filter" data-scope="' + k + '">' + esc(lbl) + '</button>').join('') +
      '<span class="mono filter-label">' + esc(t('adm.dom.colStatus')) + '</span>' +
      stPills.map(([k, lbl]) => '<button class="btn small' + (f.domainStatusFilter === k ? ' primary' : '') + '" type="button" data-act="domain-status-filter" data-status="' + k + '">' + esc(lbl) + '</button>').join('') +
      '<input type="search" id="domainSearch" placeholder="' + escAttr(t('adm.dom.search')) + '" value="' + escAttr(f.domainQuery) + '">' +
      '<button class="btn small" type="button" data-act="domain-clear">' + esc(t('adm.act.clear')) + '</button>' +
      '</div>';
    const q = String(f.domainQuery || '').trim().toLowerCase();
    const rows = all.filter((r) => {
      if (f.domainPolicyFilter !== 'all' && r.policy !== f.domainPolicyFilter) return false;
      if (f.domainScopeFilter !== 'all' && r.scope !== f.domainScopeFilter) return false;
      if (f.domainStatusFilter === 'live' && r.deleted === true) return false;
      if (f.domainStatusFilter === 'deleted' && r.deleted !== true) return false;
      if (q) {
        const hay = [r.id, r.host, r.policy, r.scope, r.note, domainRulePattern(r.policy, r.host, r.scope), userName(r.addedBy || '')].join(' ').toLowerCase();
        if (hay.indexOf(q) < 0) return false;
      }
      return true;
    }).sort((a, b) => (String(a.host).localeCompare(String(b.host))) || String(a.scope).localeCompare(String(b.scope)));
    h += '<div class="act-summary"><span id="domainCount" class="mono">' + esc(t('adm.dom.count', { n: rows.length, m: all.length })) + '</span></div>';
    h += '<div class="panel"><div class="tbl-wrap"><table class="tbl" id="domainsTable"><thead><tr>' +
      '<th>' + esc(t('adm.dom.colPattern')) + '</th><th>' + esc(t('adm.dom.colHost')) + '</th><th>' + esc(t('adm.dom.colAction')) + '</th><th>' + esc(t('adm.dom.colScope')) + '</th><th>' + esc(t('adm.dom.colNote')) + '</th><th>' + esc(t('adm.dom.colAddedBy')) + '</th><th>' + esc(t('adm.dom.colDate')) + '</th><th>' + esc(t('adm.dom.colStatus')) + '</th><th>' + esc(t('adm.dom.colActions')) + '</th></tr></thead><tbody>';
    if (!rows.length) h += '<tr><td colspan="9"><div class="empty-state" id="domainsEmpty">' + esc(t('adm.dom.empty')) + '</div></td></tr>';
    rows.forEach((r) => {
      const pattern = domainRulePattern(r.policy, r.host, r.scope);
      const actions = '<div class="row-actions">' +
        (r.deleted ? '' : '<button class="btn small" type="button" data-act="domain-toggle-policy" data-id="' + escAttr(r.id) + '">' + esc(t(r.policy === 'blocked' ? 'adm.dom.switchToAllow' : 'adm.dom.switchToBlock')) + '</button>') +
        (r.deleted ? '' : '<select class="domain-scope-select" data-domain-scope-id="' + escAttr(r.id) + '" aria-label="' + escAttr(t('adm.dom.scope')) + '">' + scopeOptionsHtml(r.scope) + '</select>') +
        (r.deleted
          ? '<button class="btn small green" type="button" data-act="domain-restore" data-id="' + escAttr(r.id) + '">' + esc(t('adm.dom.restore')) + '</button>'
          : '<button class="btn small danger" type="button" data-act="domain-soft" data-id="' + escAttr(r.id) + '">' + esc(t('adm.dom.remove')) + '</button>') +
        '<button class="btn small danger" type="button" data-act="domain-hard" data-id="' + escAttr(r.id) + '">' + esc(t('adm.dom.hardDelete')) + '</button></div>';
      h += '<tr data-domain-row="' + escAttr(r.id) + '" data-domain-policy="' + escAttr(r.policy) + '" data-domain-scope="' + escAttr(r.scope) + '"' + (r.deleted ? ' class="act-deleted"' : '') + '>' +
        '<td class="mono">' + esc(pattern) + '</td><td class="mono">' + esc(r.host) + '</td>' +
        '<td><span class="badge ' + (r.policy === 'blocked' ? 'deleted' : 'ok') + '">' + esc(t(r.policy === 'blocked' ? 'adm.dom.badgeBlocked' : 'adm.dom.badgeTrusted')) + '</span></td>' +
        '<td>' + esc(scopeLabel(r.scope)) + '</td><td>' + esc(r.note || '—') + '</td>' +
        '<td>' + esc(userName(r.addedBy || '') || '—') + '</td><td class="mono">' + esc(fmtDate(r.addedAt)) + '</td>' +
        '<td>' + (r.deleted ? '<span class="badge deleted">' + esc(t('adm.dom.deleted')) + '</span>' : '<span class="badge ok">' + esc(t('adm.dom.live')) + '</span>') + '</td>' +
        '<td>' + actions + '</td></tr>';
    });
    h += '</tbody></table></div></div>';
    return h;
  }
  async function addDomainRule() {
    if (!isAdmin()) { toast(t('adm.action.denied'), 'red'); return; }
    const errEl = $('#domainError');
    const showErr = (m) => { if (errEl) { errEl.textContent = m; errEl.hidden = false; } };
    if (errEl) errEl.hidden = true;
    const rawHost = ($('#domainHostInput') || {}).value || '';
    const policy = ($('#domainPolicyInput') || {}).value === 'blocked' ? 'blocked' : 'trusted';
    const scopeV = ($('#domainScopeInput') || {}).value;
    const scope = ['exact', 'subdomains_only', 'include_subdomains'].indexOf(scopeV) >= 0 ? scopeV : 'exact';
    const note = String((($('#domainNoteInput') || {}).value) || '').trim().slice(0, 200);
    if (!String(rawHost).trim()) { showErr(t('adm.dom.errEmpty')); return; }
    const norm = normalizeDomainInput(rawHost);
    if (!norm.ok) { showErr(norm.code === 'wildcard' ? t('adm.dom.errWildcard') : t('adm.dom.errInvalid')); return; }
    const host = norm.host;
    const id = domainDocId(host, scope);
    const existing = (state.domainHosts || {})[id];
    if (existing) { showErr(t('adm.dom.errDup', { host: host, scope: scopeLabel(scope), status: existing.deleted === true ? t('adm.dom.deleted') : t('adm.dom.live') })); return; }
    const now = Date.now();
    const doc = { host: host, policy: policy, scope: scope, note: note, deleted: false, addedAt: now, addedBy: state.user.uid, deletedAt: 0, deletedBy: '' };
    try { await fdb.collection('trustedDomains').doc('main').collection('hosts').doc(id).set(doc); }
    catch (e) { showErr(t('adm.dom.failed')); return; }
    logAction('admin.domain_add', 'trustedDomain', id, { host: host, policy: policy, scope: scope, pattern: domainRulePattern(policy, host, scope) });
    toast(t('adm.dom.added', { pattern: domainRulePattern(policy, host, scope) }), 'green');
    renderSection();
  }
  async function toggleDomainPolicy(id) {
    if (!isAdmin()) { toast(t('adm.action.denied'), 'red'); return; }
    const cur = (state.domainHosts || {})[id];
    if (!cur) return;
    const next = cur.policy === 'blocked' ? 'trusted' : 'blocked';
    try { await fdb.collection('trustedDomains').doc('main').collection('hosts').doc(id).update({ policy: next }); }
    catch (e) { toast(t('adm.action.failed'), 'red'); return; }
    logAction('admin.domain_policy_update', 'trustedDomain', id, { host: cur.host, scope: cur.scope, from: cur.policy, to: next, policy: next, pattern: domainRulePattern(next, cur.host, cur.scope) });
    toast(t('adm.dom.policyDone', { pattern: domainRulePattern(next, cur.host, cur.scope), action: actionLabel(next) }), 'green');
  }
  async function softDeleteDomain(id) {
    if (!isAdmin()) { toast(t('adm.action.denied'), 'red'); return; }
    const cur = (state.domainHosts || {})[id];
    if (!cur) return;
    const now = Date.now();
    try { await fdb.collection('trustedDomains').doc('main').collection('hosts').doc(id).update({ deleted: true, deletedAt: now, deletedBy: state.user.uid }); }
    catch (e) { toast(t('adm.action.failed'), 'red'); return; }
    logAction('admin.domain_soft_delete', 'trustedDomain', id, { host: cur.host, policy: cur.policy, scope: cur.scope, soft: true });
    toast(t('adm.dom.softDeleted'), 'green');
  }
  async function restoreDomain(id) {
    if (!isAdmin()) { toast(t('adm.action.denied'), 'red'); return; }
    const cur = (state.domainHosts || {})[id];
    if (!cur) return;
    try { await fdb.collection('trustedDomains').doc('main').collection('hosts').doc(id).update({ deleted: false, deletedAt: 0, deletedBy: '' }); }
    catch (e) { toast(t('adm.action.failed'), 'red'); return; }
    logAction('admin.domain_restore', 'trustedDomain', id, { host: cur.host, policy: cur.policy, scope: cur.scope, restored: true });
    toast(t('adm.dom.restored'), 'green');
  }
  async function changeDomainScope(id, newScope) {
    if (!isAdmin()) { toast(t('adm.action.denied'), 'red'); return; }
    const cur = (state.domainHosts || {})[id];
    if (!cur || !cur.host) return;
    if (newScope === cur.scope) return;
    if (['exact', 'subdomains_only', 'include_subdomains'].indexOf(newScope) < 0) return;
    const targetId = domainDocId(cur.host, newScope);
    if ((state.domainHosts || {})[targetId]) {
      toast(t('adm.dom.errTargetExists', { host: cur.host, scope: scopeLabel(newScope) }), 'red');
      renderSection();
      return;
    }
    let ok = true;
    try { ok = window.confirm(t('adm.dom.scopeChangeConfirm', { scope: scopeLabel(newScope) })); } catch (e) { ok = false; }
    if (!ok) { renderSection(); return; }
    const now = Date.now();
    const doc = { host: cur.host, policy: cur.policy, scope: newScope, note: cur.note || '', deleted: false, addedAt: now, addedBy: state.user.uid, deletedAt: 0, deletedBy: '' };
    try {
      await fdb.collection('trustedDomains').doc('main').collection('hosts').doc(targetId).set(doc);
      await fdb.collection('trustedDomains').doc('main').collection('hosts').doc(id).delete();
    } catch (e) { toast(t('adm.action.failed'), 'red'); renderSection(); return; }
    logAction('admin.domain_policy_update', 'trustedDomain', targetId, { host: cur.host, policy: cur.policy, scope: newScope, fromScope: cur.scope, moved: true, pattern: domainRulePattern(cur.policy, cur.host, newScope) });
    toast(t('adm.dom.scopeChangeDone', { scope: scopeLabel(newScope), pattern: domainRulePattern(cur.policy, cur.host, newScope) }), 'green');
    renderSection();
  }

  /* ── seed official posts (author = the signed-in admin, isSeed = true) ── */
  async function refreshPostsCache() {
    try {
      const ps = await fdb.collection('posts').get();
      state.posts = ps.docs.map((d) => Object.assign({ id: d.id }, d.data())).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    } catch (e) { /* keep the cached list */ }
  }
  async function loadSeedPosts() {
    const res = await fetch('../seed/initial-posts.json', { cache: 'no-store' });
    const data = await res.json();
    return (data && data.posts) || [];
  }
  function seedAuthor() {
    const p = state.myProfile || (state.user && state.users[state.user.uid]) || {};
    const name = String(p.displayName || (state.user && state.user.email) || 'Admin').slice(0, 100);
    return { uid: state.user.uid, name: name };
  }
  async function seedOfficialPosts(opts) {
    if (!isAdmin()) { toast(t('adm.action.denied'), 'red'); return; }
    opts = opts || {};
    const overwrite = opts.overwrite === true;
    const only = Array.isArray(opts.ids) ? opts.ids.slice() : null;
    let posts;
    try {
      posts = await loadSeedPosts();
    } catch (e) { toast(t('adm.seed.failed'), 'red'); return; }
    state.seedTotal = posts.length;
    await refreshPostsCache();
    const existing = new Set(state.posts.map((p) => p.id));
    const author = seedAuthor();
    let written = 0, skipped = 0, failed = 0, selected = 0;
    const now = Date.now();
    const queue = [];
    for (let i = 0; i < posts.length; i++) {
      const src = posts[i];
      const id = src.id;
      if (only && only.indexOf(id) < 0) continue;
      selected++;
      if (existing.has(id) && !overwrite) { skipped++; continue; }
      const doc = Object.assign({}, src);
      delete doc.id;
      // Seeded/official posts are authored by the admin who ran the seed.
      doc.authorUid = author.uid;
      doc.authorName = author.name;
      doc.isSeed = true;
      doc.createdAt = now + i;
      doc.updatedAt = now + i;
      queue.push({ id: id, doc: doc });
    }
    // Write in Firestore batches of at most 500 writes (the Firestore batch limit) so seeding
    // 500+ official posts completes in seconds. If a batch is rejected as a whole, retry that
    // chunk post-by-post so per-post failures are still reported.
    for (let b = 0; b < queue.length; b += 500) {
      const chunk = queue.slice(b, b + 500);
      let batchOk = false;
      if (typeof fdb.batch === 'function') {
        try {
          const batch = fdb.batch();
          chunk.forEach((item) => { batch.set(fdb.collection('posts').doc(item.id), item.doc); });
          await batch.commit();
          written += chunk.length;
          batchOk = true;
        } catch (e) { console.warn('[WM Admin] seed batch failed (' + chunk.length + ' posts); retrying one by one', e); }
      }
      if (batchOk) continue;
      for (let j = 0; j < chunk.length; j++) {
        try {
          await fdb.collection('posts').doc(chunk[j].id).set(chunk[j].doc);
          written++;
        } catch (e) { failed++; console.warn('[WM Admin] seed failed for ' + chunk[j].id, e); }
      }
    }
    logAction('admin.seed_posts', 'post', only ? 'official-seed-custom' : 'official-seed', {
      written: written, skipped: skipped, failed: failed, overwrite: overwrite, custom: !!only,
      selected: selected, ids: only || undefined, authorUid: author.uid,
    });
    if (only) toast(t('adm.seed.customDone', { written: written, selected: selected, skipped: skipped }), failed ? 'red' : 'green');
    else toast(t('adm.seed.done', { written: written, skipped: skipped }), failed ? 'red' : 'green');
    state.fsLoaded = false;
    await loadFirestore();
  }
  async function openSeedPicker() {
    if (!isAdmin()) { toast(t('adm.action.denied'), 'red'); return; }
    let posts;
    try { posts = await loadSeedPosts(); } catch (e) { toast(t('adm.seed.failed'), 'red'); return; }
    state.seedTotal = posts.length;
    await refreshPostsCache();
    const existing = new Set(state.posts.map((p) => p.id));
    const rows = posts.map((p) => {
      const title = p.title_en || p.title_ko || p.id;
      const prev = String(p.summary_en || p.summary_ko || '').slice(0, 110);
      const hay = [p.id, p.title_en, p.title_ko, p.category, taxLabel('categories', p.category), p.shell, taxLabel('shells', p.shell)].concat(p.tags || []).join(' ').toLowerCase();
      return '<label class="seed-pick-row" data-seed-row="' + escAttr(p.id) + '" data-seed-search="' + escAttr(hay) + '">' +
        '<input type="checkbox" class="seed-pick-cb" data-seed-id="' + escAttr(p.id) + '">' +
        '<span class="seed-pick-main"><b>' + esc(title) + '</b>' +
        '<span class="mono">' + esc(p.id) + ' · ' + esc(taxLabel('categories', p.category)) + ' · ' + esc(taxLabel('shells', p.shell)) + (existing.has(p.id) ? ' · ' + esc(t('adm.seed.exists')) : '') + '</span>' +
        '<span class="seed-pick-prev">' + esc(prev) + '</span></span></label>';
    }).join('');
    openModal(
      '<div class="modal-head"><h3>' + esc(t('adm.seed.customTitle')) + '</h3><button class="modal-close" type="button" data-close>✕</button></div>' +
      '<div class="modal-body"><p class="panel-hint">' + esc(t('adm.seed.customText')) + '</p>' +
      '<div class="toolbar"><input type="search" class="seed-pick-search" id="seedPickSearch" autocomplete="off" placeholder="' + escAttr(t('adm.seed.searchPh')) + '">' +
      '<button class="btn small" type="button" data-act="seed-sel-all">' + esc(t('adm.seed.selectAll')) + '</button>' +
      '<button class="btn small" type="button" data-act="seed-sel-none">' + esc(t('adm.seed.selectNone')) + '</button>' +
      '<span class="mono" id="seedSelCount">0 selected</span>' +
      '<span class="mono" id="seedPickShown"></span></div>' +
      '<div class="seed-pick-list" id="seedPickList">' + rows + '</div>' +
      '<label class="check-pill" style="margin-top:10px"><input type="checkbox" id="seedCustomOverwrite"> ' + esc(t('adm.seed.overwrite')) + '</label>' +
      '</div>' +
      '<div class="modal-foot"><button class="btn ghost" type="button" data-close>' + esc(t('adm.cancel')) + '</button>' +
      '<button class="btn primary" type="button" id="seedCustomRun">' + esc(t('adm.seed.run')) + '</button></div>'
    );
    filterSeedPicker('');
    updateSeedSelCount();
  }
  function filterSeedPicker(q) {
    const needle = String(q || '').trim().toLowerCase();
    let shown = 0;
    const rows = $$('#seedPickList .seed-pick-row');
    rows.forEach((row) => {
      const hit = !needle || (row.getAttribute('data-seed-search') || '').indexOf(needle) >= 0;
      row.hidden = !hit;
      row.style.display = hit ? '' : 'none';
      if (hit) shown++;
    });
    const el = $('#seedPickShown');
    if (el) el.textContent = t('adm.seed.shown', { shown: shown, total: rows.length });
    return shown;
  }
  function updateSeedSelCount() {
    const el = $('#seedSelCount'); if (!el) return;
    const n = $$('#seedPickList .seed-pick-cb:checked').length;
    el.textContent = t('adm.seed.selected', { n: n });
  }
  function runCustomSeed() {
    const ids = $$('#seedPickList .seed-pick-cb:checked').map((el) => el.getAttribute('data-seed-id'));
    if (!ids.length) { toast(t('adm.seed.noneSelected'), 'red'); return; }
    const overwrite = !!($('#seedCustomOverwrite') || {}).checked;
    closeModal();
    seedOfficialPosts({ ids: ids, overwrite: overwrite });
  }

  /* ── exports ── */
  async function exportData(kind, format) {
    let rows = [];
    if (kind === 'posts') rows = state.posts.map((p) => ({ id: p.id, title_en: p.title_en, title_ko: p.title_ko, authorUid: p.authorUid, authorName: p.authorName, category: p.category, shell: p.shell, viewCount: p.viewCount, copyCount: p.copyCount, deleted: p.deleted, createdAt: p.createdAt, updatedAt: p.updatedAt }));
    else if (kind === 'users') rows = Object.keys(state.users).map((uid) => { const u = state.users[uid] || {}; const r = u.restrictions || {}; return { uid: uid, email: u.email, displayName: u.displayName, role: roleOfUid(uid), status: u.status, lang: u.lang, canCreate: r.canCreate, canShare: r.canShare, canEditOwn: r.canEditOwn, banned: r.banned, timeoutUntil: r.timeoutUntil, createdAt: u.createdAt, lastSeenAt: u.lastSeenAt }; });
    else if (kind === 'logs') rows = state.logs.map((l) => ({ id: l.id, createdAt: l.createdAt, actorUid: l.actorUid, actorEmail: l.actorEmail, actorRole: l.actorRole, action: l.action, targetType: l.targetType, targetId: l.targetId, meta: l.meta, cookieId: l.cookieId, userAgent: l.userAgent }));
    else if (kind === 'activity') {
      const uids = Object.keys(state.users).slice(0, 100);
      for (let i = 0; i < uids.length; i++) {
        const uid = uids[i];
        try {
          const cs = await fdb.collection('users').doc(uid).collection('activity_codes').get();
          cs.docs.forEach((d) => { const v = d.data(); rows.push({ uid: uid, type: 'copied_code', postId: v.postId, postTitle: v.postTitle, code: v.code, shell: v.shell, recoveryOption: v.recoveryOption, recoveryCode: v.recoveryCode, at: v.copiedAt, shareId: '', cookieId: v.cookieId }); });
        } catch (e) {}
        try {
          const vs = await fdb.collection('users').doc(uid).collection('activity_views').get();
          vs.docs.forEach((d) => { const v = d.data(); rows.push({ uid: uid, type: 'viewed_post', postId: v.postId, postTitle: v.postTitle, code: '', shell: '', recoveryOption: '', recoveryCode: '', at: v.viewedAt, shareId: v.shareId || '', cookieId: v.cookieId }); });
        } catch (e) {}
        try {
          const rs = await fdb.collection('users').doc(uid).collection('activity_redirects').get();
          rs.docs.forEach((d) => { const v = d.data(); rows.push({ uid: uid, type: 'link_redirect', postId: v.postId, postTitle: v.postTitle, code: v.url || '', shell: v.host || '', recoveryOption: v.redirectMode || '', recoveryCode: v.matchedRule || '', at: v.redirectedAt, shareId: '', cookieId: v.cookieId }); });
        } catch (e) {}
      }
      try {
        const ss = await fdb.collection('shareVisits').get();
        ss.docs.forEach((d) => { const v = d.data(); rows.push({ uid: v.creatorUid || '', type: 'share_visit', postId: v.postId, postTitle: '', code: '', shell: '', recoveryOption: '', recoveryCode: '', at: v.visitedAt, shareId: v.shareId || '', cookieId: v.cookieId }); });
      } catch (e) {}
    }
    const stamp = localDateStr();
    if (format === 'json') {
      downloadFile(kind + '-' + stamp + '.json', JSON.stringify(rows, null, 2), 'application/json;charset=utf-8');
    } else {
      const cols = rows.length ? Object.keys(rows[0]) : [];
      downloadFile(kind + '-' + stamp + '.csv', toCsv(rows, cols), 'text/csv;charset=utf-8');
    }
    logAction('admin.export', 'export', kind + '.' + format, { rows: rows.length });
    toast(t('adm.action.done') + ' (' + kind + ' · ' + format.toUpperCase() + ', ' + rows.length + ')', 'green');
  }

  /* ── Optimization tab (#18021): optimization/main — presets per level, per-tab batches, admin force ──
     { version: 1, defaultLevel, presets: { off|weak|medium|strong: { initial, page, tabs: { manual|activity|shares: { initial, page } } } },
       force: { active, mode: 'level'|'custom', level, custom: {}, startedAt, endedAt, by, message }, updatedAt, updatedBy }
     Every write (save / force-start / force-stop / reset) goes through the admin re-auth modal. */
  const OPT_LEVELS = ['off', 'weak', 'medium', 'strong'];
  const OPT_TABS = ['manual', 'activity', 'shares'];
  const OPT_MAX = 2000;
  function adminDefaultOptimization() {
    const all = (i, p) => ({ manual: { initial: i, page: p }, activity: { initial: i, page: p }, shares: { initial: i, page: p } });
    return {
      version: 1, defaultLevel: 'medium',
      presets: {
        off: { initial: 1000, page: 1000, tabs: all(1000, 1000) },
        weak: { initial: 120, page: 60, tabs: { manual: { initial: 120, page: 60 }, activity: { initial: 80, page: 40 }, shares: { initial: 80, page: 40 } } },
        medium: { initial: 30, page: 20, tabs: { manual: { initial: 30, page: 20 }, activity: { initial: 20, page: 15 }, shares: { initial: 20, page: 15 } } },
        strong: { initial: 12, page: 8, tabs: { manual: { initial: 12, page: 8 }, activity: { initial: 8, page: 6 }, shares: { initial: 8, page: 6 } } }
      },
      force: { active: false, mode: 'level', level: 'medium', custom: {}, startedAt: 0, endedAt: 0, by: '', message: '' },
      updatedAt: 0, updatedBy: ''
    };
  }
  function adminOptInt(v, def) { const n = Number(v); return (isFinite(n) && Math.floor(n) === n && n >= 1 && n <= OPT_MAX) ? n : def; }
  function adminNormOptLevel(l, def) {
    const src = (l && typeof l === 'object') ? l : {};
    const tabs = (src.tabs && typeof src.tabs === 'object') ? src.tabs : {};
    const out = { initial: adminOptInt(src.initial, def.initial), page: adminOptInt(src.page, def.page), tabs: {} };
    OPT_TABS.forEach((tk) => {
      const st = (tabs[tk] && typeof tabs[tk] === 'object') ? tabs[tk] : {};
      out.tabs[tk] = { initial: adminOptInt(st.initial, def.tabs[tk].initial), page: adminOptInt(st.page, def.tabs[tk].page) };
    });
    return out;
  }
  function adminNormOptimization(raw) {
    const out = adminDefaultOptimization();
    if (!raw || typeof raw !== 'object') return out;
    if (OPT_LEVELS.indexOf(raw.defaultLevel) >= 0) out.defaultLevel = raw.defaultLevel;
    const pr = (raw.presets && typeof raw.presets === 'object') ? raw.presets : {};
    OPT_LEVELS.forEach((lv) => { out.presets[lv] = adminNormOptLevel(pr[lv], out.presets[lv]); });
    const f = (raw.force && typeof raw.force === 'object') ? raw.force : {};
    out.force.active = !!f.active;
    out.force.mode = f.mode === 'custom' ? 'custom' : 'level';
    out.force.level = OPT_LEVELS.indexOf(f.level) >= 0 ? f.level : 'medium';
    out.force.custom = out.force.mode === 'custom' ? adminNormOptLevel(f.custom, out.presets.medium) : {};
    out.force.startedAt = Number(f.startedAt) || 0;
    out.force.endedAt = Number(f.endedAt) || 0;
    out.force.by = String(f.by || '');
    out.force.message = String(f.message || '').slice(0, 200);
    out.updatedAt = Number(raw.updatedAt) || 0;
    out.updatedBy = String(raw.updatedBy || '');
    return out;
  }
  function optDraft() {
    if (!state.ui.optDraft) {
      const o = adminNormOptimization(state.optimization);
      const forceMode = o.force.active ? (o.force.mode === 'custom' ? 'custom' : 'level') : 'off';
      const uniform = (i, p) => ({ initial: i, page: p, tabs: { manual: { initial: i, page: p }, activity: { initial: i, page: p }, shares: { initial: i, page: p } } });
      const customBase = (o.force.mode === 'custom' && o.force.custom && o.force.custom.tabs) ? o.force.custom : uniform(12, 8);
      state.ui.optDraft = {
        defaultLevel: o.defaultLevel,
        presets: JSON.parse(JSON.stringify(o.presets)),
        forceMode: forceMode,
        forceLevel: o.force.level,
        forceCustom: JSON.parse(JSON.stringify(customBase)),
        forceMessage: o.force.message || ''
      };
    }
    return state.ui.optDraft;
  }
  function setOptDraftPath(path, value) {
    const d = optDraft();
    const parts = String(path).split('.');
    let cur = d;
    for (let i = 0; i < parts.length - 1; i++) {
      if (!cur[parts[i]] || typeof cur[parts[i]] !== 'object') cur[parts[i]] = {};
      cur = cur[parts[i]];
    }
    cur[parts[parts.length - 1]] = value;
  }
  function cleanOptLevel(src) {
    const s = (src && typeof src === 'object') ? src : {};
    const tabs = (s.tabs && typeof s.tabs === 'object') ? s.tabs : {};
    const out = { initial: Number(s.initial), page: Number(s.page), tabs: {} };
    OPT_TABS.forEach((tk) => { const t2 = (tabs[tk] && typeof tabs[tk] === 'object') ? tabs[tk] : {}; out.tabs[tk] = { initial: Number(t2.initial), page: Number(t2.page) }; });
    return out;
  }
  function optBatchOk(b) {
    const ok = (v) => { const n = Number(v); return isFinite(n) && Math.floor(n) === n && n >= 1 && n <= OPT_MAX; };
    return !!b && ok(b.initial) && ok(b.page) && OPT_TABS.every((tk) => b.tabs && b.tabs[tk] && ok(b.tabs[tk].initial) && ok(b.tabs[tk].page));
  }
  function validateOptDraft(kind) {
    const d = optDraft();
    if (kind === 'save' || kind === 'reset') {
      if (OPT_LEVELS.indexOf(d.defaultLevel) < 0) return t('adm.opt.errDefault');
      for (let i = 0; i < OPT_LEVELS.length; i++) {
        if (!optBatchOk(d.presets[OPT_LEVELS[i]])) return t('adm.opt.errRange');
      }
    }
    if (kind === 'force-start') {
      if (d.forceMode === 'off') return t('adm.opt.needForceMode');
      if (d.forceMode === 'level' && OPT_LEVELS.indexOf(d.forceLevel) < 0) return t('adm.opt.errForceLevel');
      if (d.forceMode === 'custom' && !optBatchOk(d.forceCustom)) return t('adm.opt.errCustom');
      if (String(d.forceMessage || '').length > 200) return t('adm.opt.errMessage');
    }
    return '';
  }
  function buildOptPayload(kind) {
    const now = Date.now();
    const saved = adminNormOptimization(state.optimization);
    if (kind === 'reset') return Object.assign(adminDefaultOptimization(), { updatedAt: now, updatedBy: state.user.uid });
    const out = JSON.parse(JSON.stringify(saved));
    const d = optDraft();
    if (kind === 'save') {
      out.defaultLevel = d.defaultLevel;
      out.presets = {};
      OPT_LEVELS.forEach((lv) => { out.presets[lv] = cleanOptLevel(d.presets[lv]); });
    } else if (kind === 'force-start') {
      out.force = {
        active: true, mode: d.forceMode === 'custom' ? 'custom' : 'level', level: d.forceLevel,
        custom: d.forceMode === 'custom' ? cleanOptLevel(d.forceCustom) : {},
        startedAt: now, endedAt: 0, by: state.user.uid, message: String(d.forceMessage || '').trim().slice(0, 200)
      };
    } else if (kind === 'force-stop') {
      out.force = Object.assign({}, out.force, { active: false, endedAt: now });
    }
    out.version = 1;
    out.updatedAt = now;
    out.updatedBy = state.user.uid;
    return out;
  }
  function adminOptAction(kind) {
    if (!isAdmin()) { toast(t('adm.action.denied'), 'red'); return; }
    if (kind === 'force-stop' && !(state.optimization && state.optimization.force && state.optimization.force.active)) {
      toast(t('adm.opt.noForceToStop')); return;
    }
    const err = validateOptDraft(kind);
    if (err) { state.ui.optError = err; state.ui.optDirty = true; renderSection(); return; }
    const payload = buildOptPayload(kind);
    const titleKey = kind === 'force-start' ? 'adm.opt.reauthForceTitle' : kind === 'force-stop' ? 'adm.opt.reauthStopTitle' : kind === 'reset' ? 'adm.opt.reauthResetTitle' : 'adm.opt.reauthSaveTitle';
    const textKey = kind === 'force-start' ? 'adm.opt.reauthForceText' : kind === 'force-stop' ? 'adm.opt.reauthStopText' : kind === 'reset' ? 'adm.opt.reauthResetText' : 'adm.opt.reauthSaveText';
    const confirmKey = kind === 'force-start' ? 'adm.opt.reauthConfirmForce' : kind === 'force-stop' ? 'adm.opt.reauthConfirmStop' : kind === 'reset' ? 'adm.opt.reauthConfirmReset' : 'adm.opt.reauthConfirmSave';
    const d = optDraft();
    let summary = '';
    if (kind === 'save') summary = 'defaultLevel=' + d.defaultLevel + ' · medium ' + d.presets.medium.initial + '/' + d.presets.medium.page + ' · manual ' + d.presets.medium.tabs.manual.initial + '/' + d.presets.medium.tabs.manual.page;
    else if (kind === 'force-start') summary = d.forceMode === 'custom' ? ('force custom · ' + d.forceCustom.initial + '/' + d.forceCustom.page) : ('force level ' + d.forceLevel);
    else if (kind === 'reset') summary = 'restore built-in defaults';
    const actName = 'admin.optimization_' + (kind === 'save' ? 'save' : kind === 'force-start' ? 'force_start' : kind === 'force-stop' ? 'force_stop' : 'reset');
    openBulkReauth({
      title: t(titleKey), text: t(textKey), summary: summary, confirmLabel: t(confirmKey),
      danger: kind === 'reset' || kind === 'force-stop',
      run: async () => {
        try { await fdb.collection('optimization').doc('main').set(payload); }
        catch (e) { toast(t('adm.action.failed'), 'red'); throw e; }
        logAction(actName, 'optimization', 'main', kind === 'force-start' ? { mode: payload.force.mode, level: payload.force.level, message: payload.force.message } : kind === 'force-stop' ? { stopped: true } : kind === 'reset' ? { reset: true } : { defaultLevel: payload.defaultLevel });
        state.ui.optDirty = false; state.ui.optDraft = null; state.ui.optError = '';
        state.optimization = payload;
        toast(t(kind === 'save' ? 'adm.opt.savedToast' : kind === 'force-start' ? 'adm.opt.forceStartedToast' : kind === 'force-stop' ? 'adm.opt.forceStoppedToast' : 'adm.opt.resetToast'), 'green');
      }
    });
  }
  function optNumInput(attrs, value) {
    return '<input type="number" min="1" max="2000" step="1" ' + attrs + ' value="' + escAttr(value) + '">';
  }
  function renderOptimization() {
    if (!isAdmin()) return '<div class="warn-box">' + esc(t('adm.action.denied')) + '</div>';
    const d = optDraft();
    const saved = adminNormOptimization(state.optimization);
    const docExists = !!state.optimization;
    const f = saved.force;
    const activeNow = !!f.active;
    let h = '<div class="hint-box" id="optHint">' + esc(t('adm.opt.hint')) + ' <span class="badge pending" id="optUnsaved"' + (state.ui.optDirty ? '' : ' hidden') + '>' + esc(t('adm.opt.unsaved')) + '</span></div>';
    h += '<div class="form-error" id="optError" role="alert"' + (state.ui.optError ? '' : ' hidden') + '>' + (state.ui.optError ? '⚠ ' + esc(state.ui.optError) : '') + '</div>';

    // 1) current status
    h += '<div class="panel" id="optStatusPanel"><h2>' + esc(t('adm.opt.statusTitle')) + '</h2><div class="opt-status-grid">';
    h += '<div class="opt-kv" id="optStatusDoc"><b>' + esc(t('adm.opt.docExists').split(' (')[0]) + '</b>' + esc(docExists ? t('adm.opt.docExists') : t('adm.opt.docMissing')) + '</div>';
    h += '<div class="opt-kv"><b>' + esc(t('adm.opt.updatedAt')) + '</b>' + esc(saved.updatedAt ? fmtDate(saved.updatedAt) : '—') + (saved.updatedBy ? ' · ' + esc(saved.updatedBy) : '') + '</div>';
    h += '<div class="opt-kv"><b>' + esc(t('adm.opt.version')) + '</b>' + esc(String(saved.version || 1)) + '</div>';
    h += '<div class="opt-kv" id="optStatusForce"><b>' + esc(activeNow ? t('adm.opt.forceNow') : t('adm.opt.forceNone')) + '</b>' + esc(activeNow ? ((f.mode === 'custom' ? t('adm.opt.forceSummaryCustom') : t('adm.opt.forceSummary', { level: t('adm.opt.level.' + f.level) })) + (f.message ? ' · ' + t('adm.opt.forceMsg', { msg: f.message }) : '') + ' · ' + t('adm.opt.forceBy', { uid: f.by || '—', date: fmtDate(f.startedAt) })) : '') + '</div>';
    h += '</div></div>';

    // 2) presets editor (4 levels × base + per-tab)
    h += '<div class="panel" id="optPresetsPanel" style="margin-top:14px"><h2>' + esc(t('adm.opt.presetsTitle')) + '</h2><div class="hint-box">' + esc(t('adm.opt.presetsHint')) + '</div><div class="opt-cards">';
    OPT_LEVELS.forEach((lv) => {
      const p = (d.presets && d.presets[lv]) || {};
      const tabs = p.tabs || {};
      h += '<div class="opt-card" id="optPresetCard-' + lv + '" data-opt-card="' + lv + '"><h3>⚡ ' + esc(t('adm.opt.level.' + lv)) + ' <span class="badge grade">' + esc(lv) + '</span></h3>' +
        (lv === 'off' ? '<div class="opt-note">' + esc(t('adm.opt.offNote')) + '</div>' : '') +
        '<div class="opt-num-row"><span>' + esc(t('adm.opt.initial')) + '</span>' + optNumInput('id="opt-' + lv + '-initial" data-opt-field="presets.' + lv + '.initial"', p.initial) +
        '<span>' + esc(t('adm.opt.page')) + '</span>' + optNumInput('id="opt-' + lv + '-page" data-opt-field="presets.' + lv + '.page"', p.page) + '</div>' +
        '<div class="opt-tabhead"><span>' + esc(t('adm.opt.colTab')) + '</span><span>' + esc(t('adm.opt.colInitial')) + '</span><span>' + esc(t('adm.opt.colPage')) + '</span></div>';
      OPT_TABS.forEach((tk) => {
        const t2 = tabs[tk] || {};
        h += '<div class="opt-tabrow"><span>' + esc(t('adm.opt.tab.' + tk)) + '</span>' +
          optNumInput('id="opt-' + lv + '-tab-' + tk + '-initial" data-opt-field="presets.' + lv + '.tabs.' + tk + '.initial"', t2.initial) +
          optNumInput('id="opt-' + lv + '-tab-' + tk + '-page" data-opt-field="presets.' + lv + '.tabs.' + tk + '.page"', t2.page) + '</div>';
      });
      h += '</div>';
    });
    h += '</div>';

    // 3) default level + save / reset / discard
    h += '<div id="optDefaultWrap" style="margin-top:14px"><div class="field" style="max-width:320px"><label>' + esc(t('adm.opt.defaultTitle')) + ' — ' + esc(t('adm.opt.defaultHint')) + '</label><select id="optDefaultLevel" data-opt-field="defaultLevel">' +
      OPT_LEVELS.map((lv) => '<option value="' + lv + '"' + (d.defaultLevel === lv ? ' selected' : '') + '>' + esc(t('adm.opt.level.' + lv)) + '</option>').join('') + '</select></div>' +
      '<div class="opt-actions"><button class="btn primary" type="button" id="optSaveBtn" data-act="opt-save">' + esc(t('adm.opt.save')) + '</button>' +
      '<button class="btn danger" type="button" id="optResetBtn" data-act="opt-reset">' + esc(t('adm.opt.reset')) + '</button>' +
      '<button class="btn ghost" type="button" id="optDiscardBtn" data-act="opt-discard">' + esc(t('adm.opt.discard')) + '</button></div></div></div>';

    // 4) force event
    const custom = d.forceCustom || {};
    const customTabs = custom.tabs || {};
    const cdis = d.forceMode === 'custom' ? '' : ' disabled';
    h += '<div class="panel" id="optForcePanel" style="margin-top:14px"><h2>' + esc(t('adm.opt.forceTitle')) + ' <span class="badge ' + (activeNow ? 'irreversible' : 'user') + '" id="optForceBadge">' + esc(activeNow ? t('adm.opt.forceActiveBadge') : t('adm.opt.forceInactiveBadge')) + '</span></h2>' +
      '<div class="hint-box" id="optForceNow">' + esc(activeNow ? ((f.mode === 'custom' ? t('adm.opt.forceSummaryCustom') : t('adm.opt.forceSummary', { level: t('adm.opt.level.' + f.level) })) + (f.message ? ' · ' + t('adm.opt.forceMsg', { msg: f.message }) : '') + ' · ' + t('adm.opt.forceBy', { uid: f.by || '—', date: fmtDate(f.startedAt) })) : t('adm.opt.forceNone')) + '</div>' +
      '<div class="hint-box">' + esc(t('adm.opt.forceHint')) + '</div>' +
      '<div class="field" style="max-width:340px"><label>' + esc(t('adm.opt.forceMode')) + '</label><select id="optForceMode" data-opt-field="forceMode">' +
      '<option value="off"' + (d.forceMode === 'off' ? ' selected' : '') + '>' + esc(t('adm.opt.forceModeOff')) + '</option>' +
      '<option value="level"' + (d.forceMode === 'level' ? ' selected' : '') + '>' + esc(t('adm.opt.forceModeLevel')) + '</option>' +
      '<option value="custom"' + (d.forceMode === 'custom' ? ' selected' : '') + '>' + esc(t('adm.opt.forceModeCustom')) + '</option></select></div>' +
      '<div class="field" style="max-width:340px"><label>' + esc(t('adm.opt.forceLevel')) + '</label><select id="optForceLevel" data-opt-field="forceLevel"' + (d.forceMode === 'level' ? '' : ' disabled') + '>' +
      OPT_LEVELS.map((lv) => '<option value="' + lv + '"' + (d.forceLevel === lv ? ' selected' : '') + '>' + esc(t('adm.opt.level.' + lv)) + '</option>').join('') + '</select></div>' +
      '<div class="opt-card" id="optForceCustomCard" style="margin-top:10px;max-width:480px"><h3>' + esc(t('adm.opt.forceModeCustom')) + '</h3><div class="opt-note">' + esc(t('adm.opt.forceCustomNote')) + '</div>' +
      '<div class="opt-num-row"><span>' + esc(t('adm.opt.forceCustomDefault')) + '</span>' +
      optNumInput('id="optForceCustomInitial" data-opt-field="forceCustom.initial"' + cdis, custom.initial) +
      optNumInput('id="optForceCustomPage" data-opt-field="forceCustom.page"' + cdis, custom.page) + '</div>' +
      '<div class="opt-tabhead"><span>' + esc(t('adm.opt.colTab')) + '</span><span>' + esc(t('adm.opt.colInitial')) + '</span><span>' + esc(t('adm.opt.colPage')) + '</span></div>';
    OPT_TABS.forEach((tk) => {
      const t2 = customTabs[tk] || {};
      h += '<div class="opt-tabrow"><span>' + esc(t('adm.opt.tab.' + tk)) + '</span>' +
        optNumInput('id="optForceCustomTab-' + tk + '-initial" data-opt-field="forceCustom.tabs.' + tk + '.initial"' + cdis, t2.initial) +
        optNumInput('id="optForceCustomTab-' + tk + '-page" data-opt-field="forceCustom.tabs.' + tk + '.page"' + cdis, t2.page) + '</div>';
    });
    h += '</div>' +
      '<div class="field" style="margin-top:10px;max-width:520px"><label>' + esc(t('adm.opt.forceMessage')) + '</label><input type="text" id="optForceMessage" maxlength="200" data-opt-field="forceMessage" value="' + escAttr(d.forceMessage || '') + '" placeholder="' + escAttr(t('adm.opt.forceMessagePh')) + '"></div>' +
      '<div class="opt-actions"><button class="btn primary" type="button" id="optForceApplyBtn" data-act="opt-force-apply">' + esc(t('adm.opt.applyForce')) + '</button>' +
      '<button class="btn danger" type="button" id="optForceStopBtn" data-act="opt-force-stop"' + (activeNow ? '' : ' disabled') + '>' + esc(t('adm.opt.stopForce')) + '</button></div></div>';
    return h;
  }

  /* ── section renderers ── */
  function sectionTitle(key) { return t('adm.nav.' + key); }
  function renderSection() {
    if (!isStaff()) return;
    const root = $('#adminContent'); if (!root) return;
    const titleEl = $('#admSectionTitle');
    const allowed = sectionAllowed(state.section);
    if (titleEl) titleEl.textContent = allowed ? sectionTitle(state.section) : t('adm.deniedTitle');
    $$('#sideNav .side-item').forEach((b) => b.classList.toggle('active', b.getAttribute('data-sec') === state.section));
    if (!allowed) {
      root.innerHTML = '<div class="panel" id="sectionDenied"><div class="warn-box">⛔ ' + esc(t('adm.sectionDenied')) + '</div>' +
        (isAdmin() ? '' : '<div class="hint-box">' + esc(t('adm.subadmin.usersOnly')) + '</div>') + '</div>';
      return;
    }
    const fn = {
      overview: renderOverview, users: renderUsers, permissions: renderPermissions, posts: renderPosts,
      shares: renderShares, sitecontrol: renderSiteControl, activity: renderActivity, audit: renderAuditLogs, trash: renderTrash, seed: renderSeed, taxonomy: renderTaxonomy, grades: renderGrades, domains: renderDomains, optimization: renderOptimization
    }[state.section];
    if (!fn) return;
    root.innerHTML = fn();
    bindSection();
  }
  function statusBadge(status) { return '<span class="badge ' + esc(status || 'pending') + '">' + esc(status || 'pending') + '</span>'; }
  function roleBadge(role) { return '<span class="badge ' + (role === 'admin' ? 'admin' : role === 'subadmin' ? 'subadmin' : 'user') + '">' + esc(role || 'user') + '</span>'; }

  function uidLabel(uid) {
    if (!uid) return '';
    const u = state.users[uid];
    return u ? (u.email || u.displayName || uid) : uid;
  }
  function approvedByHtml(u) {
    if (!u || u.status !== 'approved') return '';
    const by = String(u.approvedBy || '');
    let txt;
    if (!by) txt = t('adm.approvedByAuto');
    else if (by === u.uid) txt = by + ' ' + t('adm.approvedBySelf');
    else txt = uidLabel(by) + (uidLabel(by) !== by ? ' (' + by + ')' : '');
    return '<div class="mono" style="font-size:11.5px;opacity:.85" data-approved-by="' + escAttr(by) + '">' + esc(t('adm.approvedBy')) + ': ' + esc(txt) + '</div>';
  }
  function escAttr(s) { return esc(s); }
  function selfApprovePanelHtml() {
    if (!isAdmin() || !state.user || !state.myProfile) return '';
    const st = state.myProfile.status || 'pending';
    if (st === 'approved') return '';
    return '<div class="panel" id="selfApprovePanel"><h2>⚠ ' + esc(t('adm.self.title')) + '</h2>' +
      '<p class="panel-hint">' + esc(t('adm.self.text', { status: st })) + '</p>' +
      '<button class="btn primary" type="button" data-act="self-approve" data-uid="' + escAttr(state.user.uid) + '">' + esc(t('adm.self.button')) + '</button></div>';
  }

  function renderOverview() {
    const posts = state.posts || [];
    const live = posts.filter((p) => !p.deleted).length;
    const users = Object.keys(state.users || {}).map((uid) => Object.assign({ uid: uid, role: roleOfUid(uid) }, state.users[uid] || {}));
    const pending = users.filter((u) => u.status === 'pending').length;
    const approved = users.filter((u) => u.status === 'approved').length;
    const links = Object.keys(state.shareLinks || {});
    const clicks = links.reduce((a, id) => a + (Number((state.shareLinks[id] || {}).clickCount) || 0), 0);
    const sc = state.siteControl;
    let h = selfApprovePanelHtml();
    h += '<div class="stat-grid">' +
      statCard(t('adm.stat.totalPosts'), posts.length) + statCard(t('adm.stat.livePosts'), live) +
      statCard(t('adm.stat.totalUsers'), users.length) + statCard(t('adm.stat.pending'), pending) +
      statCard(t('adm.stat.approved'), approved) + statCard(t('adm.stat.shareLinks'), links.length) +
      statCard(t('adm.stat.clicks'), clicks) + statCard(t('adm.stat.logs'), (state.logs || []).length) + '</div>';
    h += '<div class="panel"><h2>' + esc(t('adm.siteStatus')) + '</h2><div class="checks">' +
      '<span class="badge ' + (sc.readOnly ? 'pending' : 'ok') + '">' + esc(t('adm.readOnly')) + ': ' + (sc.readOnly ? t('adm.on') : t('adm.off')) + '</span>' +
      '<span class="badge ' + (sc.lockdown ? 'rejected' : 'ok') + '">' + esc(t('adm.lockdown')) + ': ' + (sc.lockdown ? t('adm.on') : t('adm.off')) + '</span>' +
      '<span class="badge ' + (sc.autoApproveSignup ? 'pending' : 'ok') + '">' + esc(t('adm.autoApprove')) + ': ' + (sc.autoApproveSignup ? t('adm.on') : t('adm.off')) + '</span>' +
      '<span class="badge user">' + esc(t('adm.dailyLimit')) + ': ' + esc(sc.dailyShareLimit) + '</span></div></div>';
    h += '<div class="panel"><h2>' + esc(t('adm.recentLogs')) + '</h2>';
    const recent = (state.logs || []).slice(0, 8);
    if (!recent.length) h += '<div class="empty-state">' + esc(t('adm.noLogs')) + '</div>';
    recent.forEach((l) => {
      h += '<div class="log-item"><span class="mono">' + esc(fmtDate(l.createdAt)) + '</span><span class="log-action">' + esc(l.action || '') + '</span><span>' + esc(l.actorEmail || l.actorUid || '—') + ' (' + esc(l.actorRole || '') + ')</span><span class="mono">' + esc((l.targetType || '') + ':' + (l.targetId || '')) + '</span></div>';
    });
    h += '</div>';
    return h;
  }
  function statCard(label, value) { return '<div class="stat-card"><div class="stat-label">' + esc(label) + '</div><div class="stat-value">' + esc(value) + '</div></div>'; }

  /* ── Users & Approvals: shared row data ── */
  function filteredUsers() {
    const q = (state.ui.userQuery || '').toLowerCase();
    const filter = state.ui.userFilter;
    return Object.keys(state.users || {}).map((uid) => Object.assign({ uid: uid, role: roleOfUid(uid) }, state.users[uid] || {}))
      .filter((u) => {
        if (filter !== 'all' && u.status !== filter) return false;
        if (q && String(u.email || '').toLowerCase().indexOf(q) < 0 && String(u.displayName || '').toLowerCase().indexOf(q) < 0 && String(u.uid || '').toLowerCase().indexOf(q) < 0) return false;
        return true;
      })
      .sort((a, b) => { const rank = (s) => s === 'pending' ? 0 : s === 'approved' ? 1 : 2; const r = rank(a.status) - rank(b.status); return r !== 0 ? r : (b.createdAt || 0) - (a.createdAt || 0); });
  }
  function usersViewMode() { return state.ui.usersView === 'excel' ? 'excel' : 'list'; }
  function usersToolbarHtml() {
    const filter = state.ui.userFilter;
    const view = usersViewMode();
    let h = '<div class="toolbar"><input type="search" id="admUserSearch" placeholder="' + esc(t('adm.searchUsers')) + '" value="' + esc(state.ui.userQuery) + '">' +
      ['all', 'pending', 'approved', 'rejected'].map((f) => '<button class="btn small' + (filter === f ? ' primary' : '') + '" data-act="user-filter" data-filter="' + f + '">' + esc(t('adm.filter.' + f)) + '</button>').join('') +
      '</div>';
    h += '<div class="toolbar"><div class="seg-toggle" id="usersViewToggle">' +
      '<button class="seg-btn' + (view === 'list' ? ' active' : '') + '" type="button" data-act="users-view" data-view="list">☰ ' + esc(t('adm.view.list')) + '</button>' +
      '<button class="seg-btn' + (view === 'excel' ? ' active' : '') + '" type="button" data-act="users-view" data-view="excel">▦ ' + esc(t('adm.view.excel')) + '</button>' +
      '</div></div>';
    return h;
  }

  /* ── Users & Approvals: list view (admin: checkbox column + Grade select; subadmin: read-only grade) ── */
  function userGradeCellHtml(u) {
    const g = userGrade(u, u.uid);
    if (u.role === 'admin' || u.role === 'subadmin') {
      return '<span class="badge grade locked-grade" data-grade-locked="' + escAttr(u.uid) + '" data-grade="' + g + '">' + esc(gradeNumLabel(g)) + '</span>';
    }
    if (isAdmin()) {
      return '<select class="grade-select" data-grade-uid="' + escAttr(u.uid) + '" data-grade-cur="' + g + '" aria-label="' + escAttr(t('adm.col.grade')) + '">' + gradeOptionsHtml(1, 8, g) + '</select>';
    }
    return '<span class="badge grade" data-grade-read="' + escAttr(u.uid) + '" data-grade="' + g + '">' + esc(gradeNumLabel(g)) + '</span>';
  }
  function usersBulkBarHtml() {
    if (!isAdmin()) return '';
    const n = selectedRegularUids().length;
    return '<div class="bulk-bar" id="userBulkBar">' +
      '<span class="mono bulk-count" id="userSelCount">' + esc(t('adm.sel.count', { n: n })) + '</span>' +
      '<label class="bulk-field">' + esc(t('adm.bulk.setGrade')) + ' <select id="userBulkGrade">' + gradeOptionsHtml(1, 8, state.ui.userBulkGrade) + '</select></label>' +
      '<button class="btn small primary" type="button" data-act="user-bulk-grade">' + esc(t('adm.bulk.apply')) + '</button>' +
      '<button class="btn small green" type="button" data-act="user-bulk-approve">' + esc(t('adm.bulk.user.statusApproved')) + '</button>' +
      '<button class="btn small danger" type="button" data-act="user-bulk-reject">' + esc(t('adm.bulk.user.statusRejected')) + '</button>' +
      '<button class="btn small" type="button" data-act="user-bulk-pending">' + esc(t('adm.bulk.user.statusPending')) + '</button>' +
      '<span class="mono bulk-hint">' + esc(t('adm.bulk.hint')) + '</span></div>';
  }
  function renderUsersList(rows) {
    const adminMode = isAdmin();
    const sel = state.ui.userSel || {};
    const cols = adminMode ? 7 : 6;
    let h = usersBulkBarHtml();
    h += '<div class="panel"><div class="tbl-wrap"><table class="tbl" id="usersTable"><thead><tr>' +
      (adminMode ? '<th class="sel-col"><input type="checkbox" id="userSelAll" title="' + escAttr(t('adm.sel.all')) + '"></th>' : '') +
      '<th>' + esc(t('adm.col.user')) + '</th><th>' + esc(t('adm.col.role')) + '</th><th>' + esc(t('adm.col.grade')) + '</th><th>' + esc(t('adm.col.status')) + '</th><th>' + esc(t('adm.col.created')) + '</th><th>' + esc(t('adm.col.actions')) + '</th></tr></thead><tbody>';
    if (!rows.length) h += '<tr><td colspan="' + cols + '"><div class="empty-state">' + esc(t('adm.noUsers')) + '</div></td></tr>';
    rows.forEach((u) => {
      const isSelf = u.uid === state.user.uid;
      const subLocked = !isAdmin() && (u.role !== 'user' || isSelf);
      const otherLocked = subLocked || isSelf;
      const r = u.restrictions || {};
      let flags = '';
      if (r.banned) flags += ' <span class="badge banned">banned</span>';
      if ((r.timeoutUntil || 0) > Date.now()) flags += ' <span class="badge pending">timeout</span>';
      let selCell = '';
      if (adminMode) {
        selCell = '<td class="sel-col">' + (u.role === 'user'
          ? '<input type="checkbox" class="sel-cb" data-user-sel-uid="' + escAttr(u.uid) + '"' + (sel[u.uid] ? ' checked' : '') + ' aria-label="select ' + escAttr(u.email || u.uid) + '">'
          : '<span class="locked-sel" data-grade-locked="' + escAttr(u.uid) + '" title="' + escAttr(t('adm.grade.lockedNote')) + '">🔒</span>') + '</td>';
      }
      h += '<tr data-uid="' + esc(u.uid) + '">' + selCell + '<td><div><b>' + esc(u.email || '') + '</b></div><div class="mono">' + esc(u.displayName || '') + ' · ' + esc(u.uid) + '</div></td>' +
        '<td>' + roleBadge(u.role) + (u.role === 'admin' ? ' <span class="badge locked" data-admin-immutable="' + escAttr(u.uid) + '">' + esc(t('adm.adminImmutable')) + '</span>' : '') + '</td>' +
        '<td class="grade-cell">' + userGradeCellHtml(u) + '</td>' +
        '<td>' + statusBadge(u.status) + flags + approvedByHtml(u) + '</td><td class="mono">' + esc(fmtDate(u.createdAt)) + '</td>' +
        '<td><div class="row-actions">' +
        (u.status !== 'approved' ? '<button class="btn small green" data-act="approve" data-uid="' + esc(u.uid) + '"' + (subLocked ? ' disabled' : '') + '>' + esc(t('adm.approve')) + '</button>' : '') +
        (u.status !== 'pending' ? '<button class="btn small" data-act="pending" data-uid="' + esc(u.uid) + '"' + (otherLocked ? ' disabled' : '') + '>' + esc(t('adm.pending')) + '</button>' : '') +
        (u.status !== 'rejected' ? '<button class="btn small danger" data-act="reject" data-uid="' + esc(u.uid) + '"' + (otherLocked ? ' disabled' : '') + '>' + esc(t('adm.reject')) + '</button>' : '') +
        (isAdmin() ? '<button class="btn small" data-act="open-permissions" data-uid="' + esc(u.uid) + '">' + esc(t('adm.permLink')) + '</button>' : '') +
        '</div></td></tr>';
    });
    h += '</tbody></table></div></div>';
    return h;
  }

  /* ── Users & Approvals: Excel / spreadsheet edit mode ── */
  function excelOrig(u, col) {
    const r = u.restrictions || {};
    if (col === 'grade') return String(userGrade(u, u.uid));
    if (col === 'displayName') return u.displayName || '';
    if (col === 'status') return u.status || 'pending';
    if (col === 'lang') return u.lang || 'en';
    if (col === 'canCreate') return r.canCreate !== false;
    if (col === 'canShare') return r.canShare !== false;
    if (col === 'canEditOwn') return r.canEditOwn !== false;
    if (col === 'banned') return r.banned === true;
    if (col === 'timeoutUntil') return toLocalInput(Number(r.timeoutUntil || 0));
    return '';
  }
  function excelVal(u, col) {
    const e = state.ui.excelEdits[u.uid];
    if (e && Object.prototype.hasOwnProperty.call(e, col)) return e[col];
    return excelOrig(u, col);
  }
  function excelEditCount() { return Object.keys(state.ui.excelEdits || {}).length; }
  function renderUsersExcel(rows) {
    const errs = state.ui.excelErrors || [];
    let h = '<div class="hint-box">' + esc(t('adm.excel.hint')) + (isAdmin() ? '' : '<br>' + esc(t('adm.excel.adminOnly'))) + '</div>';
    h += '<div class="form-error" id="excelErrors"' + (errs.length ? '' : ' hidden') + '>⚠ ' + errs.map((e) => esc(e.msg)).join('<br>') + '</div>';
    h += '<div class="panel"><h2>' + esc(t('adm.excel.title')) + ' <span class="mono">' + esc(t('adm.excel.rows', { n: rows.length })) + '</span></h2>' +
      '<div class="toolbar">' +
      '<button class="btn primary small" type="button" id="excelSaveBtn" data-act="excel-save">' + esc(t('adm.excel.saveN', { n: excelEditCount() })) + '</button>' +
      '<button class="btn small" type="button" data-act="excel-discard">' + esc(t('adm.excel.discard')) + '</button>' +
      '<button class="btn small" type="button" data-act="excel-export">' + esc(t('adm.excel.exportCsv')) + '</button>' +
      '<button class="btn small" type="button" data-act="excel-paste">' + esc(t('adm.excel.pasteCsv')) + '</button>' +
      '</div>';
    h += '<div class="tbl-wrap xl-wrap"><table class="tbl xl-tbl" id="excelTable"><thead><tr>' +
      '<th>' + esc(t('adm.excel.email')) + '</th><th>' + esc(t('adm.col.grade')) + '</th><th>' + esc(t('adm.excel.displayName')) + '</th><th>' + esc(t('adm.col.status')) + '</th><th>' + esc(t('adm.excel.lang')) + '</th>' +
      '<th>' + esc(t('adm.excel.restrictions')) + '</th><th>' + esc(t('adm.excel.timeout')) + '</th><th>' + esc(t('adm.col.actions')) + '</th></tr></thead><tbody>';
    if (!rows.length) h += '<tr><td colspan="8"><div class="empty-state">' + esc(t('adm.noUsers')) + '</div></td></tr>';
    rows.forEach((u) => {
      const isSelf = u.uid === state.user.uid;
      const subLocked = !isAdmin() && (u.role !== 'user' || isSelf);
      const adminImmutable = u.role === 'admin';
      const dirty = !!state.ui.excelEdits[u.uid];
      const stDis = subLocked || isSelf;
      const dnDis = !isAdmin() || subLocked || isSelf;
      const langDis = !isAdmin();
      const rDis = !isAdmin() || adminImmutable;
      const stVal = excelVal(u, 'status');
      const staffGrade = u.role === 'admin' || u.role === 'subadmin';
      const gOrig = userGrade(u, u.uid);
      const gCell = staffGrade
        ? '<span class="badge grade locked-grade" data-grade-locked="' + escAttr(u.uid) + '" data-grade="' + gOrig + '">' + esc(gradeNumLabel(gOrig)) + '</span>'
        : '<select class="xl-in" data-xcol="grade" data-xuid="' + esc(u.uid) + '"' + (!isAdmin() ? ' disabled' : '') + '>' + gradeOptionsHtml(1, 8, excelVal(u, 'grade')) + '</select>';
      h += '<tr data-uid="' + esc(u.uid) + '" class="xl-row' + (dirty ? ' dirty' : '') + '">' +
        '<td><b>' + esc(u.email || '') + '</b><div class="mono">' + esc(u.uid) + '</div><div>' + roleBadge(u.role) + '</div></td>' +
        '<td>' + gCell + '</td>' +
        '<td><input class="xl-in" type="text" maxlength="60" data-xcol="displayName" data-xuid="' + esc(u.uid) + '" value="' + escAttr(excelVal(u, 'displayName')) + '"' + (dnDis ? ' disabled' : '') + '></td>' +
        '<td><select class="xl-in" data-xcol="status" data-xuid="' + esc(u.uid) + '"' + (stDis ? ' disabled' : '') + '>' + ['pending', 'approved', 'rejected'].map((s) => '<option value="' + s + '"' + (stVal === s ? ' selected' : '') + '>' + s + '</option>').join('') + '</select></td>' +
        '<td><select class="xl-in" data-xcol="lang" data-xuid="' + esc(u.uid) + '"' + (langDis ? ' disabled' : '') + '>' + ['en', 'ko'].map((s) => '<option value="' + s + '"' + (excelVal(u, 'lang') === s ? ' selected' : '') + '>' + s + '</option>').join('') + '</select></td>' +
        '<td class="xl-rest">' + (adminImmutable ? '<div class="locked-note" data-admin-immutable="' + escAttr(u.uid) + '"><span class="badge locked">' + esc(t('adm.adminImmutable')) + '</span></div>' : '') + ['canCreate', 'canShare', 'canEditOwn', 'banned'].map((k) => '<label title="' + esc(t('adm.excel.' + k)) + '"><input type="checkbox" data-xcol="' + k + '" data-xuid="' + esc(u.uid) + '"' + (excelVal(u, k) === true ? ' checked' : '') + (rDis ? ' disabled' : '') + '><span>' + esc(t('adm.excel.' + k)) + '</span></label>').join('') + '</td>' +
        '<td><input class="xl-in" type="datetime-local" data-xcol="timeoutUntil" data-xuid="' + esc(u.uid) + '" value="' + escAttr(excelVal(u, 'timeoutUntil')) + '"' + (rDis ? ' disabled' : '') + '></td>' +
        '<td>' + (isAdmin() ? '<button class="btn small" type="button" data-act="open-permissions" data-uid="' + esc(u.uid) + '">' + esc(t('adm.permLink')) + '</button>' : '<span class="mono">' + esc(t('adm.excel.locked')) + '</span>') + '</td></tr>';
    });
    h += '</tbody></table></div></div>';
    return h;
  }
  function renderUsers() {
    const rows = filteredUsers();
    const view = usersViewMode();
    let h = selfApprovePanelHtml();
    h += '<div class="hint-box">' + esc(t('adm.perm.roleNote')) + '</div>';
    if (!isAdmin()) h += '<div class="warn-box">' + esc(t('adm.subadminNote')) + '</div>';
    h += usersToolbarHtml();
    h += view === 'excel' ? renderUsersExcel(rows) : renderUsersList(rows);
    return h;
  }
  function setExcelEdit(uid, col, raw) {
    const u = state.users[uid]; if (!u) return;
    // Admin restrictions are immutable (rules) — never stage restriction edits for an admin row.
    if (roleOfUid(uid) === 'admin' && ['canCreate', 'canShare', 'canEditOwn', 'banned', 'timeoutUntil'].indexOf(col) >= 0) return;
    // Grades: only an admin may stage grade edits, and only for regular users (1..8). Staff grades are fixed 10/9.
    if (col === 'grade' && (!isAdmin() || roleOfUid(uid) !== 'user')) return;
    const edits = state.ui.excelEdits;
    if (!edits[uid]) edits[uid] = {};
    const orig = excelOrig(u, col);
    const val = typeof raw === 'boolean' ? raw : String(raw);
    if (String(val) === String(orig)) delete edits[uid][col]; else edits[uid][col] = val;
    if (!Object.keys(edits[uid]).length) delete edits[uid];
    state.ui.excelErrors = [];
  }
  function refreshExcelChrome() {
    $$('#adminContent tr[data-uid]').forEach((tr) => { tr.classList.toggle('dirty', !!state.ui.excelEdits[tr.getAttribute('data-uid')]); });
    const btn = $('#excelSaveBtn'); if (btn) btn.textContent = t('adm.excel.saveN', { n: excelEditCount() });
    const box = $('#excelErrors'); if (box) { box.hidden = true; box.innerHTML = ''; }
  }
  async function excelSave() {
    const edits = state.ui.excelEdits || {};
    // Admin target rows: restrictions are immutable in rules — drop any staged restriction edits before saving.
    Object.keys(edits).forEach((uid) => {
      if (!edits[uid]) return;
      if (roleOfUid(uid) !== 'user') {
        // Staff rows: grades are fixed (10 / 9) — never writeable via Excel.
        delete edits[uid].grade;
        if (roleOfUid(uid) !== 'admin') { if (!Object.keys(edits[uid]).length) delete edits[uid]; return; }
      }
      if (roleOfUid(uid) !== 'admin' || !edits[uid]) { if (!edits[uid]) delete edits[uid]; return; }
      ['canCreate', 'canShare', 'canEditOwn', 'banned', 'timeoutUntil'].forEach((k) => { delete edits[uid][k]; });
      if (!Object.keys(edits[uid]).length) delete edits[uid];
    });
    const uids = Object.keys(edits);
    if (!uids.length) { toast(t('adm.excel.noChanges'), 'red'); return; }
    const errs = [];
    for (let i = 0; i < uids.length; i++) {
      const uid = uids[i];
      const u = state.users[uid] || {};
      const e = edits[uid] || {};
      const isSelf = uid === state.user.uid;
      const targetRole = roleOfUid(uid);
      const subLocked = !isAdmin() && (targetRole !== 'user' || isSelf);
      if (subLocked) { errs.push({ msg: t('adm.action.denied') + ' (' + (u.email || uid) + ')' }); continue; }
      if (isSelf && Object.prototype.hasOwnProperty.call(e, 'status')) errs.push({ msg: t('adm.action.denied') + ' (' + (u.email || uid) + ')' });
      if (Object.prototype.hasOwnProperty.call(e, 'displayName')) {
        const dn = String(e.displayName || '').trim();
        if (dn.length < 1 || dn.length > 60) errs.push({ msg: t('adm.excel.errDisplayName') + ' (' + (u.email || uid) + ')' });
      }
      if (Object.prototype.hasOwnProperty.call(e, 'status') && ['pending', 'approved', 'rejected'].indexOf(e.status) < 0) errs.push({ msg: t('adm.excel.errStatus') });
      if (Object.prototype.hasOwnProperty.call(e, 'lang') && ['en', 'ko'].indexOf(e.lang) < 0) errs.push({ msg: t('adm.excel.errLang') });
      if (!isAdmin() && ['displayName', 'lang', 'canCreate', 'canShare', 'canEditOwn', 'banned', 'timeoutUntil', 'grade'].some((k) => Object.prototype.hasOwnProperty.call(e, k))) errs.push({ msg: t('adm.excel.adminOnly') + ' (' + (u.email || uid) + ')' });
      if (Object.prototype.hasOwnProperty.call(e, 'grade')) {
        const gv = Number(e.grade);
        if (!Number.isInteger(gv) || gv < 1 || gv > 8) errs.push({ msg: t('adm.excel.errGrade') + ' (' + (u.email || uid) + ')' });
      }
      if (Object.prototype.hasOwnProperty.call(e, 'timeoutUntil')) {
        const raw = String(e.timeoutUntil || '').trim();
        if (raw) { const ms = new Date(raw).getTime(); if (isNaN(ms) || ms < 0 || ms > 4102444800000) errs.push({ msg: t('adm.excel.errTimeout') + ' (' + (u.email || uid) + ')' }); }
      }
    }
    if (errs.length) { state.ui.excelErrors = errs; renderSection(); return; }
    const now = Date.now();
    let ok = 0, fail = 0;
    for (let i = 0; i < uids.length; i++) {
      const uid = uids[i];
      const u = state.users[uid] || {};
      const e = edits[uid] || {};
      const isSelf = uid === state.user.uid;
      const targetRole = roleOfUid(uid);
      const patch = {};
      const logActs = [];
      if (Object.prototype.hasOwnProperty.call(e, 'status') && e.status !== u.status) {
        if (e.status === 'approved') Object.assign(patch, { status: 'approved', approvedBy: state.user.uid, approvedAt: now });
        else Object.assign(patch, { status: e.status, approvedBy: '', approvedAt: 0 });
        logActs.push(e.status === 'approved' ? 'admin.user_approve' : e.status === 'rejected' ? 'admin.user_reject' : 'admin.user_pending');
      }
      if (isAdmin()) {
        if (!isSelf && Object.prototype.hasOwnProperty.call(e, 'displayName') && String(e.displayName).trim() !== (u.displayName || '')) patch.displayName = String(e.displayName).trim();
        if (Object.prototype.hasOwnProperty.call(e, 'lang') && e.lang !== (u.lang || 'en')) patch.lang = e.lang;
        const r = Object.assign({ canCreate: true, canShare: true, canEditOwn: true, banned: false, timeoutUntil: 0 }, u.restrictions || {});
        let rChanged = false;
        ['canCreate', 'canShare', 'canEditOwn', 'banned'].forEach((k) => {
          if (!Object.prototype.hasOwnProperty.call(e, k)) return;
          const v = e[k] === true || e[k] === 'true';
          const cur = k === 'banned' ? r.banned === true : r[k] !== false;
          if (v !== cur) { r[k] = v; rChanged = true; }
        });
        if (Object.prototype.hasOwnProperty.call(e, 'timeoutUntil')) {
          const raw = String(e.timeoutUntil || '').trim();
          const ms = raw ? new Date(raw).getTime() : 0;
          if (ms !== Number(r.timeoutUntil || 0)) { r.timeoutUntil = ms; rChanged = true; }
        }
        if (rChanged && targetRole !== 'admin') patch.restrictions = { canCreate: r.canCreate !== false, canShare: r.canShare !== false, canEditOwn: r.canEditOwn !== false, banned: r.banned === true, timeoutUntil: Number(r.timeoutUntil || 0) };
        if (Object.prototype.hasOwnProperty.call(e, 'grade') && targetRole === 'user') {
          const gv = Number(e.grade);
          if (gv !== userGrade(u, uid)) patch.grade = gv;
        }
      }
      if (!Object.keys(patch).length) { delete edits[uid]; continue; }
      // admin editing own doc: rules allow either status-trio OR profile fields (displayName/lang/...) per write — split them.
      const parts = [];
      if (isSelf) {
        const pStatus = {}; const pProfile = {};
        Object.keys(patch).forEach((k) => {
          if (k === 'status' || k === 'approvedBy' || k === 'approvedAt') pStatus[k] = patch[k];
          else if (k === 'displayName' || k === 'lang' || k === 'lastSeenAt' || k === 'lastUserAgent') pProfile[k] = patch[k];
        });
        if (Object.keys(pStatus).length) parts.push(pStatus);
        if (Object.keys(pProfile).length) parts.push(pProfile);
      } else parts.push(patch);
      try {
        for (let p = 0; p < parts.length; p++) await fdb.collection('users').doc(uid).update(parts[p]);
        ok++;
        if (Object.keys(patch).some((k) => k !== 'status' && k !== 'approvedBy' && k !== 'approvedAt')) {
          logActs.push('admin.user_update');
          logAction('admin.user_update', 'user', uid, { fields: Object.keys(patch), via: 'excel' });
        }
        if (Object.prototype.hasOwnProperty.call(patch, 'grade')) {
          logAction('admin.user_grade_update', 'user', uid, { grade: patch.grade, prev: userGrade(u, uid), via: 'excel' });
        }
        logActs.forEach((a) => { if (a !== 'admin.user_update') logAction(a, 'user', uid, { status: patch.status, via: 'excel' }); });
        delete edits[uid];
      } catch (err) {
        fail++;
        console.warn('[WM Admin] bulk save failed for ' + uid, err);
      }
    }
    renderSection();
    toast(fail ? t('adm.excel.failed', { ok: ok, fail: fail }) : t('adm.excel.saved', { n: ok }), fail ? 'red' : 'green');
  }
  function excelExportCsv() {
    const rows = filteredUsers().map((u) => ({
      uid: u.uid, email: u.email, displayName: excelVal(u, 'displayName'), role: u.role, grade: userGrade(u, u.uid), status: excelVal(u, 'status'), lang: excelVal(u, 'lang'),
      canCreate: excelVal(u, 'canCreate'), canShare: excelVal(u, 'canShare'), canEditOwn: excelVal(u, 'canEditOwn'), banned: excelVal(u, 'banned'), timeoutUntil: excelVal(u, 'timeoutUntil'),
    }));
    const cols = rows.length ? Object.keys(rows[0]) : ['uid', 'email', 'displayName', 'role', 'grade', 'status', 'lang', 'canCreate', 'canShare', 'canEditOwn', 'banned', 'timeoutUntil'];
    downloadFile('users-' + localDateStr() + '.csv', toCsv(rows, cols), 'text/csv;charset=utf-8');
    logAction('admin.export', 'export', 'users.csv', { rows: rows.length, source: 'excel' });
    toast(t('adm.action.done') + ' (users · CSV, ' + rows.length + ')', 'green');
  }
  function parseDelimitedLine(line, delim) {
    const out = []; let cur = ''; let inQ = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (inQ) {
        if (ch === '"') { if (line[i + 1] === '"') { cur += '"'; i++; } else inQ = false; }
        else cur += ch;
      } else if (ch === '"') inQ = true;
      else if (ch === delim) { out.push(cur); cur = ''; }
      else cur += ch;
    }
    out.push(cur);
    return out.map((s) => String(s).trim());
  }
  function openExcelPasteModal() {
    if (!state.users || !Object.keys(state.users).length) { toast(t('adm.noUsers'), 'red'); return; }
    openModal(
      '<div class="modal-head"><h3>' + esc(t('adm.excel.pasteTitle')) + '</h3><button class="modal-close" type="button" data-close>✕</button></div>' +
      '<div class="modal-body"><p class="panel-hint">' + esc(t('adm.excel.pasteHint')) + '</p>' +
      '<textarea id="excelPasteArea" rows="10" spellcheck="false" placeholder="user@wm.test, User Kid, approved, en, true, true, true, false,"></textarea></div>' +
      '<div class="modal-foot"><button class="btn ghost" type="button" data-close>' + esc(t('adm.cancel')) + '</button>' +
      '<button class="btn primary" type="button" id="excelPasteApplyBtn">' + esc(t('adm.excel.pasteApply')) + '</button></div>'
    );
  }
  function applyExcelPaste() {
    const ta = $('#excelPasteArea'); if (!ta) return;
    const lines = String(ta.value || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const byEmail = {}; Object.keys(state.users).forEach((uid) => { const u = state.users[uid] || {}; if (u.email) byEmail[String(u.email).toLowerCase()] = uid; });
    let staged = 0;
    lines.forEach((line) => {
      const delim = line.indexOf('\t') >= 0 ? '\t' : ',';
      const cells = parseDelimitedLine(line, delim);
      if (!cells.length || !cells[0]) return;
      const key = cells[0];
      if (['uid', 'email', 'email / uid'].indexOf(key.toLowerCase()) >= 0) return; // header row
      const uid = state.users[key] ? key : byEmail[key.toLowerCase()];
      if (!uid) return;
      const u = state.users[uid] || {};
      const isSelf = uid === state.user.uid;
      const put = (col, val) => { setExcelEdit(uid, col, val); staged++; };
      const boolOf = (s) => ['true', '1', 'yes', 'y', 'o'].indexOf(String(s).toLowerCase()) >= 0;
      if (cells.length > 1 && cells[1] !== '' && isAdmin() && !isSelf) put('displayName', cells[1]);
      if (cells.length > 2 && ['pending', 'approved', 'rejected'].indexOf(cells[2]) >= 0 && !isSelf) put('status', cells[2]);
      if (isAdmin()) {
        if (cells.length > 3 && ['en', 'ko'].indexOf(cells[3]) >= 0) put('lang', cells[3]);
        ['canCreate', 'canShare', 'canEditOwn', 'banned'].forEach((k, i) => { const v = cells[4 + i]; if (v !== undefined && v !== '' && roleOfUid(uid) !== 'admin') put(k, boolOf(v)); });
        if (cells.length > 8 && cells[8] !== '' && roleOfUid(uid) !== 'admin') {
          let ms = Number(cells[8]);
          if (!isFinite(ms) || String(cells[8]).indexOf('-') >= 0) ms = new Date(cells[8]).getTime();
          if (!isNaN(ms)) put('timeoutUntil', toLocalInput(ms));
        }
        if (cells.length > 9 && cells[9] !== '' && roleOfUid(uid) === 'user') {
          const gv = Number(cells[9]);
          if (Number.isInteger(gv) && gv >= 1 && gv <= 8) put('grade', String(gv));
        }
      }
    });
    closeModal();
    if (!staged) { toast(t('adm.excel.pasteNone'), 'red'); return; }
    if (state.section !== 'users') state.section = 'users';
    state.ui.usersView = 'excel';
    renderSection();
    toast(t('adm.excel.pasteDone', { n: staged }), 'green');
  }

  function renderPermissions() {
    const uids = Object.keys(state.users || {});
    if (!state.ui.permUid || !state.users[state.ui.permUid]) {
      state.ui.permUid = uids.find((uid) => roleOfUid(uid) === 'user') || uids[0] || '';
    }
    const uid = state.ui.permUid;
    const u = state.users[uid] || {};
    const r = u.restrictions || { canCreate: true, canShare: true, canEditOwn: true, banned: false, timeoutUntil: 0 };
    const targetRole = roleOfUid(uid);
    // Admin targets are immutable for EVERYONE (rules) — subadmin targets stay locked for subadmins only.
    const locked = targetRole === 'admin' || (!isAdmin() && targetRole === 'subadmin');
    let h = '<div class="hint-box">' + esc(t('adm.perm.roleNote')) + '</div>';
    if (!isAdmin()) h += '<div class="warn-box">' + esc(t('adm.subadminNote')) + '</div>';
    h += '<div class="panel"><div class="field"><label>' + esc(t('adm.perm.selectUser')) + '</label><select id="permUserSelect">' +
      uids.map((id) => '<option value="' + esc(id) + '"' + (id === uid ? ' selected' : '') + '>' + esc((state.users[id] || {}).email || id) + ' — ' + esc(roleOfUid(id)) + ' — ' + esc((state.users[id] || {}).status || '') + '</option>').join('') + '</select></div>';
    if (!uid) return h + '<div class="empty-state">' + esc(t('adm.noUsers')) + '</div></div>';
    if (locked) h += '<div class="warn-box" id="permLockedNote">' + esc(targetRole === 'admin' ? t('adm.perm.adminLocked') : t('adm.perm.blocked')) + '</div>';
    if (targetRole === 'admin') h += '<div style="margin:0 0 10px"><span class="badge locked" id="permAdminBadge">' + esc(t('adm.adminImmutable')) + '</span></div>';
    const _pg = userGrade(u, uid);
    h += '<div class="mono" id="permGradeInfo" data-grade="' + _pg + '" style="margin:6px 0 10px;font-size:12px">' + esc(t('adm.col.grade')) + ': ' + esc(gradeLabel(_pg)) + (targetRole === 'user' ? ' · ' + esc(t('adm.grades.readOnly')) : ' · ' + esc(t('adm.grade.lockedNote'))) + '</div>';
    h += '<div class="mono" id="permApprovalInfo" style="margin:6px 0 10px;font-size:12px">' + esc(t('adm.approvedBy')) + ': ' + esc((u.status === 'approved' ? (u.approvedBy ? (u.approvedBy === uid ? u.approvedBy + ' ' + t('adm.approvedBySelf') : uidLabel(u.approvedBy) + ' (' + u.approvedBy + ')') : t('adm.approvedByAuto')) : t('adm.notApproved'))) + (u.status === 'approved' && u.approvedAt ? ' · ' + esc(t('adm.approvedAt')) + ' ' + esc(fmtDate(u.approvedAt)) : '') + '</div>';
    h += '<div class="two-col form-grid">' +
      permToggle('permCanCreate', t('adm.perm.canCreate'), r.canCreate !== false, locked) +
      permToggle('permCanShare', t('adm.perm.canShare'), r.canShare !== false, locked) +
      permToggle('permCanEditOwn', t('adm.perm.canEditOwn'), r.canEditOwn !== false, locked) +
      permToggle('permBanned', t('adm.perm.banned'), r.banned === true, locked) +
      '</div>';
    h += '<div class="field" style="max-width:300px"><label>' + esc(t('adm.perm.timeout')) + '</label><input type="datetime-local" id="permTimeout" value="' + esc(toLocalInput(r.timeoutUntil || 0)) + '"' + (locked ? ' disabled' : '') + '></div>';
    h += '<button class="btn primary" type="button" data-act="save-perm" data-uid="' + esc(uid) + '"' + (locked ? ' disabled' : '') + '>' + esc(t('adm.perm.save')) + '</button>';
    h += '</div>';
    return h;
  }
  function permToggle(id, label, checked, disabled) {
    return '<div class="toggle-row"><div class="tr-text"><b>' + esc(label) + '</b></div><label class="switch"><input type="checkbox" id="' + id + '"' + (checked ? ' checked' : '') + (disabled ? ' disabled' : '') + '><span class="slider"></span></label></div>';
  }

  function filteredPosts() {
    const q = (state.ui.postQuery || '').toLowerCase();
    const filter = state.ui.postFilter;
    return (state.posts || []).filter((p) => {
      if (filter === 'live' && p.deleted) return false;
      if (filter === 'deleted' && !p.deleted) return false;
      if (q && (String(p.title_en || '') + ' ' + String(p.title_ko || '') + ' ' + String(p.authorName || '') + ' ' + p.id).toLowerCase().indexOf(q) < 0) return false;
      return true;
    });
  }
  function postVisibilityCellHtml(p) {
    const n = postMinGrade(p);
    const badge = '<span class="badge grade" data-vis-badge="' + n + '">' + esc(t('adm.posts.gradeBadge', { n: n })) + '</span>';
    if (!isAdmin()) return badge;
    return badge + ' <select class="grade-select post-grade-select" data-post-grade-id="' + escAttr(p.id) + '" data-grade-cur="' + n + '" aria-label="' + escAttr(t('adm.col.visibility')) + '">' + gradeOptionsHtml(1, 10, n) + '</select>';
  }
  function postBulkBarHtml(rows) {
    if (!isAdmin()) return '';
    const n = Object.keys(state.ui.postSel || {}).length;
    const missing = (state.posts || []).filter((p) => p.minGrade === undefined || p.minGrade === null).length;
    return '<div class="bulk-bar" id="postBulkBar">' +
      '<span class="mono bulk-count" id="postSelCount">' + esc(t('adm.sel.count', { n: n })) + '</span>' +
      '<button class="btn small" type="button" data-act="post-sel-all" data-visible="' + rows.length + '">' + esc(t('adm.sel.all')) + '</button>' +
      '<button class="btn small" type="button" data-act="post-sel-none">' + esc(t('adm.sel.none')) + '</button>' +
      '<label class="bulk-field">' + esc(t('adm.posts.bulkGrade')) + ' <select id="postBulkGrade">' + gradeOptionsHtml(1, 10, state.ui.postBulkGrade) + '</select></label>' +
      '<button class="btn small primary" type="button" data-act="post-bulk-grade">' + esc(t('adm.posts.bulkGradeBtn')) + '</button>' +
      '<button class="btn small danger" type="button" data-act="post-bulk-soft">' + esc(t('adm.posts.bulkSoft')) + '</button>' +
      (missing > 0 ? '<button class="btn small" type="button" data-act="post-backfill" data-missing="' + missing + '">' + esc(t('adm.posts.backfill', { n: missing })) + '</button>' : '') +
      '<span class="mono bulk-hint">' + esc(t('adm.bulk.hint')) + '</span></div>';
  }
  function renderPosts() {
    const filter = state.ui.postFilter;
    const rows = filteredPosts();
    const adminMode = isAdmin();
    const sel = state.ui.postSel || {};
    let h = '<div class="toolbar"><input type="search" id="admPostSearch" placeholder="' + esc(t('adm.searchPosts')) + '" value="' + esc(state.ui.postQuery) + '">' +
      ['live', 'deleted', 'all'].map((f) => '<button class="btn small' + (filter === f ? ' primary' : '') + '" data-act="post-filter" data-filter="' + f + '">' + esc(t('adm.filter.' + f)) + '</button>').join('') +
      '<button class="btn small" data-act="refresh-fs">' + esc(t('adm.refresh')) + '</button></div>';
    h += postBulkBarHtml(rows);
    h += '<div class="panel"><div class="tbl-wrap"><table class="tbl" id="postsTable"><thead><tr>' +
      (adminMode ? '<th class="sel-col"><input type="checkbox" id="postSelAll" title="' + escAttr(t('adm.sel.all')) + '"></th>' : '') +
      '<th>' + esc(t('adm.col.title')) + '</th><th>' + esc(t('adm.col.author')) + '</th><th>' + esc(t('adm.col.shell')) + '</th><th>' + esc(t('adm.col.visibility')) + '</th><th>' + esc(t('adm.col.updated')) + '</th><th>' + esc(t('adm.col.status')) + '</th><th>' + esc(t('adm.col.actions')) + '</th></tr></thead><tbody>';
    const cols = adminMode ? 8 : 7;
    if (!rows.length) h += '<tr><td colspan="' + cols + '"><div class="empty-state">' + esc(t('adm.noPosts')) + '</div></td></tr>';
    rows.forEach((p) => {
      const title = state.lang === 'ko' ? (p.title_ko || p.title_en || p.id) : (p.title_en || p.title_ko || p.id);
      h += '<tr data-post-id="' + esc(p.id) + '">' +
        (adminMode ? '<td class="sel-col"><input type="checkbox" class="sel-cb" data-post-sel-id="' + escAttr(p.id) + '"' + (sel[p.id] ? ' checked' : '') + ' aria-label="select ' + escAttr(p.id) + '"></td>' : '') +
        '<td><b>' + esc(title) + '</b><div class="mono">' + esc(p.id) + '</div></td><td>' + esc(p.authorName || p.authorUid || '—') + '</td><td><span class="badge">' + esc(p.shell || '—') + '</span></td>' +
        '<td class="vis-cell">' + postVisibilityCellHtml(p) + '</td><td class="mono">' + esc(fmtDate(p.updatedAt || p.createdAt)) + '</td>' +
        '<td>' + (p.deleted ? '<span class="badge deleted">' + esc(t('adm.deletedBadge')) + '</span>' : '<span class="badge approved">live</span>') + '</td>' +
        '<td><div class="row-actions"><a class="btn small" href="../index.html?post=' + encodeURIComponent(p.id) + '" target="_blank" rel="noopener">' + esc(t('adm.view')) + '</a>' +
        (p.deleted
          ? '<button class="btn small green" data-act="restore-post" data-id="' + esc(p.id) + '">' + esc(t('adm.restore')) + '</button>'
          : '<button class="btn small danger" data-act="soft-post" data-id="' + esc(p.id) + '">' + esc(t('adm.softDelete')) + '</button>') +
        '</div></td></tr>';
    });
    h += '</tbody></table></div></div>';
    return h;
  }

  function renderShares() {
    const links = Object.keys(state.shareLinks || {}).map((id) => Object.assign({ id: id }, state.shareLinks[id] || {})).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    const limit = state.siteControl.dailyShareLimit;
    const today = localDateStr();
    let h = '<div class="panel"><h2>' + esc(t('adm.shares.limitTitle')) + '</h2><p class="panel-hint">' + esc(t('adm.shares.limitHint')) + '</p>';
    if (!isAdmin()) h += '<div class="warn-box">' + esc(t('adm.shares.subadminReadonly')) + '</div>';
    h += '<div class="toolbar"><input type="number" id="admDailyLimitInput" min="0" max="100" step="1" style="max-width:140px" value="' + esc(limit) + '"' + (isAdmin() ? '' : ' disabled') + '>' +
      '<button class="btn primary" type="button" data-act="save-sharelimit"' + (isAdmin() ? '' : ' disabled') + '>' + esc(t('adm.shares.saveLimit')) + '</button></div></div>';
    h += '<div class="panel"><h2>' + esc(t('adm.shares.quotaToday')) + '</h2><div class="tbl-wrap"><table class="tbl"><thead><tr><th>' + esc(t('adm.col.user')) + '</th><th>used / limit</th></tr></thead><tbody>';
    const qToday = Object.keys(state.shareQuotaToday || {}).map((uid) => [uid, Number(state.shareQuotaToday[uid] || 0)]).filter((x) => x[1] > 0);
    if (!qToday.length) h += '<tr><td colspan="2"><div class="empty-state">—</div></td></tr>';
    qToday.forEach(([uid, used]) => {
      const ur = roleOfUid(uid);
      const limTxt = (ur === 'admin' || ur === 'subadmin') ? t('adm.shares.unlimited') : String(limit);
      h += '<tr data-quota-uid="' + escAttr(uid) + '"><td>' + esc(userName(uid)) + (ur !== 'user' ? ' <span class="badge ' + esc(ur) + '">' + esc(ur) + '</span>' : '') + '</td><td>' + used + ' / ' + esc(limTxt) + '</td></tr>';
    });
    h += '</tbody></table></div></div>';
    h += '<div class="panel"><h2>' + esc(t('adm.shares.links')) + '</h2><div class="tbl-wrap"><table class="tbl"><thead><tr><th>ID</th><th>' + esc(t('adm.shares.post')) + '</th><th>' + esc(t('adm.shares.creator')) + '</th><th>' + esc(t('adm.shares.clicks')) + '</th><th>' + esc(t('adm.col.created')) + '</th><th>' + esc(t('adm.col.status')) + '</th><th>' + esc(t('adm.col.actions')) + '</th></tr></thead><tbody>';
    if (!links.length) h += '<tr><td colspan="7"><div class="empty-state">' + esc(t('adm.noLinks')) + '</div></td></tr>';
    links.forEach((l) => {
      h += '<tr data-share-row="' + esc(l.id) + '"><td class="mono">' + esc(l.id) + '</td><td class="mono">' + esc(l.postId || '') + '</td><td>' + esc(userName(l.creatorUid)) + '</td><td>' + esc(l.clickCount || 0) + '</td><td class="mono">' + esc(fmtDate(l.createdAt)) + '</td>' +
        '<td>' + (l.deleted ? '<span class="badge deleted">' + esc(t('adm.deletedBadge')) + '</span>' : '<span class="badge approved">live</span>') + '</td>' +
        '<td><div class="row-actions"><button class="btn small" data-act="copy-share" data-id="' + esc(l.id) + '">' + esc(t('adm.copyLink')) + '</button>' +
        (l.deleted
          ? '<button class="btn small green" data-act="restore-share" data-id="' + esc(l.id) + '">' + esc(t('adm.restore')) + '</button>'
          : '<button class="btn small danger" data-act="soft-share" data-id="' + esc(l.id) + '">' + esc(t('adm.softDelete')) + '</button>') +
        '</div></td></tr>';
    });
    h += '</tbody></table></div></div>';
    return h;
  }

  function renderSiteControl() {
    if (!isAdmin()) return '<div class="warn-box">' + esc(t('adm.action.denied')) + '</div>';
    const sc = state.siteControl;
    let h = '<div class="panel"><h2>' + esc(t('adm.nav.sitecontrol')) + '</h2>';
    h += scToggle('scReadOnly', t('adm.sc.readOnlyTitle'), t('adm.sc.readOnlyText'), !!sc.readOnly);
    h += scToggle('scLockdown', t('adm.sc.lockdownTitle'), t('adm.sc.lockdownText'), !!sc.lockdown);
    h += scToggle('scAutoApprove', t('adm.sc.autoTitle'), t('adm.sc.autoText'), !!sc.autoApproveSignup);
    h += '<div class="toggle-row"><div class="tr-text"><b>' + esc(t('adm.sc.limitTitle')) + '</b><span>' + esc(t('adm.sc.limitText')) + '</span></div><input type="number" id="scDailyLimit" min="0" max="100" step="1" style="max-width:120px" value="' + esc(sc.dailyShareLimit) + '"></div>';
    h += '<div class="field" style="margin-top:12px"><label>' + esc(t('adm.sc.msgTitle')) + ' — ' + esc(t('adm.sc.msgText')) + '</label><textarea id="scMessage" rows="3" maxlength="500">' + esc(sc.maintenanceMessage || '') + '</textarea></div>';
    h += '<button class="btn primary" type="button" data-act="save-site-control">' + esc(t('adm.sc.save')) + '</button></div>';
    return h;
  }
  function scToggle(id, title, text, checked) {
    return '<div class="toggle-row"><div class="tr-text"><b>' + esc(title) + '</b><span>' + esc(text) + '</span></div><label class="switch"><input type="checkbox" id="' + id + '"' + (checked ? ' checked' : '') + '><span class="slider"></span></label></div>';
  }

  /* ── Activity (#17091): admin-only viewer of ALL users' activity (codes / views / visits / redirects only) ── */
  function activityCollection(kind, uid) {
    if (kind === 'code') return fdb.collection('users').doc(uid).collection('activity_codes');
    if (kind === 'view') return fdb.collection('users').doc(uid).collection('activity_views');
    if (kind === 'redirect') return fdb.collection('users').doc(uid).collection('activity_redirects');
    if (kind === 'visit') return fdb.collection('shareVisits');
    return fdb.collection('logs');
  }
  function activityTargetType(kind) {
    return kind === 'code' ? 'activity_code' : kind === 'view' ? 'activity_view' : kind === 'redirect' ? 'activity_redirect' : 'activity_visit';
  }
  async function loadAllActivity() {
    if (!isAdmin()) return;
    if (state.activityLoading) return;
    state.activityLoading = true;
    const uids = Object.keys(state.users || {});
    const codes = [], views = [], visits = [], redirects = [];
    for (let i = 0; i < uids.length; i++) {
      const uid = uids[i];
      try {
        const cs = await fdb.collection('users').doc(uid).collection('activity_codes').get();
        cs.docs.forEach((d) => { codes.push(Object.assign({ id: d.id, uid: uid }, d.data())); });
      } catch (e) { console.warn('[WM Admin] activity_codes list failed for ' + uid + ':', e); }
      try {
        const vs = await fdb.collection('users').doc(uid).collection('activity_views').get();
        vs.docs.forEach((d) => { views.push(Object.assign({ id: d.id, uid: uid }, d.data())); });
      } catch (e) { console.warn('[WM Admin] activity_views list failed for ' + uid + ':', e); }
      try {
        const rs = await fdb.collection('users').doc(uid).collection('activity_redirects').get();
        rs.docs.forEach((d) => { redirects.push(Object.assign({ id: d.id, uid: uid }, d.data())); });
      } catch (e) { console.warn('[WM Admin] activity_redirects list failed for ' + uid + ':', e); }
    }
    try {
      const ss = await fdb.collection('shareVisits').get();
      ss.docs.forEach((d) => { visits.push(Object.assign({ id: d.id }, d.data())); });
    } catch (e) { console.error('[WM Admin] shareVisits list failed — check Firestore rules:', e); }
    state.activityData = { codes: codes, views: views, visits: visits, redirects: redirects, loaded: true };
    state.activityLoading = false;
    if (state.section === 'activity') renderSection();
  }
  function activityEnsureLoaded() {
    if (!isAdmin()) return;
    if (state.activityData.loaded || state.activityLoading) return;
    loadAllActivity();
  }
  function buildActivityRows() {
    const rows = [];
    const ad = state.activityData || { codes: [], views: [], visits: [], redirects: [] };
    (ad.codes || []).forEach((c) => {
      rows.push({
        kind: 'code', id: c.id, uid: c.uid, at: Number(c.copiedAt || 0),
        deleted: c.deleted === true, deletedAt: Number(c.deletedAt || 0), deletedBy: c.deletedBy || '',
        title: c.postTitle || c.postId || '', postId: c.postId || '', shareId: '',
        code: c.code || '', shell: c.shell || '', recoveryOption: c.recoveryOption || '', recoveryCode: c.recoveryCode || '',
        userAgent: c.userAgent || '', cookieId: c.cookieId || '', action: ''
      });
    });
    (ad.views || []).forEach((v) => {
      rows.push({
        kind: 'view', id: v.id, uid: v.uid, at: Number(v.viewedAt || 0),
        deleted: v.deleted === true, deletedAt: Number(v.deletedAt || 0), deletedBy: v.deletedBy || '',
        title: v.postTitle || v.postId || '', postId: v.postId || '', shareId: v.shareId || '',
        code: '', shell: '', recoveryOption: '', recoveryCode: '',
        userAgent: v.userAgent || '', cookieId: v.cookieId || '', action: ''
      });
    });
    (ad.visits || []).forEach((sv) => {
      rows.push({
        kind: 'visit', id: sv.id, uid: sv.creatorUid || '', visitorUid: sv.visitorUid || '', at: Number(sv.visitedAt || 0),
        deleted: sv.deleted === true, deletedAt: Number(sv.deletedAt || 0), deletedBy: sv.deletedBy || '',
        title: sv.postId || '', postId: sv.postId || '', shareId: sv.shareId || '',
        code: '', shell: '', recoveryOption: '', recoveryCode: '',
        userAgent: sv.userAgent || '', cookieId: sv.cookieId || '', referrer: sv.referrer || '', action: ''
      });
    });
    (ad.redirects || []).forEach((r) => {
      rows.push({
        kind: 'redirect', id: r.id, uid: r.uid, at: Number(r.redirectedAt || 0),
        deleted: r.deleted === true, deletedAt: Number(r.deletedAt || 0), deletedBy: r.deletedBy || '',
        title: r.postTitle || r.postId || '', postId: r.postId || '', shareId: '',
        code: '', shell: '', recoveryOption: '', recoveryCode: '',
        url: r.url || '', host: r.host || '', linkKind: r.linkKind || 'external', linkLabel: r.linkLabel || '',
        trusted: r.trusted === true, blocked: r.blocked === true, policy: r.policy || 'unlisted',
        redirectMode: r.redirectMode || 'confirmed', matchedRule: r.matchedRule || '',
        userAgent: r.userAgent || '', cookieId: r.cookieId || '', action: ''
      });
    });
    return rows;
  }
  function activityMatchesRow(r, f) {
    if (f.actType !== 'all' && r.kind !== f.actType) return false;
    if (!f.actShowDeleted && r.deleted) return false;
    if (f.actUser !== 'all') {
      const hit = r.kind === 'visit' ? (r.uid === f.actUser || r.visitorUid === f.actUser) : (r.uid === f.actUser);
      if (!hit) return false;
    }
    if (f.actFrom || f.actTo) {
      const d = localDateStr(new Date(r.at || 0));
      if (f.actFrom && d < f.actFrom) return false;
      if (f.actTo && d > f.actTo) return false;
    }
    const q = String(f.actQuery || '').trim().toLowerCase();
    if (q) {
      const user = state.users[r.uid] || {};
      const vuser = r.visitorUid ? (state.users[r.visitorUid] || {}) : {};
      const hay = [
        r.title, r.postId, r.shareId, r.code, r.recoveryCode, r.recoveryOption, r.shell, r.userAgent, r.cookieId,
        r.action, r.targetType, r.targetId, r.meta, r.actorEmail, r.actorRole, r.referrer,
        r.url, r.host, r.linkKind, r.linkLabel, r.redirectMode, r.policy, r.matchedRule,
        user.email || '', user.displayName || '', r.uid || '',
        vuser.email || '', vuser.displayName || '', r.visitorUid || ''
      ].join(' ').toLowerCase();
      if (hay.indexOf(q) < 0) return false;
    }
    return true;
  }
  function actUserLabel(uid) {
    if (!uid) return '—';
    const u = state.users[uid];
    if (u) return (u.email || u.displayName || uid) + (u.email && u.displayName ? ' · ' + u.displayName : '');
    return uid;
  }
  function actDetailsHtml(r) {
    if (r.kind === 'code') {
      let s = '<div><b>' + esc(r.title || r.postId || '—') + '</b> <span class="mono">' + esc(r.postId || '') + '</span>' + (r.shell ? ' <span class="badge">' + esc(r.shell) + '</span>' : '') + '</div>';
      s += '<div class="act-snippet"><span class="mono">' + esc(t('adm.act.code')) + ':</span> <code>' + esc(String(r.code || '').slice(0, 220)) + '</code></div>';
      if (r.recoveryOption === 'recoverable') s += '<div class="act-snippet"><span class="mono">' + esc(t('adm.act.recovery')) + ':</span> <code>' + esc(String(r.recoveryCode || '').slice(0, 180)) + '</code></div>';
      else if (r.recoveryOption === 'irreversible') s += '<div class="act-snippet"><span class="mono">' + esc(t('adm.act.recovery')) + ':</span> ⛔ irreversible</div>';
      if (r.userAgent) s += '<div class="act-ua mono">' + esc(String(r.userAgent).slice(0, 120)) + '</div>';
      return s;
    }
    if (r.kind === 'view') {
      let s = '<div><b>' + esc(r.title || r.postId || '—') + '</b> <span class="mono">' + esc(r.postId || '') + '</span></div>';
      if (r.shareId) s += '<div class="act-snippet"><span class="mono">share:</span> <span class="mono">' + esc(r.shareId) + '</span></div>';
      if (r.userAgent) s += '<div class="act-ua mono">' + esc(String(r.userAgent).slice(0, 120)) + '</div>';
      return s;
    }
    if (r.kind === 'visit') {
      let s = '<div><b>' + esc(r.postId || '—') + '</b> <span class="mono">share: ' + esc(r.shareId || '') + '</span></div>';
      s += '<div class="act-snippet">' + esc(t('adm.act.creator')) + ': ' + esc(actUserLabel(r.uid)) + ' → ' + esc(t('adm.act.visitor')) + ': ' + esc(r.visitorUid ? actUserLabel(r.visitorUid) : 'anon') + '</div>';
      if (r.referrer) s += '<div class="act-snippet mono">referrer: ' + esc(String(r.referrer).slice(0, 120)) + '</div>';
      if (r.userAgent) s += '<div class="act-ua mono">' + esc(String(r.userAgent).slice(0, 120)) + '</div>';
      return s;
    }
    if (r.kind === 'redirect') {
      let s = '<div>' + redirectModeBadgeHtml(r) + ' <span class="badge">' + esc(r.linkKind) + '</span>' + (r.linkLabel ? ' <b>' + esc(String(r.linkLabel).slice(0, 120)) + '</b>' : '') + '</div>';
      s += '<div class="act-snippet mono">' + esc(String(r.url || '').slice(0, 220)) + '</div>';
      s += '<div class="act-snippet"><span class="mono">' + esc(t('adm.act.redirHost')) + ':</span> <span class="mono">' + esc(r.host || '') + '</span>' +
        (r.matchedRule ? ' · <span class="mono">' + esc(t('adm.act.redirRule')) + ':</span> <span class="mono">' + esc(r.matchedRule) + '</span>' : '') + '</div>';
      if (r.title || r.postId) s += '<div class="act-snippet">' + esc(r.title || r.postId) + '</div>';
      if (r.userAgent) s += '<div class="act-ua mono">' + esc(String(r.userAgent).slice(0, 120)) + '</div>';
      return s;
    }
    return '<div class="mono">' + esc(r.action || '') + ' · ' + esc((r.targetType || '') + ':' + (r.targetId || '')) + '</div>' +
      '<div class="act-snippet mono">' + esc(String(r.meta || '').slice(0, 200)) + '</div>' +
      '<div class="act-ua mono">' + esc(String(r.userAgent || '').slice(0, 120)) + '</div>';
  }
  function redirectModeBadgeHtml(r) {
    const mode = r.redirectMode || 'confirmed';
    if (mode === 'direct') return '<span class="badge ok">' + esc(t('adm.act.redirTrusted')) + '</span>';
    if (mode === 'blocked') return '<span class="badge deleted">' + esc(t('adm.act.redirBlocked')) + '</span>';
    if (mode === 'admin_override') return '<span class="badge grade">' + esc(t('adm.act.redirAdminOverride')) + '</span>';
    return '<span class="badge pending">' + esc(t('adm.act.redirConfirmed')) + '</span>';
  }
  async function softDeleteActivity(kind, uid, id) {
    if (!isAdmin()) { toast(t('adm.action.denied'), 'red'); return; }
    const now = Date.now();
    try {
      await activityCollection(kind, uid).doc(id).update({ deleted: true, deletedAt: now, deletedBy: state.user.uid });
      logAction('admin.activity_soft_delete', activityTargetType(kind), id, { uid: uid, kind: kind, soft: true });
      toast(t('adm.act.softDeleted'), 'green');
      await loadAllActivity();
    } catch (e) { toast(t('adm.action.failed'), 'red'); }
  }
  async function restoreActivity(kind, uid, id) {
    if (!isAdmin()) { toast(t('adm.action.denied'), 'red'); return; }
    try {
      await activityCollection(kind, uid).doc(id).update({ deleted: false, deletedAt: 0, deletedBy: '' });
      logAction('admin.activity_restore', activityTargetType(kind), id, { uid: uid, kind: kind, restored: true });
      toast(t('adm.act.restored'), 'green');
      await loadAllActivity();
    } catch (e) { toast(t('adm.action.failed'), 'red'); }
  }
  function openActivityHardDelete(kind, uid, id) {
    if (!isAdmin()) { toast(t('adm.action.denied'), 'red'); return; }
    openReauthModal('act_' + kind, kind === 'visit' ? id : (uid + '/' + id));
  }

  function renderActivity() {
    if (!isAdmin()) return '<div class="warn-box">' + esc(t('adm.action.denied')) + '</div>';
    activityEnsureLoaded();
    const f = state.ui;
    const all = buildActivityRows();
    const rows = all.filter((r) => activityMatchesRow(r, f)).sort((a, b) => (b.at || 0) - (a.at || 0));
    const counts = { all: 0, code: 0, view: 0, visit: 0, redirect: 0 };
    all.forEach((r) => {
      if (r.deleted && !f.actShowDeleted) return;
      counts.all++; counts[r.kind] = (counts[r.kind] || 0) + 1;
    });
    const uids = Object.keys(state.users || {}).sort((a, b) => String((state.users[a] || {}).email || '').localeCompare(String((state.users[b] || {}).email || '')));
    let h = '<div class="hint-box">' + esc(t('adm.act.hint')) + '</div>';
    const typeTabs = [['all', t('adm.act.tabAll')], ['code', t('adm.act.tabCodes')], ['view', t('adm.act.tabViews')], ['visit', t('adm.act.tabVisits')], ['redirect', t('adm.act.tabRedirects')]];
    h += '<div class="toolbar act-tabs" id="actTypeTabs">' + typeTabs.map(([k, lbl]) =>
      '<button class="btn small' + (f.actType === k ? ' primary' : '') + '" type="button" data-act="act-type" data-type="' + k + '" data-acttab="' + k + '">' + esc(lbl) + ' <span class="mono">' + (counts[k] || 0) + '</span></button>').join('') + '</div>';
    h += '<div class="toolbar act-filters">' +
      '<select id="actUserFilter" aria-label="' + esc(t('adm.act.filterUser')) + '"><option value="all">' + esc(t('adm.act.allUsers')) + '</option>' +
      uids.map((uid) => { const u = state.users[uid] || {}; const lbl = (u.email || uid) + ' · ' + (u.displayName || '') + ' · ' + roleOfUid(uid); return '<option value="' + escAttr(uid) + '"' + (f.actUser === uid ? ' selected' : '') + '>' + esc(lbl) + '</option>'; }).join('') + '</select>' +
      '<input type="search" id="actSearch" placeholder="' + escAttr(t('adm.act.search')) + '" value="' + escAttr(f.actQuery) + '">' +
      '<label class="act-date">' + esc(t('adm.act.from')) + ' <input type="date" id="actFrom" value="' + escAttr(f.actFrom) + '"></label>' +
      '<label class="act-date">' + esc(t('adm.act.to')) + ' <input type="date" id="actTo" value="' + escAttr(f.actTo) + '"></label>' +
      '<label class="check-pill act-deleted-cb"><input type="checkbox" id="actShowDeleted"' + (f.actShowDeleted ? ' checked' : '') + '> ' + esc(t('adm.act.showDeleted')) + '</label>' +
      '<button class="btn small" type="button" data-act="act-clear">' + esc(t('adm.act.clear')) + '</button>' +
      '<button class="btn small" type="button" data-act="refresh-activity">' + esc(t('adm.act.refresh')) + '</button>' +
      '</div>';
    h += activityBulkBarHtml();
    h += '<div class="act-summary"><span id="actCount" class="mono">' + esc(t('adm.act.count', { n: rows.length, m: all.length })) + '</span>' +
      (state.activityLoading ? ' <span class="mono" id="actLoading">' + esc(t('adm.act.loading')) + '</span>' : '') + '</div>';
    h += activityTableHtml(rows);
    return h;
  }
  function actVisibleRows(rows) { return (rows || []).slice(0, 300); }
  function activityBulkBarHtml() {
    const n = Object.keys(state.ui.actSel || {}).length;
    return '<div class="bulk-bar" id="actBulkBar">' +
      '<span class="mono bulk-count" id="actSelCount">' + esc(t('adm.sel.count', { n: n })) + '</span>' +
      '<button class="btn small" type="button" data-act="act-sel-all">' + esc(t('adm.sel.all')) + '</button>' +
      '<button class="btn small" type="button" data-act="act-sel-none">' + esc(t('adm.sel.none')) + '</button>' +
      '<button class="btn small danger" type="button" data-act="act-bulk-soft">' + esc(t('adm.act.bulkSoft')) + '</button>' +
      '<button class="btn small green" type="button" data-act="act-bulk-restore">' + esc(t('adm.act.bulkRestore')) + '</button>' +
      '<button class="btn small danger" type="button" data-act="act-bulk-hard">' + esc(t('adm.act.bulkHard')) + '</button>' +
      '<span class="mono bulk-hint">' + esc(t('adm.bulk.hint')) + '</span></div>';
  }
  function activityTableHtml(rows) {
    const aSel = state.ui.actSel || {};
    let h = '<div class="panel"><div class="tbl-wrap"><table class="tbl" id="activityTable"><thead><tr>' +
      '<th class="sel-col"><input type="checkbox" id="actSelAll" title="' + escAttr(t('adm.sel.all')) + '"></th>' +
      '<th>' + esc(t('adm.act.colTime')) + '</th><th>' + esc(t('adm.act.colUser')) + '</th><th>' + esc(t('adm.act.colType')) + '</th><th>' + esc(t('adm.act.colDetails')) + '</th><th>' + esc(t('adm.act.colActions')) + '</th></tr></thead><tbody>';
    if (!rows.length) h += '<tr><td colspan="6"><div class="empty-state" id="actEmpty">' + esc(t('adm.act.empty')) + '</div></td></tr>';
    actVisibleRows(rows).forEach((r) => {
      const kindLabel = r.kind === 'code' ? t('adm.act.kindCode') : r.kind === 'view' ? t('adm.act.kindView') : r.kind === 'redirect' ? t('adm.act.kindRedirect') : t('adm.act.kindVisit');
      const kindCls = r.kind === 'visit' ? 'subadmin' : r.kind === 'code' ? 'ok' : r.kind === 'redirect' ? 'both' : 'pending';
      const badges = '<span class="badge ' + kindCls + '">' + esc(kindLabel) + '</span>' + (r.deleted ? ' <span class="badge deleted">' + esc(t('adm.act.deletedBadge')) + '</span>' : '');
      const userCell = r.kind === 'visit'
        ? esc(actUserLabel(r.uid)) + (r.visitorUid ? '<div class="mono">→ ' + esc(actUserLabel(r.visitorUid)) + '</div>' : '')
        : esc(actUserLabel(r.uid)) + (r.uid ? '<div class="mono">' + esc(roleOfUid(r.uid)) + '</div>' : '');
      const actions = '<div class="row-actions">' +
        (r.deleted
          ? '<button class="btn small green" type="button" data-act="act-restore" data-kind="' + escAttr(r.kind) + '" data-uid="' + escAttr(r.uid) + '" data-id="' + escAttr(r.id) + '">' + esc(t('adm.act.restore')) + '</button>'
          : '<button class="btn small danger" type="button" data-act="act-soft" data-kind="' + escAttr(r.kind) + '" data-uid="' + escAttr(r.uid) + '" data-id="' + escAttr(r.id) + '">' + esc(t('adm.act.softDelete')) + '</button>') +
        '<button class="btn small danger" type="button" data-act="act-hard" data-kind="' + escAttr(r.kind) + '" data-uid="' + escAttr(r.uid) + '" data-id="' + escAttr(r.id) + '">' + esc(t('adm.act.hardDelete')) + '</button></div>';
      h += '<tr data-act-row="' + escAttr(r.kind) + '" data-act-uid="' + escAttr(r.uid || '') + '" data-act-id="' + escAttr(r.id || '') + '"' + (r.deleted ? ' class="act-deleted"' : '') + '>' +
        '<td class="sel-col"><input type="checkbox" class="sel-cb" data-act-sel-key="' + escAttr(actSelKey(r)) + '"' + (aSel[actSelKey(r)] ? ' checked' : '') + ' aria-label="select ' + escAttr(r.id || '') + '"></td>' +
        '<td class="mono">' + esc(fmtDate(r.at)) + (r.deleted ? '<div class="mono">' + esc(t('adm.act.deletedBadge')) + ' ' + esc(fmtDate(r.deletedAt)) + '</div>' : '') + '</td>' +
        '<td>' + userCell + '</td><td>' + badges + '</td><td>' + actDetailsHtml(r) + '</td><td>' + actions + '</td></tr>';
    });
    h += '</tbody></table></div></div>';
    return h;
  }

  /* ── Audit Logs: immutable system `logs` collection only (no delete controls) ── */
  const AUDIT_CATS = [['all', 'adm.aud.tabAll'], ['post', 'adm.aud.tabPost'], ['user', 'adm.aud.tabUser'], ['share', 'adm.aud.tabShare'], ['activity', 'adm.aud.tabActivity'], ['settings', 'adm.aud.tabSettings'], ['auth', 'adm.aud.tabAuth'], ['security', 'adm.aud.tabSecurity']];
  function auditCategoryOf(action) {
    const a = String(action || '');
    if (a.indexOf('post.') === 0 || a === 'admin.post_soft_delete' || a === 'admin.post_restore' || a === 'admin.hard_delete_post' || a === 'admin.seed_posts') return 'post';
    if (a.indexOf('admin.bulk_post') === 0 || a === 'admin.post_grade_update' || a === 'admin.backfill_min_grade' || a.indexOf('admin.bulk_trash') === 0) return 'post';
    if (a.indexOf('admin.user') === 0 || a.indexOf('admin.restrictions') === 0 || a === 'admin.self_approve') return 'user';
    if (a.indexOf('share.') === 0 || a.indexOf('admin.share') === 0 || a === 'admin.hard_delete_share' || a.indexOf('security.share') === 0) return 'share';
    if (a.indexOf('admin.activity_') === 0 || a.indexOf('admin.bulk_activity') === 0 || a.indexOf('link.') === 0 || a === 'code.copy' || a === 'admin.export') return 'activity';
    if (a.indexOf('admin.site_control') === 0 || a === 'admin.daily_limit_update' || a === 'admin.taxonomy_update' || a === 'admin.grade_names_update' || a.indexOf('admin.domain_') === 0 || a.indexOf('admin.optimization_') === 0) return 'settings';
    if (a.indexOf('auth.') === 0) return 'auth';
    if (a.indexOf('security.') === 0) return 'security';
    return 'other';
  }
  function auditCategoryLabel(cat) {
    const hit = AUDIT_CATS.find((c) => c[0] === cat);
    return hit ? t(hit[1]) : t('adm.aud.tabAll');
  }
  function auditMatchesRow(l, f) {
    if (f.logPrefix !== 'all' && auditCategoryOf(l.action) !== f.logPrefix) return false;
    if (f.logActor && f.logActor !== 'all') {
      const au = String(l.actorUid || '');
      if (f.logActor === '__anon__') { if (au) return false; }
      else if (au !== f.logActor) return false;
    }
    if (f.logFrom || f.logTo) {
      const d = localDateStr(new Date(Number(l.createdAt || 0)));
      if (f.logFrom && d < f.logFrom) return false;
      if (f.logTo && d > f.logTo) return false;
    }
    const q = String(f.logQuery || '').trim().toLowerCase();
    if (q) {
      const user = state.users[l.actorUid] || {};
      const hay = [l.action, l.targetType, l.targetId, l.meta, l.actorEmail, l.actorUid, l.actorRole, l.userAgent, l.cookieId, user.email || '', user.displayName || ''].join(' ').toLowerCase();
      if (hay.indexOf(q) < 0) return false;
    }
    return true;
  }
  function renderAuditLogs() {
    if (!isAdmin()) return '<div class="warn-box">' + esc(t('adm.action.denied')) + '</div>';
    const f = state.ui;
    const all = (state.logs || []).slice().sort((a, b) => (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0));
    const rows = all.filter((l) => auditMatchesRow(l, f));
    const counts = { all: all.length };
    all.forEach((l) => { const c = auditCategoryOf(l.action); counts[c] = (counts[c] || 0) + 1; });
    const actorUids = {};
    all.forEach((l) => { if (l.actorUid) actorUids[l.actorUid] = true; });
    Object.keys(state.users || {}).forEach((uid) => { actorUids[uid] = true; });
    const uids = Object.keys(actorUids).sort((a, b) => String((state.users[a] || {}).email || a).localeCompare(String((state.users[b] || {}).email || b)));
    let h = '<div class="hint-box">' + esc(t('adm.aud.hint')) + '</div>';
    h += '<div class="toolbar act-tabs" id="auditTypeTabs">' + AUDIT_CATS.map(([k, key]) =>
      '<button class="btn small' + (f.logPrefix === k ? ' primary' : '') + '" type="button" data-act="audit-prefix" data-prefix="' + k + '" data-acttab="' + k + '">' + esc(t(key)) + ' <span class="mono">' + (counts[k] || 0) + '</span></button>').join('') + '</div>';
    h += '<div class="toolbar act-filters">' +
      '<select id="auditActorFilter" aria-label="' + esc(t('adm.aud.filterActor')) + '"><option value="all">' + esc(t('adm.aud.allActors')) + '</option>' +
      '<option value="__anon__"' + (f.logActor === '__anon__' ? ' selected' : '') + '>' + esc(t('adm.aud.anon')) + '</option>' +
      uids.map((uid) => { const u = state.users[uid] || {}; const lbl = (u.email || uid) + ' · ' + (u.displayName || '') + ' · ' + roleOfUid(uid); return '<option value="' + escAttr(uid) + '"' + (f.logActor === uid ? ' selected' : '') + '>' + esc(lbl) + '</option>'; }).join('') + '</select>' +
      '<input type="search" id="auditSearch" placeholder="' + escAttr(t('adm.aud.search')) + '" value="' + escAttr(f.logQuery) + '">' +
      '<label class="act-date">' + esc(t('adm.aud.from')) + ' <input type="date" id="auditFrom" value="' + escAttr(f.logFrom) + '"></label>' +
      '<label class="act-date">' + esc(t('adm.aud.to')) + ' <input type="date" id="auditTo" value="' + escAttr(f.logTo) + '"></label>' +
      '<button class="btn small" type="button" data-act="audit-clear">' + esc(t('adm.aud.clear')) + '</button>' +
      '<button class="btn small" type="button" data-act="refresh-audit">' + esc(t('adm.aud.refresh')) + '</button>' +
      '</div>';
    h += '<div class="act-summary"><span id="auditCount" class="mono">' + esc(t('adm.aud.count', { n: rows.length, m: all.length })) + '</span>' +
      (!state.fsLoaded ? ' <span class="mono" id="auditLoading">' + esc(t('adm.aud.loading')) + '</span>' : '') + '</div>';
    h += '<div class="panel"><div class="tbl-wrap"><table class="tbl" id="auditTable"><thead><tr>' +
      '<th>' + esc(t('adm.aud.colTime')) + '</th><th>' + esc(t('adm.aud.colActor')) + '</th><th>' + esc(t('adm.aud.colAction')) + '</th><th>' + esc(t('adm.aud.colTarget')) + '</th><th>' + esc(t('adm.aud.colMeta')) + '</th><th>' + esc(t('adm.aud.colActions')) + '</th></tr></thead><tbody>';
    if (!rows.length) h += '<tr><td colspan="6"><div class="empty-state" id="auditEmpty">' + esc(t('adm.aud.empty')) + '</div></td></tr>';
    rows.slice(0, 300).forEach((l) => {
      const cat = auditCategoryOf(l.action);
      const actorTxt = l.actorEmail || l.actorUid || '—';
      const actorRole = String(l.actorRole || '');
      const actorCell = esc(actorTxt) + (actorRole ? ' <span class="badge ' + (actorRole === 'admin' ? 'admin' : actorRole === 'subadmin' ? 'subadmin' : 'user') + '">' + esc(actorRole) + '</span>' : '') +
        (l.actorUid ? '<div class="mono">' + esc(l.actorUid) + '</div>' : '');
      h += '<tr data-log-row data-log-id="' + escAttr(l.id || '') + '" data-log-action="' + escAttr(l.action || '') + '" data-log-cat="' + escAttr(cat) + '" data-log-actor="' + escAttr(l.actorUid || '') + '">' +
        '<td class="mono">' + esc(fmtDate(l.createdAt)) + '</td>' +
        '<td>' + actorCell + '</td>' +
        '<td><span class="badge ' + (cat === 'post' ? 'ok' : cat === 'user' ? 'pending' : cat === 'share' ? 'subadmin' : cat === 'activity' ? 'user' : '') + '">' + esc(auditCategoryLabel(cat)) + '</span> <span class="mono log-action">' + esc(l.action || '') + '</span></td>' +
        '<td class="mono">' + esc((l.targetType || '') + (l.targetId ? ':' + l.targetId : '')) + '</td>' +
        '<td><div class="act-snippet mono">' + esc(String(l.meta || '').slice(0, 220)) + '</div>' + (l.userAgent ? '<div class="act-ua mono">' + esc(String(l.userAgent).slice(0, 110)) + '</div>' : '') + '</td>' +
        '<td><span class="badge locked" data-immutable-log="' + escAttr(l.id || '') + '">' + esc(t('adm.aud.immutable')) + '</span></td></tr>';
    });
    h += '</tbody></table></div></div>';
    return h;
  }

  function trashBulkBarHtml(deletedPosts) {
    const n = Object.keys(state.ui.trashSel || {}).length;
    return '<div class="bulk-bar" id="trashBulkBar">' +
      '<span class="mono bulk-count" id="trashSelCount">' + esc(t('adm.sel.count', { n: n })) + '</span>' +
      '<button class="btn small" type="button" data-act="trash-sel-all">' + esc(t('adm.sel.all')) + '</button>' +
      '<button class="btn small" type="button" data-act="trash-sel-none">' + esc(t('adm.sel.none')) + '</button>' +
      '<button class="btn small green" type="button" data-act="trash-bulk-restore">' + esc(t('adm.trash.bulkRestore')) + '</button>' +
      '<label class="bulk-field">' + esc(t('adm.trash.bulkGrade')) + ' <select id="trashBulkGrade">' + gradeOptionsHtml(1, 10, state.ui.trashBulkGrade) + '</select></label>' +
      '<button class="btn small primary" type="button" data-act="trash-bulk-grade">' + esc(t('adm.bulk.apply')) + '</button>' +
      '<button class="btn small danger" type="button" data-act="trash-bulk-hard">' + esc(t('adm.trash.bulkHard')) + '</button>' +
      '<span class="mono bulk-hint">' + esc(t('adm.bulk.hint')) + '</span></div>';
  }
  function renderTrash() {
    if (!isAdmin()) return '<div class="warn-box">' + esc(t('adm.action.denied')) + '</div>';
    const deletedPosts = (state.posts || []).filter((p) => p.deleted);
    const deletedLinks = Object.keys(state.shareLinks || {}).map((id) => Object.assign({ id: id }, state.shareLinks[id] || {})).filter((l) => l.deleted);
    const sel = state.ui.trashSel || {};
    let h = trashBulkBarHtml(deletedPosts);
    h += '<div class="panel"><h2>' + esc(t('adm.trash.posts')) + '</h2><div class="tbl-wrap"><table class="tbl" id="trashPostsTable"><thead><tr>' +
      '<th class="sel-col"><input type="checkbox" id="trashSelAll" title="' + escAttr(t('adm.sel.all')) + '"></th>' +
      '<th>' + esc(t('adm.col.title')) + '</th><th>' + esc(t('adm.col.author')) + '</th><th>' + esc(t('adm.col.visibility')) + '</th><th>deletedAt</th><th>deletedBy</th><th>' + esc(t('adm.col.actions')) + '</th></tr></thead><tbody>';
    if (!deletedPosts.length) h += '<tr><td colspan="7"><div class="empty-state">' + esc(t('adm.noTrash')) + '</div></td></tr>';
    deletedPosts.forEach((p) => {
      const title = state.lang === 'ko' ? (p.title_ko || p.title_en || p.id) : (p.title_en || p.title_ko || p.id);
      h += '<tr data-trash-post="' + esc(p.id) + '"><td class="sel-col"><input type="checkbox" class="sel-cb" data-trash-sel-id="' + escAttr(p.id) + '"' + (sel[p.id] ? ' checked' : '') + ' aria-label="select ' + escAttr(p.id) + '"></td>' +
        '<td><b>' + esc(title) + '</b><div class="mono">' + esc(p.id) + '</div></td><td>' + esc(p.authorName || p.authorUid || '—') + '</td>' +
        '<td class="vis-cell"><span class="badge grade" data-vis-badge="' + postMinGrade(p) + '">' + esc(t('adm.posts.gradeBadge', { n: postMinGrade(p) })) + '</span></td>' +
        '<td class="mono">' + esc(fmtDate(p.deletedAt)) + '</td><td class="mono">' + esc(p.deletedBy || '') + '</td>' +
        '<td><div class="row-actions"><button class="btn small green" data-act="restore-post" data-id="' + esc(p.id) + '">' + esc(t('adm.restore')) + '</button>' +
        '<button class="btn small danger" data-act="hard-post" data-id="' + esc(p.id) + '">' + esc(t('adm.hardDelete')) + '</button></div></td></tr>';
    });
    h += '</tbody></table></div></div>';
    h += '<div class="panel"><h2>' + esc(t('adm.trash.links')) + '</h2><div class="tbl-wrap"><table class="tbl"><thead><tr><th>ID</th><th>' + esc(t('adm.shares.post')) + '</th><th>' + esc(t('adm.shares.creator')) + '</th><th>deletedAt</th><th>' + esc(t('adm.col.actions')) + '</th></tr></thead><tbody>';
    if (!deletedLinks.length) h += '<tr><td colspan="5"><div class="empty-state">' + esc(t('adm.noTrash')) + '</div></td></tr>';
    deletedLinks.forEach((l) => {
      h += '<tr data-trash-share="' + esc(l.id) + '"><td class="mono">' + esc(l.id) + '</td><td class="mono">' + esc(l.postId || '') + '</td><td>' + esc(userName(l.creatorUid)) + '</td><td class="mono">' + esc(fmtDate(l.deletedAt)) + '</td>' +
        '<td><div class="row-actions"><button class="btn small green" data-act="restore-share" data-id="' + esc(l.id) + '">' + esc(t('adm.restore')) + '</button>' +
        '<button class="btn small danger" data-act="hard-share" data-id="' + esc(l.id) + '">' + esc(t('adm.hardDelete')) + '</button></div></td></tr>';
    });
    h += '</tbody></table></div></div>';
    return h;
  }

  /* ── Categories & Shells (admin-managed taxonomy) ── */
  function renderTaxonomy() {
    if (!isAdmin()) return '<div class="warn-box">' + esc(t('adm.action.denied')) + '</div>';
    const draft = ensureTaxDraft();
    const err = state.ui.taxErrors;
    let h = '<div class="hint-box">' + esc(t('adm.tax.hint')) + (state.ui.taxDirty ? ' <span class="badge pending">' + esc(t('adm.tax.unsaved')) + '</span>' : '') + '</div>';
    h += '<div class="form-error" id="taxErrors"' + (err ? '' : ' hidden') + '>⚠ ' + esc(err || '') + '</div>';
    ['categories', 'shells'].forEach((kind) => {
      const list = draft[kind] || [];
      h += '<div class="panel" data-tax-panel="' + kind + '"><h2>' + esc(t('adm.tax.' + kind)) + ' <span class="mono">' + list.length + '</span></h2>';
      h += '<div class="tbl-wrap"><table class="tbl tax-tbl" id="taxTable_' + kind + '"><thead><tr><th>#</th><th>' + esc(t('adm.tax.id')) + '</th><th>' + esc(t('adm.tax.en')) + '</th><th>' + esc(t('adm.tax.ko')) + '</th><th>' + esc(t('adm.col.status')) + '</th><th>' + esc(t('adm.col.actions')) + '</th></tr></thead><tbody>';
      list.forEach((e, i) => {
        h += '<tr data-tax-row="' + kind + '" data-tax-id="' + escAttr(e.id) + '"' + (e.deleted ? ' class="tax-removed"' : '') + '>' +
          '<td class="mono">' + (i + 1) + '</td>' +
          '<td><b class="mono">' + esc(e.id) + '</b>' + (e.builtin ? ' <span class="badge">' + esc(t('adm.tax.builtin')) + '</span>' : '') + '</td>' +
          '<td><input type="text" maxlength="60" data-tax-field="en" data-tax-kind="' + kind + '" data-tax-idx="' + i + '" value="' + escAttr(e.en) + '"></td>' +
          '<td><input type="text" maxlength="60" data-tax-field="ko" data-tax-kind="' + kind + '" data-tax-idx="' + i + '" value="' + escAttr(e.ko) + '"></td>' +
          '<td>' + (e.deleted ? '<span class="badge deleted">' + esc(t('adm.tax.removed')) + '</span>' : '<span class="badge approved">active</span>') + '</td>' +
          '<td><div class="row-actions">' +
          '<button class="btn small" type="button" data-act="tax-up" data-tax-kind="' + kind + '" data-idx="' + i + '" title="' + esc(t('adm.tax.up')) + '">↑</button>' +
          '<button class="btn small" type="button" data-act="tax-down" data-tax-kind="' + kind + '" data-idx="' + i + '" title="' + esc(t('adm.tax.down')) + '">↓</button>' +
          (e.deleted
            ? '<button class="btn small green" type="button" data-act="tax-restore" data-tax-kind="' + kind + '" data-idx="' + i + '">' + esc(t('adm.tax.restore')) + '</button>'
            : '<button class="btn small danger" type="button" data-act="tax-remove" data-tax-kind="' + kind + '" data-idx="' + i + '">' + esc(t('adm.tax.softRemove')) + '</button>') +
          '</div></td></tr>';
      });
      h += '</tbody></table></div>';
      h += '<div class="tax-add"><input type="text" id="taxNewId_' + kind + '" maxlength="30" placeholder="' + esc(t('adm.tax.newId')) + '">' +
        '<input type="text" id="taxNewEn_' + kind + '" maxlength="60" placeholder="' + esc(t('adm.tax.en')) + '">' +
        '<input type="text" id="taxNewKo_' + kind + '" maxlength="60" placeholder="' + esc(t('adm.tax.ko')) + '">' +
        '<button class="btn small" type="button" data-act="tax-add" data-tax-kind="' + kind + '">' + esc(t('adm.tax.add')) + '</button></div>';
      h += '</div>';
    });
    h += '<div class="toolbar"><button class="btn primary" type="button" id="taxSaveBtn" data-act="tax-save">' + esc(t('adm.tax.save')) + '</button></div>';
    return h;
  }
  function taxMove(kind, idx, delta) {
    const list = (ensureTaxDraft()[kind] || []); const j = idx + delta;
    if (j < 0 || j >= list.length) return;
    const tmp = list[idx]; list[idx] = list[j]; list[j] = tmp;
    state.ui.taxDirty = true; state.ui.taxErrors = ''; renderSection();
  }
  function taxAdd(kind) {
    const draft = ensureTaxDraft();
    const id = String(($('#taxNewId_' + kind) || {}).value || '').trim().toLowerCase();
    const en = String(($('#taxNewEn_' + kind) || {}).value || '').trim();
    const ko = String(($('#taxNewKo_' + kind) || {}).value || '').trim();
    state.ui.taxErrors = '';
    if (!/^[a-z0-9][a-z0-9_-]{0,29}$/.test(id)) { state.ui.taxErrors = t('adm.tax.errId'); renderSection(); return; }
    if ((draft[kind] || []).some((e) => e.id === id)) { state.ui.taxErrors = t('adm.tax.errDup', { id: id }); renderSection(); return; }
    if (!en || en.length > 60 || !ko || ko.length > 60) { state.ui.taxErrors = t('adm.tax.errLabel'); renderSection(); return; }
    draft[kind].push({ id: id, en: en, ko: ko, deleted: false, builtin: false, saved: false, order: draft[kind].length });
    state.ui.taxDirty = true;
    renderSection();
  }
  function taxValidateDraft(draft) {
    const errs = [];
    ['categories', 'shells'].forEach((kind) => {
      const seen = {};
      (draft[kind] || []).forEach((e) => {
        if (!/^[a-z0-9][a-z0-9_-]{0,29}$/.test(e.id)) errs.push(t('adm.tax.errId') + ' (' + e.id + ')');
        if (seen[e.id]) errs.push(t('adm.tax.errDup', { id: e.id })); seen[e.id] = 1;
        const en = String(e.en || '').trim(); const ko = String(e.ko || '').trim();
        if (!en || en.length > 60 || !ko || ko.length > 60) errs.push(t('adm.tax.errLabel') + ' (' + e.id + ')');
      });
    });
    return errs;
  }
  async function saveTaxonomy() {
    if (!isAdmin()) { toast(t('adm.action.denied'), 'red'); return; }
    const draft = ensureTaxDraft();
    const errs = taxValidateDraft(draft);
    if (errs.length) { state.ui.taxErrors = t('adm.tax.errNone') + ' ' + errs.slice(0, 4).join(' · '); renderSection(); return; }
    const now = Date.now();
    const authorUid = state.user.uid;
    let saved = 0, failed = 0;
    const counts = {};
    for (let k = 0; k < 2; k++) {
      const kind = k === 0 ? 'categories' : 'shells';
      const list = draft[kind] || [];
      counts[kind] = list.length;
      const col = fdb.collection('taxonomy').doc('main').collection(kind);
      for (let i = 0; i < list.length; i++) {
        const e = list[i];
        const doc = { en: String(e.en || '').trim().slice(0, 60), ko: String(e.ko || '').trim().slice(0, 60), order: i, deleted: !!e.deleted, updatedAt: now + i, updatedBy: authorUid };
        try { await col.doc(e.id).set(doc); saved++; e.saved = true; }
        catch (err) { failed++; console.warn('[WM Admin] taxonomy save failed for ' + kind + '/' + e.id, err); }
      }
    }
    logAction('admin.taxonomy_update', 'taxonomy', 'main', { categories: counts.categories, shells: counts.shells, written: saved, failed: failed });
    state.ui.taxErrors = '';
    state.ui.taxDirty = false;
    state.ui.taxDraft = null;
    renderSection();
    toast(t('adm.tax.saved', { n: saved }), failed ? 'red' : 'green');
  }

  function renderSeed() {
    if (!isAdmin()) return '<div class="warn-box">' + esc(t('adm.action.denied')) + '</div>';
    if ((state.seedTotal === null || state.seedTotal === undefined) && !state.seedTotalLoading) {
      state.seedTotalLoading = true;
      loadSeedPosts().then((ps) => {
        state.seedTotal = ps.length;
        const el = $('#admSeedCount');
        if (el) el.textContent = t('adm.seed.text', { n: state.seedTotal });
      }).catch(() => {}).then(() => { state.seedTotalLoading = false; });
    }
    const seedN = (state.seedTotal === null || state.seedTotal === undefined) ? '…' : state.seedTotal;
    let h = '<div class="panel"><h2>' + esc(t('adm.seed.title')) + '</h2><p class="panel-hint" id="admSeedCount">' + esc(t('adm.seed.text', { n: seedN })) + '</p><p class="panel-hint">' + esc(t('adm.seed.authorNote')) + '</p>' +
      '<div class="checks" style="margin-bottom:12px"><label class="check-pill"><input type="checkbox" id="seedOverwrite"> ' + esc(t('adm.seed.overwrite')) + '</label></div>' +
      '<button class="btn primary" type="button" data-act="seed">' + esc(t('adm.seed.button')) + '</button></div>';
    h += '<div class="panel"><h2>' + esc(t('adm.seed.customTitle')) + '</h2><p class="panel-hint">' + esc(t('adm.seed.customText')) + '</p>' +
      '<button class="btn primary" type="button" data-act="seed-custom-open">' + esc(t('adm.seed.customButton')) + '</button></div>';
    h += '<div class="panel"><h2>' + esc(t('adm.export.title')) + '</h2><p class="panel-hint">' + esc(t('adm.export.text')) + '</p><div class="tbl-wrap"><table class="tbl"><thead><tr><th>Data</th><th>JSON</th><th>CSV</th></tr></thead><tbody>';
    ['posts', 'users', 'logs', 'activity'].forEach((kind) => {
      h += '<tr><td><b>' + esc(t('adm.export.' + kind)) + '</b></td>' +
        '<td><button class="btn small" data-act="export" data-kind="' + kind + '" data-format="json">JSON</button></td>' +
        '<td><button class="btn small" data-act="export" data-kind="' + kind + '" data-format="csv">CSV</button></td></tr>';
    });
    h += '</tbody></table></div></div>';
    return h;
  }

  /* ── bind section inputs ── */
  function bindSection() {
    const us = $('#admUserSearch');
    if (us) us.addEventListener('input', () => { state.ui.userQuery = us.value; state.ui.userSel = {}; renderSection(); const el = $('#admUserSearch'); if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); } });
    const ps = $('#admPostSearch');
    if (ps) ps.addEventListener('input', () => { state.ui.postQuery = ps.value; state.ui.postSel = {}; renderSection(); const el = $('#admPostSearch'); if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); } });
    const ls = $('#admLogSearch');
    if (ls) ls.addEventListener('input', () => { state.ui.logQuery = ls.value; renderSection(); const el = $('#admLogSearch'); if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); } });
    const sel = $('#permUserSelect');
    if (sel) sel.addEventListener('change', () => { state.ui.permUid = sel.value; renderSection(); });
    const actUser = $('#actUserFilter');
    if (actUser) actUser.addEventListener('change', () => { state.ui.actUser = actUser.value || 'all'; state.ui.actSel = {}; renderSection(); });
    const actSearch = $('#actSearch');
    if (actSearch) actSearch.addEventListener('input', () => {
      state.ui.actQuery = actSearch.value; state.ui.actSel = {}; renderSection();
      const el = $('#actSearch'); if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); }
    });
    const actFrom = $('#actFrom');
    if (actFrom) actFrom.addEventListener('change', () => { state.ui.actFrom = actFrom.value || ''; state.ui.actSel = {}; renderSection(); });
    const actTo = $('#actTo');
    if (actTo) actTo.addEventListener('change', () => { state.ui.actTo = actTo.value || ''; state.ui.actSel = {}; renderSection(); });
    const actDel = $('#actShowDeleted');
    if (actDel) actDel.addEventListener('change', () => { state.ui.actShowDeleted = !!actDel.checked; state.ui.actSel = {}; renderSection(); });
    const audActor = $('#auditActorFilter');
    if (audActor) audActor.addEventListener('change', () => { state.ui.logActor = audActor.value || 'all'; renderSection(); });
    const audSearch = $('#auditSearch');
    if (audSearch) audSearch.addEventListener('input', () => {
      state.ui.logQuery = audSearch.value; renderSection();
      const el = $('#auditSearch'); if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); }
    });
    const audFrom = $('#auditFrom');
    if (audFrom) audFrom.addEventListener('change', () => { state.ui.logFrom = audFrom.value || ''; renderSection(); });
    const audTo = $('#auditTo');
    if (audTo) audTo.addEventListener('change', () => { state.ui.logTo = audTo.value || ''; renderSection(); });
  }

  /* ── inline cell / taxonomy input handlers (no re-render, keeps focus) ── */
  function onContentInput(e) {
    const el = e.target;
    if (!el || !el.getAttribute) return;
    if (el.id === 'domainHostInput' || el.id === 'domainPolicyInput' || el.id === 'domainScopeInput' || el.id === 'domainNoteInput') {
      updateDomainFormPreview();
      if (el.id === 'domainHostInput') { const de = $('#domainError'); if (de) de.hidden = true; }
      return;
    }
    if (el.id === 'domainTestInput') { renderDomainTester(); return; }
    if (el.id === 'domainSearch') {
      state.ui.domainQuery = el.value;
      renderSection();
      const s2 = $('#domainSearch');
      if (s2) { s2.focus(); try { s2.setSelectionRange(s2.value.length, s2.value.length); } catch (err) {} }
      return;
    }
    const xcol = el.getAttribute('data-xcol');
    if (xcol && el.getAttribute('data-xuid')) {
      if (el.type === 'checkbox' || el.tagName === 'SELECT' || el.type === 'datetime-local') return;
      setExcelEdit(el.getAttribute('data-xuid'), xcol, el.value);
      refreshExcelChrome();
      return;
    }
    const tf = el.getAttribute('data-tax-field');
    if (tf) {
      const kind = el.getAttribute('data-tax-kind'); const idx = Number(el.getAttribute('data-tax-idx'));
      const draft = ensureTaxDraft(); const row = (draft[kind] || [])[idx]; if (!row) return;
      row[tf] = el.value; state.ui.taxDirty = true; state.ui.taxErrors = '';
      const warn = $('#taxErrors'); if (warn) warn.hidden = true;
      return;
    }
    const gf = el.getAttribute('data-grade-field');
    if (gf) {
      const n = Number(el.getAttribute('data-grade-n'));
      const row = gradeDraftList().find((x) => x.n === n);
      if (!row) return;
      row[gf] = el.value;
      state.ui.gradeDirty = true; state.ui.gradeError = '';
      const warn = $('#gradeNamesError'); if (warn) warn.hidden = true;
      const ub = $('#gradeUnsaved'); if (ub) ub.hidden = false;
      return;
    }
    const of = el.getAttribute('data-opt-field');
    if (of) {
      if (el.tagName === 'SELECT') return; // selects are handled on change (re-render enables/disables fields)
      if (of === 'forceCustom.initial' || of === 'forceCustom.page') {
        // "All tabs (default)" also moves every per-tab value that was still equal to the old default
        const d0 = optDraft();
        const key = of === 'forceCustom.initial' ? 'initial' : 'page';
        const prev = String(d0.forceCustom[key]);
        setOptDraftPath(of, el.value);
        OPT_TABS.forEach((tk) => {
          const cur = (d0.forceCustom.tabs && d0.forceCustom.tabs[tk]) ? String(d0.forceCustom.tabs[tk][key]) : '';
          if (cur === prev && d0.forceCustom.tabs && d0.forceCustom.tabs[tk]) d0.forceCustom.tabs[tk][key] = el.value;
          const inp = document.getElementById('optForceCustomTab-' + tk + '-' + key);
          if (inp) inp.value = d0.forceCustom.tabs[tk][key];
        });
      } else {
        setOptDraftPath(of, el.value);
      }
      state.ui.optDirty = true; state.ui.optError = '';
      const oe = $('#optError'); if (oe) { oe.hidden = true; oe.textContent = ''; }
      const ou = $('#optUnsaved'); if (ou) ou.hidden = false;
    }
  }
  function onContentChange(e) {
    const el = e.target;
    if (!el || !el.getAttribute) return;
    const optSel = el.getAttribute('data-opt-field');
    if (optSel && el.tagName === 'SELECT') {
      setOptDraftPath(optSel, el.value);
      state.ui.optDirty = true; state.ui.optError = '';
      renderSection();
      return;
    }
    if (el.id === 'domainHostInput' || el.id === 'domainPolicyInput' || el.id === 'domainScopeInput' || el.id === 'domainNoteInput') { updateDomainFormPreview(); return; }
    const dScopeId = el.getAttribute('data-domain-scope-id');
    if (dScopeId) { changeDomainScope(dScopeId, el.value); return; }
    const xcol = el.getAttribute('data-xcol');
    if (xcol && el.getAttribute('data-xuid')) {
      const val = el.type === 'checkbox' ? !!el.checked : el.value;
      setExcelEdit(el.getAttribute('data-xuid'), xcol, val);
      refreshExcelChrome();
    }
    // ── grade system + bulk selection controls ──
    const uSel = el.getAttribute('data-user-sel-uid');
    if (uSel !== null && el.type === 'checkbox') {
      if (el.checked) state.ui.userSel[uSel] = true; else delete state.ui.userSel[uSel];
      updateSelCounter('user', state.ui.userSel); return;
    }
    if (el.id === 'userSelAll') {
      state.ui.userSel = {};
      if (el.checked) filteredUsers().forEach((u) => { if (u.role === 'user') state.ui.userSel[u.uid] = true; });
      document.querySelectorAll('#usersTable [data-user-sel-uid]').forEach((cb) => { cb.checked = !!el.checked; });
      updateSelCounter('user', state.ui.userSel); return;
    }
    const pSel = el.getAttribute('data-post-sel-id');
    if (pSel !== null && el.type === 'checkbox') {
      if (el.checked) state.ui.postSel[pSel] = true; else delete state.ui.postSel[pSel];
      updateSelCounter('post', state.ui.postSel); return;
    }
    if (el.id === 'postSelAll') {
      state.ui.postSel = {};
      if (el.checked) filteredPosts().forEach((p) => { state.ui.postSel[p.id] = true; });
      document.querySelectorAll('#postsTable [data-post-sel-id]').forEach((cb) => { cb.checked = !!el.checked; });
      updateSelCounter('post', state.ui.postSel); return;
    }
    const tSel = el.getAttribute('data-trash-sel-id');
    if (tSel !== null && el.type === 'checkbox') {
      if (el.checked) state.ui.trashSel[tSel] = true; else delete state.ui.trashSel[tSel];
      updateSelCounter('trash', state.ui.trashSel); return;
    }
    if (el.id === 'trashSelAll') {
      state.ui.trashSel = {};
      if (el.checked) (state.posts || []).filter((p) => p.deleted).forEach((p) => { state.ui.trashSel[p.id] = true; });
      document.querySelectorAll('#trashPostsTable [data-trash-sel-id]').forEach((cb) => { cb.checked = !!el.checked; });
      updateSelCounter('trash', state.ui.trashSel); return;
    }
    const aKey = el.getAttribute('data-act-sel-key');
    if (aKey !== null && el.type === 'checkbox') {
      if (el.checked) state.ui.actSel[aKey] = true; else delete state.ui.actSel[aKey];
      updateSelCounter('act', state.ui.actSel); return;
    }
    if (el.id === 'actSelAll') {
      const boxes = Array.prototype.slice.call(document.querySelectorAll('#activityTable [data-act-sel-key]'));
      state.ui.actSel = {};
      if (el.checked) boxes.forEach((cb) => { state.ui.actSel[cb.getAttribute('data-act-sel-key')] = true; });
      boxes.forEach((cb) => { cb.checked = !!el.checked; });
      updateSelCounter('act', state.ui.actSel); return;
    }
    const gradeUid = el.getAttribute('data-grade-uid');
    if (gradeUid) { setUserGrade(gradeUid, Number(el.value)); return; }
    const postGid = el.getAttribute('data-post-grade-id');
    if (postGid) { setPostGrade(postGid, Number(el.value)); return; }
    if (el.id === 'userBulkGrade') { const v = Number(el.value); state.ui.userBulkGrade = (Number.isInteger(v) && v >= 1 && v <= 8) ? v : 1; return; }
    if (el.id === 'postBulkGrade') { const v = Number(el.value); state.ui.postBulkGrade = (Number.isInteger(v) && v >= 1 && v <= 10) ? v : 1; return; }
    if (el.id === 'trashBulkGrade') { const v = Number(el.value); state.ui.trashBulkGrade = (Number.isInteger(v) && v >= 1 && v <= 10) ? v : 1; return; }
  }
  function onExcelKeydown(e) {
    const el = e.target;
    if (!el || !el.getAttribute || e.key !== 'Enter') return;
    const xcol = el.getAttribute('data-xcol'); const uid = el.getAttribute('data-xuid');
    if (!xcol || !uid || el.tagName === 'SELECT') return;
    e.preventDefault();
    const same = $$('#adminContent [data-xcol="' + xcol + '"]');
    const i = same.indexOf(el);
    if (i >= 0 && i + 1 < same.length) { same[i + 1].focus(); try { if (same[i + 1].select) same[i + 1].select(); } catch (err) {} }
  }
  function onModalClick(e) {
    if (e.target.closest('[data-close]')) { closeModal(); return; }
    const btn = e.target.closest('[data-act]');
    if (btn) {
      const act = btn.getAttribute('data-act');
      if (act === 'seed-sel-all') { $$('#seedPickList .seed-pick-row').forEach((row) => { if (!row.hidden) { const cb = $('.seed-pick-cb', row); if (cb) cb.checked = true; } }); updateSeedSelCount(); return; }
      if (act === 'seed-sel-none') { $$('#seedPickList .seed-pick-cb').forEach((el) => { el.checked = false; }); updateSeedSelCount(); return; }
    }
    if (e.target.closest('#seedCustomRun')) { runCustomSeed(); return; }
    if (e.target.closest('#excelPasteApplyBtn')) { applyExcelPaste(); return; }
  }
  function onModalChange(e) {
    const el = e.target;
    if (el && el.classList && el.classList.contains('seed-pick-cb')) updateSeedSelCount();
  }
  function onModalInput(e) {
    const el = e.target;
    if (el && el.id === 'seedPickSearch') filterSeedPicker(el.value);
  }

  /* ── delegated click handler for adminContent ── */
  function onContentClick(e) {
    if (e.target.closest('[data-close]')) { closeModal(); return; }
    const btn = e.target.closest('[data-act]');
    if (!btn) return;
    const act = btn.getAttribute('data-act');
    const id = btn.getAttribute('data-id');
    const uid = btn.getAttribute('data-uid');
    if (act === 'user-filter') { state.ui.userFilter = btn.getAttribute('data-filter'); state.ui.userSel = {}; renderSection(); }
    else if (act === 'users-view') { state.ui.usersView = btn.getAttribute('data-view') === 'excel' ? 'excel' : 'list'; state.ui.userSel = {}; renderSection(); }
    else if (act === 'user-sel-all') { state.ui.userSel = {}; filteredUsers().forEach((u) => { if (u.role === 'user') state.ui.userSel[u.uid] = true; }); renderSection(); }
    else if (act === 'user-sel-none') { state.ui.userSel = {}; renderSection(); }
    else if (act === 'user-bulk-grade') bulkUserGrade();
    else if (act === 'user-bulk-approve') bulkUserStatus('approved');
    else if (act === 'user-bulk-reject') bulkUserStatus('rejected');
    else if (act === 'user-bulk-pending') bulkUserStatus('pending');
    else if (act === 'self-approve') selfApproveAdmin();
    else if (act === 'approve') setUserStatus(uid, 'approved');
    else if (act === 'pending') setUserStatus(uid, 'pending');
    else if (act === 'reject') setUserStatus(uid, 'rejected');
    else if (act === 'open-permissions') openPermissionsFor(uid);
    else if (act === 'save-perm') saveRestrictions(uid);
    else if (act === 'excel-save') excelSave();
    else if (act === 'excel-discard') { state.ui.excelEdits = {}; state.ui.excelErrors = []; renderSection(); }
    else if (act === 'excel-export') excelExportCsv();
    else if (act === 'excel-paste') openExcelPasteModal();
    else if (act === 'post-filter') { state.ui.postFilter = btn.getAttribute('data-filter'); state.ui.postSel = {}; renderSection(); }
    else if (act === 'post-sel-all') { state.ui.postSel = {}; filteredPosts().forEach((p) => { state.ui.postSel[p.id] = true; }); renderSection(); }
    else if (act === 'post-sel-none') { state.ui.postSel = {}; renderSection(); }
    else if (act === 'post-bulk-grade') bulkPostGrade();
    else if (act === 'post-bulk-soft') bulkPostSoft();
    else if (act === 'post-backfill') backfillMinGrade();
    else if (act === 'trash-sel-all') { state.ui.trashSel = {}; (state.posts || []).filter((p) => p.deleted).forEach((p) => { state.ui.trashSel[p.id] = true; }); renderSection(); }
    else if (act === 'trash-sel-none') { state.ui.trashSel = {}; renderSection(); }
    else if (act === 'trash-bulk-restore') bulkTrashRestore();
    else if (act === 'trash-bulk-grade') bulkTrashGrade();
    else if (act === 'trash-bulk-hard') bulkTrashHard();
    else if (act === 'act-sel-all') { const keys = Array.prototype.slice.call(document.querySelectorAll('#activityTable [data-act-sel-key]')).map((x) => x.getAttribute('data-act-sel-key')); state.ui.actSel = {}; keys.forEach((k) => { state.ui.actSel[k] = true; }); renderSection(); }
    else if (act === 'act-sel-none') { state.ui.actSel = {}; renderSection(); }
    else if (act === 'act-bulk-soft') bulkActivitySoft();
    else if (act === 'act-bulk-restore') bulkActivityRestore();
    else if (act === 'act-bulk-hard') bulkActivityHard();
    else if (act === 'grade-names-save') saveGradeNames();
    else if (act === 'soft-post') softDeletePost(id);
    else if (act === 'restore-post') restorePost(id);
    else if (act === 'soft-share') shareLinkSoftDelete(id, false);
    else if (act === 'restore-share') shareLinkSoftDelete(id, true);
    else if (act === 'copy-share') copyToClipboard(shareLinkUrl(id)).then(() => toast(t('adm.linkCopied'), 'green'));
    else if (act === 'save-sharelimit') saveDailyLimit();
    else if (act === 'save-site-control') saveSiteControl();
    else if (act === 'hard-post') openReauthModal('post', id);
    else if (act === 'hard-share') openReauthModal('share', id);
    else if (act === 'refresh-fs') { state.fsLoaded = false; loadFirestore(); if (isAdmin()) scheduleQuotaRefresh(); }
    else if (act === 'log-prefix') { state.ui.logPrefix = btn.getAttribute('data-prefix'); renderSection(); }
    else if (act === 'audit-prefix') { state.ui.logPrefix = btn.getAttribute('data-prefix') || 'all'; renderSection(); }
    else if (act === 'audit-clear') { state.ui.logPrefix = 'all'; state.ui.logActor = 'all'; state.ui.logQuery = ''; state.ui.logFrom = ''; state.ui.logTo = ''; renderSection(); }
    else if (act === 'refresh-audit') { refreshLogs(true); }
    else if (act === 'seed') seedOfficialPosts({ overwrite: !!($('#seedOverwrite') || {}).checked });
    else if (act === 'seed-custom-open') openSeedPicker();
    else if (act === 'export') exportData(btn.getAttribute('data-kind'), btn.getAttribute('data-format'));
    else if (act === 'tax-up') taxMove(btn.getAttribute('data-tax-kind'), Number(btn.getAttribute('data-idx')), -1);
    else if (act === 'tax-down') taxMove(btn.getAttribute('data-tax-kind'), Number(btn.getAttribute('data-idx')), 1);
    else if (act === 'tax-remove') { const d = (ensureTaxDraft()[btn.getAttribute('data-tax-kind')] || [])[Number(btn.getAttribute('data-idx'))]; if (d) { d.deleted = true; state.ui.taxDirty = true; state.ui.taxErrors = ''; renderSection(); } }
    else if (act === 'tax-restore') { const d = (ensureTaxDraft()[btn.getAttribute('data-tax-kind')] || [])[Number(btn.getAttribute('data-idx'))]; if (d) { d.deleted = false; state.ui.taxDirty = true; state.ui.taxErrors = ''; renderSection(); } }
    else if (act === 'tax-add') taxAdd(btn.getAttribute('data-tax-kind'));
    else if (act === 'tax-save') saveTaxonomy();
    else if (act === 'act-type') { state.ui.actType = btn.getAttribute('data-type') || 'all'; state.ui.actSel = {}; renderSection(); }
    else if (act === 'act-clear') { state.ui.actType = 'all'; state.ui.actUser = 'all'; state.ui.actQuery = ''; state.ui.actFrom = ''; state.ui.actTo = ''; state.ui.actShowDeleted = false; state.ui.actSel = {}; renderSection(); }
    else if (act === 'refresh-activity') { state.activityData = { codes: [], views: [], visits: [], redirects: [], loaded: false }; refreshLogs(); loadAllActivity(); }
    else if (act === 'act-soft') softDeleteActivity(btn.getAttribute('data-kind'), btn.getAttribute('data-uid'), btn.getAttribute('data-id'));
    else if (act === 'act-restore') restoreActivity(btn.getAttribute('data-kind'), btn.getAttribute('data-uid'), btn.getAttribute('data-id'));
    else if (act === 'act-hard') openActivityHardDelete(btn.getAttribute('data-kind'), btn.getAttribute('data-uid'), btn.getAttribute('data-id'));
    else if (act === 'domain-add') addDomainRule();
    else if (act === 'domain-toggle-policy') toggleDomainPolicy(id);
    else if (act === 'domain-soft') softDeleteDomain(id);
    else if (act === 'domain-restore') restoreDomain(id);
    else if (act === 'domain-hard') openReauthModal('domain', id);
    else if (act === 'domain-policy-filter') { state.ui.domainPolicyFilter = btn.getAttribute('data-policy') || 'all'; renderSection(); }
    else if (act === 'domain-scope-filter') { state.ui.domainScopeFilter = btn.getAttribute('data-scope') || 'all'; renderSection(); }
    else if (act === 'domain-status-filter') { state.ui.domainStatusFilter = btn.getAttribute('data-status') || 'live'; renderSection(); }
    else if (act === 'domain-clear') { state.ui.domainPolicyFilter = 'all'; state.ui.domainScopeFilter = 'all'; state.ui.domainStatusFilter = 'live'; state.ui.domainQuery = ''; renderSection(); }
    else if (act === 'opt-save') adminOptAction('save');
    else if (act === 'opt-reset') adminOptAction('reset');
    else if (act === 'opt-discard') { state.ui.optDraft = null; state.ui.optDirty = false; state.ui.optError = ''; renderSection(); }
    else if (act === 'opt-force-apply') adminOptAction('force-start');
    else if (act === 'opt-force-stop') adminOptAction('force-stop');
  }

  /* ── boot ── */
  function boot() {
    const langCookie = getCookie('wm_lang');
    state.lang = langCookie === 'ko' ? 'ko' : 'en';
    if (!state.cookieId) { state.cookieId = getCookie('jjy_vid') || ('vid_admin_' + Math.random().toString(36).slice(2, 14)); setCookie('jjy_vid', state.cookieId, 31536000 * 5); }
    applyStatic();
    showGate('adminAuth');

    const form = $('#admSigninForm');
    if (form) form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const email = (($('#admEmail') || {}).value || '').trim();
      const pw = ($('#admPassword') || {}).value || '';
      const errEl = $('#admSigninError');
      if (errEl) errEl.hidden = true;
      if (!email || !pw) { if (errEl) { errEl.textContent = t('adm.signinSub'); errEl.hidden = false; } return; }
      try {
        await auth.signInWithEmailAndPassword(email, pw);
      } catch (err) {
        if (errEl) { errEl.textContent = (err && err.code === 'auth/invalid-credential') ? 'Wrong email or password.' : String((err && err.code) || 'Sign-in failed.'); errEl.hidden = false; }
      }
    });
    const so = $('#admSignOut');
    if (so) so.addEventListener('click', () => { auth.signOut(); });
    const dso = $('#admDeniedSignOut');
    if (dso) dso.addEventListener('click', () => { auth.signOut(); });
    const lg1 = $('#admLangBtn'); if (lg1) lg1.addEventListener('click', toggleLang);
    const lg2 = $('#admLangBtnGate'); if (lg2) lg2.addEventListener('click', toggleLang);
    const nav = $('#sideNav');
    if (nav) nav.addEventListener('click', (e) => {
      const b = e.target.closest('.side-item'); if (!b) return;
      const nextSec = b.getAttribute('data-sec');
      if (nextSec !== state.section) clearAllSelections();
      state.section = nextSec;
      setHash(state.section);
      renderSection();
    });
    const content = $('#adminContent');
    if (content) {
      content.addEventListener('click', onContentClick);
      content.addEventListener('input', onContentInput);
      content.addEventListener('change', onContentChange);
      content.addEventListener('keydown', onExcelKeydown);
    }
    const modalRoot = $('#modalRoot');
    if (modalRoot) { modalRoot.addEventListener('click', onModalClick); modalRoot.addEventListener('change', onModalChange); modalRoot.addEventListener('input', onModalInput); }
    window.addEventListener('hashchange', applyHash);
    const refresh = $('#admRefreshBtn');
    if (refresh) refresh.addEventListener('click', () => { state.fsLoaded = false; loadFirestore(); if (isAdmin()) scheduleQuotaRefresh(); });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeModal(); });

    auth.onAuthStateChanged(handleAuth);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();

  window.WMAdmin = { state: state, t: t, gradeOf: gradeOf, userGrade: userGrade, gradeNameOf: gradeNameOf, postMinGrade: postMinGrade };
})();

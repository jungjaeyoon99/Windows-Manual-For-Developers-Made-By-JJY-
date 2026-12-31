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
      'adm.nav.shares': 'Share Links & Quota', 'adm.nav.sitecontrol': 'Site Control', 'adm.nav.logs': 'Activity & Audit Logs', 'adm.nav.trash': 'Trash & Hard Delete', 'adm.nav.seed': 'Seed & Export',
      'adm.stat.totalPosts': 'Total posts', 'adm.stat.livePosts': 'Live posts', 'adm.stat.totalUsers': 'Total users', 'adm.stat.pending': 'Pending approvals',
      'adm.stat.approved': 'Approved users', 'adm.stat.shareLinks': 'Share links', 'adm.stat.clicks': 'Share clicks', 'adm.stat.logs': 'Audit logs',
      'adm.recentLogs': 'Recent audit logs', 'adm.siteStatus': 'Site status', 'adm.readOnly': 'Read-Only', 'adm.lockdown': 'Lockdown', 'adm.autoApprove': 'Auto-approve signups', 'adm.dailyLimit': 'Daily share limit', 'adm.on': 'ON', 'adm.off': 'OFF',
      'adm.searchUsers': 'Search users by email or name…', 'adm.searchPosts': 'Search posts…', 'adm.searchLogs': 'Search logs…',
      'adm.filter.all': 'All', 'adm.filter.pending': 'Pending', 'adm.filter.approved': 'Approved', 'adm.filter.rejected': 'Rejected', 'adm.filter.live': 'Live', 'adm.filter.deleted': 'Deleted',
      'adm.col.user': 'User', 'adm.col.role': 'Role', 'adm.col.status': 'Status', 'adm.col.created': 'Created', 'adm.col.actions': 'Actions', 'adm.col.title': 'Title', 'adm.col.author': 'Author', 'adm.col.shell': 'Shell', 'adm.col.updated': 'Updated',
      'adm.approve': 'Approve', 'adm.reject': 'Reject', 'adm.view': 'View', 'adm.softDelete': 'Soft delete', 'adm.restore': 'Restore', 'adm.hardDelete': 'Hard delete', 'adm.copyLink': 'Copy link', 'adm.copy': 'Copy',
      'adm.email': 'Email',
      'adm.noUsers': 'No users match.', 'adm.noPosts': 'No posts yet.', 'adm.noLogs': 'No logs yet.', 'adm.noLinks': 'No share links yet.', 'adm.noTrash': 'Trash is empty.',
      'adm.subadminNote': 'Sub-admin accounts cannot modify admin or sub-admin accounts.',
      'adm.perm.selectUser': 'Select user', 'adm.perm.roleNote': 'Roles are managed in Firebase Console only (Firestore roles/{uid} — only admin / subadmin entries exist; everyone else is a regular user). Clients can never write roles.',
      'adm.perm.canCreate': 'Can create posts', 'adm.perm.canShare': 'Can share links', 'adm.perm.canEditOwn': 'Can edit own posts', 'adm.perm.banned': 'Banned', 'adm.perm.timeout': 'Timeout until',
      'adm.perm.save': 'Save restrictions', 'adm.perm.saved': 'Restrictions saved.', 'adm.perm.blocked': 'You cannot modify this account.',
      'adm.shares.limitTitle': 'Daily share limit', 'adm.shares.limitHint': 'Maximum number of share links each user can create per day (0–100). Admin only.',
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
      'adm.seed.title': 'Seed official posts', 'adm.seed.text': 'Loads seed/initial-posts.json and writes the 16 official posts into Cloud Firestore. Existing posts are skipped unless Overwrite is checked.',
      'adm.seed.overwrite': 'Overwrite existing posts', 'adm.seed.button': '🌱 Seed Official Posts', 'adm.seed.done': 'Seeded {written} posts, skipped {skipped}.', 'adm.seed.failed': 'Seed failed.',
      'adm.export.title': 'Export data', 'adm.export.text': 'Download posts, users, logs, and activity as JSON or CSV.',
      'adm.export.posts': 'Posts', 'adm.export.users': 'Users', 'adm.export.logs': 'Audit logs', 'adm.export.activity': 'Activity',
      'adm.action.denied': 'You do not have permission for this action.', 'adm.action.failed': 'Action failed. Please try again.', 'adm.action.done': 'Done.',
      'adm.userApproved': 'User approved.', 'adm.userRejected': 'User rejected.', 'adm.postSoftDeleted': 'Post soft-deleted (restorable from Trash).', 'adm.postRestored': 'Post restored.',
      'adm.linkSoftDeleted': 'Share link soft-deleted.', 'adm.linkRestored': 'Share link restored.', 'adm.linkCopied': 'Link copied!', 'adm.deletedBadge': 'Deleted', 'adm.cancel': 'Cancel',
      'adm.self.title': 'Your admin account is not approved yet', 'adm.self.text': 'Your account status is “{status}”. As an admin you can approve your own account (approvedBy = your own UID).',
      'adm.self.button': '✓ Approve my account (self-approve)', 'adm.self.done': 'Your account is now approved (self-approved).', 'adm.self.denied': 'Only an admin can self-approve.',
      'adm.approvedBy': 'Approved by', 'adm.approvedBySelf': '(self)', 'adm.approvedByAuto': 'auto-approved', 'adm.notApproved': 'not approved', 'adm.approvedAt': 'Approved at'
    },
    ko: {
      'adm.title': '관리자 콘솔', 'adm.signinSub': '관리자 또는 부관리자 계정으로 로그인하세요.', 'adm.email': '이메일', 'adm.password': '비밀번호', 'adm.signIn': '로그인',
      'adm.backToManual': '← 매뉴얼로 돌아가기', 'adm.deniedTitle': '접근 거부', 'adm.deniedText': '이 콘솔은 관리자와 부관리자만 사용할 수 있습니다.',
      'adm.signOut': '로그아웃', 'adm.refresh': '⟳ 새로고침',
      'adm.nav.overview': '개요', 'adm.nav.users': '사용자 · 승인', 'adm.nav.permissions': '권한 · 제한', 'adm.nav.posts': '게시물 관리',
      'adm.nav.shares': '공유 링크 · 할당량', 'adm.nav.sitecontrol': '사이트 제어', 'adm.nav.logs': '활동 · 감사 로그', 'adm.nav.trash': '휴지통 · 영구 삭제', 'adm.nav.seed': '시드 · 내보내기',
      'adm.stat.totalPosts': '전체 게시물', 'adm.stat.livePosts': '게시 중', 'adm.stat.totalUsers': '전체 사용자', 'adm.stat.pending': '승인 대기',
      'adm.stat.approved': '승인된 사용자', 'adm.stat.shareLinks': '공유 링크', 'adm.stat.clicks': '공유 클릭', 'adm.stat.logs': '감사 로그',
      'adm.recentLogs': '최근 감사 로그', 'adm.siteStatus': '사이트 상태', 'adm.readOnly': '읽기 전용', 'adm.lockdown': '전체 잠금', 'adm.autoApprove': '가입 자동 승인', 'adm.dailyLimit': '일일 공유 한도', 'adm.on': '켜짐', 'adm.off': '꺼짐',
      'adm.searchUsers': '이메일 또는 이름으로 사용자 검색…', 'adm.searchPosts': '게시물 검색…', 'adm.searchLogs': '로그 검색…',
      'adm.filter.all': '전체', 'adm.filter.pending': '대기', 'adm.filter.approved': '승인', 'adm.filter.rejected': '거절', 'adm.filter.live': '게시 중', 'adm.filter.deleted': '삭제됨',
      'adm.col.user': '사용자', 'adm.col.role': '역할', 'adm.col.status': '상태', 'adm.col.created': '생성일', 'adm.col.actions': '작업', 'adm.col.title': '제목', 'adm.col.author': '작성자', 'adm.col.shell': '셸', 'adm.col.updated': '수정일',
      'adm.approve': '승인', 'adm.reject': '거절', 'adm.view': '보기', 'adm.softDelete': '소프트 삭제', 'adm.restore': '복구', 'adm.hardDelete': '영구 삭제', 'adm.copyLink': '링크 복사', 'adm.copy': '복사',
      'adm.noUsers': '조건에 맞는 사용자가 없습니다.', 'adm.noPosts': '게시물이 없습니다.', 'adm.noLogs': '로그가 없습니다.', 'adm.noLinks': '공유 링크가 없습니다.', 'adm.noTrash': '휴지통이 비어 있습니다.',
      'adm.subadminNote': '부관리자 계정은 관리자·부관리자 계정을 수정할 수 없습니다.',
      'adm.perm.selectUser': '사용자 선택', 'adm.perm.roleNote': '역할은 Firebase Console에서만 관리합니다(Firestore roles/{uid} — admin/subadmin 항목만 존재하며, 없으면 일반 user입니다). 클라이언트는 역할을 쓸 수 없습니다.',
      'adm.perm.canCreate': '게시물 작성 가능', 'adm.perm.canShare': '공유 링크 생성 가능', 'adm.perm.canEditOwn': '본인 게시물 편집 가능', 'adm.perm.banned': '정지', 'adm.perm.timeout': '제한 해제 시각',
      'adm.perm.save': '제한 저장', 'adm.perm.saved': '제한을 저장했습니다.', 'adm.perm.blocked': '이 계정은 수정할 수 없습니다.',
      'adm.shares.limitTitle': '일일 공유 한도', 'adm.shares.limitHint': '사용자별 하루 공유 링크 생성 한도(0~100). 관리자 전용.',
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
      'adm.seed.title': '공식 게시물 시드', 'adm.seed.text': 'seed/initial-posts.json의 16개 공식 게시물을 Cloud Firestore에 기록합니다. 기존 게시물은 덮어쓰기를 체크하지 않으면 건너뜁니다.',
      'adm.seed.overwrite': '기존 게시물 덮어쓰기', 'adm.seed.button': '🌱 공식 게시물 시드 실행', 'adm.seed.done': '{written}개 기록, {skipped}개 건너뜀.', 'adm.seed.failed': '시드 실패.',
      'adm.export.title': '데이터 내보내기', 'adm.export.text': '게시물·사용자·로그·활동을 JSON 또는 CSV로 내려받습니다.',
      'adm.export.posts': '게시물', 'adm.export.users': '사용자', 'adm.export.logs': '감사 로그', 'adm.export.activity': '활동',
      'adm.action.denied': '이 작업을 수행할 권한이 없습니다.', 'adm.action.failed': '작업에 실패했습니다. 다시 시도하세요.', 'adm.action.done': '완료.',
      'adm.userApproved': '사용자를 승인했습니다.', 'adm.userRejected': '사용자를 거절했습니다.', 'adm.postSoftDeleted': '게시물을 소프트 삭제했습니다(휴지통에서 복구 가능).', 'adm.postRestored': '게시물을 복구했습니다.',
      'adm.linkSoftDeleted': '공유 링크를 소프트 삭제했습니다.', 'adm.linkRestored': '공유 링크를 복구했습니다.', 'adm.linkCopied': '링크가 복사되었습니다!', 'adm.deletedBadge': '삭제됨', 'adm.cancel': '취소',
      'adm.self.title': '내 관리자 계정이 아직 승인되지 않았습니다', 'adm.self.text': '현재 상태는 “{status}”입니다. 관리자는 본인 계정을 직접 승인할 수 있습니다(approvedBy = 본인 UID).',
      'adm.self.button': '✓ 내 계정 승인 (자기 승인)', 'adm.self.done': '계정이 승인되었습니다 (자기 승인).', 'adm.self.denied': '관리자만 자기 승인할 수 있습니다.',
      'adm.approvedBy': '승인자', 'adm.approvedBySelf': '(본인)', 'adm.approvedByAuto': '자동 승인', 'adm.notApproved': '미승인', 'adm.approvedAt': '승인 시각'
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
    users: {}, roles: {}, shareLinks: {}, shareQuotaToday: {},
    posts: [], logs: [], fsLoaded: false,
    myProfile: null, dataUnsubs: [], roleUnsub: null, profileUnsub: null, quotaTimer: null,
    ui: { userFilter: 'all', userQuery: '', postFilter: 'live', postQuery: '', logQuery: '', logPrefix: 'all', permUid: '' },
    listenersAttached: false,
    booted: false,
    lastUid: null
  };
  const DEFAULT_SC = { readOnly: false, lockdown: false, autoApproveSignup: false, dailyShareLimit: 5, maintenanceMessage: '' };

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
  async function refreshLogs() {
    try {
      const ls = await fdb.collection('logs').get();
      state.logs = ls.docs.map((d) => Object.assign({ id: d.id }, d.data())).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
      if (isStaff() && (state.section === 'logs' || state.section === 'overview')) renderSection();
    } catch (e) { /* ignore */ }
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
      state.user = null; state.role = 'none'; state.profile = null;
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
  function applyRoleVisibility() {
    // hide admin-only sections for subadmin
    $$('#sideNav .side-item').forEach((b) => {
      const sec = b.getAttribute('data-sec');
      if (['sitecontrol', 'trash', 'seed'].indexOf(sec) >= 0) b.hidden = !isAdmin();
    });
    if (!isAdmin() && ['sitecontrol', 'trash', 'seed'].indexOf(state.section) >= 0) { state.section = 'overview'; }
  }

  function attachDataListeners() {
    if (state.listenersAttached) return;
    state.listenersAttached = true;
    state.dataUnsubs.push(fdb.collection('siteControl').doc('state').onSnapshot((snap) => {
      state.siteControl = Object.assign({}, DEFAULT_SC, snap.exists ? (snap.data() || {}) : {});
      renderSection();
    }, () => {}));
    state.dataUnsubs.push(fdb.collection('users').onSnapshot((snap) => {
      const map = {};
      snap.docs.forEach((d) => { map[d.id] = d.data(); });
      state.users = map;
      renderSection();
      scheduleQuotaRefresh();
    }, () => {}));
    state.dataUnsubs.push(fdb.collection('roles').onSnapshot((snap) => {
      const map = {};
      snap.docs.forEach((d) => { const v = d.data() || {}; if (v.role === 'admin' || v.role === 'subadmin') map[d.id] = v.role; });
      state.roles = map;
      renderSection();
    }, () => {}));
    state.dataUnsubs.push(fdb.collection('shareLinks').onSnapshot((snap) => {
      const map = {};
      snap.docs.forEach((d) => { map[d.id] = d.data(); });
      state.shareLinks = map;
      renderSection();
    }, () => {}));
    scheduleQuotaRefresh();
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
      const ps = await fdb.collection('posts').get();
      state.posts = ps.docs.map((d) => Object.assign({ id: d.id }, d.data())).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    } catch (e) { console.warn('[WM Admin] posts load failed', e); }
    try {
      const ls = await fdb.collection('logs').get();
      state.logs = ls.docs.map((d) => Object.assign({ id: d.id }, d.data())).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    } catch (e) { console.warn('[WM Admin] logs load failed', e); }
    state.fsLoaded = true;
    renderSection();
  }
  function roleOfUid(uid) { const r = state.roles[uid]; return (r === 'admin' || r === 'subadmin') ? r : 'user'; }
  function userName(uid) { const u = state.users[uid]; return u ? (u.email || u.displayName || uid) : uid; }

  /* ── actions ── */
  async function setUserStatus(uid, status) {
    const target = state.users[uid]; if (!target) return;
    const targetRole = roleOfUid(uid);
    if (!isAdmin() && (targetRole === 'admin' || targetRole === 'subadmin')) { toast(t('adm.action.denied'), 'red'); return; }
    if (!isAdmin() && uid === state.user.uid) { toast(t('adm.action.denied'), 'red'); return; }
    const now = Date.now();
    const patch = status === 'approved'
      ? { status: 'approved', approvedBy: state.user.uid, approvedAt: now }
      : { status: status, approvedBy: '', approvedAt: 0 };
    try {
      await fdb.collection('users').doc(uid).update(patch);
    } catch (e) { toast(t('adm.action.failed'), 'red'); return; }
    logAction(status === 'approved' ? 'admin.user_approve' : 'admin.user_reject', 'user', uid, { status: status });
    toast(status === 'approved' ? t('adm.userApproved') : t('adm.userRejected'), 'green');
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
    if (!isAdmin() && (targetRole === 'admin' || targetRole === 'subadmin')) { toast(t('adm.perm.blocked'), 'red'); return; }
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

  /* ── seed official posts ── */
  async function seedOfficialPosts() {
    if (!isAdmin()) { toast(t('adm.action.denied'), 'red'); return; }
    const overwrite = !!($('#seedOverwrite') || {}).checked;
    let data;
    try {
      const res = await fetch('../seed/initial-posts.json', { cache: 'no-store' });
      data = await res.json();
    } catch (e) { toast(t('adm.seed.failed'), 'red'); return; }
    const posts = (data && data.posts) || [];
    const existing = new Set(state.posts.map((p) => p.id));
    let written = 0, skipped = 0;
    const now = Date.now();
    for (let i = 0; i < posts.length; i++) {
      const src = posts[i];
      const id = src.id;
      if (existing.has(id) && !overwrite) { skipped++; continue; }
      const doc = Object.assign({}, src);
      delete doc.id;
      doc.createdAt = now + i;
      doc.updatedAt = now + i;
      try {
        await fdb.collection('posts').doc(id).set(doc);
        written++;
      } catch (e) { console.warn('[WM Admin] seed failed for ' + id, e); }
    }
    logAction('admin.seed_posts', 'post', 'official-seed', { written: written, skipped: skipped, overwrite: overwrite });
    toast(t('adm.seed.done', { written: written, skipped: skipped }), 'green');
    state.fsLoaded = false;
    await loadFirestore();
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
      }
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

  /* ── section renderers ── */
  function sectionTitle(key) { return t('adm.nav.' + key); }
  function renderSection() {
    if (!isStaff()) return;
    const root = $('#adminContent'); if (!root) return;
    const titleEl = $('#admSectionTitle'); if (titleEl) titleEl.textContent = sectionTitle(state.section);
    $$('#sideNav .side-item').forEach((b) => b.classList.toggle('active', b.getAttribute('data-sec') === state.section));
    const fn = {
      overview: renderOverview, users: renderUsers, permissions: renderPermissions, posts: renderPosts,
      shares: renderShares, sitecontrol: renderSiteControl, logs: renderLogs, trash: renderTrash, seed: renderSeed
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

  function renderUsers() {
    const q = (state.ui.userQuery || '').toLowerCase();
    const filter = state.ui.userFilter;
    const rows = Object.keys(state.users || {}).map((uid) => Object.assign({ uid: uid, role: roleOfUid(uid) }, state.users[uid] || {}))
      .filter((u) => {
        if (filter !== 'all' && u.status !== filter) return false;
        if (q && String(u.email || '').toLowerCase().indexOf(q) < 0 && String(u.displayName || '').toLowerCase().indexOf(q) < 0) return false;
        return true;
      })
      .sort((a, b) => { const rank = (s) => s === 'pending' ? 0 : s === 'approved' ? 1 : 2; const r = rank(a.status) - rank(b.status); return r !== 0 ? r : (b.createdAt || 0) - (a.createdAt || 0); });
    let h = selfApprovePanelHtml();
    h += '<div class="hint-box">' + esc(t('adm.perm.roleNote')) + '</div>';
    if (!isAdmin()) h += '<div class="warn-box">' + esc(t('adm.subadminNote')) + '</div>';
    h += '<div class="toolbar"><input type="search" id="admUserSearch" placeholder="' + esc(t('adm.searchUsers')) + '" value="' + esc(state.ui.userQuery) + '">' +
      ['all', 'pending', 'approved', 'rejected'].map((f) => '<button class="btn small' + (filter === f ? ' primary' : '') + '" data-act="user-filter" data-filter="' + f + '">' + esc(t('adm.filter.' + f)) + '</button>').join('') + '</div>';
    h += '<div class="panel"><div class="tbl-wrap"><table class="tbl"><thead><tr><th>' + esc(t('adm.col.user')) + '</th><th>' + esc(t('adm.col.role')) + '</th><th>' + esc(t('adm.col.status')) + '</th><th>' + esc(t('adm.col.created')) + '</th><th>' + esc(t('adm.col.actions')) + '</th></tr></thead><tbody>';
    if (!rows.length) h += '<tr><td colspan="5"><div class="empty-state">' + esc(t('adm.noUsers')) + '</div></td></tr>';
    rows.forEach((u) => {
      const locked = !isAdmin() && (u.role === 'admin' || u.role === 'subadmin');
      const r = u.restrictions || {};
      let flags = '';
      if (r.banned) flags += ' <span class="badge banned">banned</span>';
      if ((r.timeoutUntil || 0) > Date.now()) flags += ' <span class="badge pending">timeout</span>';
      h += '<tr data-uid="' + esc(u.uid) + '"><td><div><b>' + esc(u.email || '') + '</b></div><div class="mono">' + esc(u.displayName || '') + ' · ' + esc(u.uid) + '</div></td>' +
        '<td>' + roleBadge(u.role) + '</td><td>' + statusBadge(u.status) + flags + approvedByHtml(u) + '</td><td class="mono">' + esc(fmtDate(u.createdAt)) + '</td>' +
        '<td><div class="row-actions">' +
        (u.status !== 'approved' ? '<button class="btn small green" data-act="approve" data-uid="' + esc(u.uid) + '"' + (locked ? ' disabled' : '') + '>' + esc(t('adm.approve')) + '</button>' : '') +
        (u.status !== 'rejected' ? '<button class="btn small danger" data-act="reject" data-uid="' + esc(u.uid) + '"' + (locked ? ' disabled' : '') + '>' + esc(t('adm.reject')) + '</button>' : '') +
        '</div></td></tr>';
    });
    h += '</tbody></table></div></div>';
    return h;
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
    const locked = !isAdmin() && (targetRole === 'admin' || targetRole === 'subadmin');
    let h = '<div class="hint-box">' + esc(t('adm.perm.roleNote')) + '</div>';
    if (!isAdmin()) h += '<div class="warn-box">' + esc(t('adm.subadminNote')) + '</div>';
    h += '<div class="panel"><div class="field"><label>' + esc(t('adm.perm.selectUser')) + '</label><select id="permUserSelect">' +
      uids.map((id) => '<option value="' + esc(id) + '"' + (id === uid ? ' selected' : '') + '>' + esc((state.users[id] || {}).email || id) + ' — ' + esc(roleOfUid(id)) + ' — ' + esc((state.users[id] || {}).status || '') + '</option>').join('') + '</select></div>';
    if (!uid) return h + '<div class="empty-state">' + esc(t('adm.noUsers')) + '</div></div>';
    if (locked) h += '<div class="warn-box">' + esc(t('adm.perm.blocked')) + '</div>';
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

  function renderPosts() {
    const q = (state.ui.postQuery || '').toLowerCase();
    const filter = state.ui.postFilter;
    const rows = (state.posts || []).filter((p) => {
      if (filter === 'live' && p.deleted) return false;
      if (filter === 'deleted' && !p.deleted) return false;
      if (q && (String(p.title_en || '') + ' ' + String(p.title_ko || '') + ' ' + String(p.authorName || '') + ' ' + p.id).toLowerCase().indexOf(q) < 0) return false;
      return true;
    });
    let h = '<div class="toolbar"><input type="search" id="admPostSearch" placeholder="' + esc(t('adm.searchPosts')) + '" value="' + esc(state.ui.postQuery) + '">' +
      ['live', 'deleted', 'all'].map((f) => '<button class="btn small' + (filter === f ? ' primary' : '') + '" data-act="post-filter" data-filter="' + f + '">' + esc(t('adm.filter.' + f)) + '</button>').join('') +
      '<button class="btn small" data-act="refresh-fs">' + esc(t('adm.refresh')) + '</button></div>';
    h += '<div class="panel"><div class="tbl-wrap"><table class="tbl"><thead><tr><th>' + esc(t('adm.col.title')) + '</th><th>' + esc(t('adm.col.author')) + '</th><th>' + esc(t('adm.col.shell')) + '</th><th>' + esc(t('adm.col.updated')) + '</th><th>' + esc(t('adm.col.status')) + '</th><th>' + esc(t('adm.col.actions')) + '</th></tr></thead><tbody>';
    if (!rows.length) h += '<tr><td colspan="6"><div class="empty-state">' + esc(t('adm.noPosts')) + '</div></td></tr>';
    rows.forEach((p) => {
      const title = state.lang === 'ko' ? (p.title_ko || p.title_en || p.id) : (p.title_en || p.title_ko || p.id);
      h += '<tr data-post-id="' + esc(p.id) + '"><td><b>' + esc(title) + '</b><div class="mono">' + esc(p.id) + '</div></td><td>' + esc(p.authorName || p.authorUid || '—') + '</td><td><span class="badge">' + esc(p.shell || '—') + '</span></td><td class="mono">' + esc(fmtDate(p.updatedAt || p.createdAt)) + '</td>' +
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
    qToday.forEach(([uid, used]) => { h += '<tr><td>' + esc(userName(uid)) + '</td><td>' + used + ' / ' + esc(limit) + '</td></tr>'; });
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

  function renderLogs() {
    const q = (state.ui.logQuery || '').toLowerCase();
    const pref = state.ui.logPrefix;
    const rows = (state.logs || []).filter((l) => {
      if (pref !== 'all' && String(l.action || '').indexOf(pref + '.') !== 0) return false;
      if (q && (String(l.actorEmail || '') + ' ' + String(l.action || '') + ' ' + String(l.targetId || '') + ' ' + String(l.meta || '') + ' ' + String(l.cookieId || '')).toLowerCase().indexOf(q) < 0) return false;
      return true;
    }).slice(0, 250);
    let h = '<div class="toolbar"><input type="search" id="admLogSearch" placeholder="' + esc(t('adm.searchLogs')) + '" value="' + esc(state.ui.logQuery) + '">' +
      ['all', 'auth', 'post', 'code', 'share', 'admin', 'security'].map((p) => '<button class="btn small' + (pref === p ? ' primary' : '') + '" data-act="log-prefix" data-prefix="' + p + '">' + p + '</button>').join('') +
      '<button class="btn small" data-act="refresh-fs">' + esc(t('adm.refresh')) + '</button></div>';
    h += '<div class="panel"><div class="tbl-wrap"><table class="tbl"><thead><tr><th>Time</th><th>' + esc(t('adm.logs.actor')) + '</th><th>' + esc(t('adm.logs.action')) + '</th><th>' + esc(t('adm.logs.target')) + '</th><th>' + esc(t('adm.logs.meta')) + '</th><th>' + esc(t('adm.logs.cookie')) + '</th></tr></thead><tbody>';
    if (!rows.length) h += '<tr><td colspan="6"><div class="empty-state">' + esc(t('adm.noLogs')) + '</div></td></tr>';
    rows.forEach((l) => {
      h += '<tr><td class="mono">' + esc(fmtDate(l.createdAt)) + '</td><td>' + esc(l.actorEmail || l.actorUid || '—') + ' <span class="badge">' + esc(l.actorRole || '') + '</span></td><td class="mono">' + esc(l.action || '') + '</td><td class="mono">' + esc((l.targetType || '') + ':' + (l.targetId || '')) + '</td><td class="mono">' + esc(String(l.meta || '').slice(0, 160)) + '</td><td class="mono">' + esc(String(l.cookieId || '').slice(0, 18)) + '</td></tr>';
    });
    h += '</tbody></table></div></div>';
    return h;
  }

  function renderTrash() {
    if (!isAdmin()) return '<div class="warn-box">' + esc(t('adm.action.denied')) + '</div>';
    const deletedPosts = (state.posts || []).filter((p) => p.deleted);
    const deletedLinks = Object.keys(state.shareLinks || {}).map((id) => Object.assign({ id: id }, state.shareLinks[id] || {})).filter((l) => l.deleted);
    let h = '<div class="panel"><h2>' + esc(t('adm.trash.posts')) + '</h2><div class="tbl-wrap"><table class="tbl"><thead><tr><th>' + esc(t('adm.col.title')) + '</th><th>' + esc(t('adm.col.author')) + '</th><th>deletedAt</th><th>deletedBy</th><th>' + esc(t('adm.col.actions')) + '</th></tr></thead><tbody>';
    if (!deletedPosts.length) h += '<tr><td colspan="5"><div class="empty-state">' + esc(t('adm.noTrash')) + '</div></td></tr>';
    deletedPosts.forEach((p) => {
      const title = state.lang === 'ko' ? (p.title_ko || p.title_en || p.id) : (p.title_en || p.title_ko || p.id);
      h += '<tr data-trash-post="' + esc(p.id) + '"><td><b>' + esc(title) + '</b><div class="mono">' + esc(p.id) + '</div></td><td>' + esc(p.authorName || p.authorUid || '—') + '</td><td class="mono">' + esc(fmtDate(p.deletedAt)) + '</td><td class="mono">' + esc(p.deletedBy || '') + '</td>' +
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

  function renderSeed() {
    if (!isAdmin()) return '<div class="warn-box">' + esc(t('adm.action.denied')) + '</div>';
    let h = '<div class="panel"><h2>' + esc(t('adm.seed.title')) + '</h2><p class="panel-hint">' + esc(t('adm.seed.text')) + '</p>' +
      '<div class="checks" style="margin-bottom:12px"><label class="check-pill"><input type="checkbox" id="seedOverwrite"> ' + esc(t('adm.seed.overwrite')) + '</label></div>' +
      '<button class="btn primary" type="button" data-act="seed">' + esc(t('adm.seed.button')) + '</button></div>';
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
    if (us) us.addEventListener('input', () => { state.ui.userQuery = us.value; renderSection(); const el = $('#admUserSearch'); if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); } });
    const ps = $('#admPostSearch');
    if (ps) ps.addEventListener('input', () => { state.ui.postQuery = ps.value; renderSection(); const el = $('#admPostSearch'); if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); } });
    const ls = $('#admLogSearch');
    if (ls) ls.addEventListener('input', () => { state.ui.logQuery = ls.value; renderSection(); const el = $('#admLogSearch'); if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); } });
    const sel = $('#permUserSelect');
    if (sel) sel.addEventListener('change', () => { state.ui.permUid = sel.value; renderSection(); });
  }

  /* ── delegated click handler for adminContent ── */
  function onContentClick(e) {
    if (e.target.closest('[data-close]')) { closeModal(); return; }
    const btn = e.target.closest('[data-act]');
    if (!btn) return;
    const act = btn.getAttribute('data-act');
    const id = btn.getAttribute('data-id');
    const uid = btn.getAttribute('data-uid');
    if (act === 'user-filter') { state.ui.userFilter = btn.getAttribute('data-filter'); renderSection(); }
    else if (act === 'self-approve') selfApproveAdmin();
    else if (act === 'approve') setUserStatus(uid, 'approved');
    else if (act === 'reject') setUserStatus(uid, 'rejected');
    else if (act === 'save-perm') saveRestrictions(uid);
    else if (act === 'post-filter') { state.ui.postFilter = btn.getAttribute('data-filter'); renderSection(); }
    else if (act === 'soft-post') softDeletePost(id);
    else if (act === 'restore-post') restorePost(id);
    else if (act === 'soft-share') shareLinkSoftDelete(id, false);
    else if (act === 'restore-share') shareLinkSoftDelete(id, true);
    else if (act === 'copy-share') copyToClipboard(shareLinkUrl(id)).then(() => toast(t('adm.linkCopied'), 'green'));
    else if (act === 'save-sharelimit') saveDailyLimit();
    else if (act === 'save-site-control') saveSiteControl();
    else if (act === 'hard-post') openReauthModal('post', id);
    else if (act === 'hard-share') openReauthModal('share', id);
    else if (act === 'refresh-fs') { state.fsLoaded = false; loadFirestore(); scheduleQuotaRefresh(); }
    else if (act === 'log-prefix') { state.ui.logPrefix = btn.getAttribute('data-prefix'); renderSection(); }
    else if (act === 'seed') seedOfficialPosts();
    else if (act === 'export') exportData(btn.getAttribute('data-kind'), btn.getAttribute('data-format'));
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
      state.section = b.getAttribute('data-sec');
      renderSection();
    });
    const content = $('#adminContent');
    if (content) content.addEventListener('click', onContentClick);
    const refresh = $('#admRefreshBtn');
    if (refresh) refresh.addEventListener('click', () => { state.fsLoaded = false; loadFirestore(); });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeModal(); });

    auth.onAuthStateChanged(handleAuth);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();

  window.WMAdmin = { state: state, t: t };
})();

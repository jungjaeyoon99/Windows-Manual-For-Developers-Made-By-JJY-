/* ==========================================================================
   Windows Manual For Developers — js/app.js
   Shared core for desktop.html and mobile.html.
   · firebaseConfig is embedded inline here (no separate firebase-config.js).
   · Cloud Firestore ONLY (single source of truth):
       roles/{uid}, users/{uid}, siteControl/state, shareQuota/{uid},
       shareLinks/{shareId}, posts/{postId}, users/{uid}/activity_*,
       shareVisits/{visitId}, logs/{logId}
   ========================================================================== */
(function () {
  'use strict';

  /* ── Firebase config (embedded inline, as requested) ── */
  const firebaseConfig = {
    apiKey: "AIzaSyBwHCELTBpXhR522e_a0Et4dkox_kO0nGU",
    authDomain: "windows-manual-for-developers.firebaseapp.com",
    projectId: "windows-manual-for-developers",
    storageBucket: "windows-manual-for-developers.firebasestorage.app",
    messagingSenderId: "654126643210",
    appId: "1:654126643210:web:2a10df98a1ab86eeaa87f3",
    measurementId: "G-8Y0FWE6YRE"
  };

  if (typeof firebase === 'undefined') {
    console.error('[WM] Firebase SDK failed to load');
    return;
  }
  if (!firebase.apps.length) firebase.initializeApp(firebaseConfig);
  const auth = firebase.auth();
  const fdb = firebase.firestore();

  /* ── tiny helpers ── */
  const $ = (sel, root) => (root || document).querySelector(sel);
  const $$ = (sel, root) => Array.prototype.slice.call((root || document).querySelectorAll(sel));
  function esc(s) {
    return String(s === undefined || s === null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function escAttr(s) { return esc(s); }
  function getCookie(name) {
    const m = document.cookie.match(new RegExp('(?:^|; )' + name + '=([^;]*)'));
    return m ? decodeURIComponent(m[1]) : '';
  }
  function setCookie(name, value, maxAge) {
    document.cookie = name + '=' + encodeURIComponent(value) + '; path=/; SameSite=Lax' + (maxAge ? '; max-age=' + maxAge : '');
  }
  function randomId(len) {
    const chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
    let out = '';
    if (window.crypto && window.crypto.getRandomValues) {
      const arr = new Uint8Array(len);
      window.crypto.getRandomValues(arr);
      for (let i = 0; i < len; i++) out += chars[arr[i] % chars.length];
    } else {
      for (let i = 0; i < len; i++) out += chars[Math.floor(Math.random() * chars.length)];
    }
    return out;
  }
  function localDateStr(d) {
    const dt = d || new Date();
    const y = dt.getFullYear();
    const m = String(dt.getMonth() + 1).padStart(2, '0');
    const day = String(dt.getDate()).padStart(2, '0');
    return y + '-' + m + '-' + day;
  }
  // Share quota day = KST midnight bucket (same formula as the Firestore rules shareDayStartCurrent).
  // dayStart is the epoch-ms of that bucket and is what the rules bind to request.time; the label is
  // the YYYY-MM-DD echoed into shareLinks.quotaDate (and stored on the quota doc).
  const SHARE_DAY_MS = 86400000;
  const SHARE_KST_OFFSET_MS = 9 * 3600 * 1000;
  function shareDayStart(ms) {
    const t = ms === undefined ? Date.now() : Number(ms);
    return Math.floor((t + SHARE_KST_OFFSET_MS) / SHARE_DAY_MS) * SHARE_DAY_MS - SHARE_KST_OFFSET_MS;
  }
  function shareDayLabel(ms) {
    const t = ms === undefined ? Date.now() : Number(ms);
    return new Date(t + SHARE_KST_OFFSET_MS).toISOString().slice(0, 10);
  }
  function fmtDate(ms) {
    if (!ms) return '—';
    try {
      const d = new Date(Number(ms));
      return d.toLocaleString(state.lang === 'ko' ? 'ko-KR' : 'en-US', { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
    } catch (e) { return String(ms); }
  }
  function fmtDateShort(ms) {
    if (!ms) return '—';
    try { return new Date(Number(ms)).toLocaleDateString(state.lang === 'ko' ? 'ko-KR' : 'en-US', { year: 'numeric', month: 'short', day: 'numeric' }); } catch (e) { return String(ms); }
  }
  const ua400 = () => String(navigator.userAgent || '').slice(0, 400);

  /* ── i18n dictionary ── */
  const I18N = {
    en: {
      'doc.title': 'Windows Manual For Developers — Made by JJY',
      'nav.manual': 'Manual', 'nav.create': 'Create', 'nav.activity': 'My Activity', 'nav.shares': 'Shares', 'nav.admin': 'Admin',
      'profile.guest': 'Guest', 'profile.changePassword': 'Change Password', 'profile.language': 'Language', 'profile.viewMode': 'View Mode',
      'profile.viewAuto': 'Auto', 'profile.viewDesktop': 'Desktop', 'profile.viewMobile': 'Mobile', 'profile.signOut': 'Sign Out',
      'profile.role.admin': 'Admin', 'profile.role.subadmin': 'Sub-admin', 'profile.role.user': 'Member',
      'profile.gradeLabel': 'Grade', 'profile.gradeOf': 'Grade {g} · {name}',
      'profile.performance': 'Performance',
      'opt.off': 'Off', 'opt.weak': 'Weak', 'opt.medium': 'Medium', 'opt.strong': 'Strong', 'opt.custom': 'Custom',
      'opt.status': '⚡ Performance: {level}', 'opt.forcedBy': '🔒 Administrator has forced performance to {level}', 'opt.forcedMsg': 'Message: {msg}',
      'opt.forcedByCustom': '🔒 Administrator has forced custom performance values',
      'opt.loadMore': 'Load more ({n})', 'opt.showing': 'Showing {shown} of {total}', 'opt.showingAll': 'Showing all {total}',
      'opt.saved': 'Performance mode: {level}', 'opt.lockedToast': 'Performance mode is locked by the administrator.',
      'banner.readOnly': 'Read-Only Mode — creating, editing, and sharing are temporarily disabled.',
      'banner.readOnlyAdmin': 'Read-Only Mode is active — admin bypass active.',
      'banner.lockdownStaff': 'Full Lockdown is active — admins and sub-admins keep access.',
      'banner.lockdownAdmin': 'Full Lockdown is active — admin bypass active.',
      'lockdown.title': 'Under maintenance', 'lockdown.defaultMessage': 'The manual is temporarily closed for maintenance. Please check back soon.',
      'auth.hero': 'Every Windows command I learned — with recovery codes, references, and Q&A.',
      'auth.signIn': 'Sign In', 'auth.signUp': 'Sign Up', 'auth.displayName': 'Display name', 'auth.email': 'Email', 'auth.password': 'Password',
      'auth.preferredLanguage': 'Preferred language', 'auth.forgotPassword': 'Forgot password?',
      'auth.errMissing': 'Please enter your email and password.', 'auth.errInvalid': 'Wrong email or password. Please try again.',
      'auth.errEmailInUse': 'That email is already registered.', 'auth.errWeakPassword': 'Password must be at least 6 characters.',
      'auth.errDisplayName': 'Please enter a display name.', 'auth.errGeneric': 'Something went wrong. Please try again.',
      'auth.resetSent': 'Password reset email sent. Check your inbox.', 'auth.signupPending': 'Account created. Please wait for admin approval.',
      'auth.signupApproved': 'Account created — you can start using the manual.',
      'gate.pendingTitle': 'Waiting for approval', 'gate.pendingText': 'Your account is pending administrator approval.\nYou will get access as soon as an admin approves it.',
      'gate.rejectedTitle': 'Account rejected', 'gate.rejectedText': 'Your signup request was rejected by an administrator.',
      'gate.bannedTitle': 'Account suspended', 'gate.bannedText': 'Your account has been suspended by an administrator.',
      'gate.timeoutTitle': 'Temporarily restricted', 'gate.timeoutText': 'You are temporarily restricted until {time}.',
      'manual.heroTitle': 'Windows Manual For Developers', 'manual.heroSubtitle': 'Every Windows command I learned — with recovery codes, references, and Q&A.',
      'manual.searchPlaceholder': 'Search titles, tags, commands, error codes (0xc0000098, winload.efi…)',
      'manual.catAll': 'All categories', 'manual.shellAll': 'All shells', 'manual.shell.cmd': 'CMD', 'manual.shell.powershell': 'PowerShell', 'manual.shell.both': 'CMD + PS', 'manual.shell.tool': 'Tool',
      'manual.empty': 'No posts match your search.', 'manual.count': '{n} posts',
      'manual.emptyGradeHint': 'No posts are visible for your grade yet. If the manual was just updated, an administrator may need to backfill minGrade: 1 on older posts.',
      'manual.loadErrorIndexTitle': 'Posts could not load — Firestore index missing',
      'manual.loadErrorIndexText': 'The posts query needs a composite Firestore index on posts (deleted, minGrade). An administrator can create it from the link below (the exact URL is also in the browser console).',
      'manual.loadErrorDeniedTitle': 'Posts could not load — permission denied',
      'manual.loadErrorDeniedText': 'Firestore rejected the posts query. Publish the updated firestore.rules and check that your account is approved and allowed to read these posts.',
      'manual.loadErrorGenericTitle': 'Posts could not load',
      'manual.loadErrorGenericText': 'The posts could not be loaded right now. Check your connection and try again.',
      'manual.indexLinkLabel': 'Create the index in Firebase Console:',
      'manual.retry': 'Retry',
      'cat.bcd': 'BCD & Boot', 'cat.recovery': 'Recovery & Repair', 'cat.system': 'Windows Tools', 'cat.tools': 'External Tools', 'cat.compare': 'Comparisons', 'cat.general': 'General',
      'post.back': 'Back', 'post.edit': 'Edit', 'post.delete': 'Delete', 'post.deleteConfirm': 'Soft delete this post? An admin can restore it from Trash.',
      'post.share': 'Share', 'post.views': '{n} views', 'post.copies': '{n} copies', 'post.by': 'By {name}', 'post.updated': 'Updated {date}',
      'post.toolsTitle': 'External tools', 'post.qaTitle': 'Q&A', 'post.codeTitle': 'Commands',
      'post.cfButton': 'cf. / References (Confer)', 'post.recoveryLabel': 'Recovery', 'post.recoveryIrreversible': 'Irreversible', 'post.recoveryNone': 'No recovery needed',
      'post.copiedToast': 'Copied!', 'post.deletedToast': 'Post moved to Trash (soft deleted).', 'post.shareBlocked': 'Sharing is not available for your account right now.',
      'post.notFoundTitle': 'Post not found', 'post.notFoundText': 'This post does not exist or was removed.',
      'post.gradeBadge': 'Grade {n}+', 'post.gradeBadgeTitle': 'Visible to Grades {n}–10',
      'post.gradeRestrictedTitle': 'Grade-restricted post',
      'post.gradeRestrictedText': 'You cannot view this post. Your grade is {g} · {name} — you need a higher grade to read it, or the post was removed.',
      'share.gradeRestrictedTitle': 'Grade-restricted post',
      'share.gradeRestrictedText': 'This shared post is limited to a higher grade. Sign in with an account whose grade can view it, or ask an administrator. (Your grade: {g} · {name})',
      'trust.title': 'External site warning', 'trust.cancel': 'Cancel', 'trust.continue': 'Continue anyway',
      'trust.blockedTitle': 'Blocked domain', 'trust.adminOverride': 'Blocked for regular users · Open anyway (Admin)', 'trust.invalidUrl': 'Only http:// and https:// links can be opened.',
      'cf.title': 'References (Confer)', 'cf.open': 'Open', 'cf.part': 'Referenced part',
      'share.title': 'Share this post', 'share.linkLabel': 'Share link', 'share.copy': 'Copy link', 'share.close': 'Close',
      'share.quotaInfo': 'Today: {used} / {limit} shares used', 'share.quotaInfoUnlimited': 'Today: {used} shares used · Unlimited', 'share.unlimited': 'Unlimited', 'share.quotaReached': 'Daily share limit reached. Try again tomorrow.',
      'share.banner': 'Opened via share link', 'share.createdBy': 'shared by {name}',
      'share.notFoundTitle': 'Share link not found', 'share.notFoundText': 'This share link does not exist or the post is unavailable.',
      'share.deletedTitle': 'Share link deleted', 'share.deletedText': 'The creator or an admin deleted this share link.',
      'activity.title': 'My Activity', 'activity.tabCodes': 'Copied Codes', 'activity.tabViews': 'Viewed Posts', 'activity.tabRedirects': 'Redirects',
      'activity.emptyRedirects': 'No external link redirects yet. Opening a tool or reference link records it here.',
      'activity.redirTrusted': 'Trusted · direct', 'activity.redirConfirmed': 'Untrusted · confirmed', 'activity.redirBlocked': 'Blocked', 'activity.redirAdminOverride': 'Admin override',
      'activity.redirRule': 'Matched rule',
      'activity.emptyCodes': 'No copied codes yet. Copy a command from any post and it will appear here.', 'activity.emptyViews': 'No viewed posts yet.',
      'activity.recoveryLabel': 'Recovery code', 'activity.irreversible': 'Irreversible', 'activity.none': 'No recovery needed',
      'activity.viaShare': 'via share link', 'activity.direct': 'direct', 'activity.copiedCode': 'Copied code',
      'shares.title': 'My Share Links', 'shares.quota': 'Today: {used} / {limit} shares used', 'shares.quotaUnlimited': 'Today: {used} shares used · Unlimited', 'shares.copy': 'Copy', 'shares.open': 'Open',
      'shares.delete': 'Delete', 'shares.restore': 'Restore', 'shares.deletedBadge': 'Deleted', 'shares.empty': 'You have not created any share links yet.',
      'shares.clicks': '{n} clicks', 'shares.created': 'Created {date}', 'shares.unknownPost': 'Unknown post', 'shares.copied': 'Link copied!',
      'create.newTitle': 'Create Post', 'create.editTitle': 'Edit Post', 'create.basicSection': 'Basic info', 'create.contentSection': 'Content (English / 한국어)',
      'create.codeSection': 'Code blocks', 'create.toolsSection': 'External tool links', 'create.conferSection': 'cf. References (Confer)', 'create.qaSection': 'Q&A',
      'create.titleEn': 'Title (English)', 'create.titleKo': 'Title (한국어)', 'create.summaryEn': 'Summary (English)', 'create.summaryKo': 'Summary (한국어)',
      'create.category': 'Category', 'create.categoryHint': 'e.g. bcd, recovery, system, tools, compare', 'create.shell': 'Shell', 'create.tags': 'Tags',
      'create.tagsHint': 'Comma separated (max 20)', 'create.bodyEn': 'Body (English)', 'create.bodyKo': 'Body (한국어)',
      'create.addCode': '+ Add code block', 'create.addTool': '+ Add tool link', 'create.addConfer': '+ Add reference', 'create.addQa': '+ Add Q&A',
      'create.blockTitle': 'Code block {n}', 'create.labelEn': 'Label (English)', 'create.labelKo': 'Label (한국어)', 'create.codeLabel': 'Code',
      'create.recoveryOption': 'Recovery option (required)', 'create.recoveryPlaceholder': '— Select recovery option —', 'create.recovery.recoverable': 'Recoverable (has a recovery command)',
      'create.recovery.irreversible': 'Irreversible (no recovery)', 'create.recovery.none': 'No recovery needed (read-only / safe)',
      'create.recoveryCode': 'Recovery code', 'create.recoveryCodeHint': 'How to undo this command',
      'create.toolName': 'Name', 'create.toolUrl': 'URL (https://…)', 'create.toolDescEn': 'Description (English)', 'create.toolDescKo': 'Description (한국어)',
      'create.conferTitle': 'Title', 'create.conferUrl': 'URL (https://…)', 'create.conferPartEn': 'Referenced part (English)', 'create.conferPartKo': 'Referenced part (한국어)',
      'create.qEn': 'Question (English)', 'create.qKo': 'Question (한국어)', 'create.aEn': 'Answer (English)', 'create.aKo': 'Answer (한국어)',
      'create.preview': 'Live preview', 'create.publish': 'Publish', 'create.save': 'Save changes', 'create.cancel': 'Cancel',
      'create.up': 'Move up', 'create.down': 'Move down', 'create.remove': 'Remove',
      'create.errTitle': 'English title is required.', 'create.errTitleKo': 'Korean title is required.',
      'create.errCategory': 'Select a category from the list.', 'create.errShell': 'Select a shell from the list.', 'create.errBlockShell': 'Code block {n}: select a shell from the list.', 'create.inactive': 'inactive',
      'create.errCode': 'Code block {n}: code cannot be empty.', 'create.errRecovery': 'Code block {n}: select a recovery option.',
      'create.errRecoveryCode': 'Code block {n}: recovery code is required when the option is Recoverable.',
      'create.errToolUrl': 'Tool link {n}: URL must start with http:// or https://.', 'create.errConferUrl': 'Reference {n}: URL must start with http:// or https://.',
      'create.errQa': 'Q&A {n}: question and answer (English & 한국어) are required.',
      'create.visibility': 'Visibility (minimum grade)', 'create.visibilityHint': 'Grades {n}–10 can view this post.',
      'create.visibilityClamped': 'This post is currently set to Grade {orig}+; your grade ({g}) lets you choose up to Grade {g}+.',
      'create.errVisibility': 'Visibility must be between Grade 1 and Grade {g} (your grade).',
      'create.published': 'Post published!', 'create.saved': 'Post saved.', 'create.blocked': 'You cannot create or edit posts right now.',
      'pw.title': 'Change Password', 'pw.current': 'Current password', 'pw.new': 'New password', 'pw.submit': 'Update password', 'pw.done': 'Password updated.',
      'pw.wrong': 'Current password is incorrect.', 'pw.tooShort': 'New password must be at least 6 characters.',
      'notfound.home': 'Go to Manual', 'common.close': 'Close', 'common.cancel': 'Cancel', 'common.copy': 'Copy',
      'toast.copied': 'Copied!', 'toast.blockedReadOnly': 'Read-only mode is active.', 'toast.blockedLockdown': 'The site is in lockdown.',
      'toast.signinRequired': 'Please sign in first.', 'toast.loading': 'Loading…'
    },
    ko: {
      'doc.title': '개발자를 위한 Windows 매뉴얼 — Made by JJY',
      'nav.manual': '매뉴얼', 'nav.create': '작성', 'nav.activity': '내 활동', 'nav.shares': '공유 링크', 'nav.admin': '관리자',
      'profile.guest': '게스트', 'profile.changePassword': '비밀번호 변경', 'profile.language': '언어', 'profile.viewMode': '화면 모드',
      'profile.viewAuto': '자동', 'profile.viewDesktop': '데스크톱', 'profile.viewMobile': '모바일', 'profile.signOut': '로그아웃',
      'profile.role.admin': '관리자', 'profile.role.subadmin': '부관리자', 'profile.role.user': '회원',
      'profile.gradeLabel': '등급', 'profile.gradeOf': '{g}등급 · {name}',
      'profile.performance': '성능 모드',
      'opt.off': '끄기', 'opt.weak': '약', 'opt.medium': '중', 'opt.strong': '강', 'opt.custom': '사용자 지정',
      'opt.status': '⚡ 성능 모드: {level}', 'opt.forcedBy': '🔒 관리자가 성능 모드를 {level}(으)로 강제 설정했습니다', 'opt.forcedMsg': '메시지: {msg}',
      'opt.forcedByCustom': '🔒 관리자가 사용자 지정 성능 값을 강제 적용했습니다',
      'opt.loadMore': '더 불러오기 ({n})', 'opt.showing': '{total}개 중 {shown}개 표시', 'opt.showingAll': '전체 {total}개 표시 중',
      'opt.saved': '성능 모드: {level}', 'opt.lockedToast': '관리자가 성능 모드를 잠금 상태로 설정했습니다.',
      'banner.readOnly': '읽기 전용 모드 — 작성·편집·공유가 일시적으로 비활성화되었습니다.',
      'banner.readOnlyAdmin': '읽기 전용 모드가 켜져 있습니다 — 관리자 우회 적용 중.',
      'banner.lockdownStaff': '전체 잠금 모드가 켜져 있습니다 — 관리자와 부관리자는 계속 접근할 수 있습니다.',
      'banner.lockdownAdmin': '전체 잠금 모드가 켜져 있습니다 — 관리자 우회 적용 중.',
      'lockdown.title': '점검 중입니다', 'lockdown.defaultMessage': '매뉴얼이 점검을 위해 일시적으로 닫혀 있습니다. 잠시 후 다시 확인해 주세요.',
      'auth.hero': '제가 배운 Windows 명령을 복구 코드, 참고 자료, Q&A와 함께 정리했습니다.',
      'auth.signIn': '로그인', 'auth.signUp': '회원가입', 'auth.displayName': '표시 이름', 'auth.email': '이메일', 'auth.password': '비밀번호',
      'auth.preferredLanguage': '사용할 언어', 'auth.forgotPassword': '비밀번호를 잊으셨나요?',
      'auth.errMissing': '이메일과 비밀번호를 입력해 주세요.', 'auth.errInvalid': '이메일 또는 비밀번호가 올바르지 않습니다.',
      'auth.errEmailInUse': '이미 가입된 이메일입니다.', 'auth.errWeakPassword': '비밀번호는 6자 이상이어야 합니다.',
      'auth.errDisplayName': '표시 이름을 입력해 주세요.', 'auth.errGeneric': '문제가 발생했습니다. 다시 시도해 주세요.',
      'auth.resetSent': '비밀번호 재설정 이메일을 보냈습니다. 받은편지함을 확인하세요.', 'auth.signupPending': '가입이 완료되었습니다. 관리자 승인을 기다려 주세요.',
      'auth.signupApproved': '가입이 완료되었습니다 — 바로 사용할 수 있습니다.',
      'gate.pendingTitle': '승인 대기 중', 'gate.pendingText': '계정이 관리자 승인을 기다리고 있습니다.\n승인되는 즉시 사용할 수 있습니다.',
      'gate.rejectedTitle': '가입이 거절되었습니다', 'gate.rejectedText': '회원가입 요청이 관리자에 의해 거절되었습니다.',
      'gate.bannedTitle': '계정이 정지되었습니다', 'gate.bannedText': '계정이 관리자에 의해 정지되었습니다.',
      'gate.timeoutTitle': '일시적으로 제한되었습니다', 'gate.timeoutText': '{time}까지 일시적으로 제한됩니다.',
      'manual.heroTitle': '개발자를 위한 Windows 매뉴얼', 'manual.heroSubtitle': '배운 Windows 명령을 복구 코드, 참고 자료, Q&A와 함께 정리했습니다.',
      'manual.searchPlaceholder': '제목, 태그, 명령어, 오류 코드 검색 (0xc0000098, winload.efi…)',
      'manual.catAll': '전체 카테고리', 'manual.shellAll': '전체 셸', 'manual.shell.cmd': 'CMD', 'manual.shell.powershell': 'PowerShell', 'manual.shell.both': 'CMD + PS', 'manual.shell.tool': '도구',
      'manual.empty': '검색과 일치하는 게시물이 없습니다.', 'manual.count': '게시물 {n}개',
      'manual.emptyGradeHint': '현재 등급에서 볼 수 있는 게시물이 아직 없습니다. 방금 업데이트된 사이트라면 관리자가 기존 게시물에 minGrade: 1을 채워 넣어야 할 수 있습니다.',
      'manual.loadErrorIndexTitle': '게시물을 불러오지 못했습니다 — Firestore 인덱스 누락',
      'manual.loadErrorIndexText': '게시물 조회에는 posts의 복합 Firestore 인덱스(deleted, minGrade)가 필요합니다. 아래 링크(정확한 주소는 브라우저 콘솔에도 표시됩니다)에서 관리자가 만들 수 있습니다.',
      'manual.loadErrorDeniedTitle': '게시물을 불러오지 못했습니다 — 권한 거부',
      'manual.loadErrorDeniedText': 'Firestore가 게시물 조회를 거부했습니다. 업데이트된 firestore.rules를 게시하고 계정이 승인되어 있으며 이 게시물을 읽을 수 있는지 확인하세요.',
      'manual.loadErrorGenericTitle': '게시물을 불러오지 못했습니다',
      'manual.loadErrorGenericText': '지금 게시물을 불러올 수 없습니다. 연결을 확인하고 다시 시도하세요.',
      'manual.indexLinkLabel': 'Firebase 콘솔에서 인덱스 만들기:',
      'manual.retry': '다시 시도',
      'cat.bcd': 'BCD · 부팅', 'cat.recovery': '복구 · 수리', 'cat.system': 'Windows 도구', 'cat.tools': '외부 도구', 'cat.compare': '비교', 'cat.general': '일반',
      'post.back': '뒤로', 'post.edit': '편집', 'post.delete': '삭제', 'post.deleteConfirm': '이 게시물을 소프트 삭제할까요? 관리자가 휴지통에서 복구할 수 있습니다.',
      'post.share': '공유', 'post.views': '조회 {n}', 'post.copies': '복사 {n}', 'post.by': '작성자 {name}', 'post.updated': '수정 {date}',
      'post.toolsTitle': '외부 도구', 'post.qaTitle': 'Q&A', 'post.codeTitle': '명령어',
      'post.cfButton': 'cf. / 참고 자료 (Confer)', 'post.recoveryLabel': '복구', 'post.recoveryIrreversible': '복구 불가', 'post.recoveryNone': '복구 필요 없음',
      'post.copiedToast': '복사됨!', 'post.deletedToast': '게시물을 휴지통으로 이동했습니다 (소프트 삭제).', 'post.shareBlocked': '현재 계정으로는 공유할 수 없습니다.',
      'post.notFoundTitle': '게시물을 찾을 수 없습니다', 'post.notFoundText': '게시물이 없거나 삭제되었습니다.',
      'post.gradeBadge': '{n}등급+', 'post.gradeBadgeTitle': '{n}~10등급 열람 가능',
      'post.gradeRestrictedTitle': '등급 제한 게시물',
      'post.gradeRestrictedText': '이 게시물을 볼 수 없습니다. 현재 등급은 {g}등급 · {name}이며, 더 높은 등급이 필요하거나 게시물이 삭제되었습니다.',
      'share.gradeRestrictedTitle': '등급 제한 게시물',
      'share.gradeRestrictedText': '이 공유 게시물은 더 높은 등급만 볼 수 있습니다. 열람 가능한 등급의 계정으로 로그인하거나 관리자에게 문의하세요. (현재 등급: {g}등급 · {name})',
      'trust.title': '외부 사이트 경고', 'trust.cancel': '취소', 'trust.continue': '그래도 이동',
      'trust.blockedTitle': '차단된 도메인', 'trust.adminOverride': '일반 사용자에게는 차단됨 · 관리자로 열기 (Admin)', 'trust.invalidUrl': 'http:// 및 https:// 링크만 열 수 있습니다.',
      'cf.title': '참고 자료 (Confer)', 'cf.open': '열기', 'cf.part': '참고한 부분',
      'share.title': '게시물 공유', 'share.linkLabel': '공유 링크', 'share.copy': '링크 복사', 'share.close': '닫기',
      'share.quotaInfo': '오늘 사용: {used} / {limit}회', 'share.quotaInfoUnlimited': '오늘 사용: {used}회 · 무제한', 'share.unlimited': '무제한', 'share.quotaReached': '오늘의 공유 한도를 모두 사용했습니다. 내일 다시 시도하세요.',
      'share.banner': '공유 링크로 열림', 'share.createdBy': '{name} 님이 공유',
      'share.notFoundTitle': '공유 링크를 찾을 수 없습니다', 'share.notFoundText': '공유 링크가 없거나 게시물을 사용할 수 없습니다.',
      'share.deletedTitle': '공유 링크가 삭제되었습니다', 'share.deletedText': '작성자 또는 관리자가 이 공유 링크를 삭제했습니다.',
      'activity.title': '내 활동', 'activity.tabCodes': '코드 복사 기록', 'activity.tabViews': '열람한 게시물', 'activity.tabRedirects': '리다이렉트',
      'activity.emptyRedirects': '아직 외부 링크 리다이렉트가 없습니다. 도구·참고 자료 링크를 열면 여기에 기록됩니다.',
      'activity.redirTrusted': '신뢰 · 바로 이동', 'activity.redirConfirmed': '미신뢰 · 확인 후 이동', 'activity.redirBlocked': '차단됨', 'activity.redirAdminOverride': '관리자 예외',
      'activity.redirRule': '일치한 규칙',
      'activity.emptyCodes': '아직 복사한 코드가 없습니다. 게시물에서 명령을 복사하면 여기에 표시됩니다.', 'activity.emptyViews': '아직 열람한 게시물이 없습니다.',
      'activity.recoveryLabel': '복구 코드', 'activity.irreversible': '복구 불가', 'activity.none': '복구 필요 없음',
      'activity.viaShare': '공유 링크로 열람', 'activity.direct': '직접 열람', 'activity.copiedCode': '복사한 코드',
      'shares.title': '내 공유 링크', 'shares.quota': '오늘 사용: {used} / {limit}회', 'shares.quotaUnlimited': '오늘 사용: {used}회 · 무제한', 'shares.copy': '복사', 'shares.open': '열기',
      'shares.delete': '삭제', 'shares.restore': '복구', 'shares.deletedBadge': '삭제됨', 'shares.empty': '아직 만든 공유 링크가 없습니다.',
      'shares.clicks': '클릭 {n}회', 'shares.created': '생성 {date}', 'shares.unknownPost': '알 수 없는 게시물', 'shares.copied': '링크가 복사되었습니다!',
      'create.newTitle': '게시물 작성', 'create.editTitle': '게시물 편집', 'create.basicSection': '기본 정보', 'create.contentSection': '본문 (English / 한국어)',
      'create.codeSection': '코드 블록', 'create.toolsSection': '외부 도구 링크', 'create.conferSection': 'cf. 참고 자료 (Confer)', 'create.qaSection': 'Q&A',
      'create.titleEn': '제목 (English)', 'create.titleKo': '제목 (한국어)', 'create.summaryEn': '요약 (English)', 'create.summaryKo': '요약 (한국어)',
      'create.category': '카테고리', 'create.categoryHint': '예: bcd, recovery, system, tools, compare', 'create.shell': '셸', 'create.tags': '태그',
      'create.tagsHint': '쉼표로 구분 (최대 20개)', 'create.bodyEn': '본문 (English)', 'create.bodyKo': '본문 (한국어)',
      'create.addCode': '+ 코드 블록 추가', 'create.addTool': '+ 도구 링크 추가', 'create.addConfer': '+ 참고 자료 추가', 'create.addQa': '+ Q&A 추가',
      'create.blockTitle': '코드 블록 {n}', 'create.labelEn': '라벨 (English)', 'create.labelKo': '라벨 (한국어)', 'create.codeLabel': '코드',
      'create.recoveryOption': '복구 옵션 (필수)', 'create.recoveryPlaceholder': '— 복구 옵션 선택 —', 'create.recovery.recoverable': '복구 가능 (복구 명령 있음)',
      'create.recovery.irreversible': '복구 불가 (되돌릴 수 없음)', 'create.recovery.none': '복구 필요 없음 (읽기 전용 / 안전)',
      'create.recoveryCode': '복구 코드', 'create.recoveryCodeHint': '이 명령을 되돌리는 방법',
      'create.toolName': '이름', 'create.toolUrl': 'URL (https://…)', 'create.toolDescEn': '설명 (English)', 'create.toolDescKo': '설명 (한국어)',
      'create.conferTitle': '제목', 'create.conferUrl': 'URL (https://…)', 'create.conferPartEn': '참고한 부분 (English)', 'create.conferPartKo': '참고한 부분 (한국어)',
      'create.qEn': '질문 (English)', 'create.qKo': '질문 (한국어)', 'create.aEn': '답변 (English)', 'create.aKo': '답변 (한국어)',
      'create.preview': '실시간 미리보기', 'create.publish': '게시하기', 'create.save': '변경 저장', 'create.cancel': '취소',
      'create.up': '위로 이동', 'create.down': '아래로 이동', 'create.remove': '삭제',
      'create.errTitle': '영어 제목은 필수입니다.', 'create.errTitleKo': '한국어 제목은 필수입니다.',
      'create.errCategory': '목록에서 카테고리를 선택하세요.', 'create.errShell': '목록에서 셸을 선택하세요.', 'create.errBlockShell': '코드 블록 {n}: 목록에서 셸을 선택하세요.', 'create.inactive': '비활성',
      'create.errCode': '코드 블록 {n}: 코드가 비어 있습니다.', 'create.errRecovery': '코드 블록 {n}: 복구 옵션을 선택하세요.',
      'create.errRecoveryCode': '코드 블록 {n}: 복구 가능을 선택하면 복구 코드가 필수입니다.',
      'create.errToolUrl': '도구 링크 {n}: URL은 http:// 또는 https://로 시작해야 합니다.', 'create.errConferUrl': '참고 자료 {n}: URL은 http:// 또는 https://로 시작해야 합니다.',
      'create.errQa': 'Q&A {n}: 질문과 답변(English & 한국어)은 필수입니다.',
      'create.visibility': '공개 범위 (최소 등급)', 'create.visibilityHint': '{n}~10등급이 이 게시물을 볼 수 있습니다.',
      'create.visibilityClamped': '이 게시물은 현재 {orig}등급+로 설정되어 있습니다. 내 등급({g})으로는 최대 {g}등급+까지 선택할 수 있습니다.',
      'create.errVisibility': '공개 범위는 1등급에서 내 등급({g}) 사이여야 합니다.',
      'create.published': '게시했습니다!', 'create.saved': '저장했습니다.', 'create.blocked': '지금은 게시물을 작성하거나 편집할 수 없습니다.',
      'pw.title': '비밀번호 변경', 'pw.current': '현재 비밀번호', 'pw.new': '새 비밀번호', 'pw.submit': '비밀번호 변경', 'pw.done': '비밀번호를 변경했습니다.',
      'pw.wrong': '현재 비밀번호가 올바르지 않습니다.', 'pw.tooShort': '새 비밀번호는 6자 이상이어야 합니다.',
      'notfound.home': '매뉴얼로 이동', 'common.close': '닫기', 'common.cancel': '취소', 'common.copy': '복사',
      'toast.copied': '복사됨!', 'toast.blockedReadOnly': '읽기 전용 모드입니다.', 'toast.blockedLockdown': '사이트가 잠금 상태입니다.',
      'toast.signinRequired': '먼저 로그인해 주세요.'
    }
  };
  function t(key, vars) {
    const table = I18N[state.lang] || I18N.en;
    let s = (table[key] !== undefined ? table[key] : (I18N.en[key] !== undefined ? I18N.en[key] : key));
    if (vars) Object.keys(vars).forEach((k) => { s = s.split('{' + k + '}').join(String(vars[k])); });
    return s;
  }
  /* ── taxonomy (admin-managed categories & shells; built-in defaults are the fallback while no Firestore entry exists) ── */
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
    const key = (kind === 'categories' ? 'cat.' : 'manual.shell.') + id;
    const table = I18N[state.lang] || I18N.en;
    if (table[key] !== undefined) return table[key];
    if (I18N.en[key] !== undefined) return I18N.en[key];
    return id;
  }
  function catLabel(cat) { return taxLabel('categories', cat); }
  function shellLabel(sh) { return taxLabel('shells', sh); }
  // Active ids in admin-defined order: defaults (or their Firestore override) keep natural order,
  // custom entries follow by their saved order; soft-removed entries are excluded.
  function taxActiveIds(kind) {
    const map = (state.taxonomy && state.taxonomy[kind]) || {};
    const out = [];
    const seen = {};
    (DEFAULT_TAXONOMY[kind] || []).forEach((d, i) => {
      seen[d.id] = 1;
      const e = Object.prototype.hasOwnProperty.call(map, d.id) ? (map[d.id] || {}) : null;
      if (e && e.deleted === true) return;
      out.push({ id: d.id, order: e && typeof e.order === 'number' ? e.order : i, tie: i });
    });
    Object.keys(map).forEach((id) => {
      if (seen[id]) return;
      const e = map[id] || {};
      if (e.deleted === true) return;
      out.push({ id: id, order: typeof e.order === 'number' ? e.order : 1000, tie: 1000 });
    });
    out.sort((a, b) => (a.order - b.order) || (a.tie - b.tie) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    return out.map((x) => x.id);
  }

  /* ── 10-tier grade system (admin 10, subadmin 9 fixed; regular users 1..8; missing = 1) ── */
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
  function gradeOf(profile, role) {
    const r = role === undefined ? state.role : role;
    if (r === 'admin') return 10;
    if (r === 'subadmin') return 9;
    const raw = profile ? profile.grade : null;
    const g = (raw === undefined || raw === null || raw === '') ? 1 : Number(raw);
    return (Number.isInteger(g) && g >= 1 && g <= 8) ? g : 1;
  }
  function myGrade() { return gradeOf(state.profile, state.role); }
  function postMinGrade(p) {
    const raw = p ? p.minGrade : null;
    const g = (raw === undefined || raw === null || raw === '') ? 1 : Number(raw);
    return (Number.isInteger(g) && g >= 1 && g <= 10) ? g : 1;
  }
  function canViewPost(p) {
    if (!p) return false;
    if (state.role === 'admin') return true;
    return postMinGrade(p) <= myGrade();
  }
  function gradeBadgeHtml(p) {
    const n = postMinGrade(p);
    const own = !!(state.user && p && p.authorUid === state.user.uid);
    if (n <= 1 && !own) return '';
    return ' <span class="badge grade" data-grade-badge="' + n + '" title="' + escAttr(t('post.gradeBadgeTitle', { n: n })) + '">🔒 ' + esc(t('post.gradeBadge', { n: n })) + '</span>';
  }

  /* ── performance optimization (optimization/main): presets per level, per-tab batches, admin force ──
     Stored preset level = flat per-tab numbers { manualInitial, manualPage, activityInitial, activityPage,
     sharesInitial, sharesPage } (weak/medium/strong only; 'off' always loads everything at once). */
  const OPT_LEVELS = ['off', 'weak', 'medium', 'strong'];
  const OPT_TUNED = ['weak', 'medium', 'strong'];
  const OPT_TABS = ['manual', 'activity', 'shares'];
  const OPT_NUM_KEYS = ['manualInitial', 'manualPage', 'activityInitial', 'activityPage', 'sharesInitial', 'sharesPage'];
  function optFlat(i, p, ai, ap, si, sp) {
    return { manualInitial: i, manualPage: p, activityInitial: ai, activityPage: ap, sharesInitial: si, sharesPage: sp };
  }
  function defaultOptimization() {
    return {
      version: 1,
      defaultLevel: 'medium',
      presets: {
        weak: optFlat(120, 60, 80, 40, 80, 40),
        medium: optFlat(30, 20, 20, 15, 20, 15),
        strong: optFlat(12, 8, 8, 6, 8, 6)
      },
      force: { active: false, mode: 'level', level: 'medium', custom: {}, startedAt: 0, endedAt: 0, by: '', message: '' },
      updatedAt: 0, updatedBy: ''
    };
  }
  function optClamp(v, def) {
    const n = Number(v);
    if (!isFinite(n) || Math.floor(n) !== n || n < 1 || n > 2000) return (typeof def === 'number' ? def : 10);
    return n;
  }
  function normalizeOptLevel(l, def) {
    const src = (l && typeof l === 'object') ? l : {};
    const out = {};
    OPT_NUM_KEYS.forEach((k) => { out[k] = optClamp(src[k], def[k]); });
    return out;
  }
  function normalizeOptimization(raw) {
    const out = defaultOptimization();
    if (!raw || typeof raw !== 'object') return out;
    if (OPT_LEVELS.indexOf(raw.defaultLevel) >= 0) out.defaultLevel = raw.defaultLevel;
    const pr = (raw.presets && typeof raw.presets === 'object') ? raw.presets : {};
    OPT_TUNED.forEach((lv) => { out.presets[lv] = normalizeOptLevel(pr[lv], out.presets[lv]); });
    const f = (raw.force && typeof raw.force === 'object') ? raw.force : {};
    out.force.active = !!f.active;
    out.force.mode = f.mode === 'custom' ? 'custom' : 'level';
    out.force.level = OPT_LEVELS.indexOf(f.level) >= 0 ? f.level : 'medium';
    out.force.custom = (out.force.mode === 'custom') ? normalizeOptLevel(f.custom, out.presets.medium) : {};
    out.force.startedAt = Number(f.startedAt) || 0;
    out.force.endedAt = Number(f.endedAt) || 0;
    out.force.by = String(f.by || '');
    out.force.message = String(f.message || '').slice(0, 200);
    out.updatedAt = Number(raw.updatedAt) || 0;
    out.updatedBy = String(raw.updatedBy || '');
    return out;
  }

  /* ── state ── */
  const state = {
    mode: 'desktop',
    optimization: defaultOptimization(),
    optDocLoaded: false,
    optChunk: { manual: { sig: '', shown: 0, total: 0 }, activity: { sig: '', shown: 0, total: 0 }, shares: { sig: '', shown: 0, total: 0 } },
    lang: 'en',
    cookieId: '',
    user: null,
    role: 'none',
    profile: null,
    siteControl: { readOnly: false, lockdown: false, autoApproveSignup: false, dailyShareLimit: 5, maintenanceMessage: '' },
    taxonomy: { categories: {}, shells: {} },
    gradeNames: {},
    trustedDomains: {},
    loadedGrade: null,
    view: 'manual',
    activeTab: 'manual',
    posts: [],
    postsLoaded: false,
    postsError: '',
    postsErrorKind: '',
    postsErrorUrl: '',
    postsAttemptKey: '',
    postsKey: null,
    postsLoading: false,
    roleLoaded: false,
    profileLoaded: false,
    loadedRole: null,
    selectedPost: null,
    shareBanner: null,
    filters: { q: '', category: 'all', shell: 'all' },
    activityTab: 'codes',
    activity: { codes: [], views: [], redirects: [], loaded: false },
    shareLinks: {},
    myQuota: {},
    authMode: 'signin',
    authBusy: false,
    draft: null,
    draftErrors: [],
    editingPost: null,
    listenerProfileUser: null,
    shareRoute: null,
    shareTracked: null,
    access: 'loading',
    profileLangApplied: false,
  };
  const DEFAULT_SC = { readOnly: false, lockdown: false, autoApproveSignup: false, dailyShareLimit: 5, maintenanceMessage: '' };

  /* ── expose bootstrap for desktop.js / mobile.js ── */
  window.WM = { state, boot: boot, t: t, gradeOf: gradeOf, gradeNameOf: gradeNameOf, myGrade: myGrade };

  /* ── toast & modal ── */
  function toast(msg, kind) {
    const root = $('#toastRoot');
    if (!root) return;
    const el = document.createElement('div');
    el.className = 'toast' + (kind ? ' ' + kind : '');
    el.textContent = msg;
    root.appendChild(el);
    setTimeout(() => { try { el.remove(); } catch (e) {} }, 2400);
  }
  function openModal(inner, opts) {
    const root = $('#modalRoot');
    root.innerHTML = '<div class="modal-backdrop" data-backdrop><div class="modal' + ((opts && opts.wide) ? ' wide' : '') + '" role="dialog" aria-modal="true">' + inner + '</div></div>';
    const backdrop = $('.modal-backdrop', root);
    backdrop.addEventListener('click', (e) => { if (e.target === backdrop) closeModal(); });
  }
  function closeModal() { const root = $('#modalRoot'); if (root) root.innerHTML = ''; }

  /* ── copy ── */
  function fallbackCopy(text) {
    const ta = document.createElement('textarea');
    ta.value = text; ta.setAttribute('readonly', '');
    ta.style.position = 'fixed'; ta.style.top = '-1000px'; ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
    ta.remove();
    return ok;
  }
  async function copyText(text) {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch (e) { /* fall through */ }
    return fallbackCopy(text);
  }
  async function copyWithButton(text, btn, labelEl) {
    const ok = await copyText(text);
    if (btn) {
      btn.classList.add('copied');
      const lbl = labelEl || btn.querySelector('.copy-label');
      const orig = lbl ? lbl.textContent : '';
      if (lbl) lbl.textContent = t('post.copiedToast');
      setTimeout(() => { btn.classList.remove('copied'); if (lbl) lbl.textContent = orig; }, 1600);
    }
    toast(t('post.copiedToast'), 'green');
    return ok;
  }

  /* ── logging ── */
  function currentRoleName() {
    if (!state.user) return 'anon';
    if (state.role === 'admin') return 'admin';
    if (state.role === 'subadmin') return 'subadmin';
    return 'user';
  }
  function logAction(action, targetType, targetId, metaObj) {
    try {
      const data = {
        actorUid: state.user ? state.user.uid : '',
        actorEmail: state.user ? (state.user.email || '') : '',
        actorRole: currentRoleName(),
        action: String(action || '').slice(0, 60),
        targetType: String(targetType || '').slice(0, 40),
        targetId: String(targetId === undefined || targetId === null ? '' : targetId).slice(0, 128),
        meta: JSON.stringify(metaObj || {}).slice(0, 4000),
        userAgent: ua400(),
        cookieId: state.cookieId,
        createdAt: Date.now(),
      };
      fdb.collection('logs').add(data).catch(() => {});
    } catch (e) { /* logging must never break the UI */ }
  }

  /* ── i18n apply ── */
  function applyStaticI18n() {
    document.title = t('doc.title');
    $$('[data-i18n]').forEach((el) => { el.textContent = t(el.getAttribute('data-i18n')); });
    $$('[data-i18n-attr]').forEach((el) => {
      const spec = el.getAttribute('data-i18n-attr') || '';
      spec.split(',').forEach((pair) => {
        const bits = pair.split(':');
        if (bits.length === 2) el.setAttribute(bits[0].trim(), t(bits[1].trim()));
      });
    });
    const heroText = $('#authHeroText'); if (heroText) heroText.textContent = t('auth.hero');
    renderBanners();
    renderProfileUI();
  }
  function setLang(lang, persist) {
    state.lang = (lang === 'ko') ? 'ko' : 'en';
    setCookie('wm_lang', state.lang, 31536000);
    try { localStorage.setItem('wm_lang', state.lang); } catch (e) {}
    if (persist !== false && state.user && state.profile && state.profile.lang !== state.lang) {
      fdb.collection('users').doc(state.user.uid).update({ lang: state.lang, lastSeenAt: Date.now(), lastUserAgent: ua400() }).catch(() => {});
    }
    applyStaticI18n();
    rerenderCurrentView();
  }
  function setViewMode(mode) {
    const m = (mode === 'desktop' || mode === 'mobile') ? mode : 'auto';
    setCookie('wm_view_mode', m, 31536000);
    try { localStorage.setItem('wm_view_mode', m); } catch (e) {}
    const params = new URLSearchParams(location.search).toString();
    const target = (m === 'desktop') ? 'desktop.html' : (m === 'mobile') ? 'mobile.html' : 'index.html';
    location.href = target + (params ? '?' + params : '') + (location.hash || '');
  }

  /* ── banners & profile UI ── */
  function renderBanners() {
    const sc = state.siteControl;
    const ro = $('#bannerReadOnly');
    if (ro) { ro.hidden = !sc.readOnly; ro.textContent = t(state.role === 'admin' ? 'banner.readOnlyAdmin' : 'banner.readOnly'); }
    const lk = $('#bannerLockdown');
    if (lk) {
      const isStaff = state.role === 'admin' || state.role === 'subadmin';
      lk.hidden = !(sc.lockdown && isStaff);
      lk.textContent = t(state.role === 'admin' ? 'banner.lockdownAdmin' : 'banner.lockdownStaff');
    }
  }
  function renderProfileUI() {
    const name = state.profile ? (state.profile.displayName || (state.user && state.user.email) || t('profile.guest')) : (state.user ? state.user.email : t('profile.guest'));
    const pn = $('#profileName'); if (pn) pn.textContent = name;
    const pi = $('#profileInitial'); if (pi) pi.textContent = String(name || 'G').trim().charAt(0).toUpperCase() || 'G';
    const pmName = $('#pmName'); if (pmName) pmName.textContent = name || '—';
    const pmEmail = $('#pmEmail'); if (pmEmail) pmEmail.textContent = state.user ? (state.user.email || '') : '—';
    const pmRole = $('#pmRole');
    if (pmRole) {
      if (state.user) {
        const r = state.role === 'admin' ? 'admin' : state.role === 'subadmin' ? 'subadmin' : 'user';
        pmRole.innerHTML = '<span class="role-badge ' + r + '">' + esc(t('profile.role.' + r)) + '</span>';
      } else pmRole.innerHTML = '';
    }
    const pmGrade = $('#pmGrade');
    if (pmGrade) {
      if (state.user) {
        const g = myGrade();
        pmGrade.innerHTML = '<span class="grade-badge">' + esc(t('profile.gradeOf', { g: g, name: gradeNameOf(g) })) + '</span>';
        pmGrade.setAttribute('data-grade', String(g));
      } else { pmGrade.innerHTML = ''; pmGrade.removeAttribute('data-grade'); }
    }
    const pw = $('#pmChangePw'); if (pw) pw.hidden = !state.user;
    const so = $('#pmSignOut'); if (so) so.hidden = !state.user;
    const adminTab = $('#adminTab'); if (adminTab) adminTab.hidden = !(state.role === 'admin' || state.role === 'subadmin');
    $$('#pmLangToggle .pm-opt').forEach((b) => b.classList.toggle('active', b.getAttribute('data-lang') === state.lang));
    let curMode = 'auto';
    try { curMode = localStorage.getItem('wm_view_mode') || getCookie('wm_view_mode') || 'auto'; } catch (e) {}
    $$('#pmViewToggle .pm-opt').forEach((b) => b.classList.toggle('active', b.getAttribute('data-viewmode') === curMode));
    renderOptUI();
  }

  /* ── optimization: effective level, batching, progressive rendering ── */
  function optLevelLabel(lv) {
    if (lv === 'custom') return t('opt.custom');
    return t('opt.' + (OPT_LEVELS.indexOf(lv) >= 0 ? lv : 'medium'));
  }
  function optForceActive() {
    return !!(state.optimization && state.optimization.force && state.optimization.force.active);
  }
  function userOptLevel() {
    let v = '';
    try { v = localStorage.getItem('wm_opt_level') || ''; } catch (e) {}
    if (OPT_LEVELS.indexOf(v) >= 0) return v;
    const d = state.optimization && state.optimization.defaultLevel;
    return OPT_LEVELS.indexOf(d) >= 0 ? d : 'medium';
  }
  function setUserOptLevel(level) { try { localStorage.setItem('wm_opt_level', level); } catch (e) {} }
  function optEffectiveLevel() {
    const f = (state.optimization && state.optimization.force) || {};
    if (f.active) return f.mode === 'custom' ? 'custom' : (OPT_LEVELS.indexOf(f.level) >= 0 ? f.level : 'medium');
    return userOptLevel();
  }
  function optBatchFor(tab) {
    const o = state.optimization;
    const f = o.force || {};
    const lv = optEffectiveLevel();
    const tk = OPT_TABS.indexOf(tab) >= 0 ? tab : 'manual';
    if (lv === 'custom') {
      const c = (f.custom && typeof f.custom === 'object') ? f.custom : {};
      return { initial: optClamp(c[tk + 'Initial'], 10), page: optClamp(c[tk + 'Page'], 10), unlimited: false, level: 'custom', forced: true };
    }
    if (lv === 'off') return { initial: Infinity, page: Infinity, unlimited: true, level: 'off', forced: !!f.active };
    const p = (o.presets && o.presets[lv]) || defaultOptimization().presets.medium;
    return { initial: optClamp(p[tk + 'Initial'], 10), page: optClamp(p[tk + 'Page'], 10), unlimited: false, level: lv, forced: !!f.active };
  }
  function optResetChunk(kind) {
    const st = state.optChunk[kind];
    if (st) { st.sig = ''; st.shown = 0; st.total = 0; }
  }
  function optResetAllChunks() { OPT_TABS.forEach(optResetChunk); }
  function optSlice(kind, items, sigExtra) {
    const b = optBatchFor(kind);
    const st = state.optChunk[kind] || (state.optChunk[kind] = { sig: '', shown: 0, total: 0 });
    const firstId = items.length ? (items[0].id || '') : '';
    const lastId = items.length ? (items[items.length - 1].id || '') : '';
    const sig = [kind, optEffectiveLevel(), b.initial, b.page, sigExtra || '', items.length, firstId, lastId].join('|');
    if (b.unlimited) {
      st.sig = sig; st.shown = items.length; st.total = items.length;
      return { list: items, shown: items.length, total: items.length, hasMore: false, batch: b };
    }
    if (st.sig !== sig) { st.sig = sig; st.shown = Math.min(b.initial, items.length); }
    st.shown = Math.max(1, Math.min(st.shown, items.length));
    st.total = items.length;
    return { list: items.slice(0, st.shown), shown: st.shown, total: items.length, hasMore: st.shown < items.length, batch: b };
  }
  function optFooterHtml(kind, s) {
    const b = s.batch;
    if (b.unlimited) return '';
    const nextN = Math.min(b.page, Math.max(0, s.total - s.shown));
    return '<div class="opt-foot" data-opt-foot="' + kind + '">' +
      '<div class="opt-count" id="optCount-' + kind + '">' + esc(s.hasMore ? t('opt.showing', { shown: s.shown, total: s.total }) : t('opt.showingAll', { total: s.total })) + '</div>' +
      (s.hasMore ? ('<button class="btn small opt-more-btn" type="button" data-opt-more="' + kind + '">' + esc(t('opt.loadMore', { n: nextN })) + '</button>' +
        '<div class="opt-sentinel" id="optSentinel-' + kind + '" data-opt-sentinel="' + kind + '" aria-hidden="true"></div>') : '') +
      '</div>';
  }
  let optObserver = null;
  function optArmSentinel(kind) {
    if (typeof IntersectionObserver === 'undefined') return;
    if (!optObserver) {
      optObserver = new IntersectionObserver(function (entries) {
        entries.forEach(function (en) {
          if (en.isIntersecting) {
            const k = en.target.getAttribute('data-opt-sentinel');
            if (k) optLoadMore(k);
          }
        });
      }, { root: null, rootMargin: '0px', threshold: 0.01 });
    }
    const el = document.getElementById('optSentinel-' + kind);
    if (el) optObserver.observe(el);
  }
  function optLoadMore(kind) {
    const st = state.optChunk[kind];
    if (!st) return;
    const b = optBatchFor(kind);
    if (b.unlimited || st.shown >= st.total) return;
    st.shown = Math.min(st.total, st.shown + Math.max(1, b.page));
    if (kind === 'manual' && state.view === 'manual') renderManual();
    else if (kind === 'activity' && state.view === 'activity') renderActivity();
    else if (kind === 'shares' && state.view === 'shares') renderShares();
  }
  function renderOptUI() {
    const lv = optEffectiveLevel();
    const forced = optForceActive();
    const lvKey = lv === 'custom' ? 'custom' : lv;
    $$('#pmOptToggle .pm-opt').forEach((b) => {
      b.classList.toggle('active', b.getAttribute('data-opt-level') === lvKey);
      b.classList.toggle('locked', forced);
      b.disabled = forced;
      b.setAttribute('aria-disabled', forced ? 'true' : 'false');
    });
    const lock = $('#pmOptLock'); if (lock) lock.hidden = !forced;
    const notice = $('#optNotice');
    if (notice) {
      if (state.access !== 'ok') { notice.hidden = true; }
      else {
        notice.hidden = false;
        const f = state.optimization.force || {};
        if (forced) {
          let txt = lv === 'custom' ? t('opt.forcedByCustom') : t('opt.forcedBy', { level: optLevelLabel(lv) });
          if (f.message) txt += ' · ' + t('opt.forcedMsg', { msg: f.message });
          notice.className = 'opt-notice forced';
          notice.textContent = txt;
        } else {
          notice.className = 'opt-notice';
          notice.textContent = t('opt.status', { level: optLevelLabel(lv) });
        }
      }
    }
    if (document.body) document.body.classList.toggle('wm-opt-chunked', lv !== 'off');
  }
  function attachOptimizationListener() {
    fdb.collection('optimization').doc('main').onSnapshot((snap) => {
      state.optimization = snap.exists ? normalizeOptimization(snap.data()) : defaultOptimization();
      state.optDocLoaded = true;
      renderOptUI();
      if (state.access === 'ok') rerenderCurrentView();
    }, () => {
      // fail-safe: missing/denied config → built-in defaults
      state.optimization = defaultOptimization();
      state.optDocLoaded = true;
      renderOptUI();
      if (state.access === 'ok') rerenderCurrentView();
    });
  }

  /* ── views ── */
  const ALL_VIEWS = ['view-lockdown', 'view-auth', 'view-gate', 'view-manual', 'view-post', 'view-create', 'view-activity', 'view-shares', 'view-notfound'];
  function showView(id) {
    ALL_VIEWS.forEach((v) => { const el = document.getElementById(v); if (el) el.hidden = (v !== id); });
  }
  function setActiveTab(tab) {
    state.activeTab = tab;
    $$('#mainTabs .tab').forEach((el) => el.classList.toggle('active', el.getAttribute('data-tab') === tab));
  }
  function setHash(h) {
    try { history.replaceState(null, '', location.pathname + location.search + (h || '')); } catch (e) {}
  }
  function rerenderCurrentView() {
    if (state.access !== 'ok') { renderAccessScreen(); return; }
    if (state.view === 'manual') { renderManual(); }
    else if (state.view === 'post' && state.selectedPost) { renderPostDetail(state.selectedPost, state.shareBanner ? { share: state.shareBanner } : {}); }
    else if (state.view === 'create') { renderEditor(); }
    else if (state.view === 'activity') { renderActivity(); }
    else if (state.view === 'shares') { renderShares(); }
  }

  /* ── access screening ── */
  function computeAccess() {
    const sc = state.siteControl;
    const role = state.role;
    const isStaff = role === 'admin' || role === 'subadmin';
    if (sc.lockdown && !isStaff) return 'lockdown';
    if (!state.user) return 'auth';
    if (role === 'admin') return 'ok';
    const p = state.profile;
    if (!p) return 'loading';
    if (p.status === 'pending') return 'pending';
    if (p.status === 'rejected') return 'rejected';
    const r = p.restrictions || {};
    if (r.banned) return 'banned';
    if ((r.timeoutUntil || 0) > Date.now()) return 'timeout';
    if (p.status !== 'approved') return 'pending';
    return 'ok';
  }
  function renderAccessScreen() {
    const access = state.access;
    if (access === 'lockdown') {
      showView('view-lockdown');
      const msgEl = $('#lockdownMessage');
      if (msgEl) msgEl.textContent = state.siteControl.maintenanceMessage || t('lockdown.defaultMessage');
      setActiveTab('');
      return;
    }
    if (access === 'auth') {
      if (state.shareRoute) { handleShareRoute(state.shareRoute); return; }
      showView('view-auth');
      setActiveTab('');
      return;
    }
    if (access === 'loading') { return; }
    if (access === 'pending' || access === 'rejected' || access === 'banned' || access === 'timeout') {
      showView('view-gate');
      setActiveTab('');
      const icon = $('#gateIcon'), title = $('#gateTitle'), text = $('#gateText');
      if (access === 'pending') { icon.textContent = '⏳'; title.textContent = t('gate.pendingTitle'); text.textContent = t('gate.pendingText'); }
      if (access === 'rejected') { icon.textContent = '⛔'; title.textContent = t('gate.rejectedTitle'); text.textContent = t('gate.rejectedText'); }
      if (access === 'banned') { icon.textContent = '🚫'; title.textContent = t('gate.bannedTitle'); text.textContent = t('gate.bannedText'); }
      if (access === 'timeout') {
        icon.textContent = '⏱'; title.textContent = t('gate.timeoutTitle');
        text.textContent = t('gate.timeoutText', { time: fmtDate((state.profile.restrictions || {}).timeoutUntil || 0) });
      }
      return;
    }
    // ok → restore current view
    if (state.view === 'post' && state.selectedPost) { showView('view-post'); }
    else if (state.view === 'create') { showView('view-create'); }
    else if (state.view === 'activity') { showView('view-activity'); renderActivity(); }
    else if (state.view === 'shares') { showView('view-shares'); ensureShareData(); renderShares(); }
    else { state.view = 'manual'; showView('view-manual'); setActiveTab('manual'); if (state.postsLoaded) renderManual(); else maybeLoadPosts(); }
  }
  function evaluateAccess() {
    const next = computeAccess();
    const prev = state.access;
    state.access = next;
    if (next === 'ok' && prev !== 'ok') {
      renderProfileUI();
      renderBanners();
      ensureShareData();
      if (state.postsLoaded) rerenderCurrentView();
      maybeLoadPosts();
      // if user opened an explicit deep link while loading, honor it
      applyDeepLinkOnce();
      return;
    }
    if (next === 'ok') { renderProfileUI(); renderBanners(); maybeLoadPosts(); return; }
    renderProfileUI();
    renderBanners();
    renderAccessScreen();
  }

  /* ── deep links ── */
  let deepLinkApplied = false;
  function applyDeepLinkOnce() {
    if (deepLinkApplied) return;
    deepLinkApplied = true;
    const postParam = state.pendingPostId;
    if (postParam) { state.pendingPostId = null; openPost(postParam); }
  }

  /* ── data: posts ── */
  function postsErrorKindOf(e) {
    const code = String((e && e.code) || '');
    const msg = String((e && e.message) || e || '');
    if (code === 'failed-precondition' || /requires an index|failed-precondition/i.test(msg)) return 'index';
    if (code === 'permission-denied' || /PERMISSION_DENIED|permission-denied/i.test(msg)) return 'denied';
    return 'generic';
  }
  function postsErrorUrlOf(e) {
    const m = String((e && e.message) || '').match(/https:\/\/console\.firebase\.google\.com[^\s"'<>]+/);
    return m ? m[0] : '';
  }
  function postsErrorTitleKey(kind) {
    return kind === 'index' ? 'manual.loadErrorIndexTitle' : kind === 'denied' ? 'manual.loadErrorDeniedTitle' : 'manual.loadErrorGenericTitle';
  }
  function postsErrorTextKey(kind) {
    return kind === 'index' ? 'manual.loadErrorIndexText' : kind === 'denied' ? 'manual.loadErrorDeniedText' : 'manual.loadErrorGenericText';
  }
  // Query identity: uid + role + grade. The posts query changes when role or grade changes
  // (admin uses a single-field query; non-admins add minGrade <= myGrade()), so a role/profile
  // listener that arrives late must trigger a reload instead of leaving a stale/errored list.
  function postsQueryKey() {
    return (state.user ? state.user.uid : '') + '|' + state.role + '|' + myGrade();
  }
  async function loadPosts(opts) {
    if (!state.user) return;
    if (opts && opts.force) { state.postsAttemptKey = ''; state.postsKey = null; }
    if (state.postsLoading) return;
    const g = myGrade();
    const role = state.role;
    const key = postsQueryKey();
    state.postsAttemptKey = key;
    state.postsLoading = true;
    state.postsError = '';
    state.postsErrorKind = '';
    state.postsErrorUrl = '';
    try {
      let q = fdb.collection('posts').where('deleted', '==', false);
      if (role !== 'admin') q = q.where('minGrade', '<=', g);
      const snap = await q.get();
      state.posts = snap.docs.map((d) => Object.assign({ id: d.id }, d.data()))
        .filter((p) => canViewPost(p))
        .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
      state.loadedGrade = g;
      state.loadedRole = role;
      state.postsKey = key;
      state.postsLoaded = true;
    } catch (e) {
      const kind = postsErrorKindOf(e);
      const url = postsErrorUrlOf(e);
      console.error('[WM] loadPosts failed (' + kind + ')', e);
      if (url) console.error('[WM] Missing Firestore composite index — create it here: ' + url);
      state.postsError = String((e && e.message) || e || 'unknown error');
      state.postsErrorKind = kind;
      state.postsErrorUrl = url;
      state.postsLoaded = true; // show the error state instead of looping
      toast(t(postsErrorTitleKey(kind)), 'red');
    }
    state.postsLoading = false;
    if (state.view === 'manual' && state.access === 'ok') renderManual();
  }
  function retryPosts() {
    state.postsError = '';
    state.postsErrorKind = '';
    state.postsErrorUrl = '';
    state.postsAttemptKey = '';
    state.postsKey = null;
    state.postsLoading = false;
    loadPosts({ force: true });
  }
  async function getPost(id) {
    const cached = state.posts.find((p) => p.id === id);
    if (cached) { state.lastGetState = 'ok'; return cached; }
    try {
      const snap = await fdb.collection('posts').doc(id).get();
      if (snap.exists) { state.lastGetState = 'ok'; return Object.assign({ id: snap.id }, snap.data()); }
      state.lastGetState = 'missing';
      return null;
    } catch (e) {
      state.lastGetState = (e && e.code === 'permission-denied') ? 'denied' : 'missing';
    }
    return null;
  }
  function maybeReloadPostsForGrade() {
    maybeLoadPosts();
  }
  // Waits until BOTH roles/{uid} and users/{uid} have resolved before the first posts query,
  // so an admin is never queried with the non-admin (deleted == false AND minGrade <= 1) shape
  // while roleUnsub is still in flight. After an error, a role/grade change (new query key) or
  // the Retry button reloads; the same failed key is not retried in a loop.
  function maybeLoadPosts() {
    if (state.access !== 'ok' || !state.user) return;
    if (!state.roleLoaded || !state.profileLoaded) return;
    if (state.postsLoading) return;
    const key = postsQueryKey();
    if (state.postsKey === key && !state.postsError) return;
    if (state.postsAttemptKey === key && state.postsError) return;
    loadPosts();
  }
  function postTitle(p) { return state.lang === 'ko' ? (p.title_ko || p.title_en || '') : (p.title_en || p.title_ko || ''); }
  function postSummary(p) { return state.lang === 'ko' ? (p.summary_ko || p.summary_en || '') : (p.summary_en || p.summary_ko || ''); }
  function postBody(p) { return state.lang === 'ko' ? (p.body_ko || p.body_en || '') : (p.body_en || p.body_ko || ''); }
  function blockLabel(b) { return state.lang === 'ko' ? (b.label_ko || b.label_en || '') : (b.label_en || b.label_ko || ''); }
  function postMatches(p, q) {
    if (!q) return true;
    const needle = q.toLowerCase();
    const parts = [p.id, p.title_en, p.title_ko, p.summary_en, p.summary_ko, p.category, p.authorName].concat(p.tags || []);
    (p.codeBlocks || []).forEach((b) => { parts.push(b.label_en, b.label_ko, b.code, b.recoveryCode); });
    (p.toolLinks || []).forEach((tl) => { parts.push(tl.name, tl.desc_en, tl.desc_ko, tl.url); });
    (p.qa || []).forEach((qa) => { parts.push(qa.q_en, qa.q_ko, qa.a_en, qa.a_ko); });
    return parts.some((x) => String(x || '').toLowerCase().indexOf(needle) >= 0);
  }

  /* ── render manual ── */
  function renderManual() {
    showView('view-manual');
    setActiveTab('manual');
    const catWrap = $('#filterCategory'), shellWrap = $('#filterShell'), grid = $('#postGrid'), empty = $('#manualEmpty'), countEl = $('#searchCount');
    if (!grid) return;
    const optFoot = $('#manualOptFoot');
    const errorBox = $('#manualError'), errorTitle = $('#manualErrorTitle'), errorText = $('#manualErrorText');
    const errorLinkWrap = $('#manualErrorLinkWrap'), errorLink = $('#manualErrorLink'), errorDetail = $('#manualErrorDetail');
    if (state.postsError) {
      grid.innerHTML = '';
      if (optFoot) optFoot.innerHTML = '';
      if (empty) empty.hidden = true;
      if (catWrap) catWrap.innerHTML = '';
      if (shellWrap) shellWrap.innerHTML = '';
      if (countEl) countEl.textContent = '';
      if (errorBox) {
        errorBox.hidden = false;
        if (errorTitle) errorTitle.textContent = t(postsErrorTitleKey(state.postsErrorKind));
        if (errorText) errorText.textContent = t(postsErrorTextKey(state.postsErrorKind));
        if (errorLinkWrap) errorLinkWrap.hidden = !state.postsErrorUrl;
        if (errorLink) {
          if (state.postsErrorUrl) { errorLink.textContent = t('manual.indexLinkLabel'); errorLink.href = state.postsErrorUrl; }
          else { errorLink.textContent = ''; errorLink.removeAttribute('href'); }
        }
        if (errorDetail) errorDetail.textContent = state.postsError || '';
      }
      return;
    }
    if (errorBox) errorBox.hidden = true;
    const catIds = ['all'].concat(taxActiveIds('categories'));
    state.posts.forEach((p) => {
      const c = p.category; if (!c || catIds.indexOf(c) >= 0) return;
      const map = state.taxonomy.categories || {};
      if (Object.prototype.hasOwnProperty.call(map, c)) return; // soft-removed -> hidden from pills
      if (DEFAULT_TAXONOMY.categories.some((d) => d.id === c)) return;
      catIds.push(c); // legacy free-text value kept filterable
    });
    if (catWrap) {
      catWrap.innerHTML = catIds.map((c) => '<button class="pill' + (state.filters.category === c ? ' active' : '') + '" data-cat="' + escAttr(c) + '">' + esc(c === 'all' ? t('manual.catAll') : catLabel(c)) + '</button>').join('');
    }
    const shellIds = ['all'].concat(taxActiveIds('shells'));
    state.posts.forEach((p) => {
      const s = p.shell; if (!s || shellIds.indexOf(s) >= 0) return;
      const map = state.taxonomy.shells || {};
      if (Object.prototype.hasOwnProperty.call(map, s)) return;
      if (DEFAULT_TAXONOMY.shells.some((d) => d.id === s)) return;
      shellIds.push(s);
    });
    if (shellWrap) {
      shellWrap.innerHTML = shellIds.map((s) => '<button class="pill shell-' + escAttr(s) + (state.filters.shell === s ? ' active' : '') + '" data-shell="' + escAttr(s) + '">' + esc(s === 'all' ? t('manual.shellAll') : shellLabel(s)) + '</button>').join('');
    }
    const q = (state.filters.q || '').trim();
    const filtered = state.posts.filter((p) => {
      if (!canViewPost(p)) return false;
      if (state.filters.category !== 'all' && p.category !== state.filters.category) return false;
      if (state.filters.shell !== 'all' && p.shell !== state.filters.shell) return false;
      return postMatches(p, q);
    });
    if (countEl) countEl.textContent = t('manual.count', { n: filtered.length });
    const si = $('#searchInput');
    if (si && si.value !== state.filters.q) si.value = state.filters.q;
    const sc = $('#searchClear'); if (sc) sc.hidden = !state.filters.q;
    if (!filtered.length) {
      grid.innerHTML = '';
      if (optFoot) optFoot.innerHTML = '';
      if (empty) empty.hidden = false;
      const hint = $('#manualEmptyHint');
      if (hint) {
        const showHint = state.posts.length === 0 && !q && state.filters.category === 'all' && state.filters.shell === 'all' && state.role !== 'admin';
        hint.hidden = !showHint;
        if (showHint) hint.textContent = t('manual.emptyGradeHint');
      }
      return;
    }
    if (empty) empty.hidden = true;
    const chunk = optSlice('manual', filtered, [q, state.filters.category, state.filters.shell, state.role, myGrade()].join('~'));
    grid.innerHTML = chunk.list.map((p) => {
      const tags = (p.tags || []).slice(0, 4).map((tg) => '<span class="tag-chip">#' + esc(tg) + '</span>').join('');
      return '<article class="post-card" data-id="' + escAttr(p.id) + '" tabindex="0">' +
        '<div class="post-card-top"><span class="badge cat">' + esc(catLabel(p.category || 'general')) + '</span>' +
        '<span class="badge ' + escAttr(p.shell || 'cmd') + '">' + esc(shellLabel(p.shell || 'cmd')) + '</span>' + gradeBadgeHtml(p) + '</div>' +
        '<h3 class="post-card-title">' + esc(postTitle(p)) + '</h3>' +
        '<p class="post-card-summary">' + esc(postSummary(p)) + '</p>' +
        '<div class="post-card-foot"><span>' + esc(t('post.views', { n: p.viewCount || 0 })) + ' · ' + esc(t('post.copies', { n: p.copyCount || 0 })) + '</span><span>' + tags + '</span></div>' +
        '</article>';
    }).join('');
    if (optFoot) {
      optFoot.innerHTML = optFooterHtml('manual', chunk);
      optArmSentinel('manual');
    }
    renderOptUI();
  }

  /* ── post detail rendering ── */
  function highlightCode(code) {
    const lines = String(code === undefined || code === null ? '' : code).split('\n');
    return lines.map((line) => {
      const trimmed = line.trim();
      const lead = line.slice(0, line.length - line.trimStart().length);
      if (!trimmed) return '';
      if (/^rem(\s|$)/i.test(trimmed) || trimmed.charAt(0) === '#' || trimmed.indexOf('::') === 0 || trimmed.indexOf('<!--') === 0) {
        return esc(line).replace(/^(\s*)/, '$1');
      }
      const tokens = trimmed.split(/(\s+)/);
      let firstWord = true;
      const out = tokens.map((tok) => {
        if (/^\s+$/.test(tok) || tok === '') return tok;
        let cls = '';
        if (firstWord) { firstWord = false; cls = 'tk-cmd'; }
        else if (/^[{][A-Za-z0-9-]+[}]$/.test(tok) || /^%[A-Za-z0-9_]+%$/.test(tok)) cls = 'tk-var';
        else if (/^["']/.test(tok)) cls = 'tk-str';
        else if (/^--?[A-Za-z]/.test(tok) || /^\/[A-Za-z]/.test(tok)) cls = 'tk-flag';
        else if (/^[A-Za-z]:\\/.test(tok) || tok.indexOf('\\') >= 0) cls = 'tk-path';
        else if (/^<[/!?]?[A-Za-z]/.test(tok)) cls = 'tk-str';
        else if (/^[0-9]+([.,][0-9]+)*$/.test(tok)) cls = 'tk-num';
        else if (/^['"][^'"]*['"]$/.test(tok)) cls = 'tk-str';
        return cls ? '<span class="' + cls + '">' + esc(tok) + '</span>' : esc(tok);
      }).join('');
      return lead + out;
    }).join('\n');
  }
  function inlineMd(escaped) {
    return escaped
      .replace(/`([^`]+)`/g, '<code class="inline-code">$1</code>')
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  }
  function renderBody(text) {
    const raw = String(text || '').replace(/\r\n/g, '\n');
    const lines = raw.split('\n');
    let html = '';
    let listType = null; // 'ul' | 'ol'
    let inFence = false;
    let fenceBuf = [];
    let paraBuf = [];
    const flushPara = () => {
      if (paraBuf.length) { html += '<p>' + inlineMd(esc(paraBuf.join(' '))) + '</p>'; paraBuf = []; }
    };
    const closeList = () => { if (listType) { html += '</' + listType + '>'; listType = null; } };
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (/^```/.test(line.trim())) {
        flushPara(); closeList();
        if (!inFence) { inFence = true; fenceBuf = []; }
        else { inFence = false; html += '<pre class="code-pre" style="border:1px solid var(--border);border-radius:10px;margin:0 0 12px">' + esc(fenceBuf.join('\n')) + '</pre>'; fenceBuf = []; }
        continue;
      }
      if (inFence) { fenceBuf.push(line); continue; }
      const trimmed = line.trim();
      if (!trimmed) { flushPara(); closeList(); continue; }
      if (/^#{3,4}\s+/.test(trimmed)) {
        flushPara(); closeList();
        const isH3 = /^###\s/.test(trimmed) && !/^####\s/.test(trimmed);
        html += (isH3 ? '<h3>' : '<h4>') + inlineMd(esc(trimmed.replace(/^#{3,4}\s+/, ''))) + (isH3 ? '</h3>' : '</h4>');
        continue;
      }
      if (/^[-*]\s+/.test(trimmed)) {
        flushPara();
        if (listType !== 'ul') { closeList(); html += '<ul>'; listType = 'ul'; }
        html += '<li>' + inlineMd(esc(trimmed.replace(/^[-*]\s+/, ''))) + '</li>';
        continue;
      }
      const om = trimmed.match(/^(\d+)\.\s+(.*)$/);
      if (om) {
        flushPara();
        if (listType !== 'ol') { closeList(); html += '<ol>'; listType = 'ol'; }
        html += '<li>' + inlineMd(esc(om[2])) + '</li>';
        continue;
      }
      closeList();
      paraBuf.push(trimmed);
    }
    if (inFence && fenceBuf.length) html += '<pre class="code-pre">' + esc(fenceBuf.join('\n')) + '</pre>';
    flushPara(); closeList();
    return html;
  }

  function recoveryBadgeHtml(opt, code, copyAttr) {
    if (opt === 'recoverable') {
      return '<div class="rec-row"><span class="rec-label">' + esc(t('post.recoveryLabel')) + '</span>' +
        '<span class="rec-code">💡 ' + esc(code) + '</span>' +
        '<button class="copy-btn" data-copy-rec="' + escAttr(code) + '" type="button"><span class="copy-label">' + esc(t('common.copy')) + '</span></button></div>';
    }
    if (opt === 'irreversible') {
      return '<div class="rec-row"><span class="rec-label">' + esc(t('post.recoveryLabel')) + '</span><span class="rec-code irreversible">⛔ ' + esc(t('post.recoveryIrreversible')) + '</span></div>';
    }
    return '<div class="rec-row"><span class="rec-label">' + esc(t('post.recoveryLabel')) + '</span><span class="rec-code none">' + esc(t('post.recoveryNone')) + '</span></div>';
  }

  function canEditPost(p) {
    if (!state.user || !state.profile) return false;
    if (state.role === 'admin') return true; // admin: unrestricted — no readOnly/lockdown/flag gate
    if (state.siteControl.readOnly || state.siteControl.lockdown) return false;
    const r = state.profile.restrictions || {};
    if (state.profile.status !== 'approved' || r.banned || r.canEditOwn === false || (r.timeoutUntil || 0) > Date.now()) return false;
    return p.authorUid === state.user.uid;
  }
  function canDeleteOwnPost(p) {
    if (state.role === 'admin') return !!state.user; // admin bypass
    return canEditPost(p) && state.siteControl && !state.siteControl.readOnly && !state.siteControl.lockdown;
  }

  function renderPostDetail(post, opts) {
    opts = opts || {};
    const root = $('#postDetail');
    if (!root) return;
    showView('view-post');
    setActiveTab(state.activeTab === 'activity' || state.activeTab === 'shares' ? state.activeTab : 'manual');
    const share = opts.share || null;
    const blocks = post.codeBlocks || [];
    const tools = post.toolLinks || [];
    const confer = post.confer || [];
    const qa = post.qa || [];
    let html = '<div class="post-wrap" data-post-id="' + escAttr(post.id) + '">';
    html += '<div class="post-topbar"><button class="btn ghost small" id="postBackBtn" type="button">← ' + esc(t('post.back')) + '</button><div class="post-actions">';
    if (canEditPost(post)) html += '<button class="btn small" id="postEditBtn" type="button">✎ ' + esc(t('post.edit')) + '</button>';
    if (canDeleteOwnPost(post)) html += '<button class="btn small danger" id="postDeleteBtn" type="button">🗑 ' + esc(t('post.delete')) + '</button>';
    html += '<button class="btn small primary" id="postShareBtn" type="button">🔗 ' + esc(t('post.share')) + '</button>';
    html += '</div></div>';
    if (share) {
      html += '<div class="share-banner">🔗 <span>' + esc(t('share.banner')) + ' · ' + esc(t('share.createdBy', { name: share.link && share.link.creatorName ? share.link.creatorName : (share.link ? String(share.link.creatorUid || '').slice(0, 12) : '') })) + '</span></div>';
    }
    html += '<header class="post-header">';
    html += '<div class="post-card-top"><span class="badge cat">' + esc(catLabel(post.category || 'general')) + '</span><span class="badge ' + escAttr(post.shell || 'cmd') + '">' + esc(shellLabel(post.shell || 'cmd')) + '</span>' + gradeBadgeHtml(post) + '</div>';
    html += '<h1 class="post-title">' + esc(postTitle(post)) + '</h1>';
    html += '<p class="post-summary">' + esc(postSummary(post)) + '</p>';
    html += '<div class="post-meta"><span>' + esc(t('post.by', { name: post.authorName || 'JJY' })) + '</span><span>' + esc(t('post.updated', { date: fmtDateShort(post.updatedAt || post.createdAt) })) + '</span><span id="postViewCount">' + esc(t('post.views', { n: post.viewCount || 0 })) + '</span><span id="postCopyCount">' + esc(t('post.copies', { n: post.copyCount || 0 })) + '</span></div>';
    if ((post.tags || []).length) html += '<div class="post-tags">' + post.tags.map((tg) => '<span class="tag-chip">#' + esc(tg) + '</span>').join('') + '</div>';
    html += '</header>';
    html += '<div class="post-body">' + renderBody(postBody(post)) + '</div>';
    if (confer.length) {
      html += '<div style="margin:16px 0 4px"><button class="cf-btn" id="cfBtn" type="button">📎 ' + esc(t('post.cfButton')) + ' <span class="cf-count">' + confer.length + '</span></button></div>';
    }
    if (blocks.length) {
      html += '<h3 class="post-section-title">' + esc(t('post.codeTitle')) + '</h3>';
      blocks.forEach((b, i) => {
        html += '<div class="code-card" data-block="' + i + '">';
        html += '<div class="code-head"><span class="code-dots"><i></i><i></i><i></i></span><span class="code-label">' + esc(blockLabel(b) || ('#' + (i + 1))) + '</span>' +
          '<span class="code-shell-badge ' + escAttr(b.shell || 'cmd') + '">' + esc(shellLabel(b.shell || 'cmd')) + '</span>' +
          '<button class="copy-btn" type="button" data-copy-code="' + i + '"><span class="copy-label">' + esc(t('common.copy')) + '</span></button></div>';
        html += '<pre class="code-pre">' + highlightCode(b.code || '') + '</pre>';
        html += '<div class="code-recovery">' + recoveryBadgeHtml(b.recoveryOption || 'none', b.recoveryCode || '') + '</div>';
        html += '</div>';
      });
    }
    if (tools.length) {
      html += '<h3 class="post-section-title">' + esc(t('post.toolsTitle')) + '</h3><div class="tool-links">';
      tools.forEach((tl, i) => {
        const desc = state.lang === 'ko' ? (tl.desc_ko || tl.desc_en || '') : (tl.desc_en || tl.desc_ko || '');
        html += '<button class="tool-link-btn" type="button" data-tool-idx="' + i + '"><span class="tool-link-ico">🔗</span><span class="tool-link-body"><span class="tool-link-name">' + esc(tl.name || tl.url) + '</span><span class="tool-link-desc">' + esc(desc) + '</span></span><span class="tool-link-arrow">↗</span></button>';
      });
      html += '</div>';
    }
    if (qa.length) {
      html += '<h3 class="post-section-title">' + esc(t('post.qaTitle')) + '</h3><div class="qa-list">';
      qa.forEach((item, i) => {
        const q = state.lang === 'ko' ? (item.q_ko || item.q_en || '') : (item.q_en || item.q_ko || '');
        const a = state.lang === 'ko' ? (item.a_ko || item.a_en || '') : (item.a_en || item.a_ko || '');
        html += '<div class="qa-item" data-qa="' + i + '"><button class="qa-q" type="button" data-qa-toggle="' + i + '" aria-expanded="false"><span>' + esc(q) + '</span><span class="qa-arrow">▾</span></button><div class="qa-a">' + esc(a) + '</div></div>';
      });
      html += '</div>';
    }
    html += '</div>';
    root.innerHTML = html;

    /* bindings */
    const back = $('#postBackBtn', root);
    if (back) back.addEventListener('click', () => { state.shareBanner = null; state.selectedPost = null; navigateTab('manual'); });
    const editBtn = $('#postEditBtn', root);
    if (editBtn) editBtn.addEventListener('click', () => startEditPost(post));
    const delBtn = $('#postDeleteBtn', root);
    if (delBtn) delBtn.addEventListener('click', () => softDeleteOwnPost(post));
    const shareBtn = $('#postShareBtn', root);
    if (shareBtn) shareBtn.addEventListener('click', () => createShare(post));
    const cfBtn = $('#cfBtn', root);
    if (cfBtn) cfBtn.addEventListener('click', () => openConferModal(post));
    $$('[data-copy-code]', root).forEach((btn) => {
      btn.addEventListener('click', async () => {
        const idx = Number(btn.getAttribute('data-copy-code'));
        const b = blocks[idx];
        if (!b) return;
        await copyWithButton(b.code || '', btn, btn.querySelector('.copy-label'));
        logCodeCopy(post, b);
      });
    });
    $$('[data-copy-rec]', root).forEach((btn) => {
      btn.addEventListener('click', async () => {
        const txt = btn.getAttribute('data-copy-rec') || '';
        await copyWithButton(txt, btn, btn.querySelector('.copy-label'));
      });
    });
    $$('[data-tool-idx]', root).forEach((btn) => {
      btn.addEventListener('click', () => {
        const tl = tools[Number(btn.getAttribute('data-tool-idx'))];
        if (tl) openExternalLink(tl.url, tl.name || tl.url, { post: post, linkKind: 'tool', linkLabel: tl.name || tl.url });
      });
    });
    $$('[data-qa-toggle]', root).forEach((btn) => {
      btn.addEventListener('click', () => {
        const item = btn.closest('.qa-item');
        const open = item.classList.toggle('open');
        btn.setAttribute('aria-expanded', open ? 'true' : 'false');
      });
    });
  }

  function logCodeCopy(post, block) {
    if (!state.user) return;
    const uid = state.user.uid;
    const entry = {
      postId: post.id, postTitle: postTitle(post).slice(0, 300), code: block.code || '',
      shell: block.shell || 'cmd', recoveryOption: block.recoveryOption || 'none',
      recoveryCode: block.recoveryCode || '', copiedAt: Date.now(), userAgent: ua400(), cookieId: state.cookieId,
    };
    fdb.collection('users').doc(uid).collection('activity_codes').add(entry).catch((e) => console.warn('[WM] activity_codes write failed', e));
    post.copyCount = (post.copyCount || 0) + 1;
    fdb.collection('posts').doc(post.id).update({ copyCount: post.copyCount }).catch(() => {});
    const cc = $('#postCopyCount'); if (cc) cc.textContent = t('post.copies', { n: post.copyCount });
    logAction('code.copy', 'code', post.id, { shell: entry.shell, recoveryOption: entry.recoveryOption });
  }
  function recordView(post, shareId) {
    if (!state.user) return;
    const uid = state.user.uid;
    const entry = { postId: post.id, postTitle: postTitle(post).slice(0, 300), shareId: shareId || '', viewedAt: Date.now(), userAgent: ua400(), cookieId: state.cookieId };
    fdb.collection('users').doc(uid).collection('activity_views').add(entry).catch((e) => console.warn('[WM] activity_views write failed', e));
    const nextCount = (post.viewCount || 0) + 1;
    post.viewCount = nextCount;
    fdb.collection('posts').doc(post.id).update({ viewCount: nextCount }).catch(() => {});
    const vc = $('#postViewCount'); if (vc) vc.textContent = t('post.views', { n: nextCount });
    logAction('post.view', 'post', post.id, shareId ? { shareId } : {});
  }

  async function openPost(postId, opts) {
    opts = opts || {};
    const post = await getPost(postId);
    if (!post) {
      if (state.lastGetState === 'denied') { showGradeRestricted(); return; }
      showNotFound(t('post.notFoundTitle'), t('post.notFoundText'));
      return;
    }
    if (post.deleted) { showNotFound(t('post.notFoundTitle'), t('post.notFoundText')); return; }
    if (!canViewPost(post)) { showGradeRestricted(); return; }
    state.selectedPost = post;
    state.shareBanner = null;
    state.view = 'post';
    state.activeTab = (state.activeTab === 'activity' || state.activeTab === 'shares') ? state.activeTab : 'manual';
    showView('view-post');
    setActiveTab(state.activeTab || 'manual');
    renderPostDetail(post, {});
    setHash('#post=' + post.id);
    if (!opts.skipLog) recordView(post, '');
  }

  async function softDeleteOwnPost(post) {
    if (!state.user) return;
    const now = Date.now();
    try {
      await fdb.collection('posts').doc(post.id).update({ deleted: true, deletedAt: now, deletedBy: state.user.uid, updatedAt: now });
      post.deleted = true;
      logAction('post.delete', 'post', post.id, { soft: true });
      toast(t('post.deletedToast'), 'green');
      state.posts = state.posts.filter((p) => p.id !== post.id);
      optResetChunk('manual');
      state.selectedPost = null;
      state.view = 'manual';
      renderManual();
      setHash('');
    } catch (e) {
      toast(t('auth.errGeneric'), 'red');
    }
  }

  /* ── external link policy: AdGuard-style allow/block rules with scopes ──
     Rule docs live at trustedDomains/main/hosts/{host}__{scope} with
       policy: 'trusted' (Allow) | 'blocked' (Block)
       scope : 'exact' (host only) | 'subdomains_only' | 'include_subdomains' (host + subdomains)
     Precedence (must match admin Rule Tester):
       1. exact match beats any subdomain match
       2. among subdomain matches, the longest matching parent host wins
       3. same specificity: blocked beats trusted (fail-safe)
       4. otherwise deterministic (exact > subdomains_only > include_subdomains, then doc id)
     Unmatched → ordinary trust warning popup. Fail-safe: empty rule map = warn on everything. */
  function parseExternalUrl(url) {
    try {
      const raw = String(url === undefined || url === null ? '' : url).trim();
      if (!raw) return null;
      const u = new URL(raw);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
      const host = String(u.hostname || '').toLowerCase().replace(/\.+$/, '');
      if (!host) return null;
      return { url: raw, host: host };
    } catch (e) { return null; }
  }
  function domainRulePattern(policy, host, scope) {
    const prefix = policy === 'trusted' ? '@@' : '';
    if (scope === 'subdomains_only') return prefix + '*.' + host;
    if (scope === 'include_subdomains') return prefix + '||' + host + '^';
    return prefix + '=' + host;
  }
  function resolveDomainRule(host) {
    const rules = state.trustedDomains || {};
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
  function openExternalWindow(u) {
    try {
      const w = window.open(u, '_blank', 'noopener,noreferrer');
      if (w) { try { w.opener = null; } catch (e) {} }
    } catch (e) { /* popup blocked */ }
  }
  function recordRedirect(info, meta, opts) {
    meta = meta || {};
    const post = meta.post;
    const targetId = (post && post.id) || info.host;
    const entry = {
      postId: post ? String(post.id || '').slice(0, 128) : '',
      postTitle: post ? postTitle(post).slice(0, 300) : '',
      url: String(info.url || '').slice(0, 1000),
      host: String(info.host || '').slice(0, 253),
      linkKind: meta.linkKind || 'external',
      linkLabel: String(meta.linkLabel || meta.name || '').slice(0, 200),
      trusted: !!opts.trusted, blocked: !!opts.blocked,
      policy: opts.policy, redirectMode: opts.redirectMode,
      matchedRule: String(opts.matchedRule || '').slice(0, 300),
      redirectedAt: Date.now(), userAgent: ua400(), cookieId: state.cookieId,
    };
    if (state.user) {
      const uid = state.user.uid;
      fdb.collection('users').doc(uid).collection('activity_redirects').add(entry).catch((e) => console.warn('[WM] activity_redirects write failed', e));
      if (state.view === 'activity' && state.activityTab === 'redirects') { try { loadActivity(); } catch (e) {} }
    }
    const logMeta = { url: String(info.url || '').slice(0, 200), host: info.host, linkKind: entry.linkKind, trusted: !!opts.trusted, blocked: !!opts.blocked, policy: opts.policy, redirectMode: opts.redirectMode, matchedRule: opts.matchedRule || '' };
    if (opts.redirectMode === 'blocked') logAction('link.redirect_blocked', 'link', targetId, logMeta);
    else logAction('link.redirect', 'link', targetId, logMeta);
  }
  function openBlockedModal(info, name, meta, rule) {
    const isAdminUser = state.role === 'admin';
    const pattern = domainRulePattern(rule.policy, rule.rule.host, rule.rule.scope);
    openModal(
      '<div class="modal-head"><h3>⛔ ' + esc(t('trust.blockedTitle')) + '</h3><button class="modal-close" type="button" data-close>✕</button></div>' +
      '<div class="modal-body" style="text-align:center">' +
      '<div class="trust-icon">⛔</div>' +
      '<div class="trust-text-ko">관리자에 의해 차단된 도메인입니다.</div>' +
      '<p class="trust-text-en">This domain is blocked by the administrator.</p>' +
      '<div class="trust-url">' + esc(info.url) + '</div>' +
      '<div class="mono blocked-rule" style="margin-top:8px;color:var(--muted)">' + esc(pattern) + ' · ' + esc(info.host) + '</div>' +
      '</div>' +
      '<div class="modal-foot"><button class="btn ghost" type="button" data-close>' + esc(t('common.close')) + '</button>' +
      (isAdminUser ? '<button class="btn danger" type="button" id="blockedOverrideBtn">' + esc(t('trust.adminOverride')) + '</button>' : '') +
      '</div>'
    );
    const ov = $('#blockedOverrideBtn');
    if (ov) ov.addEventListener('click', () => {
      logAction('security.external_link_opened', 'toolLink', info.url.slice(0, 128), { name: name || '', host: info.host, adminOverride: true });
      openExternalWindow(info.url);
      recordRedirect(info, meta || {}, { trusted: false, blocked: true, policy: 'blocked', redirectMode: 'admin_override', matchedRule: rule.id });
      closeModal();
    });
  }
  function openExternalLink(url, name, meta) {
    meta = meta || {};
    const info = parseExternalUrl(url);
    if (!info) { toast(t('trust.invalidUrl'), 'red'); return; }
    const rule = resolveDomainRule(info.host);
    if (rule && rule.policy === 'trusted') {
      logAction('security.external_link_opened', 'toolLink', info.url.slice(0, 128), { name: name || '', host: info.host, trusted: true });
      openExternalWindow(info.url);
      recordRedirect(info, meta, { trusted: true, blocked: false, policy: 'trusted', redirectMode: 'direct', matchedRule: rule.id });
      return;
    }
    if (rule && rule.policy === 'blocked') {
      recordRedirect(info, meta, { trusted: false, blocked: true, policy: 'blocked', redirectMode: 'blocked', matchedRule: rule.id });
      openBlockedModal(info, name, meta, rule);
      return;
    }
    openTrustModal(info.url, name, meta, info);
  }

  /* ── trust warning modal ── */
  function openTrustModal(url, name, meta, infoArg) {
    const info = infoArg || parseExternalUrl(url);
    const continueLabel = state.lang === 'ko' ? '그래도 이동' : 'Continue anyway';
    openModal(
      '<div class="modal-head"><h3>' + esc(t('trust.title')) + '</h3><button class="modal-close" type="button" data-close>✕</button></div>' +
      '<div class="modal-body" style="text-align:center">' +
      '<div class="trust-icon">⚠️</div>' +
      '<div class="trust-text-ko">이 사이트는 정재윤 (Jeong Jae Yun) 이 신뢰하지 않았습니다.</div>' +
      '<p class="trust-text-en">This site is not trusted by Jeong Jae Yun.</p>' +
      '<div class="trust-url">' + esc(url) + '</div>' +
      '</div>' +
      '<div class="modal-foot"><button class="btn ghost" type="button" data-close>' + esc(t('trust.cancel')) + '</button>' +
      '<button class="btn primary" type="button" id="trustContinueBtn" data-url="' + escAttr(url) + '" data-name="' + escAttr(name || '') + '">' + esc(continueLabel) + '</button></div>'
    );
    const cont = $('#trustContinueBtn');
    if (cont) cont.addEventListener('click', () => {
      const u = cont.getAttribute('data-url') || '';
      const nm = cont.getAttribute('data-name') || '';
      logAction('security.external_link_opened', 'toolLink', u.slice(0, 128), { name: nm });
      openExternalWindow(u);
      if (info) recordRedirect(info, meta || {}, { trusted: false, blocked: false, policy: 'unlisted', redirectMode: 'confirmed', matchedRule: '' });
      closeModal();
    });
  }

  /* ── confer modal ── */
  function openConferModal(post) {
    const confer = post.confer || [];
    let body = '';
    confer.forEach((c, i) => {
      const part = state.lang === 'ko' ? (c.part_ko || c.part_en || '') : (c.part_en || c.part_ko || '');
      body += '<div class="cf-item"><div class="cf-item-title">' + esc(c.title || '') + '</div>' +
        (part ? '<div class="cf-item-part"><b>' + esc(t('cf.part')) + ':</b> ' + esc(part) + '</div>' : '') +
        '<div class="cf-item-url">' + esc(c.url || '') + '</div>' +
        '<button class="btn small" type="button" data-cf-open="' + i + '" data-url="' + escAttr(c.url || '') + '" data-name="' + escAttr(c.title || '') + '">' + esc(t('cf.open')) + ' ↗</button></div>';
    });
    if (!body) body = '<p class="gate-text">—</p>';
    openModal('<div class="modal-head"><h3>📎 ' + esc(t('cf.title')) + '</h3><button class="modal-close" type="button" data-close>✕</button></div><div class="modal-body">' + body + '</div>');
    $$('[data-cf-open]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const url = btn.getAttribute('data-url');
        const nm = btn.getAttribute('data-name');
        closeModal();
        if (url) openExternalLink(url, nm, { post: post, linkKind: 'confer', linkLabel: nm || url });
      });
    });
  }

  /* ── share creation / share modal ── */
  function shareUrl(id) {
    const base = location.origin + location.pathname.replace(/[^/]*$/, '');
    return base + 'share?id=' + encodeURIComponent(id);
  }
  async function createShare(post) {
    if (!state.user || !state.profile) { toast(t('post.shareBlocked'), 'red'); return; }
    const isAdmin = state.role === 'admin';
    const isStaff = isAdmin || state.role === 'subadmin';
    // Admin bypasses EVERY gate (readOnly, lockdown, restrictions, dailyShareLimit).
    // Subadmin keeps the eligibility checks but has NO dailyShareLimit cap.
    if (!isAdmin && (state.siteControl.readOnly || state.siteControl.lockdown)) {
      toast(t('toast.blockedReadOnly'), 'red');
      logAction('security.share_blocked', 'post', post.id, { reason: state.siteControl.readOnly ? 'readOnly' : 'lockdown' });
      return;
    }
    if (!isAdmin) {
      const r = state.profile.restrictions || {};
      if (state.profile.status !== 'approved' || r.banned || r.canShare === false || (r.timeoutUntil || 0) > Date.now()) {
        toast(t('post.shareBlocked'), 'red');
        return;
      }
    }
    const uid = state.user.uid;
    const limit = Number(state.siteControl.dailyShareLimit === undefined || state.siteControl.dailyShareLimit === null ? 5 : state.siteControl.dailyShareLimit);
    // Share quota: ONE doc per user, shareQuota/{uid} = { dayStart, quotaDate, count, lastShareId }.
    // Each increment atomically names the single share link id it authorises (lastShareId); the rules
    // only let that exact link be created, so the daily limit cannot be skipped or re-faked.
    const quotaRef = fdb.collection('shareQuota').doc(uid);
    let used = 0;
    let incremented = false;
    let shareId = '';
    let quotaDate = '';
    for (let attempt = 0; attempt < 3 && !incremented; attempt++) {
      const attemptNow = Date.now();
      const dayStart = shareDayStart(attemptNow);
      quotaDate = shareDayLabel(attemptNow);
      let snap = null;
      try { snap = await quotaRef.get(); } catch (e) { snap = null; }
      const cur = snap && snap.exists ? (snap.data() || {}) : null;
      const sameDay = !!(cur && Number(cur.dayStart) === dayStart);
      used = sameDay ? Number(cur.count || 0) : 0;
      // Staff (admin + subadmin): never block on the daily limit — usage is still tracked for analytics.
      if (!isStaff && used >= limit) {
        toast(t('share.quotaReached'), 'red');
        logAction('security.share_quota_exceeded', 'post', post.id, { used: used, limit: limit });
        return;
      }
      const nextId = 'sh_' + randomId(12);
      const quota = { dayStart: dayStart, quotaDate: quotaDate, count: used + 1, lastShareId: nextId };
      try {
        if (cur) await quotaRef.update(quota);
        else await quotaRef.set(quota);
        incremented = true;
        shareId = nextId;
      } catch (e) {
        if (attempt === 2) {
          toast(t('auth.errGeneric'), 'red');
          logAction('security.share_create_denied', 'post', post.id, { code: String(e && e.code ? e.code : e) });
          return;
        }
      }
    }
    if (!incremented) return;
    const now = Date.now();
    const link = { creatorUid: uid, postId: post.id, createdAt: now, deleted: false, deletedAt: 0, deletedBy: '', clickCount: 0, quotaDate: quotaDate };
    try {
      await fdb.collection('shareLinks').doc(shareId).set(link);
    } catch (e) {
      toast(t('auth.errGeneric'), 'red');
      logAction('security.share_create_denied', 'post', post.id, { code: String(e && e.code ? e.code : e) });
      return;
    }
    logAction('share.create', 'shareLink', shareId, { postId: post.id });
    openShareModal(shareUrl(shareId), used + 1, limit, isStaff);
  }
  function openShareModal(url, used, limit, unlimited) {
    openModal(
      '<div class="modal-head"><h3>🔗 ' + esc(t('share.title')) + '</h3><button class="modal-close" type="button" data-close>✕</button></div>' +
      '<div class="modal-body">' +
      '<div class="field"><label>' + esc(t('share.linkLabel')) + '</label><div class="share-link-box"><input type="text" id="shareUrlInput" readonly value="' + escAttr(url) + '"><button class="btn primary" type="button" id="shareCopyBtn">📋 ' + esc(t('share.copy')) + '</button></div></div>' +
      (used !== undefined ? '<p class="gate-text" style="margin:10px 0 0;font-size:12.5px">' + esc(unlimited ? t('share.quotaInfoUnlimited', { used: used, limit: limit }) : t('share.quotaInfo', { used: used, limit: limit })) + '</p>' : '') +
      '</div>'
    );
    const cp = $('#shareCopyBtn');
    if (cp) cp.addEventListener('click', async () => { await copyWithButton(url, cp, null); });
  }

  /* ── share link route ── */
  async function handleShareRoute(shareId) {
    state.shareRoute = shareId;
    state.access = state.access || 'auth';
    if (state.access === 'lockdown') { renderAccessScreen(); return; }
    let link = null;
    try { const snap = await fdb.collection('shareLinks').doc(shareId).get(); if (snap.exists) link = snap.data(); } catch (e) { link = null; }
    if (!link) { showNotFound(t('share.notFoundTitle'), t('share.notFoundText')); return; }
    if (link.deleted) { showNotFound(t('share.deletedTitle'), t('share.deletedText')); return; }
    let post = null;
    let postDenied = false;
    try {
      const ps = await fdb.collection('posts').doc(link.postId).get();
      if (ps.exists) post = Object.assign({ id: ps.id }, ps.data());
    } catch (e) { post = null; postDenied = !!(e && e.code === 'permission-denied'); }
    if (!post) {
      if (postDenied) { showGradeRestricted('share'); return; }
      showNotFound(t('share.notFoundTitle'), t('share.notFoundText')); return;
    }
    if (post.deleted) { showNotFound(t('share.notFoundTitle'), t('share.notFoundText')); return; }
    if (!canViewPost(post)) { showGradeRestricted('share'); return; }
    // tracking (once per share id per page load)
    if (state.shareTracked !== shareId) {
      state.shareTracked = shareId;
      try { await fdb.collection('shareLinks').doc(shareId).update({ clickCount: (Number(link.clickCount) || 0) + 1 }); } catch (e) {}
      try {
        await fdb.collection('shareVisits').add({
          shareId: shareId, postId: link.postId, creatorUid: link.creatorUid,
          visitorUid: state.user ? state.user.uid : '', cookieId: state.cookieId,
          visitedAt: Date.now(), userAgent: ua400(), referrer: String(document.referrer || '').slice(0, 500),
        });
      } catch (e) { console.warn('[WM] shareVisits write failed', e); }
      if (state.user) {
        logAction('share.visit', 'shareLink', shareId, { postId: link.postId });
        recordView(post, shareId);
      }
    }
    state.selectedPost = post;
    state.shareBanner = { shareId: shareId, link: link };
    state.view = 'post';
    showView('view-post');
    renderPostDetail(post, { share: state.shareBanner });
    setHash('#post=' + post.id);
  }

  /* ── not found view ── */
  function showNotFound(title, text) {
    showView('view-notfound');
    const tt = $('#notFoundTitle'), tx = $('#notFoundText');
    if (tt) tt.textContent = title;
    if (tx) tx.textContent = text;
  }
  function showGradeRestricted(kind) {
    const g = myGrade();
    const share = kind === 'share';
    showNotFound(
      t(share ? 'share.gradeRestrictedTitle' : 'post.gradeRestrictedTitle'),
      t(share ? 'share.gradeRestrictedText' : 'post.gradeRestrictedText', { g: g, name: gradeNameOf(g) })
    );
  }

  /* ── activity view ── */
  async function loadActivity() {
    if (!state.user) return;
    const uid = state.user.uid;
    state.activity = { codes: [], views: [], redirects: [], loaded: true, readable: {} };
    try {
      const cs = await fdb.collection('users').doc(uid).collection('activity_codes').get();
      state.activity.codes = cs.docs.map((d) => Object.assign({ id: d.id }, d.data())).filter((x) => x.deleted !== true).sort((a, b) => (b.copiedAt || 0) - (a.copiedAt || 0));
    } catch (e) { console.warn('[WM] activity_codes list failed — check Firestore rules:', e); state.activity.codes = []; }
    try {
      const vs = await fdb.collection('users').doc(uid).collection('activity_views').get();
      state.activity.views = vs.docs.map((d) => Object.assign({ id: d.id }, d.data())).filter((x) => x.deleted !== true).sort((a, b) => (b.viewedAt || 0) - (a.viewedAt || 0));
    } catch (e) { console.warn('[WM] activity_views list failed — check Firestore rules:', e); state.activity.views = []; }
    try {
      const rs = await fdb.collection('users').doc(uid).collection('activity_redirects').get();
      state.activity.redirects = rs.docs.map((d) => Object.assign({ id: d.id }, d.data())).filter((x) => x.deleted !== true).sort((a, b) => (b.redirectedAt || 0) - (a.redirectedAt || 0));
    } catch (e) { console.warn('[WM] activity_redirects list failed — check Firestore rules:', e); state.activity.redirects = []; }
    // My Activity lists only posts the viewer can still read (grade visibility / not deleted).
    const ids = {};
    state.activity.codes.concat(state.activity.views, state.activity.redirects || []).forEach((x) => { if (x.postId) ids[x.postId] = 1; });
    const idList = Object.keys(ids);
    const readable = {};
    for (let i = 0; i < idList.length; i++) {
      const id = idList[i];
      const c = state.posts.find((p) => p.id === id);
      if (c && !c.deleted && canViewPost(c)) { readable[id] = true; continue; }
      try {
        const snap = await fdb.collection('posts').doc(id).get();
        if (snap.exists) {
          const pp = Object.assign({ id: snap.id }, snap.data());
          readable[id] = (!pp.deleted && canViewPost(pp));
        } else readable[id] = false;
      } catch (e) { readable[id] = false; }
    }
    state.activity.readable = readable;
    if (state.view === 'activity') renderActivity();
  }
  function redirectBadgeHtml(r) {
    const mode = r.redirectMode || 'confirmed';
    if (mode === 'direct') return '<span class="badge recoverable">' + esc(t('activity.redirTrusted')) + '</span>';
    if (mode === 'blocked') return '<span class="badge irreversible">' + esc(t('activity.redirBlocked')) + '</span>';
    if (mode === 'admin_override') return '<span class="badge grade">' + esc(t('activity.redirAdminOverride')) + '</span>';
    return '<span class="badge tool">' + esc(t('activity.redirConfirmed')) + '</span>';
  }
  function renderActivity() {
    showView('view-activity');
    setActiveTab('activity');
    $$('#activitySubtabs .subtab').forEach((b) => b.classList.toggle('active', b.getAttribute('data-acttab') === state.activityTab));
    const root = $('#activityRoot');
    if (!root) return;
    const readableMap = state.activity.readable || null;
    const actVisible = (x) => !readableMap || readableMap[x.postId] !== false;
    if (state.activityTab === 'codes') {
      const list = (state.activity.codes || []).filter(actVisible);
      if (!list.length) { root.innerHTML = '<div class="empty-state"><div class="empty-icon">📋</div><p>' + esc(t('activity.emptyCodes')) + '</p></div>'; return; }
      const chunk = optSlice('activity', list, 'codes');
      root.innerHTML = chunk.list.map((c) => {
        let recHtml = '';
        if (c.recoveryOption === 'recoverable') {
          recHtml = '<div class="act-box rec"><div class="act-box-label">' + esc(t('activity.recoveryLabel')) + '</div><div class="act-rec-code">💡 ' + esc(c.recoveryCode || '') + '</div></div>';
        } else if (c.recoveryOption === 'irreversible') {
          recHtml = '<div class="act-box rec bad"><div class="act-box-label">' + esc(t('activity.recoveryLabel')) + '</div><div class="act-rec-code">⛔ ' + esc(t('activity.irreversible')) + '</div></div>';
        } else {
          recHtml = '<div class="act-box"><div class="act-box-label">' + esc(t('activity.recoveryLabel')) + '</div><div class="act-rec-code" style="color:var(--muted);font-family:var(--sans)">' + esc(t('activity.none')) + '</div></div>';
        }
        return '<div class="activity-card" data-code-id="' + escAttr(c.id) + '">' +
          '<div class="activity-head"><button class="activity-post-link" type="button" data-open-post="' + escAttr(c.postId) + '">' + esc(c.postTitle || c.postId) + '</button><span>' + esc(fmtDate(c.copiedAt)) + '</span></div>' +
          '<div class="activity-cols">' +
          '<div class="act-box"><div class="act-box-label">' + esc(t('activity.copiedCode')) + ' · ' + esc(c.shell || 'cmd') + '</div><pre class="act-code">' + esc(c.code || '') + '</pre></div>' +
          recHtml + '</div></div>';
      }).join('') + optFooterHtml('activity', chunk);
      optArmSentinel('activity');
    } else if (state.activityTab === 'redirects') {
      const list = (state.activity.redirects || []).slice();
      if (!list.length) { root.innerHTML = '<div class="empty-state"><div class="empty-icon">↗</div><p>' + esc(t('activity.emptyRedirects')) + '</p></div>'; return; }
      const chunk = optSlice('activity', list, 'redirects');
      root.innerHTML = chunk.list.map((r) => {
        const badge = redirectBadgeHtml(r);
        const kindLabel = r.linkKind === 'tool' ? 'tool' : r.linkKind === 'confer' ? 'confer' : 'external';
        return '<div class="activity-card" data-redirect-id="' + escAttr(r.id) + '" data-redirect-mode="' + escAttr(r.redirectMode || '') + '">' +
          '<div class="activity-head"><button class="activity-post-link" type="button" data-open-post="' + escAttr(r.postId) + '">' + esc(r.postTitle || r.postId || '—') + '</button><span>' + esc(fmtDate(r.redirectedAt)) + '</span></div>' +
          '<div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">' + badge +
          '<span class="tag-chip">' + esc(kindLabel) + '</span>' +
          (r.linkLabel ? '<span class="tag-chip">' + esc(r.linkLabel) + '</span>' : '') +
          '<span class="mono" style="font-size:12px">' + esc(r.host || '') + '</span></div>' +
          '<div class="mono" style="font-size:12px;color:var(--muted);word-break:break-all;margin-top:4px">' + esc(r.url || '') + '</div></div>';
      }).join('') + optFooterHtml('activity', chunk);
      optArmSentinel('activity');
    } else {
      const list = (state.activity.views || []).filter(actVisible);
      if (!list.length) { root.innerHTML = '<div class="empty-state"><div class="empty-icon">👁</div><p>' + esc(t('activity.emptyViews')) + '</p></div>'; return; }
      const chunk = optSlice('activity', list, 'views');
      root.innerHTML = chunk.list.map((v) => {
        const via = v.shareId ? '<span class="badge both">' + esc(t('activity.viaShare')) + '</span>' : '<span class="badge">' + esc(t('activity.direct')) + '</span>';
        return '<div class="activity-card" data-view-id="' + escAttr(v.id) + '">' +
          '<div class="activity-head"><button class="activity-post-link" type="button" data-open-post="' + escAttr(v.postId) + '">' + esc(v.postTitle || v.postId) + '</button><span>' + esc(fmtDate(v.viewedAt)) + '</span></div>' +
          '<div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">' + via + (v.shareId ? '<span class="tag-chip">' + esc(String(v.shareId).slice(0, 20)) + '</span>' : '') + '</div>' +
          '</div>';
      }).join('') + optFooterHtml('activity', chunk);
      optArmSentinel('activity');
    }
  }

  /* ── shares view ── */
  function detachShareListeners() {
    if (state.shareLinksUnsub) { try { state.shareLinksUnsub(); } catch (e) {} }
    if (state.quotaUnsub) { try { state.quotaUnsub(); } catch (e) {} }
    state.shareLinksUnsub = null; state.quotaUnsub = null;
    state.shareListenersAttached = false;
  }
  function ensureShareData() {
    if (state.shareListenersAttached) return;
    if (!state.user) return;
    state.shareListenersAttached = true;
    const uid = state.user.uid;
    state.shareLinksUnsub = fdb.collection('shareLinks').where('creatorUid', '==', uid).onSnapshot((snap) => {
      const map = {};
      snap.docs.forEach((d) => { map[d.id] = d.data(); });
      state.shareLinks = map;
      if (state.view === 'shares' && state.access === 'ok') renderShares();
    }, (e) => { console.error('[WM] shareLinks list failed — check Firestore rules (list must be provable from .where(creatorUid == uid)):', e); });
    state.quotaUnsub = fdb.collection('shareQuota').doc(uid).onSnapshot((snap) => {
      state.myQuota = {};
      const d = snap.exists ? (snap.data() || {}) : null;
      if (d && Number(d.dayStart) === shareDayStart()) state.myQuota[shareDayLabel()] = Number(d.count || 0);
      if (state.view === 'shares' && state.access === 'ok') renderShares();
    }, () => {});
  }
  function renderShares() {
    showView('view-shares');
    setActiveTab('shares');
    const uid = state.user ? state.user.uid : '';
    const today = shareDayLabel();
    const used = Number(state.myQuota[today] || 0);
    const limit = Number(state.siteControl.dailyShareLimit === undefined || state.siteControl.dailyShareLimit === null ? 5 : state.siteControl.dailyShareLimit);
    const qb = $('#quotaBar');
    const unlimitedShares = state.role === 'admin' || state.role === 'subadmin';
    if (qb) qb.innerHTML = (unlimitedShares ? esc(t('shares.quotaUnlimited', { used: used, limit: limit })) : esc(t('shares.quota', { used: used, limit: limit }))).replace(String(used), '<b>' + used + '</b>');
    const root = $('#sharesRoot');
    if (!root) return;
    const mine = Object.keys(state.shareLinks).map((id) => Object.assign({ id: id }, state.shareLinks[id] || {}))
      .filter((l) => l.creatorUid === uid).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    if (!mine.length) { root.innerHTML = '<div class="empty-state"><div class="empty-icon">🔗</div><p>' + esc(t('shares.empty')) + '</p></div>'; return; }
    const chunk = optSlice('shares', mine, '');
    root.innerHTML = chunk.list.map((l) => {
      const post = state.posts.find((p) => p.id === l.postId);
      const title = post ? postTitle(post) : t('shares.unknownPost');
      const url = shareUrl(l.id);
      return '<div class="share-card' + (l.deleted ? ' deleted' : '') + '" data-share-id="' + escAttr(l.id) + '">' +
        '<div class="share-card-top"><button class="share-post-title" type="button" data-open-post="' + escAttr(l.postId) + '">' + esc(title) + '</button>' +
        (l.deleted ? '<span class="badge deleted">' + esc(t('shares.deletedBadge')) + '</span>' : '<span class="badge recoverable">' + esc(t('shares.clicks', { n: l.clickCount || 0 })) + '</span>') + '</div>' +
        '<div class="share-meta"><span>' + esc(t('shares.created', { date: fmtDate(l.createdAt) })) + '</span><span>' + esc(t('shares.clicks', { n: l.clickCount || 0 })) + '</span><span>' + esc(l.id) + '</span></div>' +
        '<div class="share-actions"><span class="share-url">' + esc(url) + '</span></div>' +
        '<div class="share-actions">' +
        '<button class="btn small" type="button" data-share-copy="' + escAttr(l.id) + '">📋 ' + esc(t('shares.copy')) + '</button>' +
        '<button class="btn small" type="button" data-share-open="' + escAttr(l.id) + '">↗ ' + esc(t('shares.open')) + '</button>' +
        (l.deleted
          ? '<button class="btn small green" type="button" data-share-restore="' + escAttr(l.id) + '">♻ ' + esc(t('shares.restore')) + '</button>'
          : '<button class="btn small danger" type="button" data-share-delete="' + escAttr(l.id) + '">🗑 ' + esc(t('shares.delete')) + '</button>') +
        '</div></div>';
    }).join('') + optFooterHtml('shares', chunk);
    optArmSentinel('shares');
  }
  async function shareLinkAction(action, id) {
    if (!state.user) return;
    const now = Date.now();
    try {
      if (action === 'delete') {
        await fdb.collection('shareLinks').doc(id).update({ deleted: true, deletedAt: now, deletedBy: state.user.uid });
        logAction('share.delete', 'shareLink', id, { soft: true });
      } else if (action === 'restore') {
        await fdb.collection('shareLinks').doc(id).update({ deleted: false, deletedAt: 0, deletedBy: '' });
        logAction('share.restore', 'shareLink', id, {});
      }
    } catch (e) {
      toast(t('auth.errGeneric'), 'red');
    }
  }

  /* ── create/edit editor ── */
  function emptyDraft() {
    const cat0 = taxActiveIds('categories')[0] || 'general';
    const sh0 = taxActiveIds('shells')[0] || 'cmd';
    return {
      id: null, title_en: '', title_ko: '', summary_en: '', summary_ko: '', category: cat0, shell: sh0, tags: '', minGrade: 1,
      body_en: '', body_ko: '',
      codeBlocks: [{ id: '', label_en: '', label_ko: '', shell: sh0, code: '', recoveryOption: '', recoveryCode: '' }],
      toolLinks: [], confer: [], qa: []
    };
  }
  function draftFromPost(p) {
    const sh0 = taxActiveIds('shells')[0] || 'cmd';
    return {
      id: p.id, title_en: p.title_en || '', title_ko: p.title_ko || '', summary_en: p.summary_en || '', summary_ko: p.summary_ko || '',
      category: p.category || taxActiveIds('categories')[0] || 'general', shell: p.shell || sh0, tags: (p.tags || []).join(', '), minGrade: postMinGrade(p),
      body_en: p.body_en || '', body_ko: p.body_ko || '',
      codeBlocks: (p.codeBlocks || []).map((b) => ({ id: b.id || '', label_en: b.label_en || '', label_ko: b.label_ko || '', shell: b.shell || sh0, code: b.code || '', recoveryOption: b.recoveryOption || '', recoveryCode: b.recoveryCode || '' })),
      toolLinks: (p.toolLinks || []).map((x) => ({ name: x.name || '', url: x.url || '', desc_en: x.desc_en || '', desc_ko: x.desc_ko || '' })),
      confer: (p.confer || []).map((x) => ({ title: x.title || '', url: x.url || '', part_en: x.part_en || '', part_ko: x.part_ko || '' })),
      qa: (p.qa || []).map((x) => ({ q_en: x.q_en || '', q_ko: x.q_ko || '', a_en: x.a_en || '', a_ko: x.a_ko || '' }))
    };
  }
  function maxGradeForEditor() { return state.role === 'admin' ? 10 : myGrade(); }
  function canUseEditor() {
    if (!state.user || !state.profile) return false;
    if (state.role === 'admin') return true; // admin: unrestricted — no readOnly/lockdown/flag gate
    if (state.siteControl.readOnly) return false;
    const r = state.profile.restrictions || {};
    if (state.profile.status !== 'approved' || r.banned || r.canCreate === false || (r.timeoutUntil || 0) > Date.now()) return false;
    if (state.siteControl.lockdown) return false;
    return true;
  }
  function startNewPost() {
    state.editingPost = null;
    state.draft = emptyDraft();
    state.draftErrors = [];
    state.view = 'create';
    renderEditor();
    setHash('#view=create');
  }
  function startEditPost(post) {
    // editing an existing post: admin may edit anything; author needs canEditOwn
    state.editingPost = post;
    state.draft = draftFromPost(post);
    state.draftErrors = [];
    state.view = 'create';
    renderEditor();
    setHash('#view=create');
  }
  function editorInput(pathName, value, extra) {
    const attrs = 'data-path="' + escAttr(pathName) + '"';
    const ex = extra ? ' ' + extra : '';
    return value;
  }
  function renderEditor() {
    showView('view-create');
    setActiveTab('create');
    const root = $('#editorRoot');
    if (!root) return;
    if (!state.draft) state.draft = emptyDraft();
    const d = state.draft;
    const editing = !!state.editingPost;
    const isAdmin = state.role === 'admin';
    const blocked = editing ? !(isAdmin || canEditPost(state.editingPost)) : !canUseEditor();
    const errPaths = new Set((state.draftErrors || []).map((e) => e.path));
    const errCls = (p) => errPaths.has(p) ? ' input-error' : '';
    let html = '<div class="editor-layout"><div class="editor-form">';
    html += '<div class="page-head"><h1>' + esc(editing ? t('create.editTitle') : t('create.newTitle')) + '</h1></div>';
    if (blocked) {
      html += '<div class="validation-box">' + esc(editing ? t('create.blocked') : (state.siteControl.readOnly ? t('toast.blockedReadOnly') : (state.siteControl.lockdown ? t('toast.blockedLockdown') : t('create.blocked')))) + '</div>';
    }
    if ((state.draftErrors || []).length) {
      html += '<div class="validation-box" id="editorErrors"><b>⚠</b><ul>' + state.draftErrors.map((e) => '<li>' + esc(e.msg) + '</li>').join('') + '</ul></div>';
    }
    html += '<div class="editor-section"><h3>' + esc(t('create.basicSection')) + '</h3>';
    html += '<div class="two-col"><div class="field"><label>' + esc(t('create.titleEn')) + '</label><input type="text" maxlength="200" data-path="title_en" class="' + errCls('title_en').trim() + '" value="' + escAttr(d.title_en) + '"></div>';
    html += '<div class="field"><label>' + esc(t('create.titleKo')) + '</label><input type="text" maxlength="200" data-path="title_ko" class="' + errCls('title_ko').trim() + '" value="' + escAttr(d.title_ko) + '"></div></div>';
    html += '<div class="two-col"><div class="field"><label>' + esc(t('create.summaryEn')) + '</label><input type="text" maxlength="600" data-path="summary_en" value="' + escAttr(d.summary_en) + '"></div>';
    html += '<div class="field"><label>' + esc(t('create.summaryKo')) + '</label><input type="text" maxlength="600" data-path="summary_ko" value="' + escAttr(d.summary_ko) + '"></div></div>';
    const catActive = taxActiveIds('categories');
    const shellActive = taxActiveIds('shells');
    const catOpts = catActive.slice(); if (d.category && catOpts.indexOf(d.category) < 0) catOpts.unshift(d.category);
    const shellOpts = shellActive.slice(); if (d.shell && shellOpts.indexOf(d.shell) < 0) shellOpts.unshift(d.shell);
    html += '<div class="two-col"><div class="field"><label>' + esc(t('create.category')) + '</label><select data-path="category">' + catOpts.map((c) => '<option value="' + escAttr(c) + '"' + (d.category === c ? ' selected' : '') + '>' + esc(catLabel(c)) + (catActive.indexOf(c) < 0 ? ' (' + esc(t('create.inactive')) + ')' : '') + '</option>').join('') + '</select></div>';
    html += '<div class="field"><label>' + esc(t('create.shell')) + '</label><select data-path="shell">' + shellOpts.map((s) => '<option value="' + escAttr(s) + '"' + (d.shell === s ? ' selected' : '') + '>' + esc(shellLabel(s)) + (shellActive.indexOf(s) < 0 ? ' (' + esc(t('create.inactive')) + ')' : '') + '</option>').join('') + '</select></div></div>';
    html += '<div class="field"><label>' + esc(t('create.tags')) + ' <span style="font-weight:400;opacity:.7">— ' + esc(t('create.tagsHint')) + '</span></label><input type="text" maxlength="400" data-path="tags" value="' + escAttr(d.tags) + '"></div>';
    const visMax = maxGradeForEditor();
    const visOrig = Math.max(1, Math.min(10, parseInt(d.minGrade, 10) || 1));
    const visCur = Math.min(visOrig, visMax);
    d.minGrade = visCur;
    const visOpts = [];
    for (let n = 1; n <= visMax; n++) visOpts.push(n);
    html += '<div class="field" id="visibilityField"><label>' + esc(t('create.visibility')) + '</label><select data-path="minGrade" id="visibilitySelect" class="' + errCls('minGrade').trim() + '">' +
      visOpts.map((n) => '<option value="' + n + '"' + (visCur === n ? ' selected' : '') + '>' + esc(t('post.gradeBadge', { n: n })) + ' · ' + esc(gradeNameOf(n)) + '</option>').join('') + '</select>' +
      '<span class="panel-hint" id="visibilityHint">' + esc(t('create.visibilityHint', { n: visCur })) + '</span>' +
      (visOrig > visMax ? '<span class="panel-hint" id="visibilityClamped" data-orig="' + visOrig + '">' + esc(t('create.visibilityClamped', { orig: visOrig, g: visMax })) + '</span>' : '') + '</div>';
    html += '</div>';

    html += '<div class="editor-section"><h3>' + esc(t('create.contentSection')) + '</h3>';
    html += '<div class="field"><label>' + esc(t('create.bodyEn')) + '</label><textarea rows="7" maxlength="20000" data-path="body_en">' + esc(d.body_en) + '</textarea></div>';
    html += '<div class="field"><label>' + esc(t('create.bodyKo')) + '</label><textarea rows="7" maxlength="20000" data-path="body_ko">' + esc(d.body_ko) + '</textarea></div></div>';

    // code blocks
    html += '<div class="editor-section"><h3>' + esc(t('create.codeSection')) + ' <span class="tag-chip">' + d.codeBlocks.length + '</span></h3><div id="codeBlocksWrap">';
    d.codeBlocks.forEach((b, i) => {
      html += '<div class="block-card" data-block-index="' + i + '"><div class="block-card-head"><span class="block-card-title">' + esc(t('create.blockTitle', { n: i + 1 })) + '</span><div class="block-tools">' +
        '<button class="icon-btn" type="button" data-act="code-up" data-idx="' + i + '" title="' + esc(t('create.up')) + '">↑</button>' +
        '<button class="icon-btn" type="button" data-act="code-down" data-idx="' + i + '" title="' + esc(t('create.down')) + '">↓</button>' +
        '<button class="icon-btn danger" type="button" data-act="code-remove" data-idx="' + i + '" title="' + esc(t('create.remove')) + '">✕</button></div></div>';
      html += '<div class="two-col"><div class="field"><label>' + esc(t('create.labelEn')) + '</label><input type="text" maxlength="200" data-path="codeBlocks.' + i + '.label_en" value="' + escAttr(b.label_en) + '"></div>';
      html += '<div class="field"><label>' + esc(t('create.labelKo')) + '</label><input type="text" maxlength="200" data-path="codeBlocks.' + i + '.label_ko" value="' + escAttr(b.label_ko) + '"></div></div>';
      html += '<div class="field"><label>' + esc(t('create.codeLabel')) + '</label><textarea rows="3" class="code-input' + errCls('codeBlocks.' + i + '.code') + '" data-path="codeBlocks.' + i + '.code">' + esc(b.code) + '</textarea></div>';
      html += '<div class="two-col"><div class="field"><label>' + esc(t('create.shell')) + '</label><select data-path="codeBlocks.' + i + '.shell">' + (function () { const opts = shellActive.slice(); if (b.shell && opts.indexOf(b.shell) < 0) opts.unshift(b.shell); return opts.map((s) => '<option value="' + escAttr(s) + '"' + (b.shell === s ? ' selected' : '') + '>' + esc(shellLabel(s)) + (shellActive.indexOf(s) < 0 ? ' (' + esc(t('create.inactive')) + ')' : '') + '</option>').join(''); })() + '</select></div>';
      html += '<div class="field"><label>' + esc(t('create.recoveryOption')) + '</label><select data-path="codeBlocks.' + i + '.recoveryOption" class="' + errCls('codeBlocks.' + i + '.recoveryOption').trim() + '">' +
        '<option value=""' + (!b.recoveryOption ? ' selected' : '') + '>' + esc(t('create.recoveryPlaceholder')) + '</option>' +
        ['recoverable', 'irreversible', 'none'].map((o) => '<option value="' + o + '"' + (b.recoveryOption === o ? ' selected' : '') + '>' + esc(t('create.recovery.' + o)) + '</option>').join('') +
        '</select></div></div>';
      html += '<div class="field"><label>' + esc(t('create.recoveryCode')) + ' <span style="font-weight:400;opacity:.7">— ' + esc(t('create.recoveryCodeHint')) + '</span></label><input type="text" class="code-input' + errCls('codeBlocks.' + i + '.recoveryCode') + '" data-path="codeBlocks.' + i + '.recoveryCode" value="' + escAttr(b.recoveryCode) + '"></div>';
      html += '</div>';
    });
    html += '</div><button class="btn add-btn" type="button" data-act="code-add">' + esc(t('create.addCode')) + '</button></div>';

    // tool links
    html += '<div class="editor-section"><h3>' + esc(t('create.toolsSection')) + '</h3><div id="toolsWrap">';
    d.toolLinks.forEach((x, i) => {
      html += '<div class="block-card" data-tool-index="' + i + '"><div class="block-card-head"><span class="block-card-title">#' + (i + 1) + '</span><div class="block-tools">' +
        '<button class="icon-btn" type="button" data-act="tool-up" data-idx="' + i + '">↑</button><button class="icon-btn" type="button" data-act="tool-down" data-idx="' + i + '">↓</button>' +
        '<button class="icon-btn danger" type="button" data-act="tool-remove" data-idx="' + i + '">✕</button></div></div>';
      html += '<div class="field"><label>' + esc(t('create.toolName')) + '</label><input type="text" maxlength="120" data-path="toolLinks.' + i + '.name" value="' + escAttr(x.name) + '"></div>';
      html += '<div class="field"><label>' + esc(t('create.toolUrl')) + '</label><input type="url" maxlength="500" data-path="toolLinks.' + i + '.url" class="' + errCls('toolLinks.' + i + '.url').trim() + '" value="' + escAttr(x.url) + '"></div>';
      html += '<div class="two-col"><div class="field"><label>' + esc(t('create.toolDescEn')) + '</label><input type="text" maxlength="300" data-path="toolLinks.' + i + '.desc_en" value="' + escAttr(x.desc_en) + '"></div>';
      html += '<div class="field"><label>' + esc(t('create.toolDescKo')) + '</label><input type="text" maxlength="300" data-path="toolLinks.' + i + '.desc_ko" value="' + escAttr(x.desc_ko) + '"></div></div></div>';
    });
    html += '</div><button class="btn add-btn" type="button" data-act="tool-add">' + esc(t('create.addTool')) + '</button></div>';

    // confer
    html += '<div class="editor-section"><h3>' + esc(t('create.conferSection')) + '</h3><div id="conferWrap">';
    d.confer.forEach((x, i) => {
      html += '<div class="block-card" data-confer-index="' + i + '"><div class="block-card-head"><span class="block-card-title">#' + (i + 1) + '</span><div class="block-tools">' +
        '<button class="icon-btn" type="button" data-act="confer-up" data-idx="' + i + '">↑</button><button class="icon-btn" type="button" data-act="confer-down" data-idx="' + i + '">↓</button>' +
        '<button class="icon-btn danger" type="button" data-act="confer-remove" data-idx="' + i + '">✕</button></div></div>';
      html += '<div class="field"><label>' + esc(t('create.conferTitle')) + '</label><input type="text" maxlength="200" data-path="confer.' + i + '.title" value="' + escAttr(x.title) + '"></div>';
      html += '<div class="field"><label>' + esc(t('create.conferUrl')) + '</label><input type="url" maxlength="500" data-path="confer.' + i + '.url" class="' + errCls('confer.' + i + '.url').trim() + '" value="' + escAttr(x.url) + '"></div>';
      html += '<div class="two-col"><div class="field"><label>' + esc(t('create.conferPartEn')) + '</label><input type="text" maxlength="300" data-path="confer.' + i + '.part_en" value="' + escAttr(x.part_en) + '"></div>';
      html += '<div class="field"><label>' + esc(t('create.conferPartKo')) + '</label><input type="text" maxlength="300" data-path="confer.' + i + '.part_ko" value="' + escAttr(x.part_ko) + '"></div></div></div>';
    });
    html += '</div><button class="btn add-btn" type="button" data-act="confer-add">' + esc(t('create.addConfer')) + '</button></div>';

    // qa
    html += '<div class="editor-section"><h3>' + esc(t('create.qaSection')) + '</h3><div id="qaWrap">';
    d.qa.forEach((x, i) => {
      html += '<div class="block-card" data-qa-index="' + i + '"><div class="block-card-head"><span class="block-card-title">#' + (i + 1) + '</span><div class="block-tools">' +
        '<button class="icon-btn" type="button" data-act="qa-up" data-idx="' + i + '">↑</button><button class="icon-btn" type="button" data-act="qa-down" data-idx="' + i + '">↓</button>' +
        '<button class="icon-btn danger" type="button" data-act="qa-remove" data-idx="' + i + '">✕</button></div></div>';
      html += '<div class="two-col"><div class="field"><label>' + esc(t('create.qEn')) + '</label><input type="text" maxlength="300" data-path="qa.' + i + '.q_en" value="' + escAttr(x.q_en) + '"></div>';
      html += '<div class="field"><label>' + esc(t('create.qKo')) + '</label><input type="text" maxlength="300" data-path="qa.' + i + '.q_ko" value="' + escAttr(x.q_ko) + '"></div></div>';
      html += '<div class="two-col"><div class="field"><label>' + esc(t('create.aEn')) + '</label><textarea rows="2" maxlength="2000" data-path="qa.' + i + '.a_en">' + esc(x.a_en) + '</textarea></div>';
      html += '<div class="field"><label>' + esc(t('create.aKo')) + '</label><textarea rows="2" maxlength="2000" data-path="qa.' + i + '.a_ko">' + esc(x.a_ko) + '</textarea></div></div></div>';
    });
    html += '</div><button class="btn add-btn" type="button" data-act="qa-add">' + esc(t('create.addQa')) + '</button></div>';

    html += '<div class="editor-actions"><button class="btn primary" type="button" id="publishBtn"' + (blocked ? ' disabled' : '') + '>✓ ' + esc(editing ? t('create.save') : t('create.publish')) + '</button>' +
      '<button class="btn ghost" type="button" id="cancelEditBtn">' + esc(t('create.cancel')) + '</button></div>';
    html += '</div>'; // editor-form

    html += '<aside class="preview-pane"><div class="preview-label">' + esc(t('create.preview')) + '</div><div id="editorPreview"></div></aside>';
    html += '</div>';
    root.innerHTML = html;

    // bindings
    const form = $('.editor-form', root);
    const onEdit = () => { collectDraftFromDom(); updateVisibilityHint(); updateEditorPreview(); };
    form.addEventListener('input', onEdit);
    form.addEventListener('change', onEdit);
    root.onclick = onEditorClick;
    const pub = $('#publishBtn', root);
    if (pub) pub.addEventListener('click', publishDraft);
    const cancel = $('#cancelEditBtn', root);
    if (cancel) cancel.addEventListener('click', () => { state.draft = null; state.editingPost = null; state.draftErrors = []; if (state.selectedPost) { state.view = 'post'; renderPostDetail(state.selectedPost, state.shareBanner ? { share: state.shareBanner } : {}); } else { navigateTab('manual'); } });
    updateEditorPreview();
  }
  function onEditorClick(e) {
    const btn = e.target.closest('[data-act]');
    if (!btn) return;
    const act = btn.getAttribute('data-act');
    const idx = Number(btn.getAttribute('data-idx'));
    const d = state.draft;
    if (!d) return;
    collectDraftFromDom();
    const move = (arr, i, delta) => { const j = i + delta; if (j < 0 || j >= arr.length) return; const tmp = arr[i]; arr[i] = arr[j]; arr[j] = tmp; };
    if (act === 'code-add') d.codeBlocks.push({ id: '', label_en: '', label_ko: '', shell: 'cmd', code: '', recoveryOption: '', recoveryCode: '' });
    else if (act === 'code-remove') { if (d.codeBlocks.length > 1) d.codeBlocks.splice(idx, 1); else d.codeBlocks = [{ id: '', label_en: '', label_ko: '', shell: 'cmd', code: '', recoveryOption: '', recoveryCode: '' }]; }
    else if (act === 'code-up') move(d.codeBlocks, idx, -1);
    else if (act === 'code-down') move(d.codeBlocks, idx, 1);
    else if (act === 'tool-add') d.toolLinks.push({ name: '', url: '', desc_en: '', desc_ko: '' });
    else if (act === 'tool-remove') d.toolLinks.splice(idx, 1);
    else if (act === 'tool-up') move(d.toolLinks, idx, -1);
    else if (act === 'tool-down') move(d.toolLinks, idx, 1);
    else if (act === 'confer-add') d.confer.push({ title: '', url: '', part_en: '', part_ko: '' });
    else if (act === 'confer-remove') d.confer.splice(idx, 1);
    else if (act === 'confer-up') move(d.confer, idx, -1);
    else if (act === 'confer-down') move(d.confer, idx, 1);
    else if (act === 'qa-add') d.qa.push({ q_en: '', q_ko: '', a_en: '', a_ko: '' });
    else if (act === 'qa-remove') d.qa.splice(idx, 1);
    else if (act === 'qa-up') move(d.qa, idx, -1);
    else if (act === 'qa-down') move(d.qa, idx, 1);
    state.draftErrors = [];
    renderEditor();
  }
  function updateVisibilityHint() {
    const el = $('#visibilityHint'); if (!el || !state.draft) return;
    const n = Math.max(1, Math.min(10, parseInt(state.draft.minGrade, 10) || 1));
    el.textContent = t('create.visibilityHint', { n: n });
  }
  function setByPath(obj, pathName, value) {
    const parts = pathName.split('.');
    let cur = obj;
    for (let i = 0; i < parts.length - 1; i++) {
      const k = /^\d+$/.test(parts[i]) ? Number(parts[i]) : parts[i];
      if (cur[k] === undefined || cur[k] === null) cur[k] = /^\d+$/.test(parts[i + 1]) ? [] : {};
      cur = cur[k];
    }
    const last = /^\d+$/.test(parts[parts.length - 1]) ? Number(parts[parts.length - 1]) : parts[parts.length - 1];
    cur[last] = value;
  }
  function collectDraftFromDom() {
    const root = $('#editorRoot');
    if (!root || !state.draft) return state.draft;
    $$('[data-path]', root).forEach((el) => {
      setByPath(state.draft, el.getAttribute('data-path'), el.value);
    });
    return state.draft;
  }
  function cleanDraftForSave(d) {
    const tags = String(d.tags || '').split(',').map((s) => s.trim()).filter(Boolean).slice(0, 20);
    const clean = {
      id: d.id, title_en: String(d.title_en || '').trim(), title_ko: String(d.title_ko || '').trim(),
      summary_en: String(d.summary_en || '').trim(), summary_ko: String(d.summary_ko || '').trim(),
      category: String(d.category || '').trim(), shell: String(d.shell || '').trim(), tags: tags,
      minGrade: (() => { const n = Number(d.minGrade); return (Number.isInteger(n) && n >= 1 && n <= 10) ? n : 1; })(),
      body_en: String(d.body_en || ''), body_ko: String(d.body_ko || ''),
      codeBlocks: (d.codeBlocks || []).map((b, i) => ({
        id: String(b.id || '').trim() || ('cb' + (i + 1)),
        label_en: String(b.label_en || '').trim() || ('Block ' + (i + 1)),
        label_ko: String(b.label_ko || '').trim() || ('블록 ' + (i + 1)),
        shell: String(b.shell || '').trim(),
        code: String(b.code || ''),
        recoveryOption: b.recoveryOption,
        recoveryCode: b.recoveryOption === 'recoverable' ? String(b.recoveryCode || '').trim() : String(b.recoveryCode || '').trim(),
      })),
      toolLinks: (d.toolLinks || []).filter((x) => String(x.name || '').trim() || String(x.url || '').trim()).map((x) => ({ name: String(x.name || '').trim(), url: String(x.url || '').trim(), desc_en: String(x.desc_en || '').trim(), desc_ko: String(x.desc_ko || '').trim() })),
      confer: (d.confer || []).filter((x) => String(x.title || '').trim() || String(x.url || '').trim()).map((x) => ({ title: String(x.title || '').trim(), url: String(x.url || '').trim(), part_en: String(x.part_en || '').trim(), part_ko: String(x.part_ko || '').trim() })),
      qa: (d.qa || []).filter((x) => String(x.q_en || '').trim() || String(x.q_ko || '').trim() || String(x.a_en || '').trim() || String(x.a_ko || '').trim()).map((x) => ({ q_en: String(x.q_en || '').trim(), q_ko: String(x.q_ko || '').trim(), a_en: String(x.a_en || '').trim(), a_ko: String(x.a_ko || '').trim() })),
    };
    return clean;
  }
  function validateDraft(d) {
    const errs = [];
    if (!String(d.title_en || '').trim()) errs.push({ msg: t('create.errTitle'), path: 'title_en' });
    if (!String(d.title_ko || '').trim()) errs.push({ msg: t('create.errTitleKo'), path: 'title_ko' });
    if (taxActiveIds('categories').indexOf(d.category) < 0) errs.push({ msg: t('create.errCategory'), path: 'category' });
    if (taxActiveIds('shells').indexOf(d.shell) < 0) errs.push({ msg: t('create.errShell'), path: 'shell' });
    const mg = Number(d.minGrade);
    if (!Number.isInteger(mg) || mg < 1 || mg > maxGradeForEditor()) errs.push({ msg: t('create.errVisibility', { g: maxGradeForEditor() }), path: 'minGrade' });
    (d.codeBlocks || []).forEach((b, i) => {
      if (!String(b.code || '').trim()) errs.push({ msg: t('create.errCode', { n: i + 1 }), path: 'codeBlocks.' + i + '.code' });
      if (!b.recoveryOption) errs.push({ msg: t('create.errRecovery', { n: i + 1 }), path: 'codeBlocks.' + i + '.recoveryOption' });
      else if (b.recoveryOption === 'recoverable' && !String(b.recoveryCode || '').trim()) errs.push({ msg: t('create.errRecoveryCode', { n: i + 1 }), path: 'codeBlocks.' + i + '.recoveryCode' });
      if (taxActiveIds('shells').indexOf(b.shell) < 0) errs.push({ msg: t('create.errBlockShell', { n: i + 1 }), path: 'codeBlocks.' + i + '.shell' });
    });
    (d.toolLinks || []).forEach((x, i) => {
      if (String(x.url || '').trim() && !/^https?:\/\//i.test(String(x.url).trim())) errs.push({ msg: t('create.errToolUrl', { n: i + 1 }), path: 'toolLinks.' + i + '.url' });
    });
    (d.confer || []).forEach((x, i) => {
      if (String(x.url || '').trim() && !/^https?:\/\//i.test(String(x.url).trim())) errs.push({ msg: t('create.errConferUrl', { n: i + 1 }), path: 'confer.' + i + '.url' });
    });
    (d.qa || []).forEach((x, i) => {
      const used = String(x.q_en || '').trim() || String(x.q_ko || '').trim() || String(x.a_en || '').trim() || String(x.a_ko || '').trim();
      if (used && !(String(x.q_en || '').trim() && String(x.q_ko || '').trim() && String(x.a_en || '').trim() && String(x.a_ko || '').trim())) errs.push({ msg: t('create.errQa', { n: i + 1 }), path: 'qa.' + i + '.q_en' });
    });
    return errs;
  }
  function previewHtmlFromDraft(d) {
    const preview = {
      title_en: d.title_en || '—', title_ko: d.title_ko || '—', summary_en: d.summary_en, summary_ko: d.summary_ko,
      body_en: d.body_en, body_ko: d.body_ko, category: d.category || '', shell: d.shell || '', tags: String(d.tags || '').split(',').map((s) => s.trim()).filter(Boolean),
      codeBlocks: (d.codeBlocks || []).map((b) => ({ label_en: b.label_en || 'Block', label_ko: b.label_ko || '블록', shell: b.shell || '', code: b.code || '', recoveryOption: b.recoveryOption || 'none', recoveryCode: b.recoveryCode || '' })),
      toolLinks: d.toolLinks || [], confer: d.confer || [], qa: d.qa || []
    };
    let h = '<span class="badge cat">' + esc(catLabel(preview.category)) + '</span> <span class="badge ' + escAttr(preview.shell) + '">' + esc(shellLabel(preview.shell)) + '</span>';
    const pvMin = Math.max(1, Math.min(10, parseInt(d.minGrade, 10) || 1));
    if (pvMin > 1) h += ' <span class="badge grade">🔒 ' + esc(t('post.gradeBadge', { n: pvMin })) + '</span>';
    h += '<h2 class="post-title">' + esc(postTitle(preview)) + '</h2>';
    if (postSummary(preview)) h += '<p class="post-summary">' + esc(postSummary(preview)) + '</p>';
    h += '<div class="post-body">' + renderBody(postBody(preview)) + '</div>';
    preview.codeBlocks.forEach((b) => {
      h += '<div class="code-card"><div class="code-head"><span class="code-dots"><i></i><i></i><i></i></span><span class="code-label">' + esc(blockLabel(b)) + '</span><span class="code-shell-badge ' + escAttr(b.shell) + '">' + esc(shellLabel(b.shell)) + '</span></div><pre class="code-pre">' + highlightCode(b.code || '') + '</pre>' +
        '<div class="code-recovery">' + recoveryBadgeHtml(b.recoveryOption, b.recoveryCode) + '</div></div>';
    });
    (preview.toolLinks || []).forEach((tl) => { if (String(tl.name || tl.url || '').trim()) h += '<div class="tool-link-btn" style="margin-bottom:8px"><span class="tool-link-ico">🔗</span><span class="tool-link-body"><span class="tool-link-name">' + esc(tl.name || tl.url) + '</span><span class="tool-link-desc">' + esc(state.lang === 'ko' ? (tl.desc_ko || tl.desc_en || '') : (tl.desc_en || tl.desc_ko || '')) + '</span></span></div>'; });
    (preview.qa || []).forEach((item) => { if (String(item.q_en || item.q_ko || '').trim()) h += '<div class="qa-item" style="margin-bottom:6px"><div class="qa-q"><span>' + esc(state.lang === 'ko' ? (item.q_ko || item.q_en) : (item.q_en || item.q_ko)) + '</span><span class="qa-arrow">▾</span></div></div>'; });
    return h;
  }
  let previewTimer = null;
  function updateEditorPreview() {
    clearTimeout(previewTimer);
    previewTimer = setTimeout(() => {
      const el = $('#editorPreview');
      if (el && state.draft) el.innerHTML = previewHtmlFromDraft(state.draft);
    }, 60);
  }
  async function publishDraft() {
    if (!state.draft) return;
    collectDraftFromDom();
    const clean = cleanDraftForSave(state.draft);
    const errs = validateDraft(clean);
    if (errs.length) {
      state.draftErrors = errs;
      renderEditor();
      toast('⚠ ' + errs[0].msg, 'red');
      return;
    }
    if (!state.user) { toast(t('toast.signinRequired'), 'red'); return; }
    const editing = state.editingPost && state.editingPost.id === clean.id && clean.id;
    const now = Date.now();
    const existing = editing ? state.editingPost : null;
    const postData = {
      authorUid: existing ? existing.authorUid : state.user.uid,
      authorName: existing ? existing.authorName : (state.profile && state.profile.displayName ? state.profile.displayName : (state.user.email || 'Member')),
      category: clean.category, shell: clean.shell, tags: clean.tags, minGrade: clean.minGrade,
      title_en: clean.title_en, title_ko: clean.title_ko, summary_en: clean.summary_en, summary_ko: clean.summary_ko,
      body_en: clean.body_en, body_ko: clean.body_ko,
      codeBlocks: clean.codeBlocks, toolLinks: clean.toolLinks, confer: clean.confer, qa: clean.qa,
      viewCount: existing ? (existing.viewCount || 0) : 0, copyCount: existing ? (existing.copyCount || 0) : 0,
      deleted: false, deletedAt: 0, deletedBy: '',
      createdAt: existing ? existing.createdAt : now,
      updatedAt: now,
      isSeed: existing ? !!existing.isSeed : false,
    };
    try {
      let id;
      if (existing) {
        id = existing.id;
        await fdb.collection('posts').doc(id).set(postData);
        logAction('post.update', 'post', id, {});
        toast(t('create.saved'), 'green');
      } else {
        const ref = fdb.collection('posts').doc();
        id = ref.id;
        await ref.set(postData);
        logAction('post.create', 'post', id, { shell: postData.shell });
        toast(t('create.published'), 'green');
      }
      const saved = Object.assign({ id: id }, postData);
      const idx = state.posts.findIndex((p) => p.id === id);
      if (idx >= 0) state.posts[idx] = saved; else state.posts.unshift(saved);
      optResetChunk('manual');
      state.draft = null; state.editingPost = null; state.draftErrors = [];
      state.selectedPost = saved; state.shareBanner = null; state.view = 'post';
      renderPostDetail(saved, {});
      setHash('#post=' + id);
    } catch (e) {
      console.error('[WM] publish failed', e);
      toast(t('auth.errGeneric'), 'red');
    }
  }

  /* ── auth view ── */
  function showAuthView() {
    state.access = 'auth';
    showView('view-auth');
    setActiveTab('');
  }
  function setAuthMode(mode) {
    state.authMode = mode === 'signup' ? 'signup' : 'signin';
    $$('#authSwitch .auth-switch-btn').forEach((b) => b.classList.toggle('active', b.getAttribute('data-authmode') === state.authMode));
    const dn = $('#authDisplayNameField'), lf = $('#authLangField'), sb = $('#authSubmit');
    if (dn) dn.hidden = state.authMode !== 'signup';
    if (lf) lf.hidden = state.authMode !== 'signup';
    if (sb) sb.textContent = state.authMode === 'signup' ? t('auth.signUp') : t('auth.signIn');
    const err = $('#authError'); if (err) err.hidden = true;
    const info = $('#authInfo'); if (info) info.hidden = true;
  }
  function authErr(code, message) {
    const box = $('#authError');
    if (!box) return;
    let msg = message || t('auth.errGeneric');
    if (code === 'auth/wrong-password' || code === 'auth/user-not-found' || code === 'auth/invalid-credential' || code === 'auth/invalid-email') msg = t('auth.errInvalid');
    else if (code === 'auth/email-already-in-use') msg = t('auth.errEmailInUse');
    else if (code === 'auth/weak-password') msg = t('auth.errWeakPassword');
    box.textContent = msg;
    box.hidden = false;
  }
  async function ensureProfile(user) {
    const uid = user.uid;
    const now = Date.now();
    const status = state.siteControl.autoApproveSignup ? 'approved' : 'pending';
    const displayName = (user.displayName || String(user.email || '').split('@')[0] || 'Member').slice(0, 60);
    const profile = {
      email: user.email || '', displayName: displayName, status: status, lang: state.lang,
      restrictions: { canCreate: true, canShare: true, canEditOwn: true, banned: false, timeoutUntil: 0 }, grade: 1,
      createdAt: now, lastSeenAt: now, lastUserAgent: ua400(),
      approvedBy: '', approvedAt: status === 'approved' ? now : 0,
    };
    try {
      await fdb.collection('users').doc(uid).set(profile);
    } catch (e) { console.warn('[WM] profile create failed', e); }
    return profile;
  }
  async function doSignUp(email, password, displayName, lang) {
    state.authBusy = true;
    try {
      const cred = await auth.createUserWithEmailAndPassword(email, password);
      const user = cred.user;
      state.user = { uid: user.uid, email: user.email || '', displayName: displayName };
      state.role = 'user';
      try { await user.updateProfile({ displayName: displayName }); } catch (e) {}
      state.lang = lang === 'ko' ? 'ko' : 'en';
      setCookie('wm_lang', state.lang, 31536000);
      applyStaticI18n();
      // write the merged Firestore profile directly so status / lang are right from the start
      const now = Date.now();
      const status = state.siteControl.autoApproveSignup ? 'approved' : 'pending';
      const profile = {
        email: user.email || '', displayName: displayName.slice(0, 60), status: status, lang: state.lang,
        restrictions: { canCreate: true, canShare: true, canEditOwn: true, banned: false, timeoutUntil: 0 }, grade: 1,
        createdAt: now, lastSeenAt: now, lastUserAgent: ua400(),
        approvedBy: '', approvedAt: status === 'approved' ? now : 0,
      };
      try { await fdb.collection('users').doc(user.uid).set(profile); } catch (e) { console.warn('[WM] signup profile write failed', e); }
      logAction('auth.signup', 'user', user.uid, { lang: state.lang, status: status });
      const info = $('#authInfo');
      if (info) { info.textContent = status === 'approved' ? t('auth.signupApproved') : t('auth.signupPending'); info.hidden = false; }
      const form = $('#authForm'); if (form) form.reset();
    } catch (e) {
      authErr(e && e.code, e && e.message);
      logAction('auth.signin_failed', 'auth', email.slice(0, 128), { mode: 'signup', code: String((e && e.code) || '') });
    } finally { state.authBusy = false; }
  }
  async function doSignIn(email, password) {
    state.authBusy = true;
    try {
      const cred = await auth.signInWithEmailAndPassword(email, password);
      if (!state.user) { state.user = { uid: cred.user.uid, email: cred.user.email || '', displayName: cred.user.displayName || '' }; }
      if (state.role === 'none') state.role = 'user';
      logAction('auth.signin', 'user', cred.user.uid, {});
      const form = $('#authForm'); if (form) form.reset();
      const err = $('#authError'); if (err) err.hidden = true;
    } catch (e) {
      authErr(e && e.code, e && e.message);
      logAction('auth.signin_failed', 'auth', String(email || '').slice(0, 128), { mode: 'signin', code: String((e && e.code) || '') });
    } finally { state.authBusy = false; }
  }
  async function doSignOut() {
    if (state.user) logAction('auth.signout', 'user', state.user.uid, {});
    try { await auth.signOut(); } catch (e) {}
    state.profile = null; state.role = 'none'; state.selectedPost = null; state.shareBanner = null;
    state.posts = []; state.postsLoaded = false; state.activity = { codes: [], views: [], redirects: [], loaded: false };
    state.trustedDomains = {};
    state.shareLinks = {}; state.myQuota = {};
    state.view = 'manual';
    setAuthMode('signin');
    setHash('');
  }
  async function doForgotPassword() {
    const email = ($('#authEmail') || {}).value || '';
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { authErr('auth/invalid-email'); return; }
    try {
      await auth.sendPasswordResetEmail(email);
      const info = $('#authInfo'); if (info) { info.textContent = t('auth.resetSent'); info.hidden = false; }
      const err = $('#authError'); if (err) err.hidden = true;
    } catch (e) { authErr(e && e.code, e && e.message); }
  }
  function openChangePasswordModal() {
    openModal(
      '<div class="modal-head"><h3>🔒 ' + esc(t('pw.title')) + '</h3><button class="modal-close" type="button" data-close>✕</button></div>' +
      '<div class="modal-body">' +
      '<div class="field"><label>' + esc(t('pw.current')) + '</label><input type="password" id="pwCurrent" autocomplete="current-password" maxlength="128"></div>' +
      '<div class="field"><label>' + esc(t('pw.new')) + '</label><input type="password" id="pwNew" autocomplete="new-password" maxlength="128"></div>' +
      '<div id="pwError" class="form-error" hidden></div>' +
      '</div>' +
      '<div class="modal-foot"><button class="btn ghost" type="button" data-close>' + esc(t('common.cancel')) + '</button><button class="btn primary" type="button" id="pwSubmitBtn">' + esc(t('pw.submit')) + '</button></div>'
    );
    const btn = $('#pwSubmitBtn');
    if (btn) btn.addEventListener('click', async () => {
      const cur = ($('#pwCurrent') || {}).value || '';
      const nw = ($('#pwNew') || {}).value || '';
      const errEl = $('#pwError');
      const showErr = (m) => { if (errEl) { errEl.textContent = m; errEl.hidden = false; } };
      if (nw.length < 6) { showErr(t('pw.tooShort')); return; }
      if (!state.user || !auth.currentUser) return;
      btn.disabled = true;
      try {
        const cred = firebase.auth.EmailAuthProvider.credential(state.user.email, cur);
        await auth.currentUser.reauthenticateWithCredential(cred);
        await auth.currentUser.updatePassword(nw);
        logAction('security.password_changed', 'user', state.user.uid, {});
        closeModal();
        toast(t('pw.done'), 'green');
      } catch (e) {
        const code = e && e.code;
        showErr(code === 'auth/wrong-password' || code === 'auth/invalid-credential' ? t('pw.wrong') : (e && e.message) || t('auth.errGeneric'));
      } finally { btn.disabled = false; }
    });
  }

  /* ── tab navigation ── */
  function navigateTab(tab) {
    if (state.access !== 'ok') return;
    if (tab === 'manual') { state.view = 'manual'; state.selectedPost = null; state.shareBanner = null; state.shareRoute = null; renderManual(); setHash(''); }
    else if (tab === 'create') { startNewPost(); }
    else if (tab === 'activity') { state.view = 'activity'; renderActivity(); loadActivity(); setHash('#view=activity'); }
    else if (tab === 'shares') { state.view = 'shares'; ensureShareData(); renderShares(); setHash('#view=shares'); }
    else if (tab === 'admin') { location.href = 'admin/'; }
  }

  /* ── listeners ── */
  function attachGlobalListeners() {
    const tabs = $('#mainTabs');
    if (tabs) tabs.addEventListener('click', (e) => {
      const el = e.target.closest('[data-tab]');
      if (!el) return;
      if (el.tagName === 'A') return; // admin link navigates
      navigateTab(el.getAttribute('data-tab'));
    });

    const profileBtn = $('#profileBtn'), profileMenu = $('#profileMenu');
    if (profileBtn && profileMenu) {
      profileBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        const open = profileMenu.hidden;
        profileMenu.hidden = !open;
        profileBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
      });
      document.addEventListener('click', (e) => {
        if (!profileMenu.hidden && !e.target.closest('.profile-wrap')) { profileMenu.hidden = true; profileBtn.setAttribute('aria-expanded', 'false'); }
      });
    }
    const pmLang = $('#pmLangToggle');
    if (pmLang) pmLang.addEventListener('click', (e) => { const b = e.target.closest('[data-lang]'); if (b) setLang(b.getAttribute('data-lang'), true); });
    const pmView = $('#pmViewToggle');
    if (pmView) pmView.addEventListener('click', (e) => { const b = e.target.closest('[data-viewmode]'); if (b) setViewMode(b.getAttribute('data-viewmode')); });
    const pmOpt = $('#pmOptToggle');
    if (pmOpt) pmOpt.addEventListener('click', (e) => {
      const b = e.target.closest('[data-opt-level]'); if (!b) return;
      if (optForceActive()) { toast(t('opt.lockedToast')); return; }
      const lv = b.getAttribute('data-opt-level');
      if (OPT_LEVELS.indexOf(lv) < 0) return;
      setUserOptLevel(lv);
      optResetAllChunks();
      renderOptUI();
      if (state.access === 'ok') rerenderCurrentView();
      toast(t('opt.saved', { level: optLevelLabel(lv) }), 'green');
    });
    const pmPw = $('#pmChangePw'); if (pmPw) pmPw.addEventListener('click', () => { if (profileMenu) profileMenu.hidden = true; openChangePasswordModal(); });
    const pmOut = $('#pmSignOut'); if (pmOut) pmOut.addEventListener('click', () => { if (profileMenu) profileMenu.hidden = true; doSignOut(); });
    const gOut = $('#gateSignOut'); if (gOut) gOut.addEventListener('click', doSignOut);
    const lOut = $('#lockdownSignOut'); if (lOut) lOut.addEventListener('click', doSignOut);
    const nfHome = $('#notFoundHome'); if (nfHome) nfHome.addEventListener('click', () => { state.shareRoute = null; if (state.access === 'ok') navigateTab('manual'); else { showAuthView(); renderAccessScreen(); } });

    // auth
    const authSwitch = $('#authSwitch');
    if (authSwitch) authSwitch.addEventListener('click', (e) => { const b = e.target.closest('[data-authmode]'); if (b) setAuthMode(b.getAttribute('data-authmode')); });
    const authForm = $('#authForm');
    if (authForm) authForm.addEventListener('submit', (e) => {
      e.preventDefault();
      if (state.authBusy) return;
      const email = (($('#authEmail') || {}).value || '').trim();
      const password = ($('#authPassword') || {}).value || '';
      const err = $('#authError'); if (err) err.hidden = true;
      if (!email || !password) { authErr(null, t('auth.errMissing')); return; }
      if (state.authMode === 'signup') {
        const dn = (($('#authDisplayName') || {}).value || '').trim();
        if (!dn) { authErr(null, t('auth.errDisplayName')); return; }
        const langSel = document.querySelector('input[name="signupLang"]:checked');
        const lang = langSel ? langSel.value : state.lang;
        doSignUp(email, password, dn, lang);
      } else doSignIn(email, password);
    });
    const forgot = $('#authForgot'); if (forgot) forgot.addEventListener('click', doForgotPassword);

    // manual search & filters
    const si = $('#searchInput');
    if (si) si.addEventListener('input', () => { state.filters.q = si.value; if (state.access === 'ok' && state.view === 'manual') renderManual(); });
    const sc = $('#searchClear');
    if (sc) sc.addEventListener('click', () => { state.filters.q = ''; if (si) si.value = ''; renderManual(); });
    const fc = $('#filterCategory');
    if (fc) fc.addEventListener('click', (e) => { const p = e.target.closest('[data-cat]'); if (p) { state.filters.category = p.getAttribute('data-cat'); renderManual(); } });
    const fs = $('#filterShell');
    if (fs) fs.addEventListener('click', (e) => { const p = e.target.closest('[data-shell]'); if (p) { state.filters.shell = p.getAttribute('data-shell'); renderManual(); } });
    const grid = $('#postGrid');
    if (grid) {
      grid.addEventListener('click', (e) => { const c = e.target.closest('.post-card'); if (c) openPost(c.getAttribute('data-id')); });
      grid.addEventListener('keydown', (e) => { if (e.key === 'Enter') { const c = e.target.closest('.post-card'); if (c) openPost(c.getAttribute('data-id')); } });
    }
    const retryBtn = $('#manualRetryBtn');
    if (retryBtn) retryBtn.addEventListener('click', retryPosts);

    // activity subtabs
    const at = $('#activitySubtabs');
    if (at) at.addEventListener('click', (e) => { const b = e.target.closest('[data-acttab]'); if (b) { state.activityTab = b.getAttribute('data-acttab'); renderActivity(); } });

    // delegated clicks: activity post links, shares
    document.addEventListener('click', (e) => {
      const optMore = e.target.closest('[data-opt-more]');
      if (optMore) { optLoadMore(optMore.getAttribute('data-opt-more')); return; }
      const openPostBtn = e.target.closest('[data-open-post]');
      if (openPostBtn) { openPost(openPostBtn.getAttribute('data-open-post')); return; }
      const copyShare = e.target.closest('[data-share-copy]');
      if (copyShare) { const id = copyShare.getAttribute('data-share-copy'); copyWithButton(shareUrl(id), copyShare, null); return; }
      const openShare = e.target.closest('[data-share-open]');
      if (openShare) { const id = openShare.getAttribute('data-share-open'); location.href = shareUrl(id); return; }
      const delShare = e.target.closest('[data-share-delete]');
      if (delShare) { shareLinkAction('delete', delShare.getAttribute('data-share-delete')); return; }
      const resShare = e.target.closest('[data-share-restore]');
      if (resShare) { shareLinkAction('restore', resShare.getAttribute('data-share-restore')); return; }
      if (e.target.closest('[data-close]')) { closeModal(); return; }
    });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeModal(); });
  }

  /* ── firebase listeners ── */
  function attachTaxonomyListener() {
    ['categories', 'shells'].forEach((kind) => {
      fdb.collection('taxonomy').doc('main').collection(kind).onSnapshot((snap) => {
        const map = {};
        snap.docs.forEach((d) => { map[d.id] = d.data() || {}; });
        state.taxonomy[kind] = map;
        if (state.access === 'ok' && state.view === 'manual') renderManual();
      }, () => {});
    });
  }
  function attachSiteControlListener() {
    fdb.collection('siteControl').doc('state').onSnapshot((snap) => {
      const v = snap.exists ? (snap.data() || {}) : {};
      state.siteControl = Object.assign({}, DEFAULT_SC, v);
      renderBanners();
      // lockdown / read-only state may change access for everyone (including lifting lockdown)
      if (state.user && state.profile) evaluateAccess();
      else if (!state.user) {
        if (state.siteControl.lockdown) { state.access = 'lockdown'; renderAccessScreen(); }
        else { state.access = state.shareRoute ? 'auth' : 'auth'; renderAccessScreen(); }
      }
    }, () => {});
  }
  function detachProfileListeners() {
    if (state.profileUnsubs && state.profileUnsubs.length) {
      state.profileUnsubs.forEach((u) => { try { u(); } catch (e) {} });
    }
    state.profileUnsubs = [];
    state.listenerProfileUser = null;
  }
  function attachProfileListeners(uid) {
    detachProfileListeners();
    state.listenerProfileUser = uid;
    state.profileUnsubs = [];
    state.roleLoaded = false;
    state.profileLoaded = false;
    state.loadedGrade = null;
    state.loadedRole = null;
    state.postsLoaded = false;
    state.postsKey = null;
    state.postsAttemptKey = '';
    state.postsLoading = false;
    state.postsError = ''; state.postsErrorKind = ''; state.postsErrorUrl = '';
    state.posts = [];
    // gradeNames/main — admin-editable grade display names (signed-in read); defaults if missing/denied
    const namesUnsub = fdb.collection('gradeNames').doc('main').onSnapshot((snap) => {
      const v = snap.exists ? (snap.data() || {}) : {};
      state.gradeNames = (v.names && typeof v.names === 'object') ? v.names : {};
      renderProfileUI();
      if (state.access === 'ok') rerenderCurrentView();
    }, () => {});
    state.profileUnsubs.push(namesUnsub);
    // trustedDomains/main/hosts — admin-managed allow/block rules (signed-in read).
    // Fail-safe: any error/denial leaves an empty map → every external link shows the warning popup.
    const domainsUnsub = fdb.collection('trustedDomains').doc('main').collection('hosts').onSnapshot((snap) => {
      const map = {};
      snap.docs.forEach((d) => { map[d.id] = d.data() || {}; });
      state.trustedDomains = map;
    }, () => { state.trustedDomains = {}; });
    state.profileUnsubs.push(domainsUnsub);
    // roles/{uid} exists ONLY for admin / subadmin (Console-only); missing doc = regular user
    const roleUnsub = fdb.collection('roles').doc(uid).onSnapshot((snap) => {
      const rv = snap.exists ? String((snap.data() || {}).role || '') : '';
      state.role = (rv === 'admin' || rv === 'subadmin') ? rv : 'user';
      state.roleLoaded = true;
      renderProfileUI(); renderBanners();
      evaluateAccess();
      maybeReloadPostsForGrade();
    }, () => { state.role = 'user'; state.roleLoaded = true; evaluateAccess(); maybeReloadPostsForGrade(); });
    state.profileUnsubs.push(roleUnsub);
    // merged user profile + approval state in users/{uid}
    const userUnsub = fdb.collection('users').doc(uid).onSnapshot((snap) => {
      const v = snap.exists ? snap.data() : null;
      if (!v) {
        state.profileLoaded = true;
        if (state.user && state.user.uid === uid) ensureProfile(state.user).then(() => {}).catch(() => {});
        evaluateAccess();
        maybeReloadPostsForGrade();
        return;
      }
      state.profile = v;
      state.profileLoaded = true;
      if (!state.profileLangApplied && v.lang && (v.lang === 'en' || v.lang === 'ko')) {
        state.profileLangApplied = true;
        if (state.lang !== v.lang) {
          state.lang = v.lang;
          setCookie('wm_lang', state.lang, 31536000);
          try { localStorage.setItem('wm_lang', state.lang); } catch (e) {}
          applyStaticI18n();
        }
      }
      renderProfileUI();
      evaluateAccess();
      maybeReloadPostsForGrade();
    }, () => { state.profileLoaded = true; evaluateAccess(); maybeReloadPostsForGrade(); });
    state.profileUnsubs.push(userUnsub);
  }

  function attachAuthListener() {
    auth.onAuthStateChanged((user) => {
      if (user) {
        state.user = { uid: user.uid, email: user.email || '', displayName: user.displayName || '' };
        state.profileLangApplied = false;
        // touch lastSeen (self update: only lang/lastSeenAt/lastUserAgent may change)
        fdb.collection('users').doc(user.uid).get().then((snap) => {
          if (snap.exists) {
            fdb.collection('users').doc(user.uid).update({ lastSeenAt: Date.now(), lastUserAgent: ua400() }).catch(() => {});
          } else {
            ensureProfile(user).then(() => {}).catch(() => {});
          }
        }).catch(() => {});
        attachProfileListeners(user.uid);
      } else {
        detachProfileListeners();
        detachShareListeners();
        state.user = null; state.role = 'none'; state.profile = null;
        state.shareLinks = {}; state.myQuota = {}; state.trustedDomains = {};
        renderProfileUI(); renderBanners();
        if (state.shareRoute) { state.access = state.siteControl.lockdown ? 'lockdown' : 'auth'; renderAccessScreen(); }
        else { state.access = state.siteControl.lockdown ? 'lockdown' : 'auth'; renderAccessScreen(); }
      }
    });
  }

  /* ── boot ── */
  function boot(mode) {
    state.mode = mode === 'mobile' ? 'mobile' : 'desktop';
    // cookies
    state.cookieId = getCookie('jjy_vid');
    if (!state.cookieId || state.cookieId.length < 8) {
      state.cookieId = 'vid_' + randomId(20);
      setCookie('jjy_vid', state.cookieId, 31536000 * 5);
    }
    let lang = getCookie('wm_lang');
    if (!lang) { try { lang = localStorage.getItem('wm_lang') || ''; } catch (e) {} }
    state.lang = (lang === 'ko') ? 'ko' : 'en';

    attachGlobalListeners();
    applyStaticI18n();
    setAuthMode('signin');

    // deep link params
    const params = new URLSearchParams(location.search);
    const shareId = params.get('share') || params.get('shareId') || '';
    const postId = params.get('post') || '';
    if (shareId) state.shareRoute = shareId;
    if (postId) state.pendingPostId = postId;
    // hash (#post=..., #view=...)
    const h = location.hash || '';
    const hm = h.match(/[#&]view=([a-z]+)/);
    if (hm && !shareId && !postId) {
      if (hm[1] === 'activity') { state.view = 'activity'; state.activityTab = 'codes'; }
      else if (hm[1] === 'shares') state.view = 'shares';
      else if (hm[1] === 'create') state.view = 'create';
    }
    const hp = h.match(/[#&]post=([^&]+)/);
    if (hp && !postId && !shareId) state.pendingPostId = decodeURIComponent(hp[1]);

    attachSiteControlListener();
    attachTaxonomyListener();
    attachOptimizationListener();
    attachAuthListener();

    // if a share route exists, try to show it as soon as we know the auth state
    if (state.shareRoute) {
      // give Firestore a moment; if not signed in the auth listener will call renderAccessScreen → handleShareRoute
      setTimeout(() => { if (state.access === 'auth' || state.access === 'lockdown' || state.access === 'loading') { if (state.access !== 'lockdown') handleShareRoute(state.shareRoute); } }, 350);
    }
  }

  // expose internals used by tests / debug
  window.WM._internals = { t: t, openTrustModal: openTrustModal, openExternalLink: openExternalLink, resolveDomainRule: resolveDomainRule, domainRulePattern: domainRulePattern, parseExternalUrl: parseExternalUrl, renderBody: renderBody, highlightCode: highlightCode, state: state, catLabel: catLabel, shellLabel: shellLabel, taxActiveIds: taxActiveIds, gradeOf: gradeOf, gradeNameOf: gradeNameOf, myGrade: myGrade, postMinGrade: postMinGrade, optEffectiveLevel: optEffectiveLevel, optBatchFor: optBatchFor, defaultOptimization: defaultOptimization };
})();

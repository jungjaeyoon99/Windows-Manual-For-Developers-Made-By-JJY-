# Windows Manual For Developers (Made By JJY)

A bilingual (English / 한국어) Windows reference manual built as a static site:
every Windows command is documented with a terminal-style code box, a **mandatory recovery
option** (recovery command, red *Irreversible / 복구 불가* badge, or “no recovery needed”),
external tool links behind a trust warning, `cf.` references, and Q&A.

**Live**: GitHub Pages from this repository · **License**: content © 2026 Jeong Jae Yun. All rights reserved.

---

## Highlights

- **Desktop & Mobile are separate pages** — `desktop.html` + `css/desktop.css` (text tab bar)
  and `mobile.html` + `css/mobile.css` (bottom tab bar, single-column cards, ≥44px tap targets).
  `index.html` is a tiny fast router that picks one (viewport ≤768px / mobile UA / saved
  `wm_view_mode`) while preserving `?share=`, `?post=` and `#hash`.
- **Logo top-left** on desktop, mobile and admin.
- **Profile menu** (text initial — no avatar photo): role badge, **grade badge** (`Grade 2 ·
  Helper` / `2등급 · 도우미` from `gradeNames/main`), Change Password, Language (EN / 한국어),
  View Mode (Auto / Desktop / Mobile), Sign Out.
- **Auth & approval**: Email/Password sign-up asks the preferred language first; new accounts are
  `pending` until an admin approves them (or `autoApproveSignup` is turned on). Clear
  pending / rejected / banned / timeout gate screens.
- **Global search & filters**: instant search across titles, summaries, tags, commands, error
  codes and recovery codes (`0xc0000098`, `winload.efi`, …) plus category and shell filter pills.
- **Code boxes**: terminal-card UI with shell badge, syntax highlighting, one-click copy (with a
  “Copied!” toast) and the recovery row underneath.
- **Create / Edit editor**: Canva-style block cards (code blocks, tool links, `cf.` references,
  Q&A) with reorder, live preview, and validation that **requires a recovery option on every
  code block** and a recovery code whenever “Recoverable” is chosen.
- **Trust warning modal**: external tool links and references never navigate directly — a modal
  shows “이 사이트는 정재윤 (Jeong Jae Yun) 이 신뢰하지 않았습니다.” / “This site is not trusted by
  Jeong Jae Yun.” and only **그래도 이동 / Continue anyway** opens the URL in a new tab with
  `rel="noopener noreferrer"`.
- **Domains — AdGuard DNS-style Allow / Block rules (#17825, #17837, #17848)**: admin-managed rules
  stored at `trustedDomains/main/hosts/{host}__{scope}` (`policy`: `trusted` = Allow / `blocked` =
  Block; `scope`: `exact` = Host only, `subdomains_only` = `*.host` only (not the bare host),
  `include_subdomains` = host + subdomains). Document ids are `<host>__<scope>` so the same host
  can carry several scopes at once (e.g. Allow `example.com` exact + Block `*.example.com`).
  Precedence: **exact match beats subdomain matches → longest matching parent host wins →
  blocked beats trusted on a tie → otherwise the ordinary warning modal**. Match is on the
  lowercase hostname (trailing dot stripped); wildcards, schemes and paths are rejected; subdomains
  are never matched unless the scope includes them. Trusted exact hosts open immediately (no
  modal, logged `redirectMode: direct`); blocked hosts show a “관리자에 의해 차단된 도메인입니다.” /
  “This domain is blocked by the administrator.” modal with **no “Go anyway”** for users and
  sub-admins (`redirectMode: blocked`) — **admin** alone gets **Blocked for regular users · Open
  anyway (Admin)** (`redirectMode: admin_override`). Unlisted links keep the warning modal
  (`redirectMode: confirmed`). Every attempt is recorded in `users/{uid}/activity_redirects` and
  the audit log (`link.redirect` / `link.redirect_blocked`). The signed-in rule list loads in
  real time with a fail-safe empty fallback (warn on everything if denied).
- **My Activity** (`내 활동`) with three sub-tabs: **Copied Codes** (with the side-by-side recovery
  code or a red *Irreversible* badge), **Viewed Posts** (marking share-link opens) and
  **Redirects** (every external link redirect with a **Trusted · direct** / **Untrusted ·
  confirmed** / **Blocked** / **Admin override** badge, URL, host, link label and source post).
- **Share links** `/share?id=…`: rules-bound daily quota in `shareQuota/{uid}` (`{ dayStart,
  quotaDate, count, lastShareId }` — the KST-midnight `dayStart` bucket is checked against
  `request.time` and each increment authorises exactly one share link id through `lastShareId`),
  capped at `siteControl/state.dailyShareLimit` for plain users; **admin and sub-admin are
  unlimited** and the UI shows `Unlimited / 무제한`, click counts, visitor tracking (cookie
  `jjy_vid` for anonymous visitors), soft delete / restore.
- **Soft delete everywhere**; permanent **Hard delete** exists only in `/admin/` → Trash & Hard
  Delete, only for `admin`, and requires password re-authentication.
- **Admin console** (`/admin/`, vertical left sidebar tabs): Overview, Users & Approvals,
  Permissions & Restrictions, Posts Moderation, Share Links & Quota, Site Control, **Activity**,
  **Audit Logs**, Trash & Hard Delete, Seed & Export, Categories & Shells, Grades, **Domains**
  (JSON/CSV), **Optimization**.
  `subadmin` is limited to **exactly two tabs** — **Users & Approvals** and **Posts Moderation**:
  it may only change the `status` (`approved` / `rejected` / `pending`) of plain `user` accounts
  (never admin/sub-admin/self, never restrictions or permissions), and may soft-delete/restore
  posts (no hard delete, no content edits, no logs, share links, quota, site control, seed or
  taxonomy). Direct hash links to blocked sections show an Access denied panel.
- **Admin is unrestricted (UI + rules)** — an `admin` bypasses `pending`/`rejected`, `banned`,
  `timeoutUntil`, every `canCreate`/`canShare`/`canEditOwn` flag, read-only mode, lockdown and
  the daily share limit everywhere; banners read “admin bypass active”. Only exceptions:
  `roles/{uid}` stays Console-only, and an admin account's `restrictions` map is **immutable
  forever** (locked in rules and marked `Admin · immutable` in the Users list, Excel edit mode
  and Permissions & Restrictions; Excel bulk save never writes admin restriction changes).
- **Activity (admin-only, all users)** — one of two separate sidebar tabs (`#sec=activity`): all
  users' `activity_codes` (copied codes + recovery code), `activity_views` (viewed posts),
  `shareVisits` and `activity_redirects` (link redirects), with no system audit logs mixed in.
  Filters: sub-tabs (All / Copied codes / Viewed posts / Share visits / Redirects), user dropdown
  (email · name · role, or All users), keyword search (code, recovery code, post title/ID, share
  ID, user-agent, redirect URL/host/mode/rule) and from/to date range, plus Clear filters,
  Refresh activity and a matching count. Per-row **Soft delete** / **Restore** (via Show deleted)
  and **Hard delete** (password re-authentication), logged as `admin.activity_soft_delete` /
  restore / `admin.activity_hard_delete` (`activity_redirect` for redirect rows).
- **Domains (admin-only, `#sec=domains`)**: AdGuard DNS-style Allow / Block rules over
  `trustedDomains/main/hosts/{host}__{scope}` — a **Rule tester** (paste any URL/hostname → matched
  rule, outcome and why), an **Add rule** form (Domain or URL, Action Allow (Trusted) / Block,
  Scope Host only (default) / Subdomains only / Host + subdomains, optional Note, live
  AdGuard-style pattern preview `@@=example.com`, `*.example.com`, `||example.com^`), and the full
  rule list with filter pills (All / Allow / Block, scope, Live / Deleted / All) + search, badges
  **TRUSTED** / **BLOCKED**, policy switch, scope change (moves the rule to the new
  `<host>__<scope>` doc), soft **Remove**, **Restore**, **Hard delete** (re-auth) and audit logs
  `admin.domain_add` / `admin.domain_policy_update` / `admin.domain_soft_delete` /
  `admin.domain_restore` / `admin.domain_hard_delete`. Sub-admins never see the tab, get Access
  denied on `#sec=domains`, and rules deny every write.
- **Website Optimization (#18021) — progressive chunked loading + performance presets**:
  - Config doc `optimization/main` (**public read**, admin-only validated write): `version: 1`,
    `defaultLevel` (`off` / `weak` / `medium` / `strong`), `presets.{weak,medium,strong}` — each a
    flat map of the six per-tab numbers `{ manualInitial, manualPage, activityInitial, activityPage,
    sharesInitial, sharesPage }` (ints 1–2000; `off` stores no numbers) — and a `force` event
    `{ active, mode: 'level' | 'custom', level, custom, startedAt, endedAt, by, message }` where
    `custom` is `{}` for a level force or the same flat six-number map for custom values.
  - **Built-in defaults** (fail-safe when the doc is missing/denied): default level `medium`; weak
    120/60 · 80/40 · 80/40, medium 30/20 · 20/15 · 20/15, strong 12/8 · 8/6 · 8/6 (manual ·
    activity · shares, initial/per scroll). `off` always renders every item at once.
  - **Manual list, My Activity (all 3 sub-tabs) and Shares** render only the first batch (`initial`)
    and append the next `page` items whenever the IntersectionObserver sentinel below the list
    scrolls into view (or the fallback **Load more** button is pressed), with a live counter
    (`Showing 30 of 544` / `Showing all 544`). Search and filters still run over every loaded post;
    changing the search/filter resets to the first chunk of the filtered results. After
    create/edit/delete the list re-renders from the first chunk.
  - **User selector**: profile menu → **Performance** (끄기 / 약 / 중 / 강), saved per browser in
    `localStorage['wm_opt_level']`; a compact status pill (`#optNotice`) shows the current level.
  - **Admin force event**: while `force.active`, every user's selector is locked/disabled and pages
    use the forced preset level (or custom values) with a notice and the admin's message; stopping
    it returns users to their own choice. Changes arrive live via `onSnapshot` (no reload).
  - **Admin → Optimization (`#sec=optimization`, 14th admin tab, admin only)**: status card, preset
    editor (weak/medium/strong cards × per-tab initial/per-scroll inputs; the Off card is a note),
    default level, force event form (preset level or per-tab custom values + message), **Reset to
    defaults**, Discard. **Every save / force apply / force stop
    / reset requires admin re-authentication** (password modal — cancel or wrong password writes
    nothing) and logs `admin.optimization_save`, `admin.optimization_force_start`,
    `admin.optimization_force_stop`, `admin.optimization_reset` (Settings category in Audit Logs).
    Sub-admins never see the tab, get Access denied on `#sec=optimization`, and rules deny writes.
- **Audit Logs (admin-only)** — its own sidebar tab (`#sec=audit`) over the append-only `logs`
  collection only. Own search box (action, target, meta, actor, user-agent), action-category
  filter (All / Posts / Users / Shares / Activity / Settings / Auth / Security), actor dropdown
  (All actors / Anonymous / each account), from/to date range, Clear filters, Refresh logs and a
  matching count. Rows are **immutable** — no delete controls, an Immutable badge on every row.
  Sub-admins and plain users are denied both tabs in rules and UI; the legacy `#sec=logs` link
  redirects to Activity.
- **Categories & Shells (admin-managed taxonomy)**: the admin console edits categories and shell
  types (`taxonomy/main/categories/{id}`, `taxonomy/main/shells/{id}`) — add, rename (EN + KO
  labels), reorder, soft-remove and restore. The Manual page filter pills and the Create/Edit
  editor dropdowns read this list live; posts validate `category`/`shell` against it
  (built-in defaults stay the fallback until the first save, which migrates them). Admin-created
  entries such as `educational-institution` — **Educational institution / 교육 기관**, created for
  the school & academy posts — join the Manual filter pills and the editor dropdowns as soon as
  their taxonomy doc exists.
- **10-tier grade system (#17510, #17523, #17537, #17597, #17618)**: grades 1–10 (higher = more
  access). **Admin = Grade 10** and **Sub-admin = Grade 9** are fixed by role and can never be
  changed; regular users are assigned **Grades 1–8 by an admin only** (sub-admins see grades
  read-only and cannot write `grade`; rules deny it). New signups always start at **Grade 1**.
  Each user's grade + name shows in their account settings (`Grade 2 · Helper`), the admin
  Users table (list + Excel + Permissions) and the admin-managed **Grades** tab (EN/KO names for
  1–10 stored in `gradeNames/main`, defaults `Grade N` / `N등급`).
- **Post visibility (`minGrade`)**: every post has a minimum viewing grade 1–10. Readers see a
  post only when their grade ≥ `minGrade` (5 → grades 5–10 can view; 10 → admin only); admin
  bypasses every restriction in rules and UI. Authors pick a visibility from 1..their own grade
  in the Create/Edit editor (admin: 1–10), restricted posts carry a `🔒 Grade N+` badge, and
  restricted direct links / share links show a graceful "Grade-restricted post" message.
- **Bulk admin operations — every bulk action requires admin password re-auth (re-auth modal;
  wrong password blocks, nothing is written)**: Users & Approvals (checkbox column + header
  select-all/clear, bulk Set grade 1–8 / Approve / Reject / Pending, `admin.bulk_user_*`),
  Posts Moderation (checkbox column + select-all/clear, per-row visibility select, bulk Set
  visibility grade 1–10 / Soft delete, Backfill missing minGrade → 1,
  `admin.bulk_post_*`), Trash & Hard Delete (bulk Restore / Set visibility grade / Hard delete,
  `admin.bulk_trash_*`) and Activity (checkbox column, header select-all/clear respecting the
  current filters, bulk Soft delete / Restore / Hard delete, `admin.bulk_activity_*`). Audit
  Logs stays immutable with no checkboxes.
- **Users & Approvals — Excel / Spreadsheet Edit mode**: a dense inline-editable table
  (displayName, **grade** 1–8 select, status, lang, restriction checkboxes, timeoutUntil,
  Permissions →) with
  keyboard Tab/Enter navigation, per-cell validation, bulk **Save changes**, CSV export and
  CSV/TSV paste staging. Sub-admins see only the status column editable (plain users only).
- **Users & Approvals → Permissions →**: every eligible row jumps straight to Permissions &
  Restrictions with that user pre-selected (deep link `#sec=permissions&uid=…`).
- **Status can go back to `pending`**: users can be set to Pending / Approved / Rejected; going
  to `pending` or `rejected` clears `approvedBy`/`approvedAt` and the user gets the pending gate
  again (logged as `admin.user_pending` / `admin.user_approve` / `admin.user_reject`).
- **Custom Seed Official Posts**: pick any subset of the 544 official posts (instant search box
  filtering by title / ID / category / tag with a shown-of-total count, Select all / none for the
  visible rows, Overwrite option) and seed only those. Every seeded post is authored by the
  signed-in admin (`authorUid` = admin uid, `authorName` = admin display name, `isSeed: true`);
  rules only allow a real `admin` role holder to create/re-seed `isSeed` posts with their own
  uid as author. Seeding writes in Firestore batches of up to 500 (with a per-post fallback), so
  all 544 posts seed in seconds.
- **Site Control**: Read-Only mode, Full Lockdown (maintenance wall), auto-approve signups,
  daily share limit, maintenance message — live for every open client (Firestore snapshots).
- **Admin self-approve**: an `admin` whose own profile is still `pending`/`rejected` gets an
  **Approve my account (self-approve)** button (status → `approved`, `approvedBy` = own uid,
  logged as `admin.self_approve`). The Users table shows `Approved by` with `(self)`.
- **Role storage**: Console-only `roles/{uid}` holds **only** `admin` / `subadmin` entries;
  a missing document means a regular `user`. No regular-user roles docs are ever created.
- **Cloud Firestore only** — no Realtime Database SDK, no RTDB connection URL, no mirrors.
- **Logging**: `auth.*`, `post.*`, `code.copy`, `share.*`, `admin.*`, `security.*` with
  User-Agent and cookie id (append-only, immutable `logs`).
- **544 official seeded posts** (`seed/initial-posts.json`, ~4.5 MB, all bilingual EN/KO with
  recovery options and Q&A). The original 17 cover BCDEdit Safe Mode, bootlog, basevideo,
  bootstatuspolicy, enumeration, export/import, `/delete`, the raw BCD registry hive, SFC, DISM,
  `0xc0000098`/`winload.efi`, Safe-Mode comparison, `shutdown -s -f -t 0` (the irreversible
  example), Sysinternals PsTools, Windows Sandbox / VirtualBox and the detailed yt-dlp usage guide
  (install, formats, audio, subtitles, playlists). The 527 manuals merged on 2027-01-01 add:
  - **Display / audio / devices / power** — HDMI not detected, DisplayPort no signal, audio with
    no sound, battery health report, resolution & refresh rate;
  - **Network, Wi-Fi & firewall** — Wi-Fi not detected, showing a saved Wi-Fi password from CMD,
    Windows activation / license key info, OpenSSH server on Windows;
  - **Recovery, disks & Windows Update** — `chkdsk` scan/repair, BitLocker status, WSL install &
    usage, Windows Sandbox enable, Hyper-V;
  - **CMD & PowerShell** — essential CMD commands (`tasklist`, `taskkill`, `net user`, …),
    PowerShell basics & pipelines, Defender via PowerShell/CMD, 300+ command references;
  - **Developer tools** — detailed PsTools usage + examples, Termux ↔ Windows connection, VS Code
    usage guide, Git essentials, `winget`, Python/pip/venv on Windows;
  - **Daily Windows** — `ms-settings:` URI shortcuts, shutdown/restart/sleep commands, Explorer /
    taskbar restart fixes, temp cleanup;
  - **School & academy teacher scenarios** — 61 posts under the admin-created category
    `educational-institution` (**Educational institution / 교육 기관**), e.g.
    `school-wifi-after-training`, `school-projector-smartboard-hdmi`, `school-staffroom-printer`.

## API (/api) — AI-model-friendly REST portal

`https://wm.jjy0205.site/api/` is a **static, login-gated API portal** for AI models and
developers. It needs no server and **zero security-rule changes**: every request is a Firebase
Authentication (REST) + Cloud Firestore (REST) call that carries the caller's own Firebase ID
token, so the existing rules (approval, `minGrade` visibility, soft delete, lockdown / read-only,
admin bypass) apply as-is.

- **`/api/`** — `api/index.html` (self-contained: inline CSS + JS, no Firebase SDK, no external
  script). Sign-in card first (Identity Toolkit `accounts:signInWithPassword`), then the docs
  render: base URLs, auth flow with token-expiry countdown + **Copy my ID token** + refresh via
  Secure Token, every endpoint with ready-to-copy requests (list `:runQuery` with the role's
  exact `where` clause, get, create `posts?documentId=…` with the full 24-field post schema,
  PATCH `updateMask` update / soft-delete / restore, site metadata, logs & activity, public
  reads), error table, and a live **“Try it”** console (List my visible posts / Get post by id /
  Load siteControl + gradeNames) that shows the exact `fetch()` code it ran. Tokens live in page
  memory only. Pending / rejected / banned / timed-out accounts and lockdown get the manual's
  gate cards; admins bypass every gate. Bilingual EN / 한국어 toggle (`wm_lang`).
- **`/api/llms.txt`** — compact llmstxt.org-style guide for AI models (sign-in, base URLs, curl
  one-liners, field names, roles/grades, errors).
- **`/api/openapi.json`** — OpenAPI 3.1.0 descriptor (each operation carries its upstream
  `servers` URL + `x-firestore-url`).
- **`/api/docs.md`** — full human + AI reference: quick-start curl, typed-value converters
  (JS/Python), the full post schema, permissions matrix, error table, limits and an example
  AI-agent prompt.
- A small **API** link sits in the `desktop.html` / `mobile.html` footers.
- **Firestore rules are untouched** — `/api/` only reads/writes the existing collections
  (`posts`, `users/{uid}`, `roles/{uid}`, `siteControl/state`, `gradeNames/main`,
  `taxonomy/main/{categories|shells}`, `trustedDomains/main/hosts`, `logs`,
  `users/{uid}/activity_*`, `shareLinks`). No new collection, no new index, no `firestore.rules`
  edit (the rules file stays outside this repo).

## Repository layout

```
index.html             router → desktop.html / mobile.html
desktop.html           desktop shell
mobile.html            mobile shell
admin/index.html       admin console
share/index.html       /share?id=… entry (redirects into the app)
api/index.html         login-gated API portal (inline CSS + JS, Firebase REST)
api/llms.txt           compact AI-model guide (llmstxt.org style)
api/openapi.json       OpenAPI 3.1.0 descriptor
api/docs.md            full API reference (human + AI)
css/desktop.css        desktop theme
css/mobile.css         mobile theme
css/admin.css          admin theme
js/app.js              shared app core (inline firebaseConfig)
js/desktop.js          desktop bootstrap
js/mobile.js           mobile bootstrap
js/admin.js            admin console logic (inline firebaseConfig)
seed/initial-posts.json
assets/logo.png
scripts/               offline verification tooling (rules simulation + Playwright mock E2E)
ARCHITECTURE.md        Firestore-only data model, access model, Console setup
```

Firebase security rules are **not** in this repository (see `.gitignore`). They are stored
privately and pasted into the Firebase Console — see `ARCHITECTURE.md` §4 for the exact setup
steps (Auth Email/Password, Firestore database + rules, Console-only `roles/{uid}` for
admin/subadmin, admin self-approve, Site Control save, Seed Official Posts).

## Firebase project

- Project: `windows-manual-for-developers`
- Auth: Email/Password
- Cloud Firestore only: `roles/{uid}` (Console-only admin/subadmin), `users/{uid}` (merged
  profile + `approvedBy`/`approvedAt`), `siteControl/state` (public read), `taxonomy/main/{categories|shells}/{id}`
  (public read — admin-managed categories & shells), `shareQuota/{uid}`,
  `shareLinks/{shareId}`, `posts/{postId}`, `users/{uid}/activity_*` (including
  `activity_redirects`), `shareVisits`, `logs`, `gradeNames/main`,
  `trustedDomains/main/hosts/{host}__{scope}` (Domains allow/block rules), `optimization/main`
  (public-read performance presets + force event)

## Local checks

```bash
# Firestore rules grammar (double review) + role-by-role simulation (admin, subadmin, user, pending, anon)
node scripts/check_rules.js --firestore <path>/firestore.rules

# Playwright E2E (local 127.0.0.1 mock, zero live Firebase traffic, Firestore rules enforced)
python3 scripts/ui_smoke.py --rules-dir <dir-with-rules>

# Everything (syntax + rules + repo hygiene + Playwright)
bash scripts/run_all_tests.sh
```

---

© 2026 Jeong Jae Yun. All rights reserved.

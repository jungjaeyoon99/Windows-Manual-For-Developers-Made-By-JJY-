# Windows Manual For Developers — Architecture

This document explains the data model (Cloud Firestore only), the access-control layers, and
the Firebase Console setup. Security-rule source files are **not** stored in this repository —
they are kept privately and pasted into the Firebase Console (see *Deployment* at the bottom).

---

## 1. One database: Cloud Firestore only

The site runs on **Firebase Authentication (Email/Password) + Cloud Firestore**. There is no
Realtime Database: no RTDB SDK import, no RTDB connection URL, no RTDB mirror documents. Every
document below is a single source of truth.

| Collection / document | Purpose |
|---|---|
| `roles/{uid}` | **Console-only.** Only `admin` and `subadmin` entries exist (`{ role: "admin" \| "subadmin" }`). **A missing document means a regular `user`.** Clients can never write here. |
| `users/{uid}` | Merged profile + approval state: `email`, `displayName`, `status` (`pending` \| `approved` \| `rejected`), `lang` (`en` \| `ko`), `restrictions` (`canCreate`, `canShare`, `canEditOwn`, `banned`, `timeoutUntil`), **`grade`** (optional: regular users only, int 1–8, missing = 1; staff are role-derived 10/9), `createdAt`, `lastSeenAt`, `lastUserAgent`, `approvedBy`, `approvedAt`. |
| `gradeNames/main` | Admin-editable display names for the 10 grades: `{ names: { "1": { en, ko }, … "10": { en, ko } }, updatedAt, updatedBy }`. Signed-in read, admin-only validated write (`validGradeNames`: exactly 10 keys, each `{en, ko}` strings ≤ 40 chars, fresh `updatedAt`, `updatedBy == auth.uid`). Missing/empty names fall back to EN `Grade N` / `Admin` / `Sub-admin` and KO `N등급` / `관리자` / `부관리자`. |
| `siteControl/state` | Publicly readable site flags: `readOnly`, `lockdown`, `autoApproveSignup`, `dailyShareLimit` (0–100), `maintenanceMessage`, `updatedAt`, `updatedBy`. Admin-only write. |
| `optimization/main` | **Website Optimization (#18021)** — public-read performance config: `{ version: 1, defaultLevel: "off" \| "weak" \| "medium" \| "strong", presets: { weak \| medium \| strong: { manualInitial, manualPage, activityInitial, activityPage, sharesInitial, sharesPage } }, force: { active, mode: "level" \| "custom", level, custom, startedAt, endedAt, by, message }, updatedAt, updatedBy }`. Each preset level is a **flat map of the six per-tab numbers** (manual/activity/shares × initial/page), each an int 1–2000; `off` stores no numbers (it always loads everything at once, so `presets` holds weak/medium/strong only). `force.custom` is `{}` when `mode == "level"` and a flat six-number level when `mode == "custom"`. Public `get` (`docId == "main"`), admin-only validated `create/update` (`validOptimization` → `validOptLevel` × 3 with one shared `optNum`, plus `validOptForce`), admin-only `delete`. **Expression budget:** the old nested 4-level × 3-tab × `{initial,page}` shape evaluated ~1,480–1,750 rule expressions per write, past Cloud Firestore's 1,000-expressions-per-request cap (real permission-denied; the local engine did not model that cap until 2027-01-02). The flat shape keeps the worst write (force custom) at ~670–840 expressions (conservative count) — see "Rule expression budget" below. |
| `taxonomy/main/categories/{id}` | Admin-managed categories (`{ en, ko, order, deleted, updatedAt, updatedBy }`). Public read, admin-only write, strict validation. Built-in defaults (bcd, recovery, system, tools, compare, general) are the fallback only while no doc exists for that id. Admin-created categories join the same collection — e.g. `educational-institution` (`{ en: "Educational institution", ko: "교육 기관", order: 6, deleted: false }`) is required in Firestore for the 61 school & academy seed posts to be valid for non-admin editors (admin bypasses validation). |
| `taxonomy/main/shells/{id}` | Admin-managed shell types (same shape; built-in fallback: cmd, powershell, both, tool). Soft-remove = `deleted: true` (doc kept, restorable). |
| `shareQuota/{uid}` | `{ dayStart, quotaDate, count, lastShareId }` — daily share-link counter per user. `dayStart` is the epoch-ms of the quota day's KST midnight and must be the aligned bucket covering `request.time`; `count` increments by exactly `+1` per share (`1` on a new day); `lastShareId` is the ONE share link id that increment authorises (single-use slot, checked by `shareLinks` create). Plain users are capped at `siteControl/state.dailyShareLimit`; `subadmin` is uncapped up to the schema ceiling (100,000,000); `admin` bypasses all of it. |
| `shareLinks/{shareId}` | Share links: `creatorUid`, `postId`, `createdAt`, `deleted`, `deletedAt`, `deletedBy`, `clickCount`, `quotaDate`. |
| `posts/{postId}` | Manual posts (bilingual content, code blocks with recovery options, tool links, `cf.` references, Q&A, view/copy counters, soft-delete fields, **`minGrade`** 1–10 = lowest grade that can read the post). |
| `users/{uid}/activity_codes/{logId}` | Copy history (code, shell, recovery option/code, timestamp, user agent, cookie id). Client updates/deletes are denied; only `admin` may soft-delete/restore (`deleted`, `deletedAt`, `deletedBy`) or hard-delete. |
| `users/{uid}/activity_views/{logId}` | View history (post, shareId, timestamp, user agent, cookie id). Same admin-only soft-delete/restore + hard-delete. |
| `trustedDomains/main/hosts/{host}__{scope}` | **Domains — AdGuard DNS-style Allow / Block rules** (#17825/#17837/#17848): `{ host, policy: "trusted" \| "blocked", scope: "exact" \| "subdomains_only" \| "include_subdomains", note (≤200), deleted, addedAt, addedBy, deletedAt, deletedBy }`. Doc id is exactly `<host>__<scope>` (validated in rules) so the same host can carry several scopes (e.g. Allow `example.com` exact + Block `*.example.com`). Host is a normalized lowercase hostname (3–253 chars, at least one dot, `^[a-z0-9][a-z0-9.-]*[.][a-z0-9][a-z0-9.-]*[a-z0-9]$`, no `*`, no scheme/slash, no `..`). Signed-in read, admin-only validated create/update (`host`, `scope`, `addedAt`, `addedBy` immutable on update; soft-delete requires `deletedBy == auth.uid`), admin-only delete. |
| `users/{uid}/activity_redirects/{logId}` | Redirect history: `postId`, `postTitle`, `url` (http/https only), `host`, `linkKind` (`tool` \| `confer` \| `external`), `linkLabel`, `trusted`, `blocked`, `policy` (`trusted` \| `blocked` \| `unlisted`), `redirectMode` (`direct` \| `confirmed` \| `blocked` \| `admin_override`), `matchedRule` (`host__scope` or `""`), `redirectedAt`, `userAgent`, `cookieId`. `validRedirectLog` requires trusted/blocked/policy/matchedRule to agree with the mode. Owner/admin read; owner create validated (users can **never** write `admin_override`); admin-only soft-delete/restore + hard-delete. |
| `shareVisits/{visitId}` | Share-link visits (`visitorUid` `""` for anonymous visitors). Same admin-only soft-delete/restore + hard-delete. |
| `logs/{logId}` | Append-only, immutable audit log (even admin cannot edit or delete entries). |

### `posts/{postId}` fields

```
authorUid, authorName, category, shell (admin-managed taxonomy id: ^[a-z0-9][a-z0-9_-]*$, ≤30 chars)
tags[]
title_en, title_ko, summary_en, summary_ko, body_en, body_ko
codeBlocks[]: { id, label_en, label_ko, shell, code,
                recoveryOption: "recoverable" | "irreversible" | "none", recoveryCode }
toolLinks[]:  { name, url, desc_en, desc_ko }
confer[]:     { title, url, part_en, part_ko }
qa[]:         { q_en, q_ko, a_en, a_ko }
viewCount, copyCount, deleted, deletedAt, deletedBy, createdAt, updatedAt, isSeed,
minGrade (int 1..10; lowest grade that may read the post; higher grade = more access)
```

`category`/`shell` must reference an active (not soft-removed) taxonomy entry, or a built-in
default while its taxonomy doc has not been created yet. `isSeed: true` marks official seeded
posts: rules require `authorUid == request.auth.uid` **and** `roleOf(auth.uid) == "admin"`
(the Console-only `roles/{uid}` doc must exist with `role == "admin"`) to create a seeded post
or to flip a post to seeded / rewrite a seeded post's author. Seeded posts written by the admin
UI carry the signed-in admin's uid and display name as author (`authorUid`, `authorName`) and
numeric epoch-ms `createdAt`/`updatedAt`.

---

## 2. Access model (enforced in `firestore.rules`)

- **10-tier grade system** (#17510, #17523, #17537, #17597) — numbers 1–10, higher = more access.
  - Role-derived, **fixed**: `admin` = 10, `subadmin` = 9. `gradeOf(uid)` returns `10` for admin,
    `9` for subadmin, otherwise `users/{uid}.grade` (int 1–8) or `1` when the field is missing.
    `validUserGrade(uid, d)` rejects any stored value other than the role grade for staff
    (10 / 9, or absent) and int 1–8 (or absent) for regular users — so **9 and 10 can never be
    stored on a regular account**, and admin/sub-admin grades can never change (not even by
    another admin). `validUserForUpdate(uid, before, after)` (used once by `canUpdateUser`) adds
    one narrow pass-through: a staff account promoted in the Console from a signed-up account
    still carries the `grade: 1` signup wrote, so that stored value may stay **unchanged** on
    update (`roleOf(uid) != 'user' && after.get('grade', null) == before.get('grade', null)`);
    any *new* staff value must still be the role grade (10 / 9) or absent, and regular accounts
    keep the strict 1–8 rule.
  - **Only `admin` changes grades.** The only users-update branch that can write `grade` is
    `isAdmin() && request.auth.uid != uid` (regular targets, 1–8). The subadmin branch is still
    limited to `['status', 'approvedBy', 'approvedAt']` affected keys, and self-update branches
    exclude `grade` — a subadmin or the user themselves can never write a grade.
  - **Signup always creates Grade 1**: the self-create branch requires
    `request.resource.data.get('grade', null) == 1` (missing/other values are denied); the app
    writes `grade: 1` on signup.
  - **Post visibility** — `posts/{postId}.minGrade` (required int 1–10 on every non-admin
    create/update; `postKeys()` includes it). Read rules:
    - `allow get` (single-concrete-document reads) keeps `Map.get()` defaults for legacy docs:
      `isAdmin()` first (admin bypasses lockdown, soft-delete and minGrade), otherwise the
      lockdown/soft-delete gates plus `viewerGrade() >= resource.data.get('minGrade', 1)` —
      signed-out visitors count as Grade 1.
    - `allow list` (queries) is **proven against the query's `where()` constraints** (Firestore
      rules are not filters), so it uses ONLY direct field comparisons:
      `isAdmin() || (isStaff() && resource.data.minGrade <= viewerGrade()) || (!lockdownOn() &&
      resource.data.deleted == false && resource.data.minGrade <= viewerGrade())`. It must never
      use `resource.data.get(...)` or `!= true` — the static query analyzer cannot prove those
      from a filter and real Firestore rejects the query with `permission-denied`.
    - Non-admin list query: `.where('deleted','==',false).where('minGrade','<=',myGrade)` → needs
      the composite index `posts (deleted ASC, minGrade ASC)` shipped as
      `rules/firestore.indexes.json` in Private-Storage. Admin lists only
      `.where('deleted','==',false)` (single-field index, no composite index), and the subadmin
      admin console lists `.where('minGrade','<=',9)`. The Manual page waits until both
      `roles/{uid}` and `users/{uid}` listeners resolve before the first query, and shows a
      distinct error card (missing index with Console URL / permission denied / generic) with a
      Retry button instead of a blank grid.
    A regular author may only set/keep `minGrade <= gradeOf(auth.uid)` on create and full-content
    edit (a subadmin author ≤ 9); admins may set any 1–10. View-count/copy-count `+1` and share
    link creation also require the viewer's grade to reach the post's `minGrade` (subadmin ≤ 9).
    The Manual page loads `.where('deleted','==',false).where('minGrade','<=',myGrade)` (admin
    loads everything), hides posts below the viewer's grade on the client too, shows a
    `🔒 Grade N+` badge when `minGrade > 1` or on the viewer's own post, and shows a graceful
    "Grade-restricted post" message for restricted direct links / share links. My Activity lists
    only posts the viewer can still read. The editor's visibility dropdown offers 1..own grade
    (admins 1..10) with a "Grades N–10 can view this post." hint. Seed posts and new posts
    default to `minGrade: 1`; legacy Firestore posts without `minGrade` are excluded from range
    queries until backfilled (Posts Moderation → Select all → Set visibility grade 1, or the
    "Backfill missing minGrade → 1" button — both require admin re-auth).
  - **Grade names** — `/admin/` → **Grades** tab (admin-only) edits EN/KO names for grades 1–10
    and saves `gradeNames/main` (logs `admin.grade_names_update`). Names appear in the user's
    account settings (`Grade N · name`), the admin Users table / Excel mode / Permissions, the
    post badges and the editor.
- **Roles (`roles/{uid}`)** — Console-only; `allow create, update, delete: if false`. Role
  lookups use the pattern *exists → value is `admin` or `subadmin`; otherwise treat as plain
  `user`*. Only signed-in users may read their own role doc; staff may list all.
- **`users/{uid}` (merged profile)**
  - Reads: own document, or staff.
  - Signup: a signed-in user may create **only their own** document with the exact field set,
    default restrictions (`canCreate/canShare/canEditOwn` true, `banned` false, `timeoutUntil`
    0), `email == auth.token.email`, `approvedBy == ""`, and status `pending` (or `approved`
    with `approvedAt == createdAt` only while `autoApproveSignup` is on). No roles doc is
    created — regular users never appear in `roles`.
  - Self updates: only `lang`, `lastSeenAt`, `lastUserAgent` (monotonic `lastSeenAt`, no
    future timestamps). Email, displayName, status, restrictions, approval fields and
    `createdAt` are immutable to the owner.
  - **Admin self-approval:** an `admin` may change their **own** document from
    `pending`/`rejected` to `approved` only by also writing `approvedBy == request.auth.uid`
    and a fresh `approvedAt`. Self-approval with a different `approvedBy` is denied.
    An admin may edit their own profile fields (`displayName`/`lang`/`lastSeenAt`/`lastUserAgent`)
    and any other account (schema still validated).
  - **Admin restrictions are immutable forever:** `adminRestrictionsImmutable(uid)` guards every
    `users/{uid}` update — when the target has `roleOf(uid) == "admin"`, `restrictions` must be
    byte-for-byte unchanged. Nobody (self, another admin, subadmin, user) can modify an admin's
    `canCreate`/`canShare`/`canEditOwn`/`banned`/`timeoutUntil`. The UI locks those controls for
    admin rows (badge `Admin · immutable`) in the users list, Excel edit mode and Permissions &
    Restrictions, and Excel bulk save never writes admin restriction edits.
  - **Admin is unrestricted everywhere:** `isAdmin()` bypasses every restriction flag,
    `pending`/`rejected` status, `banned`, `timeoutUntil`, `readOnly`, `lockdown` and
    `dailyShareLimit` gate in both rules and UI. Only exceptions: `roles/{uid}` stays
    Console-only and an admin target's `restrictions` map stays immutable.
  - `subadmin`: **status-only approval** for plain `user` accounts (no `roles/{uid}` admin/subadmin
    doc), never themselves and never admin/sub-admin accounts. Affected keys are limited to
    `status`, `approvedBy`, `approvedAt` — `restrictions` (and everything else) are denied.
    Its only extra power is unlimited share links (the `dailyShareLimit` cap is waived for staff).
    `approved` requires `approvedBy == request.auth.uid` and a fresh `approvedAt`; `pending`
    and `rejected` require `approvedBy == ""` and `approvedAt == 0`. Deleting is admin-only.
    Sub-admin has **no admin-capacity reads**: `logs`, `users/{uid}/activity_*`, `shareVisits`,
    other users' `shareQuota` and all `shareLinks` are admin-only (subadmin keeps only its own
    self rows in the normal app).
- **`siteControl/state`** — readable by everyone (banners and the lockdown wall work for
  signed-out visitors); written only by `admin`, with exact key set, types, `dailyShareLimit`
  integer 0–100, message ≤ 500 chars, `updatedBy == auth.uid` and a fresh `updatedAt`.
- **`shareQuota/{uid}`** — owner only (`auth.uid == uid`), approved, not
  banned, `canShare`, not timed out, not read-only/lockdown. `validShareQuota` requires the exact
  key set `{ dayStart, quotaDate, count, lastShareId }`; `shareDayStartCurrent` requires `dayStart`
  to be a KST-midnight-aligned epoch-ms bucket that contains `request.time` (so a quota doc from
  another day — past, future or a made-up date — can never authorise a share). Create requires
  `count == 1`; update requires `count == resource.count + 1` on the same day bucket, or a
  rollover to the next day bucket with `count == 1`. **Plain users keep the strict cap;
  `admin` bypasses all gates and `subadmin` bypasses only `dailyShareLimit`** (`staffShareCapBypass()`,
  schema ceiling 100,000,000). Reads: owner or admin (list: admin only). Admin may
  reset/create/delete any counter (schema still validated). The old per-day subcollection
  `shareQuota/{uid}/days/{day}` no longer matches any rule.
- **`shareLinks/{shareId}`**
  - `get` is public (so `/share?id=...` resolves for signed-out visitors, including deleted
    links so the UI can say "Share link deleted"). **Grade visibility check (verified 2027-01-02):**
    the record carries no post content — `shareLinkKeys` is only `creatorUid`, `postId`,
    `createdAt`, `deleted`, `deletedAt`, `deletedBy`, `clickCount`, `quotaDate` — and the client
    never renders a post from it: opening a share link to a post above the viewer's grade fetches
    `posts/{postId}` next, which the rules refuse (permission-denied), and the page shows the
    Grade-restricted guidance. Deliberately left public (gating the record too would turn that
    guidance into a misleading "not found" for signed-out/lower-grade visitors and hide deleted
    links). `list` is admin or the link's creator `list` is admin or the link's creator
    (the client query is constrained to `creatorUid == auth.uid`; the list rule uses the direct
    field `resource.data.creatorUid == request.auth.uid`, never `.get()`, and subadmin has no
    admin-capacity share-link access).
  - Create: signed-in, eligible creator (`approved`, `canShare`, not banned/timed out, site
    not read-only/lockdown), `creatorUid == auth.uid`, clean initial record
    (`deleted:false`, `clickCount:0`), fresh `createdAt`, id `sh_…`. The creator's single
    `shareQuota/{uid}` doc must be for the current `request.time` day bucket, its `quotaDate` must
    equal the link's `quotaDate`, its `lastShareId` must equal this exact `shareId` (single-use
    slot — one increment authorises one link), and `1 <= count <= dailyShareLimit` (staff: schema
    ceiling). `shareTargetAllowed` also requires the target post to exist, not be soft-deleted,
    and its `minGrade <= gradeOf(creator)`. `admin` bypasses every gate; `subadmin` still needs
    eligibility + quota slot but is not capped by `dailyShareLimit`.
  - Update: anyone (including signed-out) may add exactly `+1` to `clickCount` on a live link
    (not during lockdown); the creator may soft-delete/restore (own link, moderation fields
    only, `deletedBy == auth.uid`); admin has full power.
  - Delete (hard delete): `admin` only, and the admin UI requires password re-authentication.
- **`posts`** — readable by `admin` always; everyone else while not in lockdown, not soft-deleted
  (staff exempt) **and holding a grade ≥ `minGrade`** (signed-out = Grade 1). Creating
  requires an approved account with `canCreate`; the author is always `auth.uid`; authors may
  edit/soft-delete their own live posts only. `category`/`shell` must be a safe id
  (`validTaxId`) that is an active taxonomy entry (or a built-in default while no taxonomy doc
  exists) — `categoryAllowed()` / `shellAllowed()`. `subadmin` can only soft-delete/restore
  (moderation fields only, and only for posts with `minGrade <= viewerGrade()` i.e. ≤ 9 — a
  minGrade-10 admin-only post cannot be indirectly moderated) — never edit content and never
  hard-delete. `admin` has full power.
  Any signed-in user may bump `viewCount`/`copyCount` by exactly `+1`.
- **Seeded posts (`isSeed: true`)** — `seedAllowed()` on create and `seedUpdateAllowed()` on
  update: creating a seeded post (or turning a post into one / rewriting its authorUid) requires
  `roleOf(auth.uid) == "admin"` AND `authorUid == auth.uid`. Sub-admins and plain users can
  never mint seeded posts; counters and moderation on already-seeded posts keep working while
  `isSeed` stays true and `authorUid` is unchanged.
- **Taxonomy (`taxonomy/main/{categories|shells}/{id}`)** — public read (filter pills and the
  editor dropdowns for every visitor); write (`create`/`update`, validated entry: exact keys,
  labels 1–60 chars, integer `order` 0–100, bool `deleted`, fresh `updatedAt`,
  `updatedBy == auth.uid`) is admin-only; delete admin-only. Doc id must match
  `^[a-z0-9][a-z0-9_-]*$` (1–30 chars).
- **Activity subcollections** — a user creates/reads only their own entries; `admin` may also
  create entries for any user (admin bypass). Client
  update/delete is denied; only `admin` may soft-delete/restore (`validActivitySoftDelete`:
  only `deleted`/`deletedAt`/`deletedBy`, soft delete sets `deletedBy == auth.uid`, restore
  clears them) or hard-delete. `admin` can read every user's activity (per-user fan-out in the
  console); `subadmin` and plain users are denied any other user's activity.
- **`shareVisits`** — anyone can append a visit (`visitorUid == ""` when signed out, or own
  uid; `admin` bypasses lockdown and authenticity) and the row must reference a real, live
  share link (`visitShareValid`: `shareLinks/{shareId}` exists, is not soft-deleted, and its
  `postId`/`creatorUid` equal the submitted row); reads limited to `admin` or the link's creator (`get` keeps
  `resource.data.get('creatorUid','')`; the split `list` rule uses direct
  `resource.data.creatorUid == request.auth.uid` so `where('creatorUid','==',uid)` is provable);
  only `admin` can soft-delete/restore or hard-delete.
- **`logs`** — `admin` read only. Signed-in users may append only with their own identity
  (`actorUid`, `actorEmail`, `actorRole == roleOf(uid)`) and a role-scoped action prefix
  (`logActionAllowed`): plain users → `auth.` / `post.` / `code.` / `share.` / `link.` plus the
  five `security.*` events the app emits for them (`external_link_opened`,
  `password_changed`, `share_blocked`, `share_create_denied`, `share_quota_exceeded`);
  `subadmin` → the same plus `admin.user_approve|user_reject|user_pending`,
  `admin.post_soft_delete`, `admin.post_restore`; `admin` → every prefix. Anonymous clients
  may append only `auth.signin_failed`. No one (including `admin`) can update or delete.
- All rules validate field types, enums, length limits and timestamp windows, and require exact
  key sets on every document (`keys().hasOnly([...])`).

**Known platform constraint (documented honestly).** Cloud Firestore's rules language has no
loops, no list lambdas, and **recursion is not permitted**, so the rules cannot inspect every
element of the `codeBlocks` array one by one. Top-level post shape (including the `codeBlocks`
list and its maximum size) is validated by the rules, and the mandatory
`recoveryOption` → `recoveryCode` pairing is enforced: (a) by the editor before publishing,
and (b) **per copy record** in `activity_codes` (a `recoverable` entry without a recovery code
is rejected by the rules).

---

## 3. Frontend structure (this repository — frontend only)

```
index.html            fast router → desktop.html or mobile.html (respects wm_view_mode, preserves ?share=/?post=/#)
desktop.html          desktop shell (text tab bar)  + css/desktop.css + js/desktop.js
mobile.html           mobile shell (bottom tab bar) + css/mobile.css  + js/mobile.js
admin/index.html      admin console (vertical left sidebar) + css/admin.css + js/admin.js
share/index.html      /share?id=… → router → desktop/mobile with ?share=
api/index.html        login-gated API portal (self-contained inline CSS + JS; Firebase Auth REST + Firestore REST; Try it console)
api/llms.txt          compact llmstxt.org-style guide for AI models
api/openapi.json      OpenAPI 3.1.0 descriptor (operations carry upstream servers URLs + x-firestore-url)
api/docs.md           full API reference (human + AI): quick start, typed values, schema, matrix, errors
js/app.js             shared core: inline firebaseConfig, auth, i18n (EN/KO), views, editor, share, logging
js/admin.js           admin console logic (own inline firebaseConfig)
seed/initial-posts.json   544 official EN/KO posts, ~4.5 MB (seeded by admin "Seed Official Posts"; includes 61 `educational-institution` school posts)
assets/logo.png       brand logo (top-left on every page)
scripts/              local verification tooling (rules simulation + Playwright mock E2E)
404.html              404 → routes back to the app
```

- **No separate `firebase-config.js`**: the `firebaseConfig` object is embedded inline at the
  top of `js/app.js` and `js/admin.js` (as requested). It carries no RTDB connection URL.
- **Auth**: Firebase Email/Password. Sign-up asks for a preferred language first; new accounts
  start `pending` unless `autoApproveSignup` is on. Pending / rejected / banned / timeout gate
  screens are shown until an admin acts.
- **i18n**: every UI label and every official post has English + Korean; the choice is stored
  in the `wm_lang` cookie, `localStorage`, and `users/{uid}.lang`.
- **Cookies**: `jjy_vid` (persistent visitor id, `SameSite=Lax; path=/`), `wm_lang`,
  `wm_view_mode`.
- **Logging**: `auth.*`, `post.*`, `code.copy`, `share.*`, `admin.*` (including
  `admin.self_approve`), `security.*` are appended to `logs` with `userAgent` and `cookieId`.
- **Soft delete everywhere**: posts and share links set `deleted/deletedAt/deletedBy` and can
  be restored. Permanent hard delete exists only in `/admin/` → Trash & Hard Delete, only for
  `admin`, and requires password re-authentication.
- **Admin console**: vertical sidebar tabs — Overview, Users & Approvals (list view + **Excel /
  Spreadsheet Edit** mode with inline cells, validation, bulk save, CSV export & CSV/TSV paste;
  admin-only **Grade** column with per-user 1–8 select + checkbox column and bulk bar: Set grade,
  Approve/Reject/Pending — subadmin sees grades read-only and no bulk controls),
  Permissions & Restrictions (reachable via the **Permissions →** button on each user row, deep
  link `#sec=permissions&uid=…`), Posts Moderation, Share Links & Quota, Site Control, **Activity**
  (`#sec=activity` — all users' `activity_codes` + `activity_views` + `shareVisits` +
  `activity_redirects` only, with soft delete / restore / re-auth hard delete), **Audit Logs** (`#sec=audit` — the immutable
  append-only `logs` collection only, with action-category / actor / keyword / date filters and
  no delete controls; legacy `#sec=logs` redirects to Activity), Trash & Hard Delete, Seed &
  Export (**Seed Official Posts** + **Custom Seed Official Posts** picker), Categories & Shells
  (taxonomy editor: add / rename EN+KO / reorder / soft-remove / restore), **Grades** (EN/KO
  names for grades 1–10 → `gradeNames/main`), **Domains** (`#sec=domains` — AdGuard DNS-style
  Allow / Block rules over `trustedDomains/main/hosts/{host}__{scope}` with a Rule tester, Add rule
  form (Action Allow/Block, Scope Host only / Subdomains only / Host + subdomains), filter pills
  All/Allow/Block + scope + Live/Deleted/All + search, policy switch, scope change, soft Remove /
  Restore / re-auth Hard delete; logs `admin.domain_add`, `admin.domain_policy_update`,
  `admin.domain_soft_delete`, `admin.domain_restore`, `admin.domain_hard_delete`), **Optimization**
  (`#sec=optimization` — 14th tab, admin only: status card, 4 preset cards with per-tab batch inputs,
  default level for new users, force event form (preset level or custom values + message), Apply force /
  Stop force / Save presets / Reset to defaults / Discard; **every write requires admin re-auth** via
  the password modal and logs `admin.optimization_save`, `admin.optimization_force_start`,
  `admin.optimization_force_stop`, `admin.optimization_reset` — categorised under Settings in Audit
  Logs; sub-admins never see the tab, get Access denied on `#sec=optimization`, and rules deny writes).
  **Bulk operations everywhere need admin re-auth
  (#17618):** Users & Approvals (bulk grade/approve/reject/pending), Posts Moderation
  (checkbox column, per-row and bulk visibility grade 1–10, bulk soft delete, Backfill missing
  minGrade → 1), Trash & Hard Delete (bulk restore / visibility grade / hard delete) and
  Activity (checkbox column, bulk soft delete / restore / hard delete; respects current filters
  for select-all). Every bulk action opens the admin password re-auth modal (wrong password
  blocks, nothing written; correct password applies in `fdb.batch()` chunks) and logs
  `admin.bulk_user_grade_update`, `admin.bulk_user_approve|reject|pending`,
  `admin.bulk_post_grade_update`, `admin.bulk_post_soft_delete`, `admin.backfill_min_grade`,
  `admin.bulk_trash_restore|grade_update|hard_delete`,
  `admin.bulk_activity_soft_delete|restore|hard_delete`. Single-row grade/visibility changes log
  `admin.user_grade_update` / `admin.post_grade_update`. Audit Logs stays immutable with no
  checkboxes. Status can be set to Pending / Approved / Rejected; seeded posts are
  authored by the signed-in admin (`authorUid` = admin uid, `isSeed: true`). **`subadmin` sees
  exactly two tabs — Users & Approvals and Posts Moderation** — status-only on plain users, no
  restrictions/permissions, no logs/shares/quota/site-control/trash/seed/taxonomy/domains; blocked hash
  deep links render an Access denied panel.
- **Admin self-approve**: an `admin` whose own `users/{uid}.status` is `pending` or `rejected`
  sees an **Approve my account (self-approve)** panel in Overview / Users & Approvals. It
  writes `status: "approved"`, `approvedBy = own uid`, `approvedAt`, and logs
  `admin.self_approve`. The Users table and Permissions panel show `Approved by` (with
  `(self)` when `approvedBy == uid`).

### Website optimization — progressive loading, presets, admin force (#18021)

`optimization/main` is read on boot by `js/app.js` through an `onSnapshot` listener (public read, so
signed-out visitors get the same values). A missing doc or a denied read falls back to the built-in
defaults, so chunking never breaks the manual.

- **Defaults** (`defaultOptimization()` in `js/app.js`, mirrored in `js/admin.js` Reset): `defaultLevel:
  "medium"`; presets — weak `120/60 · 80/40 · 80/40`, medium `30/20 · 20/15 · 20/15`, strong
  `12/8 · 8/6 · 8/6` (manual · activity · shares, each `initial/page`, stored as the flat six-key
  level map `{ manualInitial, manualPage, activityInitial, activityPage, sharesInitial, sharesPage }`).
  `off` means “render everything at once” and stores no numbers.
- **Effective level** = `force.active ? (force.mode === 'custom' ? custom : force.level) :
  (localStorage['wm_opt_level'] || defaultLevel)`. When a force event is active the profile-menu
  selector is disabled/locked, the notice pill reads “🔒 Administrator has forced performance to …”
  plus the admin message, and when it ends the user's own stored choice returns.
- **Chunked rendering** (`optSlice` / `optFooterHtml` / `optArmSentinel` / `optLoadMore`): Manual
  (`#postGrid` + `#manualOptFoot`), My Activity (`#activityRoot`, all 3 sub-tabs) and Shares
  (`#sharesRoot`) render only the first `initial` items of the *filtered* list and append the next
  `page` items when the sentinel below the list intersects the viewport (IntersectionObserver,
  `rootMargin: 0px`) or when the fallback **Load more** button is clicked. A subtle counter shows
  `Showing N of M` / `Showing all M`. Each view keeps its own chunk state
  (`state.optChunk.{manual,activity,shares}` keyed by level + batch + filter signature), so a
  search/category/shell change resets to the first chunk of the new results and create/edit/delete
  reset the Manual chunk. Search and filters always evaluate every loaded post before chunking.
- **Per-tab batches**: `presets[level].{manualInitial,manualPage,activityInitial,activityPage,sharesInitial,sharesPage}`
  (and the same six keys inside `force.custom` when forced custom) are the only batch values stored —
  the flat shape is what keeps `validOptimization` inside Cloud Firestore's 1,000-expression budget;
  `optEffectiveLevel`/`optBatchFor` are exposed on `window.WM._internals` for debugging/tests.
- **Admin writes**: `js/admin.js` `adminOptAction('save' | 'force-start' | 'force-stop' | 'reset')`
  validates the draft client-side (ints 1–2000, enum checks, message ≤ 200) and then opens the shared
  `openBulkReauth` password modal; nothing is written until `reauthenticateWithCredential` succeeds.
  The payload is always a complete validated `optimization/main` doc (`updatedBy == own uid`,
  fresh `updatedAt`, `version: 1`). Saving presets keeps the live `force` map untouched; stopping a
  force keeps its level/custom/message and only sets `active: false` + `endedAt`. `reset` never looks
  at the unsaved draft (an out-of-range value typed into a field cannot block a reset) and its
  payload is always the built-in defaults. **Save bug fixed 2027-01-02:** real Cloud Firestore caps
  a request decision at 1,000 evaluated expressions; the previous nested validator exceeded it
  (~1,480–1,750) so every admin save/force/reset was denied in production while the local engine
  (which lacked the cap) passed. The engine now models the cap (conservative counting) and
  `check_rules.js` fails any ruleset whose allowed decision exceeds 900 / evaluated decision exceeds
  1,000.
- **Audit logs**: `admin.optimization_save`, `admin.optimization_force_start`,
  `admin.optimization_force_stop`, `admin.optimization_reset` (`targetType: "optimization"`,
  `targetId: "main"`); `auditCategoryOf` maps `admin.optimization_*` to **Settings**.
- **Tests**: `scripts/check_rules.js` group `fs:optimization` (public read, admin create/update/delete,
  non-admin denials, exact client payloads `buildOptPayload` sends for save / force-start level /
  force-start custom / force-stop / reset each allowed within budget, 35+ invalid-shape denials) +
  `fs:admin_sweep` optimization entries + `fs:expr_budget` (1,000-expression cap self-test, old
  nested shape denial proof, whole-suite max-allowed ≤ 900 assertion); Playwright groups
  `user:optimization_scroll`, `user:optimization_selector`, `admin:optimization_force`,
  `admin:optimization_edit` (the edit group also proves a save passes the mock engine's expression
  cap and that Reset is not blocked by an invalid draft). The E2E seed sets
  `optimization/main.defaultLevel: "off"` so the older suites still expect every post rendered at
  once; the optimization groups switch the doc explicitly.

### Rule expression budget (real Cloud Firestore: max 1,000 expressions per decision)

`scripts/firestore_rule_engine.js` counts evaluated expressions per decision the conservative way
(every evaluated node once; `is`, each `let`, each path literal segment, `&&`/`||` right side and
ternary branches count extra) and denies when a decision passes 1,000 — real Firestore rejects such
writes with "maximum of 1000 expressions to evaluate has been reached" (permission-denied). Because
of that cap the rules are laid out with hoisted checks: `users/{uid}` update is one `canUpdateUser(uid)`
helper (single `validUserFor`, single role read), `posts` update checks `isAdmin()` first and the
author branch is `authorUpdateAllowed()` (one `userDoc` reused via `gradeOfDoc`), full post schema
`validPost` also checks the exact 24-key set, `siteWritable()` reads `siteControl/state` once, and
`validOptimization` uses the flat six-number presets. Current maxima (conservative count): allowed
decision 836 (`posts` author update), highest evaluated decision 958; all well under 1,000.

### External link policy (Domains) + redirect activity (#17825/#17837/#17848)

Every external tool link and `cf.` reference goes through the same client policy resolver before
anything opens (`js/app.js` `openExternalLink`, shared logic mirrored in the admin Rule tester):

1. Parse the URL — only `http:` / `https:` links are allowed. The host is the lowercase hostname
   with trailing dots stripped. Wildcard/scheme/path input is rejected in the admin form and
   normalized on the client (`https://Example.COM/path` → `example.com`).
2. Match against the live `trustedDomains/main/hosts` snapshot (fail-safe: an empty/denied map
   means no rules → warn on everything):
   - `scope: exact` — `urlHost === ruleHost` only.
   - `scope: subdomains_only` — `urlHost.endsWith('.' + ruleHost)` only (the bare host is NOT matched).
   - `scope: include_subdomains` — both the host and its subdomains.
   - Precedence: exact match beats subdomain matches → longest matching parent host wins →
     `blocked` beats `trusted` on a tie → deterministic scope order / doc id.
3. Outcome:
   - `trusted` → open in a new tab (`noopener,noreferrer`) with **no modal**; log `redirectMode`
     `direct`, `trusted: true`, `blocked: false`, `policy: "trusted"`, `matchedRule: "host__scope"`.
   - `blocked` → never open for users/sub-admins; blocked modal with **no “Go anyway”**. The
     attempt is logged `redirectMode: "blocked"`, `trusted: false`, `blocked: true`,
     `policy: "blocked"` + audit `link.redirect_blocked`. **Admin** sees an extra
     **Open anyway (Admin)** button; it opens the link and logs `redirectMode: "admin_override"`
     (rules forbid non-admins from writing that mode).
   - unmatched → existing warning modal (“이 사이트는 정재윤 (Jeong Jae Yun) 이 신뢰하지 않았습니다.” +
     “그래도 이동 / Continue anyway”); clicking continue opens the link and logs
     `redirectMode: "confirmed"`, `trusted: false`, `blocked: false`, `policy: "unlisted"`.
     Canceling records nothing. The same row is mirrored to the audit log as `link.redirect`.

Rows land in `users/{uid}/activity_redirects` and appear in **My Activity → Redirects** and
**Admin → Activity → Redirects** (badges: Trusted · direct / Untrusted · confirmed / Blocked /
Admin override; search, user/date filters, Show deleted, soft-delete/restore, re-auth hard delete
and bulk soft-delete/restore/hard-delete with `admin.bulk_activity_*`).

---

## 3b. API portal (`/api/`) — REST access with zero rule changes

`api/index.html` is a static, self-contained page (inline CSS + vanilla JS, **no Firebase SDK**,
no external CDN script; CSP meta limits `connect-src` to `'self'` plus
`identitytoolkit.googleapis.com`, `securetoken.googleapis.com` and `firestore.googleapis.com`).
It is the documentation + live console for using the manual's existing Firestore data from
scripts and AI models:

- **Login gate first.** Signed-out visitors only see an email/password card. Sign-in is a direct
  `POST https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=<API_KEY>`
  (`{ email, password, returnSecureToken: true }`) → `localId` (uid), `idToken`, `refreshToken`,
  `expiresIn`. The page then reads `users/{uid}`, `roles/{uid}` (404 = regular user) and
  `siteControl/state` through Firestore REST and applies the same gate as `js/app.js`
  (`lockdown` → maintenance card; `pending` / `rejected` / `banned` / `timeout` → account gate;
  admin bypasses every gate). Tokens stay in page memory only (never localStorage / cookie) and
  the session card shows a live expiry countdown, **Copy my ID token** and **Refresh token**
  (`POST securetoken.googleapis.com/v1/token`, form-encoded `grant_type=refresh_token`).
- **Docs after sign-in**: base URLs; auth flow; seven endpoint groups with ready-to-copy
  requests — (1) list via `POST …/documents:runQuery` with the role-specific `where` clause
  (regular user `deleted == false AND minGrade <= grade` composite filter, sub-admin
  `minGrade <= 9`, admin unfiltered), (2) `GET /posts/{postId}`, (3) create
  `POST /posts?documentId=…` with the full 24-key post schema, (4) `PATCH` with
  `updateMask.fieldPaths` for edits / soft-delete / restore, (5) `siteControl/state`,
  `gradeNames/main`, `taxonomy/main/{categories|shells}`, `trustedDomains/main/hosts`,
  `users/{uid}`, `roles/{uid}`, (6) `logs` append + own `activity_codes|views|redirects`,
  (7) signed-out public reads (`shareLinks/{shareId}` etc.); typed-value converter snippets
  (JS + Python); error table; limits.
- **Try it console** (fires only on click, with the caller's own ID token): *List my visible
  posts* (runs the role-specific `runQuery`, shows count, first 5 titles, full JSON toggle and a
  JSON download), *Get post by id*, *Load siteControl / gradeNames* — and shows the exact
  `fetch()` code each button ran (with the live token redacted).
- **Public descriptor files**: `api/llms.txt`, `api/openapi.json`, `api/docs.md`.
- **No rule or index change**: the portal uses only existing collections and the existing rules
  (posts list proof relies on the composite index `posts(deleted ASC, minGrade ASC)` already
  shipped in Private-Storage). `firestore.rules` / `firestore.indexes.json` are not in this repo
  and were not modified. The docs are honest about the rules: signed-out callers count as
  Grade 1, and pending/rejected accounts are gated by the UI (the rules themselves require
  `approved` only for writes such as post create and share links).
- **Discoverability**: an **API** link in the `desktop.html` / `mobile.html` footers.
- **Tests** (`scripts/ui_smoke.py` → `run_api_portal_e2e`): a Python `RestMock` inside
  `make_context()` intercepts `identitytoolkit.googleapis.com`, `securetoken.googleapis.com`
  and `firestore.googleapis.com` with `page.route` (no real network) and enforces the same
  role/grade query shapes as the rules. Groups: `api:gate`, `api:signin`, `api:try_list`,
  `api:get_post`, `api:meta`, `api:docs`, `api:static`, `api:mobile`, `api:footer`.

---

## 4. Deployment & Firebase Console setup (manual steps)

1. **GitHub Pages** serves this repository (frontend only). No build step is required.
2. **Firebase Console → Authentication → Sign-in method**: enable **Email/Password**.
3. **Firebase Console → Firestore Database**: create the database (production mode), then
   paste the Firestore rules provided privately (kept outside this repo) and publish.
   No Realtime Database is needed.
4. **Give yourself admin (Console-only, Firestore):**
   - Create collection `roles`, document `<your-uid>` with field `role: "admin"` (string).
   - `roles/{uid}` is used **only** for `admin` and `subadmin`. Do not add regular users.
5. Sign in on the site once. This creates `users/<your-uid>` with status `pending`
   (and `approvedBy: ""`, `approvedAt: 0`). As an admin you will see the
   **Approve my account (self-approve)** panel — press it, and your own document becomes
   `status: "approved"`, `approvedBy: "<your-uid>"`, `approvedAt: <epoch ms>`.
   (Alternatively, edit `users/<your-uid>` in the Console and set `status: "approved"`.)
   If you enable `autoApproveSignup` (admin → Site Control), new signups arrive approved
   automatically (`approvedBy: ""`, `approvedAt == createdAt`).
6. In `/admin/` → **Site Control**, save the initial settings (`dailyShareLimit`,
   `autoApproveSignup`, `readOnly`, `lockdown`, message). This creates `siteControl/state`.
7. In `/admin/` → **Seed & Export** → **Seed Official Posts** (all 544) or **Custom Seed Official
   Posts** (choose a subset, with search/filter over title / ID / category / tag) to write the
   official bilingual posts into Firestore. Writes go in Firestore batches of at most 500 (with a
   per-post fallback), so the full set seeds in seconds. Each seeded post is authored by the
   signed-in admin (`authorUid` = admin uid, `authorName` = admin display name, `isSeed: true`).
   The first save in **Categories & Shells** migrates the built-in category/shell defaults into
   `taxonomy/main/…`. The 61 school & academy posts use the admin-created category
   `educational-institution` — keep `taxonomy/main/categories/educational-institution` in
   Firestore (`en: "Educational institution"`, `ko: "교육 기관"`, `order: 6`, `deleted: false`)
   so the Manual filter pill / editor dropdown / non-admin validation accept it; the built-in
   fallback list only covers the 6 original categories.
7b. **Grades rollout (after pasting the new rules):** existing Firestore posts need
   `minGrade`. In `/admin/` → **Posts Moderation**, either select all → *Set visibility grade* 1
   (admin re-auth) or press **Backfill missing minGrade → 1** (also re-auth) — or re-run
   **Seed & Export → Seed Official Posts** with *Overwrite existing posts* (the new
   `seed/initial-posts.json` carries `minGrade: 1` on all 544 official posts). Existing users
   without `grade` are treated as Grade 1; admins assign 1–8 in Users & Approvals. Grade names
   are optional (defaults apply until saved in the **Grades** tab).
8. For a `subadmin`: create `roles/<uid>` → `{ role: "subadmin" }` in the Console. When they
   sign in, an admin (from `/admin/` → Users & Approvals) approves their `users/<uid>` doc;
   the approval records `approvedBy` as that admin's uid. A `subadmin` can only move plain user
   accounts between `pending` / `approved` / `rejected` (recording `approvedBy` as their own uid
   on approval and clearing it on pending/rejected) and moderate posts — never approve
   themselves, never touch admin/sub-admin accounts, never change restrictions, and never open
   logs, share links, quota, site control, seed or taxonomy.

### Local verification (no live Firebase traffic)

```bash
# 1) Firestore rules grammar (double review) + role-by-role simulation
#    (admin / subadmin / user / pending / anon). Rules files are NOT in this repo.
node scripts/check_rules.js --firestore /path/to/firestore.rules

# 2) Playwright E2E against the local 127.0.0.1 mock (rules-enforced fake Firestore SDK;
#    page.route also intercepts identitytoolkit / securetoken / firestore.googleapis.com
#    for the /api/ portal tests — still zero live Firebase traffic)
python3 scripts/ui_smoke.py --rules-dir /path/to/rules-dir

# 3) Everything in one go (syntax, rules, repo hygiene, Playwright)
bash scripts/run_all_tests.sh
```

All suites run entirely offline against an in-memory mock that evaluates the real rules file.

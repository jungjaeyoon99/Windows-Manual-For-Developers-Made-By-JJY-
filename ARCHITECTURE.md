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
| `users/{uid}` | Merged profile + approval state: `email`, `displayName`, `status` (`pending` \| `approved` \| `rejected`), `lang` (`en` \| `ko`), `restrictions` (`canCreate`, `canShare`, `canEditOwn`, `banned`, `timeoutUntil`), `createdAt`, `lastSeenAt`, `lastUserAgent`, `approvedBy`, `approvedAt`. |
| `siteControl/state` | Publicly readable site flags: `readOnly`, `lockdown`, `autoApproveSignup`, `dailyShareLimit` (0–100), `maintenanceMessage`, `updatedAt`, `updatedBy`. Admin-only write. |
| `shareQuota/{uid}/days/{YYYY-MM-DD}` | `{ count }` — daily share-link counter per user. Owner atomic `+1` only, capped at `siteControl/state.dailyShareLimit`. |
| `shareLinks/{shareId}` | Share links: `creatorUid`, `postId`, `createdAt`, `deleted`, `deletedAt`, `deletedBy`, `clickCount`, `quotaDate`. |
| `posts/{postId}` | Manual posts (bilingual content, code blocks with recovery options, tool links, `cf.` references, Q&A, view/copy counters, soft-delete fields). |
| `users/{uid}/activity_codes/{logId}` | Copy history (code, shell, recovery option/code, timestamp, user agent, cookie id). Immutable. |
| `users/{uid}/activity_views/{logId}` | View history (post, shareId, timestamp, user agent, cookie id). Immutable. |
| `shareVisits/{visitId}` | Share-link visits (`visitorUid` `""` for anonymous visitors). |
| `logs/{logId}` | Append-only, immutable audit log (even admin cannot edit or delete entries). |

### `posts/{postId}` fields

```
authorUid, authorName, category, shell ("cmd" | "powershell" | "both" | "tool"), tags[]
title_en, title_ko, summary_en, summary_ko, body_en, body_ko
codeBlocks[]: { id, label_en, label_ko, shell, code,
                recoveryOption: "recoverable" | "irreversible" | "none", recoveryCode }
toolLinks[]:  { name, url, desc_en, desc_ko }
confer[]:     { title, url, part_en, part_ko }
qa[]:         { q_en, q_ko, a_en, a_ko }
viewCount, copyCount, deleted, deletedAt, deletedBy, createdAt, updatedAt
```

---

## 2. Access model (enforced in `firestore.rules`)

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
    An admin may also edit their own restrictions, or any other account (schema still
    validated).
  - `subadmin`: may only touch plain `user` accounts (those without an admin/subadmin role
    doc), never themselves and never admin/sub-admin accounts; may change only `status`,
    `restrictions`, `approvedBy`, `approvedAt`; any approval must record
    `approvedBy == request.auth.uid`; approval fields reset (`""`/0) on rejection.
  - Delete: `admin` only.
- **`siteControl/state`** — readable by everyone (banners and the lockdown wall work for
  signed-out visitors); written only by `admin`, with exact key set, types, `dailyShareLimit`
  integer 0–100, message ≤ 500 chars, `updatedBy == auth.uid` and a fresh `updatedAt`.
- **`shareQuota/{uid}/days/{YYYY-MM-DD}`** — owner only (`auth.uid == uid`), approved, not
  banned, `canShare`, not timed out, not read-only/lockdown. Create requires `count == 1` and
  `count <= dailyShareLimit`; update requires `count == resource.count + 1` and
  `count <= dailyShareLimit` (atomic, no jumps, no decrements). Reads: owner or staff.
  Admin may reset/create/delete any counter.
- **`shareLinks/{shareId}`**
  - `get` is public (so `/share?id=...` resolves for signed-out visitors, including deleted
    links so the UI can say "Share link deleted"). `list` is staff or the link's creator
    (the client query is constrained to `creatorUid == auth.uid`).
  - Create: signed-in, eligible creator (`approved`, `canShare`, not banned/timed out, site
    not read-only/lockdown), `creatorUid == auth.uid`, clean initial record
    (`deleted:false`, `clickCount:0`), fresh `createdAt`, id `sh_…`, and the matching
    `shareQuota/{uid}/days/{quotaDate}` document must exist with `1 <= count <= dailyShareLimit`.
  - Update: anyone (including signed-out) may add exactly `+1` to `clickCount` on a live link
    (not during lockdown); the creator or staff may soft-delete/restore (moderation fields
    only, `deletedBy == auth.uid`); admin has full power.
  - Delete (hard delete): `admin` only, and the admin UI requires password re-authentication.
- **`posts`** — readable while not in lockdown (soft-deleted posts: staff only). Creating
  requires an approved account with `canCreate`; the author is always `auth.uid`; authors may
  edit/soft-delete their own live posts only. `subadmin` can only soft-delete/restore
  (moderation fields only) — never edit content and never hard-delete. `admin` has full power.
  Any signed-in user may bump `viewCount`/`copyCount` by exactly `+1`.
- **Activity subcollections** — a user creates/reads only their own entries; entries are
  immutable (no update/delete). Staff can read activity for oversight.
- **`shareVisits`** — anyone can append a visit (`visitorUid == ""` when signed out, or own
  uid); reads limited to staff or the link's creator; updates forbidden; `admin` may delete.
- **`logs`** — staff read only. Signed-in users may append only with their own identity
  (`actorUid`, `actorEmail`, `actorRole == roleOf(uid)`); anonymous clients may append only
  `auth.signin_failed`. No one (including `admin`) can update or delete.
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
js/app.js             shared core: inline firebaseConfig, auth, i18n (EN/KO), views, editor, share, logging
js/admin.js           admin console logic (own inline firebaseConfig)
seed/initial-posts.json   16 official EN/KO posts (seeded by admin "Seed Official Posts")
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
- **Admin self-approve**: an `admin` whose own `users/{uid}.status` is `pending` or `rejected`
  sees an **Approve my account (self-approve)** panel in Overview / Users & Approvals. It
  writes `status: "approved"`, `approvedBy = own uid`, `approvedAt`, and logs
  `admin.self_approve`. The Users table and Permissions panel show `Approved by` (with
  `(self)` when `approvedBy == uid`).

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
7. In `/admin/` → **Seed & Export** → **Seed Official Posts** to write the 16 official
   bilingual posts into Firestore.
8. For a `subadmin`: create `roles/<uid>` → `{ role: "subadmin" }` in the Console. When they
   sign in, an admin (from `/admin/` → Users & Approvals) approves their `users/<uid>` doc;
   the approval records `approvedBy` as that admin's uid. A `subadmin` can approve/reject
   **plain pending users** (recording `approvedBy` as their own uid) but can never approve
   themselves or touch admin/sub-admin accounts.

### Local verification (no live Firebase traffic)

```bash
# 1) Firestore rules grammar (double review) + role-by-role simulation
#    (admin / subadmin / user / pending / anon). Rules files are NOT in this repo.
node scripts/check_rules.js --firestore /path/to/firestore.rules

# 2) Playwright E2E against the local 127.0.0.1 mock (rules-enforced fake Firestore SDK)
python3 scripts/ui_smoke.py --rules-dir /path/to/rules-dir

# 3) Everything in one go (syntax, rules, repo hygiene, Playwright)
bash scripts/run_all_tests.sh
```

All suites run entirely offline against an in-memory mock that evaluates the real rules file.

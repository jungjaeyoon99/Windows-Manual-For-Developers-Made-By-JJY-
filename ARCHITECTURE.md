# Windows Manual For Developers — Architecture

This document explains **which data lives where** (Realtime Database vs Cloud Firestore),
how the two databases stay consistent, and how access control is layered.
Security-rule source files are **not** stored in this repository — they are kept privately
and pasted into the Firebase Console (see *Deployment* at the bottom).

---

## 1. Why two databases?

Firebase gives this project two complementary services, each used for what it does best:

| Service | Used for | Why |
|---|---|---|
| **Realtime Database** (`asia-southeast1`) | `siteControl`, `roles`, `users`, `shareQuota`, `shareLinks` | Tiny, low-latency tree with live subscriptions: site-wide banners, lockdown, role/status changes, share-link resolution and the atomic daily share counter must update every open client instantly and cost O(1) to look up. |
| **Cloud Firestore** | `posts`, user activity subcollections, `shareVisits`, append-only `logs`, plus three small mirrors | Rich documents with arrays/nested objects (code blocks, Q&A, references), scalable queries, and collection-level audit records. |

Neither database can read the other inside its security rules, so Cloud Firestore keeps three
small **mirror documents** (explained in §4). They are written by the same client action that
changes the Realtime Database value; the Realtime Database stays the source of truth for those fields.

---

## 2. Realtime Database data model (`database.rules.json`, region `asia-southeast1`)

```
siteControl/
  readOnly: boolean            // global read-only mode (banners + blocks create/edit/share)
  lockdown: boolean            // full maintenance wall for non-staff
  autoApproveSignup: boolean   // new signups become "approved" immediately when true
  dailyShareLimit: number      // 0–100, share links per user per day
  maintenanceMessage: string   // shown on the lockdown screen (≤ 500 chars)

roles/{uid}: "admin" | "subadmin" | "user"    // Console-only, clients can never write roles

users/{uid}/
  email, displayName
  status: "pending" | "approved" | "rejected"
  lang: "en" | "ko"
  restrictions: { canCreate, canShare, canEditOwn, banned, timeoutUntil }
  createdAt, lastSeenAt, lastUserAgent
  statusUpdatedAt?, statusUpdatedBy?

shareQuota/{uid}/{YYYY-MM-DD}: number        // daily share-link counter (atomic +1 writes only)

shareLinks/{shareId}/
  creatorUid, postId, createdAt, deleted, deletedAt, deletedBy, clickCount, quotaDate
```

**Access model (Realtime Database)**

- `siteControl` is world-readable (so signed-out visitors can see banners/lockdown) and writable **only by `admin`**.
- `roles` is read-only for everyone and **writable only from the Firebase Console** (`admin` included).
- `users/{uid}`: a person can read/update only their own profile (`lang`, `displayName`, `lastSeenAt`, `lastUserAgent`); **status and restrictions are never self-editable**. Signup may create its own profile only with default restrictions and status `pending` (or `approved` when `autoApproveSignup` is on). `admin` may edit anyone; `subadmin` may only touch accounts whose role is a plain `user` (never `admin`/`subadmin`) and may not change email/createdAt/displayName/lang.
- `shareQuota/{uid}/{date}`: only the owner (approved, not banned, `canShare`, not timed-out, not in read-only/lockdown) can write, and only `+1` at a time while the new value stays `≤ dailyShareLimit`. `admin` may reset any counter.
- `shareLinks/{shareId}`:
  - `create` requires an approved, unrestricted creator, `creatorUid == auth.uid`, a clean initial record (`deleted:false`, `clickCount:0`), the site not being in read-only/lockdown, and enough remaining quota.
  - Anyone (including signed-out visitors) can increment `clickCount` by exactly `+1` on a non-deleted link.
  - The creator, a `subadmin` or an `admin` can soft-delete / restore a link (`deleted` + `deletedAt` + `deletedBy` only).
  - Only `admin` can hard-delete a link node.
- The share-link create call is sent as one **atomic multi-path update** together with the quota increment (`shareLinks/{id}` + `shareQuota/{uid}/{today}`): if the quota write is rejected the link is not created either.

---

## 3. Cloud Firestore data model (`firestore.rules`)

```
posts/{postId}/
  authorUid, authorName, category, shell ("cmd" | "powershell" | "both" | "tool"), tags[]
  title_en, title_ko, summary_en, summary_ko, body_en, body_ko
  codeBlocks[]: { id, label_en, label_ko, shell, code,
                  recoveryOption: "recoverable" | "irreversible" | "none", recoveryCode }
  toolLinks[]:  { name, url, desc_en, desc_ko }
  confer[]:     { title, url, part_en, part_ko }
  qa[]:         { q_en, q_ko, a_en, a_ko }
  viewCount, copyCount, deleted, deletedAt, deletedBy, createdAt, updatedAt

users/{uid}/activity_codes/{logId}/
  postId, postTitle, code, shell, recoveryOption, recoveryCode, copiedAt, userAgent, cookieId

users/{uid}/activity_views/{logId}/
  postId, postTitle, shareId, viewedAt, userAgent, cookieId

shareVisits/{visitId}/
  shareId, postId, creatorUid, visitorUid ("" for anonymous), cookieId, visitedAt, userAgent, referrer

logs/{logId}/                    // append-only, immutable (even for admin)
  actorUid, actorEmail, actorRole, action, targetType, targetId, meta, userAgent, cookieId, createdAt

firestoreRoles/{uid}   // mirror: { role } — Console-only, clients can never write
userStates/{uid}       // mirror: { status, canCreate, canShare, canEditOwn, banned, timeoutUntil, updatedAt, updatedBy }
siteControl/state      // mirror: { readOnly, lockdown, autoApproveSignup, dailyShareLimit, maintenanceMessage, updatedAt, updatedBy }
```

**Access model (Cloud Firestore)**

- `posts` — readable by signed-in/manual visitors while the site is not in lockdown; soft-deleted posts are visible only to staff. Creating requires an approved, unrestricted account with `canCreate`; the author is always `auth.uid`. Authors can edit/soft-delete their own live posts (and only their own). `subadmin` can only soft-delete/restore (moderation fields only) — never content, never hard-delete. `admin` has full power. `delete` (hard delete) is `admin` only and the UI additionally requires password re-authentication before it is called. Any signed-in user can bump `viewCount`/`copyCount` by exactly `+1`.
- `users/{uid}/activity_*` — a user can create/read only their own activity entries; entries are immutable (no update/delete). Staff can read activity for oversight.
- `shareVisits` — anyone can append a visit (anonymous visitors use `visitorUid == ""`); reads are limited to staff or the link's creator; updates are forbidden; only `admin` may delete.
- `logs` — only staff can read. Signed-in users may append entries only with their own identity (`actorUid`, `actorEmail`, and `actorRole` must match). Anonymous clients may append only `auth.signin_failed` entries. No one (including `admin`) can update or delete logs.
- `firestoreRoles` — read-only for the owner/staff, **never client-writable** (Console-only).
- `userStates` — mirrors a user's approval/restriction state for the rules; written together with the Realtime Database profile by signup (self, default pending/auto-approve) and by staff actions approved/restricted users. `subadmin` may only update mirrors of plain `user` accounts and cannot touch `admin`/`subadmin` mirrors.
- `siteControl/state` — mirror of the site-control flags; writable only by `admin`.
- All rules also enforce field types, enums, length limits, and timestamp sanity (server-time window), and require exact key sets on every document.

**Known platform constraint (documented honestly).** Cloud Firestore's rules language has no
loops, no list lambdas, and **recursion is not permitted**, so the rules cannot inspect every
element of the `codeBlocks` array one by one. Top-level post shape (including the `codeBlocks`
list and its maximum size) is validated by the rules, and the mandatory
`recoveryOption` → `recoveryCode` pairing is enforced: (a) by the editor before publishing,
and (b) **per copy record** in `activity_codes` (a `recoverable` entry without a recovery code
is rejected by the rules). The Realtime Database side has no equivalent gap: its rules validate
every field of every node.

---

## 4. Keeping the mirrors in sync

| Realtime Database (source of truth) | Firestore mirror | Written by |
|---|---|---|
| `roles/{uid}` | `firestoreRoles/{uid}` | **Firebase Console only** (admin sets both) |
| `users/{uid}` (status + restrictions) | `userStates/{uid}` | signup (self), admin/subadmin approval & restriction actions in `/admin/` |
| `siteControl/*` | `siteControl/state` | admin in `/admin/` → Site Control (and Share Links quota editor) |

Because Firestore rules cannot read the Realtime Database, these mirrors are what allow the
Cloud Firestore rules to enforce pending/rejected/banned/timeout/read-only/lockdown states.
If a mirror document is missing, the rules treat the user as having no privileges (fail closed).

---

## 5. Frontend structure (this repository — frontend only)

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

- **No separate `firebase-config.js`**: the `firebaseConfig` object is embedded inline at the top of `js/app.js` and `js/admin.js` (as requested).
- **Auth**: Firebase Email/Password. Sign-up asks for a preferred language first; new accounts start `pending` unless `autoApproveSignup` is on. Pending/rejected/banned/timeout gate screens are shown until an admin acts.
- **i18n**: every UI label and every official post has English + Korean; the choice is stored in `wm_lang` cookie, `localStorage`, and `users/{uid}/lang`.
- **Cookies**: `jjy_vid` (persistent visitor id, `SameSite=Lax; path=/`), `wm_lang`, `wm_view_mode`.
- **Logging**: `auth.*`, `post.*`, `code.copy`, `share.*`, `admin.*`, `security.*` are appended to `logs` with `userAgent` and `cookieId`.
- **Soft delete everywhere**: posts and share links set `deleted/deletedAt/deletedBy` and can be restored. Permanent hard delete exists only in `/admin/` → Trash & Hard Delete, only for `admin`, and requires password re-authentication.

---

## 6. Deployment & Firebase Console setup (manual steps)

1. **GitHub Pages** serves this repository (frontend only). No build step is required.
2. **Firebase Console → Authentication → Sign-in method**: enable **Email/Password**.
3. **Firebase Console → Realtime Database** (`asia-southeast1`): paste the RTDB rules provided privately (kept outside this repo).
4. **Firebase Console → Firestore Database**: create the database, then paste the Firestore rules provided privately.
5. **Give yourself admin** (Console-only, both places):
   - Realtime Database → add `roles/<your-uid>: "admin"`
   - Firestore → create `firestoreRoles/<your-uid>` → `{ "role": "admin" }`
6. Sign in on the site once (a `users/<uid>` profile and `userStates/<uid>` mirror are created as `pending`), then in the Console set `users/<uid>/status` to `approved` and `userStates/<uid>.status` to `approved` (or simply approve yourself from another admin account). If you enable `autoApproveSignup` (admin → Site Control) new accounts arrive approved automatically. Also create `siteControl/state` in Firestore (the admin **Site Control → Save** button creates/updates it automatically once you are admin).
7. In `/admin/` → **Seed & Export** → **Seed Official Posts** to write the 16 official bilingual posts into Firestore.
8. In `/admin/` → **Site Control**, set the initial `dailyShareLimit`, `autoApproveSignup`, etc.
9. For a `subadmin`, repeat step 5 with `"subadmin"` in both `roles/<uid>` and `firestoreRoles/<uid>`, and approve their profile with status `approved` and default restrictions.

### Local verification (no live Firebase traffic)

```bash
# 1) Rules grammar + role-by-role simulation (RTDB + Firestore)
#    Rules files are NOT in this repo; point to the private copies (default: ../../downloads/…)
node scripts/check_rules.js --rtdb /path/to/database.rules.json --firestore /path/to/firestore.rules

# 2) Playwright E2E against the local 127.0.0.1 mock (rules-enforced fake Firebase SDK)
python3 scripts/ui_smoke.py --rules-dir /path/to/rules-dir
```

Both suites run entirely offline against an in-memory mock that evaluates the real rules files.

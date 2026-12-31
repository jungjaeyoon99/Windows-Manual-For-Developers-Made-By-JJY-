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
- **Profile menu** (text initial — no avatar photo): Change Password, Language (EN / 한국어),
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
- **My Activity** (`내 활동`) with two sub-tabs: **Copied Codes** (with the side-by-side recovery
  code or a red *Irreversible* badge) and **Viewed Posts** (marking share-link opens).
- **Share links** `/share?id=…`: atomic daily quota (`dailyShareLimit`), click counts, visitor
  tracking (cookie `jjy_vid` for anonymous visitors), soft delete / restore.
- **Soft delete everywhere**; permanent **Hard delete** exists only in `/admin/` → Trash & Hard
  Delete, only for `admin`, and requires password re-authentication.
- **Admin console** (`/admin/`, vertical left sidebar tabs): Overview, Users & Approvals,
  Permissions & Restrictions, Posts Moderation, Share Links & Quota, Site Control, Activity &
  Audit Logs, Trash & Hard Delete, Seed & Export (JSON/CSV).
  `subadmin` gets minimal moderation only: no hard delete, no role changes, no read-only/lockdown,
  no daily-share-limit editing, no touching admin/sub-admin accounts.
- **Site Control**: Read-Only mode, Full Lockdown (maintenance wall), auto-approve signups,
  daily share limit, maintenance message — live for every open client.
- **Logging**: `auth.*`, `post.*`, `code.copy`, `share.*`, `admin.*`, `security.*` with
  User-Agent and cookie id.
- **16 official seeded posts** (`seed/initial-posts.json`) covering BCDEdit Safe Mode, bootlog,
  basevideo, bootstatuspolicy, enumeration, export/import, `/delete`, the raw BCD registry hive,
  SFC, DISM, `0xc0000098`/`winload.efi`, Safe-Mode comparison, `shutdown -s -f -t 0` (the
  irreversible example), Sysinternals PsTools, and Windows Sandbox / VirtualBox.

## Repository layout

```
index.html             router → desktop.html / mobile.html
desktop.html           desktop shell
mobile.html            mobile shell
admin/index.html       admin console
share/index.html       /share?id=… entry (redirects into the app)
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
ARCHITECTURE.md        data model, RTDB vs Firestore, access model, Console setup
```

Firebase security rules are **not** in this repository (see `.gitignore`). They are stored
privately and pasted into the Firebase Console — see `ARCHITECTURE.md` §6 for the exact setup
steps (Auth Email/Password, RTDB rules, Firestore rules, Console-only roles, seed button).

## Firebase project

- Project: `windows-manual-for-developers`
- Realtime Database: `asia-southeast1`
- Auth: Email/Password
- Firestore: `posts`, user activity subcollections, `shareVisits`, `logs` + mirrors
  (`firestoreRoles`, `userStates`, `siteControl/state`)

## Local checks

```bash
# rules grammar + role-by-role simulation (admin, subadmin, user, pending, anon)
node scripts/check_rules.js --rtdb <path>/database.rules.json --firestore <path>/firestore.rules

# Playwright E2E (local 127.0.0.1 mock, zero live Firebase traffic)
python3 scripts/ui_smoke.py --rules-dir <dir-with-rules>
```

---

© 2026 Jeong Jae Yun. All rights reserved.

# Windows Manual For Developers — API Reference

**Portal:** <https://wm.jjy0205.site/api/> · **Machine-readable:** [`/api/openapi.json`](openapi.json) · **Short guide for AI models:** [`/api/llms.txt`](llms.txt)

Windows Manual For Developers is a bilingual (English / 한국어) Windows command reference stored in **Cloud Firestore** (project `windows-manual-for-developers`). This API reads and updates that same live data using **Firebase Authentication (REST)** + **Cloud Firestore (REST)** with the caller's own Firebase **ID token**. There is no API server in between: every request goes straight to Google's Firebase endpoints, and the live Firestore security rules (approval status, `minGrade` grade visibility, soft delete, lockdown / read-only mode, admin bypass) apply exactly as they do in the manual.

- Sign-in is required. The portal at `/api/` shows the documentation and the live "Try it" console only after a successful sign-in (and after the same pending / rejected / banned / timed-out / lockdown gates the manual applies; admins bypass every gate).
- **No security-rule change** was made for this API — it uses only the existing collections: `posts`, `users/{uid}`, `roles/{uid}`, `siteControl/state`, `gradeNames/main`, `taxonomy/main/{categories|shells}`, `trustedDomains/main/hosts`, `logs`, `users/{uid}/activity_*`, `shareLinks`.

---

## 1. Base URLs

| What | URL |
|---|---|
| Sign in (Identity Toolkit) | `https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=AIzaSyBwHCELTBpXhR522e_a0Et4dkox_kO0nGU` |
| Refresh token (Secure Token) | `https://securetoken.googleapis.com/v1/token?key=AIzaSyBwHCELTBpXhR522e_a0Et4dkox_kO0nGU` |
| Firestore REST v1 base | `https://firestore.googleapis.com/v1/projects/windows-manual-for-developers/databases/(default)/documents` |
| Project ID | `windows-manual-for-developers` |
| Public Web API key | `AIzaSyBwHCELTBpXhR522e_a0Et4dkox_kO0nGU` |

The API key identifies the Firebase project; it is already embedded in the manual's public JavaScript and is **not** a user credential.

---

## 2. Quick start (curl)

```bash
KEY="AIzaSyBwHCELTBpXhR522e_a0Et4dkox_kO0nGU"
BASE="https://firestore.googleapis.com/v1/projects/windows-manual-for-developers/databases/(default)/documents"

# 1) Sign in  → localId (uid), idToken, refreshToken, expiresIn
RESP=$(curl -s -X POST "https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=$KEY" \
  -H 'Content-Type: application/json' \
  -d '{"email":"you@example.com","password":"YOUR_PASSWORD","returnSecureToken":true}')
UID=$(echo "$RESP" | python3 -c "import sys,json;print(json.load(sys.stdin)['localId'])")
ID_TOKEN=$(echo "$RESP" | python3 -c "import sys,json;print(json.load(sys.stdin)['idToken'])")
# who am I?  role doc (404 = regular user) + profile (status, grade, restrictions)
curl -s "$BASE/roles/$UID" -H "Authorization: Bearer $ID_TOKEN"
curl -s "$BASE/users/$UID" -H "Authorization: Bearer $ID_TOKEN"

# 2) List the posts this account may see  (regular user, grade 2 example)
curl -s -X POST "$BASE:runQuery" \
  -H "Authorization: Bearer $ID_TOKEN" -H 'Content-Type: application/json' \
  -d '{"structuredQuery":{"from":[{"collectionId":"posts"}],"where":{"compositeFilter":{"op":"AND","filters":[{"fieldFilter":{"field":{"fieldPath":"deleted"},"op":"EQUAL","value":{"booleanValue":false}}},{"fieldFilter":{"field":{"fieldPath":"minGrade"},"op":"LESS_THAN_OR_EQUAL","value":{"integerValue":"2"}}}]}}}}'

# 3) Get one post
curl -s "$BASE/posts/user-owned-post" -H "Authorization: Bearer $ID_TOKEN"

# 4) Create a post (admin, or an approved creator with canCreate) — live immediately
curl -s -X POST "$BASE/posts?documentId=my-new-post" \
  -H "Authorization: Bearer $ID_TOKEN" -H 'Content-Type: application/json' \
  -d @new-post.json      # {"fields": { …all 24 post fields… }} — see §5

# 5) Update fields (repeat updateMask.fieldPaths for each field)
curl -s -X PATCH "$BASE/posts/my-new-post?updateMask.fieldPaths=title_en&updateMask.fieldPaths=updatedAt" \
  -H "Authorization: Bearer $ID_TOKEN" -H 'Content-Type: application/json' \
  -d '{"fields":{"title_en":{"stringValue":"Revised title"},"updatedAt":{"integerValue":"1767268800000"}}}'

# 6) Delete = soft-delete (preferred; author or staff) — restore is staff-only
curl -s -X PATCH "$BASE/posts/my-new-post?updateMask.fieldPaths=deleted&updateMask.fieldPaths=deletedAt&updateMask.fieldPaths=deletedBy&updateMask.fieldPaths=updatedAt" \
  -H "Authorization: Bearer $ID_TOKEN" -H 'Content-Type: application/json' \
  -d "{\"fields\":{\"deleted\":{\"booleanValue\":true},\"deletedAt\":{\"integerValue\":\"$(date +%s000)\"},\"deletedBy\":{\"stringValue\":\"$UID\"},\"updatedAt\":{\"integerValue\":\"$(date +%s000)\"}}}"
# Permanent hard delete: DELETE "$BASE/posts/my-new-post" — admin only (the manual's admin console re-authenticates first)

# Refresh when the ID token expires (~1 hour)
curl -s -X POST "https://securetoken.googleapis.com/v1/token?key=$KEY" \
  -H 'Content-Type: application/x-www-form-urlencoded' \
  --data-urlencode 'grant_type=refresh_token' --data-urlencode "refresh_token=$REFRESH_TOKEN"
# → { "id_token": "<new JWT>", "refresh_token": "…", "expires_in": "3600", "user_id": "<uid>", … }
```

---

## 3. Authentication

### 3.1 Sign in

`POST https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=<API_KEY>`

```json
{ "email": "you@example.com", "password": "YOUR_PASSWORD", "returnSecureToken": true }
```

`200 OK`:

```json
{
  "kind": "identitytoolkit#VerifyPasswordResponse",
  "localId": "<uid>",
  "email": "you@example.com",
  "displayName": "Your Name",
  "idToken": "<JWT, valid about 1 hour>",
  "registered": true,
  "refreshToken": "<long-lived refresh token>",
  "expiresIn": "3600"
}
```

- `localId` is the uid (`request.auth.uid` in the rules).
- Keep `idToken` and `refreshToken` **in memory only** — never in localStorage, cookies or logs.
- Identity Toolkit errors come as `{"error": {"code": 400, "message": "…"}}`:

| `error.message` | Meaning |
|---|---|
| `EMAIL_NOT_FOUND`, `INVALID_PASSWORD`, `INVALID_LOGIN_CREDENTIALS`, `INVALID_EMAIL` | Wrong email or password |
| `TOO_MANY_ATTEMPTS_TRY_LATER` | Too many attempts — wait and retry |
| `USER_DISABLED` | The account is disabled |

### 3.2 Send the token

```
Authorization: Bearer <idToken>
Content-Type: application/json
```

### 3.3 Refresh

`POST https://securetoken.googleapis.com/v1/token?key=<API_KEY>` with `Content-Type: application/x-www-form-urlencoded`:

```
grant_type=refresh_token&refresh_token=<refreshToken>
```

Response (snake_case): `id_token` (new JWT), `refresh_token`, `expires_in` (seconds), `user_id`, `access_token`, `token_type`, `project_id`.

An expired or invalid ID token returns HTTP 401 `{"error": {"code": 401, "status": "UNAUTHENTICATED", …}}` — refresh and retry.

### 3.4 Who am I — role and grade

- `GET …/documents/users/{uid}` → `status` (`pending|approved|rejected`), `restrictions {canCreate, canShare, canEditOwn, banned, timeoutUntil}`, `grade` (1–8 for regular users; 10 for admins, 9 for sub-admins).
- `GET …/documents/roles/{uid}` → `{"role": "admin" | "subadmin"}`. **404 NOT_FOUND means a regular user** (missing document = role `user`).
- Effective grade: admin = 10, sub-admin = 9, otherwise `users/{uid}.grade` (missing = 1).

---

## 4. Firestore typed values

Every field in a Firestore REST request/response is wrapped in a typed-value object:

| Wrapper | JSON |
|---|---|
| `stringValue` | `{ "stringValue": "text" }` |
| `integerValue` | `{ "integerValue": "42" }` — **a string** holding an int64 |
| `doubleValue` | `{ "doubleValue": 1.5 }` |
| `booleanValue` | `{ "booleanValue": true }` |
| `nullValue` | `{ "nullValue": null }` |
| `timestampValue` | `{ "timestampValue": "2027-01-01T00:00:00Z" }` |
| `arrayValue` | `{ "arrayValue": { "values": [ … ] } }` — empty array: `{ "arrayValue": {} }` |
| `mapValue` | `{ "mapValue": { "fields": { … } } }` |
| `referenceValue` | `{ "referenceValue": "projects/…/documents/posts/x" }` |

Documents themselves are `{"name": "...", "fields": { "<field>": <typed value> }, "createTime": "...", "updateTime": "..."}`.

The manual stores **numbers** (`createdAt`, `updatedAt`, `viewCount`, `copyCount`, `deletedAt`) as epoch ms / integer numbers → use `integerValue` (string of digits).

### JavaScript — typed values → plain objects

```js
function fromFsValue(v) {
  if (!v || typeof v !== 'object') return null;
  if ('stringValue' in v) return v.stringValue;
  if ('integerValue' in v) return Number(v.integerValue);
  if ('doubleValue' in v) return Number(v.doubleValue);
  if ('booleanValue' in v) return Boolean(v.booleanValue);
  if ('nullValue' in v) return null;
  if ('timestampValue' in v) return v.timestampValue;
  if ('arrayValue' in v) return ((v.arrayValue && v.arrayValue.values) || []).map(fromFsValue);
  if ('mapValue' in v) return fromFsFields((v.mapValue && v.mapValue.fields) || {});
  if ('referenceValue' in v) return String(v.referenceValue).split('/').pop();
  if ('geoPointValue' in v) return { latitude: v.geoPointValue.latitude, longitude: v.geoPointValue.longitude };
  return null;
}
function fromFsFields(fields) {
  const out = {};
  Object.keys(fields || {}).forEach(function (k) { out[k] = fromFsValue(fields[k]); });
  return out;
}
function runRowsToPosts(rows) {
  return rows.filter(function (r) { return r && r.document; }).map(function (r) {
    const post = fromFsFields(r.document.fields || {});
    post.id = String(r.document.name).split('/').pop();
    return post;
  });
}
```

### Python — typed values → plain dicts

```python
def from_fs_value(v):
    if not isinstance(v, dict):
        return None
    if 'stringValue' in v: return v['stringValue']
    if 'integerValue' in v: return int(v['integerValue'])
    if 'doubleValue' in v: return float(v['doubleValue'])
    if 'booleanValue' in v: return bool(v['booleanValue'])
    if 'nullValue' in v: return None
    if 'timestampValue' in v: return v['timestampValue']
    if 'arrayValue' in v: return [from_fs_value(x) for x in v['arrayValue'].get('values', [])]
    if 'mapValue' in v: return from_fs_fields(v['mapValue'].get('fields', {}))
    if 'referenceValue' in v: return v['referenceValue'].rsplit('/', 1)[-1]
    return None

def from_fs_fields(fields):
    return {k: from_fs_value(v) for k, v in (fields or {}).items()}

def run_rows_to_posts(rows):
    posts = []
    for r in rows:
        doc = (r or {}).get('document')
        if not doc:
            continue
        post = from_fs_fields(doc.get('fields', {}))
        post['id'] = doc['name'].rsplit('/', 1)[-1]
        posts.append(post)
    return posts
```

### Plain → typed (for writes)

```js
function toFsValue(v) {
  if (v === null || v === undefined) return { nullValue: null };
  if (typeof v === 'string') return { stringValue: v };
  if (typeof v === 'boolean') return { booleanValue: v };
  if (typeof v === 'number') return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  if (Array.isArray(v)) return { arrayValue: v.length ? { values: v.map(toFsValue) } : {} };
  if (typeof v === 'object') return { mapValue: { fields: toFsFields(v) } };
  return { nullValue: null };
}
function toFsFields(obj) {
  const fields = {};
  Object.keys(obj).forEach(function (k) { if (obj[k] !== undefined) fields[k] = toFsValue(obj[k]); });
  return fields;
}
```

---

## 5. Endpoints

All paths below are relative to the Firestore base URL:

```
https://firestore.googleapis.com/v1/projects/windows-manual-for-developers/databases/(default)/documents
```

### 5.1 List visible posts — `POST :runQuery`

```json
{
  "structuredQuery": {
    "from": [{ "collectionId": "posts" }],
    "where": { … role-specific, see below … }
  }
}
```

The `where` clause must be one the Firestore **list rule can statically prove** for the caller's role (rules are not filters):

**A. Regular user (grade 1–8)** — `deleted == false AND minGrade <= <own grade>` (composite filter AND; requires the existing composite index `posts(deleted ASC, minGrade ASC)`):

```json
{
  "structuredQuery": {
    "from": [{ "collectionId": "posts" }],
    "where": {
      "compositeFilter": {
        "op": "AND",
        "filters": [
          { "fieldFilter": { "field": { "fieldPath": "deleted" }, "op": "EQUAL", "value": { "booleanValue": false } } },
          { "fieldFilter": { "field": { "fieldPath": "minGrade" }, "op": "LESS_THAN_OR_EQUAL", "value": { "integerValue": "<own grade 1-8>" } } }
        ]
      }
    }
  }
}
```

**B. Sub-admin (grade 9)** — `minGrade <= 9` (soft-deleted posts included):

```json
{
  "structuredQuery": {
    "from": [{ "collectionId": "posts" }],
    "where": { "fieldFilter": { "field": { "fieldPath": "minGrade" }, "op": "LESS_THAN_OR_EQUAL", "value": { "integerValue": "9" } } }
  }
}
```

**C. Admin** — no `where` (every post, every grade, soft-deleted included):

```json
{ "structuredQuery": { "from": [{ "collectionId": "posts" }] } }
```

Optional `"limit": N` bounds the result. Do **not** add other filters or `orderBy` for non-admin queries: they need extra composite indexes and will fail with `FAILED_PRECONDITION`.

**Response** — an array of `RunQueryResponse`:

```json
[
  {
    "document": {
      "name": "projects/windows-manual-for-developers/databases/(default)/documents/posts/bcdedit-safeboot-minimal-network",
      "fields": { "title_en": { "stringValue": "…" }, "minGrade": { "integerValue": "1" } },
      "createTime": "2027-01-01T00:00:00Z",
      "updateTime": "2027-01-01T00:00:00Z"
    },
    "readTime": "2027-01-01T23:59:59.000Z"
  },
  { "readTime": "2027-01-01T23:59:59.000Z" }
]
```

Keep entries that have `document`; the post id is the last segment of `document.name`.

**Rules:** admin → anything. Sub-admin → `isStaff() && minGrade <= viewerGrade()` (9). Regular user → `!lockdown && deleted == false && minGrade <= viewerGrade()`. Signed-out → `viewerGrade()` is 1, so only `deleted == false && minGrade <= 1` while not in lockdown (the portal still requires sign-in).

### 5.2 Get one post — `GET /posts/{postId}`

```bash
curl -s "$BASE/posts/user-owned-post" -H "Authorization: Bearer $ID_TOKEN"
```

**Response:** the Document resource itself (not an array).

**Rules:** admin always; otherwise not lockdown, not soft-deleted, and grade ≥ `minGrade`.
`404 NOT_FOUND` if the post does not exist; `403 PERMISSION_DENIED` if a gate rejected the read.

### 5.3 Create a manual post — `POST /posts?documentId={postId}`

The document id is `documentId` (1–128 chars, no `/`). Body = `{"fields": { … all 24 fields … }}`.

```json
{
  "fields": {
    "authorUid":   { "stringValue": "<your uid>" },
    "authorName":  { "stringValue": "Your Name" },
    "category":    { "stringValue": "system" },
    "shell":       { "stringValue": "cmd" },
    "tags":        { "arrayValue": { "values": [ { "stringValue": "example" }, { "stringValue": "예시" } ] } },
    "title_en":    { "stringValue": "Example command — what it does" },
    "title_ko":    { "stringValue": "예시 명령 — 하는 일" },
    "summary_en":  { "stringValue": "One-paragraph summary in English." },
    "summary_ko":  { "stringValue": "한국어 요약 한 단락." },
    "body_en":     { "stringValue": "**What it does.** Markdown body in English." },
    "body_ko":     { "stringValue": "**무엇을 하나요?** 한국어 본문." },
    "codeBlocks":  { "arrayValue": { "values": [ { "mapValue": { "fields": {
        "id":             { "stringValue": "cb1" },
        "label_en":       { "stringValue": "Run it" },
        "label_ko":       { "stringValue": "실행" },
        "shell":          { "stringValue": "cmd" },
        "code":           { "stringValue": "echo hello" },
        "recoveryOption": { "stringValue": "none" },
        "recoveryCode":   { "stringValue": "" }
    } } } ] } },
    "toolLinks":   { "arrayValue": {} },
    "confer":      { "arrayValue": {} },
    "qa":          { "arrayValue": {} },
    "viewCount":   { "integerValue": "0" },
    "copyCount":   { "integerValue": "0" },
    "deleted":     { "booleanValue": false },
    "deletedAt":   { "integerValue": "0" },
    "deletedBy":   { "stringValue": "" },
    "createdAt":   { "integerValue": "1767268800000" },
    "updatedAt":   { "integerValue": "1767268800000" },
    "isSeed":      { "booleanValue": false },
    "minGrade":    { "integerValue": "1" }
  }
}
```

**Who may create**

- **admin** — any valid post; `authorUid` must be the admin's own uid; `isSeed: true` (official seeded posts) is admin-only and also requires `authorUid == own uid`.
- An **approved** account with `restrictions.canCreate: true` while the site is neither `readOnly` nor `lockdown` — `authorUid` = own uid, `minGrade` ≤ own grade, `viewCount`/`copyCount` 0, `deleted:false`, `deletedAt:0`, `deletedBy:""`, and `createdAt == updatedAt` within [now − 10 min, now + 5 s].

**Field schema (`posts/{postId}` — all 24 keys are required by the rules)**

| Field | Type / limit | Notes |
|---|---|---|
| `authorUid` | string 1–64 | your own uid |
| `authorName` | string 1–100 | display name on the post |
| `category` | taxonomy id | `^[a-z0-9][a-z0-9_-]*$` ≤ 30 chars; an active `taxonomy/main/categories/{id}` (`deleted != true`), or built-in `bcd, recovery, system, tools, compare, general` while no doc exists |
| `shell` | taxonomy id | an active `taxonomy/main/shells/{id}` or built-in `cmd, powershell, both, tool` |
| `tags` | list ≤ 20 | strings |
| `title_en`, `title_ko` | string 1–200 | both required |
| `summary_en`, `summary_ko` | string ≤ 600 | |
| `body_en`, `body_ko` | string ≤ 20000 | Markdown |
| `codeBlocks` | list ≤ 20 | `{ id, label_en, label_ko, shell, code, recoveryOption, recoveryCode }` — **`recoveryOption` is mandatory on every block**: `recoverable` (then `recoveryCode` must be non-empty) \| `irreversible` \| `none` |
| `toolLinks` | list ≤ 20 | `{ name, url, desc_en, desc_ko }` |
| `confer` | list ≤ 20 | `{ title, url, part_en, part_ko }` (the `cf.` references) |
| `qa` | list ≤ 30 | `{ q_en, q_ko, a_en, a_ko }` |
| `viewCount`, `copyCount` | number 0–100000000 | 0 on create |
| `deleted` | bool | `false` on create |
| `deletedAt` | number ≥ 0 | `0` on create |
| `deletedBy` | string ≤ 128 | `""` on create |
| `createdAt` | epoch ms int > 0 | on create equals `updatedAt`; within [now − 10 min, now + 5 s] |
| `updatedAt` | epoch ms int > 0 | on update ≥ stored value, ≤ now + 5 s |
| `isSeed` | bool | `true` only for admin-authored official seeded posts; `false` for normal posts |
| `minGrade` | int 1–10 | lowest grade that may read the post (10 = admin only); non-admin may set ≤ own grade |

**Response:** `200 OK` with the created Document resource (`name` ends in `/posts/my-new-post`). The post is live immediately.

> The rules validate the top-level shape and limits above; per-block requirements such as the mandatory `recoveryOption` are enforced by the manual's editor (and per copy record in `activity_codes`). An admin bypasses the rules' field validation, but keep the exact 24-key schema so the manual UI can display and edit the post.

### 5.4 Update / soft-delete / restore — `PATCH /posts/{postId}?updateMask.fieldPaths=…`

Repeat `updateMask.fieldPaths` for each field to write. Fields not in the mask stay untouched. A PATCH **without** a mask replaces the whole document — always send the mask.

```bash
# edit fields
curl -s -X PATCH "$BASE/posts/my-new-post?updateMask.fieldPaths=title_en&updateMask.fieldPaths=title_ko&updateMask.fieldPaths=updatedAt" \
  -H "Authorization: Bearer $ID_TOKEN" -H 'Content-Type: application/json' \
  -d '{"fields":{"title_en":{"stringValue":"Revised"},"title_ko":{"stringValue":"수정"},"updatedAt":{"integerValue":"<now_ms>"}}}'

# soft delete (author of the post, or sub-admin / admin) — only these 4 keys may change
curl -s -X PATCH "$BASE/posts/my-new-post?updateMask.fieldPaths=deleted&updateMask.fieldPaths=deletedAt&updateMask.fieldPaths=deletedBy&updateMask.fieldPaths=updatedAt" \
  -H "Authorization: Bearer $ID_TOKEN" -H 'Content-Type: application/json' \
  -d '{"fields":{"deleted":{"booleanValue":true},"deletedAt":{"integerValue":"<now_ms>"},"deletedBy":{"stringValue":"<your uid>"},"updatedAt":{"integerValue":"<now_ms>"}}}'

# restore (sub-admin / admin only)
curl -s -X PATCH "$BASE/posts/my-new-post?updateMask.fieldPaths=deleted&updateMask.fieldPaths=deletedAt&updateMask.fieldPaths=deletedBy&updateMask.fieldPaths=updatedAt" \
  -H "Authorization: Bearer $ID_TOKEN" -H 'Content-Type: application/json' \
  -d '{"fields":{"deleted":{"booleanValue":false},"deletedAt":{"integerValue":"0"},"deletedBy":{"stringValue":""},"updatedAt":{"integerValue":"<now_ms>"}}}'

# permanent hard delete — admin only (the manual's admin console requires password re-auth)
curl -s -X DELETE "$BASE/posts/my-new-post" -H "Authorization: Bearer $ID_TOKEN"
```

**Rules for update**

- **admin** — anything.
- **author** — full edit of their own live post: keep `authorUid`, `createdAt`, `viewCount`, `copyCount` unchanged, full 24-key schema, `updatedAt` ≥ stored value and ≤ now + 5 s; or soft-delete it.
- **author / sub-admin** — moderation only: affected keys limited to `deleted, deletedAt, deletedBy, updatedAt`. Soft-delete: `deleted: true`, `deletedAt > 0`, `deletedBy == own uid`. Restore (staff only): `deleted: false`, `deletedAt: 0`, `deletedBy: ""`.
- Any other user — `viewCount` +1 or `copyCount` +1 only (affected key exactly that field, value = stored + 1, and the viewer's grade ≥ `minGrade`, not lockdown).

### 5.5 Site metadata

| Request (after the Firestore base) | Who may read | Content |
|---|---|---|
| `GET /siteControl/state` | public | `readOnly, lockdown, autoApproveSignup (bool), dailyShareLimit (0–100), maintenanceMessage (≤500), updatedAt, updatedBy` |
| `GET /gradeNames/main` | signed in | `names { "1".."10": { en, ko } }, updatedAt, updatedBy` (defaults Grade N / N등급, Admin / 관리자, Sub-admin / 부관리자) |
| `GET /taxonomy/main/categories` | public | collection of `{en, ko, order (0–100), deleted, updatedAt, updatedBy}`; id = last segment of `name` |
| `GET /taxonomy/main/shells` | public | same entry shape (cmd/powershell/both/tool defaults) |
| `GET /trustedDomains/main/hosts` | signed in | collection; id `<host>__<scope>`; `host, policy (trusted\|blocked), scope (exact\|subdomains_only\|include_subdomains), note, deleted, addedAt, addedBy, deletedAt, deletedBy` |
| `GET /users/{uid}` | own doc or staff | `email, displayName, status (pending\|approved\|rejected), lang, restrictions{canCreate, canShare, canEditOwn, banned, timeoutUntil}, grade, createdAt, lastSeenAt, lastUserAgent, approvedBy, approvedAt` |
| `GET /roles/{uid}` | own doc or staff | `{"role": "admin" \| "subadmin"}` — **404 is normal for a regular user** |

Collection GETs return `{"documents": [ {name, fields, …} ]}` — the `documents` key is omitted when the collection is empty.

### 5.6 Audit log & own activity

**Append a log entry — `POST /logs?documentId={logId}`** (append-only, immutable — even an admin cannot update or delete; only admins can read):

```json
{
  "fields": {
    "actorUid":   { "stringValue": "<your uid>" },
    "actorEmail": { "stringValue": "<email in your ID token>" },
    "actorRole":  { "stringValue": "user" },
    "action":     { "stringValue": "post.view" },
    "targetType": { "stringValue": "post" },
    "targetId":   { "stringValue": "user-owned-post" },
    "meta":       { "stringValue": "{}" },
    "userAgent":  { "stringValue": "your-client/1.0" },
    "cookieId":   { "stringValue": "abcdefgh12345678" },
    "createdAt":  { "integerValue": "1767268800000" }
  }
}
```

- `actorUid` = own uid, `actorEmail` = token email, `actorRole` = own role (`user` | `subadmin` | `admin`).
- `action` matches `^(auth|post|code|share|link|admin|security)[.][a-z_.]+$` (3–60 chars; e.g. `post.view`, `post.create`, `post.update`, `post.delete`, `code.copy`, `share.create`).
- `meta` string ≤ 4000 chars; `cookieId` 8–64 chars; `createdAt` within 10 minutes of now.
- Anonymous callers may only append `auth.signin_failed` with empty actor fields and `actorRole: "anon"`.

**Read own activity** — owner or admin (`GET /users/{uid}/activity_<kind>`):

| Collection | Entry fields |
|---|---|
| `activity_codes` | `postId, postTitle, code, shell, recoveryOption, recoveryCode, copiedAt, userAgent, cookieId` |
| `activity_views` | `postId, postTitle, shareId, viewedAt, userAgent, cookieId` |
| `activity_redirects` | `postId, postTitle, url, host, linkKind, linkLabel, trusted, blocked, policy, redirectMode, matchedRule, redirectedAt, userAgent, cookieId` |

Clients may create only their own rows; update/delete is admin-only. A non-admin can never write `redirectMode: "admin_override"`.

### 5.7 Signed-out public reads

- `GET /shareLinks/{shareId}` — public so `/share?id=…` resolves for signed-out visitors (`creatorUid, postId, createdAt, deleted, deletedAt, deletedBy, clickCount, quotaDate`).
- `GET /siteControl/state`, `GET /taxonomy/main/categories`, `GET /taxonomy/main/shells` — public.
- In the rules a signed-out caller counts as Grade 1, so `posts` reads limited to grade-1, non-deleted posts also pass while not in lockdown — but the manual's pages and this portal put sign-in first; use a token for anything else. Everything else (users, roles, gradeNames, trustedDomains, logs, activity) needs a signed-in, permitted account.

---

## 6. Permissions matrix

| Action | anon | pending / rejected / banned / timeout | user (grade g) | subadmin (9) | admin (10) |
|---|---|---|---|---|---|
| `siteControl/state` read | ✅ | ✅ | ✅ | ✅ | ✅ |
| `taxonomy/main/*` list | ✅ | ✅ | ✅ | ✅ | ✅ |
| `shareLinks/{id}` get | ✅ | ✅ | ✅ | ✅ | ✅ |
| `posts` get/list | grade-1, non-deleted, no lockdown | grade ≤ g, non-deleted, no lockdown (rules); portal shows gate | `deleted==false && minGrade<=g`, no lockdown | `minGrade<=9` (incl. soft-deleted) | everything |
| `users/{uid}`, `roles/{uid}` get | ❌ | own only | own only | own + staff list | all |
| `gradeNames/main`, `trustedDomains/main/hosts` | ❌ | UI gate; rules allow signed-in read | ✅ | ✅ | ✅ |
| create post | ❌ | ❌ (needs approved + canCreate; rules deny) | own post if approved & canCreate & not readOnly/lockdown | own post if eligible | any valid post |
| edit own post | ❌ | ❌ | own live post (canEditOwn) | moderation keys only | any |
| soft-delete / restore post | ❌ | ❌ | own live post (soft-delete only) | ✅ (soft-delete + restore) | ✅ |
| hard delete post | ❌ | ❌ | ❌ | ❌ | ✅ |
| append `logs` | `auth.signin_failed` only | own identity | own identity | own identity | own identity |
| read `logs` | ❌ | ❌ | ❌ | ❌ | ✅ |
| own `activity_*` create/read | ❌ | own | own | own | all |
| activity update/delete | ❌ | ❌ | ❌ | ❌ | ✅ |
| write taxonomy / siteControl / gradeNames / hosts | ❌ | ❌ | ❌ | ❌ | ✅ |

Admin is unrestricted everywhere; the only exceptions are `roles/{uid}` (Console-only, never client-writable) and an admin target's `restrictions` map (immutable forever).

The portal additionally mirrors the manual's UI gates: pending / rejected / banned / timed-out accounts and lockdown show a gate card instead of the docs, and admins bypass every gate.

---

## 7. Errors

Firestore REST error shape:

```json
{ "error": { "code": 403, "message": "Missing or insufficient permissions.", "status": "PERMISSION_DENIED" } }
```

| HTTP | `error.status` | Meaning & fix |
|---|---|---|
| 401 | `UNAUTHENTICATED` | Missing, expired or invalid ID token → refresh with Secure Token and retry |
| 403 | `PERMISSION_DENIED` | Security rules rejected the request: wrong query shape for your role, grade < `minGrade`, soft-deleted post, lockdown, wrong role for the write, or a write body whose field set/values don't match the rule |
| 400 | `FAILED_PRECONDITION` | Query needs a composite index (message includes a Firebase Console link) — you added a filter or `orderBy` the documented queries don't have; use the exact shape for your role |
| 404 | `NOT_FOUND` | No such document; `roles/{uid}` 404 = regular user; check `postId` |
| 400 | `INVALID_ARGUMENT` | Malformed body — typically `integerValue` not a string of digits, or a missing `fields` wrapper |
| 429 | `RESOURCE_EXHAUSTED` | Firestore quota / rate limit — back off and retry |

Identity Toolkit (sign-in) errors: see §3.1.

---

## 8. Limits and notes

- **No API server**: no API key of ours to rotate, no per-user API quota. Requests go straight to Firebase Auth and Cloud Firestore REST and count against the project's Firestore quota (Spark/free tier applies).
- Share-link creation is capped for plain users by `siteControl/state.dailyShareLimit`; admin and sub-admin are unlimited.
- Bound large queries with `"limit": N` inside `structuredQuery`.
- `runQuery` without a limit returns full documents (all fields, including long `body_en`/`body_ko`). For listings you only need titles for, read `title_en`, `title_ko`, `minGrade`, `category`, `shell`, `updatedAt` from each `document.fields`.
- Keep ID/refresh tokens in memory only; never log them.
- Writes are live immediately — creating, editing or deleting a post changes what every visitor sees in the manual.

---

## 9. Example AI-agent prompt

> You are using the **Windows Manual For Developers API** (<https://wm.jjy0205.site/api/>). Read <https://wm.jjy0205.site/api/llms.txt> first; the full reference is <https://wm.jjy0205.site/api/docs.md>.
>
> 1. Ask the user for their Windows Manual email and password (never store them). Sign in with `POST https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=AIzaSyBwHCELTBpXhR522e_a0Et4dkox_kO0nGU` and `{ "email", "password", "returnSecureToken": true }`. Keep `idToken` and `refreshToken` in memory only, never print them, and refresh via `https://securetoken.googleapis.com/v1/token` when the token expires (401 UNAUTHENTICATED).
> 2. Determine the account's role and grade: `GET …/documents/roles/{uid}` (404 = regular user) and `GET …/documents/users/{uid}` (grade, status, restrictions).
> 3. To list posts, call `POST …/documents:runQuery` with the `where` clause that matches the role: regular user `deleted == false AND minGrade <= <grade>` (compositeFilter AND), sub-admin `minGrade <= 9`, admin no `where`. Convert Firestore typed values (`stringValue`, `integerValue` as a string, `booleanValue`, `arrayValue.values`, `mapValue.fields`, …) to plain JSON before answering. Keep entries that have `document`.
> 4. To read one post use `GET …/documents/posts/{postId}`.
> 5. Before creating, editing or deleting anything, confirm the exact content with the user. Then use `POST …/documents/posts?documentId=<id>` (all 24 post fields, `authorUid` = the user's uid, epoch-ms `createdAt == updatedAt`, `recoveryOption` on every code block) or `PATCH …/documents/posts/{id}?updateMask.fieldPaths=…` (always send the mask). Changes are live immediately. Soft-delete with the 4 moderation keys; never ask for a hard delete unless the user is an admin who explicitly wants it.
> 6. On `403 PERMISSION_DENIED` explain which rule gate likely applied; on `400 FAILED_PRECONDITION` switch to the documented query shape for the role. Never invent data you did not read from the API.

---

*Content © 2026 Jeong Jae Yun. All rights reserved.*

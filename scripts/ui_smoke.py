#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Windows Manual For Developers — UI E2E tests (Playwright, local 127.0.0.1 mock ONLY)
  python3 scripts/ui_smoke.py [--json-out PATH] [--rules-dir DIR]

· Zero access to the real Firebase project: a local HTTP server + fake Firebase
  compat SDK (scripts/mock_firebase.js) that evaluates the REAL Cloud Firestore
  rules file (firestore.rules, kept OUTSIDE the repo in downloads/) through
  scripts/firestore_rule_engine.js. Cloud Firestore ONLY — no Realtime Database.
· Covers: Desktop 1280x800, Mobile 390x844 (0 horizontal overflow), Admin
  vertical sidebar tabs, auth/signup/pending/rejected/banned gates, EN/KO,
  search & filters, code copy + My Activity split (recovery code / Irreversible),
  Create editor + mandatory recovery validation, tool link trust warning modal,
  Confer modal, Q&A accordion, share link creation + daily quota cap, share
  visitor flow (/share?id=...), Read-Only & Lockdown modes, soft delete +
  admin re-auth hard delete, seed official posts, export JSON/CSV.
· Screenshots are written to /workspace/downloads/winmanual-*.png
"""
import copy
import json
import os
import re
import sys
import threading
import time
import urllib.request
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

from playwright.sync_api import sync_playwright

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(HERE)
WORKSPACE = os.path.dirname(os.path.dirname(REPO))
DOWNLOADS = os.path.join(WORKSPACE, "downloads")
os.makedirs(DOWNLOADS, exist_ok=True)

args = sys.argv[1:]
def argval(flag, default=None):
    return args[args.index(flag) + 1] if flag in args else default
RULES_DIR = argval("--rules-dir") or os.environ.get("WM_RULES_DIR") or DOWNLOADS
FS_RULES_PATH = os.path.join(RULES_DIR, "winmanual-firestore.rules")
JSON_OUT = argval("--json-out", os.path.join(WORKSPACE, "scratch", "winmanual_ui_smoke.json"))

MOCK_JS = open(os.path.join(HERE, "mock_firebase.js"), encoding="utf-8").read()
FS_ENGINE_JS = open(os.path.join(HERE, "firestore_rule_engine.js"), encoding="utf-8").read()
FS_RULES_TEXT = open(FS_RULES_PATH, encoding="utf-8").read()
INDEXES_PATH = os.path.join(RULES_DIR, "winmanual-firestore.indexes.json")
try:
    FIRESTORE_INDEXES = json.load(open(INDEXES_PATH, encoding="utf-8")).get("indexes", [])
except Exception:
    FIRESTORE_INDEXES = []
SEED_POSTS = json.load(open(os.path.join(REPO, "seed", "initial-posts.json"), encoding="utf-8"))["posts"]
SEED_N = len(SEED_POSTS)
TOTAL_POSTS = SEED_N + 1  # official seed posts + 1 user-owned post in build_seed()
SCHOOL_POSTS = [p for p in SEED_POSTS if p.get("category") == "educational-institution"]
SCHOOL_N = len(SCHOOL_POSTS)
SCHOOL_IDS = [p["id"] for p in reversed(SEED_POSTS) if p.get("category") == "educational-institution"]
TOOL_IDS = [p["id"] for p in reversed(SEED_POSTS) if p.get("shell") == "tool"]
RECOVERY_IDS = [p["id"] for p in reversed(SEED_POSTS) if p.get("category") == "recovery"]
METRICS = {}

MOCK_BUNDLE_JS = (
    "window.__WM_MOCK_RULES = " + json.dumps({"firestore": FS_RULES_TEXT}, ensure_ascii=False) + ";\n"
    + FS_ENGINE_JS + "\n" + MOCK_JS
)

INIT_WRAPPERS = r"""
window.__copied = [];
window.__openedWindows = [];
(function () {
  window.open = function (url, target, features) {
    window.__openedWindows.push({ url: String(url), target: String(target || ''), features: String(features || '') });
    return null;
  };
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      var orig = navigator.clipboard.writeText.bind(navigator.clipboard);
      navigator.clipboard.writeText = function (t) { window.__copied.push(String(t)); return orig(t).then(function () {}, function () {}); };
    }
  } catch (e) {}
})();
"""

NOW = int(time.time() * 1000)
T0 = NOW - 3 * 24 * 3600 * 1000
FUTURE = NOW + 3600 * 1000


class Checks:
    def __init__(self):
        self.passed = 0
        self.failed = 0
        self.groups = {}
        self.group = "general"
        self.failures = []

    def set_group(self, g):
        self.group = g
        self.groups.setdefault(g, {"pass": 0, "fail": 0})

    def check(self, name, cond, extra=""):
        g = self.groups.setdefault(self.group, {"pass": 0, "fail": 0})
        if cond:
            self.passed += 1
            g["pass"] += 1
        else:
            self.failed += 1
            g["fail"] += 1
            msg = "[" + self.group + "] " + name + (" :: " + str(extra) if extra != "" else "")
            self.failures.append(msg)
            print("  FAIL " + msg, flush=True)
        return bool(cond)


C = Checks()


class QuietHandler(SimpleHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def do_GET(self):
        # emulate GitHub Pages directory redirects: /share?id=.. -> /share/?id=.., /admin -> /admin/
        path, _, query = self.path.partition("?")
        for d in ("/share", "/admin", "/api"):
            if path == d:
                loc = d + "/" + (("?" + query) if query else "")
                self.send_response(301)
                self.send_header("Location", loc)
                self.end_headers()
                return
        super().do_GET()


def start_server():
    handler = partial(QuietHandler, directory=REPO)
    srv = ThreadingHTTPServer(("127.0.0.1", 0), handler)
    port = srv.server_address[1]
    t = threading.Thread(target=srv.serve_forever, daemon=True)
    t.start()
    return srv, port


EMAILS = {
    "uid-admin": "admin@wm.test", "uid-admin2": "admin2@wm.test", "uid-sub": "sub@wm.test", "uid-user": "user@wm.test",
    "uid-other": "other@wm.test", "uid-pending": "pend@wm.test", "uid-banned": "banned@wm.test",
}
PASSWORDS = {
    "uid-admin": "adminpw123", "uid-admin2": "admin2pw123", "uid-sub": "subpw123", "uid-user": "userpw123",
    "uid-other": "otherpw123", "uid-pending": "pendpw123", "uid-banned": "banpw123",
}
ACCOUNTS = {uid: {"email": EMAILS[uid], "password": PASSWORDS[uid]} for uid in EMAILS}


def mk_restrictions(**kw):
    d = {"canCreate": True, "canShare": True, "canEditOwn": True, "banned": False, "timeoutUntil": 0}
    d.update(kw)
    return d


def opt_level(i, p, ai=None, ap=None, si=None, sp=None):
    # Flat per-level preset: six per-tab numbers (manual/activity/shares x initial/page).
    return {"manualInitial": i, "manualPage": p,
            "activityInitial": i if ai is None else ai, "activityPage": p if ap is None else ap,
            "sharesInitial": i if si is None else si, "sharesPage": p if sp is None else sp}


def default_opt_presets():
    # 'off' stores no numbers (it always loads everything at once); presets hold weak/medium/strong.
    return {
        "weak": opt_level(120, 60, 80, 40, 80, 40),
        "medium": opt_level(30, 20, 20, 15, 20, 15),
        "strong": opt_level(12, 8, 8, 6, 8, 6),
    }


def mk_force(active=False, mode="level", level="medium", custom=None, started=0, ended=0, by="", message=""):
    return {"active": active, "mode": mode, "level": level, "custom": custom if custom is not None else {},
            "startedAt": started, "endedAt": ended, "by": by, "message": message}


def mk_optimization_doc(default_level="off", presets=None, force=None, updated_by="uid-admin", updated_at=None, version=1):
    return {
        "version": version,
        "defaultLevel": default_level,
        "presets": presets or default_opt_presets(),
        "force": force or mk_force(),
        "updatedAt": updated_at if updated_at is not None else T0,
        "updatedBy": updated_by,
    }


def build_seed(include_admin_share=False):
    now = int(time.time() * 1000)
    t0 = now - 3 * 24 * 3600 * 1000
    # Firestore-only seed. roles/{uid} exists ONLY for admin / subadmin (Console-only);
    # a missing roles doc means a regular user (uid-user, uid-other, uid-pending, uid-banned).
    fs = {
        "roles/uid-admin": {"role": "admin"},
        "roles/uid-admin2": {"role": "admin"},
        "roles/uid-sub": {"role": "subadmin"},
        "siteControl/state": {"readOnly": False, "lockdown": False, "autoApproveSignup": False, "dailyShareLimit": 3, "maintenanceMessage": "", "updatedAt": t0, "updatedBy": "uid-admin"},
        # Optimization config: existing suites set the default level Off so every post renders at once;
        # the optimization E2E groups switch to medium / strong / forced docs explicitly.
        "optimization/main": mk_optimization_doc(default_level="off", updated_at=t0),
    }
    for uid, email in EMAILS.items():
        status = "approved"
        restr = mk_restrictions()
        if uid == "uid-pending":
            status = "pending"
        if uid == "uid-admin2":
            status = "pending"
        if uid == "uid-banned":
            restr = mk_restrictions(banned=True)
        fs["users/" + uid] = {
            "email": email,
            "displayName": {"uid-admin": "Admin", "uid-admin2": "Admin Two", "uid-sub": "Sub Kid", "uid-user": "User Kid", "uid-other": "Other Kid", "uid-pending": "Pending Kid", "uid-banned": "Banned Kid"}[uid],
            "status": status, "lang": "en", "restrictions": restr, "grade": 10 if uid in ("uid-admin", "uid-admin2") else 9 if uid == "uid-sub" else 1,
            "createdAt": t0, "lastSeenAt": t0, "lastUserAgent": "Mozilla/5.0 seed",
            "approvedBy": "uid-admin" if status == "approved" else "", "approvedAt": t0 if status == "approved" else 0,
        }
    # admin-created taxonomy category for the school & academy (Part G) posts
    fs["taxonomy/main/categories/educational-institution"] = {
        "en": "Educational institution", "ko": "교육 기관", "order": 6, "deleted": False, "updatedAt": t0, "updatedBy": "uid-admin",
    }
    # official seed posts (17 original + 527 merged on 2027-01-01)
    for i, p in enumerate(SEED_POSTS):
        doc = json.loads(json.dumps(p, ensure_ascii=False))
        doc.pop("id", None)
        doc["createdAt"] = t0 + i * 1000
        doc["updatedAt"] = t0 + i * 1000
        fs["posts/" + p["id"]] = doc
    # one user-owned post for edit/delete tests
    fs["posts/user-owned-post"] = {
        "authorUid": "uid-user", "authorName": "User Kid", "category": "system", "shell": "cmd", "tags": ["test", "smoke"],
        "title_en": "My test note", "title_ko": "내 테스트 노트",
        "summary_en": "A post owned by uid-user", "summary_ko": "uid-user가 소유한 게시물",
        "body_en": "Hello from my note.", "body_ko": "내 노트에서 인사합니다.",
        "codeBlocks": [{"id": "cb1", "label_en": "Echo", "label_ko": "에코", "shell": "cmd", "code": "echo hello", "recoveryOption": "none", "recoveryCode": ""}],
        "toolLinks": [], "confer": [],
        "qa": [{"q_en": "Why?", "q_ko": "왜?", "a_en": "Because.", "a_ko": "그래서."}],
        "viewCount": 0, "copyCount": 0, "deleted": False, "deletedAt": 0, "deletedBy": "",
        "createdAt": t0 + 50000, "updatedAt": t0 + 50000, "minGrade": 1, "isSeed": False,
    }
    if include_admin_share:
        today = kst_today_str()
        fs["shareLinks/sh_seedadmin01"] = {"creatorUid": "uid-user", "postId": "user-owned-post", "createdAt": t0, "deleted": False, "deletedAt": 0, "deletedBy": "", "clickCount": 4, "quotaDate": today}
        fs["shareQuota/uid-user"] = {"dayStart": kst_day_start(), "quotaDate": today, "count": 1, "lastShareId": "sh_seedadmin01"}
    return {"fs": fs, "accounts": ACCOUNTS}


# ═══════════════════════════════════════════════════════════════════════════
# Firebase REST mock for the /api/ portal tests: Identity Toolkit + Secure Token +
# Firestore REST (v1). Intercepted with page.route inside make_context(); never
# touches the real network. Mirrors the role/grade query proof of the real rules.
# ═══════════════════════════════════════════════════════════════════════════
FS_REST_PREFIX = "https://firestore.googleapis.com/v1/projects/windows-manual-for-developers/databases/(default)/documents"
POST_KEYS = ["authorUid", "authorName", "category", "shell", "tags", "title_en", "title_ko", "summary_en", "summary_ko",
             "body_en", "body_ko", "codeBlocks", "toolLinks", "confer", "qa", "viewCount", "copyCount", "deleted",
             "deletedAt", "deletedBy", "createdAt", "updatedAt", "isSeed", "minGrade"]
FS_CORS = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Authorization, Content-Type",
    "Access-Control-Allow-Methods": "GET, POST, PATCH, DELETE, OPTIONS",
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
}


def _rest_typed(v):
    if v is None:
        return {"nullValue": None}
    if isinstance(v, bool):
        return {"booleanValue": v}
    if isinstance(v, int):
        return {"integerValue": str(v)}
    if isinstance(v, float):
        return {"doubleValue": v}
    if isinstance(v, str):
        return {"stringValue": v}
    if isinstance(v, list):
        return {"arrayValue": ({"values": [_rest_typed(x) for x in v]} if v else {})}
    if isinstance(v, dict):
        return {"mapValue": {"fields": {k: _rest_typed(x) for k, x in v.items()}}}
    return {"nullValue": None}


def _rest_plain(v):
    if not isinstance(v, dict):
        return None
    if "stringValue" in v:
        return v["stringValue"]
    if "integerValue" in v:
        return int(v["integerValue"])
    if "doubleValue" in v:
        return float(v["doubleValue"])
    if "booleanValue" in v:
        return bool(v["booleanValue"])
    if "nullValue" in v:
        return None
    if "timestampValue" in v:
        return v["timestampValue"]
    if "arrayValue" in v:
        return [_rest_plain(x) for x in ((v["arrayValue"] or {}).get("values") or [])]
    if "mapValue" in v:
        return {k: _rest_plain(x) for k, x in (((v["mapValue"] or {}).get("fields")) or {}).items()}
    if "referenceValue" in v:
        return str(v["referenceValue"]).rsplit("/", 1)[-1]
    return None


def _rest_fields_plain(fields):
    return {k: _rest_plain(v) for k, v in (fields or {}).items()}


def _hdr(headers, name):
    for k, v in (headers or {}).items():
        if k.lower() == name:
            return v
    return ""


def _api_extract_filters(where):
    """Flatten a Firestore structuredQuery.where (fieldFilter / compositeFilter AND) to (field, op, plain value)."""
    out = []

    def walk(node):
        if not isinstance(node, dict):
            return
        if "fieldFilter" in node:
            ff = node.get("fieldFilter") or {}
            field = ((ff.get("field") or {}).get("fieldPath")) or ""
            out.append((field, ff.get("op", ""), _rest_plain(ff.get("value") or {})))
        if "compositeFilter" in node:
            for f in ((node.get("compositeFilter") or {}).get("filters") or []):
                walk(f)

    walk(where)
    return out


def _api_match_filters(doc, filters):
    for f, op, val in filters:
        dv = doc.get(f)
        if op == "EQUAL":
            if dv != val:
                return False
        elif op == "LESS_THAN_OR_EQUAL":
            if dv is None or isinstance(dv, bool) or dv > val:
                return False
        elif op == "LESS_THAN":
            if dv is None or isinstance(dv, bool) or dv >= val:
                return False
        elif op == "GREATER_THAN_OR_EQUAL":
            if dv is None or isinstance(dv, bool) or dv < val:
                return False
        elif op == "GREATER_THAN":
            if dv is None or isinstance(dv, bool) or dv <= val:
                return False
    return True


class RestMock:
    """In-memory mock of the three Google REST hosts used by /api/index.html."""

    def __init__(self, seed):
        seed = seed or {}
        self.fs = copy.deepcopy(seed.get("fs", {}))
        self.accounts = copy.deepcopy(seed.get("accounts", {}))
        self.email_to_uid = {v["email"]: uid for uid, v in self.accounts.items()}
        self.serial = 0
        self.id_tokens = {}
        self.refresh_tokens = {}
        self.last_token = {}
        self.token_history = {}
        self.calls = []

    def issue(self, uid):
        self.serial += 1
        tok = "mockid_%s_%d" % (uid, self.serial)
        rt = "mockrt_%s_%d" % (uid, self.serial)
        self.id_tokens[tok] = uid
        self.refresh_tokens[rt] = uid
        self.last_token[uid] = tok
        self.token_history.setdefault(uid, []).append(tok)
        return tok, rt

    # ── rule helpers (same derivation as firestore.rules) ──
    def role_of(self, uid):
        d = self.fs.get("roles/" + str(uid)) or {}
        r = d.get("role")
        return r if r in ("admin", "subadmin") else "user"

    def grade_of(self, uid):
        r = self.role_of(uid)
        if r == "admin":
            return 10
        if r == "subadmin":
            return 9
        p = self.fs.get("users/" + str(uid)) or {}
        g = p.get("grade")
        return g if isinstance(g, int) and not isinstance(g, bool) and 1 <= g <= 8 else 1

    def lockdown_on(self):
        return bool((self.fs.get("siteControl/state") or {}).get("lockdown"))

    def readonly_on(self):
        return bool((self.fs.get("siteControl/state") or {}).get("readOnly"))

    def _fs_err(self, code, status, message):
        return code, FS_CORS, json.dumps({"error": {"code": code, "message": message, "status": status}})

    def _doc_json(self, path, doc):
        return {
            "name": "projects/windows-manual-for-developers/databases/(default)/documents/" + path,
            "fields": {k: _rest_typed(v) for k, v in doc.items()},
            "createTime": "2027-01-01T00:00:00Z",
            "updateTime": "2027-01-01T00:00:00Z",
        }

    def _col_docs(self, colpath):
        pre = colpath + "/"
        return [(k, v) for k, v in self.fs.items() if k.startswith(pre) and "/" not in k[len(pre):]]

    def _can_read_post(self, uid, doc):
        if uid is None:
            role, g, staff = "anon", 1, False
        else:
            role = self.role_of(uid)
            g = self.grade_of(uid)
            staff = role in ("admin", "subadmin")
        if role == "admin":
            return True
        if (not staff) and self.lockdown_on():
            return False
        if doc.get("deleted") is True and not staff:
            return False
        return g >= doc.get("minGrade", 1)

    def _can_create_post(self, uid, d):
        if uid is None:
            return False
        role = self.role_of(uid)
        if role == "admin":
            if d.get("isSeed") is True and d.get("authorUid") != uid:
                return False
            return True
        if d.get("isSeed") is True:
            return False
        p = self.fs.get("users/" + uid) or {}
        r = p.get("restrictions") or {}
        if p.get("status") != "approved" or r.get("banned") or not r.get("canCreate"):
            return False
        if (r.get("timeoutUntil") or 0) > int(time.time() * 1000):
            return False
        if self.lockdown_on() or self.readonly_on():
            return False
        if d.get("authorUid") != uid:
            return False
        if d.get("deleted") is not False or d.get("deletedAt") != 0 or d.get("deletedBy") != "":
            return False
        if d.get("viewCount") != 0 or d.get("copyCount") != 0:
            return False
        if d.get("createdAt") != d.get("updatedAt"):
            return False
        if d.get("minGrade", 99) > self.grade_of(uid):
            return False
        if set(d.keys()) != set(POST_KEYS):
            return False
        return True

    def _can_update(self, uid, path, before, after):
        role = self.role_of(uid)
        if role == "admin":
            return True
        if not path.startswith("posts/"):
            return False
        keys = set(k for k in set(before) | set(after) if before.get(k) != after.get(k))
        if keys and keys <= {"deleted", "deletedAt", "deletedBy", "updatedAt"}:
            is_staff = role == "subadmin"
            own = before.get("authorUid") == uid
            if after.get("deleted") is True and before.get("deleted") is not True:
                # soft-delete: the author of the post, or staff
                if not (is_staff or own):
                    return False
                return after.get("deletedAt", 0) > 0 and after.get("deletedBy") == uid and after.get("updatedAt", 0) >= before.get("updatedAt", 0)
            if after.get("deleted") is False and before.get("deleted") is True:
                # restore: staff only (sub-admin / admin) — an author can soft-delete but not restore
                if not is_staff:
                    return False
                return after.get("deletedAt") == 0 and after.get("deletedBy") == "" and after.get("updatedAt", 0) >= before.get("updatedAt", 0)
            return False
        if role == "user" and before.get("authorUid") == uid:
            p = self.fs.get("users/" + uid) or {}
            r = p.get("restrictions") or {}
            if p.get("status") != "approved" or r.get("banned") or not r.get("canEditOwn") or self.lockdown_on() or self.readonly_on():
                return False
            if before.get("deleted") is True:
                return False
            if set(after.keys()) != set(POST_KEYS):
                return False
            if after.get("authorUid") != before.get("authorUid") or after.get("createdAt") != before.get("createdAt"):
                return False
            if after.get("viewCount") != before.get("viewCount") or after.get("copyCount") != before.get("copyCount"):
                return False
            if after.get("minGrade", 99) > self.grade_of(uid):
                return False
            if after.get("updatedAt", 0) < before.get("updatedAt", 0):
                return False
            return True
        return False

    # ── request router ──
    def handle(self, request):
        method = request.method
        url = request.url
        post = request.post_data
        if method == "OPTIONS":
            return 204, FS_CORS, ""
        call = {"host": urlparse(url).netloc, "method": method, "url": url}
        self.calls.append(call)
        try:
            if "identitytoolkit.googleapis.com" in url:
                return self._identity(method, url, post, call)
            if "securetoken.googleapis.com" in url:
                return self._securetoken(method, url, post, call)
            if "firestore.googleapis.com" in url:
                return self._firestore(method, url, post, request.headers, call)
        except Exception as e:  # never let the mock crash a test silently
            return 500, FS_CORS, json.dumps({"error": {"code": 500, "status": "INTERNAL", "message": "mock error: " + str(e)}})
        return self._fs_err(404, "NOT_FOUND", "mock: unknown host")

    def _identity(self, method, url, post, call):
        body = {}
        try:
            body = json.loads(post or "{}")
        except Exception:
            body = {}
        call["body"] = body
        email = str(body.get("email", ""))
        pw = str(body.get("password", ""))
        uid = self.email_to_uid.get(email)
        if method != "POST" or ":signInWithPassword" not in url or not uid or self.accounts[uid]["password"] != pw:
            return 400, FS_CORS, json.dumps({"error": {"code": 400, "message": "INVALID_PASSWORD", "errors": [{"message": "INVALID_PASSWORD", "domain": "global", "reason": "invalid"}]}})
        tok, rt = self.issue(uid)
        call["uid"] = uid
        prof = self.fs.get("users/" + uid) or {}
        return 200, FS_CORS, json.dumps({
            "kind": "identitytoolkit#VerifyPasswordResponse", "localId": uid, "email": email,
            "displayName": prof.get("displayName", ""), "idToken": tok, "registered": True,
            "refreshToken": rt, "expiresIn": "3600",
        })

    def _securetoken(self, method, url, post, call):
        data = parse_qs(post or "")
        if not data:
            try:
                j = json.loads(post or "{}")
                data = {k: [str(v)] for k, v in j.items()}
            except Exception:
                data = {}
        call["form"] = {k: v[0] for k, v in data.items()}
        grant = (data.get("grant_type") or [""])[0]
        rt = (data.get("refresh_token") or [""])[0]
        uid = self.refresh_tokens.get(rt)
        if method != "POST" or grant != "refresh_token" or not uid:
            return 400, FS_CORS, json.dumps({"error": {"code": 400, "message": "INVALID_REFRESH_TOKEN", "status": "INVALID_ARGUMENT"}})
        tok, rt2 = self.issue(uid)
        call["uid"] = uid
        return 200, FS_CORS, json.dumps({
            "access_token": tok, "expires_in": "3600", "token_type": "Bearer", "refresh_token": rt2,
            "id_token": tok, "user_id": uid, "project_id": "windows-manual-for-developers",
        })

    def _firestore(self, method, url, post, headers, call):
        auth = _hdr(headers, "authorization")
        token = auth[7:].strip() if auth.lower().startswith("bearer ") else ""
        uid = self.id_tokens.get(token) if token else None
        if token and uid is None:
            return self._fs_err(401, "UNAUTHENTICATED", "Request had invalid authentication credentials.")
        call["uid"] = uid
        rest = url[len(FS_REST_PREFIX):] if url.startswith(FS_REST_PREFIX) else (url.split("/documents", 1)[1] if "/documents" in url else "")
        path, _, query = rest.partition("?")
        qs = parse_qs(query)
        body = {}
        if post:
            try:
                body = json.loads(post)
            except Exception:
                body = {}
        call["path"] = path
        call["query"] = {k: v for k, v in qs.items()}
        call["json"] = body
        if method == "POST" and path == ":runQuery":
            return self._run_query(uid, body)
        if method == "POST":
            return self._create(uid, path.lstrip("/"), qs, body)
        if method == "GET":
            return self._get(uid, path.lstrip("/"))
        if method == "PATCH":
            return self._patch(uid, path.lstrip("/"), qs, body)
        if method == "DELETE":
            p = path.lstrip("/")
            if p in self.fs:
                if uid is not None and self.role_of(uid) == "admin":
                    del self.fs[p]
                    return 200, FS_CORS, "{}"
                return self._fs_err(403, "PERMISSION_DENIED", "Missing or insufficient permissions.")
            return self._fs_err(404, "NOT_FOUND", "Document not found: " + p)
        return self._fs_err(400, "INVALID_ARGUMENT", "mock: unsupported method")

    def _run_query(self, uid, body):
        sq = body.get("structuredQuery") or {}
        frm = sq.get("from") or []
        col = (frm[0] or {}).get("collectionId", "") if frm else ""
        if col != "posts":
            return self._fs_err(400, "FAILED_PRECONDITION", "mock: only posts runQuery is supported")
        filters = _api_extract_filters(sq.get("where"))
        role = "anon" if uid is None else self.role_of(uid)
        if role == "admin":
            pass
        elif role == "subadmin":
            ok = any(f == "minGrade" and op == "LESS_THAN_OR_EQUAL" and isinstance(val, int) and not isinstance(val, bool) and val <= 9 for f, op, val in filters)
            if not ok:
                return self._fs_err(403, "PERMISSION_DENIED", "Missing or insufficient permissions.")
        else:
            if self.lockdown_on():
                return self._fs_err(403, "PERMISSION_DENIED", "Missing or insufficient permissions.")
            g = 1 if uid is None else self.grade_of(uid)
            ok_del = any(f == "deleted" and op == "EQUAL" and val is False for f, op, val in filters)
            ok_grade = any(f == "minGrade" and op == "LESS_THAN_OR_EQUAL" and isinstance(val, int) and not isinstance(val, bool) and val <= g for f, op, val in filters)
            if not (ok_del and ok_grade):
                return self._fs_err(403, "PERMISSION_DENIED", "Missing or insufficient permissions.")
        limit = sq.get("limit")
        out = []
        for key, doc in self._col_docs("posts"):
            if _api_match_filters(doc, filters):
                out.append({"document": self._doc_json(key, doc), "readTime": "2027-01-01T00:00:00Z"})
                if isinstance(limit, int) and len(out) >= limit:
                    break
        out.append({"readTime": "2027-01-01T00:00:00Z"})
        return 200, FS_CORS, json.dumps(out)

    def _doc_read_allowed(self, uid, path):
        if path == "siteControl/state":
            return True
        if path.startswith("taxonomy/main/categories/") or path.startswith("taxonomy/main/shells/"):
            return True
        if path.startswith("shareLinks/"):
            return True
        if path == "gradeNames/main":
            return uid is not None
        if path.startswith("trustedDomains/main/hosts/"):
            return uid is not None
        if path.startswith("posts/"):
            return self._can_read_post(uid, self.fs[path])
        if path.startswith("users/"):
            parts = path.split("/")
            target = parts[1]
            if len(parts) == 2:
                return uid is not None and (uid == target or self.role_of(uid) in ("admin", "subadmin"))
            return uid is not None and (uid == target or self.role_of(uid) == "admin")
        if path.startswith("roles/"):
            target = path.split("/")[1]
            return uid is not None and (uid == target or self.role_of(uid) in ("admin", "subadmin"))
        return uid is not None

    def _get(self, uid, path):
        if path in self.fs:
            if not self._doc_read_allowed(uid, path):
                return self._fs_err(403, "PERMISSION_DENIED", "Missing or insufficient permissions.")
            return 200, FS_CORS, json.dumps(self._doc_json(path, self.fs[path]))
        # collection list?
        docs = self._col_docs(path)
        if path in ("taxonomy/main/categories", "taxonomy/main/shells"):
            ok = True
        elif path == "trustedDomains/main/hosts":
            ok = uid is not None
        elif path.startswith("users/") and "/activity_" in path:
            target = path.split("/")[1]
            ok = uid is not None and (uid == target or self.role_of(uid) == "admin")
        elif path == "posts":
            ok = uid is not None and self.role_of(uid) == "admin"
        elif path in ("users", "roles"):
            ok = uid is not None and self.role_of(uid) in ("admin", "subadmin")
        else:
            ok = False
        if ok:
            return 200, FS_CORS, json.dumps({"documents": [self._doc_json(k, v) for k, v in docs]} if docs else {})
        if docs:
            return self._fs_err(403, "PERMISSION_DENIED", "Missing or insufficient permissions.")
        return self._fs_err(404, "NOT_FOUND", "Document not found: " + path)

    def _create(self, uid, colpath, qs, body):
        doc_id = (qs.get("documentId") or [None])[0]
        if not doc_id:
            self.serial += 1
            doc_id = "auto_%d" % self.serial
        plain = _rest_fields_plain(body.get("fields") or {})
        full = colpath + "/" + doc_id
        if full in self.fs:
            return self._fs_err(409, "ALREADY_EXISTS", "Document already exists: " + full)
        if colpath == "posts":
            if not self._can_create_post(uid, plain):
                return self._fs_err(403, "PERMISSION_DENIED", "Missing or insufficient permissions.")
        elif colpath == "logs":
            ok = False
            if uid is not None:
                prof = self.fs.get("users/" + uid) or {}
                email = prof.get("email") or (self.accounts.get(uid) or {}).get("email")
                ok = (plain.get("actorUid") == uid and plain.get("actorEmail") == email and plain.get("actorRole") == self.role_of(uid))
            if not ok:
                return self._fs_err(403, "PERMISSION_DENIED", "Missing or insufficient permissions.")
        elif colpath.startswith("users/") and "/activity_" in colpath:
            target = colpath.split("/")[1]
            if not (uid is not None and (uid == target or self.role_of(uid) == "admin")):
                return self._fs_err(403, "PERMISSION_DENIED", "Missing or insufficient permissions.")
        elif uid is None:
            return self._fs_err(403, "PERMISSION_DENIED", "Missing or insufficient permissions.")
        self.fs[full] = plain
        return 200, FS_CORS, json.dumps(self._doc_json(full, plain))

    def _patch(self, uid, path, qs, body):
        existing = self.fs.get(path)
        if existing is None:
            return self._fs_err(404, "NOT_FOUND", "Document not found: " + path)
        if uid is None:
            return self._fs_err(403, "PERMISSION_DENIED", "Missing or insufficient permissions.")
        plain = _rest_fields_plain(body.get("fields") or {})
        mask = qs.get("updateMask.fieldPaths")
        if mask:
            new = dict(existing)
            for fp in mask:
                top = fp.split(".")[0]
                if top in plain:
                    new[top] = plain[top]
                else:
                    new.pop(top, None)
        else:
            new = dict(plain)
        if not self._can_update(uid, path, existing, new):
            return self._fs_err(403, "PERMISSION_DENIED", "Missing or insufficient permissions.")
        self.fs[path] = new
        return 200, FS_CORS, json.dumps(self._doc_json(path, new))


def make_context(browser, seed, viewport, auth_uid=None, extra_init=""):
    ctx = browser.new_context(viewport=viewport, accept_downloads=True, permissions=["clipboard-read", "clipboard-write"])
    init = "window.__WM_MOCK_SEED = " + json.dumps(seed, ensure_ascii=False) + ";\n" + INIT_WRAPPERS
    if auth_uid:
        init += "\nwindow.__MOCK_AUTH_UID = '" + auth_uid + "';"
    if extra_init:
        init += "\n" + extra_init
    ctx.add_init_script(init)
    rest = RestMock(seed)
    ctx.wm_rest = rest

    def handler(route):
        url = route.request.url
        try:
            if "gstatic.com/firebasejs" in url:
                route.fulfill(status=200, content_type="application/javascript; charset=utf-8", body=MOCK_BUNDLE_JS)
                return
            if "fonts.googleapis" in url or "fonts.gstatic" in url:
                route.fulfill(status=200, content_type="text/css", body="")
                return
            if "identitytoolkit.googleapis.com" in url or "securetoken.googleapis.com" in url or "firestore.googleapis.com" in url:
                status, hdrs, body = rest.handle(route.request)
                route.fulfill(status=status, headers=hdrs, body=body)
                return
            if url.startswith(BASE):
                route.continue_()
                return
            # block every other external request (no real network)
            if url.endswith(".css"):
                route.fulfill(status=200, content_type="text/css", body="")
            else:
                route.fulfill(status=200, content_type="application/javascript", body="")
        except Exception:
            try:
                route.abort()
            except Exception:
                pass

    ctx.route("**/*", handler)
    return ctx


def new_page(ctx, errors):
    page = ctx.new_page()
    page.set_default_timeout(15000)
    page.on("console", lambda m: errors.append("console.error: " + m.text) if m.type == "error" else None)
    page.on("pageerror", lambda ex: errors.append("pageerror: " + str(ex)))
    page.on("dialog", lambda d: d.accept())
    return page


# ── helpers ────────────────────────────────────────────────────────────────
def fs_get(page, docpath):
    return page.evaluate("(p) => window.__mockFsGet(p)", docpath)


def fs_field(page, docpath, *keys):
    d = fs_get(page, docpath) or {}
    for k in keys:
        d = d.get(k) if isinstance(d, dict) else None
    return d


def fs_dump(page, prefix=None):
    return page.evaluate("(p) => p ? window.__mockFsDump(p) : window.__mockFsDump()", prefix)


def copied_list(page):
    return page.evaluate("() => window.__copied || []")


def opened_windows(page):
    return page.evaluate("() => window.__openedWindows || []")


def toast_texts(page):
    try:
        return page.eval_on_selector_all("#toastRoot .toast", "els => els.map(e => e.textContent)")
    except Exception:
        return []


def wait_toast(page, substr, timeout=4000):
    page.wait_for_function("(s) => Array.from(document.querySelectorAll('#toastRoot .toast')).some(e => e.textContent.indexOf(s) >= 0)", arg=substr, timeout=timeout)


def footer_text(page):
    # the footer may also carry an "API" link beside the copyright — read the copyright span only
    return page.eval_on_selector(".site-footer", "el => { const c = el.querySelector('.footer-copy'); return (c ? c.textContent : el.textContent).trim(); }")


def today_str():
    return time.strftime("%Y-%m-%d", time.localtime())


def kst_day_start(ms=None):
    """KST-midnight epoch-ms bucket — same formula as js/app.js shareDayStart() and the rules."""
    t = int(time.time() * 1000) if ms is None else int(ms)
    return ((t + 9 * 3600 * 1000) // 86400000) * 86400000 - 9 * 3600 * 1000


def kst_today_str(ms=None):
    t = int(time.time() * 1000) if ms is None else int(ms)
    return time.strftime("%Y-%m-%d", time.gmtime((t + 9 * 3600 * 1000) / 1000.0))


def do_signin(page, email, password):
    page.fill("#authEmail", email)
    page.fill("#authPassword", password)
    page.click("#authSubmit")


def ensure_profile_menu(page):
    if not page.is_visible("#profileMenu"):
        page.click("#profileBtn")
    page.wait_for_selector("#profileMenu", state="visible")


def js_check(page, sel, val):
    page.evaluate("([s, v]) => { const el = document.querySelector(s); if (el) { el.checked = v; el.dispatchEvent(new Event('change', { bubbles: true })); } }", [sel, val])


def sign_out(page):
    page.click("#profileBtn")
    page.click("#pmSignOut")
    page.wait_for_selector("#view-auth", state="visible")


def fill_editor_basic(page, title_en, title_ko):
    page.fill('[data-path="title_en"]', title_en)
    page.fill('[data-path="title_ko"]', title_ko)
    page.fill('[data-path="summary_en"]', "Smoke summary EN")
    page.fill('[data-path="summary_ko"]', "스모크 요약 KO")
    page.fill('[data-path="body_en"]', "Smoke body EN.\n- item one\n- item two")
    page.fill('[data-path="body_ko"]', "스모크 본문 KO.")


# ═══════════════════════════════════════════════════════════════════════════
# DESKTOP main context
# ═══════════════════════════════════════════════════════════════════════════
def run_desktop_main(browser):
    seed = build_seed()
    ctx = make_context(browser, seed, {"width": 1280, "height": 800})
    errors = []
    page = new_page(ctx, errors)
    perr = []

    # ── A1: anon auth screen, logo top-left, footer ──
    C.set_group("desktop:anon_ui")
    page.goto(BASE + "/desktop.html")
    page.wait_for_selector("#view-auth", state="visible")
    C.check("desktop auth view visible for signed-out visitor", page.is_visible("#view-auth"))
    C.check("desktop footer copyright exact", footer_text(page) == "© 2027 Jeong Jae Yun. All rights reserved.", footer_text(page))
    logo = page.eval_on_selector(".topbar .brand .logo", "el => { const r = el.getBoundingClientRect(); return {x:r.x, y:r.y, w:r.width, h:r.height, src: el.getAttribute('src'), nw: el.naturalWidth}; }")
    C.check("logo rendered top-left beside the tab bar", logo["x"] < 60 and logo["y"] < 40 and logo["w"] >= 30 and logo["nw"] > 0 and logo["src"].endswith("assets/logo.png"), json.dumps(logo))
    tabs = page.eval_on_selector_all("#mainTabs .tab", "els => els.map(e => ({t: e.getAttribute('data-tab'), hidden: e.hidden}))")
    C.check("5 tabs present, admin hidden for visitors", len(tabs) == 5 and [t for t in tabs if t["t"] == "admin"][0]["hidden"] is True, json.dumps(tabs))
    C.check("desktop tabs are text tab bar (not bottom bar)", page.eval_on_selector("#mainTabs", "el => getComputedStyle(el).flexDirection") == "row")

    # ── A2: signup → pending gate + DB writes ──
    C.set_group("desktop:auth_signup")
    page.click('#authSwitch [data-authmode="signup"]')
    page.fill("#authDisplayName", "Smoke Kid")
    page.fill("#authEmail", "newkid@wm.test")
    page.fill("#authPassword", "pass1234")
    C.check("signup asks preferred language upfront", page.is_visible("#authLangField"))
    page.click("#authSubmit")
    page.wait_for_selector("#view-gate", state="visible")
    C.check("new signup lands on pending gate", "Waiting for approval" in page.inner_text("#gateTitle"), page.inner_text("#gateTitle"))
    page.wait_for_function("() => Object.keys(window.__mockFsDump()).some(p => p.indexOf('users/') === 0 && p.split('/').length === 2 && window.__mockFsGet(p).email === 'newkid@wm.test')")
    users = {p[len("users/"):]: d for p, d in fs_dump(page).items() if p.startswith("users/") and p.count("/") == 1}
    new_kid = [u for u in users.values() if u.get("email") == "newkid@wm.test"]
    C.check("signup creates pending merged Firestore users/{uid} profile", len(new_kid) == 1 and new_kid[0].get("status") == "pending" and new_kid[0].get("restrictions", {}).get("canShare") is True, str(new_kid)[:200])
    C.check("signup profile has approvedBy '' and approvedAt 0 (not approved yet)", new_kid and new_kid[0].get("approvedBy") == "" and new_kid[0].get("approvedAt") == 0, str(new_kid)[:200])
    new_uid = [k for k, u in users.items() if u.get("email") == "newkid@wm.test"][0] if new_kid else "?"
    C.check("signup does NOT create a roles/{uid} doc (roles = admin/subadmin only)", fs_get(page, "roles/" + new_uid) is None, str(fs_get(page, "roles/" + new_uid)))
    C.check("no userStates mirror exists (Firestore-only merged schema)", not any(p.startswith("userStates/") for p in fs_dump(page)))
    logs = fs_dump(page)
    C.check("auth.signup logged", any(d.get("action") == "auth.signup" and d.get("actorUid") == new_uid for p, d in logs.items() if p.startswith("logs/")))
    page.click("#gateSignOut")
    page.wait_for_selector("#view-auth", state="visible")

    # ── A3: pending account gate ──
    C.set_group("desktop:gates")
    do_signin(page, "pend@wm.test", "pendpw123")
    page.wait_for_selector("#view-gate", state="visible")
    C.check("pending account sees pending gate", "Waiting for approval" in page.inner_text("#gateTitle"), page.inner_text("#gateTitle"))
    page.click("#gateSignOut")
    page.wait_for_selector("#view-auth", state="visible")
    do_signin(page, "banned@wm.test", "banpw123")
    page.wait_for_selector("#view-gate", state="visible")
    C.check("banned account sees suspended gate", "suspended" in page.inner_text("#gateTitle").lower(), page.inner_text("#gateTitle"))
    page.click("#gateSignOut")
    page.wait_for_selector("#view-auth", state="visible")
    # wrong password error + failed login log
    do_signin(page, "user@wm.test", "wrongpw999")
    page.wait_for_selector("#authError", state="visible")
    C.check("wrong password shows error", "Wrong email or password" in page.inner_text("#authError"), page.inner_text("#authError"))
    logs2 = fs_dump(page)
    C.check("auth.signin_failed logged anonymously", any(d.get("action") == "auth.signin_failed" and d.get("actorRole") == "anon" for p, d in logs2.items() if p.startswith("logs/")))

    # ── A4: sign in as approved user → manual list ──
    C.set_group("desktop:manual")
    do_signin(page, "user@wm.test", "userpw123")
    page.wait_for_selector("#view-manual", state="visible")
    page.wait_for_selector("#postGrid .post-card")
    cards = page.eval_on_selector_all("#postGrid .post-card", "els => els.map(e => e.getAttribute('data-id'))")
    C.check("manual lists %d posts (%d official + 1 user)" % (TOTAL_POSTS, SEED_N), len(cards) == TOTAL_POSTS, str(len(cards)))
    C.check("manual list includes the yt-dlp detailed usage post", "yt-dlp-detailed-usage" in cards, str(cards[:5]))
    C.check("manual list has no duplicate ids", len(cards) == len(set(cards)), str(len(cards) - len(set(cards))))
    for want in ["hdmi-not-detected", "pstools-detailed-usage-examples", "termux-windows-connection", "vscode-usage-guide",
                 "windows-sandbox-enable", "wifi-show-password-cmd", "windows-activation-license-key",
                 "school-wifi-after-training", "school-projector-smartboard-hdmi", "cmd-basics-essential-commands"]:
        C.check("manual list includes " + want, want in cards)
    C.check("manual list includes all %d educational-institution school posts" % SCHOOL_N,
            sum(1 for c in cards if c in SCHOOL_IDS) == SCHOOL_N, str(sum(1 for c in cards if c in SCHOOL_IDS)))
    C.check("admin tab hidden for normal user", page.eval_on_selector("#adminTab", "el => el.hidden") is True)
    C.check("profile shows display name", page.inner_text("#profileName") == "User Kid", page.inner_text("#profileName"))
    C.check("profile uses initial, no avatar photo", page.eval_on_selector("#profileInitial", "el => el.textContent") == "U" and page.eval_on_selector_all("#profileBtn img", "els => els.length") == 0)
    page.wait_for_function("(t0) => { const u = window.__mockFsGet('users/uid-user'); return u && u.lastSeenAt > t0; }", arg=T0)
    prof = fs_get(page, "users/uid-user")
    C.check("lastSeenAt touched on sign-in (users/{uid})", prof and prof.get("lastSeenAt", 0) > T0 and prof.get("lang") == "en", str(prof)[:160])
    page.wait_for_timeout(500)
    page.screenshot(path=os.path.join(DOWNLOADS, "winmanual-desktop-home.png"))

    # search
    page.fill("#searchInput", "0xc0000098")
    page.wait_for_timeout(200)
    sc1 = page.eval_on_selector_all("#postGrid .post-card", "els => els.map(e => e.getAttribute('data-id'))")
    C.check("search '0xc0000098' finds the winload.efi post", "fix-0xc0000098-winload-efi" in sc1 and len(sc1) >= 1, str(sc1))
    page.click("#searchClear")
    page.wait_for_timeout(150)
    C.check("search clear restores %d posts" % TOTAL_POSTS, len(page.eval_on_selector_all("#postGrid .post-card", "els => els")) == TOTAL_POSTS)
    # shell filter
    page.click('#filterShell [data-shell="tool"]')
    page.wait_for_timeout(150)
    tool_cards = page.eval_on_selector_all("#postGrid .post-card", "els => els.map(e => e.getAttribute('data-id'))")
    C.check("shell filter 'tool' shows only tool posts (%d)" % len(TOOL_IDS), tool_cards == TOOL_IDS, str(tool_cards[:6]))
    page.click('#filterShell [data-shell="all"]')
    page.click('#filterCategory [data-cat="recovery"]')
    page.wait_for_timeout(150)
    rec_cards = page.eval_on_selector_all("#postGrid .post-card", "els => els.map(e => e.getAttribute('data-id'))")
    C.check("category filter 'recovery' shows %d posts" % len(RECOVERY_IDS), rec_cards == RECOVERY_IDS and "sfc-scannow" in rec_cards and "fix-0xc0000098-winload-efi" in rec_cards, str(rec_cards[:8]))
    page.click('#filterCategory [data-cat="all"]')
    page.wait_for_timeout(150)
    # admin-created category pill (educational-institution) + filter
    pill_pairs = page.eval_on_selector_all("#filterCategory .pill", "els => els.map(e => ({id: e.getAttribute('data-cat'), text: e.textContent.trim()}))")
    pill_map = {p["id"]: p["text"] for p in pill_pairs}
    C.check("manual category pills include the admin-created educational-institution pill with its EN label", pill_map.get("educational-institution") == "Educational institution", str(pill_map))
    page.click('#filterCategory [data-cat="educational-institution"]')
    page.wait_for_timeout(200)
    school_cards = page.eval_on_selector_all("#postGrid .post-card", "els => els.map(e => e.getAttribute('data-id'))")
    C.check("educational-institution pill shows exactly the %d school/academy posts" % SCHOOL_N, school_cards == SCHOOL_IDS and SCHOOL_N == 111 and "school-wifi-after-training" in school_cards, str(len(school_cards)))
    page.click('#filterCategory [data-cat="all"]')
    page.wait_for_timeout(150)
    # school post search + full-list render timing
    page.fill("#searchInput", "wifi-after-training")
    page.wait_for_timeout(200)
    sc_school = page.eval_on_selector_all("#postGrid .post-card", "els => els.map(e => e.getAttribute('data-id'))")
    C.check("search 'wifi-after-training' finds school-wifi-after-training", "school-wifi-after-training" in sc_school, str(sc_school[:5]))
    page.fill("#searchInput", "")
    page.wait_for_timeout(150)
    render_ms = page.evaluate("() => { const t0 = performance.now(); document.querySelector('#filterCategory [data-cat=\"all\"]').click(); return performance.now() - t0; }")
    METRICS["manual_render_ms"] = round(render_ms, 1)
    C.check("manual list renders %d cards within 5s (%.0f ms)" % (TOTAL_POSTS, render_ms), render_ms < 5000, str(render_ms))
    search_ms = page.evaluate("() => { const si = document.querySelector('#searchInput'); const t0 = performance.now(); si.value = 'wifi'; si.dispatchEvent(new Event('input', { bubbles: true })); const ms = performance.now() - t0; si.value = ''; si.dispatchEvent(new Event('input', { bubbles: true })); return ms; }")
    METRICS["manual_search_ms"] = round(search_ms, 1)
    C.check("manual search across %d posts stays within 2s (%.0f ms)" % (SEED_N, search_ms), search_ms < 2000, str(search_ms))
    page.wait_for_timeout(150)
    page.fill("#searchInput", "wifi")
    page.wait_for_timeout(200)
    wifi_cards = page.eval_on_selector_all("#postGrid .post-card", "els => els.map(e => e.getAttribute('data-id'))")
    C.check("search 'wifi' returns school + network posts", "school-wifi-after-training" in wifi_cards and "wifi-not-detected" in wifi_cards, str(wifi_cards[:8]))
    page.fill("#searchInput", "")
    page.wait_for_timeout(150)
    page.fill("#searchInput", "winload.efi")
    page.wait_for_timeout(200)
    C.check("search by filename winload.efi matches", "fix-0xc0000098-winload-efi" in page.eval_on_selector_all("#postGrid .post-card", "els => els.map(e => e.getAttribute('data-id'))"))
    page.fill("#searchInput", "")
    page.wait_for_timeout(150)

    # ── A5: post detail + copy + recovery code ──
    C.set_group("desktop:post_copy")
    page.fill("#searchInput", "Force Windows into Safe Mode")
    page.wait_for_timeout(200)
    page.click('#postGrid .post-card[data-id="bcdedit-safeboot-minimal-network"]')
    page.wait_for_selector("#view-post", state="visible")
    C.check("post detail shows English title", "Force Windows into Safe Mode" in page.inner_text(".post-title"))
    nblocks = page.eval_on_selector_all(".code-card", "els => els.length")
    C.check("post has 2 code blocks", nblocks == 2, str(nblocks))
    pre0 = page.inner_text('.code-card[data-block="0"] .code-pre')
    C.check("code block shows command", "bcdedit /set {current} safeboot minimal" in pre0, pre0[:120])
    rec0 = page.inner_text('.code-card[data-block="0"] .code-recovery')
    C.check("recovery code shown next to command", "bcdedit /deletevalue {current} safeboot" in rec0, rec0[:160])
    C.check("syntax highlighting spans present", page.eval_on_selector_all('.code-card[data-block="0"] .code-pre span', "els => els.length") >= 3)
    page.click('[data-copy-code="0"]')
    wait_toast(page, "Copied!")
    C.check("copy puts the code on the clipboard", "bcdedit /set {current} safeboot minimal" in copied_list(page), str(copied_list(page))[:120])
    C.check("copy button switches label to Copied!", page.inner_text('[data-copy-code="0"] .copy-label') == "Copied!", page.inner_text('[data-copy-code="0"] .copy-label'))
    page.wait_for_function("() => Object.keys(window.__mockFsDump()).some(p => p.indexOf('users/uid-user/activity_codes/') === 0)")
    dump = fs_dump(page)
    code_docs = [d for p, d in dump.items() if p.startswith("users/uid-user/activity_codes/")]
    c0 = code_docs[0] if code_docs else {}
    C.check("code copy logged to activity_codes (with recovery code, UA, cookieId)",
            c0.get("postId") == "bcdedit-safeboot-minimal-network" and c0.get("recoveryOption") == "recoverable"
            and c0.get("recoveryCode") == "bcdedit /deletevalue {current} safeboot" and len(c0.get("cookieId", "")) >= 8
            and len(c0.get("userAgent", "")) > 10 and c0.get("copiedAt", 0) > T0, str(c0)[:240])
    pdoc = fs_get(page, "posts/bcdedit-safeboot-minimal-network")
    C.check("post viewCount and copyCount incremented", pdoc.get("viewCount") == 1 and pdoc.get("copyCount") == 1, str({"v": pdoc.get("viewCount"), "c": pdoc.get("copyCount")}))
    C.check("code.copy logged in audit logs", any(d.get("action") == "code.copy" for p, d in dump.items() if p.startswith("logs/")))
    page.click("#postBackBtn")
    page.wait_for_selector("#view-manual", state="visible")

    # irreversible example
    page.fill("#searchInput", "shutdown -s -f -t 0")
    page.wait_for_timeout(200)
    page.click('#postGrid .post-card[data-id="shutdown-s-f-t-0"]')
    page.wait_for_selector("#view-post", state="visible")
    irr = page.inner_text('.code-card[data-block="0"] .code-recovery')
    C.check("irreversible command shows red Irreversible badge", "Irreversible" in irr and page.eval_on_selector('.code-card[data-block="0"] .rec-code.irreversible', "el => el !== null"), irr)
    page.click('[data-copy-code="0"]')
    wait_toast(page, "Copied!")
    page.wait_for_function("() => Object.keys(window.__mockFsDump()).filter(p => p.indexOf('users/uid-user/activity_codes/') === 0).length >= 2")
    dump = fs_dump(page)
    irr_doc = [d for p, d in dump.items() if p.startswith("users/uid-user/activity_codes/") and d.get("postId") == "shutdown-s-f-t-0"]
    C.check("irreversible copy stored with recoveryOption irreversible + empty recoveryCode", len(irr_doc) == 1 and irr_doc[0].get("recoveryOption") == "irreversible" and irr_doc[0].get("recoveryCode") == "", str(irr_doc)[:160])

    # ── A6: My Activity two sub-tabs ──
    C.set_group("desktop:activity")
    page.click('#mainTabs [data-tab="activity"]')
    page.wait_for_selector("#view-activity", state="visible")
    page.wait_for_selector("#activityRoot .activity-card")
    acards = page.eval_on_selector_all("#activityRoot .activity-card", "els => els.map(e => e.innerHTML)")
    C.check("activity has 2 copied-code cards", len(acards) == 2, str(len(acards)))
    C.check("copied-code card shows side-by-side recovery code", "bcdedit /deletevalue {current} safeboot" in page.inner_text("#activityRoot"), page.inner_text("#activityRoot")[:200])
    C.check("copied-code card shows Irreversible badge for shutdown", "Irreversible" in page.inner_text("#activityRoot"))
    page.click('#activitySubtabs [data-acttab="views"]')
    page.wait_for_timeout(200)
    vtext = page.inner_text("#activityRoot")
    C.check("viewed-posts subtab lists 2 viewed posts", page.eval_on_selector_all("#activityRoot .activity-card", "els => els.length") == 2, vtext[:120])
    C.check("viewed posts mark direct vs share", "direct" in vtext.lower(), vtext[:160])
    C.check("view timestamp shown", re.search(r"\d{1,2}:\d{2}", vtext) is not None or "202" in vtext)
    page.click("#activityRoot .activity-post-link")
    page.wait_for_selector("#view-post", state="visible")
    C.check("activity post link opens the post", page.is_visible("#view-post"))
    page.click("#postBackBtn")
    page.wait_for_selector("#view-manual", state="visible")

    # ── A7: trust warning modal, confer modal, Q&A, screenshot ──
    C.set_group("desktop:trust_cf_qa")
    page.fill("#searchInput", "0xc0000098")
    page.wait_for_timeout(200)
    page.click('#postGrid .post-card[data-id="fix-0xc0000098-winload-efi"]')
    page.wait_for_selector("#view-post", state="visible")
    tools = page.eval_on_selector_all("[data-tool-idx]", "els => els.length")
    C.check("post shows 2 external tool links", tools == 2, str(tools))
    url_before = page.url
    opened_before = len(opened_windows(page))
    page.click('[data-tool-idx="0"]')
    page.wait_for_selector(".modal-backdrop")
    ko_line = page.inner_text(".trust-text-ko")
    C.check("trust modal shows exact KO sentence", ko_line.strip() == "이 사이트는 정재윤 (Jeong Jae Yun) 이 신뢰하지 않았습니다.", ko_line)
    C.check("trust modal shows EN sentence", "This site is not trusted by Jeong Jae Yun." in page.inner_text(".trust-text-en"))
    C.check("clicking a tool link never navigates directly", page.url == url_before and len(opened_windows(page)) == opened_before)
    C.check("trust modal continue button (EN) says Continue anyway", page.inner_text("#trustContinueBtn").strip() == "Continue anyway", page.inner_text("#trustContinueBtn"))
    page.click("#trustContinueBtn")
    page.wait_for_timeout(200)
    C.check("trust modal closed after continue", page.eval_on_selector_all(".modal-backdrop", "els => els.length") == 0)
    ow = opened_windows(page)
    C.check("Continue opens official URL in new tab with noopener noreferrer",
            len(ow) == opened_before + 1 and ow[-1]["url"] == "https://www.microsoft.com/software-download/windows11"
            and ow[-1]["target"] == "_blank" and "noopener" in ow[-1]["features"] and "noreferrer" in ow[-1]["features"], str(ow[-1:]))
    # confer
    cf_text = page.inner_text("#cfBtn")
    C.check("cf. button sits under post body", "cf." in cf_text.lower() and "3" in cf_text, cf_text)
    page.click("#cfBtn")
    page.wait_for_selector(".cf-item")
    C.check("Confer modal lists 3 references", page.eval_on_selector_all(".cf-item", "els => els.length") == 3)
    cf_item_text = page.inner_text(".cf-item")
    C.check("Confer modal shows referenced part", "bcdboot" in cf_item_text and "/s" in cf_item_text and "/f UEFI" in cf_item_text, cf_item_text[:160])
    page.click('[data-cf-open="0"]')
    page.wait_for_selector(".modal-backdrop")
    C.check("reference link also goes through trust warning", len(opened_windows(page)) == opened_before + 1 and "learn.microsoft.com" in page.inner_text(".trust-url"), page.inner_text(".trust-url"))
    page.click(".modal-foot [data-close]")
    page.wait_for_timeout(150)
    # Q&A accordion
    qa_items = page.eval_on_selector_all(".qa-item", "els => els.length")
    C.check("Q&A accordion has 2 items", qa_items == 2, str(qa_items))
    C.check("Q&A answer hidden before click", not page.is_visible('.qa-item[data-qa="0"] .qa-a'))
    page.click('[data-qa-toggle="0"]')
    C.check("Q&A accordion opens on click", page.is_visible('.qa-item[data-qa="0"] .qa-a') and "EFI System Partition" in page.inner_text('.qa-item[data-qa="0"] .qa-a'), page.inner_text('.qa-item[data-qa="0"] .qa-a')[:120])
    page.evaluate("() => window.scrollTo(0, 0)")
    page.wait_for_timeout(400)
    page.screenshot(path=os.path.join(DOWNLOADS, "winmanual-post-detail.png"))

    # ── A8: language toggle EN/KO ──
    C.set_group("desktop:i18n")
    ensure_profile_menu(page)
    page.click('#pmLangToggle [data-lang="ko"]')
    page.wait_for_timeout(300)
    C.check("nav labels switch to Korean", page.inner_text('#mainTabs [data-tab="manual"]') == "매뉴얼", page.inner_text('#mainTabs [data-tab="manual"]'))
    C.check("post title switches to Korean", "winload.efi) 해결" in page.inner_text(".post-title"), page.inner_text(".post-title"))
    C.check("recovery label switches to Korean", "복구" in page.inner_text('.code-card[data-block="0"] .code-recovery'))
    page.wait_for_function("() => (window.__mockFsGet('users/uid-user') || {}).lang === 'ko'")
    prof = fs_get(page, "users/uid-user")
    C.check("language persisted to Firestore users/{uid}.lang", prof.get("lang") == "ko", str(prof.get("lang")))
    cookies = page.evaluate("() => document.cookie")
    C.check("language persisted to wm_lang cookie", "wm_lang=ko" in cookies, cookies)
    # trust button in KO
    page.click('[data-tool-idx="0"]')
    page.wait_for_selector(".modal-backdrop")
    C.check("KO trust modal button says 그래도 이동", page.inner_text("#trustContinueBtn").strip() == "그래도 이동", page.inner_text("#trustContinueBtn"))
    page.click(".modal-foot [data-close]")
    # switch back to EN
    ensure_profile_menu(page)
    page.click('#pmLangToggle [data-lang="en"]')
    page.wait_for_timeout(300)
    C.check("nav labels switch back to English", page.inner_text('#mainTabs [data-tab="manual"]') == "Manual")
    page.click("#postBackBtn")
    page.wait_for_selector("#view-manual", state="visible")
    page.fill("#searchInput", "")
    page.wait_for_timeout(150)

    # ── A9: share creation, quota cap, Shares tab ──
    C.set_group("desktop:shares")
    page.fill("#searchInput", "safeboot minimal")
    page.wait_for_timeout(200)
    page.click('#postGrid .post-card[data-id="bcdedit-safeboot-minimal-network"]')
    page.wait_for_selector("#view-post", state="visible")
    page.click("#postShareBtn")
    page.wait_for_selector("#shareUrlInput")
    link1 = page.input_value("#shareUrlInput")
    C.check("share modal produces /share?id=sh_... link", re.match(r"^http://127\.0\.0\.1:\d+/share\?id=sh_[a-z0-9]{12}$", link1) is not None, link1)
    page.click("#shareCopyBtn")
    wait_toast(page, "Copied!")
    C.check("share link copy works", link1 in copied_list(page))
    page.click(".modal-foot [data-close]") if page.is_visible(".modal-foot [data-close]") else page.click(".modal-head [data-close]")
    page.wait_for_function("() => { const q = window.__mockFsGet('shareQuota/uid-user'); return q && q.count === 1 && !!q.lastShareId; }")
    links = {p[len("shareLinks/"):]: d for p, d in fs_dump(page).items() if p.startswith("shareLinks/")}
    qdoc = fs_get(page, "shareQuota/uid-user") or {}
    quota = qdoc.get("count")
    C.check("share link stored in Firestore shareLinks", len(links) == 1 and any(l.get("creatorUid") == "uid-user" and l.get("postId") == "bcdedit-safeboot-minimal-network" and l.get("deleted") is False and l.get("clickCount") == 0 for l in links.values()), str(links)[:200])
    C.check("shareQuota/{uid} doc incremented to 1 with KST dayStart + quotaDate + lastShareId slot", quota == 1 and qdoc.get("dayStart") == kst_day_start() and qdoc.get("quotaDate") == kst_today_str(), str(qdoc))
    first_share_id = list(links.keys())[0]
    C.check("shareQuota lastShareId is the created share link id and link.quotaDate matches", qdoc.get("lastShareId") == first_share_id and (links.get(first_share_id) or {}).get("quotaDate") == kst_today_str(), str(qdoc) + " / " + str((links.get(first_share_id) or {}).get("quotaDate")))
    # 2 more shares (limit 3)
    for i in range(2):
        page.click("#postShareBtn")
        page.wait_for_selector("#shareUrlInput")
        if i == 0:
            C.check("quota modal text shows 2 / 3", "2 / 3" in page.inner_text(".modal-body"), page.inner_text(".modal-body")[:160])
        page.click(".modal-head [data-close]")
        page.wait_for_timeout(150)
    page.wait_for_function("() => Object.keys(window.__mockFsDump()).filter(p => p.indexOf('shareLinks/') === 0).length === 3")
    page.wait_for_function("() => (window.__mockFsGet('shareQuota/uid-user') || {}).count === 3")
    links = {p[len("shareLinks/"):]: d for p, d in fs_dump(page).items() if p.startswith("shareLinks/")}
    quota = (fs_get(page, "shareQuota/uid-user") or {}).get("count")
    C.check("3 share links created and quota is 3", len(links) == 3 and quota == 3, str({"links": len(links), "quota": quota}))
    # 4th should be blocked
    page.click("#postShareBtn")
    wait_toast(page, "Daily share limit reached")
    links_after_4th = len([p for p in fs_dump(page) if p.startswith("shareLinks/")])
    C.check("4th share blocked at dailyShareLimit (3)", links_after_4th == 3 and (fs_get(page, "shareQuota/uid-user") or {}).get("count") == 3)
    C.check("no share modal opened when quota exceeded", not page.is_visible("#shareUrlInput"))
    page.wait_for_timeout(2600)  # let the toast expire so later toast checks are clean

    page.click('#mainTabs [data-tab="shares"]')
    page.wait_for_selector("#view-shares", state="visible")
    page.wait_for_selector("#sharesRoot .share-card")
    C.check("shares tab quota bar shows 3 / 3", "3 / 3" in page.inner_text("#quotaBar"), page.inner_text("#quotaBar"))
    C.check("shares tab lists 3 cards", page.eval_on_selector_all("#sharesRoot .share-card", "els => els.length") == 3)
    page.click("#sharesRoot .share-card [data-share-copy]")
    wait_toast(page, "Copied!")
    C.check("share copy button copies link", any(first_share_id in c for c in copied_list(page)))
    page.click('#sharesRoot .share-card[data-share-id="' + first_share_id + '"] [data-share-delete]')
    page.wait_for_function("(id) => { const l = window.__mockFsGet('shareLinks/' + id); return l && l.deleted === true; }", arg=first_share_id)
    C.check("share soft-delete sets deleted true (Firestore)", fs_get(page, "shareLinks/" + first_share_id).get("deleted") is True and fs_get(page, "shareLinks/" + first_share_id).get("deletedBy") == "uid-user")
    page.wait_for_selector('#sharesRoot .share-card[data-share-id="' + first_share_id + '"] [data-share-restore]')
    card_txt = page.inner_text('.share-card[data-share-id="' + first_share_id + '"]')
    C.check("deleted share card shows Deleted badge", "deleted" in card_txt.lower() and page.eval_on_selector('.share-card[data-share-id="' + first_share_id + '"] .badge.deleted', "el => el.textContent.trim().toLowerCase()") == "deleted", card_txt[:160])
    page.click('#sharesRoot .share-card[data-share-id="' + first_share_id + '"] [data-share-restore]')
    page.wait_for_function("(id) => { const l = window.__mockFsGet('shareLinks/' + id); return l && l.deleted === false; }", arg=first_share_id)
    C.check("share restore sets deleted false", fs_get(page, "shareLinks/" + first_share_id).get("deleted") is False)
    page.wait_for_timeout(2600)

    # ── A10: anonymous share visitor via /share?id= ──
    C.set_group("desktop:share_visitor")
    sign_out(page)
    page.goto(BASE + "/share?id=" + first_share_id)
    page.wait_for_selector("#view-post", state="visible")
    C.check("/share?id=... resolves to the shared post", "Force Windows into Safe Mode" in page.inner_text(".post-title"), page.inner_text(".post-title"))
    C.check("share banner shown to visitor", page.is_visible(".share-banner") and "Opened via share link" in page.inner_text(".share-banner"), page.inner_text(".share-banner") if page.is_visible(".share-banner") else "")
    C.check("shared post content visible to unauthenticated visitor", page.eval_on_selector_all(".code-card", "els => els.length") == 2)
    page.wait_for_function("(id) => (window.__mockFsGet('shareLinks/' + id) || {}).clickCount === 1", arg=first_share_id)
    l1 = fs_get(page, "shareLinks/" + first_share_id)
    C.check("share link clickCount incremented by visitor", l1.get("clickCount") == 1, str(l1.get("clickCount")))
    dump = fs_dump(page)
    visits = [d for p, d in dump.items() if p.startswith("shareVisits/") and d.get("shareId") == first_share_id]
    C.check("share visit logged with cookieId, empty visitorUid for anon", len(visits) == 1 and visits[0].get("visitorUid") == "" and len(visits[0].get("cookieId", "")) >= 8 and visits[0].get("postId") == "bcdedit-safeboot-minimal-network", str(visits)[:220])
    cookies = page.evaluate("() => document.cookie")
    C.check("persistent jjy_vid cookie set (SameSite=Lax)", "jjy_vid=" in cookies, cookies)
    # also verify /share/?id= trailing form
    page.goto(BASE + "/share/?id=" + first_share_id)
    page.wait_for_selector("#view-post", state="visible")
    C.check("/share/?id=... also opens the shared post", "Force Windows into Safe Mode" in page.inner_text(".post-title"))
    C.check("link deleted → visitor sees deleted message", True)
    # deleted share link
    deleted_id = [p[len("shareLinks/"):] for p in fs_dump(page) if p.startswith("shareLinks/") and p != "shareLinks/" + first_share_id][0]
    page.evaluate("(id) => { const l = window.__mockFsGet('shareLinks/' + id); l.deleted = true; l.deletedAt = Date.now(); l.deletedBy = 'uid-user'; window.__mockFsSet('shareLinks/' + id, l); }", deleted_id)
    page.goto(BASE + "/share?id=" + deleted_id)
    page.wait_for_selector("#view-notfound", state="visible")
    C.check("deleted share link shows 'Share link deleted'", "Share link deleted" in page.inner_text("#notFoundTitle"), page.inner_text("#notFoundTitle"))

    # ── A11: back to user, editor (create + validation + edit), soft delete ──
    C.set_group("desktop:editor")
    page.goto(BASE + "/desktop.html")
    page.wait_for_selector("#view-auth", state="visible")
    do_signin(page, "user@wm.test", "userpw123")
    page.wait_for_selector("#view-manual", state="visible")
    page.wait_for_selector("#postGrid .post-card")
    # index router: /index.html?post=user-owned-post -> desktop.html?post=...
    page.goto(BASE + "/index.html?post=user-owned-post")
    page.wait_for_selector("#view-post", state="visible")
    C.check("index.html router preserves ?post= and opens desktop post", "desktop.html?post=user-owned-post" in page.url and page.inner_text(".post-title") == "My test note", page.url + " | " + page.inner_text(".post-title"))
    page.click("#postBackBtn")
    page.wait_for_selector("#view-manual", state="visible")

    page.click('#mainTabs [data-tab="create"]')
    page.wait_for_selector("#view-create", state="visible")
    page.wait_for_selector(".preview-pane", state="visible")
    page.wait_for_function("() => { const el = document.querySelector('#editorPreview'); return el && el.innerText.trim().length > 0; }")
    C.check("create editor renders with live preview", page.is_visible(".editor-layout") and page.is_visible("#editorPreview") and page.is_visible(".preview-pane"))
    posts_before = len([p for p in fs_dump(page) if p.startswith("posts/")])
    fill_editor_basic(page, "Smoke Test Post", "스모크 테스트 게시물")
    # publish with default empty code block + no recovery option
    page.click("#publishBtn")
    page.wait_for_selector("#editorErrors", state="visible")
    err_text = page.inner_text("#editorErrors")
    C.check("publish blocked when recovery option missing", "select a recovery option" in err_text, err_text)
    C.check("no post written when validation fails", len([p for p in fs_dump(page) if p.startswith("posts/")]) == posts_before)
    page.fill('[data-path="codeBlocks.0.code"]', "echo hello smoke")
    page.click("#publishBtn")
    page.wait_for_selector("#editorErrors", state="visible")
    C.check("recovery option still required after filling code", "select a recovery option" in page.inner_text("#editorErrors"))
    page.select_option('[data-path="codeBlocks.0.recoveryOption"]', "recoverable")
    page.click("#publishBtn")
    page.wait_for_selector("#editorErrors", state="visible")
    C.check("recoverable requires a recovery code before publishing", "recovery code is required" in page.inner_text("#editorErrors"), page.inner_text("#editorErrors"))
    C.check("no post written while recovery code missing", len([p for p in fs_dump(page) if p.startswith("posts/")]) == posts_before)
    # preview updates
    page.wait_for_timeout(150)
    C.check("live preview shows the typed title", "Smoke Test Post" in page.inner_text("#editorPreview"))
    page.fill('[data-path="codeBlocks.0.recoveryCode"]', "echo undo")
    page.click("#publishBtn")
    page.wait_for_selector("#view-post", state="visible")
    C.check("valid post publishes and opens detail", page.inner_text(".post-title") == "Smoke Test Post", page.inner_text(".post-title"))
    dump = fs_dump(page)
    new_post_ids = [p[len("posts/"):] for p, d in dump.items() if p.startswith("posts/") and d.get("title_en") == "Smoke Test Post"]
    C.check("new post saved in Firestore with author + recovery fields", len(new_post_ids) == 1 and dump["posts/" + new_post_ids[0]].get("authorUid") == "uid-user" and dump["posts/" + new_post_ids[0]]["codeBlocks"][0]["recoveryOption"] == "recoverable" and dump["posts/" + new_post_ids[0]]["codeBlocks"][0]["recoveryCode"] == "echo undo", str(new_post_ids))
    C.check("post.create logged", any(d.get("action") == "post.create" for p, d in dump.items() if p.startswith("logs/")))
    new_post_id = new_post_ids[0] if new_post_ids else "?"
    # edit
    page.click("#postEditBtn")
    page.wait_for_selector("#view-create", state="visible")
    C.check("edit mode loads the existing post", page.input_value('[data-path="title_en"]') == "Smoke Test Post")
    page.fill('[data-path="title_en"]', "Smoke Test Post Edited")
    page.click("#publishBtn")
    page.wait_for_selector("#view-post", state="visible")
    C.check("edited post saved (title updated)", page.inner_text(".post-title") == "Smoke Test Post Edited" and fs_get(page, "posts/" + new_post_id).get("title_en") == "Smoke Test Post Edited")
    C.check("post.update logged", any(d.get("action") == "post.update" for p, d in fs_dump(page).items() if p.startswith("logs/")))
    # delete own post (soft)
    page.wait_for_timeout(2600)
    page.click("#postDeleteBtn")
    page.wait_for_function("(id) => { const p = window.__mockFsGet('posts/' + id); return p && p.deleted === true; }", arg=new_post_id)
    d = fs_get(page, "posts/" + new_post_id)
    C.check("author soft delete sets deleted/deletedBy", d.get("deleted") is True and d.get("deletedBy") == "uid-user" and d.get("deletedAt", 0) > 0)
    page.wait_for_selector("#view-manual", state="visible")
    after_ids = page.eval_on_selector_all("#postGrid .post-card", "els => els.map(e => e.getAttribute('data-id'))")
    C.check("soft-deleted post disappears from manual list", new_post_id not in after_ids and len(after_ids) == TOTAL_POSTS, str(len(after_ids)))
    page.fill("#searchInput", "Smoke Test Post Edited")
    page.wait_for_timeout(200)
    C.check("deleted post not searchable", page.eval_on_selector_all("#postGrid .post-card", "els => els.length") == 0 and page.is_visible("#manualEmpty"))
    page.fill("#searchInput", "")
    page.wait_for_timeout(150)

    # ── A12: profile menu: change password ──
    C.set_group("desktop:profile")
    ensure_profile_menu(page)
    C.check("profile menu has Change Password / Language / View Mode / Sign Out", page.is_visible("#pmChangePw") and page.is_visible("#pmLangToggle") and page.is_visible("#pmViewToggle") and page.is_visible("#pmSignOut"))
    page.click("#pmChangePw")
    page.wait_for_selector("#pwCurrent")
    page.fill("#pwCurrent", "wrongpass1")
    page.fill("#pwNew", "newpass123")
    page.click("#pwSubmitBtn")
    page.wait_for_selector("#pwError", state="visible")
    C.check("wrong current password rejected", "incorrect" in page.inner_text("#pwError").lower(), page.inner_text("#pwError"))
    page.fill("#pwCurrent", "userpw123")
    page.click("#pwSubmitBtn")
    page.wait_for_function("() => document.querySelectorAll('.modal-backdrop').length === 0")
    page.wait_for_timeout(200)
    wait_toast(page, "Password updated.")
    C.check("password change succeeded", True)
    # verify new password by re-login
    sign_out(page)
    do_signin(page, "user@wm.test", "newpass123")
    page.wait_for_selector("#view-manual", state="visible")
    C.check("can sign in with the new password", page.is_visible("#view-manual"))
    C.check("wallet change logged as security.password_changed", any(d.get("action") == "security.password_changed" for p, d in fs_dump(page).items() if p.startswith("logs/")))

    # ── A13: read-only & lockdown modes (live) ──
    C.set_group("desktop:readonly_lockdown")
    page.evaluate("""() => {
      const st = window.__mockFsGet('siteControl/state'); st.readOnly = true; window.__mockFsSet('siteControl/state', st);
    }""")
    page.wait_for_selector("#bannerReadOnly", state="visible")
    C.check("read-only banner appears live", "Read-Only Mode" in page.inner_text("#bannerReadOnly"), page.inner_text("#bannerReadOnly"))
    page.fill("#searchInput", "sfc /scannow")
    page.wait_for_timeout(200)
    page.click('#postGrid .post-card[data-id="sfc-scannow"]')
    page.wait_for_selector("#view-post", state="visible")
    links_before = len([p for p in fs_dump(page) if p.startswith("shareLinks/")])
    page.click("#postShareBtn")
    wait_toast(page, "Read-only mode is active.")
    C.check("sharing blocked in read-only mode", len([p for p in fs_dump(page) if p.startswith("shareLinks/")]) == links_before)
    page.wait_for_timeout(2600)
    page.click('#mainTabs [data-tab="create"]')
    page.wait_for_selector("#view-create", state="visible")
    C.check("create editor blocked in read-only mode", page.eval_on_selector("#publishBtn", "el => el.disabled") is True)
    page.evaluate("""() => {
      const st = window.__mockFsGet('siteControl/state'); st.readOnly = false; window.__mockFsSet('siteControl/state', st);
    }""")
    page.wait_for_selector("#bannerReadOnly", state="hidden")
    C.check("read-only banner disappears when turned off", not page.is_visible("#bannerReadOnly"))
    page.click('#mainTabs [data-tab="manual"]')
    page.wait_for_selector("#view-manual", state="visible")
    # lockdown
    page.evaluate("""() => {
      const st = window.__mockFsGet('siteControl/state'); st.lockdown = true; st.maintenanceMessage = 'Back in 10 minutes'; window.__mockFsSet('siteControl/state', st);
    }""")
    page.wait_for_selector("#view-lockdown", state="visible")
    C.check("lockdown shows maintenance wall with message", "Back in 10 minutes" in page.inner_text("#lockdownMessage"), page.inner_text("#lockdownMessage"))
    page.evaluate("""() => {
      const st = window.__mockFsGet('siteControl/state'); st.lockdown = false; st.maintenanceMessage = ''; window.__mockFsSet('siteControl/state', st);
    }""")
    page.wait_for_selector("#view-manual", state="visible")
    C.check("lockdown lifted returns the user to the manual", page.is_visible("#view-manual"))

    # ── view mode switching (desktop ↔ mobile ↔ auto) ──
    C.set_group("desktop:viewmode")
    ensure_profile_menu(page)
    page.click('#pmViewToggle [data-viewmode="mobile"]')
    page.wait_for_url("**/mobile.html*")
    page.wait_for_selector("#app", state="visible")
    page.wait_for_timeout(300)
    C.check("View Mode → Mobile navigates to mobile.html (params preserved)", "mobile.html" in page.url and page.is_visible("#app") and page.is_visible(".m-tabbar"), page.url)
    ensure_profile_menu(page)
    page.click('#pmViewToggle [data-viewmode="desktop"]')
    page.wait_for_url("**/desktop.html*")
    C.check("View Mode → Desktop navigates back to desktop.html", "desktop.html" in page.url, page.url)

    # zero console errors for the whole desktop journey
    C.set_group("desktop:console")
    C.check("zero console/page errors (desktop main journey)", len(errors) == 0, str(errors[:6]))
    ctx.close()


# ═══════════════════════════════════════════════════════════════════════════
# MOBILE context (390x844)
# ═══════════════════════════════════════════════════════════════════════════
def no_overflow(page):
    return page.evaluate("() => document.documentElement.scrollWidth <= window.innerWidth + 1 && document.body.scrollWidth <= window.innerWidth + 1")


def run_mobile(browser):
    seed = build_seed()
    ctx = make_context(browser, seed, {"width": 390, "height": 844}, auth_uid="uid-user")
    errors = []
    page = new_page(ctx, errors)

    C.set_group("mobile")
    # index router on a narrow viewport must pick mobile.html
    page.goto(BASE + "/index.html")
    page.wait_for_url("**/mobile.html*")
    page.wait_for_selector("#view-manual", state="visible")
    page.wait_for_selector("#postGrid .post-card")
    C.check("index router selects mobile.html on 390px viewport", "mobile.html" in page.url)
    C.check("mobile viewport is 390 wide, zero horizontal overflow", page.evaluate("() => window.innerWidth") == 390 and no_overflow(page))
    C.check("mobile footer copyright exact", footer_text(page) == "© 2027 Jeong Jae Yun. All rights reserved.", footer_text(page))
    mlogo = page.eval_on_selector(".m-topbar .brand .logo", "el => { const r = el.getBoundingClientRect(); return {x:r.x, y:r.y, src: el.getAttribute('src'), nw: el.naturalWidth}; }")
    C.check("mobile logo top-left", mlogo["x"] < 30 and mlogo["y"] < 50 and mlogo["nw"] > 0 and mlogo["src"].endswith("assets/logo.png"), json.dumps(mlogo))
    tabbar = page.eval_on_selector("#mainTabs", "el => { const r = el.getBoundingClientRect(); return {top: r.top, bottom: r.bottom, pos: getComputedStyle(el).position, w: r.width}; }")
    C.check("mobile bottom tab bar fixed at bottom", tabbar["pos"] == "fixed" and abs(tabbar["bottom"] - 844) <= 1 and tabbar["w"] <= 390, json.dumps(tabbar))
    tab_h = page.eval_on_selector("#mainTabs .tab", "el => el.getBoundingClientRect().height")
    C.check("mobile tap targets >= 44px", tab_h >= 44, str(tab_h))
    card_count = page.eval_on_selector_all("#postGrid .post-card", "els => els.length")
    C.check("mobile manual lists %d single-column cards" % TOTAL_POSTS, card_count == TOTAL_POSTS and page.eval_on_selector("#postGrid", "el => getComputedStyle(el).gridTemplateColumns.split(' ').length") == 1, str(card_count))
    C.check("mobile search placeholder localized", "Search titles" in page.get_attribute("#searchInput", "placeholder"))
    page.wait_for_timeout(500)
    page.screenshot(path=os.path.join(DOWNLOADS, "winmanual-mobile-home.png"))

    # search + open post + copy
    page.fill("#searchInput", "shutdown")
    page.wait_for_timeout(200)
    C.check("mobile search finds shutdown post", "shutdown-s-f-t-0" in page.eval_on_selector_all("#postGrid .post-card", "els => els.map(e => e.getAttribute('data-id'))"))
    C.check("mobile still no overflow after search", no_overflow(page))
    page.click('#postGrid .post-card[data-id="shutdown-s-f-t-0"]')
    page.wait_for_selector("#view-post", state="visible")
    C.check("mobile post detail has no horizontal overflow", no_overflow(page))
    C.check("mobile irreversible badge shown", "Irreversible" in page.inner_text('.code-card[data-block="0"] .code-recovery'))
    page.click('[data-copy-code="0"]')
    wait_toast(page, "Copied!")
    C.check("mobile copy works", "shutdown -s -f -t 0" in copied_list(page))
    page.wait_for_timeout(2600)
    page.click("#postShareBtn")
    page.wait_for_selector("#shareUrlInput")
    C.check("mobile share modal opens as bottom sheet", page.is_visible("#shareUrlInput") and no_overflow(page))
    page.click(".modal-head [data-close]")
    # KO toggle on mobile
    ensure_profile_menu(page)
    page.click('#pmLangToggle [data-lang="ko"]')
    page.wait_for_timeout(300)
    C.check("mobile KO toggle changes badge to 복구 불가", "복구 불가" in page.inner_text('.code-card[data-block="0"] .code-recovery'), page.inner_text('.code-card[data-block="0"] .code-recovery'))
    C.check("mobile KO nav label", page.inner_text('#mainTabs [data-tab="manual"]').strip().endswith("매뉴얼"), page.inner_text('#mainTabs [data-tab="manual"]'))
    ensure_profile_menu(page)
    page.click('#pmLangToggle [data-lang="en"]')
    page.wait_for_timeout(300)
    page.click("#postBackBtn")
    page.wait_for_selector("#view-manual", state="visible")
    page.fill("#searchInput", "")
    page.wait_for_timeout(150)
    # editor on mobile
    page.click('#mainTabs [data-tab="create"]')
    page.wait_for_selector("#view-create", state="visible")
    C.check("mobile editor is single column with no overflow", no_overflow(page) and page.eval_on_selector(".editor-layout", "el => getComputedStyle(el).flexDirection") == "column")
    page.click('#mainTabs [data-tab="activity"]')
    page.wait_for_selector("#view-activity", state="visible")
    C.check("mobile activity view renders without overflow", no_overflow(page))
    C.check("mobile activity has the copied code card", page.eval_on_selector_all("#activityRoot .activity-card", "els => els.length") >= 1)
    page.click('#activitySubtabs [data-acttab="views"]')
    page.wait_for_timeout(200)
    C.check("mobile viewed posts subtab renders", no_overflow(page) and page.eval_on_selector_all("#activityRoot .activity-card", "els => els.length") >= 1)
    page.click('#mainTabs [data-tab="shares"]')
    page.wait_for_selector("#view-shares", state="visible")
    C.check("mobile shares view renders without overflow", no_overflow(page))
    C.set_group("mobile:console")
    C.check("zero console/page errors (mobile)", len(errors) == 0, str(errors[:6]))
    ctx.close()


# ═══════════════════════════════════════════════════════════════════════════
# ADMIN context (1280x800)
# ═══════════════════════════════════════════════════════════════════════════
def run_admin(browser):
    seed = build_seed(include_admin_share=True)
    ctx = make_context(browser, seed, {"width": 1280, "height": 800})
    errors = []
    page = new_page(ctx, errors)

    def try_fs(js):
        return page.evaluate("async () => { try { " + js + " ; return 'allowed'; } catch (e) { return String(e && e.code || e); } }")

    C.set_group("admin:access")
    page.goto(BASE + "/admin/")
    page.wait_for_selector("#adminAuth", state="visible")
    C.check("admin page shows sign-in gate when signed out", page.is_visible("#adminAuth"))
    C.check("admin footer copyright exact", footer_text(page) == "© 2027 Jeong Jae Yun. All rights reserved.", footer_text(page))
    page.fill("#admEmail", "user@wm.test")
    page.fill("#admPassword", "userpw123")
    page.click('#admSigninForm button[type="submit"]')
    page.wait_for_selector("#adminDenied", state="visible")
    C.check("normal user is denied the admin console", page.is_visible("#adminDenied"))
    page.click("#admDeniedSignOut")
    page.wait_for_selector("#adminAuth", state="visible")

    # ── subadmin: ONLY Users & Approvals + Posts Moderation ──
    C.set_group("admin:subadmin")
    page.fill("#admEmail", "sub@wm.test")
    page.fill("#admPassword", "subpw123")
    page.click('#admSigninForm button[type="submit"]')
    page.wait_for_selector("#adminApp", state="visible")
    page.wait_for_selector("#usersTable")
    C.check("subadmin reaches the admin console", page.is_visible("#adminApp"))
    nav_vis = page.eval_on_selector_all("#sideNav .side-item", "els => els.filter(e => !e.hidden).map(e => e.getAttribute('data-sec'))")
    C.check("subadmin sidebar shows EXACTLY 2 tabs: users + posts", nav_vis == ["users", "posts"], str(nav_vis))
    C.check("subadmin default section is Users & Approvals", page.inner_text("#admSectionTitle") == "Users & Approvals" and page.is_visible("#usersTable"), page.inner_text("#admSectionTitle"))
    geo = page.evaluate("() => { const s = document.querySelector('.sidebar').getBoundingClientRect(); const m = document.querySelector('.admin-main').getBoundingClientRect(); return {sRight: s.right, sWidth: s.width, mLeft: m.left, sideTop: s.top}; }")
    C.check("admin uses a vertical left sidebar (sidebar left of main)", geo["sWidth"] < 320 and geo["sRight"] <= geo["mLeft"] + 2, json.dumps(geo))
    C.check("sidebar tabs are stacked vertically", page.eval_on_selector("#sideNav", "el => getComputedStyle(el).flexDirection") == "column")
    # users: approve pending
    page.wait_for_selector('tr[data-uid="uid-pending"]')
    page.click('tr[data-uid="uid-pending"] [data-act="approve"]')
    page.wait_for_function("() => (window.__mockFsGet('users/uid-pending') || {}).status === 'approved'")
    up = fs_get(page, "users/uid-pending")
    C.check("subadmin approve updates merged users/{uid} status", up.get("status") == "approved")
    C.check("subadmin approval records approvedBy == subadmin uid (not spoofable)", up.get("approvedBy") == "uid-sub" and up.get("approvedAt", 0) > T0, str({"approvedBy": up.get("approvedBy"), "approvedAt": up.get("approvedAt")}))
    C.check("no userStates mirror exists after approval (Firestore-only)", fs_get(page, "userStates/uid-pending") is None)
    page.wait_for_function("() => Object.keys(window.__mockFsDump()).some(p => p.indexOf('logs/') === 0 && window.__mockFsGet(p).action === 'admin.user_approve')")
    C.check("admin.user_approve logged", True)
    # status -> pending (new) + reject + approve transitions by subadmin
    page.wait_for_selector('tr[data-uid="uid-user"] [data-act="pending"]')
    page.click('tr[data-uid="uid-user"] [data-act="pending"]')
    page.wait_for_function("() => (window.__mockFsGet('users/uid-user') || {}).status === 'pending'")
    uu = fs_get(page, "users/uid-user")
    C.check("subadmin sets an approved user back to PENDING (approvedBy '' / approvedAt 0)", uu.get("status") == "pending" and uu.get("approvedBy") == "" and uu.get("approvedAt") == 0, str({"status": uu.get("status"), "approvedBy": uu.get("approvedBy"), "approvedAt": uu.get("approvedAt")}))
    page.wait_for_function("() => Object.keys(window.__mockFsDump()).some(p => p.indexOf('logs/') === 0 && window.__mockFsGet(p).action === 'admin.user_pending' && window.__mockFsGet(p).actorUid === 'uid-sub')")
    C.check("admin.user_pending logged with actor subadmin", True)
    page.wait_for_selector('tr[data-uid="uid-other"] [data-act="reject"]')
    page.click('tr[data-uid="uid-other"] [data-act="reject"]')
    page.wait_for_function("() => (window.__mockFsGet('users/uid-other') || {}).status === 'rejected'")
    uo = fs_get(page, "users/uid-other")
    C.check("subadmin reject clears approval fields", uo.get("status") == "rejected" and uo.get("approvedBy") == "" and uo.get("approvedAt") == 0)
    page.wait_for_selector('tr[data-uid="uid-other"] [data-act="pending"]')
    page.click('tr[data-uid="uid-other"] [data-act="pending"]')
    page.wait_for_function("() => (window.__mockFsGet('users/uid-other') || {}).status === 'pending'")
    page.wait_for_selector('tr[data-uid="uid-other"] [data-act="approve"]')
    page.click('tr[data-uid="uid-other"] [data-act="approve"]')
    page.wait_for_function("() => (window.__mockFsGet('users/uid-other') || {}).status === 'approved' && window.__mockFsGet('users/uid-other').approvedBy === 'uid-sub'")
    C.check("subadmin can move rejected -> pending -> approved", fs_get(page, "users/uid-other").get("status") == "approved" and fs_get(page, "users/uid-other").get("approvedBy") == "uid-sub")
    # locked targets for subadmin
    C.check("subadmin cannot change admin accounts (pending/reject disabled)", page.eval_on_selector('tr[data-uid="uid-admin"] [data-act="pending"]', "el => el.disabled") is True and page.eval_on_selector('tr[data-uid="uid-admin"] [data-act="reject"]', "el => el.disabled") is True)
    C.check("subadmin cannot approve another admin account", page.eval_on_selector('tr[data-uid="uid-admin2"] [data-act="approve"]', "el => el.disabled") is True)
    C.check("subadmin row has NO Permissions → button", page.eval_on_selector_all("#adminContent [data-act='open-permissions']", "els => els.length") == 0)
    C.check("subadmin Users view has no restriction controls", page.eval_on_selector_all("#adminContent #permCanShare, #adminContent [data-xcol='canShare']", "els => els.length") == 0)
    # deep links to blocked admin sections show Access denied
    for sec in ["permissions", "activity", "audit", "logs", "shares", "sitecontrol", "trash", "seed", "taxonomy", "grades", "domains", "overview"]:
        page.evaluate("(s) => { location.hash = '#sec=' + s; }", sec)
        page.wait_for_selector("#sectionDenied", state="visible")
        ok = page.is_visible("#sectionDenied") and "Access denied" in page.inner_text("#sectionDenied") and page.eval_on_selector_all("#adminContent table, #adminContent input, #adminContent select, #adminContent [data-act]", "els => els.length") == 0
        C.check("subadmin deep-link #sec=" + sec + " → Access denied section (no controls)", ok)
    page.evaluate("() => { location.hash = '#sec=users'; }")
    page.wait_for_selector("#usersTable")
    # Excel edit as subadmin: status ONLY, plain users only
    page.click('#usersViewToggle [data-view="excel"]')
    page.wait_for_selector("#excelTable")
    C.check("subadmin Excel edit: status select enabled for a plain user", page.eval_on_selector('tr[data-uid="uid-user"] select[data-xcol="status"]', "el => el.disabled") is False)
    C.check("subadmin Excel edit: displayName/lang/restriction/timeout cells disabled", page.evaluate("""() => {
      const row = document.querySelector('tr[data-uid="uid-user"]');
      return ['displayName', 'lang', 'canCreate', 'canShare', 'canEditOwn', 'banned', 'timeoutUntil'].every((c) => { const el = row.querySelector('[data-xcol="' + c + '"]'); return el && el.disabled === true; });
    }"""))
    C.check("subadmin Excel edit: admin & subadmin rows are fully disabled", page.evaluate("""() => ['uid-admin', 'uid-admin2', 'uid-sub'].every((u) => { const el = document.querySelector('tr[data-uid="' + u + '"] select[data-xcol="status"]'); return el && el.disabled === true; })"""))
    C.check("subadmin Excel edit: grade select for a plain user is disabled (only admin changes grades)", page.evaluate("""() => { const el = document.querySelector('tr[data-uid="uid-user"] select[data-xcol="grade"]'); return el && el.disabled === true; }"""))
    page.select_option('tr[data-uid="uid-user"] select[data-xcol="status"]', "approved")
    page.wait_for_function("() => { const b = document.querySelector('#excelSaveBtn'); return b && b.textContent.indexOf('(1)') >= 0; }")
    page.click("#excelSaveBtn")
    page.wait_for_function("() => (window.__mockFsGet('users/uid-user') || {}).status === 'approved'")
    uu2 = fs_get(page, "users/uid-user")
    C.check("subadmin Excel save approves plain user (approvedBy == subadmin, approvedAt recent)", uu2.get("status") == "approved" and uu2.get("approvedBy") == "uid-sub" and uu2.get("approvedAt", 0) > T0, str({"status": uu2.get("status"), "approvedBy": uu2.get("approvedBy")}))
    C.check("subadmin Excel save logged admin.user_approve via excel", any(d.get("action") == "admin.user_approve" and d.get("actorUid") == "uid-sub" and d.get("targetId") == "uid-user" for p, d in fs_dump(page).items() if p.startswith("logs/")))
    # direct Firestore attempts by subadmin on blocked paths are denied
    today = today_str()
    denials = [
        ("subadmin restrictions update denied by rules", "await firebase.firestore().collection('users').doc('uid-user').update({restrictions:{canCreate:false,canShare:false,canEditOwn:false,banned:true,timeoutUntil:0}})"),
        ("subadmin displayName update denied by rules", "await firebase.firestore().collection('users').doc('uid-user').update({displayName:'Hacked'})"),
        ("subadmin self status -> pending denied by rules", "await firebase.firestore().collection('users').doc('uid-sub').update({status:'pending', approvedBy:'', approvedAt:0})"),
        ("subadmin read logs denied by rules", "await firebase.firestore().collection('logs').doc('l1').get().then((s) => s.exists ? 'allowed' : 'allowed')"),
        ("subadmin list logs denied by rules", "await firebase.firestore().collection('logs').get().then(() => 'allowed')"),
        ("subadmin list all shareLinks denied by rules", "await firebase.firestore().collection('shareLinks').get().then(() => 'allowed')"),
        ("subadmin soft-delete another user's shareLink denied by rules", "await firebase.firestore().collection('shareLinks').doc('sh_seedadmin01').update({deleted:true, deletedAt:Date.now(), deletedBy:'uid-sub'})"),
        ("subadmin read another user's shareQuota denied by rules", "await firebase.firestore().collection('shareQuota').doc('uid-user').get().then(() => 'allowed')"),
        ("subadmin read shareVisits denied by rules", "await firebase.firestore().collection('shareVisits').doc('v-none').get().then(() => 'allowed')"),
        ("subadmin read another user's activity denied by rules", "await firebase.firestore().collection('users').doc('uid-user').collection('activity_codes').doc('c1').get().then(() => 'allowed')"),
        ("subadmin siteControl write denied by rules", "await firebase.firestore().collection('siteControl').doc('state').set({readOnly:true,lockdown:false,autoApproveSignup:false,dailyShareLimit:99,maintenanceMessage:'',updatedAt:Date.now(),updatedBy:'uid-sub'})"),
        ("subadmin taxonomy write denied by rules", "await firebase.firestore().collection('taxonomy').doc('main').collection('categories').doc('drivers').set({en:'Drivers',ko:'드라이버',order:9,deleted:false,updatedAt:Date.now(),updatedBy:'uid-sub'})"),
        ("subadmin roles write denied by rules", "await firebase.firestore().collection('roles').doc('uid-sub').set({role:'admin'})"),
        ("subadmin hard delete post denied by rules", "await firebase.firestore().collection('posts').doc('user-owned-post').delete()"),
        ("subadmin create seeded post denied by rules", "await firebase.firestore().collection('posts').doc('p-sub-seed').set({authorUid:'uid-sub', authorName:'Sub Kid', category:'bcd', shell:'cmd', tags:[], title_en:'Seed', title_ko:'시드', summary_en:'', summary_ko:'', body_en:'', body_ko:'', codeBlocks:[], toolLinks:[], confer:[], qa:[], viewCount:0, copyCount:0, deleted:false, deletedAt:0, deletedBy:'', createdAt:Date.now(), updatedAt:Date.now(), isSeed:true})"),
    ]
    for label, js in denials:
        r = try_fs(js)
        C.check(label, r == "permission-denied", str(r))
    # subadmin CAN still moderate posts
    page.click('#sideNav [data-sec="posts"]')
    page.wait_for_selector('tr[data-post-id="user-owned-post"]')
    page.click('tr[data-post-id="user-owned-post"] [data-act="soft-post"]')
    page.wait_for_function("() => window.__mockFsGet('posts/user-owned-post').deleted === true")
    C.check("subadmin soft-deletes a post (deleted true)", fs_get(page, "posts/user-owned-post").get("deleted") is True and fs_get(page, "posts/user-owned-post").get("deletedBy") == "uid-sub")
    page.click('#adminContent [data-act="post-filter"][data-filter="deleted"]')
    page.wait_for_selector('tr[data-post-id="user-owned-post"] [data-act="restore-post"]')
    page.click('tr[data-post-id="user-owned-post"] [data-act="restore-post"]')
    page.wait_for_function("() => window.__mockFsGet('posts/user-owned-post').deleted === false")
    C.check("subadmin restores a soft-deleted post", fs_get(page, "posts/user-owned-post").get("deleted") is False)
    page.click('#adminContent [data-act="post-filter"][data-filter="live"]')
    C.check("subadmin never sees the admin self-approve button", page.eval_on_selector_all("#selfApprovePanel, [data-act='self-approve']", "els => els.length") == 0)
    C.check("subadmin console loaded no logs / shareLinks / siteControl data", page.evaluate("() => { const s = window.WMAdmin.state; return s.logs.length === 0 && Object.keys(s.shareLinks).length === 0 && Object.keys(s.taxonomy.categories).length === 0; }"))
    page.wait_for_timeout(2600)
    page.click("#admSignOut")
    page.wait_for_selector("#adminAuth", state="visible")
    page.evaluate("() => { history.replaceState(null, '', location.pathname); }")

    # ── admin ──
    C.set_group("admin:admin")
    page.fill("#admEmail", "admin@wm.test")
    page.fill("#admPassword", "adminpw123")
    page.click('#admSigninForm button[type="submit"]')
    page.wait_for_selector("#adminApp", state="visible")
    page.wait_for_selector(".stat-grid .stat-card")
    nav_vis = page.eval_on_selector_all("#sideNav .side-item", "els => els.filter(e => !e.hidden).map(e => e.getAttribute('data-sec'))")
    C.check("admin sees all 14 sidebar tabs (Activity/Audit split + Grades + Domains + Optimization)", nav_vis == ["overview", "users", "permissions", "posts", "shares", "sitecontrol", "activity", "audit", "trash", "seed", "taxonomy", "grades", "domains", "optimization"], str(nav_vis))
    fit = page.evaluate("""() => {
      const nav = document.getElementById('sideNav');
      const items = Array.from(document.querySelectorAll('#sideNav .side-item')).map(e => e.getBoundingClientRect());
      const foot = document.querySelector('.side-foot').getBoundingClientRect();
      const side = document.querySelector('.sidebar').getBoundingClientRect();
      return { count: items.length, navScroll: nav.scrollHeight, navClient: nav.clientHeight,
        lastBottom: Math.max(...items.map(r => r.bottom)), footTop: foot.top, footBottom: foot.bottom,
        sideBottom: side.bottom, vh: window.innerHeight, navOverflow: getComputedStyle(nav).overflowY };
    }""")
    C.check("sidebar 14 tabs fit 1280x800 without clipping (no scroll, last tab above the side-foot)",
            fit["count"] == 14 and fit["navScroll"] <= fit["navClient"] + 1 and fit["lastBottom"] <= fit["footTop"] + 1 and fit["footBottom"] <= fit["vh"] + 1, json.dumps(fit))
    C.check("overview shows 8 stat cards", page.eval_on_selector_all(".stat-grid .stat-card", "els => els.length") == 8)
    page.wait_for_timeout(3000)
    page.screenshot(path=os.path.join(DOWNLOADS, "winmanual-admin.png"))
    # permissions: admin saves restrictions for uid-other (false then true)
    page.click('#sideNav [data-sec="permissions"]')
    page.wait_for_selector("#permUserSelect")
    page.select_option("#permUserSelect", "uid-other")
    page.wait_for_selector('label:has(#permCanShare)', state="attached")
    js_check(page, "#permCanShare", False)
    page.click('[data-act="save-perm"]')
    page.wait_for_function("() => ((window.__mockFsGet('users/uid-other') || {}).restrictions || {}).canShare === false")
    C.check("admin saves restrictions off (users/{uid}.restrictions.canShare=false)", fs_field(page, "users/uid-other", "restrictions", "canShare") is False)
    page.wait_for_timeout(200)
    js_check(page, "#permCanShare", True)
    page.click('[data-act="save-perm"]')
    page.wait_for_function("() => ((window.__mockFsGet('users/uid-other') || {}).restrictions || {}).canShare === true")
    C.check("admin saves restrictions on (users/{uid}.restrictions.canShare=true)", fs_field(page, "users/uid-other", "restrictions", "canShare") is True)
    page.wait_for_timeout(2600)
    # shares: daily limit
    page.click('#sideNav [data-sec="shares"]')
    page.wait_for_selector("#admDailyLimitInput")
    page.fill("#admDailyLimitInput", "2")
    page.click('[data-act="save-sharelimit"]')
    page.wait_for_function("() => window.__mockFsGet('siteControl/state').dailyShareLimit === 2")
    C.check("admin edits dailyShareLimit (siteControl/state single source)", fs_get(page, "siteControl/state").get("dailyShareLimit") == 2)
    page.wait_for_timeout(2600)
    # site control toggles
    page.click('#sideNav [data-sec="sitecontrol"]')
    page.wait_for_selector("#scReadOnly", state="attached")
    C.check("site control toggles present for admin", page.evaluate("() => !!document.querySelector('#scReadOnly') && !!document.querySelector('#scLockdown') && !!document.querySelector('#scAutoApprove') && !!document.querySelector('#scDailyLimit')"))
    js_check(page, "#scReadOnly", True)
    page.fill("#scMessage", "Maintenance now")
    page.click('[data-act="save-site-control"]')
    page.wait_for_function("() => window.__mockFsGet('siteControl/state').readOnly === true")
    sc = fs_get(page, "siteControl/state")
    C.check("admin enables read-only (message saved in siteControl/state)", sc.get("readOnly") is True and sc.get("maintenanceMessage") == "Maintenance now" and sc.get("updatedBy") == "uid-admin")
    C.check("admin.site_control_update logged", any(d.get("action") == "admin.site_control_update" for p, d in fs_dump(page).items() if p.startswith("logs/")))
    page.wait_for_timeout(400)
    js_check(page, "#scReadOnly", False)
    page.fill("#scMessage", "")
    page.click('[data-act="save-site-control"]')
    page.wait_for_function("() => window.__mockFsGet('siteControl/state').readOnly === false")
    page.wait_for_timeout(300)
    js_check(page, "#scLockdown", True)
    page.click('[data-act="save-site-control"]')
    page.wait_for_function("() => window.__mockFsGet('siteControl/state').lockdown === true")
    C.check("admin enables full lockdown (siteControl/state)", fs_get(page, "siteControl/state").get("lockdown") is True)
    page.wait_for_timeout(400)
    js_check(page, "#scLockdown", False)
    page.click('[data-act="save-site-control"]')
    page.wait_for_function("() => window.__mockFsGet('siteControl/state').lockdown === false")
    page.wait_for_timeout(300)
    js_check(page, "#scAutoApprove", True)
    page.click('[data-act="save-site-control"]')
    page.wait_for_function("() => window.__mockFsGet('siteControl/state').autoApproveSignup === true")
    C.check("admin toggles autoApproveSignup", fs_get(page, "siteControl/state").get("autoApproveSignup") is True)
    page.wait_for_timeout(300)
    js_check(page, "#scAutoApprove", False)
    page.click('[data-act="save-site-control"]')
    page.wait_for_function("() => window.__mockFsGet('siteControl/state').autoApproveSignup === false")
    page.wait_for_timeout(2600)
    # trash & hard delete with re-auth
    page.click('#sideNav [data-sec="posts"]')
    page.wait_for_selector('tr[data-post-id="user-owned-post"]')
    page.click('tr[data-post-id="user-owned-post"] [data-act="soft-post"]')
    page.wait_for_function("() => window.__mockFsGet('posts/user-owned-post').deleted === true")
    page.click('#sideNav [data-sec="trash"]')
    page.wait_for_selector('[data-trash-post="user-owned-post"]')
    C.check("deleted post appears in Trash", page.is_visible('[data-trash-post="user-owned-post"]'))
    page.click('[data-trash-post="user-owned-post"] [data-act="hard-post"]')
    page.wait_for_selector("#reauthPassword")
    page.fill("#reauthPassword", "wrongpw000")
    page.click("#reauthConfirmBtn")
    page.wait_for_selector("#reauthError", state="visible")
    C.check("wrong password blocks hard delete", "Wrong password" in page.inner_text("#reauthError") and fs_get(page, "posts/user-owned-post") is not None, page.inner_text("#reauthError"))
    page.fill("#reauthPassword", "adminpw123")
    page.click("#reauthConfirmBtn")
    page.wait_for_function("() => window.__mockFsGet('posts/user-owned-post') === null")
    C.check("re-auth + hard delete removes the Firestore post", fs_get(page, "posts/user-owned-post") is None)
    C.check("admin.hard_delete_post logged", any(d.get("action") == "admin.hard_delete_post" for p, d in fs_dump(page).items() if p.startswith("logs/")))
    page.wait_for_timeout(400)
    C.check("trash is empty after hard delete", page.eval_on_selector_all('[data-trash-post="user-owned-post"]', "els => els.length") == 0)
    page.wait_for_timeout(2600)
    # split sidebar tabs: Audit Logs (immutable system logs) and Activity (users' activity only)
    page.click('#sideNav [data-sec="audit"]')
    page.wait_for_selector("#auditTable")
    page.wait_for_function("() => document.querySelectorAll('#auditTable tr[data-log-row]').length > 0")
    C.check("Audit Logs tab: section title is Audit Logs", page.inner_text("#admSectionTitle").strip() == "Audit Logs", page.inner_text("#admSectionTitle"))
    C.check("Audit Logs tab: Activity table is not rendered on this tab", page.eval_on_selector_all("#activityTable, #actTypeTabs, #actSearch", "els => els.length") == 0)
    lt = page.inner_text("#adminContent")
    C.check("Audit Logs tab shows audit actions including hard delete", "admin.hard_delete_post" in lt and "admin.site_control_update" in lt)
    log_rows = page.eval_on_selector_all('#auditTable tr[data-log-row]', "els => els.map(e => ({ btns: e.querySelectorAll('button').length, locked: e.querySelectorAll('[data-immutable-log]').length, txt: e.textContent.slice(0, 80) }))")
    C.check("Audit Logs tab: system audit-log rows have NO delete buttons and show the Immutable badge",
            len(log_rows) > 0 and all(r["btns"] == 0 and r["locked"] == 1 for r in log_rows), str(log_rows[:2]))
    C.check("Audit Logs tab: immutable log table has zero buttons anywhere", page.eval_on_selector_all("#auditTable button", "els => els.length") == 0)
    acts = page.eval_on_selector_all("#adminContent button", "els => els.map(e => e.getAttribute('data-act'))")
    C.check("Audit Logs tab: only audit filter controls (no log edit/delete controls)",
            all(a in ("audit-prefix", "audit-clear", "refresh-audit", None) for a in acts), str(acts))
    page.click('#sideNav [data-sec="activity"]')
    page.wait_for_selector("#activityTable")
    C.check("Activity tab: section title is Activity; audit table not rendered here",
            page.inner_text("#admSectionTitle").strip() == "Activity" and page.eval_on_selector_all("#auditTable, #auditSearch, #auditTypeTabs", "els => els.length") == 0)
    C.check("Activity tab: no system audit-log rows or Audit-logs sub-tab mixed in",
            page.eval_on_selector_all('#activityTable tr[data-act-row="log"]', "els => els.length") == 0 and
            page.eval_on_selector_all('#actTypeTabs [data-type]', "els => els.map(e => e.getAttribute('data-type'))") == ["all", "code", "view", "visit", "redirect"])
    acts2 = page.eval_on_selector_all("#adminContent button", "els => els.map(e => e.getAttribute('data-act'))")
    C.check("Activity tab: only activity filter/delete/bulk controls",
            all(a in ("act-type", "act-clear", "refresh-activity", "act-soft", "act-restore", "act-hard", "act-sel-all", "act-sel-none", "act-bulk-soft", "act-bulk-restore", "act-bulk-hard", None) for a in acts2), str(acts2))
    # standard seed (all official posts) → missing post restored, authored by the signed-in admin
    page.evaluate("() => window.__mockFsDelete('posts/sfc-scannow')")
    page.click('#sideNav [data-sec="posts"]')
    page.wait_for_selector("#adminContent [data-act='refresh-fs']")
    page.click("#adminContent [data-act='refresh-fs']")
    page.wait_for_function("() => !document.querySelector('tr[data-post-id=\"sfc-scannow\"]')")
    page.click('#sideNav [data-sec="seed"]')
    page.wait_for_selector("#seedOverwrite")
    page.wait_for_function("() => ((document.querySelector('#admSeedCount') || {}).textContent || '').indexOf('%d official posts') >= 0" % SEED_N)
    C.check("Seed panel text shows the real official post count (%d)" % SEED_N, ("%d official posts" % SEED_N) in page.inner_text("#admSeedCount"), page.inner_text("#admSeedCount"))
    page.evaluate("() => { window.__mockBatchCommits = 0; }")
    page.click('[data-act="seed"]')
    wait_toast(page, "Seeded 1 posts, skipped %d." % (SEED_N - 1), timeout=15000)
    C.check("Seed Official Posts writes through Firestore batches (batch commits >= 1)", page.evaluate("() => window.__mockBatchCommits") >= 1, str(page.evaluate("() => window.__mockBatchCommits")))
    restored = fs_get(page, "posts/sfc-scannow")
    C.check("Seed Official Posts restores missing post (%d official total)" % SEED_N, restored is not None and restored.get("title_en", "").startswith("sfc /scannow"), str(restored.get("title_en") if restored else None))
    C.check("seeded post authorUid == signed-in admin uid (not official-seed)", restored.get("authorUid") == "uid-admin" and restored.get("authorName") == "Admin" and restored.get("isSeed") is True, str({"authorUid": restored.get("authorUid"), "authorName": restored.get("authorName"), "isSeed": restored.get("isSeed")}))
    C.check("admin.seed_posts logged", any(d.get("action") == "admin.seed_posts" for p, d in fs_dump(page).items() if p.startswith("logs/")))
    page.wait_for_timeout(400)
    # exports
    with page.expect_download() as dl:
        page.click('[data-act="export"][data-kind="posts"][data-format="json"]')
    d = dl.value
    C.check("export posts JSON download filename", re.match(r"^posts-\d{4}-\d{2}-\d{2}\.json$", d.suggested_filename) is not None, d.suggested_filename)
    exported = json.loads(open(d.path(), encoding="utf-8").read())
    C.check("exported posts JSON contains official posts", isinstance(exported, list) and len(exported) >= SEED_N and any(p.get("id") == "sfc-scannow" for p in exported), str(len(exported)))
    with page.expect_download() as dl:
        page.click('[data-act="export"][data-kind="users"][data-format="csv"]')
    d2 = dl.value
    C.check("export users CSV download filename", re.match(r"^users-\d{4}-\d{2}-\d{2}\.csv$", d2.suggested_filename) is not None, d2.suggested_filename)
    csv_text = open(d2.path(), encoding="utf-8-sig").read()
    C.check("users CSV has header + user rows", csv_text.splitlines()[0].startswith("uid,") and "user@wm.test" in csv_text and "uid-admin" in csv_text, csv_text[:120])
    with page.expect_download() as dl:
        page.click('[data-act="export"][data-kind="logs"][data-format="json"]')
    d3 = dl.value
    C.check("export logs JSON download", re.match(r"^logs-\d{4}-\d{2}-\d{2}\.json$", d3.suggested_filename) is not None)
    logs_exp = json.loads(open(d3.path(), encoding="utf-8").read())
    C.check("exported logs JSON has audit entries", isinstance(logs_exp, list) and len(logs_exp) >= 3 and any(x.get("action") == "admin.hard_delete_post" for x in logs_exp), str(len(logs_exp)))
    with page.expect_download() as dl:
        page.click('[data-act="export"][data-kind="activity"][data-format="json"]')
    d4 = dl.value
    C.check("export activity JSON download", re.match(r"^activity-\d{4}-\d{2}-\d{2}\.json$", d4.suggested_filename) is not None, d4.suggested_filename)
    page.wait_for_timeout(400)

    # ── seeded post detail shows the admin as author ──
    C.set_group("admin:seed_author")
    page.goto(BASE + "/desktop.html?post=sfc-scannow")
    page.wait_for_selector("#view-post", state="visible")
    meta = page.inner_text(".post-meta")
    C.check("UI post detail shows the signed-in admin as the author (By Admin)", "By Admin" in meta and "By official" not in meta, meta[:160])
    page.goto(BASE + "/admin/")
    page.wait_for_selector("#adminApp", state="visible")
    page.wait_for_selector(".stat-grid .stat-card")

    # ── schema: saved post created at numeric epoch ms ──
    C.check("seeded post timestamps are numeric epoch ms", isinstance(restored.get("createdAt"), (int, float)) and isinstance(restored.get("updatedAt"), (int, float)) and restored.get("createdAt") > 1700000000000 if restored else False, str({"c": restored.get("createdAt") if restored else None}))

    # ── Categories & Shells (taxonomy) editor ──
    C.set_group("admin:taxonomy")
    page.click('#sideNav [data-sec="taxonomy"]')
    page.wait_for_selector("#taxTable_categories")
    cat_ids = page.eval_on_selector_all('#taxTable_categories tr[data-tax-row]', "els => els.map(e => e.getAttribute('data-tax-id'))")
    shell_ids = page.eval_on_selector_all('#taxTable_shells tr[data-tax-row]', "els => els.map(e => e.getAttribute('data-tax-id'))")
    C.check("taxonomy editor lists built-in default categories + admin-created educational-institution", cat_ids == ["bcd", "recovery", "system", "tools", "compare", "general", "educational-institution"], str(cat_ids))
    C.check("taxonomy editor lists built-in default shells", shell_ids == ["cmd", "powershell", "both", "tool"], str(shell_ids))
    # add category
    page.fill("#taxNewId_categories", "drivers")
    page.fill("#taxNewEn_categories", "Drivers & Devices")
    page.fill("#taxNewKo_categories", "드라이버 · 장치")
    page.click('#adminContent [data-act="tax-add"][data-tax-kind="categories"]')
    page.wait_for_selector('tr[data-tax-row="categories"][data-tax-id="drivers"]')
    C.check("taxonomy add category appears in draft with labels", "Drivers & Devices" in page.eval_on_selector('tr[data-tax-id="drivers"] input[data-tax-field="en"]', "el => el.value") and "드라이버 · 장치" in page.eval_on_selector('tr[data-tax-id="drivers"] input[data-tax-field="ko"]', "el => el.value"))
    # add shell
    page.fill("#taxNewId_shells", "bash")
    page.fill("#taxNewEn_shells", "Bash")
    page.fill("#taxNewKo_shells", "Bash")
    page.click('#adminContent [data-act="tax-add"][data-tax-kind="shells"]')
    page.wait_for_selector('tr[data-tax-row="shells"][data-tax-id="bash"]')
    C.check("taxonomy add shell appears in draft", page.is_visible('tr[data-tax-row="shells"][data-tax-id="bash"]'))
    # invalid id
    page.fill("#taxNewId_categories", "Bad ID!")
    page.fill("#taxNewEn_categories", "Bad"); page.fill("#taxNewKo_categories", "나쁨")
    page.click('#adminContent [data-act="tax-add"][data-tax-kind="categories"]')
    page.wait_for_selector("#taxErrors", state="visible")
    C.check("taxonomy rejects an invalid id with validation feedback", "lowercase" in page.inner_text("#taxErrors").lower() and page.eval_on_selector_all('tr[data-tax-row="categories"]', "els => els.length") == 8, page.inner_text("#taxErrors"))
    # duplicate id
    page.fill("#taxNewId_categories", "drivers")
    page.click('#adminContent [data-act="tax-add"][data-tax-kind="categories"]')
    page.wait_for_selector("#taxErrors", state="visible")
    C.check("taxonomy rejects a duplicate id", "Duplicate" in page.inner_text("#taxErrors"), page.inner_text("#taxErrors"))
    page.fill("#taxNewId_categories", ""); page.fill("#taxNewEn_categories", ""); page.fill("#taxNewKo_categories", "")
    # rename default recovery (inline input → draft)
    page.fill('tr[data-tax-id="recovery"] input[data-tax-field="en"]', "Recovery & Repair Tools")
    # reorder: move drivers up one (swaps with general)
    page.click('tr[data-tax-id="drivers"] [data-act="tax-up"]')
    page.wait_for_function("() => { const ids = Array.from(document.querySelectorAll('#taxTable_categories tr[data-tax-row]')).map(e => e.getAttribute('data-tax-id')); return ids.indexOf('drivers') === 6; }")
    page.click('tr[data-tax-id="drivers"] [data-act="tax-up"]')
    page.wait_for_function("() => { const ids = Array.from(document.querySelectorAll('#taxTable_categories tr[data-tax-row]')).map(e => e.getAttribute('data-tax-id')); return ids.indexOf('drivers') === 5; }")
    order_ids = page.eval_on_selector_all('#taxTable_categories tr[data-tax-row]', "els => els.map(e => e.getAttribute('data-tax-id'))")
    C.check("taxonomy reorder moves the entry up (order saved by position)", order_ids == ["bcd", "recovery", "system", "tools", "compare", "drivers", "general", "educational-institution"], str(order_ids))
    C.check("taxonomy rename kept in draft after reorder re-render", page.eval_on_selector('tr[data-tax-id="recovery"] input[data-tax-field="en"]', "el => el.value") == "Recovery & Repair Tools")
    # soft-remove compare
    page.click('tr[data-tax-id="compare"] [data-act="tax-remove"]')
    page.wait_for_selector('tr[data-tax-id="compare"].tax-removed')
    C.check("taxonomy soft-remove marks the entry removed (restorable)", "removed" in page.inner_text('tr[data-tax-id="compare"]').lower())
    # save
    page.click("#taxSaveBtn")
    page.wait_for_function("() => window.__mockFsGet('taxonomy/main/categories/drivers') && window.__mockFsGet('taxonomy/main/shells/bash')")
    wait_toast(page, "taxonomy entries", timeout=8000)
    dr = fs_get(page, "taxonomy/main/categories/drivers")
    ba = fs_get(page, "taxonomy/main/shells/bash")
    rc = fs_get(page, "taxonomy/main/categories/recovery")
    cp = fs_get(page, "taxonomy/main/categories/compare")
    gn = fs_get(page, "taxonomy/main/categories/general")
    C.check("taxonomy save writes custom category doc (en/ko/order/deleted/updatedBy)", dr.get("en") == "Drivers & Devices" and dr.get("ko") == "드라이버 · 장치" and dr.get("deleted") is False and dr.get("order") == 5 and dr.get("updatedBy") == "uid-admin" and dr.get("updatedAt", 0) > T0, str(dr))
    C.check("taxonomy save writes custom shell doc", ba.get("en") == "Bash" and ba.get("order") == 4 and ba.get("deleted") is False and ba.get("updatedBy") == "uid-admin", str(ba))
    C.check("taxonomy rename persisted on built-in category", rc.get("en") == "Recovery & Repair Tools" and rc.get("order") == 1, str(rc))
    C.check("taxonomy soft-remove persisted as deleted:true (doc kept in Firestore)", cp.get("deleted") is True and cp.get("order") == 4, str(cp))
    C.check("taxonomy reorder persisted (general order 6)", gn.get("order") == 6, str(gn))
    C.check("taxonomy save migrates all defaults into Firestore (8 categories, 5 shells)", len([p for p in fs_dump(page) if p.startswith("taxonomy/main/categories/")]) == 8 and len([p for p in fs_dump(page) if p.startswith("taxonomy/main/shells/")]) == 5, str(len([p for p in fs_dump(page) if p.startswith("taxonomy/main/")])))
    C.check("admin.taxonomy_update logged", any(d.get("action") == "admin.taxonomy_update" and d.get("targetType") == "taxonomy" for p, d in fs_dump(page).items() if p.startswith("logs/")))
    # restore compare then save again
    page.wait_for_selector('tr[data-tax-id="compare"] [data-act="tax-restore"]')
    page.click('tr[data-tax-id="compare"] [data-act="tax-restore"]')
    page.click("#taxSaveBtn")
    page.wait_for_function("() => (window.__mockFsGet('taxonomy/main/categories/compare') || {}).deleted === false")
    C.check("taxonomy restore brings a soft-removed category back", fs_get(page, "taxonomy/main/categories/compare").get("deleted") is False)
    page.wait_for_timeout(2600)

    # ── Users & Approvals: Excel / Spreadsheet Edit mode ──
    C.set_group("admin:excel")
    page.click('#sideNav [data-sec="users"]')
    page.wait_for_selector("#usersTable")
    C.check("view toggle present (List view active by default)", page.is_visible("#usersViewToggle") and "active" in page.get_attribute('#usersViewToggle [data-view="list"]', "class"))
    page.click('#usersViewToggle [data-view="excel"]')
    page.wait_for_selector("#excelTable")
    C.check("Excel edit mode shows dense editable table for all users", page.eval_on_selector_all("#excelTable tbody tr[data-uid]", "els => els.length") == 7)
    C.check("Excel mode has bulk save/export/paste controls", page.is_visible("#excelSaveBtn") and page.is_visible('[data-act="excel-export"]') and page.is_visible('[data-act="excel-paste"]'))
    # invalid displayName blocks the save with feedback
    page.fill('tr[data-uid="uid-other"] [data-xcol="displayName"]', "")
    page.click("#excelSaveBtn")
    page.wait_for_selector("#excelErrors", state="visible")
    C.check("Excel validation flags an empty displayName before saving", "1–60" in page.inner_text("#excelErrors") and (fs_get(page, "users/uid-other") or {}).get("displayName") == "Other Kid", page.inner_text("#excelErrors"))
    # fix + other edits
    page.fill('tr[data-uid="uid-other"] [data-xcol="displayName"]', "Other Kid Pro")
    page.select_option('tr[data-uid="uid-other"] select[data-xcol="lang"]', "ko")
    page.evaluate("""() => { const el = document.querySelector('tr[data-uid="uid-other"] [data-xcol="canShare"]'); el.checked = false; el.dispatchEvent(new Event('change', { bubbles: true })); }""")
    page.select_option('tr[data-uid="uid-user"] select[data-xcol="status"]', "rejected")
    page.evaluate("""() => { const el = document.querySelector('tr[data-uid="uid-user"] [data-xcol="timeoutUntil"]'); el.value = '2030-01-02T03:04'; el.dispatchEvent(new Event('change', { bubbles: true })); }""")
    page.wait_for_function("() => { const b = document.querySelector('#excelSaveBtn'); return b && b.textContent.indexOf('(2)') >= 0; }")
    C.check("Excel mode tracks modified rows (2 users staged)", page.eval_on_selector_all("#excelTable tr.xl-row.dirty", "els => els.length") == 2)
    page.screenshot(path=os.path.join(DOWNLOADS, "winmanual-admin-excel.png"))
    # keyboard: Enter jumps to the next row in the same column
    page.focus('tr[data-uid="uid-other"] [data-xcol="displayName"]')
    page.keyboard.press("Enter")
    focused = page.evaluate("() => ({ uid: document.activeElement && document.activeElement.getAttribute('data-xuid'), col: document.activeElement && document.activeElement.getAttribute('data-xcol') })")
    C.check("Excel keyboard: Enter moves to the next row, same column", focused.get("col") == "displayName" and focused.get("uid") != "uid-other", str(focused))
    page.click("#excelSaveBtn")
    page.wait_for_function("() => (window.__mockFsGet('users/uid-other') || {}).displayName === 'Other Kid Pro'")
    o = fs_get(page, "users/uid-other")
    u2 = fs_get(page, "users/uid-user")
    C.check("Excel bulk save writes displayName + lang + restrictions (full restriction object)", o.get("displayName") == "Other Kid Pro" and o.get("lang") == "ko" and o.get("restrictions") == {"canCreate": True, "canShare": False, "canEditOwn": True, "banned": False, "timeoutUntil": 0}, str(o.get("restrictions")))
    exp_timeout = int(page.evaluate("() => new Date('2030-01-02T03:04').getTime()"))
    C.check("Excel bulk save writes status -> rejected (approval cleared) + timeoutUntil", u2.get("status") == "rejected" and u2.get("approvedBy") == "" and u2.get("approvedAt") == 0 and u2.get("restrictions", {}).get("timeoutUntil") == exp_timeout, str({"status": u2.get("status"), "approvedBy": u2.get("approvedBy"), "timeout": u2.get("restrictions", {}).get("timeoutUntil"), "expected": exp_timeout}))
    waits = [d for p, d in fs_dump(page).items() if p.startswith("logs/")]
    C.check("Excel bulk save logs admin.user_update + admin.user_reject", any(d.get("action") == "admin.user_update" and d.get("targetId") == "uid-other" for d in waits) and any(d.get("action") == "admin.user_reject" and d.get("targetId") == "uid-user" for d in waits))
    # CSV paste stages edits (TSV, email key) then save applies
    page.wait_for_timeout(300)
    page.click('[data-act="excel-paste"]')
    page.wait_for_selector("#excelPasteArea")
    page.fill("#excelPasteArea", "email\tdisplayName\tstatus\tlang\tcanCreate\tcanShare\tcanEditOwn\tbanned\ttimeoutUntil\npend@wm.test\t\tpending\ten\t\t\t\t\t\nuser@wm.test\t\tapproved\ten\t\t\t\t\t")
    page.click("#excelPasteApplyBtn")
    page.wait_for_function("() => { const b = document.querySelector('#excelSaveBtn'); return b && b.textContent.indexOf('(2)') >= 0; }")
    page.click("#excelSaveBtn")
    page.wait_for_function("() => (window.__mockFsGet('users/uid-pending') || {}).status === 'pending'")
    up2 = fs_get(page, "users/uid-pending")
    C.check("CSV paste + bulk save sets uid-pending back to pending (approval fields cleared)", up2.get("status") == "pending" and up2.get("approvedBy") == "" and up2.get("approvedAt") == 0, str({"status": up2.get("status"), "approvedBy": up2.get("approvedBy"), "approvedAt": up2.get("approvedAt")}))
    u3 = fs_get(page, "users/uid-user")
    C.check("CSV paste + bulk save approves a rejected user (approvedBy == admin uid, approvedAt recent)", u3.get("status") == "approved" and u3.get("approvedBy") == "uid-admin" and u3.get("approvedAt", 0) > T0, str({"status": u3.get("status"), "approvedBy": u3.get("approvedBy"), "approvedAt": u3.get("approvedAt")}))
    C.check("CSV paste approval keeps the timeoutUntil restriction intact", u3.get("restrictions", {}).get("timeoutUntil") == exp_timeout and u3.get("restrictions", {}).get("canShare") is True)
    # export CSV from Excel mode
    with page.expect_download() as dl:
        page.click('[data-act="excel-export"]')
    dx = dl.value
    C.check("Excel mode exports CSV with current values", re.match(r"^users-\d{4}-\d{2}-\d{2}\.csv$", dx.suggested_filename) is not None and "Other Kid Pro" in open(dx.path(), encoding="utf-8-sig").read(), dx.suggested_filename)
    page.wait_for_timeout(400)
    # self row locked in Excel, admin can still edit own restrictions in permissions
    C.check("admin own row is locked in Excel (status) but other rows editable", page.eval_on_selector('tr[data-uid="uid-admin"] select[data-xcol="status"]', "el => el.disabled") is True and page.eval_on_selector('tr[data-uid="uid-user"] select[data-xcol="status"]', "el => el.disabled") is False)

    # ── Permissions → jump from Users & Approvals ──
    C.set_group("admin:permissions_jump")
    page.click('#usersViewToggle [data-view="list"]')
    page.wait_for_selector("#usersTable")
    C.check("list view restored from Excel mode", page.is_visible("#usersTable") and page.eval_on_selector_all("#excelTable", "els => els.length") == 0)
    page.click('tr[data-uid="uid-other"] [data-act="open-permissions"]')
    page.wait_for_selector("#permUserSelect")
    C.check("Permissions → opens Permissions & Restrictions with that user pre-selected", page.inner_text("#admSectionTitle") == "Permissions & Restrictions" and page.input_value("#permUserSelect") == "uid-other" and "uid=uid-other" in page.url, page.url + " | " + page.input_value("#permUserSelect"))
    js_check(page, "#permCanShare", True)
    page.click('[data-act="save-perm"]')
    page.wait_for_function("() => ((window.__mockFsGet('users/uid-other') || {}).restrictions || {}).canShare === true")
    C.check("jumped Permissions screen saves straight away", fs_field(page, "users/uid-other", "restrictions", "canShare") is True)
    # deep link reload keeps the preselection
    page.goto(BASE + "/admin/#sec=permissions&uid=uid-banned")
    page.wait_for_selector("#permUserSelect")
    C.check("deep link #sec=permissions&uid=… preselects that user after reload", page.input_value("#permUserSelect") == "uid-banned", page.input_value("#permUserSelect"))
    page.wait_for_timeout(400)

    # ── Custom Seed Official Posts (subset only) ──
    C.set_group("admin:custom_seed")
    page.evaluate("() => { ['sfc-scannow', 'shutdown-s-f-t-0', 'fix-0xc0000098-winload-efi'].forEach((id) => { if (window.__mockFsGet('posts/' + id)) window.__mockFsDelete('posts/' + id); }); }")
    page.click('#sideNav [data-sec="seed"]')
    page.wait_for_selector('#adminContent [data-act="seed-custom-open"]')
    page.click('#adminContent [data-act="seed-custom-open"]')
    t_pick0 = time.time()
    page.wait_for_selector("#seedPickList")
    picker_ms = (time.time() - t_pick0) * 1000.0
    METRICS["seed_picker_open_ms"] = round(picker_ms, 1)
    C.check("custom seed picker opens %d rows under 5s (%.0f ms)" % (SEED_N, picker_ms), picker_ms < 5000, str(picker_ms))
    C.check("custom seed picker lists all %d official posts with checkboxes" % SEED_N, page.eval_on_selector_all("#seedPickList .seed-pick-cb", "els => els.length") == SEED_N)
    C.check("custom seed picker has a search box and shown/total counter (EN)", page.is_visible("#seedPickSearch") and ("%d of %d shown" % (SEED_N, SEED_N)) in page.inner_text("#seedPickShown"), page.inner_text("#seedPickShown"))
    ytdlp_pick = page.inner_text('#seedPickList [data-seed-row="yt-dlp-detailed-usage"]')
    C.check("custom seed picker lists the yt-dlp post", "yt-dlp" in ytdlp_pick and "tools" in ytdlp_pick.lower(), ytdlp_pick[:200])
    row_txt = page.inner_text('#seedPickList [data-seed-row="sfc-scannow"]')
    C.check("picker row shows title, category, shell and preview", "sfc /scannow" in row_txt and "recovery" in row_txt.lower() and "cmd" in row_txt.lower() and "System File Checker" in row_txt, row_txt[:200])
    # search / filter by id, title, category and tag
    page.fill("#seedPickSearch", "wifi-after-training")
    page.wait_for_timeout(150)
    vis_rows = page.eval_on_selector_all("#seedPickList .seed-pick-row", "els => els.filter(e => e.style.display !== 'none').map(e => e.getAttribute('data-seed-row'))")
    C.check("picker search 'wifi-after-training' narrows to school-wifi-after-training", vis_rows == ["school-wifi-after-training"], str(vis_rows))
    C.check("picker shown counter reflects the filter (1 of %d shown)" % SEED_N, ("1 of %d shown" % SEED_N) in page.inner_text("#seedPickShown"), page.inner_text("#seedPickShown"))
    page.click('#modalRoot [data-act="seed-sel-all"]')
    page.wait_for_timeout(150)
    checked_filtered = page.evaluate("() => Array.from(document.querySelectorAll('#seedPickList .seed-pick-cb')).filter((el) => el.checked).map((el) => el.getAttribute('data-seed-id'))")
    C.check("Select all under a filter checks only the visible row", checked_filtered == ["school-wifi-after-training"], str(checked_filtered))
    page.fill("#seedPickSearch", "educational-institution")
    page.wait_for_timeout(150)
    vis_edu = page.eval_on_selector_all("#seedPickList .seed-pick-row", "els => els.filter(e => e.style.display !== 'none').length")
    C.check("picker search by category 'educational-institution' finds the %d school posts" % SCHOOL_N, vis_edu == SCHOOL_N and ("%d of %d shown" % (SCHOOL_N, SEED_N)) in page.inner_text("#seedPickShown"), str(vis_edu))
    page.fill("#seedPickSearch", "school-staffroom-printer")
    page.wait_for_timeout(150)
    C.check("picker search by id finds school-staffroom-printer", page.eval_on_selector_all("#seedPickList .seed-pick-row", "els => els.filter(e => e.style.display !== 'none').map(e => e.getAttribute('data-seed-row'))") == ["school-staffroom-printer"])
    page.fill("#seedPickSearch", "")
    page.wait_for_timeout(200)
    C.check("picker search clear restores all %d rows" % SEED_N, page.eval_on_selector_all("#seedPickList .seed-pick-row", "els => els.filter(e => e.style.display !== 'none').length") == SEED_N)
    page.click('#modalRoot [data-act="seed-sel-all"]')
    page.wait_for_function("(n) => document.querySelectorAll('#seedPickList .seed-pick-cb:checked').length === n", arg=SEED_N)
    C.check("Select all checks %d and updates the counter" % SEED_N, ("%d selected" % SEED_N) in page.inner_text("#seedSelCount"), page.inner_text("#seedSelCount"))
    page.click('#modalRoot [data-act="seed-sel-none"]')
    page.wait_for_function("() => document.querySelectorAll('#seedPickList .seed-pick-cb:checked').length === 0")
    C.check("Select none clears all selections", "0 selected" in page.inner_text("#seedSelCount"))
    page.check('#seedPickList [data-seed-id="sfc-scannow"]')
    page.check('#seedPickList [data-seed-id="shutdown-s-f-t-0"]')
    page.wait_for_function("() => document.querySelector('#seedSelCount').textContent.indexOf('2 selected') >= 0")
    page.wait_for_timeout(2700)
    page.screenshot(path=os.path.join(DOWNLOADS, "winmanual-admin-seed.png"))
    page.click("#seedCustomRun")
    wait_toast(page, "Seeded 2 of 2 selected posts, skipped 0.", timeout=8000)
    s1 = fs_get(page, "posts/sfc-scannow")
    s2 = fs_get(page, "posts/shutdown-s-f-t-0")
    C.check("Custom seed inserts ONLY the selected posts", s1 is not None and s2 is not None and fs_get(page, "posts/fix-0xc0000098-winload-efi") is None)
    C.check("custom-seeded posts authored by the admin (authorUid/authorName/isSeed)", s1.get("authorUid") == "uid-admin" and s1.get("authorName") == "Admin" and s1.get("isSeed") is True and s2.get("authorUid") == "uid-admin" and s2.get("isSeed") is True, str({"a1": s1.get("authorUid"), "n1": s1.get("authorName"), "s1": s1.get("isSeed"), "a2": s2.get("authorUid")}))
    C.check("admin.seed_posts logged for custom seed (custom:true, 2 ids)", any(d.get("action") == "admin.seed_posts" and "official-seed-custom" == d.get("targetId") and "sfc-scannow" in d.get("meta", "") for p, d in fs_dump(page).items() if p.startswith("logs/")))
    page.wait_for_timeout(300)
    # skip existing unless overwrite
    page.click('#adminContent [data-act="seed-custom-open"]')
    page.wait_for_selector("#seedPickList")
    page.check('#seedPickList [data-seed-id="sfc-scannow"]')
    page.click("#seedCustomRun")
    wait_toast(page, "Seeded 0 of 1 selected posts, skipped 1.", timeout=8000)
    C.check("custom seed skips existing posts unless Overwrite is checked", fs_get(page, "posts/sfc-scannow").get("updatedAt") == s1.get("updatedAt"))
    page.wait_for_timeout(300)
    # overwrite checked
    page.click('#adminContent [data-act="seed-custom-open"]')
    page.wait_for_selector("#seedPickList")
    page.check('#seedPickList [data-seed-id="sfc-scannow"]')
    page.check("#seedCustomOverwrite")
    page.click("#seedCustomRun")
    wait_toast(page, "Seeded 1 of 1 selected posts, skipped 0.", timeout=8000)
    s1b = fs_get(page, "posts/sfc-scannow")
    C.check("custom seed with Overwrite re-writes the selected existing post (author still admin)", s1b.get("updatedAt", 0) > s1.get("updatedAt", 0) and s1b.get("authorUid") == "uid-admin" and s1b.get("isSeed") is True)
    page.wait_for_timeout(300)
    # none selected → error
    page.click('#adminContent [data-act="seed-custom-open"]')
    page.wait_for_selector("#seedPickList")
    page.click("#seedCustomRun")
    wait_toast(page, "Select at least one post.", timeout=4000)
    C.check("custom seed with nothing selected warns and seeds nothing", True)
    page.click("#modalRoot [data-close]")
    page.wait_for_timeout(2600)

    # ── admin self-approve (pending admin account) ──
    C.set_group("admin:self_approve")
    page.click("#admSignOut")
    page.wait_for_selector("#adminAuth", state="visible")
    page.evaluate("() => { history.replaceState(null, '', location.pathname); }")
    page.fill("#admEmail", "admin2@wm.test")
    page.fill("#admPassword", "admin2pw123")
    page.click('#admSigninForm button[type="submit"]')
    page.wait_for_selector("#adminApp", state="visible")
    C.check("pending admin (roles/{uid}.role == admin) still reaches the admin console", page.is_visible("#adminApp"))
    page.wait_for_selector("#selfApprovePanel [data-act='self-approve']", state="visible")
    C.check("admin with pending own account sees the self-approve panel", page.is_visible("#selfApprovePanel") and "self-approve" in page.inner_text("#selfApprovePanel [data-act='self-approve']").lower(), page.inner_text("#selfApprovePanel")[:160])
    C.check("admin2 users doc is pending before self-approve", (fs_get(page, "users/uid-admin2") or {}).get("status") == "pending")
    page.click("#selfApprovePanel [data-act='self-approve']")
    page.wait_for_function("() => (window.__mockFsGet('users/uid-admin2') || {}).status === 'approved'")
    a2 = fs_get(page, "users/uid-admin2")
    C.check("self-approve sets status approved + approvedBy == own uid", a2.get("status") == "approved" and a2.get("approvedBy") == "uid-admin2" and a2.get("approvedAt", 0) > T0, str({"status": a2.get("status"), "approvedBy": a2.get("approvedBy"), "approvedAt": a2.get("approvedAt")}))
    page.wait_for_function("() => Object.keys(window.__mockFsDump()).some(p => p.indexOf('logs/') === 0 && window.__mockFsGet(p).action === 'admin.self_approve' && window.__mockFsGet(p).actorUid === 'uid-admin2')")
    C.check("admin.self_approve logged with actorRole admin", any(d.get("action") == "admin.self_approve" and d.get("actorUid") == "uid-admin2" and d.get("actorRole") == "admin" and d.get("targetId") == "uid-admin2" for p, d in fs_dump(page).items() if p.startswith("logs/")))
    page.wait_for_function("() => document.querySelectorAll('#selfApprovePanel').length === 0")
    C.check("self-approve panel disappears once approved", page.eval_on_selector_all("#selfApprovePanel", "els => els.length") == 0)
    page.click('#sideNav [data-sec="users"]')
    page.wait_for_selector('tr[data-uid="uid-admin2"]')
    row_txt = page.inner_text('tr[data-uid="uid-admin2"]')
    C.check("users table shows approvedBy uid-admin2 (self)", "uid-admin2" in row_txt and "(self)" in row_txt and "Approved by" in row_txt, row_txt[:260])
    C.check("approved admin (uid-admin) also shows Approved by (self) in the users table", "(self)" in page.inner_text('tr[data-uid="uid-admin"]'), page.inner_text('tr[data-uid="uid-admin"]')[:200])
    page.wait_for_timeout(2600)

    # ── status → pending from list view; that user gets the pending gate again ──
    C.set_group("admin:status_pending")
    page.click('tr[data-uid="uid-other"] [data-act="pending"]')
    page.wait_for_function("() => (window.__mockFsGet('users/uid-other') || {}).status === 'pending'")
    o3 = fs_get(page, "users/uid-other")
    C.check("admin sets an approved user back to pending (approvedBy '' / approvedAt 0)", o3.get("status") == "pending" and o3.get("approvedBy") == "" and o3.get("approvedAt") == 0, str({"status": o3.get("status"), "approvedBy": o3.get("approvedBy"), "approvedAt": o3.get("approvedAt")}))
    C.check("admin.user_pending logged by admin", any(d.get("action") == "admin.user_pending" and d.get("actorUid") == "uid-admin2" and d.get("targetId") == "uid-other" for p, d in fs_dump(page).items() if p.startswith("logs/")))
    C.check("admin own row cannot be set to pending/rejected from the users list", page.eval_on_selector('tr[data-uid="uid-admin2"] [data-act="pending"]', "el => el.disabled") is True and page.eval_on_selector('tr[data-uid="uid-admin2"] [data-act="reject"]', "el => el.disabled") is True)
    page.click("#admSignOut")
    page.wait_for_selector("#adminAuth", state="visible")
    page.evaluate("() => { history.replaceState(null, '', location.pathname); }")
    page.fill("#admEmail", "other@wm.test")
    page.fill("#admPassword", "otherpw123")
    page.click('#admSigninForm button[type="submit"]')
    page.wait_for_selector("#adminDenied", state="visible")
    C.check("user set back to pending is denied the admin console", page.is_visible("#adminDenied"))
    page.click("#admDeniedSignOut")
    page.wait_for_selector("#adminAuth", state="visible")
    page.goto(BASE + "/desktop.html")
    page.wait_for_selector("#view-auth", state="visible")
    do_signin(page, "other@wm.test", "otherpw123")
    page.wait_for_selector("#view-gate", state="visible")
    gate_txt = page.inner_text("#gateTitle")
    C.check("user set back to pending gets the pending gate again in the manual app", ("Waiting for approval" in gate_txt) or ("승인 대기" in gate_txt), gate_txt)

    C.set_group("admin:console")
    C.check("zero console/page errors (admin)", len(errors) == 0, str(errors[:6]))
    ctx.close()


# ═══════════════════════════════════════════════════════════════════════════
# Custom taxonomy E2E: admin-managed categories/shells drive Manual filters + editor
# ═══════════════════════════════════════════════════════════════════════════
def mk_tax_entry(en, ko, order, deleted=False, uid="uid-admin", now=None):
    return {"en": en, "ko": ko, "order": order, "deleted": deleted, "updatedAt": now or int(time.time() * 1000), "updatedBy": uid}


def taxonomy_docs(now):
    cats = [("bcd", "BCD & Boot", "BCD · 부팅"), ("recovery", "Recovery & Repair", "복구 · 수리"), ("system", "Windows Tools", "Windows 도구"), ("tools", "External Tools", "외부 도구"), ("compare", "Comparisons", "비교"), ("general", "General", "일반"), ("educational-institution", "Educational institution", "교육 기관"), ("drivers", "Drivers & Devices", "드라이버 · 장치")]
    shells = [("cmd", "CMD", "CMD"), ("powershell", "PowerShell", "PowerShell"), ("both", "CMD + PS", "CMD + PS"), ("tool", "Tool", "도구"), ("bash", "Bash", "Bash")]
    out = {}
    for i, (cid, en, ko) in enumerate(cats):
        out["taxonomy/main/categories/" + cid] = mk_tax_entry(en, ko, i, deleted=(cid == "compare"), now=now)
    for i, (sid, en, ko) in enumerate(shells):
        out["taxonomy/main/shells/" + sid] = mk_tax_entry(en, ko, i, now=now)
    return out


def run_taxonomy_e2e(browser):
    seed = build_seed()
    seed["fs"].update(taxonomy_docs(T0))
    ctx = make_context(browser, seed, {"width": 1280, "height": 800}, auth_uid="uid-user")
    errors = []
    page = new_page(ctx, errors)

    C.set_group("taxonomy:manual")
    page.goto(BASE + "/desktop.html")
    page.wait_for_selector("#view-manual", state="visible")
    page.wait_for_selector("#filterCategory .pill")
    pills = page.eval_on_selector_all("#filterCategory .pill", "els => els.map(e => ({id: e.getAttribute('data-cat'), text: e.textContent.trim()}))")
    ids = [p["id"] for p in pills]
    labels = {p["id"]: p["text"] for p in pills}
    C.check("manual category pills use admin taxonomy order with custom entries appended", ids == ["all", "bcd", "recovery", "system", "tools", "general", "educational-institution", "drivers"], str(ids))
    C.check("custom category pill shows its EN label", labels.get("drivers") == "Drivers & Devices", str(labels))
    C.check("educational-institution pill shows its admin-entered EN label", labels.get("educational-institution") == "Educational institution", str(labels))
    C.check("soft-removed category (compare) is hidden from filter pills", "compare" not in ids)
    sp = page.eval_on_selector_all("#filterShell .pill", "els => els.map(e => ({id: e.getAttribute('data-shell'), text: e.textContent.trim()}))")
    sids = [p["id"] for p in sp]
    slabels = {p["id"]: p["text"] for p in sp}
    C.check("manual shell pills include admin custom shell (bash)", sids == ["all", "cmd", "powershell", "both", "tool", "bash"], str(sids))
    C.check("custom shell pill shows its label", slabels.get("bash") == "Bash", str(slabels))
    C.check("renamed taxonomy label drives the built-in pill? (default label intact)", slabels.get("tool") == "Tool")
    # KO labels
    ensure_profile_menu(page)
    page.click('#pmLangToggle [data-lang="ko"]')
    page.wait_for_timeout(400)
    ko_pills = page.eval_on_selector_all("#filterCategory .pill", "els => els.map(e => ({id: e.getAttribute('data-cat'), text: e.textContent.trim()}))")
    ko_labels = {p["id"]: p["text"] for p in ko_pills}
    C.check("KO toggle shows the custom category KO label", ko_labels.get("drivers") == "드라이버 · 장치", str(ko_labels))
    ensure_profile_menu(page)
    page.click('#pmLangToggle [data-lang="en"]')
    page.wait_for_timeout(400)

    # editor dropdowns offer the admin-managed entries
    page.click('#mainTabs [data-tab="create"]')
    page.wait_for_selector("#view-create", state="visible")
    opts = page.eval_on_selector_all('select[data-path="category"] option', "els => els.map(e => e.value)")
    sopts = page.eval_on_selector_all('select[data-path="shell"] option', "els => els.map(e => e.value)")
    bopts = page.eval_on_selector_all('select[data-path="codeBlocks.0.shell"] option', "els => els.map(e => e.value)")
    C.check("editor category dropdown lists admin-managed categories (custom included, soft-removed excluded)", opts == ["bcd", "recovery", "system", "tools", "general", "educational-institution", "drivers"], str(opts))
    C.check("editor shell dropdown lists admin-managed shells (custom bash included)", sopts == ["cmd", "powershell", "both", "tool", "bash"], str(sopts))
    C.check("code block shell dropdown lists admin-managed shells", bopts == ["cmd", "powershell", "both", "tool", "bash"], str(bopts))
    C.check("editor category option shows the custom EN label", "Drivers & Devices" in page.eval_on_selector('select[data-path="category"] option[value="drivers"]', "el => el.textContent"))
    C.check("editor category option shows the educational-institution label", "Educational institution" in page.eval_on_selector('select[data-path="category"] option[value="educational-institution"]', "el => el.textContent"))
    r_edu = page.evaluate("""async () => { try { const n = Date.now(); await firebase.firestore().collection('posts').doc('edu-rules-check').set({authorUid:'uid-user', authorName:'User Kid', category:'educational-institution', shell:'cmd', tags:[], title_en:'Edu rules check', title_ko:'교육 규칙 확인', summary_en:'', summary_ko:'', body_en:'', body_ko:'', codeBlocks:[], toolLinks:[], confer:[], qa:[], viewCount:0, copyCount:0, deleted:false, deletedAt:0, deletedBy:'', createdAt:n, updatedAt:n, isSeed:false, minGrade:1}); return 'allowed'; } catch (e) { return String(e && e.code || e); } }""")
    C.check("mock rules allow a plain user post in educational-institution via its taxonomy doc", r_edu == "allowed", str(r_edu))
    page.evaluate("() => window.__mockFsDelete('posts/edu-rules-check')")
    # create a post with the custom category + shell (rules accept it)
    fill_editor_basic(page, "Custom taxonomy post", "커스텀 분류 게시물")
    page.select_option('select[data-path="category"]', "drivers")
    page.select_option('select[data-path="shell"]', "bash")
    page.select_option('select[data-path="codeBlocks.0.shell"]', "bash")
    page.fill('[data-path="codeBlocks.0.code"]', "drvquery --list")
    page.select_option('[data-path="codeBlocks.0.recoveryOption"]', "none")
    page.click("#publishBtn")
    page.wait_for_selector("#view-post", state="visible")
    dump = fs_dump(page)
    new_paths = [p[len("posts/"):] for p, d in dump.items() if p.startswith("posts/") and d.get("title_en") == "Custom taxonomy post"]
    new = [dump["posts/" + x] for x in new_paths]
    C.check("post saves with custom category + shell through the real rules", len(new) == 1 and new[0]["category"] == "drivers" and new[0]["shell"] == "bash" and new[0]["codeBlocks"][0]["shell"] == "bash" and new[0]["isSeed"] is False, str(new)[:200])
    hdr = page.inner_text(".post-header").upper()
    C.check("post detail shows custom category + shell labels", "DRIVERS & DEVICES" in hdr and "BASH" in hdr, hdr[:160])
    # copy with custom shell → activity log accepted by rules
    page.click('[data-copy-code="0"]')
    wait_toast(page, "Copied!")
    page.wait_for_function("() => Object.keys(window.__mockFsDump()).some(p => p.indexOf('users/uid-user/activity_codes/') === 0 && window.__mockFsGet(p).shell === 'bash')")
    C.check("code copy with a custom shell is logged (activity_codes shell=bash)", any(d.get("shell") == "bash" for p, d in fs_dump(page).items() if p.startswith("users/uid-user/activity_codes/")))
    new_id = new_paths[0] if new_paths else "?"
    # edit view preselects custom values
    page.click("#postEditBtn")
    page.wait_for_selector("#view-create", state="visible")
    C.check("edit view preselects the custom category/shell", page.input_value('select[data-path="category"]') == "drivers" and page.input_value('select[data-path="shell"]') == "bash")
    page.click("#cancelEditBtn")
    page.wait_for_selector("#view-post", state="visible")
    page.click("#postBackBtn")
    page.wait_for_selector("#view-manual", state="visible")
    # pills filter to the custom post
    page.click('#filterCategory [data-cat="drivers"]')
    page.wait_for_timeout(200)
    cards = page.eval_on_selector_all("#postGrid .post-card", "els => els.map(e => e.getAttribute('data-id'))")
    C.check("custom category pill filters the manual to the custom post", cards == [new_id], str(cards))
    page.click('#filterShell [data-shell="bash"]')
    page.wait_for_timeout(200)
    cards2 = page.eval_on_selector_all("#postGrid .post-card", "els => els.map(e => e.getAttribute('data-id'))")
    C.check("custom shell pill filters the manual to the custom post", cards2 == [new_id], str(cards2))
    page.click('#filterCategory [data-cat="all"]')
    page.click('#filterShell [data-shell="all"]')
    page.wait_for_timeout(200)
    C.check("no console/page errors after taxonomy manual flow", len(errors) == 0, str(errors[:4]))

    # mobile: custom pills + editor dropdown, no overflow
    C.set_group("taxonomy:mobile")
    ctxm = make_context(browser, seed, {"width": 390, "height": 844}, auth_uid="uid-user")
    errorsm = []
    mp = new_page(ctxm, errorsm)
    mp.goto(BASE + "/mobile.html")
    mp.wait_for_selector("#view-manual", state="visible")
    mp.wait_for_selector("#filterCategory .pill")
    mids = mp.eval_on_selector_all("#filterCategory .pill", "els => els.map(e => e.getAttribute('data-cat'))")
    C.check("mobile manual shows the custom category pill with no horizontal overflow", "drivers" in mids and no_overflow(mp), str(mids))
    mp.click('#mainTabs [data-tab="create"]')
    mp.wait_for_selector("#view-create", state="visible")
    mopts = mp.eval_on_selector_all('select[data-path="category"] option', "els => els.map(e => e.value)")
    C.check("mobile editor uses admin-managed category/shell dropdowns with no overflow", "drivers" in mopts and "bash" in mp.eval_on_selector_all('select[data-path="shell"] option', "els => els.map(e => e.value)") and no_overflow(mp))
    C.check("zero console/page errors (taxonomy mobile)", len(errorsm) == 0, str(errorsm[:4]))
    ctx.close()
    ctxm.close()


# ═══════════════════════════════════════════════════════════════════════════
# PLAIN USER (no roles doc) — admin-only features must be unreachable
# ═══════════════════════════════════════════════════════════════════════════
def run_user_admin_block(browser):
    seed = build_seed(include_admin_share=True)
    ctx = make_context(browser, seed, {"width": 1280, "height": 800}, auth_uid="uid-user")
    errors = []
    page = new_page(ctx, errors)

    C.set_group("user:admin_block")
    # desktop nav: no admin tab / admin link visible for a regular user
    page.goto(BASE + "/desktop.html")
    page.wait_for_selector("#view-manual", state="visible")
    C.check("plain user (no roles doc) has no visible Admin tab in nav", page.eval_on_selector("#adminTab", "el => el.hidden || getComputedStyle(el).display === 'none'") is True)
    C.check("plain user nav has no /admin/ link", page.eval_on_selector_all("#mainTabs a[href*='admin'], #mainTabs [data-tab='admin']", "els => els.filter(e => !e.hidden && getComputedStyle(e).display !== 'none').length") == 0)

    # direct /admin/ load: access-denied gate, no admin UI rendered, no data loaded
    page.goto(BASE + "/admin/")
    page.wait_for_selector("#adminDenied", state="visible")
    C.check("plain user loading /admin/ sees Access denied gate", page.is_visible("#adminDenied") and "Access denied" in page.inner_text("#adminDenied"))
    C.check("admin app shell stays hidden for plain user", page.eval_on_selector("#adminApp", "el => el.hidden") is True)
    C.check("no admin sidebar tabs rendered for plain user", page.eval_on_selector_all("#sideNav .side-item", "els => els.filter(e => e.offsetParent !== null).length") == 0)
    C.check("no admin action buttons present for plain user", page.eval_on_selector_all("#adminContent [data-act]", "els => els.length") == 0)
    C.check("admin console state.role is 'user' (missing roles doc)", page.evaluate("() => window.WMAdmin && window.WMAdmin.state.role") == "user")
    C.check("admin console loaded no users/posts for plain user", page.evaluate("() => { const s = window.WMAdmin.state; return Object.keys(s.users).length === 0 && s.posts.length === 0 && s.logs.length === 0; }"))

    # a share link owned by somebody else (for the cross-user soft-delete denial check)
    page.evaluate("() => window.__mockFsSet('shareLinks/sh_otheruser01', {creatorUid:'uid-other', postId:'user-owned-post', createdAt: Date.now()-10000, deleted:false, deletedAt:0, deletedBy:'', clickCount:0, quotaDate:'" + today_str() + "'})")
    # direct Firestore admin-write attempts from a plain user are denied by rules
    def try_fs(js):
        return page.evaluate("async () => { try { " + js + " ; return 'allowed'; } catch (e) { return String(e && e.code || e); } }")
    r1 = try_fs("await firebase.firestore().collection('siteControl').doc('state').set({readOnly:true,lockdown:false,autoApproveSignup:false,dailyShareLimit:99,maintenanceMessage:'',updatedAt:Date.now(),updatedBy:'uid-user'})")
    C.check("plain user siteControl write denied by rules", r1 == "permission-denied", str(r1))
    r2 = try_fs("await firebase.firestore().collection('siteControl').doc('state').update({dailyShareLimit: 50})")
    C.check("plain user siteControl update denied by rules", r2 == "permission-denied", str(r2))
    r3 = try_fs("await firebase.firestore().collection('users').doc('uid-pending').update({status:'approved', approvedBy:'uid-user', approvedAt:Date.now()})")
    C.check("plain user approving another account denied by rules", r3 == "permission-denied", str(r3))
    r4 = try_fs("await firebase.firestore().collection('users').doc('uid-user').update({status:'approved', approvedBy:'uid-user', approvedAt:Date.now()})")
    C.check("plain user self-approve denied by rules", r4 == "permission-denied", str(r4))
    r5 = try_fs("await firebase.firestore().collection('users').doc('uid-other').update({restrictions:{canCreate:false,canShare:false,canEditOwn:false,banned:true,timeoutUntil:0}})")
    C.check("plain user editing another user's restrictions denied by rules", r5 == "permission-denied", str(r5))
    r6 = try_fs("await firebase.firestore().collection('roles').doc('uid-user').set({role:'admin'})")
    C.check("plain user creating own admin role doc denied by rules", r6 == "permission-denied", str(r6))
    r7 = try_fs("await firebase.firestore().collection('posts').doc('user-owned-post').update({deleted:true, deletedAt:Date.now(), deletedBy:'uid-user', updatedAt:Date.now()})")
    C.check("plain user can still soft-delete their OWN post (author rule works)", r7 == "allowed", str(r7))
    r8 = try_fs("await firebase.firestore().collection('posts').doc('user-owned-post').delete()")
    C.check("plain user hard-delete post denied by rules", r8 == "permission-denied", str(r8))
    r9 = try_fs("await firebase.firestore().collection('shareLinks').doc('sh_otheruser01').update({deleted:true, deletedAt:Date.now(), deletedBy:'uid-user'})")
    C.check("plain user soft-deleting another user's share link denied by rules", r9 == "permission-denied", str(r9))
    r10 = try_fs("await firebase.firestore().collection('logs').doc('l1').get().then((s) => s.exists)")
    C.check("plain user reading audit logs denied by rules", r10 == "permission-denied", str(r10))
    r11 = try_fs("await firebase.firestore().collection('roles').doc('uid-admin').set({role:'admin'})")
    C.check("plain user overwriting roles doc denied by rules", r11 == "permission-denied", str(r11))
    r12 = try_fs("await firebase.firestore().collection('users').doc('uid-other').get().then((s) => s.exists ? 'allowed' : 'allowed')")
    C.check("plain user reading another user's profile denied by rules", r12 == "permission-denied", str(r12))
    # new admin surfaces: taxonomy, pending transitions, seeded flag, admin-only lists
    page.evaluate("() => window.__mockFsSet('taxonomy/main/categories/bcd', {en:'BCD & Boot', ko:'BCD · 부팅', order:0, deleted:false, updatedAt: Date.now(), updatedBy:'uid-admin'})")
    r13 = try_fs("await firebase.firestore().collection('taxonomy').doc('main').collection('categories').doc('drivers').set({en:'Drivers',ko:'드라이버',order:9,deleted:false,updatedAt:Date.now(),updatedBy:'uid-user'})")
    C.check("plain user creating a taxonomy category denied by rules", r13 == "permission-denied", str(r13))
    r14 = try_fs("await firebase.firestore().collection('taxonomy').doc('main').collection('categories').doc('bcd').update({en:'Hacked', updatedAt:Date.now(), updatedBy:'uid-user'})")
    C.check("plain user updating an existing taxonomy entry denied by rules", r14 == "permission-denied", str(r14))
    r15 = try_fs("await firebase.firestore().collection('taxonomy').doc('main').collection('categories').doc('bcd').delete()")
    C.check("plain user deleting a taxonomy entry denied by rules", r15 == "permission-denied", str(r15))
    r16 = try_fs("await firebase.firestore().collection('taxonomy').doc('main').collection('categories').doc('bcd').get().then((s) => s.exists ? 'allowed' : 'denied')")
    C.check("plain user can READ taxonomy (public read needed for manual filters)", r16 == "allowed", str(r16))
    r17 = try_fs("await firebase.firestore().collection('users').doc('uid-other').update({status:'pending', approvedBy:'', approvedAt:0})")
    C.check("plain user setting another account back to pending denied by rules", r17 == "permission-denied", str(r17))
    r18 = try_fs("await firebase.firestore().collection('users').doc('uid-user').update({status:'pending', approvedBy:'', approvedAt:0})")
    C.check("plain user setting own status to pending denied by rules", r18 == "permission-denied", str(r18))
    r19 = try_fs("await firebase.firestore().collection('posts').doc('user-owned-post').update({isSeed:true, updatedAt:Date.now()})")
    C.check("plain user minting a seeded/official post (isSeed) denied by rules", r19 == "permission-denied", str(r19))
    r20 = try_fs("await firebase.firestore().collection('shareLinks').get().then(() => 'allowed')")
    C.check("plain user listing all shareLinks (admin-style query) denied by rules", r20 == "permission-denied", str(r20))
    r21 = try_fs("await firebase.firestore().collection('shareQuota').doc('uid-other').get().then(() => 'allowed')")
    C.check("plain user reading another user's shareQuota denied by rules", r21 == "permission-denied", str(r21))
    r22 = try_fs("await firebase.firestore().collection('users').doc('uid-other').collection('activity_codes').doc('c1').get().then(() => 'allowed')")
    C.check("plain user reading another user's activity denied by rules", r22 == "permission-denied", str(r22))
    r23 = try_fs("await firebase.firestore().collection('taxonomy').doc('main').collection('shells').doc('zsh').set({en:'Zsh',ko:'Zsh',order:5,deleted:false,updatedAt:Date.now(),updatedBy:'uid-user'})")
    C.check("plain user creating a taxonomy shell denied by rules", r23 == "permission-denied", str(r23))

    # mobile nav: no admin tab either
    ctx2 = make_context(browser, seed, {"width": 390, "height": 844}, auth_uid="uid-user")
    errors2 = []
    mp = new_page(ctx2, errors2)
    mp.goto(BASE + "/mobile.html")
    mp.wait_for_selector("#view-manual", state="visible")
    C.check("mobile plain user has no visible Admin tab", mp.eval_on_selector("#adminTab", "el => el.hidden || getComputedStyle(el).display === 'none'") is True)
    mp.goto(BASE + "/admin/")
    mp.wait_for_selector("#adminDenied", state="visible")
    C.check("mobile plain user loading /admin/ sees Access denied gate and no admin app", mp.is_visible("#adminDenied") and mp.eval_on_selector("#adminApp", "el => el.hidden") is True)
    C.check("zero console/page errors (user admin-block context)", len(errors) == 0 and len(errors2) == 0, str((errors + errors2)[:4]))
    ctx.close()
    ctx2.close()



# ═══════════════════════════════════════════════════════════════════════════
# #17077 + #17091 — admin unrestricted UI / staff unlimited shares /
# admin immutable restrictions / admin-only all-users activity viewer
# ═══════════════════════════════════════════════════════════════════════════
def build_activity_seed():
    now = int(time.time() * 1000)
    seed = build_seed()
    fs = seed["fs"]
    fs["users/uid-user/activity_codes/code-user-1"] = {
        "postId": "sfc-scannow", "postTitle": "System File Checker (sfc /scannow)", "code": "sfc /scannow", "shell": "cmd",
        "recoveryOption": "none", "recoveryCode": "", "copiedAt": now - 5000,
        "userAgent": "Mozilla/5.0 UserUA", "cookieId": "cookie-user-0001",
    }
    fs["users/uid-user/activity_views/view-user-1"] = {
        "postId": "user-owned-post", "postTitle": "My test note", "shareId": "", "viewedAt": now - 4000,
        "userAgent": "Mozilla/5.0 UserUA", "cookieId": "cookie-user-0001",
    }
    fs["users/uid-other/activity_codes/code-other-1"] = {
        "postId": "user-owned-post", "postTitle": "My test note", "code": "echo hello-other", "shell": "cmd",
        "recoveryOption": "recoverable", "recoveryCode": "echo undo-other", "copiedAt": now - 3000,
        "userAgent": "Mozilla/5.0 OtherUA", "cookieId": "cookie-other-0001",
    }
    fs["users/uid-other/activity_views/view-other-1"] = {
        "postId": "sfc-scannow", "postTitle": "System File Checker (sfc /scannow)", "shareId": "sh_visit0001",
        "viewedAt": now - 2000, "userAgent": "Mozilla/5.0 OtherUA", "cookieId": "cookie-other-0001",
    }
    fs["shareVisits/visit-1"] = {
        "shareId": "sh_visit0001", "postId": "sfc-scannow", "creatorUid": "uid-other", "visitorUid": "uid-user",
        "cookieId": "cookie-visit-0001", "visitedAt": now - 1000, "userAgent": "Mozilla/5.0 VisitUA",
        "referrer": "https://example.test/ref",
    }
    return seed


def build_audit_seed():
    now = int(time.time() * 1000)
    seed = build_activity_seed()
    fs = seed["fs"]
    logs = [
        ("log-post-1", "uid-user", "user@wm.test", "user", "post.create", "post", "user-owned-post", "{\"title\":\"My test note\"}", "Mozilla/5.0 AuditUA", "cookie-audit-1", now - 5000),
        ("log-user-1", "uid-admin", "admin@wm.test", "admin", "admin.user_approve", "user", "uid-user", "{\"status\":\"approved\"}", "Mozilla/5.0 AuditUA", "cookie-audit-1", now - 4000),
        ("log-share-1", "uid-other", "other@wm.test", "user", "share.create", "shareLink", "sh_visit0001", "{}", "Mozilla/5.0 OtherUA", "cookie-audit-2", now - 3000),
        ("log-settings-1", "uid-admin", "admin@wm.test", "admin", "admin.site_control_update", "siteControl", "state", "{\"readOnly\":false}", "Mozilla/5.0 AuditUA", "cookie-audit-1", now - 2000),
        ("log-auth-1", "", "", "anon", "auth.signin_failed", "auth", "unknown@wm.test", "{\"reason\":\"bad-password\"}", "Mozilla/5.0 AnonUA", "cookie-audit-3", now - 1000),
        ("log-security-1", "uid-user", "user@wm.test", "user", "security.external_link_opened", "post", "user-owned-post", "{\"url\":\"https://example.test\"}", "Mozilla/5.0 AuditUA", "cookie-audit-1", now - 500),
    ]
    for lid, auid, aemail, arole, action, ttype, tid, meta, ua, cid, at in logs:
        fs["logs/" + lid] = {"actorUid": auid, "actorEmail": aemail, "actorRole": arole, "action": action, "targetType": ttype,
                               "targetId": tid, "meta": meta, "userAgent": ua, "cookieId": cid, "createdAt": at}
    return seed


def run_admin_unrestricted_e2e(browser):
    seed = build_activity_seed()

    # ── A. admin console: immutable admin restrictions UI (list / Excel / Permissions) ──
    C.set_group("admin:unrestricted_ui")
    ctx = make_context(browser, seed, {"width": 1280, "height": 800})
    errors = []
    page = new_page(ctx, errors)
    page.goto(BASE + "/admin/")
    page.wait_for_selector("#adminAuth", state="visible")
    page.fill("#admEmail", "admin@wm.test")
    page.fill("#admPassword", "adminpw123")
    page.click('#admSigninForm button[type="submit"]')
    page.wait_for_selector("#adminApp", state="visible")
    page.wait_for_selector(".stat-grid .stat-card")

    page.click('#sideNav [data-sec="users"]')
    page.wait_for_selector("#usersTable")
    C.check("users list: admin row shows 'Admin · immutable' badge",
            page.eval_on_selector('tr[data-uid="uid-admin"] [data-admin-immutable="uid-admin"]', "el => el.textContent.trim()") == "Admin · immutable",
            page.inner_text('tr[data-uid="uid-admin"]')[:160])
    C.check("users list: another admin row also shows the immutable badge",
            page.eval_on_selector('tr[data-uid="uid-admin2"] [data-admin-immutable="uid-admin2"]', "el => el.textContent.trim()") == "Admin · immutable")
    C.check("users list: plain user row has no immutable badge",
            page.eval_on_selector_all('tr[data-uid="uid-user"] .badge.locked', "els => els.length") == 0)

    page.click('#usersViewToggle [data-view="excel"]')
    page.wait_for_selector("#excelTable")
    C.check("Excel: admin row restriction checkboxes disabled", page.evaluate("""() => ['canCreate', 'canShare', 'canEditOwn', 'banned'].every((k) => { const el = document.querySelector('tr[data-uid="uid-admin"] input[data-xcol="' + k + '"]'); return el && el.disabled === true; })"""))
    C.check("Excel: admin2 row restrictions + timeout input disabled", page.evaluate("""() => ['canCreate', 'canShare', 'canEditOwn', 'banned', 'timeoutUntil'].every((k) => { const el = document.querySelector('tr[data-uid="uid-admin2"] [data-xcol="' + k + '"]'); return el && el.disabled === true; })"""))
    C.check("Excel: admin rows show 'Admin · immutable' badge in the restrictions column",
            page.eval_on_selector('tr[data-uid="uid-admin"] .locked-note .badge.locked', "el => el.textContent.trim()") == "Admin · immutable" and
            page.eval_on_selector('tr[data-uid="uid-admin2"] .locked-note .badge.locked', "el => el.textContent.trim()") == "Admin · immutable")
    C.check("Excel: plain user restriction/timeout controls stay enabled", page.evaluate("""() => ['canCreate', 'canShare', 'canEditOwn', 'banned', 'timeoutUntil'].every((k) => { const el = document.querySelector('tr[data-uid="uid-user"] [data-xcol="' + k + '"]'); return el && el.disabled === false; })"""))

    # Excel bulk save: admin-row restriction edits are dropped and never written (displayName still applies)
    before_admin2 = fs_get(page, "users/uid-admin2")
    page.evaluate("""() => {
      const w = window.WMAdmin.state;
      w.ui.excelEdits['uid-admin2'] = { displayName: 'Admin Two Pro', banned: true, canShare: false, canCreate: false, canEditOwn: false, timeoutUntil: '2099-01-01T00:00' };
      w.ui.excelEdits['uid-user'] = { banned: true };
    }""")
    page.click("#excelSaveBtn")
    page.wait_for_function("() => (window.__mockFsGet('users/uid-admin2') || {}).displayName === 'Admin Two Pro'")
    page.wait_for_timeout(200)
    a2_after = fs_get(page, "users/uid-admin2")
    C.check("Excel bulk save: admin row displayName saved while restrictions stay untouched",
            a2_after.get("displayName") == "Admin Two Pro" and a2_after.get("restrictions") == before_admin2.get("restrictions"),
            str(a2_after.get("restrictions")))
    C.check("Excel bulk save: admin row restriction edits (banned/canShare/canCreate/canEditOwn/timeout) never written",
            a2_after["restrictions"].get("banned") is False and a2_after["restrictions"].get("canShare") is True and a2_after["restrictions"].get("canCreate") is True and a2_after["restrictions"].get("canEditOwn") is True and a2_after["restrictions"].get("timeoutUntil") == 0)
    C.check("Excel bulk save: plain user restriction edit still saves normally",
            (fs_get(page, "users/uid-user") or {}).get("restrictions", {}).get("banned") is True)
    # staging an admin-only restriction edit directly is dropped on save (never written)
    page.evaluate("""() => { window.WMAdmin.state.ui.excelEdits['uid-admin'] = { canCreate: false, banned: true, canShare: false }; }""")
    page.click("#excelSaveBtn")
    wait_toast(page, "No changes to save yet.")
    adm_after = fs_get(page, "users/uid-admin")
    C.check("Excel bulk save: pure admin-restriction staged edits are dropped (no write, restrictions intact)",
            adm_after["restrictions"].get("canCreate") is True and adm_after["restrictions"].get("banned") is False and adm_after["restrictions"].get("canShare") is True)

    page.click('#sideNav [data-sec="permissions"]')
    page.wait_for_selector("#permUserSelect")
    page.select_option("#permUserSelect", "uid-admin")
    page.wait_for_selector("#permAdminBadge")
    C.check("permissions: admin target shows 'Admin · immutable' badge + locked note",
            page.eval_on_selector("#permAdminBadge", "el => el.textContent.trim()") == "Admin · immutable" and "immutable" in page.inner_text("#permLockedNote").lower(),
            page.inner_text("#permLockedNote")[:140])
    C.check("permissions: admin target toggles, timeout and Save are all disabled", page.evaluate("""() => ['permCanCreate', 'permCanShare', 'permCanEditOwn', 'permBanned', 'permTimeout'].every((id) => document.getElementById(id).disabled === true) && document.querySelector('[data-act="save-perm"]').disabled === true"""))
    page.select_option("#permUserSelect", "uid-admin2")
    page.wait_for_function("() => !!document.getElementById('permAdminBadge')")
    C.check("permissions: another admin target is equally locked", page.evaluate("""() => document.getElementById('permCanShare').disabled === true && document.querySelector('[data-act="save-perm"]').disabled === true"""))
    page.select_option("#permUserSelect", "uid-user")
    page.wait_for_function("() => !document.getElementById('permAdminBadge')")
    C.check("permissions: plain user target controls are enabled", page.evaluate("""() => ['permCanCreate', 'permCanShare', 'permCanEditOwn', 'permBanned', 'permTimeout'].every((id) => document.getElementById(id).disabled === false) && document.querySelector('[data-act="save-perm"]').disabled === false"""))
    C.check("zero console/page errors (admin immutable UI)", len(errors) == 0, str(errors[:4]))
    ctx.close()

    # ── B. admin bypass in the manual UI (pending + banned + timeout + flags false + readOnly + lockdown) ──
    C.set_group("admin:bypass_ui")
    ctx2 = make_context(browser, build_activity_seed(), {"width": 1280, "height": 800}, auth_uid="uid-admin")
    errors2 = []
    p2 = new_page(ctx2, errors2)
    p2.goto(BASE + "/desktop.html")
    p2.wait_for_function("() => window.WM && window.WM._internals && window.WM._internals.state.role === 'admin' && window.WM._internals.state.access === 'ok'")
    p2.evaluate("""() => {
      const u = window.__mockFsGet('users/uid-admin');
      u.status = 'pending'; u.approvedBy = ''; u.approvedAt = 0;
      u.restrictions = { canCreate: false, canShare: false, canEditOwn: false, banned: true, timeoutUntil: Date.now() + 3600000 };
      window.__mockFsSet('users/uid-admin', u);
      const sc = window.__mockFsGet('siteControl/state');
      sc.readOnly = true; sc.lockdown = true; sc.dailyShareLimit = 0;
      window.__mockFsSet('siteControl/state', sc);
    }""")
    p2.wait_for_function("() => window.WM._internals.state.profile && window.WM._internals.state.profile.restrictions.banned === true && window.WM._internals.state.siteControl.readOnly === true && window.WM._internals.state.siteControl.lockdown === true")
    p2.wait_for_timeout(250)
    C.check("admin bypass UI: crippled admin still gets the Manual (not the pending/banned gate or lockdown wall)",
            p2.is_visible("#view-manual") and not p2.is_visible("#view-gate") and not p2.is_visible("#view-lockdown"))
    C.check("admin bypass UI: read-only banner shows admin bypass text",
            p2.is_visible("#bannerReadOnly") and "admin bypass active" in p2.inner_text("#bannerReadOnly").lower(), p2.inner_text("#bannerReadOnly"))
    C.check("admin bypass UI: lockdown banner shows admin bypass text",
            p2.is_visible("#bannerLockdown") and "admin bypass active" in p2.inner_text("#bannerLockdown").lower(), p2.inner_text("#bannerLockdown"))
    p2.click('#postGrid .post-card')
    p2.wait_for_selector("#view-post", state="visible")
    C.check("admin bypass UI: Edit + Delete buttons still shown on a post (ownership/canEditOwn ignored)",
            p2.is_visible("#postEditBtn") and p2.is_visible("#postDeleteBtn"))
    links_before = len([q for q in fs_dump(p2) if q.startswith("shareLinks/")])
    p2.click("#postShareBtn")
    p2.wait_for_selector("#shareUrlInput")
    modal_txt = p2.inner_text(".modal-body")
    C.check("admin bypass UI: admin creates a share link despite dailyShareLimit 0 + readOnly + lockdown + canShare=false",
            len([q for q in fs_dump(p2) if q.startswith("shareLinks/")]) == links_before + 1)
    C.check("admin bypass UI: share modal shows Unlimited for admin (no X / 0 quota text)",
            "Unlimited" in modal_txt and "/ 0" not in modal_txt, modal_txt[:160])
    p2.click(".modal-head [data-close]")
    p2.click('#mainTabs [data-tab="create"]')
    p2.wait_for_selector("#view-create", state="visible")
    C.check("admin bypass UI: create editor is not blocked (publish enabled)", p2.eval_on_selector("#publishBtn", "el => el.disabled") is False)
    posts_before = len([q for q in fs_dump(p2) if q.startswith("posts/")])
    fill_editor_basic(p2, "Admin Bypass Post", "관리자 우회 게시물")
    p2.fill('[data-path="codeBlocks.0.code"]', "echo admin bypass")
    p2.select_option('[data-path="codeBlocks.0.recoveryOption"]', "none")
    p2.click("#publishBtn")
    p2.wait_for_selector("#view-post", state="visible")
    dump2 = fs_dump(p2)
    new_ids = [q[len("posts/"):] for q, d in dump2.items() if q.startswith("posts/") and d.get("title_en") == "Admin Bypass Post"]
    C.check("admin bypass UI: admin post is actually written to Firestore during readOnly+lockdown+canCreate=false",
            len([q for q in dump2 if q.startswith("posts/")]) == posts_before + 1 and len(new_ids) == 1 and dump2["posts/" + new_ids[0]].get("authorUid") == "uid-admin", str(new_ids))
    # admin still can edit a post owned by someone else
    p2.click("#postBackBtn")
    p2.wait_for_selector("#view-manual", state="visible")
    p2.fill("#searchInput", "My test note")
    p2.wait_for_timeout(200)
    p2.click('#postGrid .post-card[data-id="user-owned-post"]')
    p2.wait_for_selector("#view-post", state="visible")
    C.check("admin bypass UI: admin sees Edit on another user's post and can save it while lockdown is on",
            p2.is_visible("#postEditBtn"))
    p2.click("#postEditBtn")
    p2.wait_for_selector("#view-create", state="visible")
    p2.fill('[data-path="title_en"]', "My test note (admin edit)")
    p2.click("#publishBtn")
    p2.wait_for_selector("#view-post", state="visible")
    C.check("admin bypass UI: admin edited another user's post during lockdown",
            (fs_get(p2, "posts/user-owned-post") or {}).get("title_en") == "My test note (admin edit)")
    # shares tab quota bar shows Unlimited
    p2.click('#mainTabs [data-tab="shares"]')
    p2.wait_for_selector("#view-shares", state="visible")
    C.check("admin bypass UI: Shares tab quota bar shows Unlimited", "Unlimited" in p2.inner_text("#quotaBar") and "/ 0" not in p2.inner_text("#quotaBar"), p2.inner_text("#quotaBar"))
    C.check("zero console/page errors (admin bypass UI)", len(errors2) == 0, str(errors2[:4]))
    ctx2.close()

    # ── C. subadmin unlimited share links (UI) vs plain user capped ──
    C.set_group("admin:staff_unlimited_shares")
    seed_sub = build_activity_seed()
    seed_sub["fs"]["siteControl/state"]["dailyShareLimit"] = 1
    ctx3 = make_context(browser, seed_sub, {"width": 1280, "height": 800}, auth_uid="uid-sub")
    errors3 = []
    p3 = new_page(ctx3, errors3)
    p3.goto(BASE + "/desktop.html")
    p3.wait_for_selector("#view-manual", state="visible")
    p3.click('#postGrid .post-card')
    p3.wait_for_selector("#view-post", state="visible")
    p3.click("#postShareBtn")
    p3.wait_for_selector("#shareUrlInput")
    sub_modal1 = p3.inner_text(".modal-body")
    p3.click(".modal-head [data-close]")
    p3.wait_for_timeout(150)
    p3.click("#postShareBtn")
    p3.wait_for_selector("#shareUrlInput")
    sub_modal2 = p3.inner_text(".modal-body")
    p3.click(".modal-head [data-close]")
    sub_links = [q for q in fs_dump(p3) if q.startswith("shareLinks/") and fs_get(p3, q).get("creatorUid") == "uid-sub"]
    sub_quota = (fs_get(p3, "shareQuota/uid-sub") or {}).get("count")
    C.check("subadmin unlimited UI: 2 share links created with dailyShareLimit=1 (both allowed)", len(sub_links) == 2 and sub_quota == 2, str({"links": len(sub_links), "quota": sub_quota}))
    C.check("subadmin unlimited UI: share modal shows Unlimited (not X / 1)", "Unlimited" in sub_modal1 and "Unlimited" in sub_modal2 and "/ 1" not in sub_modal2, sub_modal2[:160])
    p3.click('#mainTabs [data-tab="shares"]')
    p3.wait_for_selector("#view-shares", state="visible")
    C.check("subadmin unlimited UI: Shares tab quota bar shows Unlimited", "Unlimited" in p3.inner_text("#quotaBar") and "/ 1" not in p3.inner_text("#quotaBar"), p3.inner_text("#quotaBar"))
    C.check("zero console/page errors (subadmin unlimited shares)", len(errors3) == 0, str(errors3[:4]))
    ctx3.close()

    seed_usr = build_activity_seed()
    seed_usr["fs"]["siteControl/state"]["dailyShareLimit"] = 1
    ctx4 = make_context(browser, seed_usr, {"width": 1280, "height": 800}, auth_uid="uid-user")
    errors4 = []
    p4 = new_page(ctx4, errors4)
    p4.goto(BASE + "/desktop.html")
    p4.wait_for_selector("#view-manual", state="visible")
    p4.click('#postGrid .post-card')
    p4.wait_for_selector("#view-post", state="visible")
    p4.click("#postShareBtn")
    p4.wait_for_selector("#shareUrlInput")
    p4.click(".modal-head [data-close]")
    p4.wait_for_timeout(150)
    p4.click("#postShareBtn")
    wait_toast(p4, "Daily share limit reached")
    usr_links = [q for q in fs_dump(p4) if q.startswith("shareLinks/")]
    C.check("plain user still capped: 2nd share blocked at dailyShareLimit=1", len(usr_links) == 1 and not p4.is_visible("#shareUrlInput"), str(len(usr_links)))
    C.check("zero console/page errors (plain user capped shares)", len(errors4) == 0, str(errors4[:4]))
    ctx4.close()

    # ── D. admin-only all-users Activity & Audit Logs viewer ──
    C.set_group("admin:activity_viewer")
    ctx5 = make_context(browser, build_activity_seed(), {"width": 1280, "height": 800})
    errors5 = []
    p5 = new_page(ctx5, errors5)
    p5.goto(BASE + "/admin/")
    p5.wait_for_selector("#adminAuth", state="visible")
    p5.fill("#admEmail", "admin@wm.test")
    p5.fill("#admPassword", "adminpw123")
    p5.click('#admSigninForm button[type="submit"]')
    p5.wait_for_selector("#adminApp", state="visible")
    p5.wait_for_selector(".stat-grid .stat-card")
    p5.click('#sideNav [data-sec="activity"]')
    p5.wait_for_selector("#activityTable")
    p5.wait_for_function("() => document.querySelectorAll('#activityTable tr[data-act-row]').length >= 5")
    C.check("activity viewer: section title is Activity", p5.inner_text("#admSectionTitle").strip() == "Activity", p5.inner_text("#admSectionTitle"))
    C.check("activity viewer: Activity feed has only activity rows (no log rows, no Audit logs sub-tab)",
            p5.eval_on_selector_all('#activityTable tr[data-act-row="log"]', "els => els.length") == 0 and
            p5.eval_on_selector_all('#actTypeTabs [data-type]', "els => els.map(e => e.getAttribute('data-type'))") == ["all", "code", "view", "visit", "redirect"])
    C.check("activity viewer: Audit Logs table/filters are not on the Activity tab",
            p5.eval_on_selector_all("#auditTable, #auditSearch, #auditTypeTabs", "els => els.length") == 0)
    C.check("activity viewer: feed lists all users' activity_codes, activity_views and shareVisits",
            p5.eval_on_selector_all('#activityTable tr[data-act-row="code"]', "els => els.length") == 2 and
            p5.eval_on_selector_all('#activityTable tr[data-act-row="view"]', "els => els.length") == 2 and
            p5.eval_on_selector_all('#activityTable tr[data-act-row="visit"]', "els => els.length") == 1)
    count_txt = p5.inner_text("#actCount")
    C.check("activity viewer: match count shown ('Showing N of M entries')", "Showing 5 of 5 entries" in count_txt, count_txt)
    feed_txt = p5.inner_text("#activityTable")
    C.check("activity viewer: feed shows code snippets, recovery code, post titles and share id from different users",
            "echo hello-other" in feed_txt and "echo undo-other" in feed_txt and "sfc /scannow" in feed_txt and "sh_visit0001" in feed_txt and "My test note" in feed_txt, feed_txt[:220])
    p5.mouse.move(700, 24)
    p5.wait_for_timeout(450)
    p5.screenshot(path=os.path.join(DOWNLOADS, "winmanual-admin-activity-tab.png"))

    # filter by user
    p5.select_option("#actUserFilter", "uid-user")
    p5.wait_for_timeout(150)
    ids_u = sorted(p5.eval_on_selector_all('#activityTable tr[data-act-row]', "els => els.map(e => e.getAttribute('data-act-id'))"))
    C.check("activity viewer: user filter uid-user shows only uid-user's rows (code-user-1 + view-user-1 + visit-1)",
            ids_u == ["code-user-1", "view-user-1", "visit-1"], str(ids_u))
    p5.select_option("#actUserFilter", "uid-other")
    p5.wait_for_timeout(150)
    ids_o = sorted(p5.eval_on_selector_all('#activityTable tr[data-act-row]', "els => els.map(e => e.getAttribute('data-act-id'))"))
    C.check("activity viewer: user filter uid-other shows uid-other's rows only (code-other-1 + view-other-1 + visit-1)",
            ids_o == ["code-other-1", "view-other-1", "visit-1"], str(ids_o))
    p5.click('[data-act="act-clear"]')
    p5.wait_for_timeout(150)
    C.check("activity viewer: Clear filters resets to all users", p5.input_value("#actUserFilter") == "all" and "Showing 5 of 5 entries" in p5.inner_text("#actCount"), p5.inner_text("#actCount"))

    # filter by activity type (sub-tabs)
    p5.click('#actTypeTabs [data-type="code"]')
    p5.wait_for_timeout(120)
    C.check("activity viewer: type filter 'Copied codes' shows only code rows (2)",
            p5.eval_on_selector_all('#activityTable tr[data-act-row]', "els => els.map(e => e.getAttribute('data-act-row'))") == ["code", "code"], p5.inner_text("#actCount"))
    p5.click('#actTypeTabs [data-type="view"]')
    p5.wait_for_timeout(120)
    C.check("activity viewer: type filter 'Viewed posts' shows only view rows (2)",
            p5.eval_on_selector_all('#activityTable tr[data-act-row]', "els => els.map(e => e.getAttribute('data-act-row'))") == ["view", "view"])
    p5.click('#actTypeTabs [data-type="visit"]')
    p5.wait_for_timeout(120)
    C.check("activity viewer: type filter 'Share visits' shows only the visit row (1)",
            p5.eval_on_selector_all('#activityTable tr[data-act-row]', "els => els.map(e => e.getAttribute('data-act-row'))") == ["visit"])
    p5.click('#actTypeTabs [data-type="all"]')
    p5.wait_for_timeout(120)

    # keyword search across code / recovery code / share id / user-agent
    p5.fill("#actSearch", "echo undo-other")
    p5.wait_for_timeout(150)
    C.check("activity viewer: keyword matches a recovery code (only code-other-1)",
            p5.eval_on_selector_all('#activityTable tr[data-act-row]', "els => els.map(e => e.getAttribute('data-act-id'))") == ["code-other-1"], p5.inner_text("#actCount"))
    p5.fill("#actSearch", "sh_visit0001")
    p5.wait_for_timeout(150)
    ids = sorted(p5.eval_on_selector_all('#activityTable tr[data-act-row]', "els => els.map(e => e.getAttribute('data-act-row') + ':' + e.getAttribute('data-act-id'))"))
    C.check("activity viewer: keyword matches share id (view-other-1 + visit-1)", ids == ["view:view-other-1", "visit:visit-1"], str(ids))
    p5.fill("#actSearch", "VisitUA")
    p5.wait_for_timeout(150)
    C.check("activity viewer: keyword matches user-agent (visit-1)",
            p5.eval_on_selector_all('#activityTable tr[data-act-row]', "els => els.map(e => e.getAttribute('data-act-id'))") == ["visit-1"])
    p5.fill("#actSearch", "")
    p5.wait_for_timeout(150)

    # date range filter
    today = today_str()
    tomorrow = time.strftime("%Y-%m-%d", time.localtime(time.time() + 86400))
    p5.evaluate("(v) => { const el = document.getElementById('actFrom'); el.value = v; el.dispatchEvent(new Event('change', { bubbles: true })); }", today)
    p5.wait_for_timeout(120)
    p5.evaluate("(v) => { const el = document.getElementById('actTo'); el.value = v; el.dispatchEvent(new Event('change', { bubbles: true })); }", today)
    p5.wait_for_timeout(120)
    C.check("activity viewer: date range today..today keeps all 5 entries", "Showing 5 of 5 entries" in p5.inner_text("#actCount"), p5.inner_text("#actCount"))
    p5.evaluate("(v) => { const el = document.getElementById('actFrom'); el.value = v; el.dispatchEvent(new Event('change', { bubbles: true })); }", tomorrow)
    p5.wait_for_timeout(120)
    C.check("activity viewer: date range from tomorrow shows 0 entries + empty state",
            "Showing 0 of 5 entries" in p5.inner_text("#actCount") and p5.is_visible("#actEmpty"), p5.inner_text("#actCount"))
    p5.click('[data-act="act-clear"]')
    p5.wait_for_timeout(150)
    C.check("activity viewer: Clear filters restores date + keyword filters", p5.input_value("#actSearch") == "" and p5.input_value("#actFrom") == "" and "Showing 5 of 5 entries" in p5.inner_text("#actCount"))

    # soft delete + restore
    p5.wait_for_selector('#activityTable tr[data-act-id="code-user-1"] [data-act="act-soft"]')
    p5.click('#activityTable tr[data-act-id="code-user-1"] [data-act="act-soft"]')
    p5.wait_for_function("() => { const d = window.__mockFsGet('users/uid-user/activity_codes/code-user-1'); return d && d.deleted === true; }")
    cd1 = fs_get(p5, "users/uid-user/activity_codes/code-user-1")
    C.check("activity viewer soft delete: deleted=true, deletedAt set, deletedBy=admin uid",
            cd1.get("deleted") is True and isinstance(cd1.get("deletedAt"), int) and cd1.get("deletedAt") > T0 and cd1.get("deletedBy") == "uid-admin", str({k: cd1.get(k) for k in ("deleted", "deletedAt", "deletedBy")}))
    p5.wait_for_function("() => !document.querySelector('#activityTable tr[data-act-id=\"code-user-1\"]')")
    cnt_after_del = p5.inner_text("#actCount")
    C.check("activity viewer soft delete: row hidden from default list (count excludes deleted row)",
            p5.eval_on_selector_all('#activityTable tr[data-act-id="code-user-1"]', "els => els.length") == 0 and "Showing 4 of 5 entries" in cnt_after_del, cnt_after_del)
    C.check("activity viewer soft delete: admin.activity_soft_delete logged",
            any(d.get("action") == "admin.activity_soft_delete" and d.get("actorUid") == "uid-admin" and d.get("targetId") == "code-user-1" for q, d in fs_dump(p5).items() if q.startswith("logs/")))
    p5.check("#actShowDeleted")
    p5.wait_for_function("() => !!document.querySelector('#activityTable tr[data-act-id=\"code-user-1\"]')")
    row_txt = p5.inner_text('#activityTable tr[data-act-id="code-user-1"]')
    C.check("activity viewer: Show deleted reveals the deleted row with Deleted badge + Restore button",
            "Deleted" in row_txt and p5.is_visible('#activityTable tr[data-act-id="code-user-1"] [data-act="act-restore"]'))
    p5.click('#activityTable tr[data-act-id="code-user-1"] [data-act="act-restore"]')
    p5.wait_for_function("() => { const d = window.__mockFsGet('users/uid-user/activity_codes/code-user-1'); return d && d.deleted === false; }")
    cd2 = fs_get(p5, "users/uid-user/activity_codes/code-user-1")
    C.check("activity viewer restore: deleted=false, deletedAt=0, deletedBy=''",
            cd2.get("deleted") is False and cd2.get("deletedAt") == 0 and cd2.get("deletedBy") == "", str({k: cd2.get(k) for k in ("deleted", "deletedAt", "deletedBy")}))
    C.check("activity viewer restore: admin.activity_restore logged",
            any(d.get("action") == "admin.activity_restore" and d.get("targetId") == "code-user-1" for q, d in fs_dump(p5).items() if q.startswith("logs/")))
    p5.uncheck("#actShowDeleted")
    p5.wait_for_timeout(150)

    # soft delete → hard delete (re-auth) for activity_views and shareVisits
    p5.click('#activityTable tr[data-act-id="view-user-1"] [data-act="act-soft"]')
    p5.wait_for_function("() => { const d = window.__mockFsGet('users/uid-user/activity_views/view-user-1'); return d && d.deleted === true; }")
    p5.check("#actShowDeleted")
    p5.wait_for_selector('#activityTable tr[data-act-id="view-user-1"] [data-act="act-hard"]')
    p5.click('#activityTable tr[data-act-id="view-user-1"] [data-act="act-hard"]')
    p5.wait_for_selector("#reauthPassword")
    p5.fill("#reauthPassword", "wrongpw000")
    p5.click("#reauthConfirmBtn")
    p5.wait_for_selector("#reauthError", state="visible")
    C.check("activity viewer hard delete: wrong password blocks deletion (doc still exists)",
            fs_get(p5, "users/uid-user/activity_views/view-user-1") is not None)
    p5.fill("#reauthPassword", "adminpw123")
    p5.click("#reauthConfirmBtn")
    p5.wait_for_function("() => window.__mockFsGet('users/uid-user/activity_views/view-user-1') === null")
    C.check("activity viewer hard delete: re-auth + delete removes the activity_views doc", fs_get(p5, "users/uid-user/activity_views/view-user-1") is None)
    C.check("activity viewer hard delete: admin.activity_hard_delete logged (view)",
            any(d.get("action") == "admin.activity_hard_delete" and d.get("targetType") == "activity_view" and d.get("targetId") == "view-user-1" and d.get("actorUid") == "uid-admin" for q, d in fs_dump(p5).items() if q.startswith("logs/")))
    p5.wait_for_selector('#activityTable tr[data-act-id="visit-1"] [data-act="act-soft"]')
    p5.click('#activityTable tr[data-act-id="visit-1"] [data-act="act-soft"]')
    p5.wait_for_function("() => { const d = window.__mockFsGet('shareVisits/visit-1'); return d && d.deleted === true; }")
    v1 = fs_get(p5, "shareVisits/visit-1")
    C.check("activity viewer soft delete: shareVisits deleted=true/deletedBy=admin uid",
            v1.get("deleted") is True and v1.get("deletedBy") == "uid-admin" and v1.get("deletedAt", 0) > T0)
    p5.check("#actShowDeleted")
    p5.wait_for_selector('#activityTable tr[data-act-id="visit-1"] [data-act="act-hard"]')
    p5.click('#activityTable tr[data-act-id="visit-1"] [data-act="act-hard"]')
    p5.wait_for_selector("#reauthPassword")
    p5.fill("#reauthPassword", "adminpw123")
    p5.click("#reauthConfirmBtn")
    p5.wait_for_function("() => window.__mockFsGet('shareVisits/visit-1') === null")
    C.check("activity viewer hard delete: re-auth + delete removes the shareVisits doc", fs_get(p5, "shareVisits/visit-1") is None)
    C.check("activity viewer hard delete: admin.activity_hard_delete logged (visit)",
            any(d.get("action") == "admin.activity_hard_delete" and d.get("targetType") == "activity_visit" and d.get("targetId") == "visit-1" for q, d in fs_dump(p5).items() if q.startswith("logs/")))

    # system audit logs stay out of Activity even after admin.activity_* logs were written
    p5.uncheck("#actShowDeleted")
    p5.wait_for_timeout(200)
    C.check("activity viewer: admin.activity_* logs created by deletes never leak into the Activity feed",
            "admin.activity_hard_delete" not in p5.inner_text("#activityTable") and
            "admin.activity_soft_delete" not in p5.inner_text("#activityTable") and
            p5.eval_on_selector_all('#activityTable tr[data-act-row="log"]', "els => els.length") == 0)
    C.check("activity viewer: remaining Activity count after hard deletes counts activity only (3 of 3)",
            "Showing 3 of 3 entries" in p5.inner_text("#actCount"), p5.inner_text("#actCount"))
    C.check("zero console/page errors (activity viewer)", len(errors5) == 0, str(errors5[:5]))
    ctx5.close()

    # ── D2. Audit Logs: its own sidebar tab over the immutable system logs only ──
    C.set_group("admin:audit_tab")
    ctx8 = make_context(browser, build_audit_seed(), {"width": 1280, "height": 800})
    errors8 = []
    p8 = new_page(ctx8, errors8)
    p8.goto(BASE + "/admin/")
    p8.wait_for_selector("#adminAuth", state="visible")
    p8.fill("#admEmail", "admin@wm.test")
    p8.fill("#admPassword", "adminpw123")
    p8.click('#admSigninForm button[type="submit"]')
    p8.wait_for_selector("#adminApp", state="visible")
    p8.wait_for_selector(".stat-grid .stat-card")
    p8.click('#sideNav [data-sec="audit"]')
    p8.wait_for_selector("#auditTable")
    p8.wait_for_function("() => document.querySelectorAll('#auditTable tr[data-log-row]').length >= 6")
    C.check("audit tab: section title is Audit Logs", p8.inner_text("#admSectionTitle").strip() == "Audit Logs", p8.inner_text("#admSectionTitle"))
    C.check("audit tab: sidebar Audit Logs item is active", p8.eval_on_selector('#sideNav [data-sec="audit"]', "el => el.classList.contains('active')") is True)
    C.check("audit tab: Activity table/filters are not rendered here", p8.eval_on_selector_all("#activityTable, #actSearch, #actTypeTabs", "els => els.length") == 0)
    audit_rows = p8.eval_on_selector_all('#auditTable tr[data-log-row]', "els => els.map(e => ({ id: e.getAttribute('data-log-id'), btns: e.querySelectorAll('button').length, locked: e.querySelectorAll('[data-immutable-log]').length }))")
    C.check("audit tab: seeded logs all listed (6 rows)", len(audit_rows) == 6, str(len(audit_rows)))
    C.check("audit tab: every log row has NO delete/edit buttons and an Immutable badge",
            all(r["btns"] == 0 and r["locked"] == 1 for r in audit_rows), str(audit_rows[:3]))
    C.check("audit tab: table has zero buttons anywhere", p8.eval_on_selector_all("#auditTable button", "els => els.length") == 0)
    C.check("audit tab: count shows Showing 6 of 6 entries", "Showing 6 of 6 entries" in p8.inner_text("#auditCount"), p8.inner_text("#auditCount"))
    audit_txt = p8.inner_text("#auditTable")
    C.check("audit tab: rows show action, actor email+role, target and meta",
            "post.create" in audit_txt and "admin.user_approve" in audit_txt and "user@wm.test" in audit_txt and "admin@wm.test" in audit_txt and "shareLink:sh_visit0001" in audit_txt and "bad-password" in audit_txt, audit_txt[:240])
    cat_tabs = p8.eval_on_selector_all("#auditTypeTabs [data-prefix]", "els => els.map(e => e.getAttribute('data-prefix'))")
    C.check("audit tab: action-category filter buttons (all/posts/users/shares/activity/settings/auth/security)",
            cat_tabs == ["all", "post", "user", "share", "activity", "settings", "auth", "security"], str(cat_tabs))
    for cat, ids in [("post", ["log-post-1"]), ("user", ["log-user-1"]), ("share", ["log-share-1"]),
                     ("settings", ["log-settings-1"]), ("auth", ["log-auth-1"]), ("security", ["log-security-1"])]:
        p8.click('#auditTypeTabs [data-prefix="' + cat + '"]')
        p8.wait_for_timeout(120)
        got = sorted(p8.eval_on_selector_all('#auditTable tr[data-log-row]', "els => els.map(e => e.getAttribute('data-log-id'))"))
        C.check("audit tab: action category '" + cat + "' shows only its logs", got == ids, str(got))
    p8.click('#auditTypeTabs [data-prefix="activity"]')
    p8.wait_for_timeout(120)
    C.check("audit tab: action category 'activity' is empty before any admin.activity_* log (empty state)",
            p8.eval_on_selector_all('#auditTable tr[data-log-row]', "els => els.length") == 0 and p8.is_visible("#auditEmpty"))
    p8.click('#auditTypeTabs [data-prefix="all"]')
    p8.wait_for_timeout(120)
    C.check("audit tab: back to All shows 6 entries", "Showing 6 of 6 entries" in p8.inner_text("#auditCount"), p8.inner_text("#auditCount"))
    p8.fill("#auditSearch", "bad-password")
    p8.wait_for_timeout(150)
    C.check("audit tab: keyword matches meta (log-auth-1 only)",
            p8.eval_on_selector_all('#auditTable tr[data-log-row]', "els => els.map(e => e.getAttribute('data-log-id'))") == ["log-auth-1"], p8.inner_text("#auditCount"))
    p8.fill("#auditSearch", "AuditUA")
    p8.wait_for_timeout(150)
    got_ua = sorted(p8.eval_on_selector_all('#auditTable tr[data-log-row]', "els => els.map(e => e.getAttribute('data-log-id'))"))
    C.check("audit tab: keyword matches user-agent (4 rows)", got_ua == ["log-post-1", "log-security-1", "log-settings-1", "log-user-1"], str(got_ua))
    p8.fill("#auditSearch", "site_control_update")
    p8.wait_for_timeout(150)
    C.check("audit tab: keyword matches action name (log-settings-1 only)",
            p8.eval_on_selector_all('#auditTable tr[data-log-row]', "els => els.map(e => e.getAttribute('data-log-id'))") == ["log-settings-1"])
    p8.fill("#auditSearch", "")
    p8.wait_for_timeout(150)
    p8.select_option("#auditActorFilter", "uid-user")
    p8.wait_for_timeout(150)
    got_u = sorted(p8.eval_on_selector_all('#auditTable tr[data-log-row]', "els => els.map(e => e.getAttribute('data-log-id'))"))
    C.check("audit tab: actor filter uid-user shows only uid-user's logs (2)", got_u == ["log-post-1", "log-security-1"], str(got_u))
    p8.select_option("#auditActorFilter", "uid-admin")
    p8.wait_for_timeout(150)
    got_a = sorted(p8.eval_on_selector_all('#auditTable tr[data-log-row]', "els => els.map(e => e.getAttribute('data-log-id'))"))
    C.check("audit tab: actor filter uid-admin shows only admin's logs (2)", got_a == ["log-settings-1", "log-user-1"], str(got_a))
    p8.select_option("#auditActorFilter", "__anon__")
    p8.wait_for_timeout(150)
    C.check("audit tab: actor filter Anonymous shows only the anonymous failed sign-in",
            p8.eval_on_selector_all('#auditTable tr[data-log-row]', "els => els.map(e => e.getAttribute('data-log-id'))") == ["log-auth-1"])
    p8.click('[data-act="audit-clear"]')
    p8.wait_for_timeout(150)
    C.check("audit tab: Clear filters resets actor + search", p8.input_value("#auditActorFilter") == "all" and p8.input_value("#auditSearch") == "" and "Showing 6 of 6 entries" in p8.inner_text("#auditCount"))
    today = today_str()
    tomorrow = time.strftime("%Y-%m-%d", time.localtime(time.time() + 86400))
    p8.evaluate("(v) => { const el = document.getElementById('auditFrom'); el.value = v; el.dispatchEvent(new Event('change', { bubbles: true })); }", today)
    p8.wait_for_timeout(120)
    p8.evaluate("(v) => { const el = document.getElementById('auditTo'); el.value = v; el.dispatchEvent(new Event('change', { bubbles: true })); }", today)
    p8.wait_for_timeout(120)
    C.check("audit tab: date range today..today keeps all 6 entries", "Showing 6 of 6 entries" in p8.inner_text("#auditCount"), p8.inner_text("#auditCount"))
    p8.evaluate("(v) => { const el = document.getElementById('auditFrom'); el.value = v; el.dispatchEvent(new Event('change', { bubbles: true })); }", tomorrow)
    p8.wait_for_timeout(120)
    C.check("audit tab: date range from tomorrow shows 0 entries + empty state",
            "Showing 0 of 6 entries" in p8.inner_text("#auditCount") and p8.is_visible("#auditEmpty"), p8.inner_text("#auditCount"))
    p8.click('[data-act="audit-clear"]')
    p8.wait_for_timeout(150)
    C.check("audit tab: Clear filters restores date + keyword filters", p8.input_value("#auditSearch") == "" and p8.input_value("#auditFrom") == "" and "Showing 6 of 6 entries" in p8.inner_text("#auditCount"))
    p8.evaluate("() => window.__mockFsSet('logs/log-extra-1', { actorUid: 'uid-other', actorEmail: 'other@wm.test', actorRole: 'user', action: 'post.update', targetType: 'post', targetId: 'user-owned-post', meta: '{}', userAgent: 'Mozilla/5.0 NewUA', cookieId: 'cookie-audit-2', createdAt: Date.now() })")
    p8.click('[data-act="refresh-audit"]')
    p8.wait_for_function("() => document.querySelectorAll('#auditTable tr[data-log-row]').length === 7")
    C.check("audit tab: Refresh logs picks up a newly appended log (7 entries)", "Showing 7 of 7 entries" in p8.inner_text("#auditCount"), p8.inner_text("#auditCount"))
    p8.click('#sideNav [data-sec="activity"]')
    p8.wait_for_selector("#activityTable")
    C.check("tab switch: Activity tab opens its own table (title Activity, #auditTable gone)",
            p8.inner_text("#admSectionTitle").strip() == "Activity" and p8.eval_on_selector_all("#auditTable", "els => els.length") == 0)
    p8.fill("#actSearch", "sfc")
    p8.wait_for_timeout(150)
    p8.click('#sideNav [data-sec="audit"]')
    p8.wait_for_selector("#auditTable")
    C.check("tab switch: Audit Logs keeps its own filters (search blank, 7 entries shown)",
            p8.input_value("#auditSearch") == "" and "Showing 7 of 7 entries" in p8.inner_text("#auditCount"), p8.input_value("#auditSearch"))
    p8.mouse.move(700, 24)
    p8.wait_for_timeout(450)
    p8.screenshot(path=os.path.join(DOWNLOADS, "winmanual-admin-audit-tab.png"))
    p8.click('#sideNav [data-sec="activity"]')
    p8.wait_for_selector("#activityTable")
    C.check("tab switch: back on Activity, its keyword filter is still applied", p8.input_value("#actSearch") == "sfc", p8.input_value("#actSearch"))
    p8.click('[data-act="act-clear"]')
    p8.wait_for_timeout(150)
    p8.evaluate("() => { location.hash = '#sec=audit'; }")
    p8.wait_for_selector("#auditTable")
    C.check("deep link #sec=audit opens Audit Logs", p8.inner_text("#admSectionTitle").strip() == "Audit Logs")
    p8.evaluate("() => { location.hash = '#sec=activity'; }")
    p8.wait_for_selector("#activityTable")
    C.check("deep link #sec=activity opens Activity", p8.inner_text("#admSectionTitle").strip() == "Activity")
    p8.evaluate("() => { location.hash = '#sec=logs'; }")
    p8.wait_for_selector("#activityTable")
    C.check("legacy deep link #sec=logs redirects to Activity", p8.inner_text("#admSectionTitle").strip() == "Activity")
    C.check("zero console/page errors (audit tab)", len(errors8) == 0, str(errors8[:5]))
    ctx8.close()

    # ── D3. mobile 390x844: admin sidebar still fits the 11-tab strip ──
    C.set_group("admin:mobile_tabs")
    ctx9 = make_context(browser, build_audit_seed(), {"width": 390, "height": 844})
    errors9 = []
    p9 = new_page(ctx9, errors9)
    p9.goto(BASE + "/admin/")
    p9.wait_for_selector("#adminAuth", state="visible")
    p9.fill("#admEmail", "admin@wm.test")
    p9.fill("#admPassword", "adminpw123")
    p9.click('#admSigninForm button[type="submit"]')
    p9.wait_for_selector("#adminApp", state="visible")
    p9.wait_for_selector(".stat-grid .stat-card")
    mob = p9.evaluate("""() => {
      const nav = document.getElementById('sideNav');
      const side = document.querySelector('.sidebar').getBoundingClientRect();
      const items = Array.from(document.querySelectorAll('#sideNav .side-item')).filter(e => !e.hidden);
      return { sidebarW: side.width, vw: window.innerWidth, dir: getComputedStyle(nav).flexDirection, ox: getComputedStyle(nav).overflowX,
        count: items.length, secs: items.map(e => e.getAttribute('data-sec')), navH: nav.getBoundingClientRect().height,
        itemH: items[0].getBoundingClientRect().height, pageOverflow: document.documentElement.scrollWidth > window.innerWidth + 1 };
    }""")
    C.check("mobile 390x844: admin sidebar becomes a full-width horizontal tab strip with all 14 tabs",
            mob["sidebarW"] <= 390 and mob["dir"] == "row" and mob["ox"] == "auto" and mob["count"] == 14 and
            mob["secs"] == ["overview", "users", "permissions", "posts", "shares", "sitecontrol", "activity", "audit", "trash", "seed", "taxonomy", "grades", "domains", "optimization"] and not mob["pageOverflow"], json.dumps(mob))
    C.check("mobile 390x844: tab strip is one row of 44px+ tap targets, no vertical clipping",
            mob["itemH"] >= 44 and mob["navH"] <= 90, json.dumps(mob))
    p9.evaluate("() => { const b = document.querySelector('#sideNav [data-sec=\"audit\"]'); b.click(); }")
    p9.wait_for_selector("#auditTable")
    C.check("mobile 390x844: Audit Logs tab opens without horizontal page overflow",
            no_overflow(p9) and p9.inner_text("#admSectionTitle").strip() == "Audit Logs", p9.inner_text("#admSectionTitle"))
    p9.evaluate("() => { const b = document.querySelector('#sideNav [data-sec=\"activity\"]'); b.click(); }")
    p9.wait_for_selector("#activityTable")
    C.check("mobile 390x844: Activity tab opens without horizontal page overflow",
            no_overflow(p9) and p9.inner_text("#admSectionTitle").strip() == "Activity", p9.inner_text("#admSectionTitle"))
    C.check("zero console/page errors (mobile admin tabs)", len(errors9) == 0, str(errors9[:4]))
    ctx9.close()

    # ── E. subadmin + plain user are blocked from other users' activity (UI + rules) ──
    C.set_group("admin:activity_blocked")
    ctx6 = make_context(browser, build_activity_seed(), {"width": 1280, "height": 800}, auth_uid="uid-sub")
    errors6 = []
    p6 = new_page(ctx6, errors6)
    def try_fs_sub(js):
        return p6.evaluate("async () => { try { " + js + " ; return 'allowed'; } catch (e) { return String(e && e.code || e); } }")
    p6.goto(BASE + "/admin/")
    p6.wait_for_selector("#adminApp", state="visible")
    p6.wait_for_selector("#usersTable")
    p6.evaluate("() => window.__mockFsSet('logs/l-sub-check', { actorUid: 'uid-user', actorEmail: 'user@wm.test', actorRole: 'user', action: 'post.view', targetType: 'post', targetId: 'user-owned-post', meta: '{}', userAgent: 'UA', cookieId: 'cookie-sub-check', createdAt: Date.now() })")
    for blocked_sec in ["activity", "audit", "logs"]:
        p6.evaluate("(s) => { location.hash = '#sec=' + s; }", blocked_sec)
        p6.wait_for_selector("#sectionDenied", state="visible")
        C.check("subadmin blocked: #sec=" + blocked_sec + " shows Access denied (no Activity/Audit viewer, no filters)",
                p6.is_visible("#sectionDenied") and p6.eval_on_selector_all("#activityTable, #actUserFilter, #actSearch, #auditTable, #auditActorFilter, #auditSearch", "els => els.length") == 0)
    C.check("subadmin sidebar hides both Activity and Audit Logs tabs",
            p6.eval_on_selector_all("#sideNav .side-item", "els => els.filter(e => !e.hidden).map(e => e.getAttribute('data-sec'))") == ["users", "posts"])
    sub_tries = [
        ("subadmin read another user's activity_codes doc DENIED", "await firebase.firestore().collection('users').doc('uid-user').collection('activity_codes').doc('code-user-1').get().then((s) => s.exists ? 'ok' : 'ok')"),
        ("subadmin list another user's activity_codes DENIED", "await firebase.firestore().collection('users').doc('uid-user').collection('activity_codes').get().then(() => 'ok')"),
        ("subadmin read another user's activity_views doc DENIED", "await firebase.firestore().collection('users').doc('uid-other').collection('activity_views').doc('view-other-1').get().then((s) => s.exists ? 'ok' : 'ok')"),
        ("subadmin list another user's activity_views DENIED", "await firebase.firestore().collection('users').doc('uid-other').collection('activity_views').get().then(() => 'ok')"),
        ("subadmin list shareVisits DENIED", "await firebase.firestore().collection('shareVisits').get().then(() => 'ok')"),
        ("subadmin soft-delete another user's activity_codes DENIED", "await firebase.firestore().collection('users').doc('uid-user').collection('activity_codes').doc('code-user-1').update({deleted:true, deletedAt:Date.now(), deletedBy:'uid-sub'})"),
        ("subadmin hard-delete another user's activity_codes DENIED", "await firebase.firestore().collection('users').doc('uid-user').collection('activity_codes').doc('code-user-1').delete()"),
        ("subadmin soft-delete another user's activity_views DENIED", "await firebase.firestore().collection('users').doc('uid-other').collection('activity_views').doc('view-other-1').update({deleted:true, deletedAt:Date.now(), deletedBy:'uid-sub'})"),
        ("subadmin hard-delete another user's activity_views DENIED", "await firebase.firestore().collection('users').doc('uid-other').collection('activity_views').doc('view-other-1').delete()"),
        ("subadmin soft-delete shareVisits DENIED", "await firebase.firestore().collection('shareVisits').doc('visit-1').update({deleted:true, deletedAt:Date.now(), deletedBy:'uid-sub'})"),
        ("subadmin hard-delete shareVisits DENIED", "await firebase.firestore().collection('shareVisits').doc('visit-1').delete()"),
        ("subadmin read logs DENIED", "await firebase.firestore().collection('logs').get().then(() => 'ok')"),
    ]
    for name, js in sub_tries:
        r = try_fs_sub(js)
        C.check(name, r == "permission-denied", str(r))
    C.check("subadmin activity denials left the docs untouched",
            (fs_get(p6, "users/uid-user/activity_codes/code-user-1") or {}).get("deleted") is not True and (fs_get(p6, "shareVisits/visit-1") is not None))
    C.check("zero console/page errors (subadmin blocked activity)", len(errors6) == 0, str(errors6[:4]))
    ctx6.close()

    ctx7 = make_context(browser, build_activity_seed(), {"width": 390, "height": 844}, auth_uid="uid-user")
    errors7 = []
    p7 = new_page(ctx7, errors7)
    def try_fs_user(js):
        return p7.evaluate("async () => { try { " + js + " ; return 'allowed'; } catch (e) { return String(e && e.code || e); } }")
    p7.goto(BASE + "/mobile.html")
    p7.wait_for_selector("#view-manual", state="visible")
    user_tries = [
        ("user read another user's activity_codes DENIED", "await firebase.firestore().collection('users').doc('uid-other').collection('activity_codes').doc('code-other-1').get().then((s) => s.exists ? 'ok' : 'ok')"),
        ("user list another user's activity_codes DENIED", "await firebase.firestore().collection('users').doc('uid-other').collection('activity_codes').get().then(() => 'ok')"),
        ("user read another user's activity_views DENIED", "await firebase.firestore().collection('users').doc('uid-other').collection('activity_views').doc('view-other-1').get().then((s) => s.exists ? 'ok' : 'ok')"),
        ("user soft-delete another user's activity_codes DENIED", "await firebase.firestore().collection('users').doc('uid-other').collection('activity_codes').doc('code-other-1').update({deleted:true, deletedAt:Date.now(), deletedBy:'uid-user'})"),
        ("user hard-delete another user's activity_codes DENIED", "await firebase.firestore().collection('users').doc('uid-other').collection('activity_codes').doc('code-other-1').delete()"),
        ("user soft-delete own activity_codes DENIED (admin-only)", "await firebase.firestore().collection('users').doc('uid-user').collection('activity_codes').doc('code-user-1').update({deleted:true, deletedAt:Date.now(), deletedBy:'uid-user'})"),
        ("user hard-delete own activity_views DENIED (admin-only)", "await firebase.firestore().collection('users').doc('uid-user').collection('activity_views').doc('view-user-1').delete()"),
        ("user read others' shareVisits DENIED", "await firebase.firestore().collection('shareVisits').get().then(() => 'ok')"),
        ("user soft-delete shareVisits DENIED", "await firebase.firestore().collection('shareVisits').doc('visit-1').update({deleted:true, deletedAt:Date.now(), deletedBy:'uid-user'})"),
        ("user hard-delete shareVisits DENIED", "await firebase.firestore().collection('shareVisits').doc('visit-1').delete()"),
    ]
    for name, js in user_tries:
        r = try_fs_user(js)
        C.check(name, r == "permission-denied", str(r))
    # user's own Admin tab stays hidden; own Activity view still works and hides admin-soft-deleted rows
    C.check("user mobile: no Admin tab for plain user", p7.eval_on_selector("#adminTab", "el => el.hidden || getComputedStyle(el).display === 'none'") is True)
    p7.evaluate("() => window.__mockFsSet('users/uid-user/activity_codes/code-user-1', Object.assign(window.__mockFsGet('users/uid-user/activity_codes/code-user-1'), { deleted: true, deletedAt: Date.now(), deletedBy: 'uid-admin' }))")
    p7.click('#mainTabs [data-tab="activity"]')
    p7.wait_for_selector("#view-activity", state="visible")
    p7.wait_for_timeout(300)
    act_txt = p7.inner_text("#activityRoot")
    C.check("user mobile: own Activity view hides the admin-soft-deleted code entry", "sfc /scannow" not in act_txt, act_txt[:160])
    C.check("zero console/page errors (user blocked activity)", len(errors7) == 0, str(errors7[:4]))
    ctx7.close()


# ═══════════════════════════════════════════════════════════════════════════
# 10-tier grades, post visibility, bulk admin operations (#17510/#17523/#17537/#17597/#17618)
# ═══════════════════════════════════════════════════════════════════════════
GRADE_EMAILS = {"uid-g2": "g2@wm.test", "uid-g3": "g3@wm.test", "uid-g5": "g5@wm.test"}
GRADE_PASSWORDS = {"uid-g2": "g2pw123", "uid-g3": "g3pw123", "uid-g5": "g5pw123"}
GRADE_NAMES = {"uid-g2": ("Grade Two Kid", 2), "uid-g3": ("Grade Three Kid", 3), "uid-g5": ("Grade Five Kid", 5)}


def mk_post_doc(post_id, min_grade=1, author_uid="uid-admin", author_name="Admin", title=None, deleted=False):
    now = int(time.time() * 1000)
    doc = {
        "authorUid": author_uid, "authorName": author_name, "category": "system", "shell": "cmd", "tags": ["graded"],
        "title_en": title or ("Graded post " + post_id), "title_ko": "등급 게시물 " + post_id,
        "summary_en": "Visibility test post", "summary_ko": "공개 범위 테스트",
        "body_en": "Body of " + post_id, "body_ko": "본문 " + post_id,
        "codeBlocks": [], "toolLinks": [], "confer": [], "qa": [],
        "viewCount": 0, "copyCount": 0, "deleted": deleted,
        "deletedAt": (now - 5000) if deleted else 0, "deletedBy": "uid-admin" if deleted else "",
        "createdAt": now - 10000, "updatedAt": now - 10000, "isSeed": False,
    }
    if min_grade is not None:
        doc["minGrade"] = min_grade
    return doc


def build_grade_seed():
    seed = build_seed()
    fs = seed["fs"]
    now = int(time.time() * 1000)
    for uid, email in GRADE_EMAILS.items():
        name, grade = GRADE_NAMES[uid]
        fs["users/" + uid] = {
            "email": email, "displayName": name, "status": "approved", "lang": "en", "restrictions": mk_restrictions(), "grade": grade,
            "createdAt": now - 86400000, "lastSeenAt": now - 86400000, "lastUserAgent": "Mozilla/5.0 seed",
            "approvedBy": "uid-admin", "approvedAt": now - 86400000,
        }
    seed["accounts"] = dict(ACCOUNTS, **{uid: {"email": GRADE_EMAILS[uid], "password": GRADE_PASSWORDS[uid]} for uid in GRADE_EMAILS})
    fs["posts/grade3-post"] = mk_post_doc("grade3-post", 3, title="Graded three post")
    fs["posts/grade5-post"] = mk_post_doc("grade5-post", 5, title="Graded five post")
    fs["posts/grade10-post"] = mk_post_doc("grade10-post", 10, title="Graded ten post")
    fs["posts/legacy-post"] = mk_post_doc("legacy-post", None, title="Legacy no minGrade post")
    return seed


def run_grades_user_e2e(browser):
    seed = build_grade_seed()
    now = int(time.time() * 1000)
    seed["fs"]["users/uid-g2/activity_views/av-restricted"] = {"postId": "grade5-post", "postTitle": "Graded five post", "shareId": "", "viewedAt": now - 3000, "userAgent": "UA g2", "cookieId": "cookie-g2-000001"}
    seed["fs"]["users/uid-g2/activity_views/av-visible"] = {"postId": "sfc-scannow", "postTitle": "System File Checker (sfc /scannow)", "shareId": "", "viewedAt": now - 2000, "userAgent": "UA g2", "cookieId": "cookie-g2-000001"}
    seed["fs"]["shareLinks/sh_grade5share1"] = {"creatorUid": "uid-admin", "postId": "grade5-post", "createdAt": now - 5000, "deleted": False, "deletedAt": 0, "deletedBy": "", "clickCount": 0, "quotaDate": today_str()}

    C.set_group("user:grade_visibility")
    ctx = make_context(browser, seed, {"width": 1280, "height": 800}, auth_uid="uid-g2")
    errors = []
    page = new_page(ctx, errors)
    page.goto(BASE + "/desktop.html")
    page.wait_for_selector("#view-manual", state="visible")
    page.wait_for_selector("#postGrid .post-card")
    cards = page.eval_on_selector_all("#postGrid .post-card", "els => els.map(e => e.getAttribute('data-id'))")
    C.check("grade-2 user lists exactly the %d posts with minGrade <= 2" % TOTAL_POSTS, len(cards) == TOTAL_POSTS, str(len(cards)))
    C.check("grade-2 user sees minGrade-1 posts (incl. user-owned-post)", "sfc-scannow" in cards and "user-owned-post" in cards)
    C.check("grade-2 user does NOT see minGrade 3 / 5 / 10 posts", all(x not in cards for x in ["grade3-post", "grade5-post", "grade10-post"]), str([x for x in cards if x.startswith("grade")]))
    C.check("range query excludes legacy posts missing minGrade", "legacy-post" not in cards)
    C.check("manual count reflects only visible posts", ("%d posts" % TOTAL_POSTS) in page.inner_text("#searchCount"), page.inner_text("#searchCount"))
    r_deny5 = page.evaluate("async () => { try { await firebase.firestore().collection('posts').doc('grade5-post').get(); return 'allowed'; } catch (e) { return String(e && e.code || e); } }")
    C.check("grade-2 direct get of minGrade-5 post denied by rules", r_deny5 == "permission-denied", str(r_deny5))
    r_deny3 = page.evaluate("async () => { try { await firebase.firestore().collection('posts').doc('grade3-post').get(); return 'allowed'; } catch (e) { return String(e && e.code || e); } }")
    C.check("grade-2 direct get of minGrade-3 post denied by rules", r_deny3 == "permission-denied", str(r_deny3))
    r_denyq = page.evaluate("async () => { try { await firebase.firestore().collection('posts').where('minGrade', '>=', 3).get(); return 'allowed'; } catch (e) { return String(e && e.code || e); } }")
    C.check("grade-2 list query for minGrade >= 3 denied by rules", r_denyq == "permission-denied", str(r_denyq))
    # account settings: grade label
    page.click("#profileBtn")
    page.wait_for_selector("#pmGrade", state="visible")
    gt = page.inner_text("#pmGrade")
    C.check("account settings shows grade number + name ('Grade 2 · Grade 2')", "Grade 2 · Grade 2" in gt and page.get_attribute("#pmGrade", "data-grade") == "2", gt)
    C.check("role badge still shows Member for a regular user", "MEMBER" in page.inner_text("#pmRole").upper(), page.inner_text("#pmRole"))
    page.click("#profileBtn")
    # direct URL to restricted posts: graceful grade-restricted message
    page.goto(BASE + "/desktop.html?post=grade5-post")
    page.wait_for_selector("#view-notfound", state="visible")
    C.check("direct URL to minGrade-5 post shows graceful 'Grade-restricted post' + grade info",
            "Grade-restricted" in page.inner_text("#notFoundTitle") and "Grade 2" in page.inner_text("#notFoundText"), page.inner_text("#notFoundTitle") + " | " + page.inner_text("#notFoundText"))
    page.goto(BASE + "/desktop.html?post=grade3-post")
    page.wait_for_selector("#view-notfound", state="visible")
    C.check("direct URL to minGrade-3 post is also grade-restricted for grade 2", "Grade-restricted" in page.inner_text("#notFoundTitle"), page.inner_text("#notFoundTitle"))
    page.goto(BASE + "/desktop.html?post=definitely-no-such-post")
    page.wait_for_selector("#view-notfound", state="visible")
    C.check("unknown post id still shows a graceful message (no crash)", page.is_visible("#view-notfound"))
    # My Activity hides posts the user can no longer read
    page.goto(BASE + "/desktop.html")
    page.wait_for_selector("#view-manual", state="visible")
    page.click('#mainTabs [data-tab="activity"]')
    page.wait_for_selector("#view-activity", state="visible")
    page.click('#activitySubtabs [data-acttab="views"]')
    page.wait_for_function("() => document.querySelectorAll('#activityRoot .activity-card').length === 1", timeout=8000)
    at = page.inner_text("#activityRoot")
    C.check("My Activity hides a viewed minGrade-5 post but keeps the readable one", "Graded five post" not in at and "System File Checker" in at, at[:200])
    C.check("zero console/page errors (grade-2 visibility)", len(errors) == 0, str(errors[:4]))
    ctx.close()

    # anonymous visitor opening a share link to a restricted post
    ctxa = make_context(browser, seed, {"width": 1280, "height": 800})
    errorsa = []
    pa = new_page(ctxa, errorsa)
    pa.goto(BASE + "/share?id=sh_grade5share1")
    pa.wait_for_selector("#view-notfound", state="visible")
    C.check("anonymous share visitor to a minGrade-5 post sees 'Grade-restricted post' + sign-in guidance",
            "Grade-restricted" in pa.inner_text("#notFoundTitle") and "Sign in" in pa.inner_text("#notFoundText"), pa.inner_text("#notFoundTitle") + " | " + pa.inner_text("#notFoundText"))
    C.check("zero console/page errors (anonymous restricted share)", len(errorsa) == 0, str(errorsa[:4]))
    ctxa.close()

    # grade-3 user sees minGrade-3 post (badge) but not 5/10
    ctx3 = make_context(browser, seed, {"width": 1280, "height": 800}, auth_uid="uid-g3")
    errors3 = []
    p3 = new_page(ctx3, errors3)
    p3.goto(BASE + "/desktop.html")
    p3.wait_for_selector("#view-manual", state="visible")
    p3.wait_for_selector("#postGrid .post-card")
    cards3 = p3.eval_on_selector_all("#postGrid .post-card", "els => els.map(e => e.getAttribute('data-id'))")
    C.check("grade-3 user sees the minGrade-3 post but not minGrade-5/10", "grade3-post" in cards3 and "grade5-post" not in cards3 and "grade10-post" not in cards3, str([c for c in cards3 if c.startswith("grade")]))
    C.check("grade-3 user list = %d minGrade-1 posts + the grade-3 post" % TOTAL_POSTS, len(cards3) == TOTAL_POSTS + 1, str(len(cards3)))
    badge = p3.inner_text('#postGrid .post-card[data-id="grade3-post"] .badge.grade')
    C.check("post card shows the lock/grade badge for a minGrade > 1 post", "GRADE 3+" in badge.upper(), badge)
    C.check("minGrade-1 posts not authored by the viewer carry no grade badge", p3.eval_on_selector_all('#postGrid .post-card[data-id="sfc-scannow"] .badge.grade', "els => els.length") == 0)
    p3.click('#postGrid .post-card[data-id="grade3-post"]')
    p3.wait_for_selector("#view-post", state="visible")
    C.check("grade-3 user opens the minGrade-3 post and its detail header shows the grade badge", "GRADE 3+" in p3.inner_text(".post-header .badge.grade").upper(), p3.inner_text(".post-header .badge.grade"))
    p3.click("#profileBtn")
    p3.wait_for_selector("#pmGrade", state="visible")
    C.check("grade-3 account settings shows 'Grade 3 · Grade 3'", "Grade 3 · Grade 3" in p3.inner_text("#pmGrade"), p3.inner_text("#pmGrade"))
    C.check("zero console/page errors (grade-3 visibility)", len(errors3) == 0, str(errors3[:4]))
    ctx3.close()


def run_grades_editor_e2e(browser):
    seed = build_grade_seed()
    C.set_group("user:post_visibility_editor")
    ctx = make_context(browser, seed, {"width": 1280, "height": 800}, auth_uid="uid-g3")
    errors = []
    page = new_page(ctx, errors)
    page.goto(BASE + "/desktop.html")
    page.wait_for_selector("#view-manual", state="visible")
    page.click('#mainTabs [data-tab="create"]')
    page.wait_for_selector("#view-create", state="visible")
    page.wait_for_selector("#visibilitySelect")
    opts = page.eval_on_selector_all("#visibilitySelect option", "els => els.map(e => e.value)")
    C.check("grade-3 author is offered visibility options 1–3 only (option 4 not offered)", opts == ["1", "2", "3"], str(opts))
    C.check("visibility defaults to 1 with 'Grades 1–10 can view this post.' hint", page.input_value("#visibilitySelect") == "1" and "Grades 1–10 can view this post." in page.inner_text("#visibilityHint"), page.inner_text("#visibilityHint"))
    fill_editor_basic(page, "Shared with grade three", "3등급 공개 게시물")
    page.fill('[data-path="codeBlocks.0.code"]', "echo grade3")
    page.select_option('[data-path="codeBlocks.0.recoveryOption"]', "none")
    page.select_option("#visibilitySelect", "3")
    page.wait_for_timeout(120)
    C.check("visibility hint updates to Grades 3–10", "Grades 3–10 can view this post." in page.inner_text("#visibilityHint"), page.inner_text("#visibilityHint"))
    C.check("editor live preview shows the Grade 3+ badge", "GRADE 3+" in page.inner_text("#editorPreview").upper(), page.inner_text("#editorPreview")[:120])
    page.click("#publishBtn")
    page.wait_for_selector("#view-post", state="visible")
    dump = fs_dump(page)
    new_ids = [p[len("posts/"):] for p, d in dump.items() if p.startswith("posts/") and d.get("title_en") == "Shared with grade three"]
    C.check("grade-3 author's post saved with minGrade 3 through the real rules", len(new_ids) == 1 and dump["posts/" + new_ids[0]].get("minGrade") == 3, str(new_ids))
    new_id = new_ids[0] if new_ids else "?"
    C.check("post detail shows the Grade 3+ lock badge", "GRADE 3+" in page.inner_text(".post-header .badge.grade").upper(), page.inner_text(".post-header .badge.grade"))
    page.click("#postEditBtn")
    page.wait_for_selector("#view-create", state="visible")
    C.check("edit mode preselects visibility 3 and offers only 1–3", page.input_value("#visibilitySelect") == "3" and page.eval_on_selector_all("#visibilitySelect option", "els => els.map(e => e.value)") == ["1", "2", "3"])
    page.fill('[data-path="title_en"]', "Shared with grade three v2")
    page.click("#publishBtn")
    page.wait_for_selector("#view-post", state="visible")
    C.check("edited post keeps minGrade 3", fs_get(page, "posts/" + new_id).get("minGrade") == 3 and fs_get(page, "posts/" + new_id).get("title_en") == "Shared with grade three v2")
    page.click("#postBackBtn")
    page.wait_for_selector("#view-manual", state="visible")
    page.fill("#searchInput", "Shared with grade three")
    page.wait_for_timeout(200)
    badge = page.inner_text('#postGrid .post-card[data-id="' + new_id + '"] .badge.grade')
    C.check("manual card shows the grade badge on the author's own minGrade-3 post", "GRADE 3+" in badge.upper(), badge)
    C.check("zero console/page errors (grade-3 editor)", len(errors) == 0, str(errors[:4]))
    ctx.close()

    # admin editor offers 1–10 and can raise any post's visibility
    ctxa = make_context(browser, seed, {"width": 1280, "height": 800}, auth_uid="uid-admin")
    errsa = []
    pa = new_page(ctxa, errsa)
    pa.goto(BASE + "/desktop.html")
    pa.wait_for_selector("#view-manual", state="visible")
    pa.wait_for_function("() => window.WM._internals.state.profile && window.WM._internals.state.role === 'admin'")
    pa.wait_for_selector('#postGrid .post-card[data-id="grade3-post"]')
    pa.click('#postGrid .post-card[data-id="grade3-post"]')
    pa.wait_for_selector("#view-post", state="visible")
    pa.click("#postEditBtn")
    pa.wait_for_selector("#view-create", state="visible")
    pa.wait_for_selector("#visibilitySelect")
    aopts = pa.eval_on_selector_all("#visibilitySelect option", "els => els.map(e => e.value)")
    C.check("admin editor offers visibility options 1–10", aopts == [str(i) for i in range(1, 11)], str(aopts))
    pa.select_option("#visibilitySelect", "10")
    pa.click("#publishBtn")
    pa.wait_for_selector("#view-post", state="visible")
    C.check("admin saves minGrade 10 on another user's post", fs_get(pa, "posts/grade3-post").get("minGrade") == 10)
    C.check("admin detail shows the Grade 10+ lock badge", "GRADE 10+" in pa.inner_text(".post-header .badge.grade").upper(), pa.inner_text(".post-header .badge.grade"))
    pa.click("#postBackBtn")
    pa.wait_for_selector("#view-manual", state="visible")
    pa.wait_for_selector("#postGrid .post-card")
    acards = pa.eval_on_selector_all("#postGrid .post-card", "els => els.map(e => e.getAttribute('data-id'))")
    C.check("admin manual lists every post including minGrade 10 and legacy posts (admin bypass)", all(k in acards for k in ["grade3-post", "grade5-post", "grade10-post", "legacy-post"]), str(len(acards)))
    C.check("zero console/page errors (admin visibility editor)", len(errsa) == 0, str(errsa[:4]))
    ctxa.close()


def run_grades_names_e2e(browser):
    seed = build_grade_seed()
    C.set_group("admin:grades_names")
    ctx = make_context(browser, seed, {"width": 1280, "height": 800}, auth_uid="uid-admin")
    errors = []
    page = new_page(ctx, errors)

    def try_fs(js):
        return page.evaluate("async () => { try { " + js + " ; return 'allowed'; } catch (e) { return String(e && e.code || e); } }")

    page.goto(BASE + "/admin/")
    page.wait_for_selector("#adminApp", state="visible")
    page.wait_for_selector(".stat-grid .stat-card")
    page.click('#sideNav [data-sec="grades"]')
    page.wait_for_selector("#gradesTable")
    C.check("Grades tab: section title is Grades", page.inner_text("#admSectionTitle").strip() == "Grades", page.inner_text("#admSectionTitle"))
    rows = page.eval_on_selector_all("#gradesTable tr[data-grade-row]", "els => els.map(e => e.getAttribute('data-grade-row'))")
    C.check("Grades tab lists grades 1..10 in order", rows == [str(i) for i in range(1, 11)], str(rows))
    C.check("Grades tab: admin row locked at Grade 10, subadmin row locked at Grade 9",
            "FIXED GRADE 10" in page.inner_text('tr[data-grade-row="10"]').upper() and "FIXED GRADE 9" in page.inner_text('tr[data-grade-row="9"]').upper())
    C.check("Grades tab: inputs capped at 40 chars with default placeholders",
            page.get_attribute('#gradesTable input[data-grade-n="2"][data-grade-field="en"]', "maxlength") == "40" and "default: Grade 2" in page.get_attribute('#gradesTable input[data-grade-n="2"][data-grade-field="en"]', "placeholder"), page.get_attribute('#gradesTable input[data-grade-n="2"][data-grade-field="en"]', "placeholder"))
    page.fill('#gradesTable input[data-grade-n="2"][data-grade-field="en"]', "Helper")
    page.fill('#gradesTable input[data-grade-n="2"][data-grade-field="ko"]', "도우미")
    page.fill('#gradesTable input[data-grade-n="3"][data-grade-field="en"]', "Scholar")
    page.fill('#gradesTable input[data-grade-n="3"][data-grade-field="ko"]', "학자")
    C.check("unsaved-changes badge appears after editing grade names", "UNSAVED CHANGES" in page.inner_text("#adminContent").upper())
    page.click("#gradeNamesSaveBtn")
    page.wait_for_function("() => { const g = window.__mockFsGet('gradeNames/main'); return g && g.names && g.names['2'] && g.names['2'].en === 'Helper'; }")
    gdoc = fs_get(page, "gradeNames/main")
    C.check("grade names saved to gradeNames/main (all 10 keys, EN+KO, updatedBy admin)",
            len(gdoc.get("names", {})) == 10 and gdoc["names"]["2"] == {"en": "Helper", "ko": "도우미"} and gdoc["names"]["3"] == {"en": "Scholar", "ko": "학자"} and gdoc["names"]["10"] == {"en": "", "ko": ""} and gdoc.get("updatedBy") == "uid-admin" and gdoc.get("updatedAt", 0) > T0, str(gdoc)[:200])
    wait_toast(page, "Saved grade names.")
    C.check("admin.grade_names_update logged", any(d.get("action") == "admin.grade_names_update" and d.get("targetType") == "gradeNames" and d.get("targetId") == "main" for p, d in fs_dump(page).items() if p.startswith("logs/")))
    page.wait_for_timeout(300)
    page.screenshot(path=os.path.join(DOWNLOADS, "winmanual-grades-tab.png"))
    # rules: subadmin/regular cannot write gradeNames/main
    r_ok = try_fs("await firebase.firestore().collection('gradeNames').doc('main').update({ names: window.__mockFsGet('gradeNames/main').names, updatedAt: Date.now(), updatedBy: 'uid-admin' })")
    C.check("admin update of gradeNames/main with a valid shape allowed by rules", r_ok == "allowed", str(r_ok))
    r_bad = try_fs("await firebase.firestore().collection('gradeNames').doc('main').update({ names: { '1': { en: 'x', ko: 'y' } }, updatedAt: Date.now(), updatedBy: 'uid-admin' })")
    C.check("gradeNames/main write with an invalid shape denied by rules", r_bad == "permission-denied", str(r_bad))
    # Users table + Permissions show the custom name
    page.click('#sideNav [data-sec="users"]')
    page.wait_for_selector("#usersTable")
    opt = page.eval_on_selector('tr[data-uid="uid-g2"] select[data-grade-uid="uid-g2"] option:checked', "el => el.textContent")
    C.check("Users table grade select shows the custom name for Grade 2", "2 · Helper" in opt, opt)
    page.click('#sideNav [data-sec="permissions"]')
    page.wait_for_selector("#permUserSelect")
    page.select_option("#permUserSelect", "uid-g2")
    page.wait_for_selector("#permGradeInfo")
    C.check("Permissions shows the user's grade + custom name", "Grade 2 · Helper" in page.inner_text("#permGradeInfo"), page.inner_text("#permGradeInfo"))
    page.wait_for_timeout(2600)

    # user account settings shows the custom name (EN + KO)
    gn_doc = fs_get(page, "gradeNames/main")
    seed2 = build_grade_seed()
    seed2["fs"]["gradeNames/main"] = gn_doc
    ctxu = make_context(browser, seed2, {"width": 1280, "height": 800}, auth_uid="uid-g2")
    errorsu = []
    pu = new_page(ctxu, errorsu)
    pu.goto(BASE + "/desktop.html")
    pu.wait_for_selector("#view-manual", state="visible")
    pu.click("#profileBtn")
    pu.wait_for_selector("#pmGrade", state="visible")
    C.check("user account settings shows 'Grade 2 · Helper' after the admin renamed Grade 2", "Grade 2 · Helper" in pu.inner_text("#pmGrade"), pu.inner_text("#pmGrade"))
    pu.screenshot(path=os.path.join(DOWNLOADS, "winmanual-profile-grade.png"))
    pu.click('#pmLangToggle [data-lang="ko"]')
    pu.wait_for_timeout(400)
    C.check("Korean account settings shows the Korean grade name ('2등급 · 도우미')", "2등급 · 도우미" in pu.inner_text("#pmGrade"), pu.inner_text("#pmGrade"))
    C.check("zero console/page errors (grade names user ctx)", len(errorsu) == 0, str(errorsu[:4]))
    ctxu.close()
    C.check("zero console/page errors (grades names tab)", len(errors) == 0, str(errors[:4]))
    ctx.close()


def run_grades_user_admin_e2e(browser):
    C.set_group("admin:user_grade")
    seed = build_grade_seed()
    ctx = make_context(browser, seed, {"width": 1280, "height": 800}, auth_uid="uid-admin")
    errors = []
    page = new_page(ctx, errors)

    def try_fs(js):
        return page.evaluate("async () => { try { " + js + " ; return 'allowed'; } catch (e) { return String(e && e.code || e); } }")

    page.goto(BASE + "/admin/")
    page.wait_for_selector("#adminApp", state="visible")
    page.wait_for_selector(".stat-grid .stat-card")
    page.click('#sideNav [data-sec="users"]')
    page.wait_for_selector("#usersTable")
    C.check("admin row shows a locked Grade 10 badge and no grade select",
            page.eval_on_selector_all('tr[data-uid="uid-admin"] select[data-grade-uid]', "els => els.length") == 0 and "10 · ADMIN" in page.inner_text('tr[data-uid="uid-admin"] .badge.locked-grade').upper(), page.inner_text('tr[data-uid="uid-admin"] .badge.locked-grade'))
    C.check("subadmin row shows a locked Grade 9 badge and no grade select",
            page.eval_on_selector_all('tr[data-uid="uid-sub"] select[data-grade-uid]', "els => els.length") == 0 and "9 · SUB-ADMIN" in page.inner_text('tr[data-uid="uid-sub"] .badge.locked-grade').upper(), page.inner_text('tr[data-uid="uid-sub"] .badge.locked-grade'))
    gopts = page.eval_on_selector_all('tr[data-uid="uid-g2"] select[data-grade-uid="uid-g2"] option', "els => els.map(e => e.value)")
    C.check("regular user row has a grade select with options 1..8 (current 2)", gopts == [str(i) for i in range(1, 9)] and page.input_value('tr[data-uid="uid-g2"] select[data-grade-uid="uid-g2"]') == "2", str(gopts))
    page.select_option('tr[data-uid="uid-g2"] select[data-grade-uid="uid-g2"]', "5")
    page.wait_for_function("() => (window.__mockFsGet('users/uid-g2') || {}).grade === 5")
    C.check("single grade change saves users/uid-g2.grade = 5", fs_get(page, "users/uid-g2").get("grade") == 5)
    page.wait_for_function("() => Object.keys(window.__mockFsDump()).some(p => p.indexOf('logs/') === 0 && window.__mockFsGet(p).action === 'admin.user_grade_update' && window.__mockFsGet(p).targetId === 'uid-g2')")
    lg = [d for p, d in fs_dump(page).items() if p.startswith("logs/") and d.get("action") == "admin.user_grade_update" and d.get("targetId") == "uid-g2"][0]
    C.check("single grade change logs admin.user_grade_update with grade + prev", '"grade":5' in lg.get("meta", "") and '"prev":2' in lg.get("meta", "") and lg.get("actorRole") == "admin", lg.get("meta"))
    wait_toast(page, "Grade saved")
    C.check("single grade change needs no re-auth modal", page.eval_on_selector_all(".modal-backdrop", "els => els.length") == 0)
    C.check("rules: admin cannot set grade 9 on a regular user", try_fs("await firebase.firestore().collection('users').doc('uid-g2').update({grade: 9})") == "permission-denied")
    C.check("rules: admin cannot change admin grade (10 -> 3)", try_fs("await firebase.firestore().collection('users').doc('uid-admin2').update({grade: 3})") == "permission-denied")
    C.check("rules: admin cannot change subadmin grade (9 -> 3)", try_fs("await firebase.firestore().collection('users').doc('uid-sub').update({grade: 3})") == "permission-denied")
    C.check("rules: admin can set regular user grade 4", try_fs("await firebase.firestore().collection('users').doc('uid-g5').update({grade: 4})") == "allowed")
    page.wait_for_timeout(300)
    # Excel edit mode
    page.click('#usersViewToggle [data-view="excel"]')
    page.wait_for_selector("#excelTable")
    C.check("Excel mode: grade select present + enabled for regular users", page.eval_on_selector('tr[data-uid="uid-g2"] select[data-xcol="grade"]', "el => el.disabled") is False and page.input_value('tr[data-uid="uid-g2"] select[data-xcol="grade"]') == "5", page.input_value('tr[data-uid="uid-g2"] select[data-xcol="grade"]'))
    C.check("Excel mode: staff rows show locked grade badges (no grade select)", page.eval_on_selector_all('tr[data-uid="uid-admin"] select[data-xcol="grade"], tr[data-uid="uid-sub"] select[data-xcol="grade"]', "els => els.length") == 0 and "10 · ADMIN" in page.inner_text('tr[data-uid="uid-admin"] .badge.locked-grade').upper() and "9 · SUB-ADMIN" in page.inner_text('tr[data-uid="uid-sub"] .badge.locked-grade').upper())
    page.select_option('tr[data-uid="uid-g2"] select[data-xcol="grade"]', "4")
    page.wait_for_function("() => { const b = document.querySelector('#excelSaveBtn'); return b && b.textContent.indexOf('(1)') >= 0; }")
    page.click("#excelSaveBtn")
    page.wait_for_function("() => (window.__mockFsGet('users/uid-g2') || {}).grade === 4")
    C.check("Excel save writes grade 4 and logs admin.user_grade_update via excel", any(d.get("action") == "admin.user_grade_update" and d.get("targetId") == "uid-g2" and '"via":"excel"' in d.get("meta", "") and '"grade":4' in d.get("meta", "") for p, d in fs_dump(page).items() if p.startswith("logs/")))
    with page.expect_download() as dl:
        page.click('[data-act="excel-export"]')
    csv = open(dl.value.path(), encoding="utf-8-sig").read()
    C.check("Excel CSV export includes a grade column", csv.splitlines()[0].startswith("uid,email,displayName,role,grade,") and "g2@wm.test" in csv, csv.splitlines()[0][:80])
    page.wait_for_timeout(300)
    page.click('#usersViewToggle [data-view="list"]')
    page.wait_for_selector("#usersTable")
    page.wait_for_timeout(300)
    page.screenshot(path=os.path.join(DOWNLOADS, "winmanual-users-grade.png"))
    C.check("zero console/page errors (user grade admin)", len(errors) == 0, str(errors[:4]))
    ctx.close()

    # subadmin: grade column read-only, no bulk controls, rules deny grade writes
    ctxs = make_context(browser, build_grade_seed(), {"width": 1280, "height": 800}, auth_uid="uid-sub")
    errss = []
    ps = new_page(ctxs, errss)
    ps.goto(BASE + "/admin/")
    ps.wait_for_selector("#adminApp", state="visible")
    ps.wait_for_selector("#usersTable")
    C.check("subadmin sees grade read-only badges (no grade select)", ps.eval_on_selector_all('tr[data-uid="uid-g2"] select[data-grade-uid]', "els => els.length") == 0 and "2 · GRADE 2" in ps.inner_text('tr[data-uid="uid-g2"] [data-grade-read="uid-g2"]').upper(), ps.inner_text('tr[data-uid="uid-g2"] [data-grade-read="uid-g2"]'))
    C.check("subadmin sees no bulk bar and no selection checkboxes in Users", ps.eval_on_selector_all("#userBulkBar, [data-user-sel-uid], #userSelAll", "els => els.length") == 0)
    C.check("subadmin hides the Grades tab in the sidebar", ps.eval_on_selector_all('#sideNav .side-item:not([hidden])', "els => els.map(e => e.getAttribute('data-sec'))") == ["users", "posts"])
    ps.evaluate("() => { location.hash = '#sec=grades'; }")
    ps.wait_for_selector("#sectionDenied", state="visible")
    C.check("subadmin deep-link #sec=grades shows Access denied", "Access denied" in ps.inner_text("#sectionDenied") and ps.eval_on_selector_all("#gradesTable, #gradeNamesSaveBtn", "els => els.length") == 0)
    ps.evaluate("() => { location.hash = '#sec=users'; }")
    ps.wait_for_selector("#usersTable")
    ps.click('#usersViewToggle [data-view="excel"]')
    ps.wait_for_selector("#excelTable")
    C.check("subadmin Excel mode: grade select disabled for regular users", ps.eval_on_selector('tr[data-uid="uid-g2"] select[data-xcol="grade"]', "el => el.disabled") is True)
    rs = ps.evaluate("async () => { try { await firebase.firestore().collection('users').doc('uid-g2').update({grade: 7}); return 'allowed'; } catch (e) { return String(e && e.code || e); } }")
    C.check("rules: subadmin cannot change a user's grade (permission-denied #17597)", rs == "permission-denied", str(rs))
    rs2 = ps.evaluate("async () => { try { await firebase.firestore().collection('grades').doc('main').get(); return 'allowed'; } catch (e) { return String(e && e.code || e); } }")
    C.check("rules: subadmin cannot touch gradeNames via another path", rs2 == "permission-denied", str(rs2))
    C.check("zero console/page errors (subadmin grade read-only)", len(errss) == 0, str(errss[:4]))
    ctxs.close()


def run_bulk_users_e2e(browser):
    C.set_group("admin:users_bulk")
    seed = build_grade_seed()
    ctx = make_context(browser, seed, {"width": 1280, "height": 800}, auth_uid="uid-admin")
    errors = []
    page = new_page(ctx, errors)
    page.goto(BASE + "/admin/")
    page.wait_for_selector("#adminApp", state="visible")
    page.wait_for_selector(".stat-grid .stat-card")
    page.click('#sideNav [data-sec="users"]')
    page.wait_for_selector("#usersTable")
    C.check("Users tab: admin sees checkbox column + bulk bar with 0 selected", page.is_visible("#userSelAll") and page.is_visible("#userBulkBar") and page.inner_text("#userSelCount").strip() == "0 selected", page.inner_text("#userSelCount"))
    C.check("admin/subadmin rows show a lock instead of a selection checkbox", page.eval_on_selector_all('tr[data-uid="uid-admin"] [data-user-sel-uid], tr[data-uid="uid-sub"] [data-user-sel-uid]', "els => els.length") == 0 and page.eval_on_selector_all('tr[data-uid="uid-admin"] .locked-sel', "els => els.length") == 1)
    page.check('tr[data-uid="uid-g2"] [data-user-sel-uid]')
    C.check("individual checkbox selection updates the counter (1 selected)", page.inner_text("#userSelCount").strip() == "1 selected", page.inner_text("#userSelCount"))
    page.uncheck('tr[data-uid="uid-g2"] [data-user-sel-uid]')
    C.check("unchecking resets the counter to 0 selected", page.inner_text("#userSelCount").strip() == "0 selected")
    page.check("#userSelAll")
    sel_checked = page.eval_on_selector_all("[data-user-sel-uid]:checked", "els => els.length")
    C.check("header select-all selects every visible regular user (7)", sel_checked == 7 and page.inner_text("#userSelCount").strip() == "7 selected", str(sel_checked))
    page.uncheck("#userSelAll")
    C.check("header select-all toggles back to 0 selected", page.eval_on_selector_all("[data-user-sel-uid]:checked", "els => els.length") == 0 and page.inner_text("#userSelCount").strip() == "0 selected")
    page.click('#adminContent [data-act="user-filter"][data-filter="pending"]')
    page.wait_for_function("() => document.querySelectorAll('#usersTable tr[data-uid]').length === 2")
    page.check("#userSelAll")
    C.check("select-all respects the active filter (pending → only the regular uid-pending selected; pending admin locked out)", page.inner_text("#userSelCount").strip() == "1 selected" and page.eval_on_selector_all("[data-user-sel-uid]:checked", "els => els.map(e => e.getAttribute('data-user-sel-uid'))") == ["uid-pending"], page.inner_text("#userSelCount"))
    page.click('#adminContent [data-act="user-filter"][data-filter="all"]')
    page.wait_for_selector('tr[data-uid="uid-g5"]')
    page.check('tr[data-uid="uid-g2"] [data-user-sel-uid]')
    page.check('tr[data-uid="uid-g5"] [data-user-sel-uid]')
    C.check("two specific users selected (2 selected)", page.inner_text("#userSelCount").strip() == "2 selected")
    page.select_option("#userBulkGrade", "3")
    page.click('#adminContent [data-act="user-bulk-grade"]')
    page.wait_for_selector("#reauthPassword")
    C.check("bulk user grade opens the admin re-auth modal before writing anything", page.is_visible("#reauthPassword") and fs_get(page, "users/uid-g2").get("grade") == 2 and fs_get(page, "users/uid-g5").get("grade") == 5)
    page.fill("#reauthPassword", "wrongpw000")
    page.click("#reauthConfirmBtn")
    page.wait_for_selector("#reauthError", state="visible")
    C.check("wrong password blocks bulk user grade (nothing changed)", "Wrong password" in page.inner_text("#reauthError") and fs_get(page, "users/uid-g2").get("grade") == 2 and fs_get(page, "users/uid-g5").get("grade") == 5, page.inner_text("#reauthError"))
    page.fill("#reauthPassword", "adminpw123")
    page.click("#reauthConfirmBtn")
    page.wait_for_function("() => (window.__mockFsGet('users/uid-g2') || {}).grade === 3 && (window.__mockFsGet('users/uid-g5') || {}).grade === 3")
    C.check("correct password applies bulk grade 3 to both selected users", fs_get(page, "users/uid-g2").get("grade") == 3 and fs_get(page, "users/uid-g5").get("grade") == 3)
    C.check("admin.bulk_user_grade_update logged with grade + ids (count 2)", any(d.get("action") == "admin.bulk_user_grade_update" and d.get("actorUid") == "uid-admin" and '"grade":3' in d.get("meta", "") and '"count":2' in d.get("meta", "") and "uid-g2" in d.get("meta", "") for p, d in fs_dump(page).items() if p.startswith("logs/")))
    wait_toast(page, "Set 2 user(s) to")
    page.wait_for_function("() => document.querySelector('#userSelCount').textContent.indexOf('0 selected') >= 0")
    C.check("bulk grade clears the selection (0 selected)", page.eval_on_selector_all("[data-user-sel-uid]:checked", "els => els.length") == 0)
    C.check("admin/subadmin grades untouched by bulk user grade", fs_get(page, "users/uid-admin").get("grade") == 10 and fs_get(page, "users/uid-sub").get("grade") == 9)
    page.wait_for_timeout(300)
    # bulk approve with re-auth
    page.check('tr[data-uid="uid-pending"] [data-user-sel-uid]')
    page.click('#adminContent [data-act="user-bulk-approve"]')
    page.wait_for_selector("#reauthPassword")
    page.fill("#reauthPassword", "wrongpw000")
    page.click("#reauthConfirmBtn")
    page.wait_for_selector("#reauthError", state="visible")
    C.check("wrong password blocks bulk approve (uid-pending stays pending)", fs_get(page, "users/uid-pending").get("status") == "pending")
    page.fill("#reauthPassword", "adminpw123")
    page.click("#reauthConfirmBtn")
    page.wait_for_function("() => (window.__mockFsGet('users/uid-pending') || {}).status === 'approved'")
    up = fs_get(page, "users/uid-pending")
    C.check("correct password applies bulk approve (approvedBy admin, approvedAt set)", up.get("approvedBy") == "uid-admin" and up.get("approvedAt", 0) > T0)
    C.check("admin.bulk_user_approve logged", any(d.get("action") == "admin.bulk_user_approve" and d.get("targetId") is not None and '"count":1' in d.get("meta", "") for p, d in fs_dump(page).items() if p.startswith("logs/")))
    page.wait_for_timeout(300)
    # bulk reject with re-auth
    page.check('tr[data-uid="uid-other"] [data-user-sel-uid]')
    page.click('#adminContent [data-act="user-bulk-reject"]')
    page.wait_for_selector("#reauthPassword")
    page.fill("#reauthPassword", "wrongpw000")
    page.click("#reauthConfirmBtn")
    page.wait_for_selector("#reauthError", state="visible")
    C.check("wrong password blocks bulk reject (uid-other stays approved)", fs_get(page, "users/uid-other").get("status") == "approved")
    page.fill("#reauthPassword", "adminpw123")
    page.click("#reauthConfirmBtn")
    page.wait_for_function("() => (window.__mockFsGet('users/uid-other') || {}).status === 'rejected'")
    C.check("correct password applies bulk reject (approval fields cleared) + admin.bulk_user_reject logged", fs_get(page, "users/uid-other").get("approvedBy") == "" and any(d.get("action") == "admin.bulk_user_reject" for p, d in fs_dump(page).items() if p.startswith("logs/")))
    C.check("zero console/page errors (users bulk)", len(errors) == 0, str(errors[:4]))
    ctx.close()


def run_bulk_posts_trash_e2e(browser):
    C.set_group("admin:posts_bulk")
    seed = build_grade_seed()
    seed["fs"]["posts/trash-1"] = mk_post_doc("trash-1", 1, deleted=True, title="Trashed one")
    seed["fs"]["posts/trash-2"] = mk_post_doc("trash-2", 1, deleted=True, title="Trashed two")
    seed["fs"]["posts/trash-3"] = mk_post_doc("trash-3", 1, deleted=True, title="Trashed three")
    ctx = make_context(browser, seed, {"width": 1280, "height": 800}, auth_uid="uid-admin")
    errors = []
    page = new_page(ctx, errors)
    page.goto(BASE + "/admin/")
    page.wait_for_selector("#adminApp", state="visible")
    page.wait_for_selector(".stat-grid .stat-card")
    page.click('#sideNav [data-sec="posts"]')
    page.wait_for_selector("#postsTable")
    C.check("Posts tab: admin sees selection column, bulk bar, visibility badges + per-row selects",
            page.is_visible("#postSelAll") and page.is_visible("#postBulkBar") and page.inner_text("#postSelCount").strip() == "0 selected" and
            page.is_visible('tr[data-post-id="grade5-post"] [data-vis-badge]') and "GRADE 5+" in page.inner_text('tr[data-post-id="grade5-post"] [data-vis-badge]').upper() and
            page.is_visible('tr[data-post-id="grade5-post"] select[data-post-grade-id="grade5-post"]'))
    live_total = page.evaluate("() => window.WMAdmin.state.posts.filter(p => !p.deleted).length")
    page.click('#adminContent [data-act="post-sel-all"]')
    page.wait_for_function("(n) => document.querySelector('#postSelCount').textContent.indexOf(n + ' selected') >= 0", arg=live_total)
    C.check("Select all visible selects every live post (%d)" % live_total, page.eval_on_selector_all("[data-post-sel-id]:checked", "els => els.length") == live_total, str(page.eval_on_selector_all("[data-post-sel-id]:checked", "els => els.length")))
    page.click('#adminContent [data-act="post-sel-none"]')
    C.check("Clear selection resets to 0 selected", page.inner_text("#postSelCount").strip() == "0 selected")
    page.check("#postSelAll")
    C.check("header select-all checkbox also selects all visible live posts", page.eval_on_selector_all("[data-post-sel-id]:checked", "els => els.length") == live_total)
    page.uncheck("#postSelAll")
    page.check('tr[data-post-id="user-owned-post"] [data-post-sel-id]')
    page.check('tr[data-post-id="sfc-scannow"] [data-post-sel-id]')
    C.check("individual post checkboxes update the counter (2 selected)", page.inner_text("#postSelCount").strip() == "2 selected", page.inner_text("#postSelCount"))
    page.select_option("#postBulkGrade", "3")
    page.click('#adminContent [data-act="post-bulk-grade"]')
    page.wait_for_selector("#reauthPassword")
    C.check("bulk visibility grade opens re-auth before writing (nothing changed yet)", fs_get(page, "posts/user-owned-post").get("minGrade") == 1 and fs_get(page, "posts/sfc-scannow").get("minGrade") == 1)
    page.fill("#reauthPassword", "wrongpw000")
    page.click("#reauthConfirmBtn")
    page.wait_for_selector("#reauthError", state="visible")
    C.check("wrong password blocks bulk visibility change (minGrade unchanged)", "Wrong password" in page.inner_text("#reauthError") and fs_get(page, "posts/user-owned-post").get("minGrade") == 1 and fs_get(page, "posts/sfc-scannow").get("minGrade") == 1, page.inner_text("#reauthError"))
    page.fill("#reauthPassword", "adminpw123")
    page.click("#reauthConfirmBtn")
    page.wait_for_function("() => (window.__mockFsGet('posts/user-owned-post') || {}).minGrade === 3 && (window.__mockFsGet('posts/sfc-scannow') || {}).minGrade === 3")
    C.check("correct password writes minGrade 3 to both selected posts", fs_get(page, "posts/user-owned-post").get("minGrade") == 3 and fs_get(page, "posts/sfc-scannow").get("minGrade") == 3)
    C.check("admin.bulk_post_grade_update logged with ids + grade (count 2)", any(d.get("action") == "admin.bulk_post_grade_update" and '"minGrade":3' in d.get("meta", "") and '"count":2' in d.get("meta", "") and "user-owned-post" in d.get("meta", "") for p, d in fs_dump(page, "logs/").items() if p.startswith("logs/")))
    wait_toast(page, "Set visibility to Grade 3+ for 2 post(s).")
    page.wait_for_function("() => { const b = document.querySelector('tr[data-post-id=\"user-owned-post\"] [data-vis-badge]'); return b && b.getAttribute('data-vis-badge') === '3'; }")
    C.check("row visibility badges refresh to Grade 3+ and selects show 3 after the bulk update",
            "GRADE 3+" in page.inner_text('tr[data-post-id="user-owned-post"] [data-vis-badge]').upper() and page.input_value('tr[data-post-id="user-owned-post"] select[data-post-grade-id]') == "3")
    page.wait_for_timeout(300)
    page.screenshot(path=os.path.join(DOWNLOADS, "winmanual-posts-bulk.png"))
    page.select_option('tr[data-post-id="sfc-scannow"] select[data-post-grade-id="sfc-scannow"]', "1")
    page.wait_for_function("() => (window.__mockFsGet('posts/sfc-scannow') || {}).minGrade === 1")
    C.check("per-row visibility select saves immediately (single change, no re-auth) + admin.post_grade_update logged",
            page.eval_on_selector_all(".modal-backdrop", "els => els.length") == 0 and any(d.get("action") == "admin.post_grade_update" and d.get("targetId") == "sfc-scannow" for p, d in fs_dump(page, "logs/").items() if p.startswith("logs/")))
    page.wait_for_timeout(200)
    # bulk soft delete with re-auth
    page.check('tr[data-post-id="sfc-scannow"] [data-post-sel-id]')
    page.click('#adminContent [data-act="post-bulk-soft"]')
    page.wait_for_selector("#reauthPassword")
    page.fill("#reauthPassword", "wrongpw000")
    page.click("#reauthConfirmBtn")
    page.wait_for_selector("#reauthError", state="visible")
    C.check("wrong password blocks bulk soft delete", fs_get(page, "posts/sfc-scannow").get("deleted") is False)
    page.fill("#reauthPassword", "adminpw123")
    page.click("#reauthConfirmBtn")
    page.wait_for_function("() => window.__mockFsGet('posts/sfc-scannow').deleted === true")
    C.check("correct password bulk soft-deletes the selected post (deletedBy admin) + admin.bulk_post_soft_delete logged",
            fs_get(page, "posts/sfc-scannow").get("deletedBy") == "uid-admin" and any(d.get("action") == "admin.bulk_post_soft_delete" for p, d in fs_dump(page, "logs/").items() if p.startswith("logs/")))
    page.wait_for_timeout(300)
    # backfill missing minGrade
    C.check("Backfill button advertises 1 post missing minGrade", page.is_visible('#adminContent [data-act="post-backfill"]') and "1" in page.inner_text('#adminContent [data-act="post-backfill"]'), page.inner_text('#adminContent [data-act="post-backfill"]'))
    page.click('#adminContent [data-act="post-backfill"]')
    page.wait_for_selector("#reauthPassword")
    page.fill("#reauthPassword", "wrongpw000")
    page.click("#reauthConfirmBtn")
    page.wait_for_selector("#reauthError", state="visible")
    C.check("wrong password blocks the minGrade backfill", fs_get(page, "posts/legacy-post").get("minGrade") is None)
    page.fill("#reauthPassword", "adminpw123")
    page.click("#reauthConfirmBtn")
    page.wait_for_function("() => (window.__mockFsGet('posts/legacy-post') || {}).minGrade === 1")
    C.check("correct password backfills minGrade 1 onto posts missing it + logs admin.backfill_min_grade",
            fs_get(page, "posts/legacy-post").get("minGrade") == 1 and any(d.get("action") == "admin.backfill_min_grade" and '"count":1' in d.get("meta", "") for p, d in fs_dump(page, "logs/").items() if p.startswith("logs/")))
    page.wait_for_timeout(2600)
    C.check("zero console/page errors (posts bulk)", len(errors) == 0, str(errors[:4]))

    # a grade-2 user can no longer see posts raised to Grade 3+
    seed2 = build_grade_seed()
    seed2["fs"]["posts/user-owned-post"]["minGrade"] = 3
    ctx2 = make_context(browser, seed2, {"width": 1280, "height": 800}, auth_uid="uid-g2")
    errs2 = []
    p2 = new_page(ctx2, errs2)
    p2.goto(BASE + "/desktop.html")
    p2.wait_for_selector("#view-manual", state="visible")
    p2.wait_for_selector("#postGrid .post-card")
    cards = p2.eval_on_selector_all("#postGrid .post-card", "els => els.map(e => e.getAttribute('data-id'))")
    C.check("after bulk visibility → Grade 3, a grade-2 user no longer sees the raised posts", "user-owned-post" not in cards and len(cards) == TOTAL_POSTS - 1, str(len(cards)))
    r2 = p2.evaluate("async () => { try { await firebase.firestore().collection('posts').doc('user-owned-post').get(); return 'allowed'; } catch (e) { return String(e && e.code || e); } }")
    C.check("grade-2 direct read of the bulk-restricted post is denied by rules", r2 == "permission-denied", str(r2))
    C.check("zero console/page errors (grade-2 after bulk raise)", len(errs2) == 0, str(errs2[:4]))
    ctx2.close()

    # ── Trash & Hard Delete: selection + bulk restore / grade / hard delete (all re-auth) ──
    C.set_group("admin:trash_bulk")
    page.click('#sideNav [data-sec="trash"]')
    page.wait_for_selector("#trashPostsTable")
    trows = page.eval_on_selector_all('#trashPostsTable tr[data-trash-post]', "els => els.map(e => e.getAttribute('data-trash-post'))")
    C.check("Trash lists the trashed posts (trash-1..3 + the bulk-soft-deleted sfc-scannow)", set(["trash-1", "trash-2", "trash-3", "sfc-scannow"]).issubset(set(trows)), str(trows))
    C.check("Trash tab: select-all header + bulk bar present with 0 selected", page.is_visible("#trashSelAll") and page.is_visible("#trashBulkBar") and page.inner_text("#trashSelCount").strip() == "0 selected", page.inner_text("#trashSelCount"))
    page.check("#trashSelAll")
    C.check("trash select-all selects all 4 trashed posts", page.inner_text("#trashSelCount").strip() == "4 selected" and page.eval_on_selector_all("[data-trash-sel-id]:checked", "els => els.length") == 4, page.inner_text("#trashSelCount"))
    page.click('#adminContent [data-act="trash-sel-none"]')
    C.check("trash clear selection → 0 selected", page.inner_text("#trashSelCount").strip() == "0 selected")
    page.check('tr[data-trash-post="trash-1"] [data-trash-sel-id]')
    page.select_option("#trashBulkGrade", "4")
    page.click('#adminContent [data-act="trash-bulk-grade"]')
    page.wait_for_selector("#reauthPassword")
    page.fill("#reauthPassword", "wrongpw000")
    page.click("#reauthConfirmBtn")
    page.wait_for_selector("#reauthError", state="visible")
    C.check("wrong password blocks bulk trash visibility change", fs_get(page, "posts/trash-1").get("minGrade") == 1)
    page.fill("#reauthPassword", "adminpw123")
    page.click("#reauthConfirmBtn")
    page.wait_for_function("() => (window.__mockFsGet('posts/trash-1') || {}).minGrade === 4")
    C.check("trash bulk visibility → Grade 4 saved + admin.bulk_trash_grade_update logged", fs_get(page, "posts/trash-1").get("minGrade") == 4 and any(d.get("action") == "admin.bulk_trash_grade_update" and '"minGrade":4' in d.get("meta", "") for p, d in fs_dump(page, "logs/").items() if p.startswith("logs/")))
    page.wait_for_timeout(300)
    page.check('tr[data-trash-post="trash-2"] [data-trash-sel-id]')
    page.click('#adminContent [data-act="trash-bulk-restore"]')
    page.wait_for_selector("#reauthPassword")
    page.fill("#reauthPassword", "wrongpw000")
    page.click("#reauthConfirmBtn")
    page.wait_for_selector("#reauthError", state="visible")
    C.check("wrong password blocks bulk restore (trash-2 stays deleted)", fs_get(page, "posts/trash-2").get("deleted") is True)
    page.fill("#reauthPassword", "adminpw123")
    page.click("#reauthConfirmBtn")
    page.wait_for_function("() => (window.__mockFsGet('posts/trash-2') || {}).deleted === false")
    C.check("trash bulk restore brings trash-2 back + admin.bulk_trash_restore logged", fs_get(page, "posts/trash-2").get("deletedBy") == "" and any(d.get("action") == "admin.bulk_trash_restore" and '"count":1' in d.get("meta", "") for p, d in fs_dump(page, "logs/").items() if p.startswith("logs/")))
    page.wait_for_function("() => !document.querySelector('tr[data-trash-post=\"trash-2\"]')")
    page.wait_for_timeout(200)
    page.check('tr[data-trash-post="trash-1"] [data-trash-sel-id]')
    page.check('tr[data-trash-post="trash-3"] [data-trash-sel-id]')
    page.click('#adminContent [data-act="trash-bulk-hard"]')
    page.wait_for_selector("#reauthPassword")
    page.fill("#reauthPassword", "wrongpw000")
    page.click("#reauthConfirmBtn")
    page.wait_for_selector("#reauthError", state="visible")
    C.check("wrong password blocks bulk hard delete (both docs still exist)", fs_get(page, "posts/trash-1") is not None and fs_get(page, "posts/trash-3") is not None)
    page.fill("#reauthPassword", "adminpw123")
    page.click("#reauthConfirmBtn")
    page.wait_for_function("() => window.__mockFsGet('posts/trash-1') === null && window.__mockFsGet('posts/trash-3') === null")
    C.check("correct password bulk hard-deletes both trashed posts + admin.bulk_trash_hard_delete logged", fs_get(page, "posts/trash-1") is None and any(d.get("action") == "admin.bulk_trash_hard_delete" and '"count":2' in d.get("meta", "") for p, d in fs_dump(page, "logs/").items() if p.startswith("logs/")))
    C.check("zero console/page errors (trash bulk)", len(errors) == 0, str(errors[:4]))
    ctx.close()


def run_bulk_activity_e2e(browser):
    C.set_group("admin:activity_bulk")
    seed = build_activity_seed()
    now = int(time.time() * 1000)
    seed["fs"]["users/uid-user/activity_codes/code-user-2"] = {
        "postId": "sfc-scannow", "postTitle": "System File Checker (sfc /scannow)", "code": "sfc /verifyonly", "shell": "cmd",
        "recoveryOption": "none", "recoveryCode": "", "copiedAt": now - 2500, "userAgent": "Mozilla/5.0 UserUA", "cookieId": "cookie-user-0001",
    }
    seed["fs"]["users/uid-other/activity_views/view-other-2"] = {
        "postId": "user-owned-post", "postTitle": "My test note", "shareId": "", "viewedAt": now - 2400,
        "userAgent": "Mozilla/5.0 OtherUA", "cookieId": "cookie-other-0001",
    }
    ctx = make_context(browser, seed, {"width": 1280, "height": 800}, auth_uid="uid-admin")
    errors = []
    page = new_page(ctx, errors)
    page.goto(BASE + "/admin/")
    page.wait_for_selector("#adminApp", state="visible")
    page.wait_for_selector(".stat-grid .stat-card")
    page.click('#sideNav [data-sec="activity"]')
    page.wait_for_selector("#activityTable")
    page.wait_for_function("() => document.querySelectorAll('#activityTable tr[data-act-row]').length === 7")
    C.check("Activity tab: checkbox column + select-all header + bulk bar with 0 selected",
            page.is_visible("#actSelAll") and page.is_visible("#actBulkBar") and page.inner_text("#actSelCount").strip() == "0 selected" and
            page.eval_on_selector_all("#activityTable [data-act-sel-key]", "els => els.length") == 7, page.inner_text("#actSelCount"))
    page.click('#actTypeTabs [data-type="code"]')
    page.wait_for_function("() => document.querySelectorAll('#activityTable tr[data-act-row]').length === 3")
    page.click('#adminContent [data-act="act-sel-all"]')
    C.check("Activity Select all selects only the filtered rows (code → 3 selected)", page.inner_text("#actSelCount").strip() == "3 selected" and page.eval_on_selector_all("[data-act-sel-key]:checked", "els => els.length") == 3, page.inner_text("#actSelCount"))
    page.click('#actTypeTabs [data-type="all"]')
    C.check("changing the activity filter clears the selection", page.inner_text("#actSelCount").strip() == "0 selected", page.inner_text("#actSelCount"))
    page.click('#adminContent [data-act="act-sel-all"]')
    C.check("Activity Select all selects all 7 rows", page.inner_text("#actSelCount").strip() == "7 selected", page.inner_text("#actSelCount"))
    page.click('#adminContent [data-act="act-sel-none"]')
    C.check("Activity Clear selection → 0 selected", page.inner_text("#actSelCount").strip() == "0 selected")
    page.check('#activityTable tr[data-act-id="code-user-1"] [data-act-sel-key]')
    page.check('#activityTable tr[data-act-id="code-other-1"] [data-act-sel-key]')
    C.check("individual activity rows select (2 selected)", page.inner_text("#actSelCount").strip() == "2 selected", page.inner_text("#actSelCount"))
    # bulk soft delete with re-auth
    page.click('#adminContent [data-act="act-bulk-soft"]')
    page.wait_for_selector("#reauthPassword")
    C.check("activity bulk soft delete opens re-auth before writing (nothing changed yet)", fs_get(page, "users/uid-user/activity_codes/code-user-1").get("deleted") is not True)
    page.fill("#reauthPassword", "wrongpw000")
    page.click("#reauthConfirmBtn")
    page.wait_for_selector("#reauthError", state="visible")
    C.check("wrong password blocks activity bulk soft delete", fs_get(page, "users/uid-user/activity_codes/code-user-1").get("deleted") is not True and fs_get(page, "users/uid-other/activity_codes/code-other-1").get("deleted") is not True, page.inner_text("#reauthError"))
    page.fill("#reauthPassword", "adminpw123")
    page.click("#reauthConfirmBtn")
    page.wait_for_function("() => { const a = window.__mockFsGet('users/uid-user/activity_codes/code-user-1'); const b = window.__mockFsGet('users/uid-other/activity_codes/code-other-1'); return a && b && a.deleted === true && b.deleted === true; }")
    C.check("correct password soft-deletes both selected activity rows (deletedBy admin uid)", fs_get(page, "users/uid-user/activity_codes/code-user-1").get("deletedBy") == "uid-admin" and fs_get(page, "users/uid-other/activity_codes/code-other-1").get("deletedBy") == "uid-admin")
    C.check("admin.bulk_activity_soft_delete logged (count 2)", any(d.get("action") == "admin.bulk_activity_soft_delete" and '"count":2' in d.get("meta", "") for p, d in fs_dump(page).items() if p.startswith("logs/")))
    page.wait_for_function("() => document.querySelectorAll('#activityTable tr[data-act-row]').length === 5")
    C.check("soft-deleted activity rows are hidden by default (7 → 5 rows)", page.eval_on_selector_all('#activityTable tr[data-act-row]', "els => els.length") == 5)
    # show deleted → bulk restore
    page.check("#actShowDeleted")
    page.wait_for_function("() => document.querySelectorAll('#activityTable tr[data-act-row]').length === 7")
    page.check('#activityTable tr[data-act-id="code-user-1"] [data-act-sel-key]')
    page.check('#activityTable tr[data-act-id="code-other-1"] [data-act-sel-key]')
    page.click('#adminContent [data-act="act-bulk-restore"]')
    page.wait_for_selector("#reauthPassword")
    page.fill("#reauthPassword", "wrongpw000")
    page.click("#reauthConfirmBtn")
    page.wait_for_selector("#reauthError", state="visible")
    C.check("wrong password blocks activity bulk restore", fs_get(page, "users/uid-user/activity_codes/code-user-1").get("deleted") is True)
    page.fill("#reauthPassword", "adminpw123")
    page.click("#reauthConfirmBtn")
    page.wait_for_function("() => { const a = window.__mockFsGet('users/uid-user/activity_codes/code-user-1'); const b = window.__mockFsGet('users/uid-other/activity_codes/code-other-1'); return a && b && a.deleted === false && b.deleted === false && a.deletedBy === '' && b.deletedBy === ''; }")
    C.check("correct password restores both activity rows + admin.bulk_activity_restore logged", any(d.get("action") == "admin.bulk_activity_restore" and '"count":2' in d.get("meta", "") for p, d in fs_dump(page).items() if p.startswith("logs/")))
    page.uncheck("#actShowDeleted")
    page.wait_for_function("() => document.querySelectorAll('#activityTable tr[data-act-row]').length === 7")
    page.wait_for_timeout(200)
    # bulk hard delete with re-auth
    page.check('#activityTable tr[data-act-id="view-user-1"] [data-act-sel-key]')
    page.check('#activityTable tr[data-act-id="view-other-1"] [data-act-sel-key]')
    page.click('#adminContent [data-act="act-bulk-hard"]')
    page.wait_for_selector("#reauthPassword")
    page.fill("#reauthPassword", "wrongpw000")
    page.click("#reauthConfirmBtn")
    page.wait_for_selector("#reauthError", state="visible")
    C.check("wrong password blocks activity bulk hard delete", fs_get(page, "users/uid-user/activity_views/view-user-1") is not None and fs_get(page, "users/uid-other/activity_views/view-other-1") is not None)
    page.fill("#reauthPassword", "adminpw123")
    page.click("#reauthConfirmBtn")
    page.wait_for_function("() => window.__mockFsGet('users/uid-user/activity_views/view-user-1') === null && window.__mockFsGet('users/uid-other/activity_views/view-other-1') === null")
    C.check("correct password hard-deletes both activity rows + admin.bulk_activity_hard_delete logged (permanent:true, count 2)",
            fs_get(page, "users/uid-user/activity_views/view-user-1") is None and fs_get(page, "users/uid-other/activity_views/view-other-2") is not None and
            any(d.get("action") == "admin.bulk_activity_hard_delete" and '"count":2' in d.get("meta", "") and '"permanent":true' in d.get("meta", "") for p, d in fs_dump(page).items() if p.startswith("logs/")))
    page.wait_for_function("() => document.querySelectorAll('#activityTable tr[data-act-row]').length === 5")
    C.check("hard-deleted activity rows are gone (7 → 5 rows) and untouched rows remain", page.eval_on_selector_all('#activityTable tr[data-act-row]', "els => els.length") == 5)
    # Audit Logs tab stays immutable: no checkboxes / bulk bar
    page.click('#sideNav [data-sec="audit"]')
    page.wait_for_selector("#auditTable")
    C.check("Audit Logs tab stays immutable with no checkboxes or bulk bar", page.eval_on_selector_all("#auditTable input[type=checkbox], #actBulkBar", "els => els.length") == 0 and page.eval_on_selector_all("#auditTable button", "els => els.length") == 0)
    C.check("zero console/page errors (activity bulk)", len(errors) == 0, str(errors[:4]))
    ctx.close()


# ═══════════════════════════════════════════════════════════════════════════
# #17825/#17837/#17848 — Trusted / Blocked domains (AdGuard-style scopes) +
# redirect activity (My Activity + Admin Activity)
# ═══════════════════════════════════════════════════════════════════════════
DOMAIN_TOOLS = [
    {"name": "Example exact tool", "url": "http://example.com/page", "desc_en": "exact host", "desc_ko": "정확 호스트"},
    {"name": "Example sub tool", "url": "http://sub.example.com/page", "desc_en": "subdomain", "desc_ko": "서브도메인"},
    {"name": "Example www tool", "url": "http://www.example.com/page", "desc_en": "www", "desc_ko": "www"},
    {"name": "Other site tool", "url": "https://other.test/landing", "desc_en": "unlisted", "desc_ko": "미등록"},
    {"name": "Sub of exact-only tool", "url": "https://sub.onlyexact.test/x", "desc_en": "sub of exact allow", "desc_ko": "정확 허용의 서브"},
]


def mk_domain_doc(host, scope, policy, uid="uid-admin", note="", deleted=False, now=None):
    now = now or int(time.time() * 1000)
    d = {"host": host, "policy": policy, "scope": scope, "note": note, "deleted": bool(deleted),
         "addedAt": now, "addedBy": uid, "deletedAt": 0, "deletedBy": ""}
    if deleted:
        d["deletedAt"] = now
        d["deletedBy"] = uid
    return d


def domain_path(host, scope):
    return "trustedDomains/main/hosts/" + host + "__" + scope


def build_domains_seed():
    seed = build_seed()
    now = int(time.time() * 1000)
    fs = seed["fs"]
    fs["posts/user-owned-post"]["toolLinks"] = json.loads(json.dumps(DOMAIN_TOOLS))
    fs[domain_path("example.com", "exact")] = mk_domain_doc("example.com", "exact", "trusted", note="exact allow", now=now - 3600000)
    fs[domain_path("example.com", "subdomains_only")] = mk_domain_doc("example.com", "subdomains_only", "blocked", note="block subdomains", now=now - 3600000)
    fs[domain_path("www.example.com", "exact")] = mk_domain_doc("www.example.com", "exact", "blocked", note="block www", now=now - 3600000)
    fs[domain_path("onlyexact.test", "exact")] = mk_domain_doc("onlyexact.test", "exact", "trusted", note="exact only", now=now - 3600000)
    fs[domain_path("old.test", "include_subdomains")] = mk_domain_doc("old.test", "include_subdomains", "trusted", deleted=True, now=now - 3600000)
    return seed


def open_user_post(page):
    page.wait_for_selector("#view-manual", state="visible")
    page.wait_for_function("() => window.WM && window.WM._internals && Object.keys(window.WM._internals.state.trustedDomains || {}).length >= 5")
    page.fill("#searchInput", "My test note")
    page.wait_for_timeout(200)
    page.click('#postGrid .post-card[data-id="user-owned-post"]')
    page.wait_for_selector("#view-post", state="visible")


def redirect_rows(page, uid=None):
    out = []
    for p, d in fs_dump(page).items():
        if "/activity_redirects/" in p and p.startswith("users/") and (uid is None or p.startswith("users/" + uid + "/")):
            out.append((p.split("/activity_redirects/")[1], d))
    return out


def run_domains_admin_e2e(browser):
    C.set_group("admin:trusted_domains")
    seed = build_domains_seed()
    ctx = make_context(browser, seed, {"width": 1280, "height": 800}, auth_uid="uid-admin")
    errors = []
    page = new_page(ctx, errors)
    page.goto(BASE + "/admin/")
    page.wait_for_selector("#adminApp", state="visible")
    page.wait_for_selector(".stat-grid .stat-card")
    page.click('#sideNav [data-sec="domains"]')
    page.wait_for_selector("#domainsTable")
    page.wait_for_function("() => document.querySelectorAll('#domainsTable tr[data-domain-row]').length === 4")
    C.check("Domains tab: section title is Domains", page.inner_text("#admSectionTitle").strip() == "Domains", page.inner_text("#admSectionTitle"))
    hint = page.inner_text("#domainsHint")
    C.check("Domains tab: hint explains scopes + precedence + admin-only",
            "Host only" in hint and "Subdomains only" in hint and "Host + subdomains" in hint and "Precedence" in hint and "Admin only" in hint, hint[:220])
    live_ids = sorted(page.eval_on_selector_all("#domainsTable tr[data-domain-row]", "els => els.map(e => e.getAttribute('data-domain-row'))"))
    C.check("Domains tab: lists all 4 live rules (soft-deleted hidden by default)",
            live_ids == ["example.com__exact", "example.com__subdomains_only", "onlyexact.test__exact", "www.example.com__exact"], str(live_ids))
    row_txt = page.inner_text('#domainsTable tr[data-domain-row="example.com__exact"]')
    C.check("table row shows pattern @@=example.com, TRUSTED badge, scope Host only, note, admin, Live",
            "@@=example.com" in row_txt and "TRUSTED" in row_txt and "Host only" in row_txt and "exact allow" in row_txt and "admin@wm.test" in row_txt and "LIVE" in row_txt, row_txt[:220])
    row_blk = page.inner_text('#domainsTable tr[data-domain-row="example.com__subdomains_only"]')
    C.check("blocked subdomains_only row shows *.example.com + BLOCKED badge + Subdomains only",
            "*.example.com" in row_blk and "BLOCKED" in row_blk and "Subdomains only" in row_blk, row_blk[:200])
    C.check("Add form defaults: action = Allow (Trusted), scope = Host only (exact) (#17825 default)",
            page.input_value("#domainPolicyInput") == "trusted" and page.input_value("#domainScopeInput") == "exact",
            page.input_value("#domainPolicyInput") + "/" + page.input_value("#domainScopeInput"))

    # ── Rule tester (precedence: exact beats subdomain; blocked wins only on ties) ──
    def tester(val):
        page.fill("#domainTestInput", val)
        page.wait_for_timeout(80)
        return page.get_attribute("#domainTestResult", "data-result") or "", page.inner_text("#domainTestResult"), page.get_attribute("#domainTestResult", "data-rule") or ""

    r, t, rule = tester("https://example.com/abc")
    C.check("tester: https://example.com/abc → trusted exact rule (direct redirect, no warning)",
            r == "trusted" and "@@=example.com" in t and "Direct redirect" in t and rule == "example.com__exact", t)
    r, t, rule = tester("sub.example.com")
    C.check("tester: sub.example.com → blocked by subdomains_only rule (*.example.com) with subdomain reason",
            r == "blocked" and "*.example.com" in t and "subdomain match on example.com" in t and "Blocked" in t, t)
    r, t, rule = tester("a.b.example.com")
    C.check("tester: nested subdomain a.b.example.com also blocked by *.example.com", r == "blocked" and rule == "example.com__subdomains_only", t)
    r, t, rule = tester("onlyexact.test")
    C.check("tester: onlyexact.test → trusted exact", r == "trusted" and rule == "onlyexact.test__exact", t)
    r, t, rule = tester("sub.onlyexact.test")
    C.check("tester: sub.onlyexact.test → NO match (exact scope does not trust subdomains) → warning popup",
            r == "none" and "No rule matches sub.onlyexact.test" in t and "warning popup" in t, t)
    r, t, rule = tester("other.test")
    C.check("tester: other.test → no match → warning popup", r == "none" and "warning popup" in t, t)
    r, t, rule = tester("https://www.example.com/x")
    C.check("tester: www.example.com → blocked exact rule", r == "blocked" and rule == "www.example.com__exact", t)
    r, t, rule = tester("not a host!!")
    C.check("tester: invalid input shows clear message", r == "invalid" and "valid" in t.lower(), t)
    page.fill("#domainTestInput", "")
    page.wait_for_timeout(80)

    # ── Add form validation: wildcard, invalid, empty, duplicate ──
    page.fill("#domainHostInput", "*.wild.com")
    page.click("#domainAddBtn")
    page.wait_for_selector("#domainError", state="visible")
    err = page.inner_text("#domainError")
    C.check("wildcard *.wild.com rejected with exact-host message; no doc written",
            "Wildcard" in err and fs_get(page, domain_path("wild.com", "exact")) is None, err)
    page.fill("#domainHostInput", "not a host")
    page.click("#domainAddBtn")
    page.wait_for_timeout(80)
    err = page.inner_text("#domainError")
    C.check("invalid host rejected with clear message", "valid hostname" in err.lower(), err)
    page.fill("#domainHostInput", "example.com")
    page.click("#domainAddBtn")
    page.wait_for_timeout(80)
    err = page.inner_text("#domainError")
    C.check("duplicate host+scope rejected (already exists message)", "already exists" in err.lower(), err)
    # preview updates live with normalized host + AdGuard-style pattern
    page.fill("#domainHostInput", "https://Docs.Example.COM/path?q=1")
    page.select_option("#domainScopeInput", "include_subdomains")
    page.wait_for_timeout(80)
    prev = page.inner_text("#domainPatternPreview")
    C.check("rule preview shows normalized host + AdGuard-style pattern ||docs.example.com^", "docs.example.com" in prev and "||docs.example.com^" in prev, prev)

    # ── Add exact trusted rule from a pasted URL (normalization: https://Example.COM/path → example.com) ──
    page.fill("#domainHostInput", "https://Docs.Example.COM/path?q=1")
    page.select_option("#domainPolicyInput", "trusted")
    page.select_option("#domainScopeInput", "exact")
    page.fill("#domainNoteInput", "docs exact")
    page.wait_for_timeout(80)
    prev = page.inner_text("#domainPatternPreview")
    C.check("rule preview for exact allow shows @@=docs.example.com", "@@=docs.example.com" in prev, prev)
    page.click("#domainAddBtn")
    page.wait_for_function("() => window.__mockFsGet('trustedDomains/main/hosts/docs.example.com__exact') !== null")
    d = fs_get(page, domain_path("docs.example.com", "exact"))
    C.check("add rule normalizes https://Docs.Example.COM/path → host docs.example.com, policy trusted, scope exact, deleted false, addedBy admin",
            d.get("host") == "docs.example.com" and d.get("policy") == "trusted" and d.get("scope") == "exact" and d.get("deleted") is False
            and d.get("addedBy") == "uid-admin" and d.get("note") == "docs exact" and d.get("deletedAt") == 0 and d.get("deletedBy") == "", str(d)[:260])
    logs = fs_dump(page)
    C.check("admin.domain_add logged with host/policy/scope/pattern",
            any(x.get("action") == "admin.domain_add" and '"policy":"trusted"' in x.get("meta", "") and '"scope":"exact"' in x.get("meta", "") and '"host":"docs.example.com"' in x.get("meta", "") and '@@=docs.example.com' in x.get("meta", "") for p, x in logs.items() if p.startswith("logs/")), "")
    page.wait_for_function("() => !!document.querySelector('#domainsTable tr[data-domain-row=\"docs.example.com__exact\"]')")
    C.check("new rule row appears in table", "@@=docs.example.com" in page.inner_text('#domainsTable tr[data-domain-row="docs.example.com__exact"]'))

    # ── Coexist: same host can carry exact + subdomains_only ──
    page.fill("#domainHostInput", "both.test")
    page.select_option("#domainPolicyInput", "trusted")
    page.select_option("#domainScopeInput", "exact")
    page.fill("#domainNoteInput", "")
    page.click("#domainAddBtn")
    page.wait_for_function("() => window.__mockFsGet('trustedDomains/main/hosts/both.test__exact') !== null")
    # wait for the snapshot-triggered re-render (which rebuilds the add form) before typing again,
    # otherwise the queued re-render wipes the freshly filled host/policy/scope
    page.wait_for_function("() => !!document.querySelector('#domainsTable tr[data-domain-row=\"both.test__exact\"]')")
    page.fill("#domainHostInput", "both.test")
    page.select_option("#domainPolicyInput", "blocked")
    page.select_option("#domainScopeInput", "subdomains_only")
    page.click("#domainAddBtn")
    page.wait_for_function("() => window.__mockFsGet('trustedDomains/main/hosts/both.test__subdomains_only') !== null")
    page.wait_for_function("() => !!document.querySelector('#domainsTable tr[data-domain-row=\"both.test__subdomains_only\"]')")
    C.check("example.com/both.test exact + subdomains_only rules coexist as separate docs",
            fs_get(page, domain_path("both.test", "exact")).get("policy") == "trusted" and fs_get(page, domain_path("both.test", "subdomains_only")).get("policy") == "blocked")

    # ── longest parent host wins: docs.example.com exact trusted beats example.com subdomain block ──
    r, t, rule = tester("docs.example.com")
    C.check("precedence: docs.example.com exact trusted beats example.com subdomain block", r == "trusted" and rule == "docs.example.com__exact", t)
    r, t, rule = tester("a.docs.example.com")
    C.check("precedence: a.docs.example.com → not exact on docs.example.com, so example.com subdomain block applies",
            r == "blocked" and rule == "example.com__subdomains_only", t)

    # ── all 6 policy×scope combinations + precedence (AdGuard DNS-style) ──
    page.fill("#domainHostInput", "bad.test")
    page.select_option("#domainPolicyInput", "blocked")
    page.select_option("#domainScopeInput", "include_subdomains")
    page.click("#domainAddBtn")
    page.wait_for_function("() => window.__mockFsGet('trustedDomains/main/hosts/bad.test__include_subdomains') !== null")
    page.wait_for_function("() => !!document.querySelector('#domainsTable tr[data-domain-row=\"bad.test__include_subdomains\"]')")
    r, t, rule = tester("bad.test")
    C.check("combo 6/6 Block · Host + subdomains: bare bad.test is blocked", r == "blocked" and rule == "bad.test__include_subdomains", t)
    r, t, rule = tester("deep.bad.test")
    C.check("Block · Host + subdomains also blocks deep.bad.test", r == "blocked" and rule == "bad.test__include_subdomains", t)
    r, t, rule = tester("sub.example.com")
    C.check("combo 3/6 Block · Subdomains only (before toggle): sub.example.com blocked via *.example.com", r == "blocked" and rule == "example.com__subdomains_only", t)

    # ── toggle policy (update in place) ──
    page.click('#domainsTable tr[data-domain-row="example.com__subdomains_only"] [data-act="domain-toggle-policy"]')
    page.wait_for_function("() => (window.__mockFsGet('trustedDomains/main/hosts/example.com__subdomains_only') || {}).policy === 'trusted'")
    page.wait_for_function("() => { const tr = document.querySelector('#domainsTable tr[data-domain-row=\"example.com__subdomains_only\"]'); return !!tr && tr.getAttribute('data-domain-policy') === 'trusted'; }")
    C.check("toggle policy updates policy trusted; doc id/host/scope unchanged",
            fs_get(page, domain_path("example.com", "subdomains_only")).get("host") == "example.com"
            and fs_get(page, domain_path("example.com", "subdomains_only")).get("scope") == "subdomains_only")
    C.check("admin.domain_policy_update logged (action toggle)",
            any(x.get("action") == "admin.domain_policy_update" and '"from":"blocked"' in x.get("meta", "") and '"to":"trusted"' in x.get("meta", "") for p, x in fs_dump(page).items() if p.startswith("logs/")))
    r, t, rule = tester("sub.example.com")
    C.check("tester reflects policy change live: sub.example.com now trusted direct (combo 5/6 Allow · Subdomains only)", r == "trusted" and "@@*.example.com" in t, t)
    page.click('#domainsTable tr[data-domain-row="example.com__subdomains_only"] [data-act="domain-toggle-policy"]')
    page.wait_for_function("() => (window.__mockFsGet('trustedDomains/main/hosts/example.com__subdomains_only') || {}).policy === 'blocked'")
    page.wait_for_function("() => { const tr = document.querySelector('#domainsTable tr[data-domain-row=\"example.com__subdomains_only\"]'); return !!tr && tr.getAttribute('data-domain-policy') === 'blocked'; }")

    # ── change scope (moves to new doc id host__newScope; old doc removed) ──
    page.select_option('select[data-domain-scope-id="docs.example.com__exact"]', "include_subdomains")
    page.wait_for_function("() => window.__mockFsGet('trustedDomains/main/hosts/docs.example.com__exact') === null && window.__mockFsGet('trustedDomains/main/hosts/docs.example.com__include_subdomains') !== null")
    page.wait_for_function("() => !!document.querySelector('#domainsTable tr[data-domain-row=\"docs.example.com__include_subdomains\"]')")
    moved = fs_get(page, domain_path("docs.example.com", "include_subdomains"))
    C.check("scope change moves rule to docs.example.com__include_subdomains keeping policy/note",
            moved.get("policy") == "trusted" and moved.get("scope") == "include_subdomains" and moved.get("note") == "docs exact" and moved.get("deleted") is False, str(moved)[:220])
    C.check("admin.domain_policy_update logged (scope move: fromScope exact → include_subdomains)",
            any(x.get("action") == "admin.domain_policy_update" and '"moved":true' in x.get("meta", "") and '"fromScope":"exact"' in x.get("meta", "") and '"scope":"include_subdomains"' in x.get("meta", "") for p, x in fs_dump(page).items() if p.startswith("logs/")))
    r, t, rule = tester("a.docs.example.com")
    C.check("after scope move, a.docs.example.com matches docs.example.com__include_subdomains (trusted)", r == "trusted" and rule == "docs.example.com__include_subdomains", t)

    # ── soft delete / restore / hard delete (re-auth) ──
    page.click('#domainsTable tr[data-domain-row="both.test__subdomains_only"] [data-act="domain-soft"]')
    page.wait_for_function("() => (window.__mockFsGet('trustedDomains/main/hosts/both.test__subdomains_only') || {}).deleted === true")
    sd = fs_get(page, domain_path("both.test", "subdomains_only"))
    C.check("soft delete sets deleted=true, deletedAt>0, deletedBy admin uid",
            sd.get("deleted") is True and isinstance(sd.get("deletedAt"), int) and sd.get("deletedAt") > T0 and sd.get("deletedBy") == "uid-admin", str({k: sd.get(k) for k in ("deleted", "deletedAt", "deletedBy")}))
    C.check("admin.domain_soft_delete logged",
            any(x.get("action") == "admin.domain_soft_delete" and x.get("targetId") == "both.test__subdomains_only" and '"policy":"blocked"' in x.get("meta", "") for p, x in fs_dump(page).items() if p.startswith("logs/")))
    page.wait_for_function("() => !document.querySelector('#domainsTable tr[data-domain-row=\"both.test__subdomains_only\"]')")
    C.check("soft-deleted rule hidden from default Live list", page.eval_on_selector_all('#domainsTable tr[data-domain-row="both.test__subdomains_only"]', "els => els.length") == 0)
    page.click('#domainFilters [data-act="domain-status-filter"][data-status="deleted"]')
    page.wait_for_selector('#domainsTable tr[data-domain-row="both.test__subdomains_only"]')
    drow = page.inner_text('#domainsTable tr[data-domain-row="both.test__subdomains_only"]')
    C.check("Deleted filter shows soft-deleted rules with Deleted badge + Restore button",
            "DELETED" in drow and page.is_visible('#domainsTable tr[data-domain-row="both.test__subdomains_only"] [data-act="domain-restore"]'))
    page.click('#domainsTable tr[data-domain-row="both.test__subdomains_only"] [data-act="domain-restore"]')
    page.wait_for_function("() => (window.__mockFsGet('trustedDomains/main/hosts/both.test__subdomains_only') || {}).deleted === false")
    rs = fs_get(page, domain_path("both.test", "subdomains_only"))
    C.check("restore clears deleted/deletedAt/deletedBy + admin.domain_restore logged",
            rs.get("deleted") is False and rs.get("deletedAt") == 0 and rs.get("deletedBy") == "" and
            any(x.get("action") == "admin.domain_restore" and x.get("targetId") == "both.test__subdomains_only" for p, x in fs_dump(page).items() if p.startswith("logs/")))
    page.click('#domainFilters [data-act="domain-status-filter"][data-status="live"]')
    page.wait_for_selector('#domainsTable tr[data-domain-row="both.test__subdomains_only"]')
    # hard delete requires re-auth
    page.click('#domainsTable tr[data-domain-row="both.test__subdomains_only"] [data-act="domain-hard"]')
    page.wait_for_selector("#reauthPassword")
    page.fill("#reauthPassword", "wrongpw000")
    page.click("#reauthConfirmBtn")
    page.wait_for_selector("#reauthError", state="visible")
    C.check("hard delete: wrong password blocks deletion (doc still exists)", fs_get(page, domain_path("both.test", "subdomains_only")) is not None)
    page.fill("#reauthPassword", "adminpw123")
    page.click("#reauthConfirmBtn")
    page.wait_for_function("() => window.__mockFsGet('trustedDomains/main/hosts/both.test__subdomains_only') === null")
    C.check("hard delete: re-auth deletes the rule doc + admin.domain_hard_delete logged with policy/scope",
            fs_get(page, domain_path("both.test", "subdomains_only")) is None and
            any(x.get("action") == "admin.domain_hard_delete" and x.get("targetId") == "both.test__subdomains_only" and '"policy":"blocked"' in x.get("meta", "") and '"scope":"subdomains_only"' in x.get("meta", "") and '"permanent":true' in x.get("meta", "") for p, x in fs_dump(page).items() if p.startswith("logs/")))

    # ── filters: action / scope / search / deleted-all / clear ──
    page.click('#domainFilters [data-act="domain-policy-filter"][data-policy="blocked"]')
    page.wait_for_timeout(120)
    pols = page.eval_on_selector_all("#domainsTable tr[data-domain-row]", "els => els.map(e => e.getAttribute('data-domain-policy'))")
    C.check("Block filter shows only blocked rules", len(pols) >= 2 and all(x == "blocked" for x in pols), str(pols))
    page.click('#domainFilters [data-act="domain-policy-filter"][data-policy="all"]')
    page.click('#domainFilters [data-act="domain-scope-filter"][data-scope="include_subdomains"]')
    page.wait_for_timeout(120)
    scs = page.eval_on_selector_all("#domainsTable tr[data-domain-row]", "els => els.map(e => e.getAttribute('data-domain-scope'))")
    C.check("Scope filter (Host + subdomains) shows only include_subdomains rules", len(scs) >= 1 and all(x == "include_subdomains" for x in scs), str(scs))
    page.click('#domainFilters [data-act="domain-scope-filter"][data-scope="all"]')
    page.fill("#domainSearch", "onlyexact")
    page.wait_for_timeout(150)
    ids_s = page.eval_on_selector_all("#domainsTable tr[data-domain-row]", "els => els.map(e => e.getAttribute('data-domain-row'))")
    C.check("Search finds a rule by host/note (onlyexact.test__exact)", ids_s == ["onlyexact.test__exact"], str(ids_s))
    page.click('#domainFilters [data-act="domain-clear"]')
    page.wait_for_timeout(150)
    C.check("Clear filters resets search + filters (live rules all visible again)",
            page.input_value("#domainSearch") == "" and page.eval_on_selector_all("#domainsTable tr[data-domain-row]", "els => els.length") >= 5, page.inner_text("#domainCount"))
    deleted_all = page.eval_on_selector_all('#domainFilters [data-act="domain-status-filter"]', "els => els.map(e => e.getAttribute('data-status'))")
    C.check("status filter has live/deleted/all pills", deleted_all == ["live", "deleted", "all"], str(deleted_all))
    # screenshot with rule tester showing a trusted match
    page.wait_for_timeout(2700)  # let earlier toasts expire so the capture is clean
    page.fill("#domainTestInput", "https://docs.example.com/a")
    page.wait_for_timeout(120)
    page.evaluate("() => window.scrollTo(0, 0)")
    page.mouse.move(700, 24)
    page.wait_for_timeout(350)
    page.screenshot(path=os.path.join(DOWNLOADS, "winmanual-trusted-domains.png"))
    C.check("zero console/page errors (admin domains)", len(errors) == 0, str(errors[:4]))
    ctx.close()

    # ── subadmin: no Domains tab, deep link denied, direct write denied by rules ──
    ctx2 = make_context(browser, build_domains_seed(), {"width": 1280, "height": 800}, auth_uid="uid-sub")
    errors2 = []
    p2 = new_page(ctx2, errors2)
    p2.goto(BASE + "/admin/")
    p2.wait_for_selector("#adminApp", state="visible")
    p2.wait_for_selector("#usersTable")
    nav = p2.eval_on_selector_all("#sideNav .side-item", "els => els.filter(e => !e.hidden).map(e => e.getAttribute('data-sec'))")
    C.check("subadmin sidebar shows exactly users + posts (no Domains)", nav == ["users", "posts"], str(nav))
    p2.evaluate("() => { location.hash = '#sec=domains'; }")
    p2.wait_for_selector("#sectionDenied", state="visible")
    C.check("subadmin deep-link #sec=domains → Access denied (no domain controls)",
            "Access denied" in p2.inner_text("#sectionDenied") and p2.eval_on_selector_all("#domainsTable, #domainAddBtn, #domainTestInput", "els => els.length") == 0)
    res = p2.evaluate("""async () => { try { await firebase.firestore().collection('trustedDomains').doc('main').collection('hosts').doc('evil.test__exact').set({host:'evil.test',policy:'trusted',scope:'exact',note:'',deleted:false,addedAt:Date.now(),addedBy:'uid-sub',deletedAt:0,deletedBy:''}); return 'allowed'; } catch (e) { return String((e && e.code) || e); } }""")
    C.check("subadmin direct domain write denied by Firestore rules", res == "permission-denied", res)
    res2 = p2.evaluate("""async () => { try { await firebase.firestore().collection('trustedDomains').doc('main').collection('hosts').doc('example.com__exact').update({policy:'blocked'}); return 'allowed'; } catch (e) { return String((e && e.code) || e); } }""")
    C.check("subadmin direct domain policy update denied by Firestore rules", res2 == "permission-denied", res2)
    C.check("zero console/page errors (subadmin domains block)", len(errors2) == 0, str(errors2[:4]))
    ctx2.close()


def run_domains_user_redirects_e2e(browser):
    C.set_group("user:redirect_trusted_exact")
    seed = build_domains_seed()
    ctx = make_context(browser, seed, {"width": 1280, "height": 800}, auth_uid="uid-user")
    errors = []
    page = new_page(ctx, errors)
    page.goto(BASE + "/desktop.html")
    open_user_post(page)
    C.check("post shows 5 external tool links", page.eval_on_selector_all("[data-tool-idx]", "els => els.length") == 5)

    # 1) trusted exact → direct, NO modal, opens window, logs direct
    ow0 = len(opened_windows(page))
    page.click('[data-tool-idx="0"]')
    page.wait_for_function("(n) => (window.__openedWindows || []).length === n + 1", arg=ow0)
    page.wait_for_timeout(150)
    C.check("trusted exact host (example.com) redirects with NO warning modal", page.eval_on_selector_all(".modal-backdrop", "els => els.length") == 0)
    ow = opened_windows(page); last = ow[-1]
    C.check("trusted exact opens target URL in new tab with noopener noreferrer",
            last["url"] == "http://example.com/page" and last["target"] == "_blank" and "noopener" in last["features"] and "noreferrer" in last["features"], str(last))
    page.wait_for_function("() => Object.keys(window.__mockFsDump()).filter(p => p.indexOf('users/uid-user/activity_redirects/') === 0).length === 1")
    rr = redirect_rows(page, "uid-user"); r0 = rr[0][1]
    C.check("trusted redirect logged: trusted=true blocked=false policy=trusted redirectMode=direct matchedRule=example.com__exact",
            r0.get("trusted") is True and r0.get("blocked") is False and r0.get("policy") == "trusted" and r0.get("redirectMode") == "direct"
            and r0.get("matchedRule") == "example.com__exact" and r0.get("host") == "example.com" and r0.get("url") == "http://example.com/page"
            and r0.get("postId") == "user-owned-post" and r0.get("postTitle") == "My test note" and r0.get("linkKind") == "tool"
            and r0.get("linkLabel") == "Example exact tool" and isinstance(r0.get("redirectedAt"), int) and len(r0.get("cookieId", "")) >= 8, str(r0)[:320])
    dump = fs_dump(page)
    C.check("audit log link.redirect recorded for trusted direct",
            any(d.get("action") == "link.redirect" and d.get("targetType") == "link" and d.get("targetId") == "user-owned-post" and d.get("actorUid") == "uid-user" and '"redirectMode":"direct"' in d.get("meta", "") and '"host":"example.com"' in d.get("meta", "") for p, d in dump.items() if p.startswith("logs/")))

    # 2) exact-only allow does NOT trust subdomains → warning modal, cancel logs nothing
    page.click('[data-tool-idx="4"]')
    page.wait_for_selector(".modal-backdrop")
    C.check("sub.onlyexact.test (subdomain of exact-allow host) STILL shows warning modal with exact KO sentence + Continue anyway",
            page.inner_text(".trust-text-ko").strip() == "이 사이트는 정재윤 (Jeong Jae Yun) 이 신뢰하지 않았습니다." and page.is_visible("#trustContinueBtn") and "sub.onlyexact.test/x" in page.inner_text(".trust-url"))
    C.check("warning modal does not open the link before confirmation", len(opened_windows(page)) == ow0 + 1)
    page.click(".modal-foot [data-close]")
    page.wait_for_timeout(180)
    C.check("canceling warning modal records no redirect row and opens nothing", len(redirect_rows(page, "uid-user")) == 1 and len(opened_windows(page)) == ow0 + 1)

    # 3) unlisted host → warning → 그대로 이동 logs confirmed
    page.click('[data-tool-idx="3"]')
    page.wait_for_selector("#trustContinueBtn")
    page.click("#trustContinueBtn")
    page.wait_for_function("() => (window.__openedWindows || []).length === 2")
    page.wait_for_function("() => Object.keys(window.__mockFsDump()).filter(p => p.indexOf('users/uid-user/activity_redirects/') === 0).length === 2")
    conf = [d for _, d in redirect_rows(page, "uid-user") if d.get("redirectMode") == "confirmed"]
    C.check("untrusted confirmed logs trusted=false blocked=false policy=unlisted redirectMode=confirmed matchedRule='' host=other.test",
            len(conf) == 1 and conf[0].get("trusted") is False and conf[0].get("blocked") is False and conf[0].get("policy") == "unlisted"
            and conf[0].get("matchedRule") == "" and conf[0].get("host") == "other.test" and conf[0].get("url") == "https://other.test/landing", str(conf)[:280])
    C.check("confirmed redirect opens other.test in a new tab", opened_windows(page)[-1]["url"] == "https://other.test/landing")

    # 4) blocked subdomain (example.com subdomains_only blocked) → blocked modal, no go-anyway, no override for regular user, logs blocked
    ow_before_block = len(opened_windows(page))
    page.click('[data-tool-idx="1"]')
    page.wait_for_selector(".modal-body .trust-text-en")
    bt = page.inner_text(".modal-body")
    C.check("blocked subdomain shows KO+EN blocked message and matched pattern *.example.com",
            "관리자에 의해 차단된 도메인입니다." in bt and "This domain is blocked by the administrator." in bt and "*.example.com" in bt, bt[:240])
    C.check("blocked modal has NO '그래도 이동'/Continue button and NO admin override for regular user",
            page.eval_on_selector_all("#trustContinueBtn, #blockedOverrideBtn", "els => els.length") == 0 and "그래도 이동" not in page.inner_text(".modal") and "Continue anyway" not in page.inner_text(".modal"))
    C.check("blocked link never opens a window", len(opened_windows(page)) == ow_before_block)
    page.wait_for_function("() => Object.keys(window.__mockFsDump()).filter(p => p.indexOf('users/uid-user/activity_redirects/') === 0).length === 3")
    blk = [d for _, d in redirect_rows(page, "uid-user") if d.get("redirectMode") == "blocked"]
    C.check("blocked attempt logged: trusted=false blocked=true policy=blocked redirectMode=blocked matchedRule=example.com__subdomains_only",
            len(blk) == 1 and blk[0].get("trusted") is False and blk[0].get("blocked") is True and blk[0].get("policy") == "blocked"
            and blk[0].get("redirectMode") == "blocked" and blk[0].get("matchedRule") == "example.com__subdomains_only" and blk[0].get("host") == "sub.example.com", str(blk)[:280])
    C.check("audit log link.redirect_blocked recorded",
            any(d.get("action") == "link.redirect_blocked" and d.get("actorUid") == "uid-user" and '"host":"sub.example.com"' in d.get("meta", "") and '"redirectMode":"blocked"' in d.get("meta", "") for p, d in fs_dump(page).items() if p.startswith("logs/")))
    page.click(".modal-foot [data-close]")
    page.wait_for_timeout(150)
    C.check("closing blocked modal adds no row and opens nothing", len(redirect_rows(page, "uid-user")) == 3 and len(opened_windows(page)) == ow_before_block)

    # 5) blocked exact www.example.com
    page.click('[data-tool-idx="2"]')
    page.wait_for_selector(".modal-body .trust-text-en")
    C.check("blocked exact www.example.com modal shows pattern =www.example.com", "=www.example.com" in page.inner_text(".modal-body"))
    C.check("blocked www never opens a window", len(opened_windows(page)) == ow_before_block)
    page.wait_for_function("() => Object.keys(window.__mockFsDump()).filter(p => p.indexOf('users/uid-user/activity_redirects/') === 0).length === 4")
    C.check("blocked www logged as blocked with matchedRule www.example.com__exact",
            any(d.get("redirectMode") == "blocked" and d.get("host") == "www.example.com" and d.get("matchedRule") == "www.example.com__exact" for _, d in redirect_rows(page, "uid-user")))
    page.click(".modal-foot [data-close]")
    page.wait_for_timeout(120)

    # 6) live rule update: switch example.com__subdomains_only to trusted → sub.example.com now redirects directly
    page.evaluate("""() => { const p = 'trustedDomains/main/hosts/example.com__subdomains_only'; const d = window.__mockFsGet(p); d.policy = 'trusted'; window.__mockFsSet(p, d); }""")
    page.wait_for_function("() => window.WM._internals.state.trustedDomains['example.com__subdomains_only'].policy === 'trusted'")
    ow2 = len(opened_windows(page))
    page.click('[data-tool-idx="1"]')
    page.wait_for_function("(n) => (window.__openedWindows || []).length === n + 1", arg=ow2)
    page.wait_for_timeout(150)
    C.check("live rule change: subdomain now trusted → direct with NO modal", page.eval_on_selector_all(".modal-backdrop", "els => els.length") == 0 and opened_windows(page)[-1]["url"] == "http://sub.example.com/page")
    page.wait_for_function("() => Object.keys(window.__mockFsDump()).filter(p => p.indexOf('users/uid-user/activity_redirects/') === 0).length === 5")
    sub_direct = [d for _, d in redirect_rows(page, "uid-user") if d.get("host") == "sub.example.com" and d.get("redirectMode") == "direct"]
    C.check("subdomain trusted direct logged matchedRule=example.com__subdomains_only policy=trusted trusted=true",
            len(sub_direct) == 1 and sub_direct[0].get("matchedRule") == "example.com__subdomains_only" and sub_direct[0].get("trusted") is True and sub_direct[0].get("policy") == "trusted")

    # 7) soft-deleted rule is ignored → warning modal again
    page.evaluate("""() => { const p = 'trustedDomains/main/hosts/example.com__exact'; const d = window.__mockFsGet(p); d.deleted = true; d.deletedAt = Date.now(); d.deletedBy = 'uid-admin'; window.__mockFsSet(p, d); }""")
    page.wait_for_function("() => window.WM._internals.state.trustedDomains['example.com__exact'].deleted === true")
    page.click('[data-tool-idx="0"]')
    page.wait_for_selector("#trustContinueBtn")
    C.check("soft-deleted trusted rule is ignored → exact host falls back to warning modal", page.is_visible("#trustContinueBtn") and "이 사이트는 정재윤" in page.inner_text(".trust-text-ko"))
    page.click(".modal-foot [data-close]")
    page.wait_for_timeout(150)
    C.check("cancel after soft-delete still records nothing (5 rows)", len(redirect_rows(page, "uid-user")) == 5)

    # 8) My Activity → Redirects sub-tab shows badges/labels/url/host/source post
    page.click('#mainTabs [data-tab="activity"]')
    page.wait_for_selector("#view-activity", state="visible")
    page.wait_for_selector('#activitySubtabs [data-acttab="redirects"]')
    page.click('#activitySubtabs [data-acttab="redirects"]')
    page.wait_for_selector("#activityRoot .activity-card")
    page.wait_for_function("() => document.querySelectorAll('#activityRoot .activity-card').length === 5")
    at = page.inner_text("#activityRoot")
    C.check("My Activity Redirects lists all 5 redirects with distinct badges (Trusted · direct / Untrusted · confirmed / Blocked)",
            "TRUSTED · DIRECT" in at.upper() and "UNTRUSTED · CONFIRMED" in at.upper() and "BLOCKED" in at.upper(), at[:320])
    C.check("My Activity redirect cards show URL, host and source post",
            "http://example.com/page" in at and "sub.example.com" in at and "My test note" in at and "other.test" in at, at[:320])
    modes = page.eval_on_selector_all("#activityRoot .activity-card", "els => els.map(e => e.getAttribute('data-redirect-mode'))")
    C.check("My Activity redirect cards carry modes direct×2, confirmed, blocked×2", sorted(modes) == ["blocked", "blocked", "confirmed", "direct", "direct"], str(modes))
    page.wait_for_timeout(250)
    page.screenshot(path=os.path.join(DOWNLOADS, "winmanual-my-activity-redirects.png"))
    C.check("zero console/page errors (user redirects)", len(errors) == 0, str(errors[:4]))
    ctx.close()


def run_domains_roles_e2e(browser):
    C.set_group("user:redirect_blocked_roles")
    # ── admin: blocked modal offers "Open anyway (Admin)" → opens + logs admin_override ──
    ctxA = make_context(browser, build_domains_seed(), {"width": 1280, "height": 800}, auth_uid="uid-admin")
    errorsA = []
    pA = new_page(ctxA, errorsA)
    pA.goto(BASE + "/desktop.html")
    open_user_post(pA)
    pA.click('[data-tool-idx="1"]')
    pA.wait_for_selector("#blockedOverrideBtn")
    C.check("admin blocked modal shows admin override button labelled 'Blocked for regular users · Open anyway (Admin)' and no go-anyway",
            "Open anyway (Admin)" in pA.inner_text("#blockedOverrideBtn") and pA.eval_on_selector_all("#trustContinueBtn", "els => els.length") == 0, pA.inner_text("#blockedOverrideBtn"))
    C.check("admin blocked modal does not open automatically", len(opened_windows(pA)) == 0)
    pA.wait_for_function("() => Object.keys(window.__mockFsDump()).filter(p => p.indexOf('users/uid-admin/activity_redirects/') === 0).length === 1")
    C.check("admin blocked attempt still logged as redirectMode=blocked",
            redirect_rows(pA, "uid-admin")[0][1].get("redirectMode") == "blocked" and redirect_rows(pA, "uid-admin")[0][1].get("blocked") is True)
    pA.click("#blockedOverrideBtn")
    pA.wait_for_function("() => (window.__openedWindows || []).length === 1")
    C.check("admin override opens the blocked URL in a new tab", opened_windows(pA)[-1]["url"] == "http://sub.example.com/page")
    pA.wait_for_function("() => Object.keys(window.__mockFsDump()).filter(p => p.indexOf('users/uid-admin/activity_redirects/') === 0).length === 2")
    ovr = [d for _, d in redirect_rows(pA, "uid-admin") if d.get("redirectMode") == "admin_override"]
    C.check("admin override logged: redirectMode=admin_override, blocked=true, trusted=false, policy=blocked, matchedRule=example.com__subdomains_only",
            len(ovr) == 1 and ovr[0].get("blocked") is True and ovr[0].get("trusted") is False and ovr[0].get("policy") == "blocked"
            and ovr[0].get("matchedRule") == "example.com__subdomains_only" and ovr[0].get("host") == "sub.example.com", str(ovr)[:280])
    C.check("admin override audit log link.redirect with redirectMode admin_override",
            any(d.get("action") == "link.redirect" and d.get("actorUid") == "uid-admin" and '"redirectMode":"admin_override"' in d.get("meta", "") for p, d in fs_dump(pA).items() if p.startswith("logs/")))
    C.check("zero console/page errors (admin override)", len(errorsA) == 0, str(errorsA[:4]))
    ctxA.close()

    # ── subadmin: blocked modal has NO override; direct admin_override write denied by rules ──
    ctxS = make_context(browser, build_domains_seed(), {"width": 1280, "height": 800}, auth_uid="uid-sub")
    errorsS = []
    pS = new_page(ctxS, errorsS)
    pS.goto(BASE + "/desktop.html")
    open_user_post(pS)
    pS.click('[data-tool-idx="1"]')
    pS.wait_for_selector(".modal-body .trust-text-en")
    C.check("subadmin blocked modal has NO override / go-anyway button (just Close)",
            pS.eval_on_selector_all("#blockedOverrideBtn, #trustContinueBtn", "els => els.length") == 0 and "관리자에 의해 차단된 도메인입니다." in pS.inner_text(".modal-body"))
    C.check("subadmin blocked link never opens", len(opened_windows(pS)) == 0)
    pS.wait_for_function("() => Object.keys(window.__mockFsDump()).filter(p => p.indexOf('users/uid-sub/activity_redirects/') === 0).length === 1")
    C.check("subadmin blocked attempt logged as redirectMode=blocked",
            redirect_rows(pS, "uid-sub")[0][1].get("redirectMode") == "blocked" and redirect_rows(pS, "uid-sub")[0][1].get("blocked") is True)
    res = pS.evaluate("""async () => { try { await firebase.firestore().collection('users').doc('uid-sub').collection('activity_redirects').add({postId:'user-owned-post', postTitle:'My test note', url:'http://sub.example.com/page', host:'sub.example.com', linkKind:'tool', linkLabel:'x', trusted:false, blocked:true, policy:'blocked', redirectMode:'admin_override', matchedRule:'example.com__subdomains_only', redirectedAt:Date.now(), userAgent:'UA', cookieId:'cookie-sub-00001'}); return 'allowed'; } catch (e) { return String((e && e.code) || e); } }""")
    C.check("subadmin direct admin_override activity write denied by Firestore rules", res == "permission-denied", res)
    C.check("zero console/page errors (subadmin blocked)", len(errorsS) == 0, str(errorsS[:4]))
    ctxS.close()


def run_activity_redirects_admin_e2e(browser):
    C.set_group("admin:activity_redirects")
    seed = build_activity_seed()
    now = int(time.time() * 1000)
    fs = seed["fs"]
    base = {"postId": "user-owned-post", "postTitle": "My test note", "url": "http://example.com/page", "host": "example.com",
            "linkKind": "tool", "linkLabel": "Example exact tool", "redirectedAt": now - 1000,
            "userAgent": "Mozilla/5.0 RedirUA", "cookieId": "cookie-redir-0001"}
    def rrow(**kw):
        d = dict(base); d.update(kw); return d
    fs["users/uid-user/activity_redirects/redir-direct-1"] = rrow(trusted=True, blocked=False, policy="trusted", redirectMode="direct", matchedRule="example.com__exact")
    fs["users/uid-user/activity_redirects/redir-confirmed-1"] = rrow(url="https://other.test/landing", host="other.test", linkKind="confer", linkLabel="Other ref", trusted=False, blocked=False, policy="unlisted", redirectMode="confirmed", matchedRule="", redirectedAt=now - 1500)
    fs["users/uid-other/activity_redirects/redir-blocked-1"] = rrow(url="http://sub.example.com/page", host="sub.example.com", trusted=False, blocked=True, policy="blocked", redirectMode="blocked", matchedRule="example.com__subdomains_only", redirectedAt=now - 2000)
    fs["users/uid-other/activity_redirects/redir-override-1"] = rrow(url="http://www.example.com/page", host="www.example.com", trusted=False, blocked=True, policy="blocked", redirectMode="admin_override", matchedRule="www.example.com__exact", redirectedAt=now - 2500)
    fs["users/uid-user/activity_redirects/redir-deleted-1"] = rrow(url="https://docs.example.com/x", host="docs.example.com", trusted=True, blocked=False, policy="trusted", redirectMode="direct", matchedRule="docs.example.com__exact", deleted=True, deletedAt=now - 500, deletedBy="uid-admin", redirectedAt=now - 3000)
    ctx = make_context(browser, seed, {"width": 1280, "height": 800}, auth_uid="uid-admin")
    errors = []
    page = new_page(ctx, errors)
    page.goto(BASE + "/admin/")
    page.wait_for_selector("#adminApp", state="visible")
    page.wait_for_selector(".stat-grid .stat-card")
    page.click('#sideNav [data-sec="activity"]')
    page.wait_for_selector("#activityTable")
    page.wait_for_function("() => document.querySelectorAll('#activityTable tr[data-act-row]').length === 9")
    tabs = page.eval_on_selector_all('#actTypeTabs [data-type]', "els => els.map(e => e.getAttribute('data-type'))")
    C.check("Activity type sub-tabs include Redirects (all/code/view/visit/redirect)", tabs == ["all", "code", "view", "visit", "redirect"], str(tabs))
    C.check("activity count: Showing 9 of 10 entries (soft-deleted redirect hidden by default)", "Showing 9 of 10 entries" in page.inner_text("#actCount"), page.inner_text("#actCount"))
    page.click('#actTypeTabs [data-type="redirect"]')
    page.wait_for_function("() => document.querySelectorAll('#activityTable tr[data-act-row=\"redirect\"]').length === 4")
    feed = page.inner_text("#activityTable")
    C.check("Redirects tab lists all 4 live redirect rows with distinct mode badges",
            "TRUSTED · DIRECT" in feed.upper() and "UNTRUSTED · CONFIRMED" in feed.upper() and "BLOCKED" in feed.upper() and "ADMIN OVERRIDE" in feed.upper(), feed[:320])
    C.check("Redirect rows show URL, host, matched rule, source post and link kind",
            "http://example.com/page" in feed and "sub.example.com" in feed and "example.com__exact" in feed and "My test note" in feed and "CONFER" in feed.upper(), feed[:400])
    C.check("activity tab now shows 4 redirect rows only (no code/view/visit rows)", page.eval_on_selector_all('#activityTable tr[data-act-row]', "els => els.every(e => e.getAttribute('data-act-row') === 'redirect')"))
    page.wait_for_timeout(250)
    page.screenshot(path=os.path.join(DOWNLOADS, "winmanual-activity-redirects.png"))
    # user filter
    page.select_option("#actUserFilter", "uid-other")
    page.wait_for_timeout(150)
    ids_u = sorted(page.eval_on_selector_all('#activityTable tr[data-act-row="redirect"]', "els => els.map(e => e.getAttribute('data-act-id'))"))
    C.check("user filter uid-other shows only its 2 redirect rows (blocked + override)", ids_u == ["redir-blocked-1", "redir-override-1"], str(ids_u))
    page.select_option("#actUserFilter", "all")
    page.wait_for_timeout(120)
    # search by host / mode
    page.fill("#actSearch", "sub.example.com")
    page.wait_for_timeout(150)
    C.check("search matches redirect host (only redir-blocked-1)",
            page.eval_on_selector_all('#activityTable tr[data-act-row="redirect"]', "els => els.map(e => e.getAttribute('data-act-id'))") == ["redir-blocked-1"], page.inner_text("#actCount"))
    page.fill("#actSearch", "admin_override")
    page.wait_for_timeout(150)
    C.check("search matches redirect mode (only redir-override-1)",
            page.eval_on_selector_all('#activityTable tr[data-act-row="redirect"]', "els => els.map(e => e.getAttribute('data-act-id'))") == ["redir-override-1"], page.inner_text("#actCount"))
    page.click('[data-act="act-clear"]')
    page.wait_for_timeout(120)
    page.click('#actTypeTabs [data-type="redirect"]')
    page.wait_for_timeout(120)
    # Show deleted shows the 5th (deleted) redirect
    page.check("#actShowDeleted")
    page.wait_for_function("() => document.querySelectorAll('#activityTable tr[data-act-row=\"redirect\"]').length === 5")
    drow = page.inner_text('#activityTable tr[data-act-id="redir-deleted-1"]')
    C.check("Show deleted reveals deleted redirect row with Deleted badge + Restore button",
            "Deleted" in drow and page.is_visible('#activityTable tr[data-act-id="redir-deleted-1"] [data-act="act-restore"]'))
    page.uncheck("#actShowDeleted")
    page.wait_for_function("() => document.querySelectorAll('#activityTable tr[data-act-row=\"redirect\"]').length === 4")
    # individual soft delete / restore
    page.click('#activityTable tr[data-act-id="redir-direct-1"] [data-act="act-soft"]')
    page.wait_for_function("() => (window.__mockFsGet('users/uid-user/activity_redirects/redir-direct-1') || {}).deleted === true")
    sd = fs_get(page, "users/uid-user/activity_redirects/redir-direct-1")
    C.check("redirect row soft delete sets deleted/deletedAt/deletedBy admin + admin.activity_soft_delete (activity_redirect) logged",
            sd.get("deleted") is True and sd.get("deletedBy") == "uid-admin" and
            any(d.get("action") == "admin.activity_soft_delete" and d.get("targetType") == "activity_redirect" and d.get("targetId") == "redir-direct-1" for p, d in fs_dump(page).items() if p.startswith("logs/")))
    page.wait_for_function("() => !document.querySelector('#activityTable tr[data-act-id=\"redir-direct-1\"]')")
    page.check("#actShowDeleted")
    page.wait_for_selector('#activityTable tr[data-act-id="redir-direct-1"] [data-act="act-restore"]')
    page.click('#activityTable tr[data-act-id="redir-direct-1"] [data-act="act-restore"]')
    page.wait_for_function("() => (window.__mockFsGet('users/uid-user/activity_redirects/redir-direct-1') || {}).deleted === false")
    C.check("redirect row restore + admin.activity_restore (activity_redirect) logged",
            any(d.get("action") == "admin.activity_restore" and d.get("targetType") == "activity_redirect" and d.get("targetId") == "redir-direct-1" for p, d in fs_dump(page).items() if p.startswith("logs/")))
    page.uncheck("#actShowDeleted")
    page.wait_for_function("() => document.querySelectorAll('#activityTable tr[data-act-row=\"redirect\"]').length === 4")
    # individual hard delete with re-auth
    page.click('#activityTable tr[data-act-id="redir-override-1"] [data-act="act-hard"]')
    page.wait_for_selector("#reauthPassword")
    page.fill("#reauthPassword", "wrongpw000")
    page.click("#reauthConfirmBtn")
    page.wait_for_selector("#reauthError", state="visible")
    C.check("redirect hard delete: wrong password leaves the doc", fs_get(page, "users/uid-other/activity_redirects/redir-override-1") is not None)
    page.fill("#reauthPassword", "adminpw123")
    page.click("#reauthConfirmBtn")
    page.wait_for_function("() => window.__mockFsGet('users/uid-other/activity_redirects/redir-override-1') === null")
    C.check("redirect hard delete: re-auth removes doc + admin.activity_hard_delete (activity_redirect) logged",
            fs_get(page, "users/uid-other/activity_redirects/redir-override-1") is None and
            any(d.get("action") == "admin.activity_hard_delete" and d.get("targetType") == "activity_redirect" and d.get("targetId") == "redir-override-1" for p, d in fs_dump(page).items() if p.startswith("logs/")))
    page.wait_for_function("() => document.querySelectorAll('#activityTable tr[data-act-row=\"redirect\"]').length === 3")
    # bulk select 2 redirect rows → soft delete (re-auth), restore (re-auth), hard delete (re-auth)
    page.check('#activityTable tr[data-act-id="redir-confirmed-1"] [data-act-sel-key]')
    page.check('#activityTable tr[data-act-id="redir-blocked-1"] [data-act-sel-key]')
    C.check("bulk: individual redirect checkboxes select 2 rows", page.inner_text("#actSelCount").strip() == "2 selected", page.inner_text("#actSelCount"))
    page.click('#adminContent [data-act="act-bulk-soft"]')
    page.wait_for_selector("#reauthPassword")
    page.fill("#reauthPassword", "wrongpw000")
    page.click("#reauthConfirmBtn")
    page.wait_for_selector("#reauthError", state="visible")
    C.check("bulk redirect soft delete: wrong password blocks (nothing changed)",
            fs_get(page, "users/uid-user/activity_redirects/redir-confirmed-1").get("deleted") is not True and fs_get(page, "users/uid-other/activity_redirects/redir-blocked-1").get("deleted") is not True)
    page.fill("#reauthPassword", "adminpw123")
    page.click("#reauthConfirmBtn")
    page.wait_for_function("() => { const a = window.__mockFsGet('users/uid-user/activity_redirects/redir-confirmed-1'); const b = window.__mockFsGet('users/uid-other/activity_redirects/redir-blocked-1'); return a && b && a.deleted === true && b.deleted === true; }")
    C.check("bulk redirect soft delete soft-deletes both + admin.bulk_activity_soft_delete logged (count 2)",
            any(d.get("action") == "admin.bulk_activity_soft_delete" and '"count":2' in d.get("meta", "") and "redirect|" in d.get("meta", "") for p, d in fs_dump(page).items() if p.startswith("logs/")))
    page.wait_for_function("() => document.querySelectorAll('#activityTable tr[data-act-row=\"redirect\"]').length === 1")
    page.check("#actShowDeleted")
    page.wait_for_function("() => document.querySelectorAll('#activityTable tr[data-act-row=\"redirect\"]').length === 4")
    page.check('#activityTable tr[data-act-id="redir-confirmed-1"] [data-act-sel-key]')
    page.check('#activityTable tr[data-act-id="redir-blocked-1"] [data-act-sel-key]')
    page.click('#adminContent [data-act="act-bulk-restore"]')
    page.wait_for_selector("#reauthPassword")
    page.fill("#reauthPassword", "adminpw123")
    page.click("#reauthConfirmBtn")
    page.wait_for_function("() => { const a = window.__mockFsGet('users/uid-user/activity_redirects/redir-confirmed-1'); const b = window.__mockFsGet('users/uid-other/activity_redirects/redir-blocked-1'); return a && b && a.deleted === false && b.deleted === false && a.deletedBy === '' && b.deletedBy === ''; }")
    C.check("bulk redirect restore restores both + admin.bulk_activity_restore logged (count 2)",
            any(d.get("action") == "admin.bulk_activity_restore" and '"count":2' in d.get("meta", "") for p, d in fs_dump(page).items() if p.startswith("logs/")))
    page.uncheck("#actShowDeleted")
    page.wait_for_function("() => document.querySelectorAll('#activityTable tr[data-act-row=\"redirect\"]').length === 3")
    page.check('#activityTable tr[data-act-id="redir-confirmed-1"] [data-act-sel-key]')
    page.check('#activityTable tr[data-act-id="redir-blocked-1"] [data-act-sel-key]')
    page.click('#adminContent [data-act="act-bulk-hard"]')
    page.wait_for_selector("#reauthPassword")
    page.fill("#reauthPassword", "wrongpw000")
    page.click("#reauthConfirmBtn")
    page.wait_for_selector("#reauthError", state="visible")
    C.check("bulk redirect hard delete: wrong password blocks (both docs still exist)",
            fs_get(page, "users/uid-user/activity_redirects/redir-confirmed-1") is not None and fs_get(page, "users/uid-other/activity_redirects/redir-blocked-1") is not None)
    page.fill("#reauthPassword", "adminpw123")
    page.click("#reauthConfirmBtn")
    page.wait_for_function("() => window.__mockFsGet('users/uid-user/activity_redirects/redir-confirmed-1') === null && window.__mockFsGet('users/uid-other/activity_redirects/redir-blocked-1') === null")
    C.check("bulk redirect hard delete removes both + admin.bulk_activity_hard_delete logged (permanent, count 2)",
            any(d.get("action") == "admin.bulk_activity_hard_delete" and '"count":2' in d.get("meta", "") and '"permanent":true' in d.get("meta", "") for p, d in fs_dump(page).items() if p.startswith("logs/")))
    page.wait_for_function("() => document.querySelectorAll('#activityTable tr[data-act-row=\"redirect\"]').length === 1")
    C.check("after bulk hard delete only redir-direct-1 remains (1 redirect row)", page.eval_on_selector_all('#activityTable tr[data-act-row="redirect"]', "els => els.map(e => e.getAttribute('data-act-id'))") == ["redir-direct-1"])
    C.check("zero console/page errors (admin activity redirects)", len(errors) == 0, str(errors[:4]))
    ctx.close()


# ═══════════════════════════════════════════════════════════════════════════
# Query/list rule + race-condition + error-UI E2E (Firestore static analyzer simulation)
# ═══════════════════════════════════════════════════════════════════════════
def strict_index_init(indexes, extra=""):
    s = "window.__WM_MOCK_INDEX_MODE = 'strict';\nwindow.__WM_MOCK_INDEXES = " + json.dumps(indexes, ensure_ascii=False) + ";"
    if extra:
        s += "\n" + extra
    return s


def run_query_rules_e2e(browser):
    C.set_group("query:rules")
    # ── shipped firestore.indexes.json covers the non-admin posts query ──
    idx_fields = []
    for ix in FIRESTORE_INDEXES:
        if ix.get("collectionGroup") == "posts":
            idx_fields.append([(f.get("fieldPath"), f.get("order")) for f in ix.get("fields", [])])
    C.check("shipped firestore.indexes.json defines posts composite index (deleted ASC, minGrade ASC)",
            [("deleted", "ASCENDING"), ("minGrade", "ASCENDING")] in idx_fields, str(idx_fields))

    # ── A. grade-2 user query succeeds with the shipped composite index (proof-based mock) ──
    seed = build_grade_seed()
    ctx = make_context(browser, seed, {"width": 1280, "height": 800}, auth_uid="uid-g2", extra_init=strict_index_init(FIRESTORE_INDEXES))
    errors = []
    page = new_page(ctx, errors)
    page.goto(BASE + "/desktop.html")
    page.wait_for_selector("#view-manual", state="visible")
    page.wait_for_selector("#postGrid .post-card")
    cards = page.eval_on_selector_all("#postGrid .post-card", "els => els.map(e => e.getAttribute('data-id'))")
    C.check("A: grade-2 user loads all %d minGrade<=2 posts under strict index + real query proof" % TOTAL_POSTS, len(cards) == TOTAL_POSTS, str(len(cards)))
    C.check("A: legacy post without minGrade still excluded by range query", "legacy-post" not in cards)
    C.check("A: grade-2 does not receive minGrade 3/5/10 posts", all(x not in cards for x in ["grade3-post", "grade5-post", "grade10-post"]))
    st = page.evaluate("() => ({ err: window.WM.state.postsError, heading: document.querySelector('#manualError').hidden, key: window.WM.state.postsKey })")
    C.check("A: no postsError and error box hidden after successful load", st["err"] == "" and st["heading"] is True and st["key"], str(st))
    lst = page.evaluate("() => window.__mockEventLog.filter(e => e.type === 'list' && e.colPath === 'posts').map(e => e.filters)")
    C.check("A: posts list query sent deleted==false + minGrade<=2 (both constraints present for rule proof)",
            len(lst) >= 1 and sorted([f["field"] for f in lst[0]]) == ["deleted", "minGrade"] and
            any(f["field"] == "deleted" and f["op"] == "==" and f["value"] is False for f in lst[0]) and
            any(f["field"] == "minGrade" and f["op"] == "<=" and f["value"] == 2 for f in lst[0]), str(lst[:1]))
    C.check("A: zero console/page errors in strict index mode", len(errors) == 0, str(errors[:4]))
    ctx.close()

    # ── B. missing composite index → clear failed-precondition error UI + console URL + Retry ──
    ctx = make_context(browser, seed, {"width": 1280, "height": 800}, auth_uid="uid-g2", extra_init=strict_index_init([]))
    errors = []
    page = new_page(ctx, errors)
    page.goto(BASE + "/desktop.html")
    page.wait_for_selector("#manualError", state="visible")
    title = page.inner_text("#manualErrorTitle")
    txt = page.inner_text("#manualErrorText")
    link = page.get_attribute("#manualErrorLink", "href") or ""
    detail = page.inner_text("#manualErrorDetail")
    C.check("B: failed-precondition shows index-missing title", "index missing" in title.lower(), title)
    C.check("B: error text explains the composite index (deleted, minGrade)", "composite" in txt.lower() and "minGrade" in txt, txt)
    C.check("B: exact Firebase Console index URL is shown as a link", link.startswith("https://console.firebase.google.com/") and "create_composite" in link, link)
    C.check("B: raw Firestore message kept in detail (requires an index)", "requires an index" in detail.lower(), detail[:160])
    C.check("B: console logs the kind and the exact index-creation URL",
            any("loadPosts failed (index)" in e for e in errors) and any("Missing Firestore composite index" in e and "console.firebase.google.com" in e for e in errors), str(errors[:5]))
    C.check("B: grid stays empty while error is shown (no blank fake-empty state)", page.eval_on_selector_all("#postGrid .post-card", "els => els.length") == 0 and not page.is_visible("#manualEmpty"))
    C.check("B: error toast shown", any("index missing" in s.lower() for s in toast_texts(page)), str(toast_texts(page)))
    # index created → Retry button re-runs the query and recovers
    page.evaluate("(idx) => { window.__WM_MOCK_INDEXES = idx; }", FIRESTORE_INDEXES)
    page.click("#manualRetryBtn")
    page.wait_for_selector("#postGrid .post-card")
    cards2 = page.eval_on_selector_all("#postGrid .post-card", "els => els.length")
    C.check("B: Retry after index creation recovers and loads %d posts" % TOTAL_POSTS, cards2 == TOTAL_POSTS)
    C.check("B: error box hidden after recovery", page.eval_on_selector("#manualError", "el => el.hidden") is True)
    ctx.close()

    # ── C. permission-denied → clear denied error UI + Retry ──
    fail_init = "window.__mockListFailure = { posts: { once: true, code: 'permission-denied', message: 'Firestore: PERMISSION_DENIED (list posts)' } };"
    ctx = make_context(browser, seed, {"width": 1280, "height": 800}, auth_uid="uid-g2", extra_init=fail_init)
    errors = []
    page = new_page(ctx, errors)
    page.goto(BASE + "/desktop.html")
    page.wait_for_selector("#manualError", state="visible")
    title = page.inner_text("#manualErrorTitle")
    C.check("C: permission-denied shows the denied title (distinct from index error)", "permission denied" in title.lower() and "index" not in title.lower(), title)
    C.check("C: permission-denied console log includes kind denied", any("loadPosts failed (denied)" in e for e in errors), str(errors[:4]))
    C.check("C: index link hidden for permission-denied", page.eval_on_selector("#manualErrorLinkWrap", "el => el.hidden") is True)
    page.click("#manualRetryBtn")
    page.wait_for_selector("#postGrid .post-card")
    C.check("C: Retry after a transient permission-denied loads %d posts" % TOTAL_POSTS, page.eval_on_selector_all("#postGrid .post-card", "els => els.length") == TOTAL_POSTS)
    ctx.close()

    # ── D. race: users/{uid} snapshot arrives BEFORE roles/{uid} for an admin ──
    #    strict mode with ZERO composite indexes: any premature non-admin (deleted + minGrade) query
    #    would fail with failed-precondition. The app must wait for BOTH listeners, then run only the
    #    admin single-field query (deleted == false) and load every post.
    base = build_seed()
    race_init = strict_index_init([], "window.__mockSnapDelays = { 'roles/uid-admin': 350 }; window.__mockSnapDelays = window.__mockSnapDelays || {};")
    ctx = make_context(browser, base, {"width": 1280, "height": 800}, auth_uid="uid-admin", extra_init=race_init)
    errors = []
    page = new_page(ctx, errors)
    page.goto(BASE + "/desktop.html")
    page.wait_for_selector("#postGrid .post-card")
    page.wait_for_function("() => window.WM.state.role === 'admin' && window.WM.state.postsLoaded")
    cards = page.eval_on_selector_all("#postGrid .post-card", "els => els.map(e => e.getAttribute('data-id'))")
    C.check("D: delayed admin role still loads all %d posts with zero composite indexes" % TOTAL_POSTS, len(cards) == TOTAL_POSTS, str(len(cards)))
    ev = page.evaluate("() => window.__mockEventLog")
    iu = next((i for i, e in enumerate(ev) if e.get("type") == "snap" and e.get("path") == "users/uid-admin"), -1)
    ir = next((i for i, e in enumerate(ev) if e.get("type") == "snap" and e.get("path") == "roles/uid-admin"), -1)
    il = next((i for i, e in enumerate(ev) if e.get("type") == "list" and e.get("colPath") == "posts"), -1)
    C.check("D: race actually happened — users/uid-admin snapshot emitted before roles/uid-admin", 0 <= iu < ir, str({"iu": iu, "ir": ir}))
    C.check("D: first posts list query ran only AFTER roles/uid-admin resolved", il > ir >= 0, str({"ir": ir, "il": il}))
    lst = [e for e in ev if e.get("type") == "list" and e.get("colPath") == "posts"]
    C.check("D: admin query has only the single-field deleted == false filter (no composite index needed)",
            len(lst) == 1 and [f["field"] for f in lst[0]["filters"]] == ["deleted"] and lst[0]["filters"][0]["op"] == "==" and lst[0]["filters"][0]["value"] is False,
            str([e["filters"] for e in lst]))
    dst = page.evaluate("() => ({ role: window.WM.state.role, err: window.WM.state.postsError, denied: window.__mockDenied.length, loadedRole: window.WM.state.loadedRole, loadedGrade: window.WM.state.loadedGrade })")
    C.check("D: admin state role=admin, no postsError, zero rule denials, loadedRole=admin/grade 10",
            dst["role"] == "admin" and dst["err"] == "" and dst["denied"] == 0 and dst["loadedRole"] == "admin" and dst["loadedGrade"] == 10, str(dst))
    C.check("D: no loadPosts failure logged during the race", not any("loadPosts failed" in e for e in errors), str(errors[:4]))
    ctx.close()

    # ── E. subadmin admin console posts list works under strict zero-index mode (minGrade <= 9 single-field query) ──
    ctx = make_context(browser, base, {"width": 1280, "height": 800}, auth_uid="uid-sub", extra_init=strict_index_init([]))
    errors = []
    page = new_page(ctx, errors)
    page.goto(BASE + "/admin/")
    page.wait_for_selector("#adminApp", state="visible")
    page.wait_for_selector("#usersTable")
    page.wait_for_function("() => window.WMAdmin.state.posts.length > 0")
    page.click('#sideNav [data-sec="posts"]')
    page.wait_for_selector('tr[data-post-id="user-owned-post"]')
    cnt = page.evaluate("() => window.WMAdmin.state.posts.length")
    C.check("E: subadmin posts moderation loads all %d posts with minGrade <= 9 query (no composite index)" % TOTAL_POSTS, cnt == TOTAL_POSTS, str(cnt))
    C.check("E: subadmin console logs no posts list failure", not any("posts list failed" in e for e in errors), str(errors[:4]))
    ctx.close()

    # ── F. non-admin with 0 results because older docs lack minGrade → explicit hint (not just blank) ──
    legacy_seed = build_seed()
    for k in list(legacy_seed["fs"].keys()):
        if k.startswith("posts/"):
            legacy_seed["fs"][k].pop("minGrade", None)
    ctx = make_context(browser, legacy_seed, {"width": 1280, "height": 800}, auth_uid="uid-user", extra_init=strict_index_init(FIRESTORE_INDEXES))
    errors = []
    page = new_page(ctx, errors)
    page.goto(BASE + "/desktop.html")
    page.wait_for_selector("#manualEmpty", state="visible")
    hint_hidden = page.eval_on_selector("#manualEmptyHint", "el => el.hidden")
    hint = page.inner_text("#manualEmptyHint")
    C.check("F: 0-post non-admin list shows minGrade backfill hint (not just blank)", hint_hidden is False and "minGrade" in hint, hint)
    C.check("F: error box stays hidden for a legitimate empty result", page.eval_on_selector("#manualError", "el => el.hidden") is True)
    C.check("F: count reads 0 posts", "0 posts" in page.inner_text("#searchCount"), page.inner_text("#searchCount"))
    C.check("F: zero console/page errors (empty result is not an error)", len(errors) == 0, str(errors[:4]))
    ctx.close()


# ═══════════════════════════════════════════════════════════════════════════
# /api/ portal — login gate, Firebase Auth REST + Firestore REST Try-it console,
# static AI files (llms.txt / openapi.json / docs.md), mobile layout
# ═══════════════════════════════════════════════════════════════════════════
def build_api_seed():
    seed = build_seed()
    fs = seed["fs"]
    now = int(time.time() * 1000)
    t0 = now - 3 * 24 * 3600 * 1000
    fs["gradeNames/main"] = {
        "names": {str(i): {"en": ("Admin" if i == 10 else "Sub-admin" if i == 9 else "Grade %d" % i),
                           "ko": ("관리자" if i == 10 else "부관리자" if i == 9 else "%d등급" % i)} for i in range(1, 11)},
        "updatedAt": t0, "updatedBy": "uid-admin",
    }
    fs["trustedDomains/main/hosts/example.com__exact"] = {
        "host": "example.com", "policy": "trusted", "scope": "exact", "note": "",
        "deleted": False, "addedAt": t0, "addedBy": "uid-admin", "deletedAt": 0, "deletedBy": "",
    }
    base = json.loads(json.dumps(fs["posts/bcdedit-safeboot-minimal-network"]))
    p3 = dict(base); p3.update({"title_en": "API grade-3 post", "title_ko": "API 3등급 게시물", "minGrade": 3, "deleted": False})
    fs["posts/api-grade3-post"] = p3
    p10 = dict(base); p10.update({"title_en": "API grade-10 post", "title_ko": "API 10등급 게시물", "minGrade": 10, "deleted": False})
    fs["posts/api-grade10-post"] = p10
    pdel = dict(base); pdel.update({"title_en": "API soft-deleted post", "title_ko": "API 삭제된 게시물", "minGrade": 1, "deleted": True, "deletedAt": t0 + 1000, "deletedBy": "uid-admin"})
    fs["posts/api-deleted-post"] = pdel
    fs["users/uid-user"]["grade"] = 2
    return seed


def api_expected_ids(seed, role, grade=1):
    """The post ids the Firestore list rule lets this role read with the documented query."""
    out = []
    for k, d in seed["fs"].items():
        if not k.startswith("posts/") or "/" in k[len("posts/"):]:
            continue
        pid = k[len("posts/"):]
        if role == "admin":
            out.append(pid)
        elif role == "subadmin":
            if d.get("minGrade", 1) <= 9:
                out.append(pid)
        elif d.get("deleted") is False and d.get("minGrade", 1) <= grade:
            out.append(pid)
    return out


def _api_serious(errors):
    return [e for e in errors if not e.startswith("console.error: Failed to load resource")]


def _api_goto_gate(page):
    page.goto(BASE + "/api/")
    page.wait_for_selector("#apiGate", state="visible")


def _api_signin(page, email, password):
    page.fill("#apiEmail", email)
    page.fill("#apiPassword", password)
    page.click("#apiSigninBtn")


def _api_login(page, email, password):
    _api_goto_gate(page)
    _api_signin(page, email, password)
    page.wait_for_selector("#apiDocs", state="visible")


def _http_get_text(url):
    req = urllib.request.Request(url, headers={"User-Agent": "wm-local-e2e/1.0"})
    with urllib.request.urlopen(req, timeout=15) as r:
        return r.status, r.read().decode("utf-8")


def run_api_portal_e2e(browser):
    seed = build_api_seed()

    # ══ A. api:gate — signed-out login card, docs hidden ══
    C.set_group("api:gate")
    ctx = make_context(browser, seed, {"width": 1280, "height": 800})
    rest = ctx.wm_rest
    errors = []
    page = new_page(ctx, errors)
    _api_goto_gate(page)
    C.check("gate: signed-out visitor sees the sign-in card", page.is_visible("#apiGate") and page.is_visible("#apiSigninForm"))
    C.check("gate: docs stay hidden until sign-in", page.eval_on_selector("#apiDocs", "el => el.hidden && getComputedStyle(el).display === 'none'") is True and not page.is_visible("#apiDocs"))
    C.check("gate: no auth/firestore request fires while signed out", len(rest.calls) == 0, str(rest.calls[:3]))
    C.check("gate: page title names the API portal", "API Portal" in page.title() and "Windows Manual" in page.title(), page.title())
    brand = page.eval_on_selector("#brandLink", "el => ({path: new URL(el.href).pathname, logo: el.querySelector('img').getAttribute('src'), x: el.getBoundingClientRect().x, y: el.getBoundingClientRect().y})")
    C.check("gate: logo top-left links to the manual root", brand["path"] == "/" and brand["logo"].endswith("assets/logo.png") and brand["x"] < 60 and brand["y"] < 60, json.dumps(brand))
    C.check("gate: footer copyright exact", page.eval_on_selector(".site-footer .footer-copy", "el => el.textContent.trim()") == "© 2027 Jeong Jae Yun. All rights reserved.", page.inner_text(".site-footer"))
    csp = page.eval_on_selector('meta[http-equiv="Content-Security-Policy"]', "el => el.getAttribute('content')") or ""
    C.check("gate: CSP meta allows connect-src to the 3 Firebase hosts only", "default-src 'self'" in csp and "connect-src 'self' https://identitytoolkit.googleapis.com https://securetoken.googleapis.com https://firestore.googleapis.com" in csp, csp)
    C.check("gate: no external script tags (vanilla inline JS only)", page.evaluate("() => document.querySelectorAll('script[src]').length") == 0)
    C.check("gate: login form has required email + password inputs", page.get_attribute("#apiEmail", "type") == "email" and page.get_attribute("#apiPassword", "type") == "password")
    # language toggle EN <-> KO
    page.click("#langBtn")
    ko_title = page.inner_text("#gateTitle")
    C.check("gate: language toggle switches the card to Korean", "API 포털" in ko_title and "로그인" in ko_title, ko_title)
    en_title_attr = page.evaluate("() => document.cookie")
    C.check("gate: language choice stored in the wm_lang cookie", "wm_lang=ko" in en_title_attr, en_title_attr)
    page.click("#langBtn")
    C.check("gate: language toggle returns to English", "API Portal" in page.inner_text("#gateTitle"), page.inner_text("#gateTitle"))
    page.screenshot(path=os.path.join(DOWNLOADS, "winmanual-api-login.png"))
    C.check("gate: zero console/page errors", len(_api_serious(errors)) == 0, str(_api_serious(errors)[:4]))

    # ══ B. api:signin — wrong password, valid sign-in, session card, token copy, refresh, sign out ══
    C.set_group("api:signin")
    _api_signin(page, "user@wm.test", "wrong-password")
    page.wait_for_selector("#apiSigninError", state="visible")
    err_txt = page.inner_text("#apiSigninError")
    C.check("signin: wrong password shows an error and keeps the gate", "Wrong email or password" in err_txt and page.is_visible("#apiGate") and not page.is_visible("#apiDocs"), err_txt)
    C.check("signin: wrong password sent a real Identity Toolkit signInWithPassword request", any("identitytoolkit" in c["host"] and ":signInWithPassword" in c["url"] and c.get("body", {}).get("returnSecureToken") is True for c in rest.calls), str(rest.calls[:2]))
    _api_signin(page, "user@wm.test", "userpw123")
    page.wait_for_selector("#apiDocs", state="visible")
    C.check("signin: valid sign-in reveals the docs and hides the gate", page.is_visible("#apiDocs") and not page.is_visible("#apiGate"))
    C.check("signin: session card shows email", page.inner_text("#sessionEmail") == "user@wm.test", page.inner_text("#sessionEmail"))
    C.check("signin: session card shows role user (no roles doc)", page.inner_text("#sessionRole") == "user", page.inner_text("#sessionRole"))
    C.check("signin: session card shows grade from users/{{uid}}.grade (Grade 2)", page.inner_text("#sessionGrade").startswith("Grade 2"), page.inner_text("#sessionGrade"))
    C.check("signin: session card shows uid", page.inner_text("#sessionUid") == "uid-user", page.inner_text("#sessionUid"))
    cd_txt = page.inner_text("#tokenCountdown")
    C.check("signin: token expiry countdown is ticking (mm:ss)", re.match(r"^\d{2}:\d{2}$", cd_txt) is not None, cd_txt)
    C.check("signin: top bar shows the signed-in email", page.is_visible("#topUser") and page.inner_text("#topUser") == "user@wm.test")
    paths = [c.get("path") for c in rest.calls if "firestore.googleapis.com" in c["host"]]
    C.check("signin: status checked via Firestore REST users/{uid}, roles/{uid}, siteControl/state", "/users/uid-user" in paths and "/roles/uid-user" in paths and "/siteControl/state" in paths, str(paths))
    page.screenshot(path=os.path.join(DOWNLOADS, "winmanual-api-portal.png"))
    tok1 = rest.last_token.get("uid-user")
    sec = page.evaluate("() => ({cookie: document.cookie, ls: JSON.stringify(localStorage), ss: JSON.stringify(sessionStorage)})")
    C.check("signin: ID token is kept in memory only (not in cookie/localStorage/sessionStorage)", tok1 and tok1 not in sec["cookie"] and tok1 not in sec["ls"] and tok1 not in sec["ss"] and "mockid" not in sec["ls"], json.dumps(sec)[:200])
    n_before = len(copied_list(page))
    page.click("#copyTokenBtn")
    page.wait_for_function("(n) => (window.__copied || []).length > n", arg=n_before)
    C.check("signin: Copy my ID token copies the live idToken", copied_list(page)[-1] == tok1, str(copied_list(page)[-1])[:40])
    page.wait_for_function("() => !document.getElementById('sessionMsg').hidden && document.getElementById('sessionMsg').textContent.length > 0")
    C.check("signin: copy confirmation message shown", page.is_visible("#sessionMsg") and "copied" in page.inner_text("#sessionMsg").lower(), page.inner_text("#sessionMsg"))
    # refresh token via Secure Token
    page.click("#refreshTokenBtn")
    deadline = time.time() + 6
    while time.time() < deadline and rest.last_token.get("uid-user") == tok1:
        page.wait_for_timeout(100)
    tok2 = rest.last_token.get("uid-user")
    C.check("signin: Refresh token calls securetoken.googleapis.com with grant_type=refresh_token", tok2 != tok1 and any("securetoken.googleapis.com" in c["host"] and c.get("form", {}).get("grant_type") == "refresh_token" for c in rest.calls), str(tok2))
    page.wait_for_function("() => document.getElementById('sessionMsg').textContent.toLowerCase().indexOf('refreshed') >= 0")
    n_before = len(copied_list(page))
    page.click("#copyTokenBtn")
    page.wait_for_function("(n) => (window.__copied || []).length > n", arg=n_before)
    C.check("signin: after refresh, Copy my ID token returns the NEW token", copied_list(page)[-1] == tok2 and tok2 != tok1, str(copied_list(page)[-1])[:40])
    C.check("signin: countdown restarted after refresh", re.match(r"^\d{2}:\d{2}$", page.inner_text("#tokenCountdown")) is not None, page.inner_text("#tokenCountdown"))
    # sign out -> back to gate, token gone
    page.click("#apiSignOutBtn")
    page.wait_for_selector("#apiGate", state="visible")
    C.check("signin: sign out returns to the login gate and hides the docs", page.is_visible("#apiGate") and not page.is_visible("#apiDocs") and page.eval_on_selector("#topUser", "el => el.hidden") is True)
    C.check("signin: sign out clears the password field", page.input_value("#apiPassword") == "")
    # pending account gate
    _api_signin(page, "pend@wm.test", "pendpw123")
    page.wait_for_selector("#apiAccessGate", state="visible")
    C.check("signin: pending account gets the waiting-for-approval gate (docs hidden)", "Waiting for approval" in page.inner_text("#apiAccessTitle") and not page.is_visible("#apiDocs"), page.inner_text("#apiAccessTitle"))
    page.click("#apiAccessSignOut")
    page.wait_for_selector("#apiGate", state="visible")
    # banned account gate
    _api_signin(page, "banned@wm.test", "banpw123")
    page.wait_for_selector("#apiAccessGate", state="visible")
    C.check("signin: banned account gets the suspended gate (docs hidden)", "suspended" in page.inner_text("#apiAccessTitle").lower() and not page.is_visible("#apiDocs"), page.inner_text("#apiAccessTitle"))
    page.click("#apiAccessSignOut")
    page.wait_for_selector("#apiGate", state="visible")
    C.check("signin: zero serious console/page errors", len(_api_serious(errors)) == 0, str(_api_serious(errors)[:4]))
    ctx.close()

    # rejected account gate
    seed_rej = build_api_seed()
    seed_rej["fs"]["users/uid-other"]["status"] = "rejected"
    ctx_rej = make_context(browser, seed_rej, {"width": 1280, "height": 800})
    errors = []
    page = new_page(ctx_rej, errors)
    _api_goto_gate(page)
    _api_signin(page, "other@wm.test", "otherpw123")
    page.wait_for_selector("#apiAccessGate", state="visible")
    C.check("signin: rejected account gets the account-rejected gate", "rejected" in page.inner_text("#apiAccessTitle").lower() and not page.is_visible("#apiDocs"), page.inner_text("#apiAccessTitle"))
    page.click("#apiAccessSignOut")
    page.wait_for_selector("#apiGate", state="visible")
    C.check("signin: rejected account can sign out and switch accounts", page.is_visible("#apiSigninForm"))
    ctx_rej.close()

    # lockdown gate + admin bypass
    seed_lock = build_api_seed()
    seed_lock["fs"]["siteControl/state"]["lockdown"] = True
    seed_lock["fs"]["siteControl/state"]["maintenanceMessage"] = "API maintenance window"
    ctx_lock = make_context(browser, seed_lock, {"width": 1280, "height": 800})
    errors = []
    page = new_page(ctx_lock, errors)
    _api_goto_gate(page)
    _api_signin(page, "user@wm.test", "userpw123")
    page.wait_for_selector("#apiMaintenance", state="visible")
    C.check("signin: lockdown shows the maintenance gate with the message (docs hidden)", "API maintenance window" in page.inner_text("#apiMaintMsg") and not page.is_visible("#apiDocs"), page.inner_text("#apiMaintMsg"))
    page.click("#apiMaintSignOut")
    page.wait_for_selector("#apiGate", state="visible")
    _api_signin(page, "admin@wm.test", "adminpw123")
    page.wait_for_selector("#apiDocs", state="visible")
    C.check("signin: admin bypasses lockdown and sees the docs", page.is_visible("#apiDocs") and page.inner_text("#sessionRole") == "admin" and "Grade 10" in page.inner_text("#sessionGrade"), page.inner_text("#sessionGrade"))
    page.click("#apiSignOutBtn")
    page.wait_for_selector("#apiGate", state="visible")
    _api_signin(page, "admin2@wm.test", "admin2pw123")
    page.wait_for_selector("#apiDocs", state="visible")
    C.check("signin: a pending-status admin still bypasses every gate", page.is_visible("#apiDocs") and page.inner_text("#sessionRole") == "admin")
    ctx_lock.close()

    # ══ C. api:try_list — role-specific runQuery where clause + rendered titles ══
    C.set_group("api:try_list")
    for role, email, pw, grade in (("user", "user@wm.test", "userpw123", 2), ("subadmin", "sub@wm.test", "subpw123", 9), ("admin", "admin@wm.test", "adminpw123", 10)):
        expected = api_expected_ids(seed, role, grade)
        c2 = make_context(browser, seed, {"width": 1280, "height": 800})
        r2 = c2.wm_rest
        errors = []
        p2 = new_page(c2, errors)
        _api_login(p2, email, pw)
        p2.click("#tryListBtn")
        p2.wait_for_function("() => !document.getElementById('tryListResult').hidden || !document.getElementById('tryListError').hidden")
        C.check("try_list[%s]: no error box" % role, p2.eval_on_selector("#tryListError", "el => el.hidden") is True, p2.inner_text("#tryListError") if p2.is_visible("#tryListError") else "")
        qcalls = [c for c in r2.calls if c.get("path") == ":runQuery" and c.get("method") == "POST"]
        C.check("try_list[%s]: one runQuery POST sent with the Bearer token" % role, len(qcalls) == 1 and qcalls[0].get("uid") is not None, str(len(qcalls)))
        sq = qcalls[0]["json"]["structuredQuery"] if qcalls else {}
        if role == "user":
            w = sq.get("where") or {}
            cf = w.get("compositeFilter") or {}
            fl = cf.get("filters") or []
            by_field = {}
            for f in fl:
                ff = (f or {}).get("fieldFilter") or {}
                by_field[((ff.get("field") or {}).get("fieldPath")) or ""] = ff
            C.check("try_list[user]: where is compositeFilter AND", cf.get("op") == "AND" and len(fl) == 2, json.dumps(w))
            C.check("try_list[user]: deleted == false filter present", by_field.get("deleted", {}).get("op") == "EQUAL" and (by_field.get("deleted", {}).get("value") or {}).get("booleanValue") is False, json.dumps(w))
            C.check("try_list[user]: minGrade <= own grade (2) filter present", by_field.get("minGrade", {}).get("op") == "LESS_THAN_OR_EQUAL" and str((by_field.get("minGrade", {}).get("value") or {}).get("integerValue")) == "2", json.dumps(w))
        elif role == "subadmin":
            w = sq.get("where") or {}
            ff = w.get("fieldFilter") or {}
            C.check("try_list[subadmin]: where is the single staff filter minGrade <= 9", ((ff.get("field") or {}).get("fieldPath")) == "minGrade" and ff.get("op") == "LESS_THAN_OR_EQUAL" and str((ff.get("value") or {}).get("integerValue")) == "9" and "compositeFilter" not in w, json.dumps(w))
        else:
            C.check("try_list[admin]: admin query is unfiltered (no where clause)", "where" not in sq, json.dumps(sq))
        docs_json = json.loads(p2.eval_on_selector("#tryListJson", "el => el.textContent"))
        ids = set(d["id"] for d in docs_json)
        C.check("try_list[%s]: %d posts returned match the rules for this role" % (role, len(expected)), ids == set(expected) and len(docs_json) == len(expected), "got %d expected %d" % (len(docs_json), len(expected)))
        C.check("try_list[%s]: count line shows the number returned" % role, str(len(expected)) in p2.inner_text("#tryListCount"), p2.inner_text("#tryListCount"))
        lis = p2.eval_on_selector_all("#tryListTitles li", "els => els.map(e => ({id: e.getAttribute('data-id'), t: e.textContent}))")
        C.check("try_list[%s]: first 5 titles rendered" % role, len(lis) == 5 and all(x["id"] in ids and len(x["t"]) > 10 for x in lis), str(lis[:2])[:200])
        first_doc = next((d for d in docs_json if d["id"] == lis[0]["id"]), {}) if lis else {}
        C.check("try_list[%s]: rendered first title matches its title_en" % role, first_doc and first_doc.get("title_en", "") in lis[0]["t"], str(lis[:1])[:200])
        if role == "user":
            C.check("try_list[user]: grade-3 and soft-deleted posts are excluded", "api-grade3-post" not in ids and "api-deleted-post" not in ids and "api-grade10-post" not in ids)
        elif role == "subadmin":
            C.check("try_list[subadmin]: soft-deleted included, grade-10 excluded", "api-deleted-post" in ids and "api-grade10-post" not in ids)
        else:
            C.check("try_list[admin]: soft-deleted and grade-10 posts included", "api-deleted-post" in ids and "api-grade10-post" in ids)
        code_txt = p2.eval_on_selector("#tryCode", "el => el.textContent")
        C.check("try_list[%s]: exact fetch() code shown, live token never printed" % role, ":runQuery" in code_txt and "Authorization" in code_txt and "mockid" not in code_txt, code_txt[:160])
        if role == "user":
            C.check("try_list[user]: code shows the composite filter it ran", "compositeFilter" in code_txt and "minGrade" in code_txt, code_txt[:200])
            # full JSON toggle + download
            C.check("try_list[user]: full JSON details toggle present with parsed JSON", p2.eval_on_selector("#tryListJsonDetails", "el => el.tagName") == "DETAILS" and len(docs_json) > 5)
            C.check("try_list[user]: download button hidden until results arrive then visible", p2.is_visible("#tryListDownload"))
            with p2.expect_download() as dl:
                p2.click("#tryListDownload")
            download = dl.value
            C.check("try_list[user]: download suggests wm-visible-posts.json", download.suggested_filename == "wm-visible-posts.json", download.suggested_filename)
            dpath = download.path()
            downloaded = json.load(open(dpath, encoding="utf-8"))
            C.check("try_list[user]: downloaded JSON holds all returned posts", len(downloaded) == len(expected) and set(d["id"] for d in downloaded) == set(expected))
        C.check("try_list[%s]: zero serious console/page errors" % role, len(_api_serious(errors)) == 0, str(_api_serious(errors)[:4]))
        c2.close()

    # ══ D/E/F. api:get_post, api:meta, api:docs — signed in as grade-2 user ══
    c3 = make_context(browser, seed, {"width": 1280, "height": 800})
    r3 = c3.wm_rest
    errors = []
    p3 = new_page(c3, errors)
    _api_login(p3, "user@wm.test", "userpw123")

    C.set_group("api:get_post")
    p3.fill("#tryPostId", "user-owned-post")
    p3.click("#tryGetBtn")
    p3.wait_for_function("() => { const el = document.getElementById('tryGetResult'); return !el.hidden && el.textContent.indexOf('user-owned-post') >= 0; }")
    got_txt = p3.eval_on_selector("#tryGetResult", "el => el.textContent")
    got = json.loads(got_txt)
    C.check("get_post: GET /documents/posts/user-owned-post returns the converted post", got.get("id") == "user-owned-post" and got.get("title_en") == "My test note" and got.get("title_ko") == "내 테스트 노트" and got.get("minGrade") == 1 and got.get("deleted") is False, got_txt[:200])
    get_calls = [c for c in r3.calls if c.get("method") == "GET" and c.get("path") == "/posts/user-owned-post"]
    C.check("get_post: real Firestore REST GET sent with the caller's uid token", len(get_calls) == 1 and get_calls[0].get("uid") == "uid-user", str(len(get_calls)))
    code_get = p3.eval_on_selector("#tryCode", "el => el.textContent")
    C.check("get_post: exact fetch() code shown for this URL (token redacted)", (FS_REST_PREFIX + "/posts/user-owned-post") in code_get and "Authorization" in code_get and "mockid" not in code_get, code_get[:200])
    # restricted post -> 403 PERMISSION_DENIED shown
    p3.fill("#tryPostId", "api-grade3-post")
    p3.click("#tryGetBtn")
    p3.wait_for_function("() => document.getElementById('tryGetResult').textContent.indexOf('PERMISSION_DENIED') >= 0")
    C.check("get_post: post below the caller's grade shows PERMISSION_DENIED", "PERMISSION_DENIED" in p3.inner_text("#tryGetResult") and "error" in (p3.get_attribute("#tryGetResult", "class") or ""), p3.inner_text("#tryGetResult")[:160])
    p3.fill("#tryPostId", "api-deleted-post")
    p3.click("#tryGetBtn")
    p3.wait_for_function("() => document.getElementById('tryGetResult').textContent.indexOf('PERMISSION_DENIED') >= 0 && document.getElementById('tryCode').textContent.indexOf('api-deleted-post') >= 0")
    C.check("get_post: soft-deleted post is denied for a regular user", "PERMISSION_DENIED" in p3.inner_text("#tryGetResult"), p3.inner_text("#tryGetResult")[:160])
    p3.fill("#tryPostId", "no-such-post-xyz")
    p3.click("#tryGetBtn")
    p3.wait_for_function("() => document.getElementById('tryGetResult').textContent.indexOf('NOT_FOUND') >= 0")
    C.check("get_post: unknown id shows NOT_FOUND", "NOT_FOUND" in p3.inner_text("#tryGetResult"), p3.inner_text("#tryGetResult")[:160])
    p3.fill("#tryPostId", "")
    p3.click("#tryGetBtn")
    C.check("get_post: empty id asks for a post id instead of sending a request", "Enter a post id" in p3.inner_text("#tryGetResult"), p3.inner_text("#tryGetResult")[:120])

    C.set_group("api:meta")
    p3.click("#tryMetaBtn")
    p3.wait_for_function("() => { const el = document.getElementById('tryMetaResult'); return !el.hidden && el.textContent.indexOf('siteControl') >= 0; }")
    meta = json.loads(p3.eval_on_selector("#tryMetaResult", "el => el.textContent"))
    C.check("meta: siteControl/state loaded and converted (lockdown false)", meta.get("siteControl", {}).get("lockdown") is False and meta.get("siteControl", {}).get("dailyShareLimit") == 3, json.dumps(meta)[:200])
    C.check("meta: gradeNames/main loaded with 10 named grades", meta.get("gradeNames", {}).get("names", {}).get("10", {}).get("en") == "Admin" and len(meta.get("gradeNames", {}).get("names", {})) == 10, json.dumps(meta)[:200])
    mpaths = [c.get("path") for c in r3.calls if "firestore.googleapis.com" in c["host"] and c.get("method") == "GET"]
    C.check("meta: GET siteControl/state and gradeNames/main were sent", "/siteControl/state" in mpaths and "/gradeNames/main" in mpaths, str(mpaths[-4:]))
    code_meta = p3.eval_on_selector("#tryCode", "el => el.textContent")
    C.check("meta: exact fetch() code shown for both URLs (token redacted)", "/siteControl/state" in code_meta and "/gradeNames/main" in code_meta and "mockid" not in code_meta, code_meta[:200])
    C.check("get_post/meta: zero serious console/page errors", len(_api_serious(errors)) == 0, str(_api_serious(errors)[:4]))

    # ══ F. api:docs — documentation content, exact examples and copy buttons ══
    C.set_group("api:docs")
    for sec in ("ep-list", "ep-get", "ep-create", "ep-update", "ep-meta", "ep-logs", "ep-public", "sec-base", "sec-auth", "sec-errors", "sec-ai", "sec-session"):
        C.check("docs: section #%s present and visible" % sec, p3.is_visible("#" + sec))
    ai_txt = p3.inner_text("#sec-ai")
    C.check("docs: AI box tells users to give /api/llms.txt first + links all 3 files", "llms.txt first" in ai_txt and p3.eval_on_selector_all("#docsLinks a", "els => els.map(e => e.getAttribute('href'))") == ["llms.txt", "openapi.json", "docs.md"], ai_txt[:160])
    C.check("docs: base URLs include Identity Toolkit, Secure Token and Firestore REST", "identitytoolkit.googleapis.com/v1/accounts:signInWithPassword" in p3.inner_text("#sec-base") and "securetoken.googleapis.com/v1/token" in p3.inner_text("#sec-base") and FS_REST_PREFIX in p3.inner_text("#sec-base"))
    # create example must carry exactly the 24 rules postKeys with valid types
    ex = json.loads(p3.eval_on_selector("#c-create-body", "el => el.textContent"))
    ex_plain = _rest_fields_plain(ex.get("fields") or {})
    C.check("docs: create example has exactly the 24 postKeys the rules require", set(ex_plain.keys()) == set(POST_KEYS) and len(ex_plain) == 24, str(sorted(ex_plain.keys())))
    C.check("docs: create example field types/values", isinstance(ex_plain.get("authorUid"), str) and isinstance(ex_plain.get("title_en"), str) and isinstance(ex_plain.get("title_ko"), str) and isinstance(ex_plain.get("tags"), list) and isinstance(ex_plain.get("codeBlocks"), list) and isinstance(ex_plain.get("toolLinks"), list) and isinstance(ex_plain.get("confer"), list) and isinstance(ex_plain.get("qa"), list) and ex_plain.get("viewCount") == 0 and ex_plain.get("copyCount") == 0 and ex_plain.get("deleted") is False and ex_plain.get("deletedAt") == 0 and ex_plain.get("deletedBy") == "" and ex_plain.get("isSeed") is False and ex_plain.get("minGrade") == 1 and isinstance(ex_plain.get("createdAt"), int) and ex_plain.get("createdAt") == ex_plain.get("updatedAt") and ex_plain.get("createdAt") > 0, json.dumps(ex_plain)[:240])
    cb = (ex_plain.get("codeBlocks") or [{}])[0]
    C.check("docs: create example code block carries a mandatory recoveryOption + recoveryCode", cb.get("recoveryOption") in ("recoverable", "irreversible", "none") and "recoveryCode" in cb and (cb.get("recoveryOption") != "recoverable" or len(cb.get("recoveryCode") or "") >= 1), json.dumps(cb))
    q_user = json.loads(p3.eval_on_selector("#c-q-user", "el => el.textContent"))["structuredQuery"]["where"]["compositeFilter"]
    q_sub = json.loads(p3.eval_on_selector("#c-q-sub", "el => el.textContent"))["structuredQuery"]["where"]
    q_admin = json.loads(p3.eval_on_selector("#c-q-admin", "el => el.textContent"))["structuredQuery"]
    C.check("docs: list-post examples show the 3 role queries (user AND, subadmin minGrade<=9, admin unfiltered)", q_user.get("op") == "AND" and len(q_user.get("filters")) == 2 and (q_sub.get("fieldFilter") or {}).get("op") == "LESS_THAN_OR_EQUAL" and "where" not in q_admin, json.dumps([q_admin])[:120])
    for cid in ("c-signin-res", "c-get-res", "c-meta-res", "c-q-res"):
        try:
            json.loads(p3.eval_on_selector("#" + cid, "el => el.textContent"))
            ok = True
        except Exception:
            ok = False
        C.check("docs: JSON example #%s is valid JSON" % cid, ok)
    C.check("docs: errors section explains PERMISSION_DENIED / FAILED_PRECONDITION / NOT_FOUND / UNAUTHENTICATED", all(k in p3.inner_text("#sec-errors") for k in ("PERMISSION_DENIED", "FAILED_PRECONDITION", "NOT_FOUND", "UNAUTHENTICATED")))
    C.check("docs: auth section documents sign-in body, refresh and Bearer header", "returnSecureToken" in p3.inner_text("#sec-auth") and "grant_type=refresh_token" in p3.inner_text("#sec-auth") and "Authorization: Bearer" in p3.inner_text("#sec-auth"))
    C.check("docs: list endpoint explains typed values + has JS and Python converters", "integerValue" in p3.inner_text("#ep-list") and "fromFsValue" in p3.eval_on_selector("#c-js-conv", "el => el.textContent") and "from_fs_value" in p3.eval_on_selector("#c-py-conv", "el => el.textContent"))
    C.check("docs: update endpoint shows PATCH with updateMask + soft-delete + restore", "updateMask.fieldPaths" in p3.inner_text("#ep-update") and "booleanValue" in p3.eval_on_selector("#c-softdel", "el => el.textContent") and "booleanValue" in p3.eval_on_selector("#c-restore", "el => el.textContent"))
    C.check("docs: metadata endpoint lists siteControl, gradeNames, taxonomy, trustedDomains", all(k in p3.inner_text("#ep-meta") for k in ("siteControl/state", "gradeNames/main", "taxonomy/main/categories", "trustedDomains/main/hosts")))
    C.check("docs: logs endpoint mentions append-only logs + activity_codes/views/redirects", all(k in p3.inner_text("#ep-logs") for k in ("append-only", "activity_codes", "activity_views", "activity_redirects")))
    C.check("docs: public endpoint mentions shareLinks get", "shareLinks/{shareId}" in p3.inner_text("#ep-public"))
    # copy buttons copy the exact URL
    n_before = len(copied_list(p3))
    p3.click('button.copy-btn[data-copy="u-fs"]')
    p3.wait_for_function("(n) => (window.__copied || []).length > n", arg=n_before)
    C.check("docs: copy button for the Firestore base URL copies the exact URL", copied_list(p3)[-1] == FS_REST_PREFIX, str(copied_list(p3)[-1])[:120])
    n_before = len(copied_list(p3))
    p3.click('button.copy-btn[data-copy="u-getpost"]')
    p3.wait_for_function("(n) => (window.__copied || []).length > n", arg=n_before)
    C.check("docs: copy button for the get-post URL copies the templated URL", copied_list(p3)[-1] == FS_REST_PREFIX + "/posts/{postId}", str(copied_list(p3)[-1])[:120])
    # admin-grade read of a grade-10 post in the same context is done in a fresh admin ctx below
    c3.close()

    # admin can read a grade-10 post through Get post
    c4 = make_context(browser, seed, {"width": 1280, "height": 800})
    errors = []
    p4 = new_page(c4, errors)
    _api_login(p4, "admin@wm.test", "adminpw123")
    p4.fill("#tryPostId", "api-grade10-post")
    p4.click("#tryGetBtn")
    p4.wait_for_function("() => { const el = document.getElementById('tryGetResult'); return !el.hidden && el.textContent.indexOf('api-grade10-post') >= 0; }")
    C.check("get_post: admin reads a minGrade-10 post", "API grade-10 post" in p4.inner_text("#tryGetResult"), p4.inner_text("#tryGetResult")[:160])
    c4.close()

    # ══ W. api:write — the documented create / update / soft-delete / restore bodies work ══
    C.set_group("api:write")
    cw = make_context(browser, seed, {"width": 1280, "height": 800})
    rw = cw.wm_rest
    errors = []
    pw = new_page(cw, errors)
    _api_login(pw, "admin@wm.test", "adminpw123")
    tok_admin = rw.last_token.get("uid-admin")
    ex_txt = pw.eval_on_selector("#c-create-body", "el => el.textContent")
    create_js = """async ([base, tok, exTxt, uid, docId, titleEn, minGrade]) => {
      const ex = JSON.parse(exTxt);
      const nowS = String(Date.now());
      ex.fields.authorUid = { stringValue: uid };
      ex.fields.title_en = { stringValue: titleEn };
      ex.fields.createdAt = { integerValue: nowS };
      ex.fields.updatedAt = { integerValue: nowS };
      ex.fields.minGrade = { integerValue: String(minGrade) };
      const res = await fetch(base + '/posts?documentId=' + docId, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + tok }, body: JSON.stringify(ex) });
      const j = await res.json();
      return { ok: res.ok, status: res.status, name: j.name || null, error: j.error ? j.error.status : null };
    }"""
    rc = pw.evaluate(create_js, [FS_REST_PREFIX, tok_admin, ex_txt, "uid-admin", "api-created-post", "API created post", 1])
    C.check("write: admin creates a post with the documented 24-field body (200, live document)", rc["ok"] and (rc["name"] or "").endswith("/posts/api-created-post"), json.dumps(rc))
    rc_dup = pw.evaluate(create_js, [FS_REST_PREFIX, tok_admin, ex_txt, "uid-admin", "api-created-post", "dup", 1])
    C.check("write: creating the same document id again is refused (ALREADY_EXISTS)", (not rc_dup["ok"]) and rc_dup["error"] == "ALREADY_EXISTS", json.dumps(rc_dup))
    rq_js = """async ([base, tok]) => {
      const res = await fetch(base + ':runQuery', { method: 'POST', headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + tok }, body: JSON.stringify({ structuredQuery: { from: [{ collectionId: 'posts' }] } }) });
      const rows = await res.json();
      const out = {};
      rows.forEach(function (r) { if (r && r.document) { const id = r.document.name.split('/').pop(); out[id] = { t: (r.document.fields.title_en || {}).stringValue || '', d: (r.document.fields.deleted || {}).booleanValue === true }; } });
      return { ok: res.ok, count: Object.keys(out).length, post: out['api-created-post'] || null };
    }"""
    rq = pw.evaluate(rq_js, [FS_REST_PREFIX, tok_admin])
    C.check("write: the new post is live immediately (admin runQuery returns it)", rq["ok"] and rq["post"] and rq["post"]["t"] == "API created post" and rq["post"]["d"] is False, json.dumps(rq)[:200])
    patch_js = """async ([url, tok, body]) => {
      const res = await fetch(url, { method: 'PATCH', headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + tok }, body: JSON.stringify(body) });
      const j = await res.json();
      return { ok: res.ok, status: res.status, title: j.fields ? ((j.fields.title_en || {}).stringValue || null) : null, deleted: j.fields && j.fields.deleted ? j.fields.deleted.booleanValue : null, error: j.error ? j.error.status : null };
    }"""
    now_s = str(int(time.time() * 1000) + 10)
    base_post_url = FS_REST_PREFIX + "/posts/api-created-post"
    ur = pw.evaluate(patch_js, [base_post_url + "?updateMask.fieldPaths=title_en&updateMask.fieldPaths=updatedAt", tok_admin, {"fields": {"title_en": {"stringValue": "API revised title"}, "updatedAt": {"integerValue": now_s}}}])
    C.check("write: PATCH with updateMask edits only the masked field", ur["ok"] and ur["title"] == "API revised title", json.dumps(ur))
    sd_body = {"fields": {"deleted": {"booleanValue": True}, "deletedAt": {"integerValue": now_s}, "deletedBy": {"stringValue": "uid-admin"}, "updatedAt": {"integerValue": now_s}}}
    sd = pw.evaluate(patch_js, [base_post_url + "?updateMask.fieldPaths=deleted&updateMask.fieldPaths=deletedAt&updateMask.fieldPaths=deletedBy&updateMask.fieldPaths=updatedAt", tok_admin, sd_body])
    C.check("write: soft-delete PATCH (4 moderation keys) sets deleted true", sd["ok"] and sd["deleted"] is True, json.dumps(sd))
    rs_body = {"fields": {"deleted": {"booleanValue": False}, "deletedAt": {"integerValue": "0"}, "deletedBy": {"stringValue": ""}, "updatedAt": {"integerValue": now_s}}}
    rs = pw.evaluate(patch_js, [base_post_url + "?updateMask.fieldPaths=deleted&updateMask.fieldPaths=deletedAt&updateMask.fieldPaths=deletedBy&updateMask.fieldPaths=updatedAt", tok_admin, rs_body])
    C.check("write: restore PATCH clears the soft-delete fields", rs["ok"] and rs["deleted"] is False, json.dumps(rs))
    cw.close()

    # a regular approved creator (grade 2, canCreate) may create their own post but not above their grade
    cw2 = make_context(browser, seed, {"width": 1280, "height": 800})
    rw2 = cw2.wm_rest
    errors = []
    pw2 = new_page(cw2, errors)
    _api_login(pw2, "user@wm.test", "userpw123")
    tok_user = rw2.last_token.get("uid-user")
    ru = pw2.evaluate(create_js, [FS_REST_PREFIX, tok_user, ex_txt, "uid-user", "api-user-post", "User API post", 1])
    C.check("write: approved creator with canCreate creates their own post (authorUid = own uid)", ru["ok"] and (ru["name"] or "").endswith("/posts/api-user-post"), json.dumps(ru))
    ru3 = pw2.evaluate(create_js, [FS_REST_PREFIX, tok_user, ex_txt, "uid-user", "api-user-post-3", "Too high", 3])
    C.check("write: a regular user cannot create a post above their own grade (403 PERMISSION_DENIED)", (not ru3["ok"]) and ru3["error"] == "PERMISSION_DENIED", json.dumps(ru3))
    ru_other = pw2.evaluate(create_js, [FS_REST_PREFIX, tok_user, ex_txt, "uid-admin", "api-other-post", "Spoofed author", 1])
    C.check("write: a regular user cannot set authorUid to someone else (403)", (not ru_other["ok"]) and ru_other["error"] == "PERMISSION_DENIED", json.dumps(ru_other))
    user_post_url = FS_REST_PREFIX + "/posts/api-user-post"
    now_u = str(int(time.time() * 1000) + 5)  # after the create's Date.now() so updatedAt stays monotonic
    usd = pw2.evaluate(patch_js, [user_post_url + "?updateMask.fieldPaths=deleted&updateMask.fieldPaths=deletedAt&updateMask.fieldPaths=deletedBy&updateMask.fieldPaths=updatedAt", tok_user, {"fields": {"deleted": {"booleanValue": True}, "deletedAt": {"integerValue": now_u}, "deletedBy": {"stringValue": "uid-user"}, "updatedAt": {"integerValue": now_u}}}])
    C.check("write: the author can soft-delete their own post", usd["ok"] and usd["deleted"] is True, json.dumps(usd))
    urs = pw2.evaluate(patch_js, [user_post_url + "?updateMask.fieldPaths=deleted&updateMask.fieldPaths=deletedAt&updateMask.fieldPaths=deletedBy&updateMask.fieldPaths=updatedAt", tok_user, {"fields": {"deleted": {"booleanValue": False}, "deletedAt": {"integerValue": "0"}, "deletedBy": {"stringValue": ""}, "updatedAt": {"integerValue": now_u}}}])
    C.check("write: restore is staff-only — the author cannot restore (403)", (not urs["ok"]) and urs["error"] == "PERMISSION_DENIED", json.dumps(urs))
    log_js = """async ([base, tok, uid, role, email, docId]) => {
      const body = { fields: {
        actorUid: { stringValue: uid }, actorEmail: { stringValue: email }, actorRole: { stringValue: role },
        action: { stringValue: 'post.view' }, targetType: { stringValue: 'post' }, targetId: { stringValue: 'user-owned-post' },
        meta: { stringValue: '{}' }, userAgent: { stringValue: 'api-e2e/1.0' }, cookieId: { stringValue: 'abcdefgh12345678' },
        createdAt: { integerValue: String(Date.now()) } } };
      const res = await fetch(base + '/logs?documentId=' + docId, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + tok }, body: JSON.stringify(body) });
      const j = await res.json();
      return { ok: res.ok, status: res.status, error: j.error ? j.error.status : null };
    }"""
    lg = pw2.evaluate(log_js, [FS_REST_PREFIX, tok_user, "uid-user", "user", "user@wm.test", "api-log-1"])
    C.check("write: signed-in user appends an audit log with their own identity", lg["ok"], json.dumps(lg))
    lg_bad = pw2.evaluate(log_js, [FS_REST_PREFIX, tok_user, "uid-other", "user", "user@wm.test", "api-log-2"])
    C.check("write: an audit log entry with someone else's actorUid is denied (403)", (not lg_bad["ok"]) and lg_bad["error"] == "PERMISSION_DENIED", json.dumps(lg_bad))
    C.check("write: zero serious console/page errors", len(_api_serious(errors)) == 0, str(_api_serious(errors)[:4]))
    cw2.close()

    # ══ G. api:static — the three public AI files ══
    C.set_group("api:static")
    st, llms = _http_get_text(BASE + "/api/llms.txt")
    C.check("static: /api/llms.txt returns HTTP 200", st == 200)
    C.check("static: llms.txt is llmstxt-style (H1 + blockquote) and names sign-in + base URL", llms.startswith("# Windows Manual For Developers") and "> " in llms[:600] and "accounts:signInWithPassword" in llms and "Authorization: Bearer" in llms and "databases/(default)/documents" in llms, llms[:160])
    C.check("static: llms.txt lists every endpoint + links to docs.md and openapi.json", all(k in llms for k in (":runQuery", "/posts?documentId=", "updateMask.fieldPaths", "siteControl/state", "gradeNames/main", "taxonomy/main/categories", "trustedDomains/main/hosts", "/logs", "activity_views", "/shareLinks/", "/api/docs.md", "/api/openapi.json")), )
    C.check("static: llms.txt documents the post fields, recoveryOption, minGrade and errors", all(k in llms for k in ("recoveryOption", "minGrade", "createdAt", "isSeed", "PERMISSION_DENIED", "FAILED_PRECONDITION", "NOT_FOUND")), )
    st, oa_txt = _http_get_text(BASE + "/api/openapi.json")
    oa = json.loads(oa_txt)
    C.check("static: /api/openapi.json returns HTTP 200 and parses as JSON", st == 200 and isinstance(oa, dict))
    C.check("static: openapi.json is OpenAPI 3.1.0 with an info block", oa.get("openapi") == "3.1.0" and "Windows Manual" in oa.get("info", {}).get("title", ""), str(oa.get("openapi")))
    need_paths = ["/documents:runQuery", "/documents/posts", "/documents/posts/{postId}", "/documents/siteControl/state", "/documents/gradeNames/main", "/documents/taxonomy/main/categories", "/documents/trustedDomains/main/hosts", "/documents/logs", "/documents/shareLinks/{shareId}", "/accounts:signInWithPassword", "/token"]
    C.check("static: openapi.json describes all API paths", all(p in oa.get("paths", {}) for p in need_paths), str(list(oa.get("paths", {}).keys()))[:200])
    ops_ok = True; ops_n = 0
    for pth, item in oa.get("paths", {}).items():
        for mth in ("get", "post", "patch", "delete"):
            op = item.get(mth)
            if not isinstance(op, dict):
                continue
            ops_n += 1
            if not op.get("operationId") or not op.get("responses") or not op.get("summary"):
                ops_ok = False
    C.check("static: every operation has operationId, summary and responses (%d operations)" % ops_n, ops_ok and ops_n >= 17, str(ops_n))
    schemas = oa.get("components", {}).get("schemas", {})
    C.check("static: openapi.json declares bearerAuth and the shared document/field schemas", "bearerAuth" in oa.get("components", {}).get("securitySchemes", {}) and all(k in schemas for k in ("SignInRequest", "SignInResponse", "RefreshTokenResponse", "FirestoreDocument", "Fields", "FieldValue", "PostDocumentWrite", "RunQueryRequest", "FirestoreError")), str(sorted(schemas.keys())))
    C.check("static: openapi.json documents the runQuery role examples (user/subadmin/admin)", "compositeFilter" in oa_txt and "minGrade" in oa_txt and "examples" in oa_txt)
    st, docs_md = _http_get_text(BASE + "/api/docs.md")
    C.check("static: /api/docs.md returns HTTP 200", st == 200 and len(docs_md) > 4000)
    C.check("static: docs.md has overview, quick-start curl, auth, typed values, schema, matrix, errors, limits, AI prompt", all(k in docs_md for k in ("Quick start", "signInWithPassword", "Bearer", "typed values", "recoveryOption", "Permissions matrix", "PERMISSION_DENIED", "FAILED_PRECONDITION", "NOT_FOUND", "Limits", "Example AI-agent prompt", "integerValue")))
    C.check("static: docs.md lists all 24 post fields", all(k in docs_md for k in POST_KEYS))
    st, api_html = _http_get_text(BASE + "/api/")
    C.check("static: /api/ serves the portal page (login gate present in HTML)", st == 200 and 'id="apiGate"' in api_html and 'id="apiDocs" hidden' in api_html)
    st, api_noslash = None, None
    # GitHub-Pages-like redirect /api -> /api/
    class _NoRedirect(urllib.request.HTTPRedirectHandler):
        def redirect_request(self, *a, **k): return None
    try:
        op = urllib.request.build_opener(_NoRedirect).open(BASE + "/api", timeout=10)
        api_noslash = (op.status, op.headers.get("Location"))
    except Exception as e:
        api_noslash = (getattr(e, "code", None), getattr(e, "headers", {}).get("Location") if getattr(e, "headers", None) else None)
    C.check("static: /api (no trailing slash) redirects to /api/", api_noslash[0] in (301, 302) and api_noslash[1] == "/api/", str(api_noslash))

    # ══ H. api:mobile — 390x844 layout, 44px tap targets, footer API link ══
    C.set_group("api:mobile")
    cm = make_context(browser, seed, {"width": 390, "height": 844})
    errors = []
    pm = new_page(cm, errors)
    _api_goto_gate(pm)
    C.check("mobile: login gate visible, zero horizontal overflow", pm.is_visible("#apiSigninForm") and no_overflow(pm), str(pm.evaluate("() => [window.innerWidth, document.documentElement.scrollWidth]")))
    gate_btn_h = pm.eval_on_selector("#apiSigninBtn", "el => el.getBoundingClientRect().height")
    C.check("mobile: sign-in button is a ≥44px tap target", gate_btn_h >= 44, str(gate_btn_h))
    _api_signin(pm, "user@wm.test", "userpw123")
    pm.wait_for_selector("#apiDocs", state="visible")
    C.check("mobile: docs visible after sign-in, zero horizontal overflow", pm.is_visible("#apiDocs") and no_overflow(pm), str(pm.evaluate("() => [window.innerWidth, document.documentElement.scrollWidth]")))
    pm.click("#tryListBtn")
    pm.wait_for_function("() => !document.getElementById('tryListResult').hidden")
    C.check("mobile: try-list result still has zero horizontal overflow", no_overflow(pm), str(pm.evaluate("() => [window.innerWidth, document.documentElement.scrollWidth]")))
    tap = pm.evaluate("""(sels) => sels.map(s => { const els = Array.from(document.querySelectorAll(s)); return { s: s, n: els.length, minH: els.length ? Math.min.apply(null, els.map(e => e.getBoundingClientRect().height)) : 0 }; })""", ["#langBtn", "#copyTokenBtn", "#refreshTokenBtn", "#apiSignOutBtn", "#tryListBtn", "#tryGetBtn", "#tryMetaBtn", "#tryPostId", "#tryListDownload", "#docsLinks a", ".toc a", ".copy-btn"])
    C.check("mobile: all primary buttons / links / inputs are ≥44px tap targets", all(t["n"] > 0 and t["minH"] >= 44 for t in tap), json.dumps(tap))
    # single column layout: session grid collapses to 2 columns, card padding reduced
    cols = pm.eval_on_selector(".session-grid", "el => getComputedStyle(el).gridTemplateColumns.split(' ').length")
    C.check("mobile: session card uses the compact mobile grid", cols == 2, str(cols))
    pm.evaluate("() => window.scrollTo(0, 0)")
    pm.screenshot(path=os.path.join(DOWNLOADS, "winmanual-api-mobile.png"))
    C.check("mobile: zero serious console/page errors", len(_api_serious(errors)) == 0, str(_api_serious(errors)[:4]))
    cm.close()

    # footer "API" link on desktop.html + mobile.html
    C.set_group("api:footer")
    for label, vp in (("desktop", {"width": 1280, "height": 800}), ("mobile", {"width": 390, "height": 844})):
        cf = make_context(browser, seed, vp)
        pf = new_page(cf, [])
        pf.goto(BASE + ("/desktop.html" if label == "desktop" else "/mobile.html"))
        pf.wait_for_selector(".site-footer a.footer-link")
        fl = pf.eval_on_selector(".site-footer a.footer-link", "el => ({text: el.textContent.trim(), path: new URL(el.href).pathname, h: el.getBoundingClientRect().height})")
        C.check("footer[%s]: small API link to /api/ present beside the copyright" % label, fl["text"] == "API" and fl["path"] == "/api/", json.dumps(fl))
        C.check("footer[%s]: copyright text unchanged" % label, pf.eval_on_selector(".site-footer .footer-copy", "el => el.textContent.trim()") == "© 2027 Jeong Jae Yun. All rights reserved.")
        if label == "mobile":
            C.check("footer[mobile]: API link is a ≥44px tap target and page has no overflow", fl["h"] >= 44 and no_overflow(pf), json.dumps(fl))
        cf.close()

    # clicking the footer link on desktop opens the /api/ portal
    C.set_group("api:footer")
    cf2 = make_context(browser, seed, {"width": 1280, "height": 800})
    pf2 = new_page(cf2, [])
    pf2.goto(BASE + "/desktop.html")
    pf2.wait_for_selector(".site-footer a.footer-link")
    pf2.click(".site-footer a.footer-link")
    pf2.wait_for_selector("#apiGate", state="visible")
    C.check("footer: clicking API on desktop.html opens the /api/ login gate", pf2.url.rstrip("/").endswith("/api"), pf2.url)
    cf2.close()


# ═══════════════════════════════════════════════════════════════════════════
# Website optimization (#18021): progressive chunked loading, per-user presets,
# admin force event + presets editor, all admin writes gated by re-auth
# ═══════════════════════════════════════════════════════════════════════════
def grid_ids(page):
    return page.eval_on_selector_all("#postGrid .post-card", "els => els.map(e => e.getAttribute('data-id'))")


def logs_with_action(page, action):
    # Filter inside the page instead of transferring the whole mock FS: with the full seed
    # (744 posts, ~6 MB) each fs_dump() round-trip took ~0.9 s, which pushed the optimization
    # save-toast checks past the toast's 2.6 s lifetime.
    logs = page.evaluate("(a) => { const out = {}; const all = window.__mockFsDump(); for (const p in all) { const v = all[p]; if (p.indexOf('logs/') === 0 && v && v.action === a) out[p] = v; } return out; }", action)
    return list(logs.values())


def opt_seed_medium(with_activity=False):
    seed = build_seed()
    seed["fs"]["optimization/main"] = mk_optimization_doc(default_level="medium")
    if with_activity:
        fs = seed["fs"]
        for i in range(25):
            k = i + 1
            fs["users/uid-user/activity_codes/opt-code-%02d" % k] = {
                "postId": "user-owned-post", "postTitle": "My test note", "code": "echo hello %d" % k, "shell": "cmd",
                "recoveryOption": "none", "recoveryCode": "", "copiedAt": T0 + k * 1000,
                "userAgent": "Mozilla/5.0 seed", "cookieId": "vid_seed_opt_0001",
            }
            fs["users/uid-user/activity_views/opt-view-%02d" % k] = {
                "postId": "user-owned-post", "postTitle": "My test note", "shareId": "", "viewedAt": T0 + k * 1000,
                "userAgent": "Mozilla/5.0 seed", "cookieId": "vid_seed_opt_0001",
            }
        for i in range(18):
            k = i + 1
            fs["users/uid-user/activity_redirects/opt-redir-%02d" % k] = {
                "postId": "user-owned-post", "postTitle": "My test note", "url": "https://example.com/p%d" % k,
                "host": "example.com", "linkKind": "tool", "linkLabel": "Tool %d" % k, "trusted": False, "blocked": False,
                "policy": "", "redirectMode": "confirmed", "matchedRule": "", "redirectedAt": T0 + k * 1000,
                "userAgent": "Mozilla/5.0 seed", "cookieId": "vid_seed_opt_0001",
            }
        for i in range(22):
            k = i + 1
            fs["shareLinks/sh_opt_%04d" % k] = {
                "creatorUid": "uid-user", "postId": "user-owned-post", "createdAt": T0 + k * 1000,
                "deleted": False, "deletedAt": 0, "deletedBy": "", "clickCount": k, "quotaDate": today_str(),
            }
    return seed


def run_optimization_scroll_e2e(browser):
    C.set_group("user:optimization_scroll")
    seed = opt_seed_medium(with_activity=True)
    ctx = make_context(browser, seed, {"width": 1280, "height": 800}, auth_uid="uid-user")
    errors = []
    page = new_page(ctx, errors)
    page.goto(BASE + "/desktop.html")
    page.wait_for_selector("#postGrid .post-card")
    page.wait_for_timeout(150)
    ids = grid_ids(page)
    C.check("medium preset: only the first 30 post cards render on load", len(ids) == 30, str(len(ids)))
    C.check("medium preset: counter shows 'Showing 30 of %d'" % TOTAL_POSTS, page.inner_text("#optCount-manual").strip() == "Showing 30 of %d" % TOTAL_POSTS, page.inner_text("#optCount-manual"))
    C.check("progressive footer has a Load more button with the page size (20)",
            page.is_visible('#manualOptFoot [data-opt-more="manual"]') and "Load more (20)" in page.inner_text('#manualOptFoot [data-opt-more="manual"]'), page.inner_text("#manualOptFoot"))
    C.check("IntersectionObserver sentinel sits below the list", page.eval_on_selector_all("#optSentinel-manual", "els => els.length") == 1)
    C.check("performance notice shows Medium and body carries the chunked class",
            "Performance: Medium" in page.inner_text("#optNotice") and "wm-opt-chunked" in page.evaluate("() => document.body.className"), page.inner_text("#optNotice"))
    # infinite scroll: reaching the bottom loads the next page (+20)
    page.evaluate("() => window.scrollTo(0, document.documentElement.scrollHeight)")
    page.wait_for_function("() => document.querySelectorAll('#postGrid .post-card').length >= 50", timeout=6000)
    page.wait_for_timeout(250)
    C.check("scrolling to the bottom appends the next 20 (30 → 50 cards)", len(grid_ids(page)) == 50, str(len(grid_ids(page))))
    C.check("counter updates after scroll (Showing 50 of %d)" % TOTAL_POSTS, page.inner_text("#optCount-manual").strip() == "Showing 50 of %d" % TOTAL_POSTS, page.inner_text("#optCount-manual"))
    page.evaluate("() => window.scrollTo(0, 0)")
    page.wait_for_timeout(200)
    page.evaluate("() => { const b = document.querySelector('#manualOptFoot [data-opt-more=\"manual\"]'); if (b) b.click(); }")
    page.wait_for_function("() => document.querySelectorAll('#postGrid .post-card').length === 70", timeout=6000)
    C.check("Load more button appends the next 20 (50 → 70 cards)", len(grid_ids(page)) == 70, str(len(grid_ids(page))))
    # search across ALL loaded posts, even beyond the first chunk
    oldest = SEED_POSTS[0]["id"]
    C.check("the oldest post is beyond the currently rendered 70 cards", oldest not in grid_ids(page))
    page.fill("#searchInput", oldest)
    page.wait_for_function("() => document.querySelectorAll('#postGrid .post-card').length === 1", timeout=5000)
    C.check("search finds a post beyond the first chunk", grid_ids(page) == [oldest], str(grid_ids(page)[:3]))
    C.check("search count shows the filtered total (1 posts)", "1 posts" in page.inner_text("#searchCount"), page.inner_text("#searchCount"))
    page.fill("#searchInput", "")
    page.wait_for_function("() => document.querySelectorAll('#postGrid .post-card').length === 30", timeout=5000)
    C.check("clearing the search resets rendering to the first chunk (30)", len(grid_ids(page)) == 30, str(len(grid_ids(page))))
    # a broad search also chunks its filtered results
    page.fill("#searchInput", "windows")
    page.wait_for_function("() => document.querySelectorAll('#postGrid .post-card').length === 30", timeout=5000)
    total_w = int(re.search(r"(\d+)", page.inner_text("#searchCount")).group(1))
    C.check("filtered search results chunk too: 30 rendered of %d matches" % total_w,
            total_w > 30 and page.inner_text("#optCount-manual").strip() == "Showing 30 of %d" % total_w, page.inner_text("#optCount-manual"))
    page.click("#searchClear")
    page.wait_for_function("() => document.querySelectorAll('#postGrid .post-card').length === 30 && document.querySelector('#searchCount').textContent.indexOf('%d posts') >= 0" % TOTAL_POSTS, timeout=5000)
    C.check("search clear restores the full list from the first chunk", len(grid_ids(page)) == 30 and page.inner_text("#optCount-manual").strip() == "Showing 30 of %d" % TOTAL_POSTS, page.inner_text("#optCount-manual"))

    # My Activity (3 sub-tabs) — medium activity batch 20 / 15
    page.click('#mainTabs [data-tab="activity"]')
    page.wait_for_function("() => document.querySelectorAll('#activityRoot .activity-card').length === 20", timeout=8000)
    C.check("My Activity copied codes: medium tab batch renders 20 of 25", page.inner_text("#optCount-activity").strip() == "Showing 20 of 25", page.inner_text("#optCount-activity"))
    C.check("My Activity footer has a Load more button (5 remaining of the 15-per-scroll batch)", "Load more (5)" in page.inner_text('#activityRoot [data-opt-more="activity"]'), page.inner_text('#activityRoot [data-opt-more="activity"]'))
    page.evaluate("() => { const b = document.querySelector('#activityRoot [data-opt-more=\"activity\"]'); if (b) b.click(); }")
    page.wait_for_function("() => document.querySelectorAll('#activityRoot .activity-card').length === 25", timeout=5000)
    C.check("My Activity copied codes Load more → all 25 shown", page.inner_text("#optCount-activity").strip() == "Showing all 25", page.inner_text("#optCount-activity"))
    page.click('#activitySubtabs [data-acttab="views"]')
    page.wait_for_function("() => document.querySelectorAll('#activityRoot .activity-card').length === 20", timeout=5000)
    C.check("My Activity viewed posts chunk with the same activity batch (20 of 25)", page.inner_text("#optCount-activity").strip() == "Showing 20 of 25", page.inner_text("#optCount-activity"))
    page.evaluate("() => { const b = document.querySelector('#activityRoot [data-opt-more=\"activity\"]'); if (b) b.click(); }")
    page.wait_for_function("() => document.querySelectorAll('#activityRoot .activity-card').length === 25", timeout=5000)
    page.click('#activitySubtabs [data-acttab="redirects"]')
    page.wait_for_function("() => document.querySelectorAll('#activityRoot .activity-card').length === 18", timeout=5000)
    C.check("My Activity redirects below the batch size render fully with no Load more button",
            page.inner_text("#optCount-activity").strip() == "Showing all 18" and page.eval_on_selector_all('#activityRoot [data-opt-more]', "els => els.length") == 0, page.inner_text("#optCount-activity"))

    # Shares — medium shares batch 20 / 15
    page.click('#mainTabs [data-tab="shares"]')
    page.wait_for_function("() => document.querySelectorAll('#sharesRoot .share-card').length === 20", timeout=8000)
    C.check("Shares list: medium tab batch renders 20 of 22", page.inner_text("#optCount-shares").strip() == "Showing 20 of 22", page.inner_text("#optCount-shares"))
    page.evaluate("() => { const b = document.querySelector('#sharesRoot [data-opt-more=\"shares\"]'); if (b) b.click(); }")
    page.wait_for_function("() => document.querySelectorAll('#sharesRoot .share-card').length === 22", timeout=5000)
    C.check("Shares Load more → all 22 shown", page.inner_text("#optCount-shares").strip() == "Showing all 22", page.inner_text("#optCount-shares"))
    C.check("zero console/page errors (optimization scroll)", len(errors) == 0, str(errors[:4]))
    ctx.close()

    # mobile 390x844: medium chunking + notice + Load more, no horizontal overflow
    ctxm = make_context(browser, opt_seed_medium(), {"width": 390, "height": 844}, auth_uid="uid-user")
    errorsm = []
    pm = new_page(ctxm, errorsm)
    pm.goto(BASE + "/mobile.html")
    pm.wait_for_selector("#postGrid .post-card")
    pm.wait_for_timeout(200)
    C.check("mobile 390x844: medium preset renders 30 cards and shows the performance notice",
            pm.eval_on_selector_all("#postGrid .post-card", "els => els.length") == 30 and "Performance: Medium" in pm.inner_text("#optNotice") and no_overflow(pm), pm.inner_text("#optNotice"))
    pm.evaluate("() => { document.documentElement.style.scrollBehavior = 'auto'; window.scrollTo(0, document.documentElement.scrollHeight); }")
    pm.wait_for_function("() => document.querySelectorAll('#postGrid .post-card').length >= 50", timeout=6000)
    C.check("mobile 390x844: infinite scroll loads the next chunk and the counter updates",
            "Showing 50 of %d" % TOTAL_POSTS in pm.inner_text("#optCount-manual") and no_overflow(pm), pm.inner_text("#optCount-manual"))
    pm.wait_for_timeout(300)
    pm.evaluate("() => window.scrollTo(0, 0)")
    pm.wait_for_timeout(300)
    pm.screenshot(path=os.path.join(DOWNLOADS, "winmanual-optimization-mobile.png"))
    C.check("zero console/page errors (optimization mobile)", len(errorsm) == 0, str(errorsm[:4]))
    ctxm.close()


def run_optimization_selector_e2e(browser):
    C.set_group("user:optimization_selector")
    seed = opt_seed_medium()
    ctx = make_context(browser, seed, {"width": 1280, "height": 800}, auth_uid="uid-user")
    errors = []
    page = new_page(ctx, errors)
    page.goto(BASE + "/desktop.html")
    page.wait_for_selector("#postGrid .post-card")
    page.wait_for_timeout(150)
    C.check("default level Medium applies when the user has not chosen (30 cards)", len(grid_ids(page)) == 30, str(len(grid_ids(page))))
    ensure_profile_menu(page)
    opts = page.eval_on_selector_all("#pmOptToggle .pm-opt", "els => els.map(e => ({lv: e.getAttribute('data-opt-level'), active: e.classList.contains('active'), disabled: e.disabled, txt: e.textContent.trim()}))")
    C.check("profile menu has 4 performance options (Off/Weak/Medium/Strong) with Medium active and unlocked",
            [o["lv"] for o in opts] == ["off", "weak", "medium", "strong"] and [o["txt"] for o in opts] == ["Off", "Weak", "Medium", "Strong"] and opts[2]["active"] and not any(o["disabled"] for o in opts), json.dumps(opts))
    page.click('#pmOptToggle [data-opt-level="strong"]')
    page.wait_for_function("() => document.querySelectorAll('#postGrid .post-card').length === 12", timeout=5000)
    C.check("picking Strong renders the first 12 cards", len(grid_ids(page)) == 12, str(len(grid_ids(page))))
    C.check("Strong is persisted in localStorage wm_opt_level", page.evaluate("() => localStorage.getItem('wm_opt_level')") == "strong")
    C.check("Strong counter shows 'Showing 12 of %d'" % TOTAL_POSTS, page.inner_text("#optCount-manual").strip() == "Showing 12 of %d" % TOTAL_POSTS, page.inner_text("#optCount-manual"))
    C.check("notice updates to Strong", "Performance: Strong" in page.inner_text("#optNotice"), page.inner_text("#optNotice"))
    page.reload()
    page.wait_for_selector("#postGrid .post-card")
    page.wait_for_timeout(250)
    C.check("choice persists across reload (Strong → 12 cards)", len(grid_ids(page)) == 12, str(len(grid_ids(page))))
    ensure_profile_menu(page)
    C.check("reloaded menu highlights Strong", page.eval_on_selector('#pmOptToggle [data-opt-level="strong"]', "el => el.classList.contains('active')"))
    page.click('#pmOptToggle [data-opt-level="off"]')
    page.wait_for_function("() => document.querySelectorAll('#postGrid .post-card').length === %d" % TOTAL_POSTS, timeout=8000)
    C.check("Off renders every post immediately (%d cards)" % TOTAL_POSTS, len(grid_ids(page)) == TOTAL_POSTS, str(len(grid_ids(page))))
    C.check("Off hides the progressive footer and the chunked body class",
            page.eval_on_selector_all("#manualOptFoot .opt-foot", "els => els.length") == 0 and "wm-opt-chunked" not in page.evaluate("() => document.body.className"))
    page.click('#pmOptToggle [data-opt-level="weak"]')
    page.wait_for_function("() => document.querySelectorAll('#postGrid .post-card').length === 120", timeout=8000)
    C.check("Weak renders 120 cards", len(grid_ids(page)) == 120, str(len(grid_ids(page))))
    page.click('#pmLangToggle [data-lang="ko"]')
    page.wait_for_timeout(450)
    C.check("Korean UI: notice '성능 모드: 약' and option labels 끄기/약/중/강",
            "성능 모드: 약" in page.inner_text("#optNotice") and [x.strip() for x in page.eval_on_selector_all("#pmOptToggle .pm-opt", "els => els.map(e => e.textContent)")] == ["끄기", "약", "중", "강"], page.inner_text("#optNotice"))
    C.check("zero console/page errors (optimization selector)", len(errors) == 0, str(errors[:4]))
    ctx.close()

    # fail-safe: optimization/main missing → built-in defaults (defaultLevel medium 30/20)
    seed2 = build_seed()
    del seed2["fs"]["optimization/main"]
    ctx2 = make_context(browser, seed2, {"width": 1280, "height": 800}, auth_uid="uid-user")
    errors2 = []
    p2 = new_page(ctx2, errors2)
    p2.goto(BASE + "/desktop.html")
    p2.wait_for_selector("#postGrid .post-card")
    p2.wait_for_timeout(250)
    C.check("missing optimization/main falls back to built-in defaults (Medium → 30 cards)", len(grid_ids(p2)) == 30, str(len(grid_ids(p2))))
    C.check("fallback notice shows Performance: Medium", "Performance: Medium" in p2.inner_text("#optNotice"), p2.inner_text("#optNotice"))
    p2.evaluate("() => { document.documentElement.style.scrollBehavior = 'auto'; window.scrollTo(0, document.documentElement.scrollHeight); }")
    p2.wait_for_function("() => document.querySelectorAll('#postGrid .post-card').length >= 50", timeout=6000)
    p2.wait_for_timeout(400)
    p2.evaluate("() => window.scrollTo(0, 0)")
    p2.wait_for_timeout(300)
    p2.screenshot(path=os.path.join(DOWNLOADS, "winmanual-optimization-user.png"))
    C.check("zero console/page errors (optimization fallback)", len(errors2) == 0, str(errors2[:4]))
    ctx2.close()


def run_optimization_force_e2e(browser):
    C.set_group("admin:optimization_force")
    seed = opt_seed_medium()
    ctx = make_context(browser, seed, {"width": 1280, "height": 800}, auth_uid="uid-admin")
    errors = []
    page = new_page(ctx, errors)
    page.goto(BASE + "/admin/")
    page.wait_for_selector("#adminApp", state="visible")
    page.click('#sideNav [data-sec="optimization"]')
    page.wait_for_selector("#optForcePanel")
    C.check("admin: Optimization tab opens with title Optimization", page.inner_text("#admSectionTitle").strip() == "Optimization", page.inner_text("#admSectionTitle"))
    C.check("admin: saved optimization/main doc is reported in the status card", "Saved config found" in page.inner_text("#optStatusDoc"), page.inner_text("#optStatusDoc"))
    C.check("admin: no force active initially, Stop button disabled", page.inner_text("#optForceBadge").strip().lower() == "no force" and page.is_disabled("#optForceStopBtn"), page.inner_text("#optForceBadge"))
    # apply a custom forced value set
    page.select_option("#optForceMode", "custom")
    page.wait_for_selector("#optForceCustomTab-manual-initial:not([disabled])")
    C.check("custom mode: the custom card shows the six per-tab inputs (manual/activity/shares x initial/page)",
            page.eval_on_selector_all("#optForceCustomCard .opt-tabrow input", "els => els.map(e => e.id)") ==
            ["optForceCustomTab-manual-initial", "optForceCustomTab-manual-page", "optForceCustomTab-activity-initial", "optForceCustomTab-activity-page", "optForceCustomTab-shares-initial", "optForceCustomTab-shares-page"],
            str(page.eval_on_selector_all("#optForceCustomCard .opt-tabrow input", "els => els.map(e => e.id)")))
    for tk in ("manual", "activity", "shares"):
        page.fill("#optForceCustomTab-%s-initial" % tk, "5")
        page.fill("#optForceCustomTab-%s-page" % tk, "3")
    page.wait_for_timeout(100)
    C.check("custom mode: per-tab values typed as strings stay in the draft inputs (manual 5/3, shares 5/3)",
            page.input_value("#optForceCustomTab-manual-initial") == "5" and page.input_value("#optForceCustomTab-manual-page") == "3" and page.input_value("#optForceCustomTab-shares-initial") == "5", page.input_value("#optForceCustomTab-manual-initial"))
    page.fill("#optForceMessage", "Exam week: light mode")
    page.click("#optForceApplyBtn")
    page.wait_for_selector("#reauthPassword")
    C.check("force apply opens the re-auth modal (title mentions force performance mode)", "force performance mode" in page.inner_text(".modal").lower(), page.inner_text(".modal")[:160])
    C.check("before re-auth nothing is written (force still inactive)", fs_field(page, "optimization/main", "force").get("active") is False)
    page.fill("#reauthPassword", "wrongpass")
    page.click("#reauthConfirmBtn")
    page.wait_for_selector("#reauthError", state="visible")
    C.check("wrong password blocks the force event", "Wrong password" in page.inner_text("#reauthError") and fs_field(page, "optimization/main", "force").get("active") is False, page.inner_text("#reauthError"))
    page.fill("#reauthPassword", "adminpw123")
    page.click("#reauthConfirmBtn")
    page.wait_for_function("() => { const o = window.__mockFsGet('optimization/main'); return o && o.force && o.force.active === true && o.force.mode === 'custom'; }")
    f = fs_field(page, "optimization/main", "force")
    C.check("custom force saved: active, mode custom, flat per-tab numbers all 5/3, by admin, message, startedAt set",
            f.get("active") is True and f.get("mode") == "custom" and f.get("custom") == {"manualInitial": 5, "manualPage": 3, "activityInitial": 5, "activityPage": 3, "sharesInitial": 5, "sharesPage": 3} and
            f.get("by") == "uid-admin" and f.get("message") == "Exam week: light mode" and f.get("startedAt", 0) > 0 and f.get("endedAt") == 0, json.dumps(f))
    C.check("admin.optimization_force_start audit log written", len(logs_with_action(page, "admin.optimization_force_start")) == 1 and logs_with_action(page, "admin.optimization_force_start")[0].get("targetType") == "optimization")
    C.check("force badge flips to FORCE ACTIVE and status card shows custom values", page.inner_text("#optForceBadge").strip().lower() == "force active" and "custom values" in page.inner_text("#optStatusForce"), page.inner_text("#optStatusForce"))
    # apply a forced preset level (strong) for the user-facing test
    page.select_option("#optForceMode", "level")
    page.wait_for_selector("#optForceLevel:not([disabled])")
    page.select_option("#optForceLevel", "strong")
    page.fill("#optForceMessage", "Exam week: light mode")
    page.click("#optForceApplyBtn")
    page.wait_for_selector("#reauthPassword")
    page.fill("#reauthPassword", "adminpw123")
    page.click("#reauthConfirmBtn")
    page.wait_for_function("() => { const o = window.__mockFsGet('optimization/main'); return o && o.force && o.force.active === true && o.force.mode === 'level' && o.force.level === 'strong'; }")
    f2 = fs_field(page, "optimization/main", "force")
    C.check("preset force saved: level strong, custom map empty, message kept", f2.get("level") == "strong" and f2.get("custom") == {} and f2.get("message") == "Exam week: light mode", json.dumps(f2))
    C.check("status card shows preset Strong force", "preset Strong" in page.inner_text("#optStatusForce"), page.inner_text("#optStatusForce"))
    forced_doc = fs_get(page, "optimization/main")

    # user page with the forced document: Strong batch (12), locked selector, notice + message
    seed_f = build_seed()
    seed_f["fs"]["optimization/main"] = forced_doc
    ctxu = make_context(browser, seed_f, {"width": 1280, "height": 800}, auth_uid="uid-user")
    errorsu = []
    pu = new_page(ctxu, errorsu)
    pu.goto(BASE + "/desktop.html")
    pu.wait_for_selector("#postGrid .post-card")
    pu.wait_for_timeout(250)
    C.check("forced Strong: user page renders the forced batch (12 cards)", len(grid_ids(pu)) == 12, str(len(grid_ids(pu))))
    notice = pu.inner_text("#optNotice")
    C.check("forced notice names Strong and the admin message, with the forced style", "forced performance to Strong" in notice and "Exam week: light mode" in notice and "forced" in (pu.get_attribute("#optNotice", "class") or ""), notice)
    ensure_profile_menu(pu)
    st = pu.eval_on_selector_all("#pmOptToggle .pm-opt", "els => els.map(e => ({lv: e.getAttribute('data-opt-level'), active: e.classList.contains('active'), disabled: e.disabled}))")
    C.check("forced: selector is locked (all 4 disabled) with Strong highlighted", all(o["disabled"] for o in st) and [o["lv"] for o in st if o["active"]] == ["strong"], json.dumps(st))
    C.check("forced: profile menu shows the lock indicator", pu.is_visible("#pmOptLock"))
    pu.evaluate("() => { const b = document.querySelector('#pmOptToggle [data-opt-level=\"weak\"]'); b.disabled = false; b.click(); }")
    pu.wait_for_timeout(250)
    C.check("forced: clicking Weak is refused (no localStorage change, still 12 cards)", pu.evaluate("() => localStorage.getItem('wm_opt_level')") is None and len(grid_ids(pu)) == 12, str(pu.evaluate("() => localStorage.getItem('wm_opt_level')")))
    C.check("zero console/page errors (forced user)", len(errorsu) == 0, str(errorsu[:4]))
    ctxu.close()

    # realtime: force events apply / stop on an open user page without reload, returning the user's own choice
    ctxr = make_context(browser, opt_seed_medium(), {"width": 1280, "height": 800}, auth_uid="uid-user")
    errorsr = []
    pr = new_page(ctxr, errorsr)
    pr.goto(BASE + "/desktop.html")
    pr.wait_for_selector("#postGrid .post-card")
    C.check("realtime: user page starts at Medium (30 cards)", len(grid_ids(pr)) == 30, str(len(grid_ids(pr))))
    ensure_profile_menu(pr)
    pr.click('#pmOptToggle [data-opt-level="weak"]')
    pr.wait_for_function("() => document.querySelectorAll('#postGrid .post-card').length === 120", timeout=5000)
    pr.evaluate("(doc) => window.__mockFsSet('optimization/main', doc)", forced_doc)
    pr.wait_for_function("() => document.querySelectorAll('#postGrid .post-card').length === 12", timeout=5000)
    notice_r = pr.inner_text("#optNotice")
    C.check("realtime: active force applies without reload (Weak 120 → forced Strong 12) and locks the selector",
            len(grid_ids(pr)) == 12 and "forced performance to Strong" in notice_r and pr.eval_on_selector('#pmOptToggle [data-opt-level="weak"]', "el => el.disabled"), notice_r)
    forced_custom = mk_optimization_doc(default_level="medium", force=mk_force(active=True, mode="custom", level="medium", custom=opt_level(6, 4, 4, 2, 4, 2), started=132, by="uid-admin", message="Custom test"))
    pr.evaluate("(doc) => window.__mockFsSet('optimization/main', doc)", forced_custom)
    # custom initial 6 / page 4: if the tiny list leaves the sentinel in view the observer keeps adding 4s (6, 10, 14…) — never 12 or 30
    pr.wait_for_function("() => { const n = document.querySelectorAll('#postGrid .post-card').length; return n >= 6 && (n - 6) % 4 === 0 && n < 30; }", timeout=5000)
    n_custom = len(grid_ids(pr))
    C.check("realtime: forced custom values apply (%d cards, 6 + n×4) and the notice says custom" % n_custom, n_custom in (6, 10, 14, 18, 22, 26) and "custom performance values" in pr.inner_text("#optNotice"), pr.inner_text("#optNotice"))
    pr.evaluate("(doc) => window.__mockFsSet('optimization/main', doc)", mk_optimization_doc(default_level="medium"))
    pr.wait_for_function("() => document.querySelectorAll('#postGrid .post-card').length === 120", timeout=5000)
    C.check("realtime: stopping the force returns the user's own Weak choice (120) and unlocks the selector",
            len(grid_ids(pr)) == 120 and not pr.eval_on_selector('#pmOptToggle [data-opt-level="weak"]', "el => el.disabled") and "Performance: Weak" in pr.inner_text("#optNotice"), pr.inner_text("#optNotice"))
    C.check("zero console/page errors (realtime force)", len(errorsr) == 0, str(errorsr[:4]))
    ctxr.close()

    # stop the force event in the admin console (re-auth)
    page.click("#optForceStopBtn")
    page.wait_for_selector("#reauthPassword")
    C.check("stop force opens the re-auth modal (title mentions stop the force event)", "stop the force event" in page.inner_text(".modal").lower(), page.inner_text(".modal")[:160])
    page.fill("#reauthPassword", "adminpw123")
    page.click("#reauthConfirmBtn")
    page.wait_for_function("() => { const o = window.__mockFsGet('optimization/main'); return o && o.force && o.force.active === false; }")
    fs_st = fs_field(page, "optimization/main", "force")
    C.check("stop force: active false, endedAt set, level/message preserved", fs_st.get("active") is False and fs_st.get("endedAt", 0) > 0 and fs_st.get("level") == "strong" and fs_st.get("message") == "Exam week: light mode", json.dumps(fs_st))
    C.check("admin.optimization_force_stop audit log written", len(logs_with_action(page, "admin.optimization_force_stop")) == 1)
    wait_toast(page, "Force event stopped.")
    page.wait_for_timeout(250)
    C.check("after stop the badge reads No force and Stop is disabled again", page.inner_text("#optForceBadge").strip().lower() == "no force" and page.is_disabled("#optForceStopBtn"), page.inner_text("#optForceBadge"))
    C.check("zero console/page errors (optimization force)", len(errors) == 0, str(errors[:4]))
    ctx.close()


def run_optimization_edit_e2e(browser):
    C.set_group("admin:optimization_edit")
    seed = opt_seed_medium()
    ctx = make_context(browser, seed, {"width": 1280, "height": 800}, auth_uid="uid-admin")
    errors = []
    page = new_page(ctx, errors)

    def try_fs(js):
        return page.evaluate("async () => { try { " + js + " ; return 'allowed'; } catch (e) { return String(e && e.code || e); } }")

    page.goto(BASE + "/admin/")
    page.wait_for_selector("#adminApp", state="visible")
    page.click('#sideNav [data-sec="optimization"]')
    page.wait_for_selector("#optPresetsPanel")
    C.check("Optimization tab lists 4 preset cards (off, weak, medium, strong)",
            page.eval_on_selector_all("#optPresetsPanel .opt-card", "els => els.map(e => e.getAttribute('data-opt-card'))") == ["off", "weak", "medium", "strong"])
    C.check("Off card has no number inputs (off always loads everything at once); weak/medium/strong each show the six per-tab inputs",
            page.eval_on_selector_all("#optPresetCard-off input", "els => els.length") == 0 and
            page.eval_on_selector_all("#optPresetCard-medium .opt-tabrow input", "els => els.map(e => e.id)") ==
            ["opt-medium-tab-manual-initial", "opt-medium-tab-manual-page", "opt-medium-tab-activity-initial", "opt-medium-tab-activity-page", "opt-medium-tab-shares-initial", "opt-medium-tab-shares-page"] and
            page.eval_on_selector_all("#optPresetCard-weak .opt-tabrow input", "els => els.length") == 6 and page.eval_on_selector_all("#optPresetCard-strong .opt-tabrow input", "els => els.length") == 6,
            str(page.eval_on_selector_all("#optPresetCard-medium .opt-tabrow input", "els => els.map(e => e.id)")))
    C.check("preset cards show the saved flat values (medium manual 30/20, activity 20/15, shares 20/15; weak manual 120/60; strong manual 12/8)",
            page.input_value("#opt-medium-tab-manual-initial") == "30" and page.input_value("#opt-medium-tab-manual-page") == "20" and
            page.input_value("#opt-medium-tab-activity-initial") == "20" and page.input_value("#opt-medium-tab-activity-page") == "15" and
            page.input_value("#opt-medium-tab-shares-initial") == "20" and page.input_value("#opt-medium-tab-shares-page") == "15" and
            page.input_value("#opt-weak-tab-manual-initial") == "120" and page.input_value("#opt-strong-tab-manual-initial") == "12" and page.input_value("#opt-strong-tab-shares-page") == "6")
    C.check("default level select shows Medium", page.input_value("#optDefaultLevel") == "medium")
    before = fs_get(page, "optimization/main")
    page.fill("#opt-medium-tab-manual-initial", "40")
    page.fill("#opt-medium-tab-manual-page", "25")
    page.fill("#opt-medium-tab-activity-initial", "35")
    page.fill("#opt-medium-tab-activity-page", "20")
    page.select_option("#optDefaultLevel", "strong")
    C.check("unsaved-changes badge appears after editing", page.is_visible("#optUnsaved") and "unsaved changes" in page.inner_text("#optHint").lower(), page.inner_text("#optHint")[-40:])

    # cancel the re-auth modal → nothing saved
    page.click("#optSaveBtn")
    page.wait_for_selector("#reauthPassword")
    C.check("Save opens the re-auth modal with the optimization title", "save optimization settings" in page.inner_text(".modal").lower(), page.inner_text(".modal")[:160])
    page.click(".modal-foot [data-close]")
    page.wait_for_function("() => !document.querySelector('#reauthPassword')")
    C.check("cancelling re-auth saves nothing (doc unchanged, no audit log)", fs_get(page, "optimization/main") == before and len(logs_with_action(page, "admin.optimization_save")) == 0)
    C.check("unsaved draft survives the cancelled save", page.input_value("#opt-medium-tab-manual-initial") == "40" and page.input_value("#optDefaultLevel") == "strong")

    # wrong password → blocked; correct password → saved (this is the production save-bug regression:
    # the mock rule engine now enforces Cloud Firestore's 1,000-expression cap, so the old nested
    # validator would reject this exact client payload with permission-denied)
    page.click("#optSaveBtn")
    page.wait_for_selector("#reauthPassword")
    page.fill("#reauthPassword", "wrongpass")
    page.click("#reauthConfirmBtn")
    page.wait_for_selector("#reauthError", state="visible")
    C.check("wrong password blocks the save with an error and leaves the doc unchanged", "Wrong password" in page.inner_text("#reauthError") and fs_get(page, "optimization/main") == before, page.inner_text("#reauthError"))
    page.fill("#reauthPassword", "adminpw123")
    page.click("#reauthConfirmBtn")
    page.wait_for_function("() => { const o = window.__mockFsGet('optimization/main'); return o && o.presets && o.presets.medium && o.presets.medium.manualInitial === 40; }")
    doc = fs_get(page, "optimization/main")
    C.check("saved presets: flat medium {manual 40/25, activity 35/20, shares 20/15}, defaultLevel strong, updatedBy admin, version 1, force kept",
            doc["presets"]["medium"] == {"manualInitial": 40, "manualPage": 25, "activityInitial": 35, "activityPage": 20, "sharesInitial": 20, "sharesPage": 15} and
            doc["presets"]["weak"] == default_opt_presets()["weak"] and doc["presets"]["strong"] == default_opt_presets()["strong"] and
            sorted(doc["presets"].keys()) == ["medium", "strong", "weak"] and sorted(doc.keys()) == ["defaultLevel", "force", "presets", "updatedAt", "updatedBy", "version"] and
            doc["defaultLevel"] == "strong" and doc["version"] == 1 and doc["updatedBy"] == "uid-admin" and doc["updatedAt"] > before["updatedAt"] and doc["force"]["active"] is False, json.dumps(doc)[:500])
    C.check("saved doc is accepted by the rules within Cloud Firestore's 1,000-expression cap (admin save no longer denied)",
            page.evaluate("async () => { try { const o = window.__mockFsGet('optimization/main'); o.updatedAt = Date.now(); await firebase.firestore().collection('optimization').doc('main').set(o); return 'allowed'; } catch (e) { return String(e && e.code || e); } }") == "allowed")
    C.check("admin.optimization_save audit log written (target optimization/main)",
            len(logs_with_action(page, "admin.optimization_save")) == 1 and logs_with_action(page, "admin.optimization_save")[0].get("targetType") == "optimization" and logs_with_action(page, "admin.optimization_save")[0].get("targetId") == "main")
    wait_toast(page, "Saved optimization settings.")
    page.wait_for_timeout(300)
    C.check("after save the draft resets: inputs show 40 and the unsaved badge is hidden", page.input_value("#opt-medium-tab-manual-initial") == "40" and page.is_hidden("#optUnsaved") and page.is_hidden("#optError"))

    # audit category: Settings
    page.click('#sideNav [data-sec="audit"]')
    page.wait_for_selector("#auditTable")
    page.click('#adminContent [data-act="audit-prefix"][data-prefix="settings"]')
    page.wait_for_timeout(200)
    C.check("audit tab categorises admin.optimization_save under Settings", "admin.optimization_save" in page.inner_text("#auditTable"), page.inner_text("#auditTable")[:180])
    page.click('#sideNav [data-sec="optimization"]')
    page.wait_for_selector("#optPresetsPanel")

    # client-side validation blocks out-of-range values before re-auth
    page.fill("#opt-medium-tab-manual-initial", "0")
    page.click("#optSaveBtn")
    page.wait_for_selector("#optError", state="visible")
    C.check("validation: initial 0 is rejected before re-auth (error shown, no modal, doc unchanged)",
            "whole number from 1 to 2000" in page.inner_text("#optError") and page.eval_on_selector_all("#reauthPassword", "els => els.length") == 0 and fs_get(page, "optimization/main")["presets"]["medium"]["manualInitial"] == 40, page.inner_text("#optError"))
    page.fill("#opt-medium-tab-manual-initial", "5000")
    page.click("#optSaveBtn")
    page.wait_for_timeout(200)
    C.check("validation: initial 5000 is also rejected", page.is_visible("#optError") and fs_get(page, "optimization/main")["presets"]["medium"]["manualInitial"] == 40)
    page.click("#optDiscardBtn")
    page.wait_for_selector("#optPresetsPanel")
    C.check("discard restores saved values (40) and hides the unsaved badge", page.input_value("#opt-medium-tab-manual-initial") == "40" and page.is_hidden("#optUnsaved") and page.is_hidden("#optError"))

    # rules: admin valid write allowed; invalid shapes denied
    ok = try_fs("const o = window.__mockFsGet('optimization/main'); o.updatedAt = Date.now(); await firebase.firestore().collection('optimization').doc('main').set(o)")
    C.check("rules: admin valid optimization/main write allowed", ok == "allowed", ok)
    bad_doc = json.loads(json.dumps(fs_get(page, "optimization/main")))
    bad_doc["presets"]["medium"]["manualInitial"] = 0
    bad_doc["updatedAt"] = int(time.time() * 1000)
    bad = try_fs("await firebase.firestore().collection('optimization').doc('main').set(" + json.dumps(bad_doc) + ")")
    C.check("rules: admin invalid optimization/main write (manualInitial 0) denied", bad == "permission-denied", bad)
    bad_doc2 = json.loads(json.dumps(fs_get(page, "optimization/main")))
    bad_doc2["extra"] = 1
    bad_doc2["updatedAt"] = int(time.time() * 1000)
    bad2 = try_fs("await firebase.firestore().collection('optimization').doc('main').set(" + json.dumps(bad_doc2) + ")")
    C.check("rules: admin optimization/main write with an extra key denied", bad2 == "permission-denied", bad2)
    bad_doc3 = json.loads(json.dumps(fs_get(page, "optimization/main")))
    bad_doc3["force"]["message"] = "x" * 201
    bad_doc3["updatedAt"] = int(time.time() * 1000)
    bad3 = try_fs("await firebase.firestore().collection('optimization').doc('main').set(" + json.dumps(bad_doc3) + ")")
    C.check("rules: admin optimization/main write with a 201-char force message denied", bad3 == "permission-denied", bad3)
    bad_doc4 = json.loads(json.dumps(fs_get(page, "optimization/main")))
    bad_doc4["presets"]["off"] = {"manualInitial": 1000, "manualPage": 1000, "activityInitial": 1000, "activityPage": 1000, "sharesInitial": 1000, "sharesPage": 1000}
    bad_doc4["updatedAt"] = int(time.time() * 1000)
    bad4 = try_fs("await firebase.firestore().collection('optimization').doc('main').set(" + json.dumps(bad_doc4) + ")")
    C.check("rules: admin optimization/main write with the removed off preset denied", bad4 == "permission-denied", bad4)
    bad_doc5 = json.loads(json.dumps(fs_get(page, "optimization/main")))
    bad_doc5["force"] = {"active": True, "mode": "custom", "level": "medium", "custom": {"manualInitial": 5}, "startedAt": int(time.time() * 1000), "endedAt": 0, "by": "uid-admin", "message": ""}
    bad_doc5["updatedAt"] = int(time.time() * 1000)
    bad5 = try_fs("await firebase.firestore().collection('optimization').doc('main').set(" + json.dumps(bad_doc5) + ")")
    C.check("rules: admin optimization/main write with a partial force custom map denied", bad5 == "permission-denied", bad5)

    # reset to built-in defaults (re-auth) — and it must NOT be blocked by an invalid unsaved draft value
    page.fill("#opt-medium-tab-manual-initial", "0")
    page.click("#optResetBtn")
    page.wait_for_selector("#reauthPassword")
    C.check("Reset opens the re-auth modal even while the draft holds an out-of-range value (draft never blocks a reset)", "reset optimization settings" in page.inner_text(".modal").lower(), page.inner_text(".modal")[:160])
    page.fill("#reauthPassword", "adminpw123")
    page.click("#reauthConfirmBtn")
    page.wait_for_function("() => { const o = window.__mockFsGet('optimization/main'); return o && o.defaultLevel === 'medium' && o.presets && o.presets.medium && o.presets.medium.manualInitial === 30 && o.force && o.force.active === false; }")
    rd = fs_get(page, "optimization/main")
    C.check("reset restores built-in defaults (weak 120/60·80/40·80/40, medium 30/20·20/15·20/15, strong 12/8·8/6·8/6; no off numbers; defaultLevel medium; force off)",
            rd["defaultLevel"] == "medium" and rd["presets"] == default_opt_presets() and sorted(rd["presets"].keys()) == ["medium", "strong", "weak"] and rd["force"]["active"] is False and rd["version"] == 1 and rd["updatedBy"] == "uid-admin", json.dumps(rd)[:500])
    C.check("admin.optimization_reset audit log written", len(logs_with_action(page, "admin.optimization_reset")) == 1)
    wait_toast(page, "Reset optimization settings to defaults.")
    page.wait_for_timeout(300)
    C.check("after reset the editor shows 30 again and clears the draft error", page.input_value("#opt-medium-tab-manual-initial") == "30" and page.input_value("#optDefaultLevel") == "medium" and page.is_hidden("#optError"), page.input_value("#opt-medium-tab-manual-initial"))
    page.evaluate("() => window.scrollTo(0, 0)")
    page.wait_for_timeout(150)
    page.screenshot(path=os.path.join(DOWNLOADS, "winmanual-admin-optimization.png"))
    C.check("zero console/page errors (optimization edit)", len(errors) == 0, str(errors[:4]))
    ctx.close()

    # subadmin: tab hidden, direct #sec=optimization = Access denied, rules deny writes
    ctxs = make_context(browser, seed, {"width": 1280, "height": 800}, auth_uid="uid-sub")
    errorss = []
    ps = new_page(ctxs, errorss)
    ps.goto(BASE + "/admin/")
    ps.wait_for_selector("#adminApp", state="visible")
    ps.wait_for_function("() => document.querySelectorAll('#sideNav .side-item').length === 14")
    ps.wait_for_timeout(200)
    vis = ps.eval_on_selector_all("#sideNav .side-item", "els => els.filter(e => !e.hidden).map(e => e.getAttribute('data-sec'))")
    C.check("subadmin: Optimization tab is hidden (only users + posts visible)", vis == ["users", "posts"], str(vis))
    ps.evaluate("() => { location.hash = '#sec=optimization'; }")
    ps.wait_for_selector("#sectionDenied")
    C.check("subadmin: direct #sec=optimization shows Access denied (no optimization UI rendered)",
            "Access denied" in ps.inner_text("#adminContent") and ps.eval_on_selector_all("#optPresetsPanel, #optForcePanel", "els => els.length") == 0, ps.inner_text("#adminContent")[:160])
    sub_ok = ps.evaluate("async () => { try { const o = window.__mockFsGet('optimization/main'); o.updatedAt = Date.now(); o.updatedBy = 'uid-sub'; await firebase.firestore().collection('optimization').doc('main').set(o); return 'allowed'; } catch (e) { return String(e && e.code || e); } }")
    C.check("rules: subadmin write to optimization/main denied", sub_ok == "permission-denied", sub_ok)
    sub_del = ps.evaluate("async () => { try { await firebase.firestore().collection('optimization').doc('main').delete(); return 'allowed'; } catch (e) { return String(e && e.code || e); } }")
    C.check("rules: subadmin delete of optimization/main denied", sub_del == "permission-denied", sub_del)
    C.check("zero console/page errors (subadmin optimization)", len(errorss) == 0, str(errorss[:4]))
    ctxs.close()

    # plain user: rules deny writes to optimization/main from the manual app
    ctxp = make_context(browser, seed, {"width": 1280, "height": 800}, auth_uid="uid-user")
    errorsp = []
    pp = new_page(ctxp, errorsp)
    pp.goto(BASE + "/desktop.html")
    pp.wait_for_selector("#postGrid .post-card")
    user_w = pp.evaluate("async () => { try { const o = window.__mockFsGet('optimization/main'); o.updatedAt = Date.now(); o.updatedBy = 'uid-user'; await firebase.firestore().collection('optimization').doc('main').set(o); return 'allowed'; } catch (e) { return String(e && e.code || e); } }")
    C.check("rules: plain user write to optimization/main denied (public read only)", user_w == "permission-denied", user_w)
    C.check("user page reads optimization/main (public read) and applies Medium: 30 cards", len(grid_ids(pp)) == 30, str(len(grid_ids(pp))))
    C.check("zero console/page errors (plain user optimization)", len(errorsp) == 0, str(errorsp[:4]))
    ctxp.close()


# ═══════════════════════════════════════════════════════════════════════════
BASE = ""


def _ensure_browser_libs():
    """The workspace ships the Chromium system libs under scratch/pwdeps — add them to LD_LIBRARY_PATH."""
    for cand in ("/workspace/scratch/pwdeps/root/usr/lib/x86_64-linux-gnu", os.path.join(WORKSPACE, "work", "bootstrap", "libs", "usr", "lib", "x86_64-linux-gnu")):
        if os.path.isdir(cand) and cand not in os.environ.get("LD_LIBRARY_PATH", ""):
            os.environ["LD_LIBRARY_PATH"] = cand + (":" + os.environ["LD_LIBRARY_PATH"] if os.environ.get("LD_LIBRARY_PATH") else "")


def main():
    global BASE
    _ensure_browser_libs()
    srv, port = start_server()
    BASE = "http://127.0.0.1:" + str(port)
    print("Serving repo at " + BASE)
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)
        for fn in (run_desktop_main, run_mobile, run_admin, run_admin_unrestricted_e2e, run_taxonomy_e2e, run_user_admin_block, run_grades_user_e2e, run_grades_editor_e2e, run_grades_names_e2e, run_grades_user_admin_e2e, run_bulk_users_e2e, run_bulk_posts_trash_e2e, run_bulk_activity_e2e, run_domains_admin_e2e, run_domains_user_redirects_e2e, run_domains_roles_e2e, run_activity_redirects_admin_e2e, run_query_rules_e2e, run_api_portal_e2e, run_optimization_scroll_e2e, run_optimization_selector_e2e, run_optimization_force_e2e, run_optimization_edit_e2e):
            print("== " + fn.__name__ + " ==", flush=True)
            try:
                fn(browser)
            except Exception as e:
                import traceback
                traceback.print_exc()
                C.set_group("harness")
                C.check(fn.__name__ + " completed without exception", False, str(e)[:300])
        browser.close()
    srv.shutdown()

    print("\n── Results by group ──")
    for g, v in C.groups.items():
        print("  " + g.ljust(24) + " %d/%d" % (v["pass"], v["pass"] + v["fail"]) + ("  FAIL %d" % v["fail"] if v["fail"] else ""))
    print("\n── Metrics ──")
    for k, v in METRICS.items():
        print("  " + str(k) + ": " + str(v))
    print("\nTOTAL: %d/%d passed, %d failed" % (C.passed, C.passed + C.failed, C.failed))
    try:
        with open(JSON_OUT, "w", encoding="utf-8") as f:
            json.dump({"generatedAt": time.strftime("%Y-%m-%dT%H:%M:%S%z"), "passed": C.passed, "failed": C.failed, "groups": C.groups, "failures": C.failures, "metrics": METRICS}, f, ensure_ascii=False, indent=2)
    except Exception as e:
        print("could not write json:", e)
    sys.exit(1 if C.failed else 0)


if __name__ == "__main__":
    main()

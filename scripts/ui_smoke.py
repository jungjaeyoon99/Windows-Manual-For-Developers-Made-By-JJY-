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
import json
import os
import re
import sys
import threading
import time
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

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
        for d in ("/share", "/admin"):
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
        today = time.strftime("%Y-%m-%d", time.localtime())
        fs["shareLinks/sh_seedadmin01"] = {"creatorUid": "uid-user", "postId": "user-owned-post", "createdAt": t0, "deleted": False, "deletedAt": 0, "deletedBy": "", "clickCount": 4, "quotaDate": today}
        fs["shareQuota/uid-user/days/" + today] = {"count": 1}
    return {"fs": fs, "accounts": ACCOUNTS}


def make_context(browser, seed, viewport, auth_uid=None, extra_init=""):
    ctx = browser.new_context(viewport=viewport, accept_downloads=True, permissions=["clipboard-read", "clipboard-write"])
    init = "window.__WM_MOCK_SEED = " + json.dumps(seed, ensure_ascii=False) + ";\n" + INIT_WRAPPERS
    if auth_uid:
        init += "\nwindow.__MOCK_AUTH_UID = '" + auth_uid + "';"
    if extra_init:
        init += "\n" + extra_init
    ctx.add_init_script(init)

    def handler(route):
        url = route.request.url
        try:
            if "gstatic.com/firebasejs" in url:
                route.fulfill(status=200, content_type="application/javascript; charset=utf-8", body=MOCK_BUNDLE_JS)
                return
            if "fonts.googleapis" in url or "fonts.gstatic" in url:
                route.fulfill(status=200, content_type="text/css", body="")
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


def fs_dump(page):
    return page.evaluate("() => window.__mockFsDump()")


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
    return page.eval_on_selector(".site-footer", "el => el.textContent.trim()")


def today_str():
    return time.strftime("%Y-%m-%d", time.localtime())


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
    C.check("desktop footer copyright exact", footer_text(page) == "© 2026 Jeong Jae Yun. All rights reserved.", footer_text(page))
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
    C.check("educational-institution pill shows exactly the %d school/academy posts" % SCHOOL_N, school_cards == SCHOOL_IDS and SCHOOL_N == 61 and "school-wifi-after-training" in school_cards, str(len(school_cards)))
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
    today = today_str()
    page.wait_for_function("() => window.__mockFsGet('shareQuota/uid-user/days/' + new Date().getFullYear() + '-' + String(new Date().getMonth()+1).padStart(2,'0') + '-' + String(new Date().getDate()).padStart(2,'0')) && window.__mockFsGet('shareQuota/uid-user/days/' + new Date().getFullYear() + '-' + String(new Date().getMonth()+1).padStart(2,'0') + '-' + String(new Date().getDate()).padStart(2,'0')).count === 1")
    links = {p[len("shareLinks/"):]: d for p, d in fs_dump(page).items() if p.startswith("shareLinks/")}
    quota = (fs_get(page, "shareQuota/uid-user/days/" + today) or {}).get("count")
    C.check("share link stored in Firestore shareLinks", len(links) == 1 and any(l.get("creatorUid") == "uid-user" and l.get("postId") == "bcdedit-safeboot-minimal-network" and l.get("deleted") is False and l.get("clickCount") == 0 for l in links.values()), str(links)[:200])
    C.check("shareQuota/{uid}/days/{today} incremented to 1", quota == 1, str(quota))
    first_share_id = list(links.keys())[0]
    # 2 more shares (limit 3)
    for i in range(2):
        page.click("#postShareBtn")
        page.wait_for_selector("#shareUrlInput")
        if i == 0:
            C.check("quota modal text shows 2 / 3", "2 / 3" in page.inner_text(".modal-body"), page.inner_text(".modal-body")[:160])
        page.click(".modal-head [data-close]")
        page.wait_for_timeout(150)
    page.wait_for_function("() => Object.keys(window.__mockFsDump()).filter(p => p.indexOf('shareLinks/') === 0).length === 3")
    page.wait_for_function("(d) => (window.__mockFsGet('shareQuota/uid-user/days/' + d) || {}).count === 3", arg=today)
    links = {p[len("shareLinks/"):]: d for p, d in fs_dump(page).items() if p.startswith("shareLinks/")}
    quota = (fs_get(page, "shareQuota/uid-user/days/" + today) or {}).get("count")
    C.check("3 share links created and quota is 3", len(links) == 3 and quota == 3, str({"links": len(links), "quota": quota}))
    # 4th should be blocked
    page.click("#postShareBtn")
    wait_toast(page, "Daily share limit reached")
    links_after_4th = len([p for p in fs_dump(page) if p.startswith("shareLinks/")])
    C.check("4th share blocked at dailyShareLimit (3)", links_after_4th == 3 and (fs_get(page, "shareQuota/uid-user/days/" + today) or {}).get("count") == 3)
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
    C.check("mobile footer copyright exact", footer_text(page) == "© 2026 Jeong Jae Yun. All rights reserved.", footer_text(page))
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
    C.check("admin footer copyright exact", footer_text(page) == "© 2026 Jeong Jae Yun. All rights reserved.", footer_text(page))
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
        ("subadmin read another user's shareQuota denied by rules", "await firebase.firestore().collection('shareQuota').doc('uid-user').collection('days').doc('" + today + "').get().then(() => 'allowed')"),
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
    C.check("admin sees all 13 sidebar tabs (Activity/Audit split + Grades + Domains)", nav_vis == ["overview", "users", "permissions", "posts", "shares", "sitecontrol", "activity", "audit", "trash", "seed", "taxonomy", "grades", "domains"], str(nav_vis))
    fit = page.evaluate("""() => {
      const nav = document.getElementById('sideNav');
      const items = Array.from(document.querySelectorAll('#sideNav .side-item')).map(e => e.getBoundingClientRect());
      const foot = document.querySelector('.side-foot').getBoundingClientRect();
      const side = document.querySelector('.sidebar').getBoundingClientRect();
      return { count: items.length, navScroll: nav.scrollHeight, navClient: nav.clientHeight,
        lastBottom: Math.max(...items.map(r => r.bottom)), footTop: foot.top, footBottom: foot.bottom,
        sideBottom: side.bottom, vh: window.innerHeight, navOverflow: getComputedStyle(nav).overflowY };
    }""")
    C.check("sidebar 13 tabs fit 1280x800 without clipping (no scroll, last tab above the side-foot)",
            fit["count"] == 13 and fit["navScroll"] <= fit["navClient"] + 1 and fit["lastBottom"] <= fit["footTop"] + 1 and fit["footBottom"] <= fit["vh"] + 1, json.dumps(fit))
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
    r21 = try_fs("await firebase.firestore().collection('shareQuota').doc('uid-other').collection('days').doc('" + today_str() + "').get().then(() => 'allowed')")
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
        "recoveryOption": "none", "recoveryCode": "", "copiedAt": now - 3600 * 1000,
        "userAgent": "Mozilla/5.0 UserUA", "cookieId": "cookie-user-0001",
    }
    fs["users/uid-user/activity_views/view-user-1"] = {
        "postId": "user-owned-post", "postTitle": "My test note", "shareId": "", "viewedAt": now - 3500 * 1000,
        "userAgent": "Mozilla/5.0 UserUA", "cookieId": "cookie-user-0001",
    }
    fs["users/uid-other/activity_codes/code-other-1"] = {
        "postId": "user-owned-post", "postTitle": "My test note", "code": "echo hello-other", "shell": "cmd",
        "recoveryOption": "recoverable", "recoveryCode": "echo undo-other", "copiedAt": now - 3400 * 1000,
        "userAgent": "Mozilla/5.0 OtherUA", "cookieId": "cookie-other-0001",
    }
    fs["users/uid-other/activity_views/view-other-1"] = {
        "postId": "sfc-scannow", "postTitle": "System File Checker (sfc /scannow)", "shareId": "sh_visit0001",
        "viewedAt": now - 3300 * 1000, "userAgent": "Mozilla/5.0 OtherUA", "cookieId": "cookie-other-0001",
    }
    fs["shareVisits/visit-1"] = {
        "shareId": "sh_visit0001", "postId": "sfc-scannow", "creatorUid": "uid-other", "visitorUid": "uid-user",
        "cookieId": "cookie-visit-0001", "visitedAt": now - 3200 * 1000, "userAgent": "Mozilla/5.0 VisitUA",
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
    sub_quota = (fs_get(p3, "shareQuota/uid-sub/days/" + today_str()) or {}).get("count")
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
    C.check("mobile 390x844: admin sidebar becomes a full-width horizontal tab strip with all 13 tabs",
            mob["sidebarW"] <= 390 and mob["dir"] == "row" and mob["ox"] == "auto" and mob["count"] == 13 and
            mob["secs"] == ["overview", "users", "permissions", "posts", "shares", "sitecontrol", "activity", "audit", "trash", "seed", "taxonomy", "grades", "domains"] and not mob["pageOverflow"], json.dumps(mob))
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
    C.check("admin.bulk_post_grade_update logged with ids + grade (count 2)", any(d.get("action") == "admin.bulk_post_grade_update" and '"minGrade":3' in d.get("meta", "") and '"count":2' in d.get("meta", "") and "user-owned-post" in d.get("meta", "") for p, d in fs_dump(page).items() if p.startswith("logs/")))
    wait_toast(page, "Set visibility to Grade 3+ for 2 post(s).")
    page.wait_for_function("() => { const b = document.querySelector('tr[data-post-id=\"user-owned-post\"] [data-vis-badge]'); return b && b.getAttribute('data-vis-badge') === '3'; }")
    C.check("row visibility badges refresh to Grade 3+ and selects show 3 after the bulk update",
            "GRADE 3+" in page.inner_text('tr[data-post-id="user-owned-post"] [data-vis-badge]').upper() and page.input_value('tr[data-post-id="user-owned-post"] select[data-post-grade-id]') == "3")
    page.wait_for_timeout(300)
    page.screenshot(path=os.path.join(DOWNLOADS, "winmanual-posts-bulk.png"))
    page.select_option('tr[data-post-id="sfc-scannow"] select[data-post-grade-id="sfc-scannow"]', "1")
    page.wait_for_function("() => (window.__mockFsGet('posts/sfc-scannow') || {}).minGrade === 1")
    C.check("per-row visibility select saves immediately (single change, no re-auth) + admin.post_grade_update logged",
            page.eval_on_selector_all(".modal-backdrop", "els => els.length") == 0 and any(d.get("action") == "admin.post_grade_update" and d.get("targetId") == "sfc-scannow" for p, d in fs_dump(page).items() if p.startswith("logs/")))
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
            fs_get(page, "posts/sfc-scannow").get("deletedBy") == "uid-admin" and any(d.get("action") == "admin.bulk_post_soft_delete" for p, d in fs_dump(page).items() if p.startswith("logs/")))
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
            fs_get(page, "posts/legacy-post").get("minGrade") == 1 and any(d.get("action") == "admin.backfill_min_grade" and '"count":1' in d.get("meta", "") for p, d in fs_dump(page).items() if p.startswith("logs/")))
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
    C.check("trash bulk visibility → Grade 4 saved + admin.bulk_trash_grade_update logged", fs_get(page, "posts/trash-1").get("minGrade") == 4 and any(d.get("action") == "admin.bulk_trash_grade_update" and '"minGrade":4' in d.get("meta", "") for p, d in fs_dump(page).items() if p.startswith("logs/")))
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
    C.check("trash bulk restore brings trash-2 back + admin.bulk_trash_restore logged", fs_get(page, "posts/trash-2").get("deletedBy") == "" and any(d.get("action") == "admin.bulk_trash_restore" and '"count":1' in d.get("meta", "") for p, d in fs_dump(page).items() if p.startswith("logs/")))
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
    C.check("correct password bulk hard-deletes both trashed posts + admin.bulk_trash_hard_delete logged", fs_get(page, "posts/trash-1") is None and any(d.get("action") == "admin.bulk_trash_hard_delete" and '"count":2' in d.get("meta", "") for p, d in fs_dump(page).items() if p.startswith("logs/")))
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
    page.fill("#domainHostInput", "both.test")
    page.select_option("#domainPolicyInput", "blocked")
    page.select_option("#domainScopeInput", "subdomains_only")
    page.click("#domainAddBtn")
    page.wait_for_function("() => window.__mockFsGet('trustedDomains/main/hosts/both.test__subdomains_only') !== null")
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
    r, t, rule = tester("bad.test")
    C.check("combo 6/6 Block · Host + subdomains: bare bad.test is blocked", r == "blocked" and rule == "bad.test__include_subdomains", t)
    r, t, rule = tester("deep.bad.test")
    C.check("Block · Host + subdomains also blocks deep.bad.test", r == "blocked" and rule == "bad.test__include_subdomains", t)
    r, t, rule = tester("sub.example.com")
    C.check("combo 3/6 Block · Subdomains only (before toggle): sub.example.com blocked via *.example.com", r == "blocked" and rule == "example.com__subdomains_only", t)

    # ── toggle policy (update in place) ──
    page.click('#domainsTable tr[data-domain-row="example.com__subdomains_only"] [data-act="domain-toggle-policy"]')
    page.wait_for_function("() => (window.__mockFsGet('trustedDomains/main/hosts/example.com__subdomains_only') || {}).policy === 'trusted'")
    C.check("toggle policy updates policy trusted; doc id/host/scope unchanged",
            fs_get(page, domain_path("example.com", "subdomains_only")).get("host") == "example.com"
            and fs_get(page, domain_path("example.com", "subdomains_only")).get("scope") == "subdomains_only")
    C.check("admin.domain_policy_update logged (action toggle)",
            any(x.get("action") == "admin.domain_policy_update" and '"from":"blocked"' in x.get("meta", "") and '"to":"trusted"' in x.get("meta", "") for p, x in fs_dump(page).items() if p.startswith("logs/")))
    r, t, rule = tester("sub.example.com")
    C.check("tester reflects policy change live: sub.example.com now trusted direct (combo 5/6 Allow · Subdomains only)", r == "trusted" and "@@*.example.com" in t, t)
    page.click('#domainsTable tr[data-domain-row="example.com__subdomains_only"] [data-act="domain-toggle-policy"]')
    page.wait_for_function("() => (window.__mockFsGet('trustedDomains/main/hosts/example.com__subdomains_only') || {}).policy === 'blocked'")

    # ── change scope (moves to new doc id host__newScope; old doc removed) ──
    page.select_option('select[data-domain-scope-id="docs.example.com__exact"]', "include_subdomains")
    page.wait_for_function("() => window.__mockFsGet('trustedDomains/main/hosts/docs.example.com__exact') === null && window.__mockFsGet('trustedDomains/main/hosts/docs.example.com__include_subdomains') !== null")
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
        for fn in (run_desktop_main, run_mobile, run_admin, run_admin_unrestricted_e2e, run_taxonomy_e2e, run_user_admin_block, run_grades_user_e2e, run_grades_editor_e2e, run_grades_names_e2e, run_grades_user_admin_e2e, run_bulk_users_e2e, run_bulk_posts_trash_e2e, run_bulk_activity_e2e, run_domains_admin_e2e, run_domains_user_redirects_e2e, run_domains_roles_e2e, run_activity_redirects_admin_e2e, run_query_rules_e2e):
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

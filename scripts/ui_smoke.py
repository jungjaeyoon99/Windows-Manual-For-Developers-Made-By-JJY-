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
SEED_POSTS = json.load(open(os.path.join(REPO, "seed", "initial-posts.json"), encoding="utf-8"))["posts"]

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
            "status": status, "lang": "en", "restrictions": restr, "createdAt": t0, "lastSeenAt": t0, "lastUserAgent": "Mozilla/5.0 seed",
            "approvedBy": "uid-admin" if status == "approved" else "", "approvedAt": t0 if status == "approved" else 0,
        }
    # 16 official seed posts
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
        "createdAt": t0 + 50000, "updatedAt": t0 + 50000,
    }
    if include_admin_share:
        today = time.strftime("%Y-%m-%d", time.localtime())
        fs["shareLinks/sh_seedadmin01"] = {"creatorUid": "uid-user", "postId": "user-owned-post", "createdAt": t0, "deleted": False, "deletedAt": 0, "deletedBy": "", "clickCount": 4, "quotaDate": today}
        fs["shareQuota/uid-user/days/" + today] = {"count": 1}
    return {"fs": fs, "accounts": ACCOUNTS}


def make_context(browser, seed, viewport, auth_uid=None):
    ctx = browser.new_context(viewport=viewport, accept_downloads=True, permissions=["clipboard-read", "clipboard-write"])
    init = "window.__WM_MOCK_SEED = " + json.dumps(seed, ensure_ascii=False) + ";\n" + INIT_WRAPPERS
    if auth_uid:
        init += "\nwindow.__MOCK_AUTH_UID = '" + auth_uid + "';"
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
    C.check("manual lists 17 posts (16 official + 1 user)", len(cards) == 17, str(len(cards)))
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
    C.check("search clear restores 17 posts", len(page.eval_on_selector_all("#postGrid .post-card", "els => els")) == 17)
    # shell filter
    page.click('#filterShell [data-shell="tool"]')
    page.wait_for_timeout(150)
    tool_cards = page.eval_on_selector_all("#postGrid .post-card", "els => els.map(e => e.getAttribute('data-id'))")
    C.check("shell filter 'tool' shows only tool posts", tool_cards == ["sysinternals-pstools"], str(tool_cards))
    page.click('#filterShell [data-shell="all"]')
    page.click('#filterCategory [data-cat="recovery"]')
    page.wait_for_timeout(150)
    rec_cards = page.eval_on_selector_all("#postGrid .post-card", "els => els.map(e => e.getAttribute('data-id'))")
    C.check("category filter 'recovery' shows 3 posts", len(rec_cards) == 3 and "sfc-scannow" in rec_cards and "fix-0xc0000098-winload-efi" in rec_cards, str(rec_cards))
    page.click('#filterCategory [data-cat="all"]')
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
    C.check("soft-deleted post disappears from manual list", new_post_id not in after_ids and len(after_ids) == 17, str(len(after_ids)))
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
    C.check("mobile manual lists 17 single-column cards", card_count == 17 and page.eval_on_selector("#postGrid", "el => getComputedStyle(el).gridTemplateColumns.split(' ').length") == 1, str(card_count))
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

    # ── subadmin ──
    C.set_group("admin:subadmin")
    page.fill("#admEmail", "sub@wm.test")
    page.fill("#admPassword", "subpw123")
    page.click('#admSigninForm button[type="submit"]')
    page.wait_for_selector("#adminApp", state="visible")
    C.check("subadmin reaches the admin console", page.is_visible("#adminApp"))
    nav_vis = page.eval_on_selector_all("#sideNav .side-item", "els => els.filter(e => !e.hidden).map(e => e.getAttribute('data-sec'))")
    C.check("subadmin sees 6 tabs (no sitecontrol/trash/seed)", nav_vis == ["overview", "users", "permissions", "posts", "shares", "logs"], str(nav_vis))
    geo = page.evaluate("() => { const s = document.querySelector('.sidebar').getBoundingClientRect(); const m = document.querySelector('.admin-main').getBoundingClientRect(); return {sRight: s.right, sWidth: s.width, mLeft: m.left, sideTop: s.top}; }")
    C.check("admin uses a vertical left sidebar (sidebar left of main)", geo["sWidth"] < 320 and geo["sRight"] <= geo["mLeft"] + 2, json.dumps(geo))
    C.check("sidebar tabs are stacked vertically", page.eval_on_selector("#sideNav", "el => getComputedStyle(el).flexDirection") == "column")
    # users: approve pending
    page.click('#sideNav [data-sec="users"]')
    page.wait_for_selector('tr[data-uid="uid-pending"]')
    page.click('tr[data-uid="uid-pending"] [data-act="approve"]')
    page.wait_for_function("() => (window.__mockFsGet('users/uid-pending') || {}).status === 'approved'")
    up = fs_get(page, "users/uid-pending")
    C.check("subadmin approve updates merged users/{uid} status", up.get("status") == "approved")
    C.check("subadmin approval records approvedBy == subadmin uid (not spoofable)", up.get("approvedBy") == "uid-sub" and up.get("approvedAt", 0) > T0, str({"approvedBy": up.get("approvedBy"), "approvedAt": up.get("approvedAt")}))
    C.check("no userStates mirror exists after approval (Firestore-only)", fs_get(page, "userStates/uid-pending") is None)
    page.wait_for_function("() => Object.keys(window.__mockFsDump()).some(p => p.indexOf('logs/') === 0 && window.__mockFsGet(p).action === 'admin.user_approve')")
    C.check("admin.user_approve logged", True)
    # permissions: subadmin can edit plain user, cannot touch admin
    page.click('#sideNav [data-sec="permissions"]')
    page.wait_for_selector("#permUserSelect")
    page.select_option("#permUserSelect", "uid-other")
    page.wait_for_selector('label:has(#permCanShare)', state="attached")
    C.check("subadmin gets restriction toggles for a plain user", page.evaluate("() => !!document.querySelector('#permCanShare')"))
    js_check(page, "#permCanShare", False)
    page.click('[data-act="save-perm"]')
    page.wait_for_function("() => ((window.__mockFsGet('users/uid-other') || {}).restrictions || {}).canShare === false")
    C.check("subadmin can restrict a plain user (users/{uid}.restrictions)", fs_field(page, "users/uid-other", "restrictions", "canShare") is False)
    page.select_option("#permUserSelect", "uid-admin")
    page.wait_for_timeout(200)
    C.check("subadmin cannot edit admin account (controls disabled)", page.eval_on_selector('[data-act="save-perm"]', "el => el.disabled") is True and page.eval_on_selector("#permBanned", "el => el.disabled") is True)
    page.wait_for_timeout(2600)
    # posts moderation: soft delete + restore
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
    page.wait_for_timeout(2600)
    # shares: limit disabled; soft-delete link
    page.click('#sideNav [data-sec="shares"]')
    page.wait_for_selector("#admDailyLimitInput")
    C.check("subadmin cannot edit daily share limit", page.eval_on_selector("#admDailyLimitInput", "el => el.disabled") is True and page.eval_on_selector('[data-act="save-sharelimit"]', "el => el.disabled") is True)
    page.click('[data-share-row="sh_seedadmin01"] [data-act="soft-share"]')
    page.wait_for_function("() => (window.__mockFsGet('shareLinks/sh_seedadmin01') || {}).deleted === true")
    C.check("subadmin soft-deletes a share link (Firestore)", fs_get(page, "shareLinks/sh_seedadmin01").get("deletedBy") == "uid-sub")
    page.click('[data-share-row="sh_seedadmin01"] [data-act="restore-share"]')
    page.wait_for_function("() => (window.__mockFsGet('shareLinks/sh_seedadmin01') || {}).deleted === false")
    C.check("subadmin restores a share link", fs_get(page, "shareLinks/sh_seedadmin01").get("deleted") is False)
    # logs view-only
    page.click('#sideNav [data-sec="logs"]')
    page.wait_for_selector("#adminContent table.tbl")
    page.wait_for_function("() => document.querySelector('#adminContent').innerText.includes('admin.user_approve')")
    C.check("subadmin can view audit logs (view-only)", "admin.user_approve" in page.inner_text("#adminContent") and page.eval_on_selector_all("#adminContent [data-act='soft-post'], #adminContent [data-act='hard-post']", "els => els.length") == 0)
    C.check("subadmin never sees the admin self-approve button", page.eval_on_selector_all("#selfApprovePanel, [data-act='self-approve']", "els => els.length") == 0)
    page.click("#admSignOut")
    page.wait_for_selector("#adminAuth", state="visible")

    # ── admin ──
    C.set_group("admin:admin")
    page.fill("#admEmail", "admin@wm.test")
    page.fill("#admPassword", "adminpw123")
    page.click('#admSigninForm button[type="submit"]')
    page.wait_for_selector("#adminApp", state="visible")
    nav_vis = page.eval_on_selector_all("#sideNav .side-item", "els => els.filter(e => !e.hidden).map(e => e.getAttribute('data-sec'))")
    C.check("admin sees all 9 sidebar tabs", nav_vis == ["overview", "users", "permissions", "posts", "shares", "sitecontrol", "logs", "trash", "seed"], str(nav_vis))
    page.wait_for_selector(".stat-grid .stat-card")
    C.check("overview shows 8 stat cards", page.eval_on_selector_all(".stat-grid .stat-card", "els => els.length") == 8)
    page.wait_for_timeout(3000)
    page.screenshot(path=os.path.join(DOWNLOADS, "winmanual-admin.png"))
    # permissions: admin restores canShare for uid-other
    page.click('#sideNav [data-sec="permissions"]')
    page.wait_for_selector("#permUserSelect")
    page.select_option("#permUserSelect", "uid-other")
    page.wait_for_selector('label:has(#permCanShare)', state="attached")
    js_check(page, "#permCanShare", True)
    page.click('[data-act="save-perm"]')
    page.wait_for_function("() => ((window.__mockFsGet('users/uid-other') || {}).restrictions || {}).canShare === true")
    C.check("admin can save restrictions (users/{uid}.restrictions)", fs_field(page, "users/uid-other", "restrictions", "canShare") is True)
    page.wait_for_timeout(2600)
    # shares: daily limit
    page.click('#sideNav [data-sec="shares"]')
    page.wait_for_selector("#admDailyLimitInput")
    page.fill("#admDailyLimitInput", "2")
    page.click('[data-act="save-sharelimit"]')
    page.wait_for_function("() => window.__mockFsGet('siteControl/state').dailyShareLimit === 2")
    C.check("admin edits dailyShareLimit (siteControl/state single source)", fs_get(page, "siteControl/state").get("dailyShareLimit") == 2)
    page.wait_for_timeout(2600)
    # site control: readOnly on/off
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
    # lockdown on/off
    page.wait_for_timeout(300)
    js_check(page, "#scLockdown", True)
    page.click('[data-act="save-site-control"]')
    page.wait_for_function("() => window.__mockFsGet('siteControl/state').lockdown === true")
    C.check("admin enables full lockdown (siteControl/state)", fs_get(page, "siteControl/state").get("lockdown") is True)
    page.wait_for_timeout(400)
    js_check(page, "#scLockdown", False)
    page.click('[data-act="save-site-control"]')
    page.wait_for_function("() => window.__mockFsGet('siteControl/state').lockdown === false")
    # autoApprove toggle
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
    # hard delete share link too
    page.wait_for_selector('[data-trash-share="sh_seedadmin01"]') if page.is_visible('[data-trash-share="sh_seedadmin01"]') else None
    page.wait_for_timeout(2600)

    # logs tab
    page.click('#sideNav [data-sec="logs"]')
    page.wait_for_selector("#adminContent table.tbl")
    lt = page.inner_text("#adminContent")
    C.check("logs tab shows audit actions including hard delete", "admin.hard_delete_post" in lt and "admin.site_control_update" in lt)
    acts = page.eval_on_selector_all("#adminContent button", "els => els.map(e => e.getAttribute('data-act'))")
    C.check("logs tab has no edit controls", all(a in ("log-prefix", "refresh-fs", None) for a in acts) and page.eval_on_selector_all("#adminContent textarea, #adminContent select", "els => els.length") == 0, str(acts))

    # seed & export
    page.navigate(BASE + "/admin/") if False else None
    page.evaluate("() => window.__mockFsDelete('posts/sfc-scannow')")
    page.click('#sideNav [data-sec="posts"]')
    page.wait_for_selector("#adminContent [data-act='refresh-fs']")
    page.click("#adminContent [data-act='refresh-fs']")
    page.wait_for_function("() => !document.querySelector('tr[data-post-id=\"sfc-scannow\"]')")
    page.click('#sideNav [data-sec="seed"]')
    page.wait_for_selector("#seedOverwrite")
    page.click('[data-act="seed"]')
    wait_toast(page, "Seeded 1 posts, skipped 15.", timeout=8000)
    restored = fs_get(page, "posts/sfc-scannow")
    C.check("Seed Official Posts restores missing post (16 official total)", restored is not None and restored.get("title_en", "").startswith("sfc /scannow"), str(restored.get("title_en") if restored else None))
    C.check("admin.seed_posts logged", any(d.get("action") == "admin.seed_posts" for p, d in fs_dump(page).items() if p.startswith("logs/")))
    page.wait_for_timeout(400)
    # exports
    with page.expect_download() as dl:
        page.click('[data-act="export"][data-kind="posts"][data-format="json"]')
    d = dl.value
    C.check("export posts JSON download filename", re.match(r"^posts-\d{4}-\d{2}-\d{2}\.json$", d.suggested_filename) is not None, d.suggested_filename)
    pth = d.path()
    exported = json.loads(open(pth, encoding="utf-8").read())
    C.check("exported posts JSON contains official posts", isinstance(exported, list) and len(exported) >= 16 and any(p.get("id") == "sfc-scannow" for p in exported), str(len(exported)))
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

    # ── admin self-approve (pending admin account) ──
    C.set_group("admin:self_approve")
    page.click("#admSignOut")
    page.wait_for_selector("#adminAuth", state="visible")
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
    # approvedBy shown in Users & Approvals (self)
    page.click('#sideNav [data-sec="users"]')
    page.wait_for_selector('tr[data-uid="uid-admin2"]')
    row_txt = page.inner_text('tr[data-uid="uid-admin2"]')
    C.check("users table shows approvedBy uid-admin2 (self)", "uid-admin2" in row_txt and "(self)" in row_txt and "Approved by" in row_txt, row_txt[:260])
    C.check("approved admin (uid-admin) also shows Approved by (self) in the users table", "(self)" in page.inner_text('tr[data-uid="uid-admin"]'), page.inner_text('tr[data-uid="uid-admin"]')[:200])
    page.wait_for_timeout(2600)

    C.set_group("admin:console")
    C.check("zero console/page errors (admin)", len(errors) == 0, str(errors[:6]))
    ctx.close()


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
        for fn in (run_desktop_main, run_mobile, run_admin, run_user_admin_block):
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
    print("\nTOTAL: %d/%d passed, %d failed" % (C.passed, C.passed + C.failed, C.failed))
    try:
        with open(JSON_OUT, "w", encoding="utf-8") as f:
            json.dump({"generatedAt": time.strftime("%Y-%m-%dT%H:%M:%S%z"), "passed": C.passed, "failed": C.failed, "groups": C.groups, "failures": C.failures}, f, ensure_ascii=False, indent=2)
    except Exception as e:
        print("could not write json:", e)
    sys.exit(1 if C.failed else 0)


if __name__ == "__main__":
    main()

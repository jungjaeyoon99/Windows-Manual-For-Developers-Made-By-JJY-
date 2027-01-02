/* ==========================================================================
   Windows Manual For Developers — scripts/firestore_rule_engine.js
   Cloud Firestore 보안 규칙(firestore.rules) 로컬 평가/문법검증 엔진.
   · 실제 Firebase 접근 0 — 규칙 파일을 파싱해 AST 로 컴파일한 뒤
     get/list/create/update/delete 요청을 시뮬레이션한다.
   · 브라우저(mock_firebase.js)에서는 window.WMFirestoreRuleEngine,
     Node(check_rules.js) 에서는 require('./firestore_rule_engine.js').
   지원 범위: rules_version '2', service cloud.firestore, 중첩 match,
   function(let 바인딩 포함), allow read/write/get/list/create/update/delete,
   경로 리터럴(/databases/$(database)/documents/...), get()/exists(),
   맵(List/Map/String/MapDiff/Timestamp) 메서드, in/is, 3항 연산자.
   Firestore 규칙 제약 재현: 함수 재귀 금지(스택 20), 인자 7개 제한,
   문서 접근 10회 제한(단일 문서 요청), 규칙 세트 256 KiB 제한.
   ========================================================================== */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.WMFirestoreRuleEngine = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var MAX_RULESET_BYTES = 256 * 1024;
  var MAX_FN_ARGS = 7;
  var MAX_CALL_DEPTH = 20;
  var MAX_DOC_ACCESS = 10;
  // Real Cloud Firestore also caps the number of expressions evaluated for one request decision
  // at 1,000 ("Unable to evaluate the expression as the maximum of 1000 expressions to evaluate
  // has been reached" -> permission-denied). Counted conservatively here: every evaluated node
  // counts once, `is` / each `let` / each path literal segment count once more, && and || count
  // once more when their right side is evaluated, a ternary once more after its condition (and
  // two more when it takes the else branch). The statement list of the method that applies (for
  // a single-document request) counts together, as on the backend.
  var MAX_EXPRESSIONS = 1000;

  function RuleError(msg) {
    var e = new Error(msg);
    e.isRuleError = true;
    return e;
  }

  function deepClone(v) {
    if (v === undefined) return undefined;
    if (v === null || typeof v !== 'object') return v;
    return JSON.parse(JSON.stringify(v));
  }

  function deepEqual(a, b) {
    if (a === b) return true;
    if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false;
    if (Array.isArray(a) !== Array.isArray(b)) return false;
    if (Array.isArray(a)) {
      if (a.length !== b.length) return false;
      for (var i = 0; i < a.length; i++) if (!deepEqual(a[i], b[i])) return false;
      return true;
    }
    var ka = Object.keys(a), kb = Object.keys(b);
    if (ka.length !== kb.length) return false;
    for (var j = 0; j < ka.length; j++) {
      if (!Object.prototype.hasOwnProperty.call(b, ka[j])) return false;
      if (!deepEqual(a[ka[j]], b[ka[j]])) return false;
    }
    return true;
  }

  /* ───────────────────────────── Tokenizer ───────────────────────────── */
  function tokenize(src) {
    var toks = [];
    var i = 0;
    var n = src.length;
    while (i < n) {
      var c = src[i];
      if (c === ' ' || c === '\t' || c === '\r' || c === '\n') { i++; continue; }
      if (c === '/' && src[i + 1] === '/') {
        while (i < n && src[i] !== '\n') i++;
        continue;
      }
      if (c === '/' && src[i + 1] === '*') {
        var end = src.indexOf('*/', i + 2);
        if (end < 0) throw new Error('unterminated block comment at ' + i);
        i = end + 2;
        continue;
      }
      if (c === "'" || c === '"') {
        var q = c; var j = i + 1; var val = '';
        while (j < n && src[j] !== q) {
          if (src[j] === '\\') {
            var nx = src[j + 1];
            if (nx === 'n') val += '\n';
            else if (nx === 't') val += '\t';
            else if (nx === 'r') val += '\r';
            else if (nx === '\\') val += '\\';
            else if (nx === "'" || nx === '"') val += nx;
            else if (nx === 'u') { val += String.fromCharCode(parseInt(src.substr(j + 2, 4), 16)); j += 4; }
            else val += nx;
            j += 2;
          } else { val += src[j]; j++; }
        }
        if (j >= n) throw new Error('unterminated string at ' + i);
        toks.push({ t: 'str', v: val, pos: i });
        i = j + 1; continue;
      }
      if (/[0-9]/.test(c)) {
        var k = i;
        while (k < n && /[0-9]/.test(src[k])) k++;
        if (src[k] === '.' && /[0-9]/.test(src[k + 1] || '')) {
          k++;
          while (k < n && /[0-9]/.test(src[k])) k++;
        }
        toks.push({ t: 'num', v: Number(src.slice(i, k)), pos: i });
        i = k; continue;
      }
      if (/[A-Za-z_]/.test(c)) {
        var s = i + 1;
        while (s < n && /[A-Za-z0-9_]/.test(src[s])) s++;
        toks.push({ t: 'ident', v: src.slice(i, s), pos: i });
        i = s; continue;
      }
      var two = src.slice(i, i + 2);
      if (two === '&&' || two === '||' || two === '==' || two === '!=' || two === '<=' || two === '>=') {
        toks.push({ t: 'op', v: two, pos: i });
        i += 2; continue;
      }
      if ('!<>+-*/%?:()[]{},.;=$'.indexOf(c) >= 0) {
        toks.push({ t: 'op', v: c, pos: i });
        i++; continue;
      }
      throw new Error('unexpected character ' + JSON.stringify(c) + ' at ' + i);
    }
    toks.push({ t: 'eof', v: '', pos: n });
    return toks;
  }

  /* ───────────────────────────── Parser ───────────────────────────── */
  function Parser(src) {
    this.src = src;
    this.toks = tokenize(src);
    this.p = 0;
  }
  Parser.prototype.peek = function (off) { return this.toks[this.p + (off || 0)]; };
  Parser.prototype.next = function () { return this.toks[this.p++]; };
  Parser.prototype.isOp = function (v, off) { var t = this.peek(off); return t && t.t === 'op' && t.v === v; };
  Parser.prototype.isKw = function (v, off) { var t = this.peek(off); return t && t.t === 'ident' && t.v === v; };
  Parser.prototype.expectOp = function (v) {
    var t = this.peek();
    if (!(t.t === 'op' && t.v === v)) throw new Error('expected "' + v + '" at ' + t.pos + ' (got ' + JSON.stringify(t.v) + ')');
    return this.next();
  };
  Parser.prototype.expectKw = function (v) {
    var t = this.peek();
    if (!(t.t === 'ident' && t.v === v)) throw new Error('expected "' + v + '" at ' + t.pos + ' (got ' + JSON.stringify(t.v) + ')');
    return this.next();
  };
  Parser.prototype.expectIdent = function () {
    var t = this.peek();
    if (t.t !== 'ident') throw new Error('expected identifier at ' + t.pos + ' (got ' + JSON.stringify(t.v) + ')');
    return this.next();
  };

  Parser.prototype.parseFile = function () {
    var out = { rulesVersion: null, service: null, functions: [], rootMatch: null };
    if (this.isKw('rules_version')) {
      this.next();
      this.expectOp('=');
      var v = this.next();
      if (v.t !== 'str') throw new Error('rules_version must be a string');
      out.rulesVersion = v.v;
      this.expectOp(';');
    }
    this.expectKw('service');
    var svc = this.expectIdent().v;
    while (this.isOp('.')) { this.next(); svc += '.' + this.expectIdent().v; }
    out.service = svc;
    this.expectOp('{');
    var body = this.parseBlock();
    this.expectOp('}');
    if (this.peek().t !== 'eof') throw new Error('trailing tokens after service block at ' + this.peek().pos);
    out.body = body;
    return out;
  };

  Parser.prototype.parseBlock = function () {
    var items = [];
    while (!this.isOp('}')) {
      var t = this.peek();
      if (t.t === 'eof') throw new Error('unexpected end of file inside block');
      if (t.t === 'ident' && t.v === 'match') { items.push(this.parseMatch()); continue; }
      if (t.t === 'ident' && t.v === 'function') { items.push(this.parseFunction()); continue; }
      if (t.t === 'ident' && t.v === 'allow') { items.push(this.parseAllow()); continue; }
      throw new Error('unexpected token ' + JSON.stringify(t.v) + ' at ' + t.pos + ' inside block');
    }
    return items;
  };

  Parser.prototype.parseMatch = function () {
    this.expectKw('match');
    var template = this.parseMatchPath();
    this.expectOp('{');
    var body = this.parseBlock();
    this.expectOp('}');
    return { t: 'match', template: template, body: body };
  };

  Parser.prototype.parseMatchPath = function () {
    var segs = [];
    if (!this.isOp('/')) throw new Error('match path must start with "/" at ' + this.peek().pos);
    while (this.isOp('/')) {
      this.next();
      if (this.isOp('{')) {
        this.next();
        var name = this.expectIdent().v;
        if (this.isOp('=')) {
          this.next();
          if (!(this.isOp('*') && this.isOp('*', 1))) throw new Error('only {name=**} recursive wildcard form is recognized');
          this.next(); this.next();
          segs.push({ wild: true, rest: true, name: name });
        } else {
          segs.push({ wild: true, name: name });
        }
        this.expectOp('}');
      } else {
        var t = this.peek();
        if (t.t !== 'ident' && t.t !== 'str') throw new Error('bad match path segment at ' + t.pos);
        this.next();
        segs.push({ lit: t.v });
      }
    }
    return segs;
  };

  Parser.prototype.parseAllow = function () {
    this.expectKw('allow');
    var methods = [];
    for (;;) {
      var m = this.expectIdent().v;
      if (['read', 'write', 'get', 'list', 'create', 'update', 'delete'].indexOf(m) < 0) {
        throw new Error('unknown allow method "' + m + '" at ' + this.peek().pos);
      }
      methods.push(m);
      if (this.isOp(',')) { this.next(); continue; }
      break;
    }
    this.expectOp(':');
    this.expectKw('if');
    var expr = this.parseExpr();
    this.expectOp(';');
    return { t: 'allow', methods: methods, expr: expr };
  };

  Parser.prototype.parseFunction = function () {
    this.expectKw('function');
    var name = this.expectIdent().v;
    this.expectOp('(');
    var params = [];
    if (!this.isOp(')')) {
      for (;;) {
        params.push(this.expectIdent().v);
        if (this.isOp(',')) { this.next(); continue; }
        break;
      }
    }
    this.expectOp(')');
    this.expectOp('{');
    var lets = [];
    var ret = null;
    while (!this.isOp('}')) {
      if (this.isKw('let')) {
        this.next();
        var lname = this.expectIdent().v;
        this.expectOp('=');
        var lexpr = this.parseExpr();
        this.expectOp(';');
        lets.push({ name: lname, expr: lexpr });
        continue;
      }
      if (this.isKw('return')) {
        if (ret) throw new Error('function "' + name + '" has multiple return statements');
        this.next();
        ret = this.parseExpr();
        this.expectOp(';');
        continue;
      }
      var tt = this.peek();
      throw new Error('unexpected token in function "' + name + '" at ' + tt.pos);
    }
    this.expectOp('}');
    if (!ret) throw new Error('function "' + name + '" is missing a return statement');
    return { t: 'function', name: name, params: params, lets: lets, ret: ret };
  };

  /* expression grammar */
  Parser.prototype.parseExpr = function () { return this.parseTernary(); };

  Parser.prototype.parseTernary = function () {
    var cond = this.parseOr();
    if (this.isOp('?')) {
      this.next();
      var a = this.parseTernary();
      this.expectOp(':');
      var b = this.parseTernary();
      return { t: 'ternary', cond: cond, then: a, else: b };
    }
    return cond;
  };

  Parser.prototype.parseOr = function () {
    var l = this.parseAnd();
    while (this.isOp('||')) { this.next(); l = { t: 'binary', op: '||', left: l, right: this.parseAnd() }; }
    return l;
  };
  Parser.prototype.parseAnd = function () {
    var l = this.parseEq();
    while (this.isOp('&&')) { this.next(); l = { t: 'binary', op: '&&', left: l, right: this.parseEq() }; }
    return l;
  };
  Parser.prototype.parseEq = function () {
    var l = this.parseRel();
    for (;;) {
      if (this.isOp('==') || this.isOp('!=')) {
        var op = this.next().v;
        l = { t: 'binary', op: op, left: l, right: this.parseRel() };
        continue;
      }
      if (this.isKw('in')) {
        this.next();
        l = { t: 'binary', op: 'in', left: l, right: this.parseRel() };
        continue;
      }
      if (this.isKw('is')) {
        this.next();
        var ty = this.expectIdent().v;
        l = { t: 'is', expr: l, type: ty };
        continue;
      }
      break;
    }
    return l;
  };
  Parser.prototype.parseRel = function () {
    var l = this.parseAdd();
    while (this.isOp('<') || this.isOp('<=') || this.isOp('>') || this.isOp('>=')) {
      var op = this.next().v;
      l = { t: 'binary', op: op, left: l, right: this.parseAdd() };
    }
    return l;
  };
  Parser.prototype.parseAdd = function () {
    var l = this.parseMul();
    while (this.isOp('+') || this.isOp('-')) {
      var op = this.next().v;
      l = { t: 'binary', op: op, left: l, right: this.parseMul() };
    }
    return l;
  };
  Parser.prototype.parseMul = function () {
    var l = this.parseUnary();
    while (this.isOp('*') || this.isOp('/') || this.isOp('%')) {
      var op = this.next().v;
      l = { t: 'binary', op: op, left: l, right: this.parseUnary() };
    }
    return l;
  };
  Parser.prototype.parseUnary = function () {
    if (this.isOp('!') || this.isOp('-')) {
      var op = this.next().v;
      return { t: 'unary', op: op, arg: this.parseUnary() };
    }
    return this.parsePostfix();
  };
  Parser.prototype.parsePostfix = function () {
    var node = this.parsePrimary();
    for (;;) {
      if (this.isOp('.')) {
        this.next();
        var prop = this.expectIdent().v;
        node = { t: 'member', obj: node, prop: prop };
        continue;
      }
      if (this.isOp('[')) {
        this.next();
        var idx = this.parseExpr();
        this.expectOp(']');
        node = { t: 'index', obj: node, idx: idx };
        continue;
      }
      if (this.isOp('(')) {
        this.next();
        var args = [];
        if (!this.isOp(')')) {
          for (;;) {
            args.push(this.parseExpr());
            if (this.isOp(',')) { this.next(); continue; }
            break;
          }
        }
        this.expectOp(')');
        node = { t: 'call', callee: node, args: args };
        continue;
      }
      break;
    }
    return node;
  };
  Parser.prototype.parsePrimary = function () {
    var t = this.peek();
    if (t.t === 'num') { this.next(); return { t: 'lit', v: t.v }; }
    if (t.t === 'str') { this.next(); return { t: 'lit', v: t.v }; }
    if (t.t === 'ident') {
      this.next();
      if (t.v === 'true') return { t: 'lit', v: true };
      if (t.v === 'false') return { t: 'lit', v: false };
      if (t.v === 'null') return { t: 'lit', v: null };
      return { t: 'ident', name: t.v, pos: t.pos };
    }
    if (this.isOp('(')) {
      this.next();
      var e = this.parseExpr();
      this.expectOp(')');
      return e;
    }
    if (this.isOp('[')) {
      this.next();
      var elems = [];
      if (!this.isOp(']')) {
        for (;;) {
          elems.push(this.parseExpr());
          if (this.isOp(',')) { this.next(); continue; }
          break;
        }
      }
      this.expectOp(']');
      return { t: 'list', elems: elems };
    }
    if (this.isOp('/')) return this.parsePathLiteral();
    throw new Error('unexpected token ' + JSON.stringify(t.v) + ' at ' + t.pos + ' in expression');
  };
  Parser.prototype.parsePathLiteral = function () {
    var parts = [];
    while (this.isOp('/')) {
      this.next();
      if (this.isOp('$')) {
        this.next();
        this.expectOp('(');
        var e = this.parseExpr();
        this.expectOp(')');
        parts.push({ expr: e });
      } else {
        var t = this.peek();
        if (t.t !== 'ident' && t.t !== 'str') throw new Error('bad path segment at ' + t.pos);
        this.next();
        parts.push({ lit: t.v });
      }
    }
    if (!parts.length) throw new Error('empty path literal');
    return { t: 'path', parts: parts };
  };

  /* ───────────────────────────── Values / helpers ───────────────────────────── */
  function TimestampVal(ms) { this.__timestamp = true; this._ms = ms; }
  TimestampVal.prototype.toMillis = function () { return this._ms; };
  TimestampVal.prototype.toDate = function () { return new Date(this._ms); };
  TimestampVal.prototype.toUtcString = function () { return new Date(this._ms).toUTCString(); };
  Object.defineProperty(TimestampVal.prototype, 'seconds', { get: function () { return Math.floor(this._ms / 1000); } });
  Object.defineProperty(TimestampVal.prototype, 'nanoseconds', { get: function () { return (this._ms % 1000) * 1e6; } });

  function isPlainMap(v) {
    return v !== null && typeof v === 'object' && !Array.isArray(v) &&
      !v.__doc && !v.__path && !v.__mapdiff && !v.__timestamp;
  }
  function typeNameOf(v) {
    if (v === null || v === undefined) return 'null';
    if (Array.isArray(v)) return 'list';
    if (typeof v === 'boolean') return 'bool';
    if (typeof v === 'number') return Number.isInteger(v) ? 'int' : 'float';
    if (typeof v === 'string') return 'string';
    if (v.__timestamp) return 'timestamp';
    if (v.__path) return 'path';
    if (v.__mapdiff) return 'mapdiff';
    if (v.__doc || isPlainMap(v)) return 'map';
    return typeof v;
  }
  function matchesType(v, ty) {
    var actual = typeNameOf(v);
    if (ty === 'number') return actual === 'int' || actual === 'float';
    if (ty === 'bool') return actual === 'bool';
    return actual === ty;
  }

  function lookup(env, name) {
    var e = env;
    while (e) {
      if (Object.prototype.hasOwnProperty.call(e.vars, name)) return { found: true, value: e.vars[name] };
      e = e.parent;
    }
    return { found: false };
  }
  function makeEnv(parent, vars) { return { parent: parent || null, vars: vars || {} }; }

  function makeMapDiff(self, other) {
    var aKeys = Object.keys(self), bKeys = Object.keys(other);
    var added = [], removed = [], unchanged = [], affected = [];
    aKeys.forEach(function (k) {
      if (!Object.prototype.hasOwnProperty.call(other, k)) { added.push(k); affected.push(k); }
      else if (deepEqual(self[k], other[k])) unchanged.push(k);
      else affected.push(k);
    });
    bKeys.forEach(function (k) { if (!Object.prototype.hasOwnProperty.call(self, k)) { removed.push(k); affected.push(k); } });
    // Firestore MapDiff.affectedKeys() = added + removed + changed keys.
    return { __mapdiff: true, affected: affected, unchanged: unchanged, added: added, removed: removed };
  }

  var KNOWN_METHODS = {
    map: { get: 1, keys: 1, size: 1, values: 1, diff: 1 },
    list: { size: 1, hasAll: 1, hasAny: 1, hasOnly: 1, concat: 1, join: 1, removeAll: 1, toSet: 1 },
    string: { size: 1, matches: 1, lower: 1, upper: 1, trim: 1, split: 1 },
    mapdiff: { affectedKeys: 1, unchangedKeys: 1, addedKeys: 1, removedKeys: 1 },
    timestamp: { toMillis: 1, toDate: 1, toUtcString: 1 },
    int: {},
    float: {},
    bool: {},
    path: {},
    listOrMap: { size: 1 },
  };

  /* ───────────────────────────── Engine ───────────────────────────── */
  function createEngine(rawRules) {
    var exprStats = { maxAllowed: 0, maxEvaluated: 0 };
    var src = typeof rawRules === 'string' ? rawRules : String(rawRules || '');
    var bytes = (typeof Buffer !== 'undefined') ? Buffer.byteLength(src, 'utf8')
      : (typeof TextEncoder !== 'undefined' ? new TextEncoder().encode(src).length : src.length);
    var parser = new Parser(src);
    var file = parser.parseFile();

    if (file.service !== 'cloud.firestore') throw new Error('engine: service must be cloud.firestore (got ' + file.service + ')');
    if (file.rulesVersion !== '2') throw new Error('engine: rules_version must be \'2\'');

    var functions = Object.create(null);
    var functionList = [];
    var matchNodes = []; // { template (full), allows: [], wildcards: [] }

    function registerFunction(fn, matchTemplate) {
      if (functions[fn.name]) throw new Error('duplicate function name: ' + fn.name);
      if (fn.params.length > MAX_FN_ARGS) throw new Error('function ' + fn.name + ' has more than ' + MAX_FN_ARGS + ' parameters');
      functions[fn.name] = fn;
      functionList.push(fn);
    }

    // Walk the parsed body: root service block contains functions + match /databases/{database}/documents
    var rootTemplate = [];
    var allowList = []; // { template, methods, expr, nodeVars }

    function walk(items, parentTemplate, parentVars) {
      items.forEach(function (it) {
        if (it.t === 'function') { registerFunction(it, parentTemplate); return; }
        if (it.t === 'allow') {
          allowList.push({ template: parentTemplate, methods: it.methods, expr: it.expr, vars: parentVars.slice(), pos: it.pos });
          return;
        }
        if (it.t === 'match') {
          var tmpl = parentTemplate.slice();
          var vars = parentVars.slice();
          it.template.forEach(function (seg) {
            if (seg.wild) {
              tmpl.push({ wild: true, rest: !!seg.rest, name: seg.name });
              vars.push(seg.name);
            } else {
              tmpl.push({ lit: seg.lit });
            }
          });
          matchNodes.push({ template: tmpl, vars: vars });
          walk(it.body, tmpl, vars);
        }
      });
    }
    walk(file.body, [], []);

    if (!matchNodes.length) throw new Error('engine: no match blocks found');
    // The root match must be /databases/{database}/documents
    var rootOk = matchNodes[0].template.length === 3 &&
      matchNodes[0].template[0].lit === 'databases' &&
      matchNodes[0].template[1].wild &&
      matchNodes[0].template[2].lit === 'documents';
    if (!rootOk) throw new Error('engine: first match must be /databases/{database}/documents');
    matchNodes.forEach(function (mn) {
      var head = mn.template.slice(0, 3);
      if (!(head[0] && head[0].lit === 'databases' && head[1] && head[1].wild && head[2] && head[2].lit === 'documents')) {
        throw new Error('engine: every match must be under /databases/{database}/documents');
      }
    });

    /* ── static validation (grammar/semantics) ── */
    var errors = [];

    function walkAst(node, visit) {
      if (!node || typeof node !== 'object') return;
      visit(node);
      Object.keys(node).forEach(function (k) {
        if (k === 'pos') return;
        var v = node[k];
        if (Array.isArray(v)) v.forEach(function (c) { if (c && typeof c === 'object' && c.t) walkAst(c, visit); });
        else if (v && typeof v === 'object' && v.t) walkAst(v, visit);
      });
    }

    // gather calls per function for the recursion check
    var callGraph = Object.create(null);
    function collectCalls(node, out) {
      walkAst(node, function (n) {
        if (n.t === 'call' && n.callee && n.callee.t === 'ident') out.add(n.callee.name);
      });
    }
    Object.keys(functions).forEach(function (name) {
      var set = new Set();
      functions[name].lets.forEach(function (l) { collectCalls(l.expr, set); });
      collectCalls(functions[name].ret, set);
      callGraph[name] = set;
    });
    // DFS cycle detection
    var state = Object.create(null);
    function dfs(name, stack) {
      if (state[name] === 1) { errors.push('recursive function call is not allowed: ' + stack.concat(name).join(' -> ')); return; }
      if (state[name] === 2) return;
      state[name] = 1;
      (callGraph[name] || new Set()).forEach(function (c) {
        if (callGraph[c]) dfs(c, stack.concat(name));
      });
      state[name] = 2;
    }
    Object.keys(callGraph).forEach(function (n) { dfs(n, []); });

    function checkExprIdents(expr, allowed, where) {
      walkAst(expr, function (n) {
        if (n.t === 'ident') {
          if (!allowed[n.name]) errors.push('unknown identifier "' + n.name + '" in ' + where);
        }
        if (n.t === 'call') {
          if (n.args.length > MAX_FN_ARGS) errors.push('too many arguments in call in ' + where);
          if (n.callee && n.callee.t === 'ident') {
            var fn = n.callee.name;
            if (['get', 'exists', 'getAfter'].indexOf(fn) < 0 && !functions[fn]) {
              errors.push('unknown function "' + fn + '" in ' + where);
            }
            if (functions[fn] && n.args.length !== functions[fn].params.length) {
              errors.push('function "' + fn + '" expects ' + functions[fn].params.length + ' args, got ' + n.args.length + ' in ' + where);
            }
          } else if (n.callee && n.callee.t === 'member') {
            var prop = n.callee.prop;
            var known = false;
            Object.keys(KNOWN_METHODS).forEach(function (k) { if (KNOWN_METHODS[k][prop]) known = true; });
            if (!known) errors.push('unknown method "' + prop + '" in ' + where);
          } else {
            errors.push('invalid call target in ' + where);
          }
        }
        if (n.t === 'member') {
          if (n.prop === 'size' && false) errors.push('unused');
        }
      });
    }

    // allowed identifiers per function
    Object.keys(functions).forEach(function (name) {
      var fn = functions[name];
      var allowed = Object.create(null);
      ['request', 'resource', 'database', 'get', 'exists', 'getAfter'].forEach(function (x) { allowed[x] = true; });
      Object.keys(functions).forEach(function (f) { allowed[f] = true; });
      fn.params.forEach(function (p) { allowed[p] = true; });
      var scope = Object.create(allowed);
      fn.lets.forEach(function (l) {
        checkExprIdents(l.expr, scope, 'function ' + name);
        scope[l.name] = true;
      });
      checkExprIdents(fn.ret, scope, 'function ' + name);
    });

    // allowed identifiers per allow expression
    allowList.forEach(function (a) {
      var allowed = Object.create(null);
      ['request', 'resource', 'database', 'get', 'exists', 'getAfter'].forEach(function (x) { allowed[x] = true; });
      a.vars.forEach(function (v) { allowed[v] = true; });
      // functions (unique names) are fine as idents when called; also allow them as bare idents
      Object.keys(functions).forEach(function (f) { allowed[f] = true; });
      checkExprIdents(a.expr, allowed, 'allow at match /' + a.template.map(function (s) { return s.wild ? '{' + s.name + '}' : s.lit; }).join('/'));
    });

    // get()/exists() path literal check
    function checkGetPaths(node, where) {
      walkAst(node, function (n) {
        if (n.t === 'call' && n.callee && n.callee.t === 'ident' && ['get', 'exists', 'getAfter'].indexOf(n.callee.name) >= 0) {
          var a = n.args[0];
          var ok = a && a.t === 'path' && a.parts.length >= 4 && a.parts[0].lit === 'databases' && a.parts[1].expr && a.parts[2].lit === 'documents';
          if (!ok) errors.push(n.callee.name + '() must take a path literal starting with /databases/$(database)/documents/ — in ' + where);
          if (n.args.length !== 1) errors.push(n.callee.name + '() takes exactly 1 argument — in ' + where);
        }
      });
    }
    Object.keys(functions).forEach(function (name) { checkGetPaths(functions[name].ret, 'function ' + name); });
    allowList.forEach(function (a) { checkGetPaths(a.expr, 'allow'); });

    if (bytes > MAX_RULESET_BYTES) errors.push('ruleset is larger than 256 KiB (' + bytes + ' bytes)');

    /* ── runtime evaluation ── */
    function bumpExpr(rctx, n) { rctx.exprCount = (rctx.exprCount || 0) + n; }
    function evalExpr(node, env, rctx) {
      bumpExpr(rctx, 1);
      switch (node.t) {
        case 'lit': return node.v;
        case 'list': return node.elems.map(function (e) { return evalExpr(e, env, rctx); });
        case 'path': {
          node.parts.forEach(function (p2) { if (p2.lit !== undefined) bumpExpr(rctx, 1); });
          var segs = [];
          node.parts.forEach(function (p) {
            if (p.lit !== undefined) segs.push(p.lit);
            else {
              var v = evalExpr(p.expr, env, rctx);
              if (v === null || v === undefined || (typeof v !== 'string' && typeof v !== 'number')) throw RuleError('path variable is not a string');
              segs.push(String(v));
            }
          });
          return { __path: true, segs: segs };
        }
        case 'ident': {
          var f = lookup(env, node.name);
          if (f.found) return f.value;
          if (functions[node.name]) return { __fnref: true, name: node.name };
          throw RuleError('undefined identifier: ' + node.name);
        }
        case 'member': {
          var obj = evalExpr(node.obj, env, rctx);
          if (obj === null || obj === undefined) throw RuleError('property "' + node.prop + '" on null');
          if (obj.__doc) {
            if (node.prop === 'data') return obj.data;
            if (node.prop === 'id') return obj.id;
            throw RuleError('unknown document property: ' + node.prop);
          }
          if (obj.__mapdiff || obj.__path) throw RuleError('property "' + node.prop + '" on special value');
          if (typeof obj !== 'object' || Array.isArray(obj)) throw RuleError('property "' + node.prop + '" on non-map');
          if (!Object.prototype.hasOwnProperty.call(obj, node.prop)) throw RuleError('property not found: ' + node.prop);
          return obj[node.prop];
        }
        case 'index': {
          var base = evalExpr(node.obj, env, rctx);
          var idx = evalExpr(node.idx, env, rctx);
          if (Array.isArray(base)) {
            if (typeof idx !== 'number' || idx < 0 || idx >= base.length) throw RuleError('list index out of range');
            return base[idx];
          }
          if (isPlainMap(base)) {
            if (!Object.prototype.hasOwnProperty.call(base, idx)) throw RuleError('map key not found: ' + idx);
            return base[idx];
          }
          throw RuleError('index on non-collection');
        }
        case 'unary': {
          var a = evalExpr(node.arg, env, rctx);
          if (node.op === '!') {
            if (typeof a !== 'boolean') throw RuleError('! expects a boolean');
            return !a;
          }
          if (typeof a !== 'number') throw RuleError('unary - expects a number');
          return -a;
        }
        case 'binary': {
          var op = node.op;
          if (op === '&&') {
            var l = evalExpr(node.left, env, rctx);
            if (typeof l !== 'boolean') throw RuleError('&& expects booleans');
            if (!l) return false;
            bumpExpr(rctx, 1);
            var r = evalExpr(node.right, env, rctx);
            if (typeof r !== 'boolean') throw RuleError('&& expects booleans');
            return r;
          }
          if (op === '||') {
            var l2 = evalExpr(node.left, env, rctx);
            if (typeof l2 !== 'boolean') throw RuleError('|| expects booleans');
            if (l2) return true;
            bumpExpr(rctx, 1);
            var r2 = evalExpr(node.right, env, rctx);
            if (typeof r2 !== 'boolean') throw RuleError('|| expects booleans');
            return r2;
          }
          var x = evalExpr(node.left, env, rctx);
          var y = evalExpr(node.right, env, rctx);
          if (op === '==') return deepEqual(x, y);
          if (op === '!=') return !deepEqual(x, y);
          if (op === 'in') {
            if (Array.isArray(y)) return y.some(function (item) { return deepEqual(item, x); });
            if (isPlainMap(y)) {
              if (typeof x !== 'string') throw RuleError('in on map expects a string key');
              return Object.prototype.hasOwnProperty.call(y, x);
            }
            throw RuleError('in expects a list or map');
          }
          if (op === '<' || op === '<=' || op === '>' || op === '>=') {
            if (typeof x !== 'number' || typeof y !== 'number') {
              if (typeof x === 'string' && typeof y === 'string') { /* lexicographic allowed by rules? keep numeric only */ }
              throw RuleError('relational comparison expects numbers');
            }
            if (op === '<') return x < y;
            if (op === '<=') return x <= y;
            if (op === '>') return x > y;
            return x >= y;
          }
          if (op === '+') {
            if (typeof x === 'number' && typeof y === 'number') return x + y;
            if (typeof x === 'string' && typeof y === 'string') return x + y;
            if (Array.isArray(x) && Array.isArray(y)) return x.concat(y);
            throw RuleError('+ expects two numbers, strings or lists');
          }
          if (op === '-') { if (typeof x === 'number' && typeof y === 'number') return x - y; throw RuleError('- expects numbers'); }
          if (op === '*') { if (typeof x === 'number' && typeof y === 'number') return x * y; throw RuleError('* expects numbers'); }
          if (op === '/') { if (typeof x === 'number' && typeof y === 'number' && y !== 0) return x / y; throw RuleError('/ expects numbers'); }
          if (op === '%') { if (typeof x === 'number' && typeof y === 'number' && y !== 0) return x % y; throw RuleError('% expects numbers'); }
          throw RuleError('unknown operator ' + op);
        }
        case 'is': {
          bumpExpr(rctx, 1);
          var v = evalExpr(node.expr, env, rctx);
          return matchesType(v, node.type);
        }
        case 'ternary': {
          var c = evalExpr(node.cond, env, rctx);
          bumpExpr(rctx, 1);
          if (typeof c !== 'boolean') throw RuleError('ternary condition must be a boolean');
          if (c) return evalExpr(node.then, env, rctx);
          bumpExpr(rctx, 2);
          return evalExpr(node.else, env, rctx);
        }
        case 'call': {
          if (node.callee.t === 'ident') {
            var fname = node.callee.name;
            if (fname === 'get' || fname === 'getAfter' || fname === 'exists') {
              var pv = evalExpr(node.args[0], env, rctx);
              if (!pv || !pv.__path) throw RuleError(fname + ' expects a path');
              var docPath = toDocPath(pv.segs, rctx.dbName);
              // Firestore caches repeated lookups of the same document inside one request
              // ("cached calls do not count towards the limits"), so count each path once.
              var cached = Object.prototype.hasOwnProperty.call(rctx.cache, docPath);
              if (!cached) {
                rctx.accessCount++;
                if (rctx.accessCount > rctx.maxAccess) throw RuleError('too many document access calls');
                rctx.cache[docPath] = Object.prototype.hasOwnProperty.call(rctx.docs, docPath)
                  ? { __doc: true, id: docPath.split('/').pop(), path: docPath, data: deepClone(rctx.docs[docPath]) }
                  : null;
              }
              if (fname === 'exists') return rctx.cache[docPath] !== null;
              return rctx.cache[docPath] === null ? null : { __doc: true, id: rctx.cache[docPath].id, path: docPath, data: deepClone(rctx.cache[docPath].data) };
            }
            var fn = functions[fname];
            if (!fn) throw RuleError('unknown function: ' + fname);
            if (rctx.callStack.indexOf(fname) >= 0) throw RuleError('recursive function call: ' + fname);
            if (rctx.callStack.length >= MAX_CALL_DEPTH) throw RuleError('function call depth exceeded');
            if (node.args.length !== fn.params.length) throw RuleError('wrong argument count for ' + fname);
            var argVals = node.args.map(function (a) { return evalExpr(a, env, rctx); });
            var fenv = makeEnv(null, {}); // functions only see their params/lets and the enclosing evaluation's request/resource/database + match wildcards
            var baseVars = {};
            ['request', 'resource', 'database'].forEach(function (k) { var f = lookup(env, k); if (f.found) baseVars[k] = f.value; });
            // match wildcards visible from the call site env
            Object.keys(env.vars || {}).forEach(function (k) {
              if (!(k in baseVars)) baseVars[k] = env.vars[k];
            });
            var base = makeEnv(env.parent ? env.parent : null, baseVars);
            fenv = makeEnv(base, {});
            fn.params.forEach(function (p, i) { fenv.vars[p] = argVals[i]; });
            rctx.callStack.push(fname);
            try {
              fn.lets.forEach(function (l) { bumpExpr(rctx, 1); fenv.vars[l.name] = evalExpr(l.expr, fenv, rctx); });
              return evalExpr(fn.ret, fenv, rctx);
            } finally {
              rctx.callStack.pop();
            }
          }
          if (node.callee.t === 'member') {
            var target = evalExpr(node.callee.obj, env, rctx);
            var method = node.callee.prop;
            var args = node.args.map(function (a) { return evalExpr(a, env, rctx); });
            return callMethod(target, method, args);
          }
          throw RuleError('invalid call target');
        }
        default:
          throw RuleError('unsupported AST node ' + node.t);
      }
    }

    function callMethod(target, method, args) {
      if (target === null || target === undefined) throw RuleError('method ' + method + ' on null');
      if (target.__timestamp) {
        if (method === 'toMillis') return target.toMillis();
        if (method === 'toDate') return target.toDate();
        if (method === 'toUtcString') return target.toUtcString();
        throw RuleError('unknown timestamp method ' + method);
      }
      if (target.__mapdiff) {
        if (method === 'affectedKeys') return target.affected.slice();
        if (method === 'unchangedKeys') return target.unchanged.slice();
        if (method === 'addedKeys') return target.added.slice();
        if (method === 'removedKeys') return target.removed.slice();
        throw RuleError('unknown mapdiff method ' + method);
      }
      if (Array.isArray(target)) {
        if (method === 'size') return target.length;
        if (method === 'hasAll') { if (!Array.isArray(args[0])) throw RuleError('hasAll expects a list'); return args[0].every(function (x) { return target.some(function (t) { return deepEqual(t, x); }); }); }
        if (method === 'hasAny') { if (!Array.isArray(args[0])) throw RuleError('hasAny expects a list'); return args[0].some(function (x) { return target.some(function (t) { return deepEqual(t, x); }); }); }
        if (method === 'hasOnly') { if (!Array.isArray(args[0])) throw RuleError('hasOnly expects a list'); return target.every(function (t) { return args[0].some(function (x) { return deepEqual(t, x); }); }); }
        if (method === 'concat') { if (!Array.isArray(args[0])) throw RuleError('concat expects a list'); return target.concat(args[0]); }
        if (method === 'join') { var sep = typeof args[0] === 'string' ? args[0] : ''; return target.map(String).join(sep); }
        if (method === 'removeAll') { if (!Array.isArray(args[0])) throw RuleError('removeAll expects a list'); return target.filter(function (t) { return !args[0].some(function (x) { return deepEqual(t, x); }); }); }
        if (method === 'toSet') { var out = []; target.forEach(function (t) { if (!out.some(function (o) { return deepEqual(o, t); })) out.push(t); }); return out; }
        throw RuleError('unknown list method ' + method);
      }
      if (typeof target === 'string') {
        if (method === 'size') return target.length;
        if (method === 'matches') {
          if (typeof args[0] !== 'string') throw RuleError('matches expects a regex string');
          var re = new RegExp(args[0]);
          return re.test(target);
        }
        if (method === 'lower') return target.toLowerCase();
        if (method === 'upper') return target.toUpperCase();
        if (method === 'trim') return target.trim();
        if (method === 'split') {
          if (typeof args[0] !== 'string') throw RuleError('split expects a string');
          return target.split(new RegExp(args[0]));
        }
        throw RuleError('unknown string method ' + method);
      }
      if (isPlainMap(target)) {
        if (method === 'size') return Object.keys(target).length;
        if (method === 'keys') return Object.keys(target);
        if (method === 'values') return Object.keys(target).map(function (k) { return target[k]; });
        if (method === 'get') {
          var key = args[0];
          var dflt = args[1];
          if (Array.isArray(key)) {
            var cur = target;
            for (var i = 0; i < key.length; i++) {
              if (!isPlainMap(cur) || !Object.prototype.hasOwnProperty.call(cur, key[i])) return dflt;
              cur = cur[key[i]];
            }
            return cur;
          }
          if (typeof key !== 'string') throw RuleError('map.get expects a string key');
          return Object.prototype.hasOwnProperty.call(target, key) ? target[key] : dflt;
        }
        if (method === 'diff') {
          if (!isPlainMap(args[0])) throw RuleError('diff expects a map');
          return makeMapDiff(target, args[0]);
        }
        throw RuleError('unknown map method ' + method);
      }
      if (typeof target === 'number' || typeof target === 'boolean') throw RuleError('unknown method ' + method + ' on ' + typeof target);
      throw RuleError('unknown method ' + method);
    }

    function toDocPath(segs, dbName) {
      if (segs.length >= 4 && segs[0] === 'databases' && segs[2] === 'documents') {
        return segs.slice(3).join('/');
      }
      return segs.join('/');
    }

    function templateMatches(template, fullSegs) {
      var binds = {};
      var ti = 0;
      for (var i = 0; i < template.length; i++) {
        var s = template[i];
        if (s.rest) {
          // {name=**} — matches one or more remaining segments
          binds[s.name] = fullSegs.slice(ti).join('/');
          ti = fullSegs.length;
          break;
        }
        if (ti >= fullSegs.length) return null;
        if (s.wild) binds[s.name] = fullSegs[ti];
        else if (s.lit !== fullSegs[ti]) return null;
        ti++;
      }
      if (ti !== fullSegs.length) return null;
      return binds;
    }

    function buildRequest(method, docSegs, resourceData, requestData, ctx) {
      var reqAuth = ctx.auth ? { uid: ctx.auth.uid, token: { email: (ctx.auth.token && ctx.auth.token.email) || '' } } : null;
      var now = ctx.now === undefined ? Date.now() : ctx.now;
      return {
        auth: reqAuth,
        time: new TimestampVal(now),
        method: method,
        resource: requestData === undefined ? null : { __doc: true, data: requestData },
        path: docSegs.join('/'),
        query: ctx.query || null,
      };
    }

    function runAllow(docSegs, method, resourceData, requestData, ctx) {
      var dbName = ctx.dbName || 'default';
      var fullSegs = ['databases', dbName, 'documents'].concat(docSegs);
      var req = buildRequest(method, docSegs, resourceData, requestData, ctx);
      var resourceObj = resourceData === null || resourceData === undefined
        ? null
        : { __doc: true, data: resourceData };
      var rctx = {
        docs: ctx.docs || {},
        accessCount: 0,
        cache: {},
        maxAccess: ctx.maxAccess || MAX_DOC_ACCESS,
        dbName: dbName,
        callStack: [],
      };
      var allowMethods = method === 'get' || method === 'list' ? ['read', method] : ['write', method];
      var totalExpr = 0;
      // FIRST: evaluate admin-style true allows first (cheap) — order is file order, which we keep as written
      for (var i = 0; i < allowList.length; i++) {
        var a = allowList[i];
        var matched = false;
        a.methods.forEach(function (m) { if (allowMethods.indexOf(m) >= 0) matched = true; });
        if (!matched) continue;
        var binds = templateMatches(a.template, fullSegs);
        if (!binds) continue;
        var vars = { request: req, resource: resourceObj, database: dbName };
        Object.keys(binds).forEach(function (k) { vars[k] = binds[k]; });
        var env = makeEnv(null, vars);
        rctx.accessCount = 0;
        rctx.cache = {};
        rctx.callStack = [];
        var val;
        rctx.exprCount = 0;
        try {
          val = evalExpr(a.expr, env, rctx);
        } catch (e) {
          val = false;
        }
        totalExpr += rctx.exprCount;
        if (totalExpr > exprStats.maxEvaluated) exprStats.maxEvaluated = totalExpr;
        if (totalExpr > MAX_EXPRESSIONS) {
          // real Firestore: an expression that goes past the 1,000 limit is an error -> denied
          return { allowed: false, exprCount: totalExpr, exprLimit: true };
        }
        if (val === true) {
          if (totalExpr > exprStats.maxAllowed) exprStats.maxAllowed = totalExpr;
          return { allowed: true, exprCount: totalExpr };
        }
      }
      return { allowed: false, exprCount: totalExpr };
    }

    /* ── query proof helpers (Firestore static analyzer simulation) ── */
    var fnResourceUse = Object.create(null);
    function computeFnResourceUse(name) {
      if (Object.prototype.hasOwnProperty.call(fnResourceUse, name)) return fnResourceUse[name];
      var fn = functions[name];
      if (!fn) return false;
      var uses = false;
      function scan(node) { walkAst(node, function (n) { if (n.t === 'ident' && n.name === 'resource') uses = true; }); }
      var calls = {};
      function collect(node) {
        walkAst(node, function (n) {
          if (n.t === 'call' && n.callee && n.callee.t === 'ident' && functions[n.callee.name]) calls[n.callee.name] = true;
        });
      }
      fn.lets.forEach(function (l) { scan(l.expr); collect(l.expr); });
      scan(fn.ret); collect(fn.ret);
      Object.keys(calls).forEach(function (c) { if (c !== name && computeFnResourceUse(c)) uses = true; });
      fnResourceUse[name] = uses;
      return uses;
    }
    Object.keys(functions).forEach(function (n) { computeFnResourceUse(n); });

    function exprUsesResource(node) {
      var uses = false;
      walkAst(node, function (n) {
        if (n.t === 'ident' && n.name === 'resource') uses = true;
        if (n.t === 'call' && n.callee && n.callee.t === 'ident' && fnResourceUse[n.callee.name]) uses = true;
      });
      return uses;
    }

    // Only a direct `resource.data.<field>` member chain is provable by the query analyzer.
    function resourceFieldOf(node) {
      var path = [];
      var cur = node;
      while (cur && cur.t === 'member') { path.unshift(cur.prop); cur = cur.obj; }
      if (!cur || cur.t !== 'ident' || cur.name !== 'resource') return null;
      if (path.length !== 2 || path[0] !== 'data') return null;
      return path[1];
    }

    function flipComp(op) {
      if (op === '<') return '>';
      if (op === '<=') return '>=';
      if (op === '>') return '<';
      if (op === '>=') return '<=';
      return op;
    }

    function cmpVals(a, b) {
      if (typeof a === 'number' && typeof b === 'number') return a < b ? -1 : a > b ? 1 : 0;
      if (typeof a === 'string' && typeof b === 'string') return a < b ? -1 : a > b ? 1 : 0;
      return null;
    }

    // Does query constraint c imply the rule comparison (field <ruleOp> ruleVal)?
    // 'T' = every doc matching the query satisfies it, 'F' = no doc matching can satisfy it,
    // 'U' = not provable.
    function constraintImplies(ruleOp, ruleVal, c) {
      var cv = c.value;
      var cop = c.op;
      if (cop === 'array-contains' || cop === 'array-contains-any' || cop === 'not-in') return 'U';
      if (ruleOp === '!=' || cop === '!=') return 'U'; // Firestore query analyzer cannot prove !=
      if (ruleOp === 'in') {
        if (cop === '==' && Array.isArray(ruleVal)) {
          return ruleVal.some(function (x) { return deepEqual(x, cv); }) ? 'T' : 'F';
        }
        return 'U';
      }
      if (cop === 'in') {
        if (!Array.isArray(cv) || cv.length === 0) return 'U';
        var anyT = false, anyF = false;
        for (var i = 0; i < cv.length; i++) {
          var r = constraintImplies(ruleOp, ruleVal, { field: c.field, op: '==', value: cv[i] });
          if (r === 'T') anyT = true;
          else if (r === 'F') anyF = true;
          else { anyT = true; anyF = true; }
        }
        if (anyT && !anyF) return 'T';
        if (anyF && !anyT) return 'F';
        return 'U';
      }
      if (cop === '==') {
        if (ruleOp === '==') return deepEqual(cv, ruleVal) ? 'T' : 'F';
        var cm = cmpVals(cv, ruleVal);
        if (cm === null) return 'U';
        if (ruleOp === '<=') return cm <= 0 ? 'T' : 'F';
        if (ruleOp === '<') return cm < 0 ? 'T' : 'F';
        if (ruleOp === '>=') return cm >= 0 ? 'T' : 'F';
        if (ruleOp === '>') return cm > 0 ? 'T' : 'F';
        return 'U';
      }
      if (ruleOp === '==') return 'U';
      var cm2 = cmpVals(cv, ruleVal);
      if (cm2 === null) return 'U';
      if (ruleOp === '<=') {
        if (cop === '<=' || cop === '<') return cm2 <= 0 ? 'T' : 'U';
        return 'U';
      }
      if (ruleOp === '<') {
        if (cop === '<') return cm2 <= 0 ? 'T' : 'U';
        if (cop === '<=') return cm2 < 0 ? 'T' : 'U';
        return 'U';
      }
      if (ruleOp === '>=') {
        if (cop === '>=' || cop === '>') return cm2 >= 0 ? 'T' : 'U';
        return 'U';
      }
      if (ruleOp === '>') {
        if (cop === '>') return cm2 >= 0 ? 'T' : 'U';
        if (cop === '>=') return cm2 > 0 ? 'T' : 'U';
        return 'U';
      }
      return 'U';
    }

    function proveComparison(node, env, constraints, rctx) {
      var leftRes = exprUsesResource(node.left);
      var rightRes = exprUsesResource(node.right);
      if (!leftRes && !rightRes) {
        try { return evalExpr(node, env, rctx) === true ? 'T' : 'F'; } catch (e) { return 'U'; }
      }
      if (leftRes && rightRes) return 'U';
      var fieldNode = leftRes ? node.left : node.right;
      var otherNode = leftRes ? node.right : node.left;
      var op = node.op;
      if (rightRes) op = flipComp(op);
      var field = resourceFieldOf(fieldNode);
      if (!field) return 'U'; // e.g. resource.data.get(...) — not provable
      var cval;
      try { cval = evalExpr(otherNode, env, rctx); } catch (e) { return 'U'; }
      var cons = constraints.filter(function (c) { return c.field === field; });
      if (!cons.length) return 'U';
      var anyUnknown = false;
      for (var i = 0; i < cons.length; i++) {
        var r = constraintImplies(op, cval, cons[i]);
        if (r === 'F') return 'F';
        if (r !== 'T') anyUnknown = true;
      }
      return anyUnknown ? 'U' : 'T';
    }

    function proveExpr(node, env, constraints, rctx) {
      if (!node) return 'U';
      if (!exprUsesResource(node)) {
        try { return evalExpr(node, env, rctx) === true ? 'T' : 'F'; } catch (e) { return 'U'; }
      }
      if (node.t === 'binary') {
        if (node.op === '&&') {
          var l = proveExpr(node.left, env, constraints, rctx);
          if (l === 'F') return 'F';
          var r = proveExpr(node.right, env, constraints, rctx);
          if (r === 'F') return 'F';
          return (l === 'T' && r === 'T') ? 'T' : 'U';
        }
        if (node.op === '||') {
          var l2 = proveExpr(node.left, env, constraints, rctx);
          if (l2 === 'T') return 'T';
          var r2 = proveExpr(node.right, env, constraints, rctx);
          if (r2 === 'T') return 'T';
          return (l2 === 'F' && r2 === 'F') ? 'F' : 'U';
        }
        if (['==', '!=', '<', '<=', '>', '>=', 'in'].indexOf(node.op) >= 0) return proveComparison(node, env, constraints, rctx);
        return 'U';
      }
      if (node.t === 'unary' && node.op === '!') {
        var a = proveExpr(node.arg, env, constraints, rctx);
        return a === 'T' ? 'F' : a === 'F' ? 'T' : 'U';
      }
      if (node.t === 'ternary') {
        var c = proveExpr(node.cond, env, constraints, rctx);
        if (c === 'T') return proveExpr(node.then, env, constraints, rctx);
        if (c === 'F') return proveExpr(node.else, env, constraints, rctx);
        var t1 = proveExpr(node.then, env, constraints, rctx);
        var t2 = proveExpr(node.else, env, constraints, rctx);
        return t1 === t2 ? t1 : 'U';
      }
      return 'U';
    }

    return {
      rulesVersion: file.rulesVersion,
      bytes: bytes,
      functionNames: Object.keys(functions),
      allowCount: allowList.length,
      matchCount: matchNodes.length,
      validate: function () { return { errors: errors.slice(), bytes: bytes, functions: Object.keys(functions).length, allows: allowList.length, matches: matchNodes.length }; },
      // Highest expression count seen for an allowed decision / for any decision so far.
      exprStats: function () { return { maxAllowed: exprStats.maxAllowed, maxEvaluated: exprStats.maxEvaluated }; },
      checkGet: function (docPath, ctx) {
        var segs = String(docPath).split('/').filter(Boolean);
        var exists = ctx.docs && Object.prototype.hasOwnProperty.call(ctx.docs, segs.join('/'));
        return runAllow(segs, 'get', exists ? ctx.docs[segs.join('/')] : null, undefined, ctx);
      },
      checkList: function (collectionPath, docs, ctx) {
        // docs: array of document data objects in the collection (mock evaluates rule per document)
        // NOTE: legacy per-document simulation used by check_rules.js role matrix. Real Cloud
        // Firestore instead proves a list rule against the query constraints — see checkListQuery.
        var colSegs = String(collectionPath).split('/').filter(Boolean);
        if (!docs || docs.length === 0) {
          // no candidates — Firestore evaluates the query rule; our mock passes when there is nothing to check
          return { allowed: true };
        }
        for (var i = 0; i < docs.length; i++) {
          var res = runAllow(colSegs.concat([docs[i].__id || ('doc' + i)]), 'list', docs[i].data || docs[i], undefined, ctx);
          if (!res.allowed) return { allowed: false, docIndex: i };
        }
        return { allowed: true };
      },
      // ── Firestore static query analyzer simulation (list queries) ──
      // "Rules are not filters": Cloud Firestore cannot look at the value of each candidate
      // document. It must PROVE that every document matching the query's where() constraints
      // satisfies one list rule. A rule condition on a resource field is provable only when it
      // is a direct field comparison (resource.data.field == / <= / >= / < / > / in) that the
      // query filter implies. resource.data.get(...) and `!=` on resource fields cannot be
      // proven and make real Firestore reject the whole query with permission-denied.
      // constraints: [{ field: 'deleted', op: '==', value: false }, ...]
      checkListQuery: function (collectionPath, constraints, ctx) {
        var colSegs = String(collectionPath).split('/').filter(Boolean);
        var cons = (constraints || []).map(function (c) { return { field: c.field, op: c.op, value: c.value }; });
        var docSegs = colSegs.concat(['__query_doc__']);
        var dbName = ctx.dbName || 'default';
        var fullSegs = ['databases', dbName, 'documents'].concat(docSegs);
        for (var i = 0; i < allowList.length; i++) {
          var a = allowList[i];
          var matched = false;
          a.methods.forEach(function (m) { if (m === 'list' || m === 'read') matched = true; });
          if (!matched) continue;
          var binds = templateMatches(a.template, fullSegs);
          if (!binds) continue;
          var req = buildRequest('list', docSegs, null, undefined, ctx);
          var vars = { request: req, resource: null, database: dbName };
          Object.keys(binds).forEach(function (k) { vars[k] = binds[k]; });
          var env = makeEnv(null, vars);
          var rctx = { docs: ctx.docs || {}, accessCount: 0, cache: {}, maxAccess: ctx.maxAccess || MAX_DOC_ACCESS, dbName: dbName, callStack: [], exprCount: 0 };
          var verdict;
          try { verdict = proveExpr(a.expr, env, cons, rctx); } catch (e) { verdict = 'U'; }
          if ((rctx.exprCount || 0) > MAX_EXPRESSIONS) return { allowed: false, exprCount: rctx.exprCount, exprLimit: true };
          if (verdict === 'T') return { allowed: true, ruleIndex: i, exprCount: rctx.exprCount || 0 };
        }
        return { allowed: false };
      },
      // Static-analyzer helper: expose allow expressions + function ASTs to check_rules.js.
      getRuleAst: function () {
        return { allows: allowList, functions: functions };
      },
      checkCreate: function (docPath, data, ctx) {
        var segs = String(docPath).split('/').filter(Boolean);
        return runAllow(segs, 'create', null, data, ctx);
      },
      checkUpdate: function (docPath, before, after, ctx) {
        var segs = String(docPath).split('/').filter(Boolean);
        return runAllow(segs, 'update', before, after, ctx);
      },
      checkDelete: function (docPath, before, ctx) {
        var segs = String(docPath).split('/').filter(Boolean);
        return runAllow(segs, 'delete', before, null, ctx);
      },
    };
  }

  return {
    createEngine: createEngine,
    tokenize: tokenize,
    Parser: Parser,
    TimestampVal: TimestampVal,
    deepEqual: deepEqual,
    MAX_RULESET_BYTES: MAX_RULESET_BYTES,
  };
});

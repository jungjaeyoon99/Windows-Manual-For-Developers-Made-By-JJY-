/* ==========================================================================
   Windows Manual For Developers — scripts/rule_engine.js
   Firebase Realtime Database 보안 규칙(database.rules.json) 로컬 평가 엔진.
   · check_rules.js 의 평가기(스냅샷 · 표현식 · 경로 해석)를 포트한 공용 모듈.
   · 브라우저(mock_firebase.js)에서는 window.WMRuleEngine,
     Node 에서는 require('./rule_engine.js') 로 사용한다. (실제 DB 접근 0)

   실제 RTDB 의미론
     · .read  : 요청 경로의 조상/자기 노드 중 하나라도 true 이면 허용 (아래로 상속)
     · .write : 쓰기 경로의 조상/자기 노드 중 하나라도 true 이면 허용,
                단 쓰기 후 병합된(newData) 데이터로 평가한다.
     · .validate : .write 와 무관하게 항상 검사.
                쓰기 경로의 모든 조상(쓰기 후 병합 newData) + 쓰여진 하위 트리 전체.
                (newData 가 없는 삭제 노드에서는 .validate 를 건너뛴다)
     · ServerValue.TIMESTAMP 는 호출자(mock)가 규칙의 now 와 같은 값으로 먼저 치환한다.
   ========================================================================== */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.WMRuleEngine = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  function clone(v) {
    if (v === undefined || v === null) return v === null ? null : undefined;
    if (typeof v !== 'object') return v;
    return JSON.parse(JSON.stringify(v));
  }

  function normalizePath(p) {
    return String(p == null ? '' : p).split('/').filter(Boolean).join('/');
  }

  /* ── REAL Firebase RTDB empty-value stripping ─────────────────────────────
     RTDB never stores null / undefined / EMPTY OBJECTS: every null-valued key and every object
     that becomes empty is removed from the write BEFORE rules are evaluated and BEFORE storage,
     recursively. `{ a: 1, b: {} }` is stored as `{ a: 1 }`; `{ b: {} }` is a delete at that path.
     Scalars (including '' / 0 / false) are kept as-is. Returns null when nothing is left.
     This is why `newData.hasChildren([...])` can never require a map that may legally be `{}`. */
  function stripEmptyObjects(v) {
    if (v === null || v === undefined) return null;
    if (typeof v !== 'object') return v;
    if (Array.isArray(v)) {
      const arr = v.map(stripEmptyObjects).filter(function (x) { return x !== null; });
      return arr.length ? arr : null;
    }
    const out = {};
    const keys = Object.keys(v);
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue; // prototype-key sanitizer
      const r = stripEmptyObjects(v[k]);
      if (r !== null) out[k] = r;
    }
    return Object.keys(out).length ? out : null;
  }

  function hasOwn(o, k) { return Object.prototype.hasOwnProperty.call(Object(o), k); }
  function dataAt(rootObj, path) {
    const segs = normalizePath(path).split('/').filter(Boolean);
    let cur = rootObj;
    for (let i = 0; i < segs.length; i++) {
      if (cur == null || typeof cur !== 'object') return null;
      if (!hasOwn(cur, segs[i])) return null;
      const next = cur[segs[i]];
      if (next === undefined) return null;
      cur = next;
    }
    return cur === undefined ? null : cur;
  }

  function setAtPath(rootObj, path, val) {
    const clean = stripEmptyObjects(val);
    const segs = normalizePath(path).split('/').filter(Boolean);
    if (!segs.length) return clean === null ? {} : clone(clean);
    const copy = (rootObj == null || typeof rootObj !== 'object') ? {} : clone(rootObj);
    let cur = copy;
    for (let i = 0; i < segs.length - 1; i++) {
      if (cur[segs[i]] == null || typeof cur[segs[i]] !== 'object') cur[segs[i]] = {};
      cur = cur[segs[i]];
    }
    const leaf = segs[segs.length - 1];
    if (clean === null) delete cur[leaf];
    else cur[leaf] = clone(clean);
    return copy;
  }

  /* ══════════════════════════════════════════════════════════════════════
     규칙 표현식 파서 · 코드 생성기
     ──────────────────────────────────────────────────────────────────────
     JS `Function(...)` 으로 규칙 원문을 그대로 컴파일하면 `null <= now` 가
     JS 강제 변환으로 `0 <= now` → true 가 되어, 실제 Firebase RTDB 규칙
     (존재하지 않는 값/타입이 다른 값과의 순서 비교는 타입 오류 → false → 거부)과
     달라진다. 그래서 AST 로 파싱한 뒤, 순서 비교(<, <=, >, >=)만 __rel() 헬퍼
     호출로 바꿔 컴파일한다. __rel 은 한쪽이라도 null/타입 불일치면 던지고,
     && / || 의 단락 평가(short-circuit)는 JS 와 동일하게 동작한다.
     ══════════════════════════════════════════════════════════════════════ */
  function tokenizeRule(src) {
    const toks = [];
    let i = 0;
    const n = src.length;
    const isIdStart = function (c) { return /[A-Za-z_$]/.test(c); };
    const isId = function (c) { return /[A-Za-z0-9_$]/.test(c); };
    while (i < n) {
      const c = src[i];
      if (/\s/.test(c)) { i++; continue; }
      if (c === "'" || c === '"') {
        const q = c; let j = i + 1; let val = '';
        while (j < n && src[j] !== q) {
          if (src[j] === '\\') { val += src[j] + (src[j + 1] || ''); j += 2; }
          else { val += src[j]; j++; }
        }
        if (j >= n) throw new Error('unterminated string at ' + i);
        toks.push({ t: 'str', v: val, pos: i });
        i = j + 1; continue;
      }
      if (/[0-9]/.test(c)) {
        let j = i; while (j < n && /[0-9.]/.test(src[j])) j++;
        toks.push({ t: 'num', v: Number(src.slice(i, j)), pos: i });
        i = j; continue;
      }
      if (c === '/') {
        const prev = toks[toks.length - 1];
        const regexAllowed = !prev || (prev.t === 'op' && ['(', ',', '?', ':', '&&', '||', '!', '===', '!==', '==', '!=', '<', '>', '<=', '>='].indexOf(prev.v) >= 0);
        if (regexAllowed) {
          let j = i + 1;
          while (j < n) {
            if (src[j] === '\\') { j += 2; continue; }
            if (src[j] === '/') break;
            j++;
          }
          if (j >= n) throw new Error('unterminated regex at ' + i);
          const body = src.slice(i + 1, j);
          let k = j + 1; while (k < n && /[a-z]/i.test(src[k])) k++;
          toks.push({ t: 'regex', v: body, flags: src.slice(j + 1, k), pos: i });
          i = k; continue;
        }
      }
      if (isIdStart(c)) {
        let j = i + 1; while (j < n && isId(src[j])) j++;
        toks.push({ t: 'ident', v: src.slice(i, j), pos: i });
        i = j; continue;
      }
      const three = src.slice(i, i + 3);
      const two = src.slice(i, i + 2);
      if (three === '===' || three === '!==') { toks.push({ t: 'op', v: three, pos: i }); i += 3; continue; }
      if (['&&', '||', '==', '!=', '<=', '>='].indexOf(two) >= 0) { toks.push({ t: 'op', v: two, pos: i }); i += 2; continue; }
      if ('!<>?:+-*/%()[],.'.indexOf(c) >= 0) { toks.push({ t: 'op', v: c, pos: i }); i++; continue; }
      throw new Error('unexpected character ' + JSON.stringify(c) + ' at ' + i);
    }
    toks.push({ t: 'eof', v: '', pos: n });
    return toks;
  }

  function parseRuleExpr(src) {
    const toks = tokenizeRule(src);
    let p = 0;
    const peek = function () { return toks[p]; };
    const next = function () { return toks[p++]; };
    const isOp = function (v) { return peek().t === 'op' && peek().v === v; };
    const expectOp = function (v) { if (!isOp(v)) throw new Error('expected ' + v + ' at ' + peek().pos + ' got ' + JSON.stringify(peek().v)); return next(); };
    function parseTernary() {
      const cond = parseOr();
      if (isOp('?')) { next(); const a = parseTernary(); expectOp(':'); const b = parseTernary(); return { t: 'ternary', cond: cond, then: a, else: b }; }
      return cond;
    }
    function parseOr() { let l = parseAnd(); while (isOp('||')) { next(); l = { t: 'binary', op: '||', left: l, right: parseAnd() }; } return l; }
    function parseAnd() { let l = parseEq(); while (isOp('&&')) { next(); l = { t: 'binary', op: '&&', left: l, right: parseEq() }; } return l; }
    function parseEq() { let l = parseRel(); while (['===', '!==', '==', '!='].some(isOp)) { const op = next().v; l = { t: 'binary', op: op, left: l, right: parseRel() }; } return l; }
    function parseRel() { let l = parseAdd(); while (['<', '<=', '>', '>='].some(isOp)) { const op = next().v; l = { t: 'binary', op: op, left: l, right: parseAdd() }; } return l; }
    function parseAdd() { let l = parseMul(); while (isOp('+') || isOp('-')) { const op = next().v; l = { t: 'binary', op: op, left: l, right: parseMul() }; } return l; }
    function parseMul() { let l = parseUnary(); while (isOp('*') || isOp('/') || isOp('%')) { const op = next().v; l = { t: 'binary', op: op, left: l, right: parseUnary() }; } return l; }
    function parseUnary() { if (isOp('!') || isOp('-') || isOp('+')) { const op = next().v; return { t: 'unary', op: op, arg: parseUnary() }; } return parsePostfix(); }
    function parsePostfix() {
      let node = parsePrimary();
      for (;;) {
        if (isOp('.')) {
          next();
          const id = next();
          if (id.t !== 'ident') throw new Error('expected property name at ' + id.pos);
          node = { t: 'member', obj: node, prop: id.v, pos: id.pos };
        } else if (isOp('(')) {
          next();
          const args = [];
          if (!isOp(')')) {
            args.push(parseTernary());
            while (isOp(',')) { next(); args.push(parseTernary()); }
          }
          expectOp(')');
          node = { t: 'call', callee: node, args: args };
        } else break;
      }
      return node;
    }
    function parsePrimary() {
      const tok = peek();
      if (tok.t === 'num') { next(); return { t: 'lit', type: 'number', v: tok.v }; }
      if (tok.t === 'str') { next(); return { t: 'lit', type: 'string', v: tok.v }; }
      if (tok.t === 'regex') { next(); return { t: 'lit', type: 'regex', v: tok.v, flags: tok.flags }; }
      if (tok.t === 'ident') {
        next();
        if (tok.v === 'true') return { t: 'lit', type: 'bool', v: true };
        if (tok.v === 'false') return { t: 'lit', type: 'bool', v: false };
        if (tok.v === 'null') return { t: 'lit', type: 'null', v: null };
        return { t: 'ident', name: tok.v };
      }
      if (isOp('(')) { next(); const e = parseTernary(); expectOp(')'); return e; }
      if (isOp('[')) {
        next();
        const elems = [];
        if (!isOp(']')) { elems.push(parseTernary()); while (isOp(',')) { next(); elems.push(parseTernary()); } }
        expectOp(']');
        return { t: 'array', elems: elems };
      }
      throw new Error('unexpected token ' + JSON.stringify(tok.v) + ' at ' + tok.pos);
    }
    const ast = parseTernary();
    if (peek().t !== 'eof') throw new Error('trailing token ' + JSON.stringify(peek().v) + ' at ' + peek().pos);
    return ast;
  }

  /* Official RTDB Rules method allowlist (Firebase Realtime Database Security Rules API):
     RuleDataSnapshot: val, exists, child, parent, hasChild, hasChildren, isNumber, isString, isBoolean, getPriority
     String:           matches, contains, beginsWith, endsWith, replace, toLowerCase, toUpperCase  (+ .length property)
     There is NO numChildren(), keys(), size(), trim(), slice(), startsWith(), includes(), match(), toString(). */
  var SNAPSHOT_METHODS = { val: 1, exists: 1, child: 1, parent: 1, hasChild: 1, hasChildren: 1, isNumber: 1, isString: 1, isBoolean: 1, getPriority: 1 };
  var STRING_METHODS = { matches: 1, contains: 1, beginsWith: 1, endsWith: 1, replace: 1, toLowerCase: 1, toUpperCase: 1 };

  /* RuleDataSnapshot expressions (root/data/newData/query and .child()/.parent() chains):
     the Firebase RTDB compiler rejects String methods (.matches/.length/...) on these with
     "No such method/property 'matches'." — mirror that at compile time. */
  function isSnapshotExpr(n) {
    if (!n || typeof n !== 'object') return false;
    if (n.t === 'ident') return ['root', 'data', 'newData', 'query'].indexOf(n.name) >= 0;
    if (n.t === 'call' && n.callee && n.callee.t === 'member' && (n.callee.prop === 'child' || n.callee.prop === 'parent')) return isSnapshotExpr(n.callee.obj);
    return false;
  }

  function genRuleJs(node) {
    switch (node.t) {
      case 'lit':
        if (node.type === 'string') return JSON.stringify(node.v);
        if (node.type === 'number') return String(node.v);
        if (node.type === 'bool') return node.v ? 'true' : 'false';
        if (node.type === 'null') return 'null';
        if (node.type === 'regex') {
          // Firebase RTDB regex: only the i (ignore case) modifier flag is supported.
          if (!/^i?$/.test(node.flags || '')) throw new Error('regular expressions do not support flags other than i: /' + node.v + '/' + (node.flags || ''));
          return '/' + node.v + '/' + (node.flags || '');
        }
        throw new Error('unsupported literal ' + node.type);
      case 'ident':
        return node.name;
      case 'array':
        return '[' + node.elems.map(genRuleJs).join(', ') + ']';
      case 'member':
        if (node.prop === 'length') {
          if (isSnapshotExpr(node.obj)) throw new Error("No such method/property 'length'.");
          // String.length property — type-checked at runtime (snapshot/number/null → throws → rule false)
          return '__strLen(' + genRuleJs(node.obj) + ')';
        }
        return genRuleJs(node.obj) + '.' + node.prop;
      case 'call': {
        const c = node.callee;
        if (c.t === 'member') {
          const p = c.prop;
          if (!SNAPSHOT_METHODS[p] && !STRING_METHODS[p]) {
            throw new Error("No such method/property '" + p + "'.");
          }
          if (p === 'replace') {
            // RTDB String.replace(substring, replacement): literal substring replace-ALL (not JS replace).
            return '__replaceAll(' + [genRuleJs(c.obj)].concat(node.args.map(genRuleJs)).join(', ') + ')';
          }
          if (STRING_METHODS[p]) {
            if (isSnapshotExpr(c.obj)) throw new Error("No such method/property '" + p + "'.");
            // String methods are only valid on a String value (never on a RuleDataSnapshot).
            const helper = { matches: '__strMatches', contains: '__strContains', beginsWith: '__strBegins', endsWith: '__strEnds', toLowerCase: '__strLower', toUpperCase: '__strUpper' }[p];
            return helper + '(' + [genRuleJs(c.obj)].concat(node.args.map(genRuleJs)).join(', ') + ')';
          }
          // RuleDataSnapshot methods: dispatched on the snapshot object itself; calling one on a
          // non-snapshot (e.g. a string/number from .val()) throws a TypeError at runtime.
          return genRuleJs(c) + '(' + node.args.map(genRuleJs).join(', ') + ')';
        }
        throw new Error('bare function calls are not supported in RTDB Rules');
      }
      case 'unary':
        if (node.op === '!') return '__not(' + genRuleJs(node.arg) + ')';
        return '(' + node.op + genRuleJs(node.arg) + ')';
      case 'binary': {
        const op = node.op;
        if (op === '<' || op === '<=' || op === '>' || op === '>=') {
          // 실제 Firebase 규칙: 한쪽이 null/누락이거나 타입이 다르면 순서 비교는 타입 오류 → 거부
          return '__rel(' + genRuleJs(node.left) + ', ' + genRuleJs(node.right) + ', ' + JSON.stringify(op) + ')';
        }
        // 실제 Firebase 규칙은 == 를 === 로, != 를 !== 로 취급한다 (문서: "== IS TREATED AS ===").
        const jsOp = op === '==' ? '===' : (op === '!=' ? '!==' : op);
        return '(' + genRuleJs(node.left) + ' ' + jsOp + ' ' + genRuleJs(node.right) + ')';
      }
      case 'ternary':
        return '(' + genRuleJs(node.cond) + ' ? ' + genRuleJs(node.then) + ' : ' + genRuleJs(node.else) + ')';
    }
    throw new Error('unsupported node ' + node.t);
  }

  /* 타입/치환 헬퍼 — 컴파일된 함수 본문 안에 그대로 넣는다. */
  const REL_PRELUDE = [
    /* RTDB 문자열 메서드는 String 값에만 허용된다. RuleDataSnapshot(null/object)·숫자 등에
       호출하면 실제 RTDB 처럼 타입 오류(→ 규칙 평가 false)를 던진다. */
    'var __typeErr = function (name, v) {',
    "  throw new Error('RTDB rules type error: ' + name + ' called on ' + (v === null || v === undefined ? 'null' : typeof v) + ' (expected string)');",
    '};',
    'var __strMatches = function (s, re) { if (typeof s !== \'string\') __typeErr(\'matches\', s); return re.test(s); };',
    'var __strContains = function (s, sub) { if (typeof s !== \'string\') __typeErr(\'contains\', s); return s.indexOf(String(sub)) >= 0; };',
    'var __strBegins = function (s, sub) { if (typeof s !== \'string\') __typeErr(\'beginsWith\', s); return s.indexOf(String(sub)) === 0; };',
    'var __strEnds = function (s, sub) { if (typeof s !== \'string\') __typeErr(\'endsWith\', s); return s.slice(-String(sub).length) === String(sub); };',
    'var __strLower = function (s) { if (typeof s !== \'string\') __typeErr(\'toLowerCase\', s); return s.toLowerCase(); };',
    'var __strUpper = function (s) { if (typeof s !== \'string\') __typeErr(\'toUpperCase\', s); return s.toUpperCase(); };',
    'var __strLen = function (s) { if (typeof s !== \'string\') __typeErr(\'length\', s); return s.length; };',
    /* RTDB ! 연산자는 Boolean 에만 허용된다 ("! only operates on booleans"). */
    'var __not = function (x) { if (typeof x !== \'boolean\') throw new Error(\'RTDB rules type error: ! only operates on booleans\'); return !x; };',
    /* RTDB String.replace(substring, replacement) — 리터럴 부분문자열 전체 치환.
       split/join 은 치환 문자열의 $&, $1 같은 특수 패턴을 해석하지 않아 리터럴 치환과 같다.
       타입이 문자열이 아니면 실제 RTDB 처럼 타입 오류(→ 규칙 평가 false). */
    'var __replaceAll = function (s, sub, rep) {',
    "  if (typeof s !== 'string' || typeof sub !== 'string' || typeof rep !== 'string') {",
    "    throw new Error('RTDB rules type error: replace() expects string arguments');",
    '  }',
    "  if (sub === '') return s;",
    '  return s.split(sub).join(rep);',
    '};',
    'var __rel = function (a, b, op) {',
    '  var ta = typeof a, tb = typeof b;',
    "  if (a === null || b === null || ta !== tb || (ta !== 'number' && ta !== 'string')) {",
    "    throw new Error('RTDB rules type error: cannot order ' + (a === null ? 'null' : ta) + ' and ' + (b === null ? 'null' : tb) + ' with ' + op);",
    '  }',
    "  if (op === '<') return a < b;",
    "  if (op === '<=') return a <= b;",
    "  if (op === '>') return a > b;",
    '  return a >= b;',
    '};',
  ].join('\n');

  /* 규칙 표현식 → 컴파일된 평가 함수. 인자: (auth, root, data, newData, now, ...wildcards) */
  function compileExpression(expr, wildcards) {
    const wc = wildcards || [];
    const names = ['auth', 'root', 'data', 'newData', 'now'].concat(wc);
    let js;
    try {
      js = genRuleJs(parseRuleExpr(String(expr)));
    } catch (e) {
      const bad = function () { return false; };
      bad.__compileError = e;
      return bad;
    }
    try {
      return Function.apply(null, names.concat([REL_PRELUDE + '\nreturn (' + js + ');']));
    } catch (e2) {
      const bad2 = function () { return false; };
      bad2.__compileError = e2;
      return bad2;
    }
  }

  function createEngine(rulesJson) {
    const R = (rulesJson && rulesJson.rules && typeof rulesJson.rules === 'object') ? rulesJson.rules : rulesJson;
    if (!R || typeof R !== 'object') throw new Error('WMRuleEngine: invalid rules object');

    /* ── RTDB 컴파일러 제약: 같은 규칙 노드에 $wildcard 자식이 2개 이상이면
       "Cannot have multiple default rules ('$a' and '$b')" 로 배포가 거부된다. ── */
    (function checkDupWildcards(node, p) {
      if (!node || typeof node !== 'object' || Array.isArray(node)) return;
      const wild = Object.keys(node).filter(function (k) { return k.charAt(0) === '$'; });
      if (wild.length > 1) throw new Error('WMRuleEngine: multiple default rules (' + wild.join(', ') + ') at ' + (p || '/') + ' — RTDB cannot have multiple $wildcard siblings');
      Object.keys(node).forEach(function (k) { if (k.charAt(0) !== '.') checkDupWildcards(node[k], p + '/' + k); });
    })(R, '');

    /* ── 규칙의 모든 와일드카드($uid, $itemId … $other) 수집 ── */
    const WILDCARDS = [];
    (function collect(node) {
      if (!node || typeof node !== 'object') return;
      Object.keys(node).forEach((k) => {
        if (k.charAt(0) === '$' && WILDCARDS.indexOf(k) < 0) WILDCARDS.push(k);
        if (k.charAt(0) !== '.') collect(node[k]);
      });
    })(R);

    /* ── 표현식 컴파일 캐시 ── */
    const fnCache = Object.create(null);
    function compileExpr(expr) {
      if (fnCache[expr]) return fnCache[expr];
      fnCache[expr] = compileExpression(expr, WILDCARDS);
      return fnCache[expr];
    }

    /* ── RuleDataSnapshot 모사 ─────────────────────────────────────────────
       실제 RTDB 의미론 (2026-12-26 수정):
         · root    — 시도된 작업 "이전" 상태의 루트.
                     .write/.validate 에서도 before 상태다. (공식 문서: "root — ... as it
                     exists before the attempted operation") → 같은 멀티패스 업데이트의
                     형제 경로 새 값은 root 로 보이지 않는다.
         · data    — 규칙 노드 위치의 작업 이전 데이터.
         · newData — 작업이 허용될 경우의 데이터(기존 + 새 데이터 병합).
                     멀티패스 업데이트에서는 같은 업데이트의 다른 경로 변경도 포함한다.
         · parent() — 부모 위치의 스냅샷. 루트에서 parent() 는 실패(표현식 오류 → 거부).
                     같은 업데이트의 형제 경로를 보려면 newData.parent()... 를 써야 한다
                     ("newRoot" 는 없다 — Bolt 도 newData.parent() 로 컴파일한다).
       예전 엔진은 멀티패스 업데이트의 두 번째 경로를 이미 바뀐 root 로 평가해, 실제
       RTDB 에서는 PERMISSION_DENIED 가 되는 `root.child('noteShares')...` 미러 검증을
       통과시키는 거짓 통과를 냈다. */
    function segsOf(path) {
      return normalizePath(path).split('/').filter(Boolean);
    }
    function dataAtSegs(tree, segs) {
      let cur = tree;
      for (let i = 0; i < segs.length; i++) {
        if (cur === null || cur === undefined || typeof cur !== 'object') return null;
        const next = cur[segs[i]];
        if (next === undefined) return null;
        cur = next;
      }
      return (cur === undefined) ? null : cur;
    }
    function makeSnap(tree, segs) {
      const v = dataAtSegs(tree, segs);
      return {
        val() { return v; },
        exists() { return v !== null && v !== undefined; },
        child(p) { return makeSnap(tree, segs.concat(segsOf(p))); },
        parent() {
          if (!segs.length) throw new Error('RTDB rules: parent() of the root fails');
          return makeSnap(tree, segs.slice(0, -1));
        },
        hasChild(k) { const s = dataAtSegs(tree, segs.concat(segsOf(k))); return s !== null && s !== undefined; },
        hasChildren(keys) {
          if (v === null || typeof v !== 'object') return false;
          if (!Array.isArray(keys)) return Object.keys(v).length > 0;
          return keys.every(function (k) { return v[k] !== undefined && v[k] !== null; });
        },
        isNumber() { return typeof v === 'number' && isFinite(v); },
        isString() { return typeof v === 'string'; },
        isBoolean() { return typeof v === 'boolean'; },
        getPriority() { return null; },
      };
      /* NOTE: intentionally NO numChildren / keys / size / matches / beginsWith / endsWith / contains
         on the snapshot — those are not RuleDataSnapshot methods in the official RTDB Rules API. */
    }
    /* 규칙 노드 위치(pathSegs)의 data/newData 스냅샷 + before-root 스냅샷으로 평가 컨텍스트 구성 */
    function evalCtx(auth, preTree, postTree, pathSegs, now, vars) {
      return Object.assign({}, vars || {}, {
        auth: auth === undefined ? null : auth,
        root: makeSnap(preTree, []),
        data: makeSnap(preTree, pathSegs),
        newData: makeSnap(postTree, pathSegs),
        now: now === undefined ? Date.now() : now,
      });
    }

    function evalExpr(expr, ctx) {
      if (expr === true) return true;
      if (expr === false) return false;
      const fn = compileExpr(expr);
      if (fn.__compileError) return false;
      const vars = {};
      WILDCARDS.forEach(function (w) { vars[w] = ctx[w]; });
      const args = [
        ctx.auth === undefined ? null : ctx.auth,
        ctx.root || makeSnap(null, []),
        ctx.data || makeSnap(null, []),
        ctx.newData || makeSnap(null, []),
        ctx.now === undefined ? Date.now() : ctx.now,
      ];
      for (let i = 0; i < WILDCARDS.length; i++) args.push(vars[WILDCARDS[i]]);
      try { return fn.apply(null, args) === true; } catch (e) { return false; }
    }

    /* ── 경로 → 규칙 노드 체인 (루트부터 요청 경로까지, 와일드카드 변수 누적) ── */
    function resolveRulePath(rulePath) {
      const segs = normalizePath(rulePath).split('/').filter(Boolean);
      const nodes = [{ node: R, vars: {}, prefix: '', depth: 0 }];
      let cur = R;
      let vars = {};
      for (let si = 0; si < segs.length; si++) {
        const seg = segs[si];
        if (!cur || typeof cur !== 'object') break;
        let child = hasOwn(cur, seg) ? cur[seg] : null;
        let viaWild = null;
        if (!child || typeof child !== 'object') {
          viaWild = Object.keys(cur).find(function (k) { return k.charAt(0) === '$' && cur[k] && typeof cur[k] === 'object'; }) || null;
          child = viaWild ? cur[viaWild] : null;
        }
        if (!child || typeof child !== 'object') { cur = null; break; }
        if (viaWild) { vars = Object.assign({}, vars, { [viaWild]: seg }); }
        cur = child;
        nodes.push({ node: cur, vars: Object.assign({}, vars), prefix: segs.slice(0, si + 1).join('/'), depth: si + 1 });
      }
      return nodes;
    }

    /* ── .read: 조상/자기 중 하나라도 허용하면 읽기 가능 (읽기는 before 상태만 존재) ── */
    function canRead(path, ctx) {
      const p = normalizePath(path);
      const nodes = resolveRulePath(p);
      const rootData = ctx.root || {};
      const rootSnap = makeSnap(rootData, []);
      for (let i = 0; i < nodes.length; i++) {
        const n = nodes[i];
        const rv = n.node['.read'];
        if (rv === undefined) continue;
        if (rv === true) return true;
        if (typeof rv === 'string') {
          const nodeSegs = segsOf(n.prefix);
          const c = Object.assign({}, n.vars, {
            auth: ctx.auth === undefined ? null : ctx.auth,
            root: rootSnap,
            data: makeSnap(rootData, nodeSegs),
            newData: makeSnap(rootData, nodeSegs), // .read 에서는 newData 미제공 (같은 before 스냅샷)
            now: ctx.now === undefined ? Date.now() : ctx.now,
          });
          if (evalExpr(rv, c)) return true;
        }
      }
      return false;
    }

    /* ── .validate 트리: 노드 자신 + 쓰여진 하위 트리 전체 ── */
    function validateTree(ruleNode, preTree, postTree, segs, ctx, vars) {
      if (!ruleNode || typeof ruleNode !== 'object') return true;
      const newVal = dataAtSegs(postTree, segs);
      if (newVal === null || newVal === undefined) return true; // 삭제된 노드에는 .validate 미적용
      if (ruleNode['.validate'] !== undefined) {
        const v = ruleNode['.validate'];
        const ok = typeof v === 'boolean' ? v : evalExpr(v, evalCtx(ctx.auth, preTree, postTree, segs, ctx.now, vars));
        if (!ok) return false;
      }
      if (newVal !== null && typeof newVal === 'object' && !Array.isArray(newVal)) {
        const keys = Object.keys(newVal);
        for (let i = 0; i < keys.length; i++) {
          const k = keys[i];
          // hasOwnProperty guard: a data key like "__proto__" must never resolve to Object.prototype on the rule node
          let child = hasOwn(ruleNode, k) ? ruleNode[k] : null;
          let wildKey = null;
          if (!child || typeof child !== 'object') {
            wildKey = Object.keys(ruleNode).find(function (rk) { return rk.charAt(0) === '$' && ruleNode[rk] && typeof ruleNode[rk] === 'object'; }) || null;
            child = wildKey ? ruleNode[wildKey] : null;
          }
          if (!child || typeof child !== 'object') continue; // 규칙 없는 필드 (보통 부모 $other 가 차단)
          const childVars = wildKey ? Object.assign({}, vars, { [wildKey]: k }) : vars;
          if (!validateTree(child, preTree, postTree, segs.concat(k), ctx, childVars)) return false;
        }
      }
      return true;
    }

    /* ── 쓰기 평가: value 는 TIMESTAMP 치환 완료 값, null 이면 삭제 ──
       RTDB 처럼 null / undefined / 빈 객체 {} 를 재귀적으로 제거한 뒤 newData 를 만든다.
       ctx.postRoot 가 있으면 멀티패스 업데이트: 모든 경로가 같은 before-root 와
       같은 after-트리(postRoot)로 평가된다 (실제 RTDB 의 원자적 멀티패스 업데이트). */
    function checkWrite(path, value, ctx) {
      const p = normalizePath(path);
      const segs = segsOf(p);
      const preRoot = ctx.root || {};
      const cleanValue = stripEmptyObjects(value === undefined ? null : value);
      const postRoot = (ctx.postRoot !== undefined && ctx.postRoot !== null) ? ctx.postRoot : setAtPath(preRoot, p, cleanValue);
      const now = ctx.now;
      const nodes = resolveRulePath(p);

      /* 1) .write 허가: 조상/자기 중 하나라도 true (병합된 newData 로 평가) */
      let granted = false;
      for (let i = 0; i < nodes.length; i++) {
        const n = nodes[i];
        const wv = n.node['.write'];
        if (wv === undefined) continue;
        if (wv === true) { granted = true; continue; }
        if (typeof wv === 'string') {
          const c = evalCtx(ctx.auth, preRoot, postRoot, segsOf(n.prefix), now, n.vars);
          if (evalExpr(wv, c)) granted = true;
        }
      }
      if (!granted) return { allowed: false, code: 'WRITE', path: p };

      const leaf = nodes[nodes.length - 1];
      if (!leaf) return { allowed: false, code: 'WRITE', path: p };

      /* 2) 조상 .validate (쓰기 경로 위쪽 노드, 쓰기 후 병합 newData) */
      for (let i = 0; i < nodes.length - 1; i++) {
        const n = nodes[i];
        if (n.node['.validate'] === undefined) continue;
        const nSegs = segsOf(n.prefix);
        const aNew = dataAtSegs(postRoot, nSegs);
        if (aNew === null || aNew === undefined) continue;
        const v = n.node['.validate'];
        const ok = typeof v === 'boolean' ? v : evalExpr(v, evalCtx(ctx.auth, preRoot, postRoot, nSegs, now, n.vars));
        if (!ok) return { allowed: false, code: 'VALIDATE_ANCESTOR', path: n.prefix || '/' };
      }

      /* 3) 쓰여진 노드 + 하위 트리 .validate */
      if (cleanValue !== null) {
        if (!validateTree(leaf.node, preRoot, postRoot, segs, ctx, leaf.vars)) {
          return { allowed: false, code: 'VALIDATE', path: p };
        }
      }
      return { allowed: true };
    }

    return {
      canRead: canRead,
      checkWrite: checkWrite,
      resolveRulePath: resolveRulePath,
      dataAt: dataAt,
      setAtPath: setAtPath,
      wildcards: WILDCARDS.slice(),
    };
  }

  return {
    createEngine: createEngine,
    compileExpression: compileExpression,
    parseRuleExpr: parseRuleExpr,
    dataAt: dataAt,
    setAtPath: setAtPath,
    stripEmptyObjects: stripEmptyObjects,
    normalizePath: normalizePath,
    clone: clone,
  };
});

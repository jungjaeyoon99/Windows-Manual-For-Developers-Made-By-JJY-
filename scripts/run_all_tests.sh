#!/usr/bin/env bash
# Windows Manual For Developers — full local verification (no live Firebase access)
# Rules files live OUTSIDE this repo (default: ../../downloads/, override with WM_RULES_DIR).
set -e
cd "$(dirname "$0")/.."
export PATH="/workspace/tools/node-v20.18.0-linux-x64/bin:$PATH"
RULES_DIR="${WM_RULES_DIR:-/workspace/downloads}"

echo "== 1/4 node --check =="
for f in js/*.js scripts/*.js; do node --check "$f"; done
echo "   syntax OK"

echo "== 2/4 rules grammar + role simulation =="
node scripts/check_rules.js --rtdb "$RULES_DIR/winmanual-database.rules.json" --firestore "$RULES_DIR/winmanual-firestore.rules" | tail -16

echo "== 3/4 repo hygiene: zero rules files tracked =="
if git ls-files | grep -E '(^|/)(database\.rules\.json|firestore\.rules)$|\.rules$|^rules/' ; then
  echo "ERROR: rules file tracked in repo!"; exit 1
fi
echo "   no rules files in git index"

echo "== 4/4 Playwright E2E (local 127.0.0.1 mock) =="
python3 scripts/ui_smoke.py --rules-dir "$RULES_DIR" --json-out /workspace/scratch/winmanual_ui_smoke_final.json | tail -28

echo "== ALL DONE =="

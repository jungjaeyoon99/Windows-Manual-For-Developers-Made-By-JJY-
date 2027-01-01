#!/usr/bin/env bash
# Windows Manual For Developers — full local verification (no live Firebase access)
# Cloud Firestore ONLY. Rules file lives OUTSIDE this repo (default: /workspace/downloads,
# override with WM_RULES_DIR).
set -e
cd "$(dirname "$0")/.."
export PATH="/workspace/tools/node-v20.18.0-linux-x64/bin:$PATH"
RULES_DIR="${WM_RULES_DIR:-/workspace/downloads}"

echo "== 1/4 node --check =="
for f in js/*.js scripts/*.js; do node --check "$f"; done
echo "   syntax OK"

echo "== 2/4 Firestore rules grammar + role simulation =="
node scripts/check_rules.js --firestore "$RULES_DIR/winmanual-firestore.rules" | tail -16

echo "== 3/4 repo hygiene: zero rules files + zero RTDB code =="
if git ls-files | grep -E '(^|/)(database\.rules\.json|firestore\.rules|firestore\.indexes\.json|firebase\.json)$|\.rules$|^rules/' ; then
  echo "ERROR: rules file tracked in repo!"; exit 1
fi
if git ls-files | grep -E 'rule_engine\.js$' | grep -v firestore_rule_engine ; then
  echo "ERROR: legacy RTDB rule engine tracked!"; exit 1
fi
if git grep -n -I -E 'firebase-database|firebase\.database\(|databaseURL|firebasedatabase|firebaseio|userStates|firestoreRoles' -- . ':!scripts/check_rules.js' ':!scripts/ui_smoke.py' ':!scripts/mock_firebase.js' ':!scripts/run_all_tests.sh' ; then
  echo "ERROR: Realtime Database reference found in repo!"; exit 1
fi
echo "   no rules files, no RTDB code in git index"

echo "== 4/4 Playwright E2E (local 127.0.0.1 mock, Firestore rules enforced) =="
python3 scripts/ui_smoke.py --rules-dir "$RULES_DIR" --json-out /workspace/scratch/winmanual_ui_smoke_final.json | tail -30

echo "== ALL DONE =="

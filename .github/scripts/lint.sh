#!/bin/bash
# There are old lint errors. This stops new ones: the number may only go down. Lower .github/lint-limit when it does.
set -uo pipefail
npx eslint . -f json -o /tmp/lint.json
[ -s /tmp/lint.json ] || { echo "eslint did not run"; exit 1; }
errors=$(jq '[.[].errorCount] | add' /tmp/lint.json) limit=$(cat .github/lint-limit)
jq -r '[.[].messages[] | select(.severity == 2) | .ruleId // "syntax"] | group_by(.) | map("\(length)  \(.[0])") | .[]' /tmp/lint.json | sort -rn
echo "$errors lint errors, $limit allowed"
[ "$errors" -le "$limit" ]

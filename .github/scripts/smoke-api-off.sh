#!/usr/bin/env bash
# Post-deploy check for the demonstration build (environment separation, CONTROLS PIPE-10): its server API must be off. GET
# /api/system/ready must answer 503 "The server is not configured.", which a demonstration build gives whatever variables its runtime has
# (front-end/src/server/env.ts productionBuild). Any other answer fails the deploy: 200 means the demo runs a working API on a database,
# 401/403 means deployment protection blocked the check (set the demo project's bypass secret), anything else needs a look.
# usage: smoke-api-off.sh <base-url>     optional env: VERCEL_AUTOMATION_BYPASS_SECRET (for protected previews)
set -euo pipefail
base="${1:?base url required}"
if ! [[ $base =~ ^https://[A-Za-z0-9.-]+$ ]]; then
  if [[ ${SMOKE_ALLOW_LOCALHOST:-} == 1 && $base =~ ^http://localhost:[0-9]+$ ]]; then :; else
    echo "refusing to test non-https or malformed URL: $base" >&2; exit 2; fi
fi
hdr=()
[[ -n ${VERCEL_AUTOMATION_BYPASS_SECRET:-} ]] && hdr=(-H "x-vercel-protection-bypass: ${VERCEL_AUTOMATION_BYPASS_SECRET}")
body=$(curl -sS --max-time 30 --retry 3 --retry-delay 5 -w '\n%{http_code}' "${hdr[@]}" "$base/api/system/ready") || { echo "FAIL /api/system/ready unreachable"; exit 1; }
code=${body##*$'\n'}; json=${body%$'\n'*}
if [[ $code == 503 && $json == *'The server is not configured.'* ]]; then echo "ok   /api/system/ready -> 503 not configured (demo API off)"; exit 0; fi
case $code in
  200) echo "FAIL /api/system/ready -> 200: the demonstration build runs a working server API. Stop sharing this deployment and check the build mode." ;;
  401|403) echo "FAIL /api/system/ready -> $code: deployment protection blocked the check; set VERCEL_DEMO_AUTOMATION_BYPASS_SECRET." ;;
  *) echo "FAIL /api/system/ready -> $code, expected 503 not configured." ;;
esac
exit 1

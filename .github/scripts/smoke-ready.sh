#!/usr/bin/env bash
# Post-deploy readiness check for the production app: GET /api/system/ready must answer 200 {"ready":true}, which the server gives only
# when its database is reachable and at the schema version the code needs (front-end/src/server/db.ts SCHEMA_VERSION). A migration not
# applied before the deploy makes it answer 503, and this check fails the deploy.
# usage: smoke-ready.sh <base-url>     optional env: VERCEL_AUTOMATION_BYPASS_SECRET (for protected previews)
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
if [[ $code == 200 && $json =~ \"ready\"[[:space:]]*:[[:space:]]*true ]]; then echo "ok   /api/system/ready -> 200 ready"; exit 0; fi
echo "FAIL /api/system/ready -> $code. 503 usually means a migration was not applied (see the CHANGELOG deploy notes); 401/403 means deployment protection blocks the check."
exit 1

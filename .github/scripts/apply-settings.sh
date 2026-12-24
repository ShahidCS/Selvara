#!/usr/bin/env bash
# Applies the repository settings that the pipeline depends on, through the GitHub API (gh CLI).
# It needs a token with repository ADMIN rights, so it is run by a human, never by CI.
#
#   .github/scripts/apply-settings.sh                 dry run: prints every API call, changes nothing
#   .github/scripts/apply-settings.sh --apply         applies the settings
#
# Environment:  REPO=owner/name (default ShahidCS/Selvara)   PROD_REVIEWER_ID=<numeric GitHub user id> (default 23242010)
#               WAIT_MINUTES=<production wait timer, default 10>
# Idempotent: rulesets are matched by name and updated, environments are PUT. Review the dry run first.
set -euo pipefail
cd "$(dirname "$0")/../.."
REPO=${REPO:-ShahidCS/Selvara}
PROD_REVIEWER_ID=${PROD_REVIEWER_ID:-23242010}
WAIT_MINUTES=${WAIT_MINUTES:-10}
APPLY=0; [[ ${1:-} == --apply ]] && APPLY=1
command -v gh >/dev/null || { echo "gh CLI is required" >&2; exit 1; }

api() { # method path [json-body]
  local method=$1 path=$2 body=${3:-}
  if [[ $APPLY == 1 ]]; then
    if [[ -n $body ]]; then printf '%s' "$body" | gh api -X "$method" "$path" --input - >/dev/null && echo "applied  $method $path"
    else gh api -X "$method" "$path" >/dev/null && echo "applied  $method $path"; fi
  else
    echo "dry-run  $method $path"
    if [[ -n $body ]]; then echo "$body" | head -c 400 | sed 's/^/           /'; echo; fi
  fi
}

# Same as api, but a refusal is reported and skipped instead of stopping the script (features the plan may not include).
SKIPPED=()
api_optional() { api "$@" || { echo "skipped  $1 $2 (not available for this repository or plan)"; SKIPPED+=("$1 $2"); }; }

echo "== Repository: $REPO  mode: $([[ $APPLY == 1 ]] && echo APPLY || echo DRY-RUN)"

echo; echo "== 1. Merge policy and security features"
api PATCH "repos/$REPO" '{"allow_squash_merge":true,"allow_merge_commit":false,"allow_rebase_merge":false,"delete_branch_on_merge":true,"allow_auto_merge":false}'
# Secret scanning on a PRIVATE repository needs GitHub Advanced Security, so it is optional (Gitleaks covers it in CI).
api_optional PATCH "repos/$REPO" '{"security_and_analysis":{"secret_scanning":{"status":"enabled"},"secret_scanning_push_protection":{"status":"enabled"}}}'
api PUT "repos/$REPO/vulnerability-alerts"
api PUT "repos/$REPO/automated-security-fixes"

echo; echo "== 2. Actions: read-only default token, only allow-listed actions, SHA pinning required"
api PUT "repos/$REPO/actions/permissions/workflow" '{"default_workflow_permissions":"read","can_approve_pull_request_reviews":false}'
api PUT "repos/$REPO/actions/permissions" '{"enabled":true,"allowed_actions":"selected","sha_pinning_required":true}'
api PUT "repos/$REPO/actions/permissions/selected-actions" '{"github_owned_allowed":true,"verified_allowed":false,"patterns_allowed":["aquasecurity/trivy-action@*","aquasecurity/setup-trivy@*","gitleaks/gitleaks-action@*","zaproxy/action-baseline@*","google/osv-scanner-action/*@*","anchore/sbom-action@*","sigstore/cosign-installer@*"]}'

echo; echo "== 3. Environments"
# Required reviewers, wait timers and deployment-branch rules on environments need a paid plan for a PRIVATE repository.
# If GitHub refuses, the environment is created WITHOUT them (it still scopes secrets and variables) and the gap is reported.
env_with_fallback() { # name full-body
  local name=$1 body=$2
  api PUT "repos/$REPO/environments/$name" "$body" && return 0
  echo "refused  protection rules for environment $name (plan); creating it without them"
  SKIPPED+=("environment $name: required reviewers / wait timer / branch rules (docs/security/EXCEPTIONS.md EX-08)")
  api PUT "repos/$REPO/environments/$name"
  return 1
}
if env_with_fallback staging '{"wait_timer":0,"prevent_self_review":false,"reviewers":[],"deployment_branch_policy":{"protected_branches":false,"custom_branch_policies":true}}'; then
  api_optional POST "repos/$REPO/environments/staging/deployment-branch-policies" '{"name":"main","type":"branch"}'
fi
if env_with_fallback production "{\"wait_timer\":$WAIT_MINUTES,\"prevent_self_review\":false,\"reviewers\":[{\"type\":\"User\",\"id\":$PROD_REVIEWER_ID}],\"deployment_branch_policy\":{\"protected_branches\":false,\"custom_branch_policies\":true}}"; then
  api_optional POST "repos/$REPO/environments/production/deployment-branch-policies" '{"name":"v*.*.*","type":"tag"}'
fi

echo; echo "== 4. Rulesets (main review and protection, release tags)"
# Rulesets on a PRIVATE repository also need a paid plan. If refused, the branch is NOT protected: this is reported loudly below.
# Each pair splits one target in two: the first ruleset holds only the rule that admins may bypass (EX-01), the second
# holds everything else and has no bypass. The first is applied first, and the second only if it succeeded: the second
# no longer contains the bypassable rule, so applying it alone would drop the approval or tag-creation rule.
# Never put the same rule type in both files of a pair: GitHub combines them, and the one without a bypass wins.
ruleset() { # file; returns 1 if GitHub refused it
  local f=$1 name id=""
  name=$(sed -n 's/^  "name": *"\(.*\)",\{0,1\}$/\1/p' "$f" | head -1)   # no node/jq needed
  [[ -n $name ]] || { echo "cannot read ruleset name from $f" >&2; exit 1; }
  if [[ $APPLY == 1 ]]; then id=$(gh api "repos/$REPO/rulesets" --jq ".[] | select(.name==\"$name\") | .id" 2>/dev/null || true); fi
  if [[ -n $id ]]; then api PUT "repos/$REPO/rulesets/$id" "$(cat "$f")"; else api POST "repos/$REPO/rulesets" "$(cat "$f")"; fi && return 0
  echo "refused  ruleset $name"; SKIPPED+=("ruleset $name ($f)"); return 1
}
ruleset_pair() { # bypassable-file unbypassable-file
  if ruleset "$1"; then ruleset "$2" || true
  else echo "skipped  $2: it is only applied after $1"; SKIPPED+=("ruleset $2 (left as it was)"); fi
}
ruleset_pair .github/rulesets/main-review.json .github/rulesets/main.json
ruleset_pair .github/rulesets/release-tags-create.json .github/rulesets/release-tags.json

if ((${#SKIPPED[@]})); then
  echo; echo "!! NOT APPLIED (${#SKIPPED[@]}): these controls are missing until your plan supports them or the repository becomes public:"
  printf '   - %s\n' "${SKIPPED[@]}"
  echo "   See docs/security/EXCEPTIONS.md (EX-07, EX-08) for the compensating controls."
fi

cat <<'EOT'

== Manual steps this script cannot do (secrets must never pass through scripts or chat)
  1. Settings > Environments > staging / production > add secret VERCEL_TOKEN (a separate scoped token per environment)
     and variables VERCEL_ORG_ID, VERCEL_PROJECT_ID. Optional: secret VERCEL_AUTOMATION_BYPASS_SECRET, variable STAGING_ALIAS.
  2. In Vercel: set the project Root Directory to front-end, and confirm Git auto-deploy is off (front-end/vercel.json also disables it).
  3. Advanced Security features (code scanning, dependency review, secret scanning) are optional: this repository runs without them (docs/security/EXCEPTIONS.md EX-07). If the PATCH above reports them as unavailable, that is expected.
  4. Commit signing: every contributor needs a verified signing key (see docs/security/PIPELINE.md, "Commit signing").
EOT

# Exceptions register

Every place where the pipeline or the product deliberately falls short of the stricter standard, why, what limits the
risk, who owns it and when it expires. An exception without an owner and a review date does not belong here.
Review the whole register at least quarterly and whenever a "Review when" trigger occurs.

| ID | Exception | Owner | Expires / review |
|---|---|---|---|
| EX-01 | Sole-maintainer review and approval | @ShahidCS | 2027-03-24, or when a second maintainer joins, whichever is first |
| EX-02 | LGPL-3.0 `@img/sharp-*` binaries in the lockfile | @ShahidCS | 2027-05-09 |
| EX-03 | CC-BY-4.0 `caniuse-lite` data | @ShahidCS | 2027-05-09 |
| EX-04 | Known advisories in the pinned Vercel CLI and its native binary (restated 2026-12-22) | @ShahidCS | 2027-01-21 (the two Criticals in the binary), 2027-02-09 (the 62 Highs), and each CLI release |
| EX-05 | CSP `script-src 'unsafe-inline'` | @ShahidCS | **Closed 2026-11-25** (webpack build, `script-src 'self'`) |
| EX-06 | Public Sigstore signing disabled | @ShahidCS | Repository visibility decision |
| EX-07 | No GitHub Advanced Security (private repository, current plan) | @ShahidCS | If the repository moves to an organisation with Advanced Security, or becomes public |
| EX-08 | No environment approval gate and no rulesets (private repository, free plan) | @ShahidCS | **Closed 2026-11-26** (public repository; rulesets active; production approval proven by v0.3.3). Reopens if the repository goes private on the free plan |
| EX-09 | No build-provenance or SBOM attestations (user-owned private repository) | @ShahidCS | If the repository becomes public or moves to an organisation whose plan supports attestations |
| EX-10 | Zlib licence of `pako` (a `pdf-lib` dependency) | @ShahidCS | 2027-06-18, or when legal confirms Zlib for the allow list |
| EX-11 | Scheduler runs once a day, not hourly (Vercel Hobby plan) | @ShahidCS | 2027-03-22, or when Vercel moves to a paid plan |

## EX-01 Sole-maintainer review and approval

**What.** The repository has one maintainer. The branch ruleset requires an approving review from a code owner other
than the last pusher, which one person cannot satisfy. The repository admin role is therefore a bypass actor for two
rules only, each in a ruleset of its own: the pull request rule, which holds the approving review (`main-review`, through
a pull request only), and the creation of release tags (`release-tags-create`). The `production` environment has the same person as its only reviewer, with
self-review allowed and a ten-minute wait timer.

**Why this is an exception.** It fails a strict segregation-of-duties test (the author can approve their own change and
their own production release). It is accepted because there is nobody else to approve, not because the control is
unimportant.

**End date and acceptance.** The exception ends on 2027-03-24 (proposed 2026-12-24) unless it is renewed. The residual
risk is to be accepted by someone other than the maintainer; that acceptance is pending. Renewal needs a new acceptance.

**Compensating controls.**
- Every change goes through a pull request; direct pushes to `main` are blocked.
- All ten required status checks must pass and be up to date, with no bypass (`main-protection`): typecheck, unit tests, build, audit, Playwright, CodeQL,
  secret scan, dependency review, licences, tooling audit, Trivy, ZAP.
- Commits must be signed. No force pushes, no deletion, linear history.
- Production deploys need the environment gate, run only from a signed, verified, annotated release tag on `main`,
  and produce an SBOM and a checksum for the exact bytes deployed (provenance attestation: see EX-09).
- Release tags cannot be moved or deleted, with no bypass (`release-tags`).
- GitHub records each bypass in the repository's rule history. The ten-minute timer gives a window to cancel.
- Someone other than the maintainer reviews the bypasses monthly, first by 2027-01-15, and keeps the export as evidence.
  The history API goes back one month at most, so a missed month cannot be recovered from it:
  `gh api "repos/ShahidCS/Selvara/rulesets/rule-suites?time_period=month&rule_suite_result=bypass&per_page=100"`
  (add `&page=2` and so on until a page is empty).

**What this does not prevent.** A repository admin can still edit or disable a ruleset. The monthly review therefore also
checks that the live rulesets match `.github/rulesets/` and that each one is active.

**Correction 2026-12-24.** From 2026-11-25 until the split rulesets were applied on 2026-12-24, the admin bypass covered
every rule in `main-protection`, the required checks included, and let an admin move or delete a release tag. Earlier text here said that the checks were
always enforced and that the bypass was limited to pull requests in both rulesets; neither was accurate. It also named an
audit-log filter that GitHub documents for organisations, and this repository belongs to a personal account.
**Status: applied by the owner on 2026-12-24 (20:21 UTC)** and read back through the API the same day: all four rulesets
are active and match `.github/rulesets/`, and only `main-review` and `release-tags-create` have a bypass actor. The first
version also had a pull request rule in `main-protection`, which cancelled the review bypass; it was removed the same day
(#321). The review bypass therefore also covers resolving review conversations; squash-only merging is a repository
setting as well. The two checks that need a real merge and a real release are tracked in
[PIPELINE.md](PIPELINE.md#checking-the-rulesets-after-applying-them).

**Exit criteria.** When a second maintainer exists: add them to `.github/CODEOWNERS`; add them as a production
reviewer; set `prevent_self_review` to `true` in `.github/scripts/apply-settings.sh`; remove the bypass actor from
`.github/rulesets/main-review.json`, and decide who may create release tags (`release-tags-create.json`); re-run `apply-settings.sh --apply`.
**For regulated customers:** require two production approvers before onboarding them; this exception must not be relied
on in an audit of a bank or critical-infrastructure deployment.

## EX-02 LGPL-3.0 `@img/sharp-*`

**What.** Next.js lists the sharp image library's prebuilt libvips binaries as optional dependencies. They are LGPL-3.0
and the policy otherwise denies LGPL.

**Evidence they are not distributed.** The product does not use `next/image`. The CI step
`check-shipped-artifact.mjs` fails the build if the shipped output (`.next/static`, `.next/server`, `.vercel/output`)
contains sharp or libvips files or references, any `node_modules` directory or native addons (`.node`). Since v0.1.5 the
output also holds one server function, the authentication API (`api/[...path].func`). The check allows only that
reviewed function and applies the same rules to every file its bundle points to (`filePathMap`, which Vercel uploads
with it), refuses secret files (`.env`, `.env.*` except `.env.example`) and requires every bundled package to be MIT,
Apache-2.0, BSD, ISC or 0BSD. Any other function fails the build until it is reviewed. On 2026-11-09 the Vercel build
output was inspected: static files only. On 2026-11-16 the function bundle was inspected: 256 files from next, react,
react-dom, styled-jsx, client-only, `@swc/helpers`, tslib, iceberg-js and `@supabase/*` (MIT, Apache-2.0, 0BSD), with
no native addons, no sharp or libvips and no secrets. On 2026-11-18 (v0.1.7) it was inspected again after adding the Postgres driver: 374 files, adding `pg` and its helpers
(pg-pool, pg-protocol, pg-types, pg-connection-string, pg-int8, pg-cloudflare, pgpass, postgres-array, postgres-bytea, postgres-date,
postgres-interval, split2, xtend; MIT or ISC), still no native addons (the optional `pg-native` is not installed).

**What still needs doing (owner action).** Nothing while the check passes (sharp is not in the function bundle). **Before** you ever (a) ship a
server or container image that includes sharp or all of `node_modules`, (b) enable `next/image` optimisation, or (c) hand the built artefact to a
customer for self-hosting, get legal sign-off: LGPL-3.0 then requires licence text, source offer and the ability for
the user to replace the library. The simplest remedy is to remove the optional binaries (`npm install --omit=optional`
or `overrides`), which the exception's check makes easy to verify.

## EX-03 CC-BY-4.0 `caniuse-lite`

**What.** Browser-support data under Creative Commons Attribution. Attribution is the only obligation.

**Done.** Attribution is in `THIRD_PARTY_NOTICES.md` (generated and checked in CI so it cannot go stale). The data is
build-time only and is not in the shipped output (same check as EX-02). If the product ever ships a "licences" page,
link `THIRD_PARTY_NOTICES.md` from it.

## EX-04 Known advisories in the Vercel CLI tree

> **Restated 2026-12-22** (see the last entry of this section and [EX-04-REVIEW-2027-01.md](EX-04-REVIEW-2027-01.md)). On Linux the
> code that runs is the CLI's native binary, not the npm tree that the paragraphs below and `npm audit` describe. Read
> them with that correction.

**What.** The pinned Vercel CLI exact-pins vulnerable transitive packages. After targeted same-major overrides,
no Critical remain and 7 High remain (listed in `.github/vercel-cli/audit-baseline.json`), in `undici`, `zod` and
`@fastify/busboy`; each needs a different major version. The three `minimatch` advisories were cleared on 2026-11-29
by an owner-approved same-major override (see below). The `picomatch` advisory GHSA-fc5q-39xc-vjpf (added 2026-11-18 for 30 days) is no longer
reported by `npm audit` and was removed from the baseline on 2026-11-29.

**Why acceptable.** The CLI runs on an ephemeral runner, only on our own build output, never serves traffic and never
handles user input. The remaining issues are mostly denial of service and path handling in build tooling.

**Controls.** Isolated lockfile install, `--ignore-scripts`; the deploy token reaches only the single deploy step, not
the build or third-party actions; the required check "Deploy tooling audit" fails on any High or Critical that is not
in the baseline or whose baseline entry has expired, so a **new** advisory blocks merges; Dependabot and the weekly
scheduled scan keep watching.

**Exit.** Update the CLI when Vercel releases a version without these pins (remove baseline entries as they clear), or
replace the CLI with a direct call to Vercel's REST deployment API (a small script with no dependency tree). The REST
route has not been built or tested; it is an option if the baseline keeps growing.

**Re-assessed 2026-11-24 (owner agreed to keep EX-04).**
- *CLI upgrade.* The newest CLI (66.6.0) and the newest past the 7-day cooldown (65.17.0) report the same 11 High
  findings as 65.12.1: Vercel's builders still pin `undici` 5.28.4, `zod` 3.22.4 and `@fastify/busboy` 2.x. An upgrade
  clears nothing, so the CLI stays on 65.12.1.
- *Replacing the CLI.* The deploy step alone is not enough, because most findings sit in what `vercel build` installs.
  The only CLI-free build found is the Vercel adapter for Next.js. Vercel's own builder enables it only behind an
  opt-in flag, and the standalone package is a beta. Its output differs from `vercel build`: two extra server functions
  (`404`, `_error`), and a different routing table and API function layout. The shipped-artefact check rejects it.
  Security headers were kept, since they come from `next.config.js`. Whether the public REST API supports prebuilt
  output could not be confirmed. Swapping a supported tool for an experimental build and an unverified client was
  judged riskier than the accepted, unreachable findings.
- *Revisit* when the adapter is stable, or when Dependabot offers a CLI release that drops these pins. The baseline
  entries are due for review on 2027-02-09.

**Baseline cleanup 2026-11-29.** The `picomatch` entry was removed because `npm audit` no longer reports it (the
"Deploy tooling audit" check lists it under "No longer reported"; reproduced locally against the lockfile). The reason on the three `minimatch` entries was
corrected: it said no same-major fix exists, but 10.2.3 and later fix all three, and `glob` in the same tree already
uses 10.2.6. The vulnerable copy is 10.1.1, pinned by `@vercel/python-analysis`, which the CLI loads only to check
whether a file is a Python entrypoint. No review date changed.

**minimatch override 2026-11-29 (owner approved).** `.github/vercel-cli/package.json` overrides `minimatch` under
`@vercel/python-analysis` to 10.2.6, with its `brace-expansion` at 5.0.12: both versions were already in the tree
(used by `glob`), so nothing new is installed, and npm's newer `brace-expansion` 5.1.0 (published 2026-11-23, inside
the 7-day cooldown) is not taken. The lockfile changes only in the `minimatch` subtree. Verified locally: `npm ci`
from the lockfile, the CLI starts, the credential-free `vercel build` used by the deploy action completes for this
project, and the shipped-artefact check passes. `npm audit` no longer reports the three High advisories, so their
entries were removed. A moderate `minimatch` advisory (GHSA-g3hv-75wg-m249) needs 11.x and remains; the gate tracks
High and Critical only.

**Re-assessed 2026-12-06 (owner approved; [ShahidCS/Selvara#243](https://github.com/ShahidCS/Selvara/pull/243)).**
- *Reasons.* Each of the seven accepted High advisories in `.github/vercel-cli/audit-baseline.json` now carries its
  own reason instead of one shared text, and says why it is not reachable from the deploy steps (`vercel pull`,
  `build`, `deploy --prebuilt` and `alias set`).
- *GHSA-2M5V-PCH6-74HX (undici)* is a certificate-validation bypass, not a denial of service: undici's `Agent` drops a
  function-valued `tls` option such as a custom `checkServerIdentity`. The CLI passes no such option, so Node's
  default certificate and hostname checks apply to every request that carries the Vercel token. Because a wrong
  judgement here would expose the token, its review date is brought forward to **2027-01-09**.
- *The other six* (four in undici, one in zod, one in `@fastify/busboy`) stay accepted to 2027-02-09.
- *CLI upgrade.* The newest CLI then (68.6.0, 2026-12-03) still pins undici 5.29.0, with 5.28.4 in its Node builder.
  The CLI's HTTP client bundles its own copy of undici 5, so an npm override would silence the audit without changing
  the code that runs. No override was added.
- *Checked again 2026-12-14.* `npm audit` against the lockfile on `main` reports exactly these seven High advisories,
  none Critical, and no `picomatch` advisory.

**Restated 2026-12-22 (owner approved; review of GHSA-2M5V-PCH6-74HX due 2027-01-09, [EX-04-REVIEW-2027-01.md](EX-04-REVIEW-2027-01.md)).**
- *What runs.* Since the 65.x line the `vercel` package is a launcher. On Linux, macOS and Windows it always runs a
  prebuilt native binary (`@vercel/vc-native-linux-x64` on the runners, 182 MB, Node.js bundled, sha256
  `e6755d5e8724bc9d6aafa241491d6736938f030c4fbb56db5a2631c43f1e18da` for 65.12.1), and the opt-out no longer
  applies. A full `vercel build` traced with `strace` opened only the launcher and a few small configuration packages
  from `.github/vercel-cli/node_modules`; none of the audited libraries.
- *Correction.* The earlier entries of this section assume that the npm tree runs. It does not. `npm audit`, the
  "Deploy tooling audit" check and the overrides in `.github/vercel-cli/package.json` (including the tar 8.0.4
  override approved 2026-12-02) describe and change a tree that `vercel build` and `vercel deploy` do not load. The
  binary carries its own copies, among them tar 7.5.22 and 7.5.11, undici 5.23.0, 5.29.0 and 6.26.0, path-to-regexp
  2.2.1, minimatch 3.0.4, cross-spawn 6.0.5, js-yaml 3.13.1, ajv 6.12.3, smol-toml 1.5.2 and @fastify/busboy 2.1.1,
  which no npm tool here can see or change. The overrides stay in place (they are harmless and keep the gate's
  signal on the npm tree), but they are not a control over the running code.
- *GHSA-2M5V-PCH6-74HX* re-verified in the binary: `checkServerIdentity` appears only in Node.js's own `tls` and `https`
  code; no Vercel call site passes a custom one. Not reachable. No CLI release fixes it (69.7.0, 2026-12-21, still
  bundles undici 5 and 6 below the patched releases). **Renewed to 2027-02-09**, with the other six.
- *Token path.* `vercel build` runs with no secret in its environment. The token is used only by `vercel deploy
  --prebuilt`; the alias is set through Vercel's REST API with `curl`. (Earlier entries list `vercel pull` and
  `alias set`, which the deploy action no longer runs.)
- *Provenance.* The binary is pinned by SHA-512 in the lockfile but has no npm provenance attestation, so its build
  cannot be traced to a source commit.
- *Residual risk.* Technical: **Low** (no secret during the build; the token meets only Vercel's API, under Node's
  default TLS checks; the bundled flaws are mostly denial of service and parsing of our own build output).
  Assurance: **Moderate** until the gate covers the binary, then Low.
- *Open actions,* due by the 2027-02-09 review: (1) a CI check that reads the package versions embedded in the binary
  and checks them against OSV, so the gate covers what runs (changes `.github/workflows/security.yml`, protected,
  separate approval); (2) a spike on uploading `.vercel/output` through Vercel's REST API, to take the CLI out of the
  step that holds the token; (3) confirm the deploy tokens are team-scoped, expire and are rotated; (4) send Vercel the
  due-diligence questions in the review document; (5) reasoned entries for the tar 7.5.x advisories inside the binary.
- *Approval.* Approved by the exception owner, who is also the sole approver under EX-01. To be confirmed by an
  independent reviewer when one is appointed.

**Binary scan added 2026-12-22 (open action 1, report only).** The "Deploy tooling audit" job now also runs
`.github/scripts/scan-cli-binary.mjs`, which reads the npm packages compiled into the CLI's native binary (pnpm store
paths and embedded package manifests), checks them against the npm registry's advisories (the source `npm audit`
uses) and applies `audit-baseline.json` through `check-tooling-audit.mjs`. The scan fails closed (unreadable binary,
fewer than 50 package versions found, registry unreachable). Its findings are **report only** (job summary and
warnings) until the owner reviews them; then `TOOLING_AUDIT_REPORT_ONLY` is removed from the step and they block.
- *First result (65.12.1, 2026-12-22):* 421 package versions; 64 High or Critical advisory ids, of which 7 are already
  in the baseline and 57 are new: tar 7.5.11 (25), undici 5.23.0 (7 more), brace-expansion 1.1.15 (5), cross-spawn
  6.0.5 (4), minimatch 3.x (4), follow-redirects 1.16.0 (3), js-yaml 3.13.1 (3), tar-fs 1.16.x (3), path-to-regexp
  6.1.0, smol-toml 1.5.2 and ws 8.21.0 (1 each).
- *Two are Critical,* which the policy never accepts: GHSA-ghv9-86vm-4v8m (cross-spawn, command injection on
  **Windows** only; the runners are Linux) and GHSA-23hp-3jrh-7fpw (tar, denial of service from unlimited input; tar
  handles only our own build output). Making the scan blocking needs either an owner decision on how a Critical in the
  binary that is not reachable is treated, or the CLI out of the token path (open action 2).
- *Limit:* a library compiled in without a package path or manifest is not seen.

**Binary advisories accepted and scan made blocking 2026-12-22 (owner approved; [EX-04-BINARY-REVIEW-2026-12.md](EX-04-BINARY-REVIEW-2026-12.md)).**
- *Critical policy changed.* A Critical in the deploy tooling is still never accepted in the npm tree. A Critical found
  in the CLI's native binary may be accepted only with a reasoned entry marked `"critical": true` and
  `"scope": "cli-binary"`, an approval record, and a review date at most 30 days after its assessment.
  `check-tooling-audit.mjs` enforces each condition and fails otherwise (tested: 31 days, no approval, no flag, expired,
  and a Critical in the npm tree are all refused).
- *57 entries added* (scope `cli-binary`), each with the reason for its library: tar (25), undici (7), brace-expansion
  (5), cross-spawn (4), minimatch (4), follow-redirects (3), js-yaml (3), tar-fs (3), path-to-regexp, smol-toml and ws
  (1 each). Ratings: not reachable for tar, tar-fs, follow-redirects, smol-toml, ws and undici 7.27.2; Low for undici
  6.26.0 (the CLI's HTTP client, denial of service only), cross-spawn (Windows-only injection; one ReDoS on our own
  commands), minimatch, brace-expansion, js-yaml and path-to-regexp (build-time denial of service on this repository's
  reviewed files).
- *Two Criticals accepted to 2027-01-21:* GHSA-ghv9-86vm-4v8m (cross-spawn, Windows only) and GHSA-23hp-3jrh-7fpw (tar,
  denial of service, not reached). Approved by the owner as sole approver under EX-01; independent confirmation pending.
- *The binary scan now blocks* like the npm audit step: a new High, a Critical outside the exception, or an expired
  entry fails the "Deploy tooling audit" check.
- *Evidence limit:* reachability rests on call sites in the binary and dependency declarations; `vercel deploy` was not
  traced (it needs the token).

**Option B (open action 2) ready to test 2026-12-22 (owner approved: staging only, behind a variable).**
- *What.* `.github/scripts/vercel-rest-deploy.mjs` uploads the attested build through Vercel's REST API (no new
  dependency: Node's built-in `fetch`). With `VERCEL_REST_UPLOAD=true` (repository variable) the Staging live job
  uses it, so no Vercel CLI runs in the step that holds the token; the Staging demo job keeps the CLI in the same run,
  for comparison. The deploy action refuses `rest` for production.
- *How it was checked (no real token).* `vercel deploy --prebuilt` was pointed at a local mock API with a synthetic
  token and its requests recorded; the REST upload sends the same 646 files with the same hashes, sizes and modes, and
  the same settings (region `fra1`, crons, project settings). It leaves out what Vercel does not need to serve the
  site: the commit author's name and email address, the commit message, the branch, and an AI-agent identifier,
  which the CLI sends with every deploy. It refuses symlinks, paths outside the archive, missing files and any API
  host but `api.vercel.com`.
- *Finding: the CLI deploy is not fully the attested archive.* The API function references 548 files (about 11 MB:
  Next.js server code and its `node_modules`) through `filePathMap`. The CLI uploads them from the runner's working
  copy at deploy time; the attested archive holds only `.vercel/output`. They are built in the same job from the
  same commit, so the practical risk is low, but the provenance does not cover the server-side code. In `rest` mode
  the archive holds every uploaded file, the deploy extracts it into an empty directory, and uploads only from
  there, so the attestation covers what is deployed.
- *Exit test.* Enable the variable for one staging deploy; pass if the live job deploys, the alias, header smoke test
  and readiness check pass, and the owner signs in. Then decide whether production moves to `rest` (a separate
  change to `release.yml` and the action, with its own approval), after which the CLI runs only in the build step,
  with no secret.

**Option B tested on staging 2026-12-22: passed (open action 2 done).**
- *Evidence.* Deploy staging run 51138328980 (commit f88eb5a, all 14 jobs passed). Staging live uploaded through the
  REST API: 646 files in the attested archive, of which Vercel asked for 21 (the rest it already held), deployment
  READY, staging alias set, security-header smoke test passed, `/api/system/ready` answered 200 ready. Staging demo
  deployed with the CLI in the same run and passed its checks. The owner signed in to the live staging deployment
  and confirmed it works.
- *Production change prepared (owner decision pending).* All deploys, production included, upload through the REST
  API by default, so the Vercel CLI no longer runs in any step that holds a token; it runs only in the build step,
  with no secret. For production the uploader also waits until Vercel has assigned the production domains and fails
  on an alias error (tested against the mock API). The CLI upload remains only as a break-glass fallback: the
  repository variable `VERCEL_UPLOAD_CLI=true`, which every run that uses it flags as a warning; its use is to be
  recorded here with the reason.
- *Effect on EX-04 once production is on REST.* The token no longer meets the CLI's native binary or its 64
  baselined advisories. Those advisories then affect only the build step, which has no secret, so their impact is
  limited to the integrity of the build output, which the shipped-artifact check, the attestation and the smoke tests
  cover. The residual risk for the token becomes the uploader script (about 170 reviewed lines, Node's built-in
  `fetch`) and Node itself. The baseline and the blocking binary scan stay in place for the build step.
- *2026-12-30.* `npm audit` reported two more High advisories for `tar` 8.0.4 (GHSA-q6pp-gp3x-fc7h, GHSA-qxp6-2fh7-hvwj).
  The owner approved the override `tar` 8.1.12, which clears both. They start at `tar` 8.0.0, so they do not cover the
  `tar` 7 copies inside the native binary; no baseline entry was added.
- *2026-12-31.* Five more High advisories were listed: four for `ws` (GHSA-rx28-c24h-x234, GHSA-w7p6-25gg-jppr,
  GHSA-8862-65x6-997w, GHSA-25qv-j4h4-x525) and one for `js-yaml` (GHSA-2xrw-5p2q-h55j). In the npm tree the overrides
  `ws` 8.23.4 and `js-yaml` 4.3.3 clear them, within the same major version. The native binary carries its own copies
  (`ws` 8.21.0; `js-yaml` 3.13.1, 4.1.0 and 4.1.1), and so does the newest CLI, 69.12.0, scanned the same day. The owner
  accepted the five for the binary until 2027-02-09, as sole approver under EX-01; independent confirmation pending.
  Ratings: not reachable for `ws`, Low for `js-yaml` ([EX-04-BINARY-REVIEW-2026-12.md](EX-04-BINARY-REVIEW-2026-12.md),
  addition of 2026-12-31). The accepted baseline now holds 69 ids.

## EX-05 CSP `script-src 'unsafe-inline'`

**What.** The Pages Router injects inline bootstrap scripts, so a strict CSP needs per-request nonces, which a fully
static deployment cannot supply. **Controls.** The rest of the CSP is strict (`default-src 'self'`, no `unsafe-eval`,
`frame-ancestors 'none'`, `object-src 'none'`), no user HTML is rendered unescaped, and the smoke test asserts the
header on every deploy. **Exit.** Before production traffic, serve through a runtime with nonce support or hash the
bootstrap scripts.

**Closed 2026-11-25.** Only Turbopack's runtime bootstrap was an inline executable script (`__NEXT_DATA__` is JSON and
never runs). Production builds now use webpack (`next build --webpack`), which emits none, so production `script-src`
is `'self'` alone; no nonce and no dynamic rendering needed, pages stay static. Only the local dev server (Turbopack)
keeps `'unsafe-inline'`. Enforced by e2e `headers.spec.ts` (header check, and a real browser on five pages: the app
starts and no CSP violation is reported; a Turbopack build was confirmed to fail it) and by the deploy smoke test.

## EX-06 Public Sigstore signing disabled

**What.** Keyless cosign signing writes the signer identity and repository name to Sigstore's public transparency log.
For a private repository that discloses its existence, so `COSIGN_ENABLED` is off (owner decision, 2026-11-09).
**Compensating evidence.** GitHub artifact attestations (private to the repository where the plan supports them)
and the SHA-256 checksum. **Exit.** Revisit if the repository becomes public or a customer requires a detached signature.

## EX-07 No GitHub Advanced Security

**What.** On a private repository, GitHub's code scanning, dependency review and the Security tab need Advanced Security,
which this plan does not include (owner decision 2026-11-09: stay private, work without it). Three checks were
reworked so they read the scanners' own output instead:

| Check | Normal (Advanced Security) | Here |
|---|---|---|
| CodeQL | Uploads to the Security tab; ruleset blocks High alerts | Same analysis, results written to SARIF; `check-sarif.mjs` fails the job on any High or Critical (CodeQL security-severity 7.0 or higher); SARIF kept 30 days as an artefact |
| Dependency review | Diffs the pull request against the dependency graph | `npm audit` of the runtime lockfile, High and above block; copyleft licences are blocked by the licence policy |
| OSV scan | Uploads to the Security tab | Report kept 30 days as an artefact; informational |

**What is lost.** The Security tab and alert history; automatic alert dismissal and triage; the diff view of newly
introduced vulnerable dependencies (the audit now reports the whole tree rather than only what a pull request adds);
the ruleset's code-scanning rule (replaced by CodeQL being a required status check); GitHub's native secret
scanning of the repository and push protection, which are also Advanced Security features for private repositories
(Gitleaks over the full history remains).

**Compensating controls.** CodeQL, `npm audit`, Trivy, Gitleaks and ZAP all still block on High and Critical, in CI,
before merge and again before every deployment. Findings can be read in the run summary and artefacts.

**Exit.** Set the repository variable `CODE_SCANNING_ENABLED=true` once Advanced Security is available; CodeQL and OSV then
also upload to the Security tab (no workflow change needed), and the code-scanning rule can be added back to
`.github/rulesets/main.json`.

## EX-08 No environment approval gate and no rulesets on the free plan

**What.** On a private repository on the free plan, GitHub refuses (a) required reviewers, wait timers and
deployment-branch rules on environments (HTTP 422) and (b) repository rulesets, and classic branch protection is
also unavailable. `apply-settings.sh` therefore creates the `staging` and `production` environments **without**
those rules and prints what was not applied. Environments still scope the secrets and variables per environment.

**What is lost.**
- No second look before a production deploy: the pause-and-approve step does not exist.
- `main` is not protected by GitHub: nothing technical stops a direct push, a force push, an unsigned commit or
  a merge without review. The required status checks are not enforced as merge conditions either.
- Release tags (`v*`) are not immutable.

**Compensating controls (still in place).**
- Production deploys run only from a `v*.*.*` tag push, and `verify-tag.sh` fails unless the tag is annotated,
  carries a signature GitHub verifies, points at a commit on `main` and matches `package.json`.
- Both deploy workflows run the full CI and security gates first and cannot deploy if any fails.
- Only the owner has write access (sole maintainer); the Vercel token is scoped per environment, used in one step.
- The checksum, the SBOM and the run log tie every deploy to the commit and the run (signed attestations: see EX-09).
- Working practice until the plan changes: open a pull request for every change, wait for all 11 checks to be green,
  merge with Squash and merge in the web UI, never push to `main` directly, and check the Actions tab before tagging.

**Exit.** GitHub Pro (personal account) or Team (organisation) enables rulesets and environment protection rules on
private repositories (confirm on GitHub's pricing page; Advanced Security from EX-07 is a separate product). Then
re-run `.github/scripts/apply-settings.sh --apply`, which is safe to repeat. Making the repository public also enables
all of them. **Do not onboard regulated customers on this configuration**: it cannot show an auditor enforced
branch protection or a production approval.

**Status 2026-11-25.** The repository is now public, so the exit condition is met. Applied by the owner the same day
and read back through the API: `main-protection` and `release-tags` are active (with `staging-protection`, three
rulesets). The owner also set a required reviewer and a `v*.*.*` tag rule on the `production` environment; that is
confirmed when the next release pauses for approval. Close this exception (and its row in the table) after that
release. The compensating controls above stay in place regardless.

**Closed 2026-11-26.** The v0.3.3 release run (Actions run 45761745136) verified the signed tag, ran the full CI and
security gates, then **paused at the `production` environment until the owner approved it**, and only then deployed and
published the GitHub Release. With the three rulesets already active, every "What is lost" item above is now enforced:
the production approval step, protection of `main` (no direct or force push, signed commits, squash-only pull requests
with the required checks) and immutable `v*` tags. The approver is the same person who authored the release (sole
maintainer); that stays under EX-01.
**Planned change:** the owner will make the repository private again once the back end is ready. On the free plan that
turns the rulesets and the production approval off again, so this exception reopens; buy GitHub Pro first (or Team for
an organisation) to keep them. EX-09 (attestations) stays as it is for the same reason (owner decision 2026-11-25).

## EX-09 No build-provenance or SBOM attestations

**What.** GitHub's artifact attestations (build provenance and SBOM) are refused for user-owned private repositories:
"Feature not available for user-owned private repositories. To enable this feature, please make this repository
public." (first seen in Deploy staging run 4, 2026-11-09). The repository variable `ATTESTATIONS_ENABLED=false` turns
the two attestation steps off, so the pipeline runs without them.

**What is lost.** A signed statement, verifiable by a third party with `gh attestation verify`, that a given archive was
built by this repository's workflow from a given commit. Without it, a recipient must trust the run log and the checksum.

**Compensating controls (still in place).**
- The archive is deterministic (sorted, zero-timestamp); its SHA-256 is computed at build, recorded, and verified again
  immediately before the deploy step extracts and deploys exactly those bytes.
- A CycloneDX SBOM, the checksum and the archive are kept as a run artifact for 90 days, named by commit or tag.
- The build runs with no secrets; the Vercel token is read only by the credential check (boolean) and the deploy step.
- Production releases come only from a signed, annotated tag on `main` that `verify-tag.sh` checks.

**Exit.** Make the repository public, or move it to an organisation on a plan that supports attestations, then delete the
variable `ATTESTATIONS_ENABLED` (the steps default to on). Run `gh attestation verify` on the next release to confirm.
**Do not describe releases as having verifiable provenance to customers while this exception is open.**

## EX-10 Zlib licence of `pako`

**What.** `pdf-lib` (owner-approved 2026-12-18 for stamping protected downloads on the server, role journeys review
13.6) depends on `pako`, licensed MIT AND Zlib. Zlib is not on the allow list, so `check-licenses.mjs` fails without
this exception. `pako` is also bundled in the server function Vercel deploys, so `check-shipped-artifact.mjs` checks it
there: since 2026-12-22 it reads the same exceptions file (`.github/license-policy.json`), so this one exception, with
its review date, covers both checks. Before that, the shipped-files check had no way to honour it and every staging
deploy after #285 failed on `pako`.

**Why acceptable.** Zlib is permissive and OSI-approved, with no copyleft: the conditions are not to misrepresent the
origin of the software and to keep the notice in altered source. `pako` is used unmodified, and its notice is in
`THIRD_PARTY_NOTICES.md` (generated and checked in CI). The exception names this package only; the allow list is unchanged.

**Exit.** Legal confirms Zlib for the allow list (then move it there and delete the exception), or by the review date.

## EX-11 Scheduler runs once a day, not hourly

**What.** The scheduler (`/api/cron/tick`, LOG-14) is designed to run every hour. The Vercel account is on the Hobby
plan, which allows only daily cron jobs and refuses any deploy whose `vercel.json` asks for more: every staging deploy
from 2026-12-22 04:33 UTC failed on it. Owner decision 2026-12-22: the tick runs once a day, `7 4 * * *`, until the
plan is upgraded. The daily jobs are unchanged: they run in the 04:00 UTC tick (`DAILY_HOUR_UTC`), and Hobby fires a
daily job within its scheduled hour.

**What is weaker.** The four hourly jobs run once a day:
- Job 21, approval reminders: the reminders at half and nine tenths of a request's window come at the daily run
  instead. A request with a 24-hour window (MFA reset) may get one reminder or none before it expires.
- Job 33, platform decision reminders (SOD_MATRIX section 10): the same. A decision with a 24-hour window may get one
  reminder or none. The notice and the email when the request is made do not wait for the tick.
- Job 4, evidence request reminders: up to a day later than designed.
- Job 35, incident deadlines (SOD_MATRIX sections 29 and 41): the reminders of a notice and of a report without triage can come up to a day late
  when nobody opens Incidents or My Work; opening either gives them at once. A deadline shorter than a day may pass before the
  first reminder. The Notification rules page says so. The emails about a report and about a decision that is needed do not wait for the tick.

**What is not weaker.** No approval rule depends on the tick. A request past its expiry is refused when someone tries
to decide it, and the modules' sweeps record the expiry whenever their lists are read (SOD_MATRIX principle 7).
Evidence requests bring their status up to date when they are opened. The daily retention purge is unaffected.

**Watched.** `GET /api/system/jobs` answers 503 when the daily jobs last completed 26 hours ago or more, or a job failed (BP-011, LOG-14). Moving
to an hourly schedule does not change that: the last run with the daily jobs is kept separately.

**Guard.** `tests/unit/scheduler.test.ts` reads `vercel.json` and fails if the tick is scheduled daily in any hour
other than `DAILY_HOUR_UTC`, which would silently stop every daily job.

**Exit.** Upgrade Vercel to a paid plan, set the tick back to `7 * * * *` (owner approval: `vercel.json` is protected)
and close this exception. Review by 2027-03-22. Before a customer relies on approval reminders (regulated customers in
particular), the plan must be upgraded.

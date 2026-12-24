# Open actions tracker: deploy pipeline and EX-04

Open actions carried over from the working session of 2026-12-22 and 2026-12-23 (deploy pipeline, exception EX-04 and the approvals fix). This file replaces the handover note that was kept on the working branch `claude/awesome-davinci-ykz36c` and removed from pull request #307.

Update the Status column as each action moves, and close an action with the date and the evidence (pull request, run or document). Exceptions themselves are recorded in [EXCEPTIONS.md](EXCEPTIONS.md); this file tracks only the work that follows from them.

Status values: Open, In progress, Blocked, Done.

## Actions

| # | Action | Who | Due | Status |
|---|---|---|---|---|
| 1 | **Watch the first production release on the REST upload.** If it fails: set `VERCEL_UPLOAD_CLI=true` and re-run, or use Vercel instant rollback; record a break-glass use under EX-04. | Owner | Next release tag | Open |
| 2 | **Delete the repository variable `VERCEL_REST_UPLOAD`**; nothing reads it now. | Owner | Any time | Open |
| 3 | **Token review: run the dashboard checks in section 5** of `EX-04-TOKEN-REVIEW-2026-12.md` (a draft in pull request #307). Is `VERCEL_PROJECT_ID` the same for staging and production? What are each token's scope and expiry? Are production secrets marked Sensitive? Is 2FA enforced? Then finalise the ratings. | Owner, then Claude | Before 2027-02-09 | Open |
| 4 | **Send the 14 due-diligence questions to Vercel** (section 6 of the token review). Questions without an answer stay open as supplier risk. | Owner | Send by mid-January 2027; answers by 2027-02-09 | Open |
| 5 | **Separate Vercel projects for production, staging live and demo**, each with its own project-scoped token (expiry of 90 days or less). Needs approval: `deploy-staging.yml`, `release.yml` variables. | Owner decision, then Claude | Before 2027-02-09 | Open |
| 6 | **Demo Vercel project (PIPE-10).** Create the project; set `VERCEL_DEMO_PROJECT_ID` (staging environment variable) and `VERCEL_DEMO_AUTOMATION_BYPASS_SECRET` (staging environment secret), as in [PIPELINE.md](PIPELINE.md) step 2a. Then approve the change to `deploy-staging.yml` and merge pull request #307. | Owner | Part of action 5 | In progress: pull request #307 is open as a draft (2026-12-23); the Vercel project, the variable and the secret are not confirmed |
| 7 | **Reassess the two Critical binary exceptions**: GHSA-ghv9-86vm-4v8m (cross-spawn) and GHSA-23hp-3jrh-7fpw (tar). The "Deploy tooling audit" check fails after this date until they are reassessed. | Owner | **2027-01-21** | Open |
| 8 | **EX-04 review**: the 62 High baseline entries, actions 3 and 4, and each Vercel CLI release. | Owner | 2027-02-09 | Open |
| 9 | **Monthly bypass review** under EX-01: every use of the admin bypass in the period, taken from the rule history export described in [EXCEPTIONS.md](EXCEPTIONS.md) (EX-01), not from a hand-kept list. Keep the export as evidence; the history goes back one month at most. Also confirm that the live rulesets match `.github/rulesets/`. | Reviewer other than the maintainer (to be named); the owner provides the export | **2027-01-15**, then monthly | Open: no reviewer named yet |
| 10 | **Independent confirmation** of the sole approvals given under EX-01: SEL-TYP-001, the EX-04 restatement, the binary baseline and its two Critical exceptions, and the REST upload. | Independent reviewer, when appointed | When appointed | Blocked: no independent reviewer appointed |
| 11 | **EX-11** (scheduler daily on Vercel Hobby): review, or upgrade the plan. | Owner | 2027-03-22 | Open |

## Dates in order

| Date | Action |
|---|---|
| Next release tag | 1 |
| Mid-January 2027 | 4 (send the questions) |
| 2027-01-15 | 9 (first review), then monthly |
| 2027-01-21 | 7 |
| 2027-02-09 | 3, 4 (answers), 5, 6, 8 |
| 2027-03-22 | 11 |
| No date | 2, 10 |

## Completed work these actions follow from

| PR | Change |
|---|---|
| #293 | Code guard: the demonstration build never runs the server API (PIPE-10) |
| #295 | EX-04 restated (CLI native binary); GHSA-2M5V renewed to 2027-02-09 |
| #297 | Scan of the packages compiled into the CLI binary (report only at first) |
| #298 | 57 reviewed binary advisories accepted; binary scan blocking; Critical exception (binary only, 30 days, approval recorded) |
| #299 | REST upload, no CLI with the token; tested on staging |
| #302 | REST upload is the default for every deploy, production included; CLI upload only as break-glass (`VERCEL_UPLOAD_CLI=true`) |
| #305 | Approvals: the clock is read once, fixing a 1 ms longer window and an intermittent test failure |

Evidence is kept in `EX-04-REVIEW-2027-01.md`, `EX-04-BINARY-REVIEW-2026-12.md` and EX-04 in `EXCEPTIONS.md`. The mock-API captures and local audit outputs of that session were not kept; their results are written up in those documents.

# Open actions tracker

Open actions carried over from the working session of 2026-12-22 and 2026-12-23 (deploy pipeline, exception EX-04 and the approvals fix). This file replaces the handover note that was kept on the working branch `claude/awesome-davinci-ykz36c` and removed from pull request #307. Since v0.7.0 it also holds the actions left open by the assurance follow-ups (BP-022, BP-030, BP-031, BP-033), the choice still waiting in [DECISIONS.md](../architecture/DECISIONS.md) and one decision about the audit chain (actions 12 to 17).

Update the Status column as each action moves, and close an action with the date and the evidence (pull request, run or document). A due date is one already recorded in this repository; otherwise it reads "To be set", for the owner to fill in. Exceptions themselves are recorded in [EXCEPTIONS.md](EXCEPTIONS.md); this file tracks only the work that follows from them.

Status values: Open, In progress, Blocked, Done.

## Actions

| # | Action | Who | Due | Status |
|---|---|---|---|---|
| 1 | **Watch the first production release on the REST upload.** If it fails: set `VERCEL_UPLOAD_CLI=true` and re-run, or use Vercel instant rollback; record a break-glass use under EX-04. **To close it:** the REST upload has been the default since pull request #302, which v0.5.0 and v0.6.0 contain. The owner confirms from the deploy log of one of those release runs, or of v0.7.0, that the REST upload was used and the deploy succeeded, then records the date and the link to the run here. **Evidence for v0.7.0 (2026-12-27):** the deploy step of [run 52062153208](https://github.com/ShahidCS/Selvara/actions/runs/52062153208) uploaded over REST and succeeded. | Owner | Now: the evidence is there | Open: waits for the owner's confirmation |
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
| 12 | **Selvara's own legal text (BP-022).** Supply the reviewed privacy notice and terms for the pages people outside a company see. Their links stay hidden until then; a company can already link its own privacy notice. Closed by: the published text, its legal review and the links showing. | Owner, with legal and privacy review | To be set | Open |
| 13 | **Breached-password check at the sign-in provider (BP-030, GAP-075).** Switch it on as described in [SUPABASE.md](../guides/SUPABASE.md) section 6, on staging first, and test the message. Closed by: the date it was switched on, recorded in the release notes, and GAP-075 marked fixed. | Owner | Before go-live (GAP-075) | Open |
| 14 | **Deployment access for production and staging (BP-031).** Complete the planned separation and review who and what can deploy to each, at a set interval. Carried out through actions 3 and 5. Closed by: both actions done, and the interval and the first review recorded. | Owner | 2027-02-09 for actions 3 and 5; the interval: to be set | Open |
| 15 | **Hosting plan (BP-033).** Choose the hosting plan for commercial use. It also decides whether the scheduler can run every hour (action 11, EX-11). Closed by: the decision and, if the plan changes, the new schedule. | Owner | 2027-03-22 (with action 11) | Open |
| 16 | **Choice P7 in DECISIONS.md:** after a daily run was cut short, whether the monitor stays `failed` until the next daily run even when a later run has caught up. In force as built until decided. Closed by: the decision recorded in DECISIONS.md. | Owner | To be set | Open |
| 17 | **Decide how to treat an audit chain whose entry cannot be restored.** The daily check reports such a chain until then ([SUPABASE.md](../guides/SUPABASE.md) 4l). Closed by: the decision recorded in DECISIONS.md, after compliance review. | Owner | To be set | Open |
| 18 | **One-off review with release v0.7.2.** (a) Vendors raised to Critical on an earlier version: check that their gate approval is the one a Critical vendor needs, or raise a reassessment. (b) Emergency policy changes approved on an earlier version: compare `decidedHash` in the `policy.exception.approved` audit entry with `publishedHash` of that version in the policy's record (`ws_records`), and settle any that differ. Closed by: the date and the result of both checks, for each company in use. | Owner | To be set, after v0.7.2 is live | Open |

## Dates in order

| Date | Action |
|---|---|
| Now | 1 (confirm the evidence) |
| Mid-January 2027 | 4 (send the questions) |
| 2027-01-15 | 9 (first review), then monthly |
| 2027-01-21 | 7 |
| 2027-02-09 | 3, 4 (answers), 5, 6, 8, 14 |
| 2027-03-22 | 11, 15 |
| Before go-live | 13 |
| No date | 2, 10 |
| To be set by the owner | 12, 14 (the review interval), 16, 17 |

## Completed work actions 1 to 11 follow from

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

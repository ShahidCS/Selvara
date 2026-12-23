# Open actions: handover of 2026-12-23

The state at the end of the working session of 2026-12-22 and 2026-12-23: deploy pipeline, EX-04 and the approvals fix. This note lives on the working branch `claude/awesome-davinci-ykz36c` and is not merged; fold the open items into the risk register or tracker, then delete it.

## Done in this session (all on `main`, merged under EX-01)

| PR | Change |
|---|---|
| #293 | Code guard: the demonstration build never runs the server API (PIPE-10) |
| #295 | EX-04 restated (CLI native binary); GHSA-2M5V renewed to 2027-02-09 |
| #297 | Scan of the packages compiled into the CLI binary (report only at first) |
| #298 | 57 reviewed binary advisories accepted; binary scan blocking; Critical exception (binary only, 30 days, approval recorded) |
| #299 | REST upload, no CLI with the token; tested on staging (run 51138328980, owner sign-in confirmed) |
| #302 | REST upload is the default for every deploy, production included; CLI upload only as break-glass (`VERCEL_UPLOAD_CLI=true`) |
| #305 | Approvals: the clock is read once, fixing a 1 ms longer window and an intermittent test failure |

## Open, with owner and date

| # | Action | Who | Due |
|---|---|---|---|
| 1 | **Watch the first production release on the REST upload.** If it fails: set `VERCEL_UPLOAD_CLI=true` and re-run, or use Vercel instant rollback; record a break-glass use under EX-04. | Owner | Next release tag |
| 2 | **Delete the repository variable `VERCEL_REST_UPLOAD`**; nothing reads it now. | Owner | Any time |
| 3 | **Token review: run the dashboard checks in section 5** of `EX-04-TOKEN-REVIEW-2026-12.md`. Is `VERCEL_PROJECT_ID` the same for staging and production? What are each token's scope and expiry? Are production secrets marked Sensitive? Is 2FA enforced? Then finalise the ratings and open a PR for the review. | Owner, then Claude | Before 2027-02-09 |
| 4 | **Send the 14 due-diligence questions to Vercel** (section 6 of the token review). Questions without an answer stay open as supplier risk. | Owner | Send by mid-January; answers by 2027-02-09 |
| 5 | **Separate Vercel projects for production, staging live and demo**, each with its own project-scoped token (expiry of 90 days or less). This closes T1 (staging token can reach production). Needs approval: `deploy-staging.yml`, `release.yml` variables. | Owner decision, then Claude | Before 2027-02-09 |
| 6 | **Demo Vercel project (PIPE-10).** Create the project; set `VERCEL_DEMO_PROJECT_ID` (staging environment variable) and `VERCEL_DEMO_AUTOMATION_BYPASS_SECRET` (staging environment secret). The two commits are ready on this branch: demo project, and the 503 check that the demo's API is off. Then open the PR. | Owner, then Claude | Part of action 5 |
| 7 | **Reassess the two Critical binary exceptions**: GHSA-ghv9-86vm-4v8m (cross-spawn) and GHSA-23hp-3jrh-7fpw (tar). The "Deploy tooling audit" check fails after this date until they are reassessed. | Owner | **2027-01-21** |
| 8 | **EX-04 review**: the 62 High baseline entries, open actions 3 and 4, and each Vercel CLI release. | Owner | 2027-02-09 |
| 9 | **Monthly bypass review**: admin-bypass merges #290, #292, #293, #295, #297, #298, #299, #302, #305. Also check #294, #296, #300, #301 (merged by the owner) and #304 (another session). | Owner | Next monthly review |
| 10 | **Independent confirmation** of the sole approvals given under EX-01: SEL-TYP-001, the EX-04 restatement, the binary baseline and its two Critical exceptions, and the REST upload. | Independent reviewer, when appointed | When appointed |
| 11 | **EX-11** (scheduler daily on Vercel Hobby): review, or upgrade the plan. | Owner | 2027-03-22 |

## State to know

- **Staging:** another session has since moved it to `4094045`, and its own check-in is following that deploy. Every deploy, staging and production, now uploads through the REST API.
- **Working branch `claude/awesome-davinci-ykz36c`:** holds the two demo-project commits, the token review draft and this note. None of these are merged.
- **Evidence kept in the repository:**
  - `EX-04-REVIEW-2027-01.md`;
  - `EX-04-BINARY-REVIEW-2026-12.md`;
  - `EX-04-TOKEN-REVIEW-2026-12.md`;
  - EX-04 in `EXCEPTIONS.md`.

  The mock-API captures and local audit outputs were in the session's scratch space and are not kept. Their results are written up in those documents.

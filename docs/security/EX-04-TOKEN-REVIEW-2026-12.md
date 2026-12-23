# EX-04 review: Vercel deploy tokens and supplier due diligence

**Status: draft for the exception owner, 2026-12-23.** It covers EX-04 open actions 3 (token scoping, expiry and rotation) and 4 (due-diligence questions to Vercel), due by the 2027-02-09 review. It contains no token values and no account data; the facts about the tokens in use have to be read by the owner from the Vercel dashboard (section 5).

## 1. Summary

- Since 2026-12-22 the deploy token is used only by `.github/scripts/vercel-rest-deploy.mjs` (and the staging alias call). It no longer passes through the Vercel CLI. The token itself is now the main remaining exposure in the deploy path.
- Vercel now offers **project-scoped tokens**, which reach one project only and cannot create other tokens. Our pipeline guide still asks for team-scoped tokens. Moving to project-scoped tokens is a clear, low-cost improvement.
- **The key decision.** A project scope separates staging from production only if they are **different Vercel projects**. If both deploy into one project, which is likely given how the pipeline was set up, a leaked staging token can still:
  - create a production deployment;
  - change the project's settings;
  - read any production environment variable that is not marked Sensitive.

  Those variables include the production database credentials. The demo build is already moving to its own project (PIPE-10). Production should do the same.
- I found no Vercel option that limits a token to preview deployments, or to deploying only. Section 6 asks Vercel about this.

## 2. What the token is used for today

These are the only calls, all to `api.vercel.com`, made in the single deploy step of the `staging` or `production` GitHub environment:

| Call | Purpose |
|---|---|
| `GET /v9/projects/{id}` | Read the project name; check the id |
| `POST /v13/deployments?prebuilt=1` | Create the deployment from the attested file list |
| `POST /v2/files` | Upload the files Vercel does not already hold |
| `GET /v13/deployments/{id}` | Wait until READY; for production, until its domains are assigned |
| `POST /v2/deployments/{id}/aliases` | Staging only: point the stable staging hostname at the new deployment |

The least privilege needed is therefore: deploy to one project and alias within it. The token needs no access to environment variables, domains, team settings, billing, members or other projects.

## 3. What Vercel offers

Taken from Vercel's access-token documentation, read on 2026-12-23. These are to be confirmed with Vercel (section 6).

- **Three scopes:**
  - *Full account:* every team the person belongs to.
  - *Team:* every project in one team.
  - *Project:* one project. The token is refused for other projects and for team-level and account-level resources, and it cannot create tokens.
- **Expiry:** chosen when the token is created. Vercel's team checks flag personal tokens that never expire.
- **Ownership:** tokens are personal access tokens and belong to the member who created them. Other members can't edit or delete them.
- **Not offered, as far as the documentation shows:**
  - a limit to preview or production deployments;
  - read-only or deploy-only permissions;
  - a team-owned (non-personal) token for automation;
  - token-free federation from GitHub Actions (OIDC).

## 4. Risk assessment

| # | Risk | Likelihood | Impact | Rating now | Treatment | Residual |
|---|---|---|---|---|---|---|
| T1 | A leaked or misused **staging** token deploys to production, or reads production secrets, because both environments share one Vercel project. | Low (GitHub environment secrets, token in one step, no CLI) | High (production data, integrity of the live service) | **Medium** | Separate Vercel projects for production, staging live and demo; project-scoped token for each; production secrets marked Sensitive in Vercel | Low |
| T2 | The token is broader than needed: team-scoped or full-account. | Likely (the guide asks for team scope) | Medium (every project in the team) | **Medium** | Recreate as project-scoped | Low |
| T3 | The token never expires, or rotation is missed. | Possible | Medium | **Medium** | Expiry of at most 90 days; rotation runbook (`PIPELINE.md`, Operations); a dated reminder; the Vercel "tokens that never expire" check | Low |
| T4 | The tokens belong to one person's account: key-person dependency, and lost or orphaned tokens when that person leaves. | Possible | Medium (deploys stop; offboarding misses the tokens) | **Medium** | Record the owner and expiry in the asset register; offboarding step "revoke and reissue Vercel tokens"; ask Vercel about team-owned tokens | Low to Medium, until Vercel answers |
| T5 | Misuse is not detected: a deploy not made by our pipeline, or a settings change. | Possible | Medium | **Medium** | Monthly review of the Vercel activity log against GitHub runs (every pipeline deploy carries `githubRunId` metadata); ask Vercel about log export | Low to Medium |
| T6 | The REST prebuilt upload (`?prebuilt=1`) is not formally documented, so Vercel could change it. | Possible | Low (deploys fail closed; break-glass CLI upload exists) | **Low** | Ask Vercel to confirm support; `VERCEL_UPLOAD_CLI` break-glass | Low |

The token is stored in GitHub environment secrets and used in one step only. Production deploys need a required reviewer and a wait timer, and come from version tags only. These GitHub-side controls already hold.

## 5. Checks for the owner, in the Vercel dashboard

Do not paste token values anywhere. The Account Tokens page shows these details without the value.

1. **Same project?** Compare `VERCEL_PROJECT_ID` in the GitHub `staging` and `production` environments (Settings > Environments). If they are equal, T1 applies in full.
2. **Each deploy token:** record its name, scope (full account, team or project), expiry date and creation date. A scope wider than one project, or no expiry, confirms T2 or T3.
3. **Production environment variables** in Vercel (Project > Settings > Environment Variables): check that every secret is marked **Sensitive**.
4. **Team security:** check whether two-factor authentication is enforced for the team. Check that Vercel's check for tokens that never expire is clear.
5. **Activity log:** check that it lists deployments and settings changes, and how long it keeps them.

## 6. Questions for Vercel (supplier due diligence)

These replace and extend section 6 of `EX-04-REVIEW-2027-01.md`.

**Tokens and access**
1. Can a token be limited to preview deployments, or to creating deployments only, with no access to environment variables, domains or project settings? If not, is this planned?
2. Are `POST /v2/files` and `POST /v2/deployments/{id}/aliases` allowed for a project-scoped token? Do any of our calls in section 2 need team scope?
3. Is there a team-owned or service token for automation that does not belong to one member? What happens to a member's tokens when they leave the team?
4. Do you support token-free deployment from GitHub Actions through OIDC federation, so that no long-lived token is needed?
5. Can a project-scoped token read the value of an environment variable marked Sensitive, through any API?
6. Are Vercel tokens part of GitHub's secret scanning partner programme, and what happens when a token is reported leaked (automatic revocation, notification)?

**Logging and incident response**

7. Does the activity log record every API call made with a token, including the token's identity? How long is it retained, and can it be exported to a SIEM?
8. What is your contractual notification time for a security incident affecting customer tokens, deployments or environment variables?

**Deploy tooling (carried over from the 2026-12-22 review)**

9. Is a prebuilt deployment through the public REST API (`POST /v13/deployments?prebuilt=1` with `/v2/files` uploads) supported and stable? Will changes to it be announced?
10. Will you publish npm provenance attestations, or another signed build record, for the `@vercel/vc-native-*` binaries?
11. Do you publish an SBOM for each native binary release, listing the bundled npm packages and the Node.js version?
12. How do you notify customers of security fixes in the CLI, and what support window applies to a CLI major version?

**Assurance and data protection**

13. Please share your current SOC 2 Type II report and ISO 27001 certificate, with its scope and Statement of Applicability, and a summary of the latest independent penetration test.
14. Where are uploaded deployment files, build metadata and logs stored? Can they be kept in the EU alongside functions in `fra1`? Please share the DPA and the current list of sub-processors.

## 7. Recommendation and decisions needed

1. **Separate Vercel projects for production, staging live and demo.** The demo project is already prepared (PIPE-10).
   - Each GitHub environment then holds the id of its own project.
   - Production keeps its domains. Staging live moves to a new project, with its own environment variables.
   - This changes `deploy-staging.yml` and the variables table, and needs its own approval. It is the step that closes T1.
2. **Recreate each deploy token as project-scoped**, one per project, with an expiry of at most 90 days.
   - Test the staging token first. Section 2's calls must all succeed, especially the file upload and the alias call (question 2).
   - Then update the pipeline guide, which currently says "team-scoped".
3. **Mark production secrets as Sensitive** in Vercel.
4. **Record ownership** of each token in the asset register, with its expiry, and add "revoke and reissue Vercel tokens" to offboarding.
5. **Send the questions in section 6** to Vercel. If a question has no answer by the 2027-02-09 review, keep it open as a supplier risk.
6. **Review the Vercel activity log monthly**, in the same review as the GitHub bypass log.

**Risk acceptance.** Until steps 1 to 3 are done, T1 is Medium and needs the owner's explicit acceptance. The owner is also the approver here, under EX-01, so an independent reviewer should confirm this when one is appointed.

**Framework mapping (a mapping, not a certification):**

| Framework | Relevant references |
|---|---|
| ISO 27001:2022 | A.5.15 access control; A.5.17 authentication information; A.5.18 access rights; A.8.2 privileged access; A.5.19–A.5.22 supplier relationships; A.8.15 logging; A.8.31 separation of environments |
| SOC 2 | CC6.1, CC6.2, CC6.3 (logical access); CC7.2 (monitoring); CC9.2 (vendor risk) |
| NIST CSF 2.0 | PR.AA (identity and access); GV.SC (supply chain); DE.CM (monitoring) |
| Zero Trust | Least privilege per environment; short-lived credentials |

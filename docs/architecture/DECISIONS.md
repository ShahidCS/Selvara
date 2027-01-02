# Decisions

## Resolved by the owner (implemented; contract in `SOD_MATRIX.md`)
| # | Decision | Implementation |
|---|---|---|
| 1 | Risk acceptance: up to 15 without Board approval; above 15 needs Board approval evidence | `SOD.RISK_BOARD_THRESHOLD = 15`; evidence form (decision ref `BRD-YYYY-NN`, date, body, minutes ref, expiry <= 12 months), verified by a second person; acceptor != owner/editor/submitter; no close with open actions; updating imports need approval. See `checklist/risk.md` |
| 2 | Standard gates for privileged access | Platform super admins have no standing workspace access; every `/admin` mutation needs an elevated session (reason + ticket, 60 min max, audited). See `checklist/elevation.md` |
| 3 | MFA reset and policy edit/approve to standard practice | MFA reset: 3 identity checks, ticket, named second approver, requester can only withdraw, 24 h expiry. Policy: owner-only edit, new version per change, named approver != author, immutable approved versions, emergency changes need retrospective approval. See `checklist/mfa.md`, `checklist/policies.md` |
| 4 | Segregation of duties for banks / critical industries | Four-eyes engine (`lib/approvals.ts`) and per-module rules for risk, policy, evidence, controls, issues, audits, access, people, team, vendors, AI, Trust, questionnaires, assistant, API, reports, billing, rates. See `SOD_MATRIX.md` section 3 |
| 5 | Passwords per OWASP ASVS 2.1 and NIST 800-63B | 12-128 characters, no composition rules, Unicode and spaces allowed, breached/common/contextual password rejection, no rotation or history rules, no SMS/voice MFA. See `checklist/auth.md` |
| 6 | Rewrite git history to remove real names | Done (see SECURITY.md) |

## Paging phase 2 (owner decisions, 2026-12-03)
Lists, counts and exports read a page at a time from the server instead of the first 5,000 records of a kind (CONTROLS DATA-14, DATA-15). The code cites these as "owner decision N of phase 2".
| # | Decision | Implementation |
|---|---|---|
| 1 | Export limit: 25,000 rows and 4 MB per file (under Vercel's 4.5 MB response limit). An export over either is refused with a clear message to narrow the filters, and the refusal is audited; an export is never cut | Phase 2b (`server/ws/exports.ts`) |
| 2 | Page size: 50 by default, 100 at most | `server/ws/store.ts` `PAGE_DEFAULT`, `PAGE_MAX`; `GET /api/ws/query/<dataset>` clamps `limit` to 1 to 100 (`server/ws/query.ts`); the shared table asks for at most 100 (`lib/dataTable.ts` `SERVER_PAGE_MAX`) |
| 3 | KPIs and tab counts are exact counts, using the indexes. A derived bucket (a risk band, "due this week") is computed from fields stored on the record (if needed, stored at save time); counts are never estimated | `server/ws/store.ts` `countMany` (one read of the scope: the total, the view's matches, every tab and KPI); the risk band and current scores (`curBand`, `curL`, `curI`) and the due buckets (`dueIsDay`, `dueDate`) are reviewed registry fields computed from the stored fields in both stores (`server/ws/fields.ts`), as the browser computes them (`lib/riskData.ts`, `lib/rulesWs.ts` `issueDueText`) |
| 4 | Migration 0028 builds its indexes inside the migration (a brief write lock is acceptable); its header gives the `CREATE INDEX CONCURRENTLY` alternative; safe to run twice | `supabase/migrations/0028_ws_paging_indexes.sql`; `tests/db/paging2.test.ts` |
| 5 | Search ignores case only: no `unaccent` extension and no stored search column | `server/ws/fields.ts` `has` (`strpos(lower(...), lower($n))`); the browser's own tables also ignore accents, so "resume" finds "Résumé" there and not on a server list |
| 6 | Public API v1 (phase 4, not now): `limit` and `next` are added in place, 100 by default, 500 at most | Recorded only |
| 7 | Offboarding someone who owns thousands of items (phase 4 or later, not now): bounded per request and continued by a scheduled job, showing its progress | Recorded only |
| 8 | Rollout: the `ws.list.capped` log line stays until phase 3 is finished; in phase 4 a `list` of a large kind becomes an error | Recorded; `ws.list.capped` unchanged |

## After the lane merges (owner decisions, 2026-12-03)
| # | Decision | Implementation |
|---|---|---|
| 1 | The AI Assistant's name masking keeps a cap on the names one check holds, raised with a faster matcher (it held the 2,000 longest names; the rest went unchecked, and 2,000 names took about 70 ms for each value checked) | `src/lib/pii.ts` `NamesMatcher`: every name indexed whole, `NAMES_MAX` 50,000. More refuses the request (`WsTooLarge`) rather than send a name unchecked, as past 20,000 contractors (GAP-109); the refusal is the implementer's choice, for review. `tests/unit/pii-names.test.ts` |
| 2 | The Admin Console reads deferred by the one-connection fix (#206): option B, route by route. Reads before the platform store's transaction, approval requests after it commits, completing an erasure in three steps (its own record first), the approved erasure's and MFA reset's checks before the decision; the in-memory platform store counts as holding a connection, so the unit tests catch a second one | ShahidCS/Selvara#215 (branch `claude/admin-connection-reads`) |
| 3 | The emergency path's retrospective approval or rejection requires the approver to have opened the emergency version first, bound to its content hash, as every other policy decision (WS6) | ShahidCS/Selvara#214 (branch `claude/emergency-read-before-decide`) |
| 4 | Indexes under row level security (open since paging phase 2): migration 0028 stays as it is; a small migration 0029 adds stored generated columns for `status`, `ownerId` and `userId`, indexed, at the start of paging phase 3. The page-time test's headroom is noted (p95 267 ms against its 300 ms limit on a quiet machine, about 330 ms on a busy one; CI runners may come close); the limit is unchanged | Recorded; phase 3. That migration takes the next free number: 0029 went to trusted office networks (Low batch 9c, GAP-064) and 0030 to the daily job's elevation expiry (Low batch 3a follow-up, GAP-086) |
| 5 | The shared Select's dark mode, forced colours and right-to-left (WS8) were checked through the CSS rules only, not by eye: accepted | Recorded |
| 6 | An approved admin-level MFA reset emails the person once the decision has committed, not inside it (a change to option B as first described, which kept every effect in the decision): inside, the email's `email.sent` entry for the company, written on another connection, waited for the company's audit chain lock that the decision holds after its own `mfa.reset.approved` entry, until a time-out | ShahidCS/Selvara#215: `src/server/admin8.ts` `applyGroup8` returns the email as a step run after commit by `admin.ts`, as a company's own member MFA reset already does (`ws/flow.ts`); `connGuard.ts` models the chain lock for the unit tests; `tests/db/connections.test.ts` shows the wait on Postgres |

## Low findings batch 9 (owner decisions, 2026-12-04)
| # | Decision | Implementation |
|---|---|---|
| 1 | GAP-071 (batch 9b): the auditor reads each entry of the shared period as it was written, and that text can name people (a member, an approver, the person acted for). Accepted: names only, never user ids | ShahidCS/Selvara#224, as merged: `src/server/ws/audits.ts` `readLog`; SOD_MATRIX section 3, CONTROLS LOG-11 |
| 2 | GAP-071 (batch 9b): an entry is left out of the auditor's read when its text names another engagement's `AUD-` id. That text match is enough | ShahidCS/Selvara#224, as merged: `src/lib/rulesWs.ts` `namesOtherEngagement` |
| 3 | GAP-064 (batch 9c): from an address a company trusts, a member and a non-member can get different answers at sign-in (the member skips the network block and the challenge step), and the per-person check can take a different time. Both accepted | ShahidCS/Selvara#225, as merged: `src/server/core.ts` `trustedFor`; SOD_MATRIX section 12, CONTROLS AUTH-07 |
| 4 | GAP-072 (batch 9d): the defaults stand. Only Company Admins keep the RoPA register; a version is due for review 12 months after approval, with no reminders; an owner who leaves keeps their name on the activity; offboarding does not move RoPA ownership (the last point is replaced by BP-019, 2026-12-25: offboarding prepares a draft that names the successor, and it needs the usual approval) | ShahidCS/Selvara#226, as merged: `src/lib/ropaRegister.ts` (`ROPA_REVIEW_MONTHS`), `src/server/ws/ropa.ts`; SOD_MATRIX section 21, CONTROLS GOV-08 |
| 5 | GAP-022 (batch 2): an Owner keeps choosing which risk register snapshots are shared with an engagement; downloading one stays with Company Admins among management, and with the engagement's auditor | ShahidCS/Selvara#222, as merged: `src/lib/rulesWs.ts` `SNAPSHOT_READ` |

## Low findings batches 3a to 8 (owner decisions, 2026-12-04 to 2026-12-06)
Recorded after the code merged; each row cites the pull request that carries it. Findings these batches fixed by following the gap report's own recommendation (GAP-006, 018, 023, 024, 044, 049, 054, 065, 081, 086, 087 and the rest) are not repeated here.
| # | Decision | Implementation |
|---|---|---|
| 1 | GAP-056 (batch 3a): vendor portal views and draft saves are audited, with question ids or numbers only, never the answers or comments. Wrong emailed codes are then recorded too (3a follow-up) | ShahidCS/Selvara#229 and ShahidCS/Selvara#231, as merged: `vendor.portal.viewed`, `vendor.portal.draft_saved`, `vendor.portal.code_failed` |
| 2 | The RoPA register (batch 3b) is served read-only and changes only by a reviewed release. It is not made editable in the app, not even with a second approver (answer of 2026-12-05) | ShahidCS/Selvara#230, as merged: `GET /api/admin/audit/ropa` |
| 3 | GAP-076 (batch 4a), "Either one": a passkey or the authenticator code completes the second step for anyone who adds a passkey; the authenticator app stays required as the fallback | ShahidCS/Selvara#232, as merged |
| 4 | GAP-028 and GAP-045 (batch 4b), "Progress + propose": an owner whose role cannot open the module updates what they own from My Work (progress notes; Propose closure on an issue, which someone else decides; Mark done on a treatment action; edit an owned AI system and triage its signals). Everything else stays with the roles that open the module | ShahidCS/Selvara#233, as merged |
| 5 | GAP-031, GAP-033, GAP-034 (batch 5a): Accept only through the acceptance workflow; an acceptance past its date makes the risk Expired; the acceptance names who recorded it and their app role | ShahidCS/Selvara#234, as merged |
| 6 | GAP-047 (batch 6a), "both": an open questionnaire can be cancelled (reason of 10+ characters, kept on record) and can be given another contact | ShahidCS/Selvara#236, as merged |
| 7 | GAP-020 (batch 6b): a Company Admin can name another approver for an Approved policy version, with a reason. The new approver is never the admin making the change, an author, the last editor, the policy owner or the submitter; the approval itself stays as given | ShahidCS/Selvara#237, as merged |
| 8 | GAP-052 (batch 7a): the library answer drawer has Edit; saving a verified answer unpublishes it from the public chatbot until a different admin or owner verifies it again (since BP-039, 2026-12-25, verifying alone never makes an answer public: decision 9 of that day) | ShahidCS/Selvara#238, as merged |
| 9 | GAP-062 (batch 7a): members who subscribe to Trust Center updates get an in-app notice when a document's publication is approved, and can unsubscribe | ShahidCS/Selvara#238, as merged |
| 10 | GAP-092 (batch 7b): the company's email domains are only those a Company Admin asked to verify and a different Company Admin approved (four-eyes `report.domain`, 24 hours, at most 20, never a public mail provider); removing one is immediate, with a reason | ShahidCS/Selvara#239, as merged |
| 11 | GAP-070 (batch 8), approved 2026-12-06: erasing a person redacts the entries they acted in, anywhere, and otherwise only entries that name them as a whole word, in the companies they belonged to (any status) or were invited to and in the platform log. A letter, digit or underscore, or a ".", "+" or "-" joined to one, counts as part of the word | ShahidCS/Selvara#240, as merged: `audit_redact_person` (migration 0031) |
| 12 | GAP-078 (batch 8), 2026-12-06: only an open **admin** invitation, or an open invitation for the same address, blocks Invite first admin (the database function's rule). An open invitation for another role no longer does | ShahidCS/Selvara#245, as merged: migration 0032 (`platform_companies()` counts open admin invitations), the server's request check and the Customers screen |
| 13 | Wrong emailed codes on the public Trust Center are recorded in the audit log, as the vendor portal does (answer of 2026-12-05) | ShahidCS/Selvara#247, as merged |
| 14 | Platform exports need a second step: another elevated super admin approves (answer of 2026-12-05) | ShahidCS/Selvara#247, as merged |

## Open questions answered (owner decisions, 2026-12-06)
The questions that were listed under "Still open". The SoD answers are drafts for qualified compliance review, like the rest of `SOD_MATRIX.md`.
| # | Decision | Implementation |
|---|---|---|
| 1 | Risk appetite stays 11 and the Board threshold stays 15: they are different ideas (the watch level, and the most that can be accepted without Board approval). Rename their labels so they cannot be confused | ShahidCS/Selvara#246, as merged (labels only; `RISK_APPETITE`, `SOD.RISK_BOARD_THRESHOLD` unchanged) |
| 2 | Critical vendor onboarding: how many people it takes is configurable by the Company Admin. The default stays three (the initiator and two other approvers) | ShahidCS/Selvara#260, as merged: 2 to 5 people, default 3, set by a Company Admin under Team & Rules › Vendor rules; lowering it (the initiator counts as the first approver) waits for a second Company Admin and is audited (evening answer 7); a request keeps the number it started with |
| 3 | Ladder semantics: "Risk owner" is an authority level, not the risk's own owner, who can never accept their own risk. The ladder says so | ShahidCS/Selvara#246, as merged (wording) |
| 4 | Board evidence is verified by a Company Admin or company owner, never the risk owner or the person who recorded the evidence | As implemented; recorded |
| 5 | Staged risk imports show the approver a field-level diff: before and after for each updated risk, every value for a new one | ShahidCS/Selvara#248, as merged |
| 6 | Finance: Void has the same dual control as a write-off (a second approver and a reason). A tenant role change made by platform staff needs a second elevated super admin. A new role, **Billing admin**, manages the company's billing | Void and the tenant role change: ShahidCS/Selvara#247, as merged. Billing admin: ShahidCS/Selvara#257, as merged (migration 0033; evening answer 3 and the readings of 2026-12-07 below) |
| 7 | Policy approvals go through the approvals queue (one inbox, the same expiry and SoD checks); the version record keeps the outcome | ShahidCS/Selvara#250, as merged; the window is a Company Admin setting since ShahidCS/Selvara#261 (evening answer 1) |
| 8 | External auditors: any auditor assigned to the engagement can view, comment and request evidence, not any auditor of the firm. Sign-off and closing stay with the engagement lead | ShahidCS/Selvara#249, as merged |
| 9 | Trust request-access: the current wording stays, "Too many requests. Please wait an hour before trying again." | As implemented (`features/trust/services/trust.ts`); recorded |
| 10 | Questionnaires are sent only when every question is answered or marked N/A with a note; the screen shows what is missing and there is no override. A question can be marked mandatory | ShahidCS/Selvara#259, as merged: checked at submission and again at approval, in both builds, with no override for any role; a mandatory question needs a real answer, N/A is not enough (evening answer 6) |
| 11 | zxcvbn: the owner asked for a recommendation before deciding | Decided: option A, no new dependency (evening answer 5) |
| 12 | Product items from the spec boards (`SPEC_BOARDS.md`): compliance status bands 85/75/65/50 (Compliant, Largely, Partially, Non-compliant, Critically non-compliant); keep the role ids and show the `employee` role as "Member"; a Member lands on My Work; `.xls` leaves the import picker (the parser already refuses it); vendor tiers (four, with High), reassessment cadence (6/12/24/36 months by tier, configurable) and policy status names follow the spec boards, unless customers already rely on the current ones (checked before each change). The CAIQ/SIG mapping is deferred until the SIG licence terms are checked | Bands, Member, the landing page and the import picker: ShahidCS/Selvara#246, as merged. Vendor tiers and cadence: ShahidCS/Selvara#260, as merged. Policy status names: ShahidCS/Selvara#261, as merged (nobody relied on the current ones, evening answer 8). CAIQ/SIG: deferred |
| 13 | The demonstration build gets the My Work owner path (option A): the same dialogs, with a demo store that applies the same rules | ShahidCS/Selvara#244, as merged |
| 14 | Deploy tooling: the seven accepted High advisories keep their acceptance, with a reason per advisory (GHSA-2m5v is a certificate-validation bypass, not denial of service, and is not reachable from the CLI), and GHSA-2m5v is reviewed again by 2027-01-09 | `.github/vercel-cli/audit-baseline.json` |

## Evening answers (owner decisions, 2026-12-06)

Answers to the three questions that were still open, the two proposed readings and the customer check. The SoD answers are drafts for qualified compliance review, like the rest of `SOD_MATRIX.md`.

| # | Decision | Implementation |
|---|---|---|
| 1 | Policy approval requests lapse after a window the Company Admin sets (Team & Rules), not a fixed 24 hours. 24 hours stays the default | ShahidCS/Selvara#261, as merged: 24 h, 48 h, 72 h, 7 days or 14 days; a longer window waits for a second Company Admin, a shorter one applies at once; open requests keep their expiry |
| 2 | The front-end lockfile may be refreshed to pick up the patched `minimatch` (a development tooling advisory); only `front-end/package-lock.json` changes | ShahidCS/Selvara#258 (Dependabot's update, the same lockfile change), as merged; released in 0.4.18 |
| 3 | **Billing admin** (role id `billing`): sees Billing, My Work, Help and their own account, and nothing else. MFA is required. It is granted under Team, and a second Company Admin approves the grant. The owner approved the changes to `roles.json` and `rbac.ts` and a migration | ShahidCS/Selvara#257, as merged (migration 0033). Readings confirmed by the owner on 2026-12-07: not a privileged role, no exports, and it can own records assigned to it |
| 4 | Vendor question sets: 41 questions for Critical and High vendors, 12 for Medium and Low. Both are presets every company has. A company can add its own questions on top as a paid add-on | Question sets: ShahidCS/Selvara#260, as merged (40 for Critical and High, see 9; 12 for Medium and Low). The add-on: see 10 |
| 5 | Password strength (zxcvbn): option A, no new dependency. The current password check and Supabase's breached-password refusal stay as they are | As implemented; recorded (no code change) |
| 6 | Questionnaires: a mandatory question needs a real answer; N/A is not enough (the proposed reading of 10 above) | ShahidCS/Selvara#259, as merged |
| 7 | Critical vendor onboarding: lowering the approver count below three is a control change that a second Company Admin approves, and it is written to the audit log (the proposed reading of 2 above) | ShahidCS/Selvara#260, as merged (`vendor.settings.critical-approvers`) |
| 8 | No customer relies yet on the current vendor tiers, reassessment cadence or policy status names, so 12 above goes ahead without waiting | ShahidCS/Selvara#260 and ShahidCS/Selvara#261, as merged |
| 9 | The full vendor question set has **40** questions in 10 domains, as the TPRM board's questions are written (`SPEC_BOARDS.md` said 41 in 11; no 41st question is added) | ShahidCS/Selvara#260, as merged; the owner confirmed 40 on 2026-12-07 |
| 10 | Custom vendor questions (the paid add-on of 4): a price on the rate card (changing prices already needs a second super admin); an elevated super admin turns it on for a company in the Admin Console, audited; then a Company Admin adds, edits or retires the company's own questions, audited, and they are added to every questionnaire sent from then on. Turning it off keeps the questions but stops adding them; questionnaires already sent keep theirs. Without it, adding questions is refused (deny by default) | Design approved by the owner on 2026-12-07. ShahidCS/Selvara#263, as merged: the add-on's monthly price is set through the four-eyes price change (no price, no add-on); the switch needs a reason, a ticket and an Active company, and is written to the platform's log and the company's; questions are limited to 10 to 500 characters with at most 50 active; each add-on that is on is its own invoice line from the next invoice. To ship in the release after 0.4.19 |

## Role journeys review (owner decisions, 2026-12-17 and 2026-12-18)

Answers to the questions in [ROLE_JOURNEYS_REVIEW.md](ROLE_JOURNEYS_REVIEW.md) (sections 11 and 13). Like the rest of `SOD_MATRIX.md`, the SoD readings are drafts for qualified compliance review. The owner approved the protected-file changes these need: `roles.json`, `rbac.ts`, `sod.ts`, `approvals.ts` and the cron entry in `vercel.json`. Watermarking (phase 3) may add `pdf-lib`.

| # | Decision | Implementation |
|---|---|---|
| 1 | Selvara serves both mid-market SaaS and regulated financial institutions, **tiered by plan** (Standard and Regulated) | Settings registry (13): the plan tier sets defaults and, in Regulated, the least strict value allowed |
| 2 | **Split the roles** as proposed in section 9 of the review | Phase 2. Slice 2a (migration 0037, `lib/duties.ts`): the stored role is kept as a preset of duties and extra duties are added per member, rather than renaming the stored role ids (13.3), so every existing rule keeps working while the finer rules move to duties. Slices 2b (rules that read duties) and 2c (personas, labels, role-aware homes) follow |
| 3 | **Company Owner:** the person a company is created for (the first admin) is its Company Owner, and adds and invites the others. Exactly one at a time; transferring the role needs a second person | Phase 1 (migration 0034): a designation on an active company admin membership, so every Company Admin right still applies |
| 4 | **Deputy Company Owner:** at most one, a different active company admin, for continuity. If the Company Owner leaves or is demoted, the deputy becomes Company Owner, audited, and every admin is notified | Phase 1 (migration 0034) |
| 5 | **Platform-assisted approval:** while a company has no eligible second approver, an elevated platform super admin decides its privileged **people decisions** (inviting or granting admin, owner, Billing admin), seeing only the request. It is never used for workspace configuration (integrations, API keys, AI, trusted networks), which waits for a second company admin. It applies only while no eligible company approver exists, and is flagged in the platform log and the company log | Phase 1 |
| 6 | **Every policy choice is configurable** per company, by the Company Owner (Team & Rules) and by an elevated super admin per company (Admin Console), within the plan tier's limits. Tightening is one person; loosening is four-eyes. Fixed for every tier: no self-approval, reviewer ≠ contributor, requester and subject never decide, audit logging, four-eyes on loosening a setting, read before acknowledging, tenant isolation | Phase 1 (registry, risk settings first), later phases add the rest of the catalogue (review section 13.2) |
| 7 | The Company Owner may **delegate** managing settings to other company admins, and take the delegation back | Phase 1 |
| 8 | The accountable risk owner may accept their own risk: **a setting** (Never, With second-line concurrence, Alone) | Phase 1 (registry key `risk.ownerMayAccept`) |
| 9 | **All schedules** in review section 13.4 exist at go-live, from one scheduler | Phase 1 (migration 0036, `server/scheduler.ts`): hourly `/api/cron/tick` (daily at 04:07 UTC since 2026-12-22 while Vercel is on the Hobby plan, EX-11) with jobs 2, 4, 5, 6, 7, 9, 10, 11 and 21; jobs 1, 3 and 8, and manager escalation in job 10, need new fields and follow with them |
| 10 | Outside-access expiry and watermarking: as recommended in review sections 13.5 and 13.6 | Phase 3: 3a expiries and jobs 16-20 (migration 0038, `server/expiryJobs.ts`); 3b stamped downloads (`server/watermark.ts`, `pdf-lib`); 3c the versioned NDA record (`trust.ndaMonths`) and vendor collaborators; 3d jobs 12-15 (`server/reviewJobs.ts`, `access.recertMonths`). Jobs 1, 3 and 8 still wait for their data |
| 11 | **Email:** each company chooses its sender: the platform's preconfigured provider, or its own mail service (Microsoft 365, Google Workspace, or another SMTP or API service). Credentials are never stored in plain text or shown again | Recorded; the per-company mail setting is designed with the notifications work (phase 1 keeps the platform provider) |

## Single sign-on and SCIM (owner decisions, 2026-12-18)

Answers to section 9 of [SSO_SCIM_PLAN.md](SSO_SCIM_PLAN.md). The security rules are drafts for security and compliance review.

| # | Decision | Implementation |
|---|---|---|
| 1 | SSO and SCIM on the **Professional and Enterprise** plans (changes ADR-020, which made them Enterprise-only) | Plan entitlement check on the server; ADR-020 amendment; Supabase bills SSO users above 50 a month (USD 0.015 each), to be reflected in Professional pricing |
| 2 | **SAML and OIDC together** in the first release | SAML through Supabase; Selvara is the OIDC relying party (new dependency, to be approved by name: recommended `openid-client`, MIT) |
| 3 | SCIM **Users and Groups with role mapping** | Groups map to non-privileged roles directly; Admin and Company Owner through approval; never External Auditor or Vendor contact |
| 4 | **Selvara's second factor after SSO by default**; a company may trust its IdP's MFA only when the IdP proves it sends an MFA indication; admins on the Regulated tier always use Selvara's factor | Setting `sso.mfa` |
| 5 | **`openid-client` approved** as the OIDC relying-party library (owner, 2026-12-18) | Added in phase S2b, not before; licence and advisory check when added; Dependabot manages its version |
| 6 | **The identity provider's `active: false` wins** (owner, 2026-12-27): when it says so for someone a Company Admin let back in, their access ends. The person is reinstated at the identity provider too | `server/scim.ts`, v0.7.1. Only an explicit `active: false` counts; the last two admins stay, and privileged people and bulk changes are held (SOD_MATRIX section 36) |

## Assurance fixes BP-001 to BP-011 (2026-12-25)

What was built is in the [changelog](../../CHANGELOG.md). The SoD readings are drafts for qualified compliance review, like the rest of `SOD_MATRIX.md`.

**Decided by the owner, 2026-12-25**

| # | Decision | Implementation |
|---|---|---|
| 1 | A manual test's Pass still counts for **14 days** after its next-due day. After that the test needs data until a new result is recorded; a Fail stays a Fail | BP-004: `TEST_PASS_GRACE_DAYS` in `lib/rulesWs.ts`, applied by the daily job (`server/controlJobs.ts`) |
| 2 | A **full incident record** is a later module, not part of these fixes | Built as the Incidents module after v0.9.0: decisions 76 to 88 below |

**Confirmed by the owner, 2026-12-25** (chosen while building, confirmed as built after the deployment to staging)

| # | Decision | Implementation |
|---|---|---|
| 3 | Once an engagement's populations are frozen, what it shares is closed to management until the engagement is complete: nothing is withdrawn and nothing added, risk register snapshots included. A control it holds is released only when the engagement completes | BP-002: `frozenShareBlock`, `frozenItems` |
| 4 | Evidence an auditor asked for through an evidence request may still be added after the freeze, and reviewed, and submitted again once returned, until it is accepted. Then it is locked like the rest. Amended the same day by decision 7 below: the same holds for evidence shared before the freeze that was never accepted, and the auditor sees either only once it is accepted | BP-002: `erAuditorAsked`, `openAfterFreeze`; BP-013: `server/ws/audits.ts` |
| 5 | On the Regulated plan a Compliance Lead, whatever their company role, decides the programme requests that ask for a Company Admin, so that none is left with nobody who can decide it; from My Work when their role does not open the module, seeing only the request and the facts of its record. Amended by decision 16 below: never a Risk Analyst for a vendor request | BP-003: `decidesByDuty` in `lib/duties.ts`, `server/ws/requestFacts.ts`; SOD_MATRIX section 25 |
| 6 | An integration whose checks cover a control that an audit holds frozen cannot be disconnected until that audit is complete. Accepted trade-off: to stop the reading at once, access is removed on the provider's side, and the stored key stays, encrypted, until the integration can be disconnected | BP-005: the disconnect route in `server/ws/integrations.ts` |

## Follow-up fixes BP-013 to BP-039 (2026-12-25)

What was built is in the [changelog](../../CHANGELOG.md). The SoD and retention readings are drafts for qualified compliance review.

**Decided by the owner, 2026-12-25** (numbering continues from the section above)

| # | Decision | Implementation |
|---|---|---|
| 7 | An auditor sees evidence **after an internal reviewer accepts it**, and only the accepted version. This replaces the part of decision B of the evidence requests (phase 4c follow-up) that shared evidence with the engagement when it was submitted | BP-013: `server/ws/evidence.ts`, `server/ws/evidenceRequests.ts`, `server/ws/audits.ts`; SOD_MATRIX sections 20 and 40 |
| 8 | **Risk Analysts assess vendors and do not approve them.** They send questionnaires and record findings and assessments. Whoever assessed a vendor does not approve that vendor's onboarding gate. The change to the protected role files was approved for this. Completed by decision 16 below | BP-027: `vendorAssessBlock` in `lib/rulesWs.ts`, `server/ws/vendors.ts`, `data/roles.json` |
| 9 | Verifying a library answer does not make it public. **Answers that were already verified are internal until confirmed** by a separate request that a second person approves | BP-039: `q.publish` in `server/ws/questionnaires.ts` |
| 10 | New fields and buttons are **built from the existing components and shown as screenshots before the pull request**, instead of mock-ups first | The screens of BP-013 to BP-039 |

**Confirmed by the owner, 2026-12-26** (chosen while building as P1 to P4 and P6, confirmed as built)

| # | Decision | Implementation |
|---|---|---|
| 11 | Ending the record of a broken audit chain needs **two elevated platform super admins**, a reason and a ticket (was P1) | BP-032: `platform-audit-chain-clear` in `server/admin8.ts`; migration 0048 |
| 12 | Withdrawing an approved NDA version that has not started takes **one admin or owner**, with a reason: the version in force stays (was P2) | BP-035: `withdrawNda` in `server/ws/trust.ts` |
| 13 | NDA acceptance records are kept **84 months** from the acceptance, never less than 60 (was P3). The period stays a draft until compliance confirms it | BP-037: `lib/retention.ts`, migration 0049; [DATA_RETENTION.md](../security/DATA_RETENTION.md) |
| 14 | People who use single sign-on may add a **first authenticator app within 5 minutes** of signing in, without a Selvara password, when the company trusts the identity provider's second factor (was P4). Accepted residual risk: someone holding a fresh session could add their own app | BP-029: `ssoFirstApp` in `server/core.ts` |
| 15 | The period of the raw audit log that a Company Admin shares with an auditor **may mention evidence that is not accepted**: removing entries would undermine the log. The evidence and its files stay hidden (was P6) | BP-013 with GAP-071: `server/ws/audits.ts` |

**Decided by the owner, 2026-12-26**

| # | Decision | Implementation |
|---|---|---|
| 16 | **A Risk Analyst approves nothing about vendors**, whatever duty they hold as well, on both plans, the vendor approval settings included. This replaces the proposal P5, under which a Risk Analyst with the Compliance Lead duty could approve vendors they did not assess, and is an exception to decision 5 | BP-027 with BP-003: `assessesOnly`, used by `deciderBase` and `decidesByDuty`, in `lib/duties.ts` |
| 17 | The address kept of a contractor who left, and their removed record, **follow the default retention periods**. The owner decided that; the mapping to the kind "Access reviews and former contractors" was proposed by the builder: 36 months by default, never less than 12, counted from the day they left, under that kind's legal hold. The purge deletes both once deletion is switched on. The period is a draft for compliance review, like the others | BP-017: `lib/retention.ts` (kind `access`), `retention_purge` in migration 0049; [DATA_RETENTION.md](../security/DATA_RETENTION.md) |

**Proposed, owner to confirm** (chosen while building; in force as described until the owner decides)

| # | Choice | Where |
|---|---|---|
| P7 | On an hourly schedule, after a daily run was cut short by the time limit, the monitor and Platform Security stay `failed` until the next daily run, even when a later run has caught up | BP-011: `runResult` in `lib/schedulerRun.ts`, `jobsView` in `server/scheduler.ts` |

## Role testing fixes (owner decisions, 2026-12-29)

Six decisions taken before the fixes were built (numbering continues from the section above). Contract in [SOD_MATRIX.md](../security/SOD_MATRIX.md).

| # | Decision | Implementation |
|---|---|---|
| 18 | A session opened by one company's single sign-on enters another of the person's companies only after **the Selvara password and the person's own second step** | `switchCompany` in `server/core.ts`, `server/stepup.ts` |
| 19 | For a person who is active in several companies, two-step verification is **reset by Selvara platform staff only** | `server/mfaReset.ts`, `server/admin8.ts`; migration 0050 |
| 20 | A vendor in use that is raised to Critical **stays in use, clearly marked**, while the new gate approval is collected | `server/ws/vendors.ts`; `vendorGateStands` in `lib/rulesWs.ts` |
| 21 | When an emergency policy change is in force without an approval, **the company admins are told and decide**; nothing is put back automatically | `lib/policyEmergency.ts`, `server/ws/policies.ts` |
| 22 | A report pack **follows the export permission of the data inside it** | `lib/reportPacks.ts`, `server/ws/packs.ts` |
| 23 | A member with the Risk Committee duty **decides risk acceptances from My Work**, whatever their company role | `lib/duties.ts`, `acceptanceDecision` in `server/ws/risk.ts` |

**Confirmed by the owner, 2026-12-29** (chosen while building as P8 to P16, confirmed as built)

| # | Decision | Implementation |
|---|---|---|
| 24 | For decision 18, the second step must be one the account had **before the session began**; one added during the session counts from the next sign-in (was P8) | `server/core.ts` |
| 25 | The board pack is not refused when a permission is missing: that area shows **totals with the reason**. With the default permissions this applies to a Risk Analyst (was P9) | `boardRows` in `lib/reportPacks.ts` |
| 26 | The lead auditor of an engagement keeps its report until the company takes **External Auditor** off the Audits export list (was P10) | `server/ws/audits.ts` |
| 27 | Ticking a treatment action done stays possible while an acceptance waits, and whoever ticks it may still decide (was P11) | `toggleAct` in `server/ws/risk.ts` |
| 28 | **One** company admin puts the last approved policy version back in force, with a reason, also the person who published the emergency change: a second person approved that version before (was P12) | `server/ws/policies.ts` |
| 29 | From a session opened by single sign-on, a person in several companies needs the Selvara password and an existing second step for **new recovery codes and passkey changes** too. For this and for decision 19, a suspended membership counts, because it can come back (was P13) | `accountGate` in `server/core.ts`, `ssoNotEnough` in `server/stepup.ts`, `inSeveralCompanies` in `server/directory.ts` |
| 30 | A person whose **Internal Auditor** duty is in force decides no Risk Committee request, on either plan, also when they hold the Risk Committee duty (draft for compliance review) (was P14) | `deciderBase` in `lib/duties.ts`; SOD_MATRIX section 25 |
| 31 | During a closing company's export window a company admin **may allow once or refuse** a flagged export another person asked for; no block is set or lifted (was P15) | `closingMay` in `server/closure.ts` |
| 32 | The board pack, the engagement report and the documents of Controls and Frameworks **pass the same export checks** as a report pack (was P16) | `lib/reportPacks.ts`, `server/ws/packs.ts` |

**Decided by the owner, 2026-12-29** (43 to 45 were proposed as P17 to P19)

| # | Decision | Implementation |
|---|---|---|
| 33 | A change that takes away the last break-glass admin (another role, suspension, offboarding, removal by the identity provider) goes through, and the other company admins are warned; people who are no longer active admins come off the list (2026-12-29) | `server/sso/breakGlass.ts`, `server/core.ts`, `server/admin.ts`, `server/ws/flow.ts`, `server/ws/suspension.ts`, `server/scim.ts` |
| 34 | A password forgotten before an authenticator was added is restored by an admin's request that a second person approves; access to the mailbox alone is never enough. The approved request sends a single-use, short-lived link to the person's own address. A member of several companies is restored by Selvara staff only, as in decisions 19 and 29. Draft for compliance review (2026-12-29) | `lib/passwordRecovery.ts`, `server/passwordRecovery.ts`, `server/ws/people.ts`, `server/ws/flow.ts`, `server/admin8.ts`; SOD_MATRIX section 4 |
| 35 | Single sign-on required for "Everyone" is refused while active members are outside the verified domains; they are listed to the admin who asks and the one who approves, checked again at approval, and nobody outside is invited, joins or is resumed while it is set (2026-12-29) | `lib/ssoDomains.ts`, `server/sso/enforce.ts`; SOD_MATRIX section 38 |
| 36 | After an emergency policy change was rejected or lapsed, another emergency publication of that policy **waits for a normal approval**: a version approved by its named approver and published. Putting the last approved version back does not count (2026-12-29) | `lib/policyEmergency.ts`, `server/ws/policies.ts`, `features/policies/services/policies.ts` |
| 37 | A policy **needs written text** before submission, approval and publication; any written text is enough, an attached or linked document alone is not. Drafts can be saved empty (2026-12-29) | `lib/policyText.ts`, `server/ws/policies.ts`, `features/policies/services/policies.ts` |
| 38 | When the billing contact's membership ends they **stay the named contact**: Company Admins and Billing admins are warned at once, it is recorded, and a warning stands beside the contact until it is changed. A contact who was never a member has no warning (2026-12-29) | `lib/billingContact.ts`, `server/billingContact.ts`; SOD_MATRIX section 22 |
| 39 | Control tests in an engagement have **two steps**: the auditor draws and stores the sample first, then records the result for those items, and only for the stored sample. A sample already drawn is drawn again only with a written reason, kept in the audit log. Tests recorded earlier stay readable as they are (2026-12-29) | `server/ws/audits.ts`; SOD_MATRIX section 33; CONTROLS ACC-44 |
| 40 | **A Pass needs a check or other evidence**: when a control's last check goes, because it is unlinked, its test is deactivated or its integration is disconnected, a Pass falls to Needs evidence, unless other accepted independent evidence supports it or an audit has frozen the control. The owner is told, and the dialogs say it beforehand (2026-12-29) | `server/ws/assurance.ts`; SOD_MATRIX section 3; CONTROLS DATA-20 |
| 41 | Earlier audit work is **handed over by choice**: a new lead auditor does not see the earlier auditor's information requests, answers, declined findings and tests unless the company ticks 'Hand over the earlier work' when granting access. The person granting access sees what the new lead will see. Management keeps seeing everything. Sharing of the audit log ends when access ends or passes to somebody else, and that is recorded (2026-12-29) | `lib/engagementWork.ts`, `server/ws/audits.ts`; SOD_MATRIX section 33; CONTROLS ACC-21, LOG-11 |
| 42 | The second approval of Low and Medium risk acceptances by a Risk Manager is given by **a Company Admin or Process Owner who also holds the Risk Manager duty**; a Risk Analyst with that duty does not give it. An acceptance is refused at submission, saying what is missing, when nobody qualifies (2026-12-29) | `lib/governance.ts`, `lib/duties.ts`; CONTROLS ACC-47 |
| 43 | When a company's **only active admin or owner** needs an MFA reset or a password recovery, **a contact on record** confirms it in place of a colleague: the signatory of the contract, a contact the company officially nominated, or its billing contact, called on the phone number already on record. Two people at Selvara are needed, as for every such reset. Not available while the company has another active admin or owner, and the contact cannot be somebody whose access to the company is suspended or ended (was P17; 2026-12-29; draft for compliance review) | `lib/soleAdmin.ts`, `server/admin8.ts`, `services/mfa.ts`; SOD_MATRIX section 4; CONTROLS ACC-24 |
| 44 | When a plan no longer includes single sign-on, **the requirement to use it pauses and does not end**. When the plan includes it again, it applies only once nobody would be locked out: a break-glass admin is named and, for everyone, every active member is in a verified domain. Until then it stays paused and the company admins are told once who it would lock out (was P18; 2026-12-29; draft for compliance review) | `lib/ssoRequirement.ts`, `server/sso/planPause.ts`, `server/sso/enforce.ts`; SOD_MATRIX section 38; CONTROLS AUTH-25 |
| 45 | **One emergency policy change waits at a time**: while an emergency change of a policy waits for its retrospective approval, another emergency publication of that policy is refused, also when a later version has already replaced the waiting one. A wrong text is rejected by somebody who may decide it, or replaced by a version approved the normal way. Policies that already have several waiting keep them, each decided on its own text (was P19; 2026-12-29; draft for compliance review) | `lib/policyEmergency.ts`, `server/ws/policies.ts`, `features/policies/services/policies.ts`; SOD_MATRIX section 5; CONTROLS ACC-18 |

**Decided by the owner, 2026-12-29** (after v0.8.0)

| # | Decision | Implementation |
|---|---|---|
| 46 | The final step of an account erasure **stays manual**. Super admins are reminded on the due day and weekly until it is completed or cancelled. The time limit is a draft for privacy and legal review (2026-12-29) | `server/closureNotices.ts`, `server/scheduler.ts` (job 30); `docs/security/SOD_MATRIX.md` section 10; `docs/security/DATA_RETENTION.md` |
| 47 | When a company closure is approved or cancelled, **the Company Owner and all Company Admins are emailed**, with reminders 7 days and 1 day before the final deletion (2026-12-29) | `server/closureNotices.ts`, `server/scheduler.ts` (job 31); `docs/security/SOD_MATRIX.md` section 10; `docs/security/DATA_RETENTION.md` |
| 48 | An API key is **revoked for good** when its creator stops being an active Company Admin, however that happens. It does not come back with the role. The remaining admins are told which keys (2026-12-29) | `server/ws/afterLoss.ts`, `server/adminsLeft.ts`, `server/ws/apikeys.ts`, `lib/apiKeys.ts`, job 32; `docs/security/SOD_MATRIX.md`; `docs/security/CONTROLS.md` ACC-22 |
| 49 | After a correct password only, people of a suspended or closing company read that **access to the workspace is paused** and to contact Selvara support, never why (2026-12-29) | `server/core.ts`, `server/directory.ts`; `docs/security/SOD_MATRIX.md` section 12 |
| 50 | A risk's **owner alone records a review that changes nothing**, with a required note and an audit entry; the scores and the approval stay, so no second person confirms it (2026-12-29) | `lib/riskReview.ts`, `server/ws/risk.ts`; `docs/security/SOD_MATRIX.md` |
| 51 | The **evidence request email names the company**, beside the title, the due date and the link, and nothing more. A link of another company offers the switch to its active member; everybody else sees the usual 'Page not found' (2026-12-29) | `lib/companyLink.ts`, `server/mail.ts`, `components/shell/CompanyLink.tsx`; `docs/security/CONTROLS.md` ACC-13 |
| 52 | When a **named approver can no longer decide**, whoever asked is told to name someone else. The request is not withdrawn automatically (2026-12-29) | `server/ws/namedApprover.ts`; `docs/security/SOD_MATRIX.md` |
| 53 | Sharing evidence that an auditor asked for stays **a manual step**. The company is asked to share it once it is accepted (2026-12-29) | `lib/evidenceRequests.ts`; `docs/security/SOD_MATRIX.md` |
| 54 | An Internal Auditor in force may **view** evidence files, stamped with their name, each view recorded. No download, export or evidence package by the duty (2026-12-29) | `lib/fileAccess.ts`, `server/files/`; `docs/security/SOD_MATRIX.md` sections 17, 25 and 27; `docs/security/CONTROLS.md` DATA-10 |
| 55 | An item of an audit's request list gets a clearer notice and a **My Work task** for the person it is asked from; no linked evidence request is created (2026-12-29) | `server/ws/audits.ts`, `server/ws/insight.ts`; `docs/guides/workflows/audits.md` |
| 56 | A Pass waiting for sign-off **keeps waiting**, with weekly reminders to the people who may sign it off (2026-12-29) | `server/ws/assurance.ts`; `docs/security/SOD_MATRIX.md` section 31 |
| 57 | A duty that opens and decides nothing for a member is labelled **Recorded only**, derived from the data the rules use (2026-12-29) | `lib/dutyEffect.ts` |
| 58 | Compliance counts the **frameworks in scope, snoozed ones included**; unassessed ones are left out and shown as Not assessed. One calculation for the Overview, Reports and the board pack (2026-12-29) | `lib/metrics.ts` (`weightedCompliance`) |
| 59 | While files cannot be accepted, a vendor may submit a required Yes **with a comment instead of the file**, and the company sees the answer marked 'Evidence not attached' (2026-12-29) | `lib/vendorEvidence.ts`, `server/vendorportal.ts`; `docs/security/SOD_MATRIX.md` section 3; `docs/security/CONTROLS.md` ACC-25 |
| 60 | A **Member who asked for a vendor gets no notice about its reassessment**: a requester is told only when their role opens Third Parties (2026-12-29) | `server/reviewJobs.ts`; `docs/security/SOD_MATRIX.md` section 29; `docs/security/CONTROLS.md` ACC-43 |
| 61 | The Trust Center **promises no reply** to a question without a published answer, and no new visitor data is stored (2026-12-29) | `lib/trustSections.ts`, `server/trustpublic.ts`, `server/ws/trust.ts`; `docs/security/CONTROLS.md` ACC-25 |
| 62 | A Trust Center document **needs its file before it is made public** (2026-12-29) | `lib/trustSections.ts`, `server/ws/trust.ts`, `server/trustpublic.ts`; `docs/security/CONTROLS.md` ACC-20, ACC-25 |
| 63 | A **password reset link works for 15 minutes** everywhere: on the server, in the email, on the page and in the demonstration. The link of an approved password recovery (34) is a separate one (2026-12-29) | `lib/accountSecurity.ts` (`RESET`), `server/core.ts`, `server/mail.ts`; CONTROLS SEC-17 |
| 64 | **Nobody is told in the app or by email that they were suspended or removed**: that stays with the company's HR process, because a suspension may be part of an investigation (2026-12-29; draft for compliance review) | `lib/memberNotices.ts`, `lib/suspension.ts`, `server/memberNotices.ts`; SOD_MATRIX section 10; CONTROLS ACC-51 |
| 65 | **Selvara platform staff do not approve removals or demotions** in a company with one admin. The refusal says what the admin can do instead (2026-12-29) | `lib/rules.ts` (`secondAdminBlock`, `noSecondApprover`), `server/ws/people.ts`; SOD_MATRIX section 23 |
| 66 | **An External Auditor reads the issue number of a finding as plain text**: no link, no status and no due date, because the role does not open Issues (2026-12-29; draft for compliance review) | `features/audits/AuditDetail.tsx`; `docs/rbac/modules/audits.json` |
| 67 | **What counts as a gap**: a requirement that is not met, partly met or not assessed counts as a gap on the page, in the gap file and in the log; not applicable never does (2026-12-29; draft for compliance review) | `lib/reqGaps.ts` |
| 68 | When a questionnaire sent by email is cancelled or given to another contact, **Selvara emails the earlier contact** that their link has ended, without the reason (2026-12-29; draft for compliance review) | `server/vendorportal.ts` (`mailClosed`), `server/mail.ts` (`vendor-closed`), `server/ws/vendors.ts`; guides `docs/guides/checklist/vendors.md`, `docs/rbac/modules/vendors.json` |
| 69 | **A questionnaire's answer date is limited to the lifetime of its link** (`vendor.linkDays`); the Regulated limit stays at 14 days (2026-12-29; draft for compliance review) | `lib/vendorPolicy.ts` (`answerDaysInput`), `server/ws/vendors.ts` (`renewLink`); SOD_MATRIX section 26, CONTROLS ACC-42 |
| 70 | **Custom tests under Developers stay a separate, labelled signal** until the planned control test model: they never change the status of a control (2026-12-29; draft for compliance review) | `lib/customTests.ts` (`TEST_SCOPE_NOTE`), `features/api/ApiForms.tsx`, `features/api/ApiModule.tsx`; `docs/rbac/modules/api.json` |
| 71 | External auditors read **only the outcome of a control exception** or of restoring a control: what was decided, when, and who asked, never who decided it or why. This holds on the page, in Activity, in the period of the audit log shared with them and in the evidence package, for every action name and for older entries. An attempt to approve one that frozen populations refused, and a status that followed a control's tests, do not name the person either. Numbers and hashes stay, and the page and the package say what is left out. An Internal Auditor and management read what they read before (2026-12-30; draft for compliance review) | `lib/engagementWork.ts` (`logEntryForAuditor`), `server/ws/audits.ts`, `features/audits/SharedLog.tsx`, `features/auditlog/services/auditlog.ts`; SOD_MATRIX sections 3 and 33; CONTROLS LOG-11 |
| 72 | **A request nobody could approve**: a workspace settings request is refused when it is made, saying who is missing and what to do. An emergency policy change is accepted, with a warning before and after publishing: nobody can decide it now, until when it waits, and what that blocks. Nobody means nobody at all: where Selvara staff may decide in place of a missing second admin, the request is accepted and goes there. A request whose last approver leaves later is treated as before (2026-12-30; draft for compliance review) | `lib/requestPath.ts`, `lib/policyEmergency.ts`, `services/deciders.ts`, `server/scim.ts`, `server/scimGroups.ts`, `server/ws/{ai,apikeys,assistant,integrations,policies}.ts`; SOD_MATRIX section 1 (rule 9) and section 5; CONTROLS ACC-18, ACC-22 |
| 73 | The MFA reset or password recovery of an **ordinary member whom nobody else in the company could approve** is decided by **an elevated Selvara super admin**, with a reason. The Company Admin still asks and records the identity checks. It applies only while the company has no other active Company Admin or Process Owner besides the member, checked when it is asked for and again at the decision. Once somebody else could approve it, Selvara decides neither way; any Company Admin asks again and the waiting request is withdrawn. The new request names an approver, or goes to Selvara again when nobody else could approve that one. Whoever asked, the member and staff who belong to the company never decide it. Privileged members keep their stricter rules. The company reads "Selvara platform staff" (2026-12-30; draft for compliance review) | `lib/assistedReset.ts`, `server/assistedReset.ts`, `server/ws/people.ts`, `server/platform.ts`, `services/people.ts`; migration 0052; SOD_MATRIX sections 3, 4 and 23; CONTROLS ACC-06, ACC-57 |
| 74 | While an emergency policy change is undecided, **whoever published it or wrote its text does not approve the policy's next version**, neither as the named approver nor as a delegate, unless nobody else active in the company could by the approval's own rule; then they may, and the approval window and the audit log say so. Checked when the approver is named or changed and again at the approval. Reminders skip somebody who may not approve, and the policy's owner is told once to name another approver (2026-12-30; draft for compliance review) | `lib/policyEmergency.ts` (`nextApprovalOf`), `lib/policyApprovals.ts`, `server/ws/policies.ts`, `server/scheduler.ts`; SOD_MATRIX section 5; CONTROLS ACC-18 |
| 75 | For a company's only admin, **only another active Company Admin** counts as the colleague who confirms an MFA reset or a password recovery; the Company Owner is always an admin. **A Process Owner does not count.** Otherwise a contact on record confirms it. A waiting request that a Process Owner confirmed is refused at the approval when there is no other active Company Admin, and a contact on record confirms the next one. Supersedes decision 43 in part: a Process Owner no longer rules out the contact on record; the rest of 43 stays (2026-12-30; draft for compliance review) | `lib/soleAdmin.ts`, `lib/resetReview.ts`, `server/admin8.ts`, `services/mfa.ts`; SOD_MATRIX section 4; CONTROLS ACC-24 |

## Incidents module (owner decisions, 2027-01-02)

The module that decision 2 of 2026-12-25 announced. What was built is in the [changelog](../../CHANGELOG.md); the rules are in SOD_MATRIX section 41. Everything about breaches, deadlines and retention is a draft for qualified compliance, privacy and legal review.

| # | Decision | Implementation |
|---|---|---|
| 76 | **Access.** Company Admins and Process Owners open Incidents and see every incident that is not restricted; anybody else sees only those they are named on. A restricted one is visible only to the people named on it and to Company Admins. Every internal role reports an incident from My Work. `incidents` is added to the Process Owner role in `roles.json` (2027-01-02) | `lib/incidents.ts` (`seesIncident`, `reportBlock`), `data/roles.json` (`owner`, `owner2`), `server/ws/incidents.ts`; CONTROLS ACC-58 |
| 77 | **Who decides whether it is a personal data breach** is a company setting with three choices. By duty (the default): a Privacy Officer, else the Compliance Lead, else another Company Admin. Any other Company Admin. Two people: as by duty, and a second Company Admin confirms. Never the lead. Decisions and reasons are kept for good (2027-01-02; draft for compliance review) | `incident.breachDecider` in `lib/governance.ts`, `lib/incidentDecision.ts`; migration 0053 (`retention_purge` leaves decisions, the trigger keeps them unchanged); CONTROLS GOV-10 |
| 78 | **Deadlines come from the company's own rules**, confirmed by a second person, plus draft templates: examples that are not confirmed and that the legal team checks first (2027-01-02; draft for compliance review) | `lib/incidentRules.ts` (`RULE_TEMPLATES`), `server/ws/incidentRules.ts` (`incident.rule`); CONTROLS GOV-10 |
| 79 | **Everything in one release** (2027-01-02) | The release after v0.9.0; migration 0053 |
| 80 | `lib/rbac.ts`: **exactly one added entry**, `incidents`, in the list of modules the server offers (2027-01-02) | `SERVER_READY.ws` in `lib/rbac.ts` |
| 81 | **Giving the Privacy Officer duty needs a second Company Admin.** Whoever held it before keeps it (2027-01-02) | `PRIVILEGED_DUTIES` in `lib/duties.ts`; `server/core.ts` (`team-duty`), `lib/scim.ts`; SOD_MATRIX sections 25 and 37; CONTROLS ACC-41 |
| 82 | **On the Regulated plan, when no Privacy Officer and no Compliance Lead can decide, another Company Admin decides**: for breach decisions only, and the decision says that the fallback was used and why. "Any other Company Admin" may be chosen on that plan too (2027-01-02; draft for compliance review) | `breachDeciders` in `lib/incidentDecision.ts`, `isProgrammeKind` in `lib/duties.ts`, no plan limit in `lib/governance.ts`; SOD_MATRIX sections 24 and 25 |
| 83 | **Deadlines show from the report** when it says that personal data was involved: the notices of the confirmed rules that apply, the 48-hour customer notice included, are made at once and count from the time the company became aware. The same when the answer becomes yes while the report waits for triage. A report that says "not known yet" or "no" gets its notices at the triage, because its severity is not known before (2027-01-02; draft for compliance review) | `noticesFor` and `dueReminders` in `lib/incidentRules.ts`, `askRules` in `server/ws/incidentStore.ts`, the report in `server/ws/incidents.ts`; SOD_MATRIX section 41; CONTROLS GOV-10 |
| 84 | **The Privacy Officer or Compliance Lead duty is not taken away** while an open incident depends on that member. A suspension, an offboarding and the identity provider are not stopped (2027-01-02) | `deciderBlock` in `server/ws/incidentStore.ts`, `server/core.ts` (`team-duty`); SOD_MATRIX sections 25 and 41; CONTROLS GOV-10 |
| 85 | **Who approves closing an incident:** a Company Admin or a Process Owner; on the Regulated plan a Compliance Lead or a Process Owner. Somebody who sees the incident, did not ask for it and did not lead its investigation (2027-01-02; draft for compliance review) | `closeDecideBlock` and `closersOf` in `lib/incidentSteps.ts`, `server/ws/incidentRequests.ts` (`incident.close`); CONTROLS ACC-58 |
| 86 | **One manager alone may record a report as not an incident, or merge it,** with a reason. Not once a breach decision or a sent notice exists (2027-01-02; draft for compliance review) | `notIncidentBlock` and `mergeBlock` in `lib/incidents.ts`, `server/ws/incidentOps.ts`; SOD_MATRIX section 41 |
| 87 | **On a restricted incident only its lead or a Company Admin** chooses the lead and who is named on it (2027-01-02) | `chooseLeadBlock` and `namePeopleBlock` in `lib/incidents.ts`; CONTROLS ACC-58 |
| 88 | **Retention:** incidents are kept 84 months from their end, breach decisions until the company is deleted. Privacy or legal still have to confirm this (2027-01-02; draft for privacy and legal review) | Kind `incidents` in `lib/retention.ts`, migration 0053; CONTROLS DATA-21; DATA_RETENTION |

**Proposed by the implementation, to be confirmed by the owner** (chosen while building, in force as described until the owner decides; none of these is an owner decision)

*The breach decision*
- Whoever led the incident at any time from Investigating on counts like the lead: they never decide, confirm, approve closing, set a later time of awareness or record a notice as not needed. Somebody who led it only during triage does not count.
- Somebody who decided the breach question does not become the lead. Neither does the last person who can decide or confirm under the setting, the last such Company Admin included, unless nobody else could lead. This also holds when the answer is "no personal data" or a decision exists, because both can change.
- A merge is refused when the former leads it brings would take the decision away from whoever decides the other incident by duty, or leave nobody to decide or confirm there.
- Decision 84 in detail: it also stops giving a role that holds no duties, and it holds as long as only that member decides by the duty, also when the incident is decided, waits for triage or says "no personal data". Otherwise one admin could remove the duty and decide again.
- Under "two people" a first decision is void when the person who made it is no longer the one who decides at the confirmation, for example because a Privacy Officer was appointed meanwhile. It is then rejected and decided again.
- The confirmation needs a fresh sign-in check and reasons, and waits 72 hours. On the Regulated plan a Company Admin confirms, also without the Compliance Lead duty.
- A missing decision does not stop anybody from recording a notice as sent.
- When nobody who decides now sees an undecided incident (a new Privacy Officer, or the last one left), the check of the deadlines names them on it and tells them, also on a restricted one.

*Access and roles*
- The Internal Auditor duty opens no incident. External Auditors, Vendor Contacts and Visitors never see one.
- Somebody who sees an incident reads the number of the one it was merged into or follows up, even when they cannot open that one. A restricted incident that was merged in, and a follow-up, are not named to people who do not see them.

*States, merging and closing*
- Decision 86 in detail: "not an incident" only before the investigation and never when personal data was involved; merging only before the incident is contained. A merge is also refused into a report without triage, a less advanced incident, one that waits to be closed, and one whose answer or decision on personal data was given without what is known here.
- The request to close waits 72 hours.
- The answer "no personal data" is possible only before the investigation, and only from "not known yet".

*Deadlines and notices*
- A report that waits for triage is reminded after a day and then every week; every day when it says that personal data was involved. When a deadline's reminder is due too, that one says that nobody started the triage, and no second one goes out.
- Before the triage one reminder stands for all deadlines of a report: it names the most urgent and counts the others. The timeline has an entry for each. An email lists the incidents somebody works on before the reports without triage, so many reports cannot hide one of them.
- A rule that is confirmed while a report with personal data waits for triage is asked when the triage starts, when the severity is set or when the answer on personal data changes, not at once. The notice then counts from the time the company became aware, as any other.
- A notice can be recorded as sent before the triage. A notice by hand is added from the triage on.
- The first rule is the 48-hour customer notice of the standard terms, for personal data or from severity High. Seven examples: EU GDPR Articles 33(1) and 34, UK GDPR Article 33, NIS2 early warning and notification, DORA initial notification, HIPAA notice to people.
- On the Standard plan a Company Admin confirms a rule, on the Regulated plan a Compliance Lead, within 7 days. At most 50 rules that are not retired.
- Reminders at half and three quarters of the time, when it is overdue, and then once each calendar day (UTC).
- A notice of a rule about personal data is not recorded as not needed before the breach decision, unless the answer is "no personal data". One that was set aside comes back with the answer yes, or when the decision asks for it. Two notices to "somebody else" do not replace each other.
- One email for each person and check. A page waits at most 3 seconds for emails about incidents; one that did not go is tried again after an hour or more, and dropped after three refusals.
- Selvara records notices and sends none.

*Limits and keeping*
- A company can keep its incidents for a shorter time than 84 months, never less than 60. The timeline cannot be changed in the database.
- At most 20 reports of one person wait for triage. At most 40 emails an hour about incidents for each address; other emails keep their limit of 10.
- The export holds no free text but the title, and asks for a fresh confirmation by default.
- An incident of an earlier version that was open gets the 48-hour notice of its clock; a closed one says that one person closed it.

## Still open (need an owner answer)
- The choice P7 above.
- The list under decision 88 (Incidents), and the confirmation of the retention in decision 88 by privacy or legal.

## Backend (cannot be solved in the front-end)
Design for the server foundation (tenants, isolation, server-side rules, approvals, audit), with the decisions it needs: [BACKEND_FOUNDATION.md](BACKEND_FOUNDATION.md) (design accepted by the owner on 2026-11-18, all six decisions as recommended; security and compliance review pending).

Authentication/session/CSRF, server-side RBAC and tenant isolation, user-id based SoD (the demo compares names), server-persisted approvals and elevation records, rate limiting, upload scanning, real MFA and recovery codes, signed expiring links, server-side audit (HMAC/append-only), money arithmetic, trusted clock. See `SECURITY.md`.

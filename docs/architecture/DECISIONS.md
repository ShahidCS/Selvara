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
| 4 | GAP-072 (batch 9d): the defaults stand. Only Company Admins keep the RoPA register; a version is due for review 12 months after approval, with no reminders; an owner who leaves keeps their name on the activity; offboarding does not move RoPA ownership | ShahidCS/Selvara#226, as merged: `src/lib/ropaRegister.ts` (`ROPA_REVIEW_MONTHS`), `src/server/ws/ropa.ts`; SOD_MATRIX section 21, CONTROLS GOV-08 |
| 5 | GAP-022 (batch 2): an Owner keeps choosing which risk register snapshots are shared with an engagement; downloading one stays with Company Admins among management, and with the engagement's auditor | ShahidCS/Selvara#222, as merged: `src/lib/rulesWs.ts` `SNAPSHOT_READ` |

## Still open (need an owner answer)
* **Risk appetite** stays 11 (display/watch threshold) while the acceptance threshold is 15. Should appetite move to 15?
* **Critical vendor onboarding** takes three people (initiator + two approvers) because the engine forbids the requester approving. Should the initiator count as the first approver?
* **Ladder semantics:** the lowest "Risk owner" authority for Low risks is read as an authority level, not the actor (the owner cannot accept their own risk).
* **Board evidence verifier:** admin or owner (not the risk owner). Admin only?
* **Staged risk imports:** approver sees file name and ids, not a field-level diff. Add a diff?
* **Finance:** is Void dual-control like a write-off? Tenant user role changes by one elevated super admin: second approver needed?
* **Policy approvals** are stored on the version record, not in the approvals queue (emergency exceptions use the queue). Route normal approvals through the queue too?
* **External auditors:** only the engagement lead can act (seed). Allow any auditor of the firm?
* **Trust request-access:** the board's exact rate-limit wording was not found; own wording used. Provide the text.
* **Questionnaires** can be sent at any progress (source). Require 100% first?
* **zxcvbn:** strength estimator is a simple heuristic; adding zxcvbn needs a new dependency.
* Product items from the spec boards: vendor tiers/cadence (4 vs 3), compliance status bands (85/75/65/50 vs 80/65/50), policy status names, role names (Member vs Employee), employee landing page, vendor question-set size and CAIQ/SIG mapping, `.xls` in the import picker.

## Backend (cannot be solved in the front-end)
Design for the server foundation (tenants, isolation, server-side rules, approvals, audit), with the decisions it needs: [BACKEND_FOUNDATION.md](BACKEND_FOUNDATION.md) (design accepted by the owner on 2026-11-18, all six decisions as recommended; security and compliance review pending).

Authentication/session/CSRF, server-side RBAC and tenant isolation, user-id based SoD (the demo compares names), server-persisted approvals and elevation records, rate limiting, upload scanning, real MFA and recovery codes, signed expiring links, server-side audit (HMAC/append-only), money arithmetic, trusted clock. See `SECURITY.md`.

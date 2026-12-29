# Access (Phase 2)

| Source feature | Source lines | React file | Status | Notes |
|---|---|---|---|---|
| Segmented tabs Account inventory / Access requests / Access reviews (`ACCV`) | 2990, 2993-2994 | `features/access/AccessModule.tsx` | Done | `useModState("access.view", "inventory")`; unknown stored values fall back to inventory |
| Header count tag (`n grants` / `n pending` / `n open`) | 3000-3002 | `AccessModule.tsx` | Done | |
| Account inventory table (status chip mapping Active / Review / Needs evidence + raw status) | 3000 | `access/GrantsTable.tsx` | Done | Shared with People > Access grants |
| Requests table (id, user, system, level, reason, status pill Approved / Rejected / Pending) | 3001 | `access/AccessRequests.tsx` | Done | |
| Empty state "No requests" / "No access requests are open." | 3001 | `AccessRequests.tsx` | Done | |
| Approve / Deny (pending only) -> wsLog `access.request.approved|denied`, toast `Request approved|denied` | 3001, 3006 | `AccessRequests.tsx`, `services/access.ts` | Done | Acts by request id (source used array index); only Pending can be decided |
| "Request access" button + modal (validation "System is required.", pushes to queue, switches to Requests) | 2995, 3004-3005 | reused `work/RequestModals.tsx` `AccessRequestForm`, `lib/requests.ts` | Done (reused) | No duplicate |
| Reviews view (cards, name/scope, In progress / Completed chip, `x/y reviewed` tag, per-account Keep / Revoke or decision chip) | 3002, 3009 | `access/AccessReviews.tsx` | Done | wsLog `access.review.decision`, no toast (as source) |
| Complete review (shown when all decided and Open) -> wsLog `access.review.completed`, toast "Review completed" | 3002, 3010 | `AccessReviews.tsx`, `services/access.ts` | Done | Log text `name, n revocations` |
| "Create access review" button + modal (validation "Review name is required.", scope default "All privileged accounts", help text, "Start review & freeze scope") | 2995, 3007-3008 | `access/ReviewForm.tsx`, `services/access.ts` | Done | Freezes `DATA.access` snapshot; wsLog `access.review.created`; toast "Access review started"; switches to Reviews; empty scope -> "All accounts" |
| Seed requests / reviews | 2991-2992 | `lib/requests.ts` (existing, via `data/accessSeed.json`) | Done | Names already anonymised |

## Open questions
1. Role gates: the source has **none** per action. Member has module access (`ROLE_MODS`) and can therefore approve/deny requests (including their own), create reviews, decide reviews. Ported as-is; `canActOnAccess(role)` (= module access) is the single switch for a stricter policy (e.g. admin/owner only, not the requester).
2. "Revoke" and approved requests have no effect on `DATA.access` (inventory unchanged), as in the source. Revocations are only counted in the completion log line.
3. Review ids are `REV-` + random 3 digits (demo id); now regenerated if it collides. Request ids come from the shared form (`AR-` + length + 3), unchanged.
4. No confirmation for Deny, Revoke or Complete review (irreversible once completed); the source had none. Not added.
5. Reviewers can decide on their own account (e.g. the signed-in persona appears in the seeded review). Ported as-is.
6. The "Complete review" and decision flows show no toast for individual decisions (source: none).
7. Source toast for Deny is "Request denied"; the toast helper styles it as negative because of the word "denied" (shared behaviour of `toast`).

## Security notes
**UI-enforced (not a trust boundary):** module access via `ROLE_MODS` (access: super, admin, owner, employee), plus `canActOnAccess` (deny by default, read-only "Read-only" text instead of buttons, hidden "Create access review"). State transitions are guarded: only Pending requests, only Open reviews, only undecided accounts, and completion only when every account is decided; decisions are checked against the enum (`Approved|Denied`, `Keep|Revoke`). Free text through `clampText` (review name 120, scope 160) with `maxLength`; React text rendering only; the shared request form is reused untouched.

**Must be enforced by the real API:**
- Authorization per action (approve/deny, create/decide/complete review) from the authenticated session, not from the client role.
- Segregation of duties: the requester must not approve their own request; a reviewer must not certify their own access; high-privilege (Admin) requests need a second approver.
- Reasons (SOD_MATRIX section 1): the dialogs show the reason of the requester and, to the second approver, of the first one; the table shows who decided a request and why.
- Approving a request must provision access server-side and revoking in a review must actually remove it (the demo does neither); the frozen review scope must be stored server-side and be immutable.
- Review completion must be idempotent and irreversible server-side; every decision attributed to the authenticated actor with timestamp, in a tamper-evident audit store (client `wsLog` is a demo).
- Server-side validation of lengths/enums and rate limits; request/review ids generated server-side (`Math.random` ids here are demo-only).

**Insecure source behaviour and handling:** (1) No role/SoD gates: ported as-is and flagged, with a policy hook. (2) Source addressed requests/reviews by array index, which could hit the wrong row after list mutation; now addressed by id (reviews also by account index within the id) with status guards, without visible change. (3) Decisions on non-pending/closed items were possible via re-entrancy; now rejected with a generic message. (4) Raw exception text is never shown.

---
## Hardening vs prototype (SOD_MATRIX) - supersedes the Open questions above where they conflict
**What changed**
- **Roles**: `canActOnAccess` = admin or owner only; services call `assertRole`. Members (and others) can only **request** (and only for themselves, Admin-level needs a reason >= 10 chars): `createRequest` in `services/access.ts` (the shared `AccessRequestForm` now calls it and records the requester).
- **Approve/Deny**: needs a reason (>= 10 chars); approver is neither the requester nor the beneficiary (button disabled with the reason). **Admin-level requests or privileged systems** (level Admin/Super admin, or a system matching identity/production/iam/vault or already holding an admin grant) need **two approvers**: first approval opens an approvals-engine request (`kind "access-request"`, 72 h), a *different* admin/owner gives the second; deny at either stage ends it. Approval now provisions the grant into `DATA.access` (`access.granted` audit).
- **Reviews**: reviewer != account holder (Keep/Revoke disabled on own row, refused in service); each decision audited with reviewer; creator recorded; completing a review that contains privileged accounts needs a completer != creator (seed review attributed to "Casey Morgan"); **Revoke decisions are applied at completion**: matching `DATA.access` grant set to Revoked and removed (`access.revoked` audit); unmatched rows are logged `access.revoke.unmatched` for manual follow-up.
- Audit logging moved into the service so it cannot be skipped by a caller.

**Security notes (additions)**: all of the above must be enforced by the API; the UI only disables buttons. Revocation must propagate to the source systems.

**Conflicts resolved by owner decision**: old Open questions 1 (no role gates; employees decide), 2 (revoke/approve had no effect), 5 (reviewers decide own access) are replaced by the rules above.

**Open questions**: (1) Matrix says revocations "create follow-up tasks": only an audit line is written, no task record. (2) Seed review accounts use short names/other system names, so some do not match inventory rows and need manual follow-up. (3) Privileged-system detection is a name heuristic; a real system needs a flag on the system record. (4) The seed access requests have no requester field; the beneficiary is treated as the requester.

**Segregation-of-duties fixes (docs/rbac-gap-report.md)**: production records existing privileged access (Admin level, or any level on a privileged system) only through a second approver: the recording becomes an access request whose first approval is the recorder's, and a different admin or owner (not the recorder, not the person) approves it before the grant exists; Read or Write on an ordinary system is still recorded at once (GAP-040). A rejected or expired recording leaves the access out of the inventory (remove it in the source system, or record it again). Offboarding closes any second approval still waiting for the leaver, so it cannot grant access later. Completing a review counts an account as privileged by the same test as the review's scope, so a review of privileged systems at any level is completed by someone other than its creator, in production and the demonstration (GAP-089).

**Security batch 1 (docs/rbac-gap-report.md)**: 'Export selected' in a register table records the export before the file is built: production through `POST /api/ws/exports` (the server checks the row count against the records the person may see and words the entry itself; a refusal stops the download), the demonstration in its own log. The grants table logs `access.inventory.exported`, counted against the grants the person sees (all for admins and owners, their own for an employee) (GAP-041).

**Phase 3a (WS3, owner decisions D6, D8, D10)**: No floating selection bar and no 'Export selected' (it replaces the batch 1 'Export selected' recording above). The table's one Export is in its toolbar for the roles in the company's export permission for this module (Team & Rules › Export permissions; default Company Admin, Owner and External Auditor where the role opens the module): the server builds the file from the list it would show the person, with the table's filters, formula-safe cells and the name `company-dataset-UTC time.csv`, and records `data.exported`. The demonstration build runs the same rules over the rows in the tab. The account inventory is personal data: Export first asks for a code from the person's authenticator app or a passkey (the demonstration shows its code on screen). Bulk: select accounts to **Start recertification** (one access review of the selected grants; a grant already in an open review is refused).

# Audits module checklist

> **Wave B update.** An audit is a page with the standard header and a back link (`/ws/audits/:id`); New audit is a form page at `/ws/audits/new`. Add request, raise or respond to an information request, draft or decline a finding, the report preview and ending auditor access remain dialogs. Leaving the form with typed work asks first.

Source: `Assurance-GRC-Portal.html` lines 2286-2368 (`REND.audits`, `auditDetail` and helpers). React: `src/features/audits/AuditsModule.tsx`,
`audits/{AuditDetail,AuditModals,util}.tsx`, `src/services/audits.ts`. Route: `/ws/audits` and `/ws/audits/<id>` (`param`).

| source feature | source lines | React file | status | notes |
|---|---|---|---|---|
| List grouped by `DATA.auditStages` (grouprow + count tag), empty stages skipped | 2293-2303 | AuditsModule | done | row = `activate()` (keyboard); progress bar clamped 0-100 |
| Auditor view: pool filtered to `/External/` lead, intro card, "Information requests" toast action | 2291-2306 | AuditsModule | done | role from `useApp` |
| Non-auditor action "New audit" | 2306 | AuditsModule | done | |
| New audit modal + "Audit name is required." | 2354-2359 | AuditModals `NewAuditForm` | done | framework options incl. "-"; enum-checked; lead `Internal, J. Avery` (anonymised); defaults `Internal Audit` / `To be defined` / `Planning`; navigates to `/ws/audits/<id>`; wsLog `audit.created` |
| Detail header (Back, name, sub, stage chip) | 2316 | AuditDetail | done | |
| Unknown id -> not found | 2312 | `AuditNotFound` | done | same copy as source `renderNotFound` ("Page not found") |
| Tabs Overview / Requests (PBC) / Control testing / Findings (+count tag); tab persisted (`AUDT`) | 2317-2319 | AuditDetail, `useModState("audits.tab")` | done | |
| Page actions: Generate report; "Move to <next stage>", or "Complete engagement" at the last stage (hidden when Complete) | 2321 | AuditDetail | done | the button names the next stage (A6, UI review v0.4) |
| Overview KPIs, meta grid | 2324-2331 | AuditDetail | done | |
| Auditor access & populations panel + chips | 2332-2337 | AuditDetail | done | |
| Manage buttons gated by `auditCanManage` (not auditor AND super/admin/owner/analyst); read-only note otherwise | 2290, 2335-2337 | `auditCanManage`, AuditDetail | done | handlers re-check the gate (extra defence, same visible behaviour) |
| Send to auditor / Freeze populations / Complete & end auditor access | 2288-2290 | AuditDetail, `svc.grantAuditorAccess/freezePopulations/endAuditorAccess` | done | wsLog + toasts verbatim |
| PBC tab: table, status mapping (Received->Done, Outstanding->Overdue, else Pending), empty state | 2339-2341 | AuditDetail | done | |
| Cycle PBC status Requested->Outstanding->Received | 2349 | `svc.cyclePbc` | done | wsLog `audit.pbc.updated` |
| Add request modal + "Request description is required." | 2350-2352 | AuditModals `AddPbcForm` | done | owner default `J. Avery` (anonymised); id `PBC-(50+n)`; switches to PBC tab |
| Control testing tab (Exception shown as Fail), empty state | 2342-2343 | AuditDetail | done | |
| Findings tab: table, linked-issue link, "Create issue" (hidden if linked or Closed), empty state | 2344-2345 | AuditDetail | done | link goes to `/ws/issues` (source does not deep-link) |
| Finding -> issue | 2353 | `svc.promoteFinding` | done | `R-(60+n)`, owner = lead minus "Internal/External, " prefix, due `Due 14d`; wsLog `audit.finding.promoted` |
| Move to the next stage (progress 0/40/85/100) | 2347 | `svc.advanceStage`, `svc.revertStage` | done | A6: the toast offers Undo, which only the person who moved the stage can use (server `POST ws/audits/:id/stage/undo`); completing locks the engagement, so it is confirmed first and asks for a reason when findings or requests are still open |
| Audit report summary modal + Export (`<id>-report.txt`) | 2360-2367 | AuditModals `AuditReportBody`, AuditDetail | done | text/plain via `downloadText`; name via `safeFileName`; see Open questions (adminLog) |

## Open questions
1. **`adminLog('audit.report.generated', name, {categories:['Audit'], basis:'Legal obligation'})`**: the source writes the report export to the *admin* hash chain (`ADMIN_AUDIT`). That chain is not yet in React (AdminLog is Phase 4; no `adminLog` lib exists). I log `wsLog("audit.report.generated", ...)` to the workspace chain instead. Wire the admin-chain call (with the same categories/basis) when the lib lands (marked by a comment in `AuditDetail.tsx`).
2. **Role gate on audit changes: resolved.** Production: the server lets only admin and owner manage an engagement (create, move the stage and undo it, auditor access, populations, requests, findings to issues; `manageBlock` in `server/ws/audits.ts`), and only the engagement's external auditor raises information requests and drafts findings. The demonstration gates the same buttons with `svc.whyCannotManage` and shows the reason on the disabled button.
3. "Information requests" (auditor) only shows a toast; no real screen exists.
4. Linked-issue link opens the Issues list, not the issue.
5. The audits tab (`AUDT`) is global, not per audit (kept).
6. `period`, `lead`, `opened` mix formats ("12 Mar 2027" vs "2026-11-08" from `nowStamp`); kept.
7. Audits in a stage that is not in `DATA.auditStages` are invisible in the list (source behaviour).
8. "Complete & end auditor access" sets stage `Complete` and progress 100 without checking open findings/PBC items.

## Security notes
**UI-enforced only (the real API must enforce):**
- All role gates (`auditCanManage`, auditor pool filter `/External/`). The auditor pool filter is a visibility rule on the client; the API must scope audits to the auditor's engagements (IDOR: any id typed in `/ws/audits/<id>` is looked up in `DATA`, so the API must authorize per audit).
- "Ending auditor access" and "freeze populations" are enforced server-side: ending access revokes the external auditor's reads, and frozen populations are a lock (GAP-025, see "Security batch 2" below), not a label.
- Ungated actions listed in Open question 2 are destructive/state-changing; the API must apply policy.
**Source behaviour handled without changing what users see:**
- Source built `onclick` strings with ids/names (`onclick="...adminLog('...','${esc(a.name)}'...)"`), an injection vector for names containing quotes. React handlers use closures; nothing is string-built.
- URL param is looked up in `DATA.audits`; unknown -> "Page not found". The route id is URL-encoded when navigating.
- `PBC-`/`AUD-`/`R-` ids are demo counters (`Math.random` is not used); new ids bump past existing ones to avoid duplicate ids after deletions. Not security tokens.
- Free text is clamped with `clampText` (name 120, auditor 120, scope 500, request 300, owner 80) and rendered only as React text. No HTML, no `eval`.
- Report export is plain text (`text/plain`), file name through `safeFileName`; report modal values are React text. No CSV export in this module.
- All service calls are wrapped in try/catch with a generic toast (no raw error text). Every `wsLog` call from the source is kept; actor comes from `getMe()`.
- No file/evidence upload exists in this source module (PBC items are text requests only), so `validateUpload` is not used; if evidence attach is added it must use `validateUpload` + `safeFileName`.

---
## Hardening update (docs/security/SOD_MATRIX.md section 3, Audit)
Files: `services/audits.ts`, `audits/AuditDetail.tsx`, `audits/AuditModals.tsx`, `audits/util.ts`, `AuditsModule.tsx`, `src/lib/grcSod.ts`.

### What changed vs the prototype (gate gaps from Open question 2 and 8 fixed)
* `auditCanManage` was an exact-id list (`super`, `admin`, `owner`, `analyst`): it missed `admin2` and wrongly included `super` (no workspace access) and `analyst`. It is now `hasRole(role, "admin", "owner")`. The service re-checks (`whyCannotManage`) for EVERY organisation-record mutation: new audit, advance stage, freeze populations, send to auditor, end access, add/advance PBC items, create issue from a finding. The auditor and all other roles are read-only (buttons disabled with the reason).
* Auditors can raise information requests (new "Information requests" tab, IR-nn, management responds, auditor closes) and draft findings (status Draft, not counted as open findings). Management accepts a draft into an issue ("Accept into issue", the issue is owned by the accepting manager for external-led audits) or declines it with a reason. Auditor actions require: auditor role, the engagement's lead is that auditor, and auditor access "granted" (not none/ended).
* An auditor opening an engagement that is not external-led gets "Page not found" (client-side scoping only; the API must scope per engagement).
* Ending auditor access / completing: blocked while drafted findings await a decision or information requests are open; closing with open findings or outstanding PBC items needs a reason (>= 10 chars) recorded in the log. Advancing straight to Complete is refused while the auditor still has access (use "Complete & end auditor access").
* New audits are led by the signed-in person (`Internal, <name>`); default PBC owner likewise. "Information requests" (auditor header button) opens the first assigned engagement's requests tab.
* New wsLog events: `audit.finding.drafted|rejected`, `audit.ir.raised|answered|closed`, `audit.auditor.access.ended` (now with reason). Existing `audit.*` entries keep their ids.

### Conflicts resolved by owner decision
Prototype let any role in the module advance stages or create issues, and the auditor intro text contradicted it. The matrix makes auditors read-only except IRs and draft findings.

### Security notes
Everything above is UI + service (mock) only; the API must authorise per audit and per role, scope auditors to their engagements (IDOR), make frozen populations immutable and revoke the auditor's session on end. The report export remains plain text. (Production does all of this in `server/ws/audits.ts`; frozen populations since security batch 2.)

**Security batch 2 (docs/rbac-gap-report.md)**:
* Frozen populations are a lock (GAP-025, owner decision). While an engagement's populations are frozen and it is not complete, the controls, evidence and policies it shares with its auditor (`shared.controls|evidence|policies`) cannot be changed or deleted: control attestation, status, exceptions (request and approval), mappings (also from a framework requirement) and owner; evidence edits, reviews, new versions, file uploads and removals, deletion requests and approved deletions; policy edits and every workflow step (submit, approver, return, approve, publish, emergency, owner, mapped controls, exception approval). The refusal names the engagement (409 in production) and the refused attempt is recorded as `audit.populations.change_refused`. Still allowed: reading, downloading, asking for evidence, acknowledging a policy and reminders, and rejecting or withdrawing a pending request (it leaves the record as it was). Automated test results do not move a frozen control's status until the engagement is complete. Offboarding still moves ownership of a frozen control or policy to the successor (the leaver must not keep it; the move is in `person.offboarded`). There is no unfreeze: completing the engagement releases the lock. Freezing is confirmed first and names what it locks. Server: `assertNotFrozen` in `server/ws/audits.ts`, used by `assurance.ts`, `evidence.ts` and `policies.ts`; demonstration: `assertNotFrozen` in `services/audits.ts`; the rule (`frozenBy`, `frozenBlock`) in `lib/rulesWs.ts`.
* Risk register snapshots are shared only with engagements management chooses (GAP-021): the "Shared with the auditor" tab has a snapshots section (`POST ws/audits/:id/snapshots`, `audit.snapshot.shared|unshared`). Nothing is shared by an access window alone; earlier snapshots are shared with no engagement until management shares them.

### Open questions
1. Auditors can only act on engagements whose lead is them; seed has M. Blake on AUD-01/AUD-04. Intended, or any external auditor of the firm? **Answered (owner decision 8, 2026-12-06):** any auditor assigned to the engagement, not any auditor of the firm; sign-off and closing stay with the engagement's lead. See "Owner decision 8" below.
2. Analyst previously managed audits; now read-only because management is admin/owner. Analyst has no audits module access today anyway.

**Phase 4c (WS4, owner decision 1)**: while their access to an engagement is live, its **External Auditor** may request evidence for the controls shared with it and the requirements of its framework (from the control, the requirement or Evidence › Requests). Ending the access, or the engagement's last day, removes their requests from their view at once. The auditor never reviews the evidence; the company's people do (SOD_MATRIX section 20).

**Phase 4c follow-up (WS4, owner decision B)**: the engagement page has **Request evidence** for the engagement itself (a title such as "Q3 board minutes", the person, a due date and instructions): its External Auditor while access is live, and company admins and owners while the engagement is not complete. **Shared with the auditor** shows each shared control's status, and a control that **Needs evidence** has a **Request evidence** shortcut beside it. When the assignee submits, the evidence is added to the engagement's shared evidence automatically (recorded as `audit.shared.added`, with the assignee as actor) and the auditor can open it; nobody reviews it until a company admin assigns a reviewer (My Work: **Assign a reviewer**). One open request per person, engagement and title: a company admin's or owner's second one is refused with the link; the auditor's joins the open one. When the engagement is completed or its access ends, the auditor no longer sees the request; it stays open for the assignee and the company admins, the request page says the engagement is no longer live, and a **company admin** may cancel it (with a reason).

**Phase 3c-1**: the Audits table has the toolbar Export (id, audit, framework, auditor, stage, progress, open findings). An External Auditor exports only their live engagements, as the list shows them. The server builds the file from the module's own list for that person (an External Auditor: only within a live engagement, and only what it shares), with the table's tab, search and filters, formula-safe cells, credential-named columns and secret-looking values kept out, and records `data.exported`. Default permission: Company Admin and Owner where the role opens the module (Team & Rules › Export permissions). No step-up by default; a company admin may add one at once (Team & Rules › Export permissions › Step-up before export).

**Phase 3c-1c**: an export whose cells hold a value that looks like a secret is refused with how many values and where (column and record id, never the values) and goes to a company admin's review (Team & Rules › Export permissions › Flagged exports: allow once, refuse, block the person or the company); a credential-named column is still left empty. A list longer than the store's 5,000 records warns that the file stopped there.

**Low batch 9b (GAP-071, owner decision 13)**: the Shared with the auditor tab has an **Audit log** section. A Company Admin picks a first and last day (the first on or before today, at most 3 years) and shares that period of the company audit log with the engagement; sharing another period replaces it, and Stop sharing removes it. Owners see the period but cannot share it, because they do not read the log. Granting access shares none of the log. The engagement's External Auditor sees the period and **Show audit log entries**: nothing is read until they ask, because every page read is recorded (`audit.log.read`). Entries come newest first, 200 a page (Show older entries), only while their access is live, never an entry that names another engagement, with names and never member ids. There is no export. The demonstration build follows the same rules on its synthetic log.

**Low batch 6b (GAP-024)**: management (Company Admin or Owner) can **Revoke auditor access** while access is live, with a reason of at least 10 characters, without completing the engagement. Access ends at once: the auditor no longer sees the engagement or anything shared with it, and is told in the app that their access ended (not why). The engagement keeps its stage and is not locked; drafted findings and open information requests stay for management to decide; **Send to auditor** grants access again (the same or another auditor). The company audit log records `audit.auditor.access.revoked` with the reason, and the engagement page shows "Auditor access revoked" with who revoked it, when and why. **Complete & end auditor access** is unchanged. The demonstration build applies the same rules.

**Low batch 7a (GAP-023)**: a finding accepted into an issue now follows that issue. When the issue is closed (moved to Closed for Low or Medium, or verified by a different person for High or Critical) the finding becomes **Closed**, and the Findings tab shows the day, how ("issue R-61 closed", or "closed after the fix was verified") and by whom; when the issue is reopened the finding is Open again. Both are recorded (`audit.finding.closed`, `audit.finding.reopened`). Closed findings no longer count as open, so completing an engagement whose findings are all closed needs no reason for open findings. On a completed engagement only this status follows its issue; nothing else changes. The demonstration build applies the same rule.

**Owner decision 8 (2026-12-06)**: an engagement keeps one lead auditor (the person named in **Send to auditor**), and a Company Admin or Owner can assign more members with the Auditor role from the new **Assigned auditors** section while access is live (at most 20 besides the lead). They share the lead's access window. Any assigned auditor views the engagement and what is shared with it, raises information requests, requests evidence, drafts findings and reads the shared audit log period. Closing an information request and **Generate report** stay with the lead: for another assigned auditor the buttons are disabled with a message naming the lead, and the server refuses with the same words. Completing the engagement stays with management. An auditor of the same firm who is not assigned sees nothing of the engagement ("Audit not found"). Expiry, **Revoke auditor access** and completion end every assigned auditor's access with the lead's; **Remove** (a reason of at least 10 characters) ends only that auditor's. A new grant starts with no assigned auditors. Recorded as `audit.auditor.assigned` and `audit.auditor.removed`. The demonstration build applies the same rules.
